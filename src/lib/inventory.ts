import { verifiedCivicManifest, verifiedPharmacy24Manifest, verifiedMuseumsManifest } from '@/db/civic';
import { countryForArea } from '@/reference/engine/regionCountry';
import {db} from '@/db';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {sql} from 'drizzle-orm';
import {ensureDatabase,readPublicJson} from '@/db/bootstrap';
import type {Neighborhood} from '@/reference/engine/neighborhoodBuildings';
import {neighborhoodPart} from './neighborhoods';
import {REAL_WORLD_DENOMINATORS as D,NORTH_AMERICA_ADDRESSES as NA_ADDR,NORTH_AMERICA_ROAD_KM as NA_KM} from '@/db/roadInventory';
import {NA_ROADNET_META} from '@/reference/data/geo/naRoadNetwork.generated';
import {CITY_SECTOR_INDEX} from '@/reference/data/geo/cityMainStreets.generated';
import {ROAD_PACKS} from '@/reference/data/geo/roadPacks.generated';
import {SCENE_PACKS} from '@/reference/data/geo/scenePacks.generated';

type C={fips:string;availability?:string;country?:string;state?:string;roads:number;tgr1Bytes?:number;bytes:number;installed?:boolean;file?:string;sha256?:string};
type R={
  id:string;file:string;scope?:string;country?:string;parentRegion?:string;peakEstimate?:number;sha256?:string;installed?:boolean;sourceSha256?:string;source?:string;
  ways?:number;addrCount?:number;poiFile?:string;poiBytes?:number;poiSha256?:string;poiCount?:number;poiCategories?:{college:number;bar:number;worship:number;school?:number;mall?:number;park?:number;rvpark?:number;campsite?:number;autorepair?:number;pharmacy24?:number;cityhall?:number};poiNamed?:number;poiTaggedAddress?:number;edges?:number;nodes?:number;shapePoints?:number;rawEdges?:number;
  restrictions?:number;restrictionRelations?:number;restrictionsEnforcedRelations?:number;
  bytes?:number;rawBytes?:number;addrFile?:string;addrBytes?:number;addrSha256?:string;
  milestones?:number;openings?:number;bbox?:[number,number,number,number];generated?:string;
};

const STATE_SLUG_TO_ABBR: Record<string, [string, string]> = {
  alabama: ['AL', 'Alabama'], alaska: ['AK', 'Alaska'], arizona: ['AZ', 'Arizona'], arkansas: ['AR', 'Arkansas'],
  california: ['CA', 'California'], colorado: ['CO', 'Colorado'], connecticut: ['CT', 'Connecticut'], delaware: ['DE', 'Delaware'],
  'district-of-columbia': ['DC', 'District of Columbia'], florida: ['FL', 'Florida'], georgia: ['GA', 'Georgia'], hawaii: ['HI', 'Hawaii'],
  idaho: ['ID', 'Idaho'], illinois: ['IL', 'Illinois'], indiana: ['IN', 'Indiana'], iowa: ['IA', 'Iowa'],
  kansas: ['KS', 'Kansas'], kentucky: ['KY', 'Kentucky'], louisiana: ['LA', 'Louisiana'], maine: ['ME', 'Maine'],
  maryland: ['MD', 'Maryland'], massachusetts: ['MA', 'Massachusetts'], michigan: ['MI', 'Michigan'], minnesota: ['MN', 'Minnesota'],
  mississippi: ['MS', 'Mississippi'], missouri: ['MO', 'Missouri'], montana: ['MT', 'Montana'], nebraska: ['NE', 'Nebraska'],
  nevada: ['NV', 'Nevada'], 'new-hampshire': ['NH', 'New Hampshire'], 'new-jersey': ['NJ', 'New Jersey'], 'new-mexico': ['NM', 'New Mexico'],
  'new-york': ['NY', 'New York'], 'north-carolina': ['NC', 'North Carolina'], 'north-dakota': ['ND', 'North Dakota'], ohio: ['OH', 'Ohio'],
  oklahoma: ['OK', 'Oklahoma'], oregon: ['OR', 'Oregon'], pennsylvania: ['PA', 'Pennsylvania'], 'rhode-island': ['RI', 'Rhode Island'],
  'south-carolina': ['SC', 'South Carolina'], 'south-dakota': ['SD', 'South Dakota'], tennessee: ['TN', 'Tennessee'], texas: ['TX', 'Texas'],
  utah: ['UT', 'Utah'], vermont: ['VT', 'Vermont'], virginia: ['VA', 'Virginia'], washington: ['WA', 'Washington'],
  'west-virginia': ['WV', 'West Virginia'], wisconsin: ['WI', 'Wisconsin'], wyoming: ['WY', 'Wyoming'],
};
const ABBR_TO_SLUG = Object.fromEntries(Object.entries(STATE_SLUG_TO_ABBR).map(([slug, [abbr]]) => [abbr, slug]));
const US_ABBRS = new Set(Object.values(STATE_SLUG_TO_ABBR).map(([abbr]) => abbr));

let staticPromise:ReturnType<typeof measureFiles>|null=null;
let staticMeasuredAt = 0;
const sum=<T,>(rows:T[],f:(r:T)=>number|undefined)=>rows.reduce((n,r)=>n+(f(r)||0),0);

async function measureFiles(){
  const [listed,tiger,routing,cityIndex,structureIndex,prisecIndex]=await Promise.all([
    readPublicJson<Neighborhood[]>('neighborhoods.json'),
    readPublicJson<{counties:C[];directoryCount:number}>('tiger/index.json'),
    readPublicJson<{regions:R[]}>('routing/index.json'),
    readPublicJson<{files:string[];sectors?:typeof CITY_SECTOR_INDEX}>('city/index.json'),
    readPublicJson<{cells:Array<{path:string;bytes:number;sha256:string;buildings:number}>}>('structure-cells/index.json'),
    readPublicJson<{states:Array<{state:string;file:string;bytes:number;sha256:string;nodes:number;edges:number;km:number}>}>('prisec/index.json'),
  ]);
  const areas:Neighborhood[]=[];
  for(const a of listed||[]){
    if(await neighborhoodPart(a.file)&&await neighborhoodPart(a.sceneFile)&&(!a.addrFile||await neighborhoodPart(a.addrFile)))areas.push(a);
  }
  const terrain=await readPublicJson<{tiles:{path:string;bytes:number;sha256:string}[]}>('terrain/index.json');
  let terrainTiles=0,terrainBytes=0;
  for(const t of terrain?.tiles??[]){
    try{const b=await fs.readFile(path.join(process.cwd(),'public',t.path));if(b.length===t.bytes&&createHash('sha256').update(b).digest('hex')===t.sha256){terrainTiles++;terrainBytes+=b.length;}}catch{/* no file, no count */}
  }

  // An index or a filename is not proof: check size and full SHA-256 for every hosted asset.
  async function verifiedAsset(asset: {path:string; bytes:number; sha256:string} | undefined): Promise<boolean> {
    if (!asset || !/^\/(city|packs|scenes|structure-cells|tiger|prisec|routing|demo-tiles)\/[a-z0-9_.-]+$/i.test(asset.path) || !/^[a-f0-9]{64}$/i.test(asset.sha256)) return false;
    try {
      const p = path.join(process.cwd(), 'public', asset.path);
      const st = await fs.stat(p);
      const maxBytes = (asset.path.startsWith('/routing/') ? 96 : 8) * 1024 * 1024;
      if (!st.isFile() || st.size !== asset.bytes || st.size <= 0 || st.size > maxBytes) return false;
      // Full SHA-256 once per process for each (size, mtime, expected digest); re-hashed whenever the file changes.
      // Without this, every coverage request re-read and hashed ~1 GB of county files.
      const verified = ((globalThis as typeof globalThis & { __watchnavVerifiedAssets?: Map<string, string> }).__watchnavVerifiedAssets ??= new Map<string, string>());
      const stamp = `${st.size}:${st.mtimeMs}:${asset.sha256.toLowerCase()}`;
      if (verified.get(p) === stamp) return true;
      const hasher = createHash('sha256');
      for await (const chunk of createReadStream(p, {highWaterMark: 256 * 1024})) hasher.update(chunk);
      const ok = hasher.digest('hex') === asset.sha256.toLowerCase();
      if (ok) verified.set(p, stamp); else verified.delete(p);
      return ok;
    } catch { return false; }
  }
  let cityPresent=0, cityPresentBytes=0, cityPresentRoads=0;
  for(const entry of cityIndex?.sectors ?? CITY_SECTOR_INDEX) if (await verifiedAsset(entry.asset)) {
    cityPresent++; cityPresentBytes += entry.asset!.bytes; cityPresentRoads += entry.roads;
  }
  let packFilesPresent=0, packBytes=0, packWays=0, packAddresses=0;
  for (const pack of ROAD_PACKS) {
    const road = await verifiedAsset(pack.roads), addr = await verifiedAsset(pack.addresses);
    if (road) { packFilesPresent++; packBytes += pack.roads.bytes; }
    if (addr) { packFilesPresent++; packBytes += pack.addresses.bytes; }
    if (road && addr) { packWays += pack.ways; packAddresses += pack.addressCount; }
  }
  let seedCells=0, seedBytes=0, seedBuildings=0;
  for (const cell of structureIndex?.cells ?? []) if (await verifiedAsset(cell)) {
    seedCells++; seedBytes += cell.bytes; seedBuildings += cell.buildings;
  }
  let scenesPresent=0, sceneBytes=0, sceneBuildings=0;
  for (const scene of SCENE_PACKS) if (await verifiedAsset(scene.asset)) {
    scenesPresent++; sceneBytes += scene.asset.bytes; sceneBuildings += scene.buildings;
  }
  // Census PRISECROADS state routing chunks: each counts only when size + full SHA-256 verify.
  let prisecStates=0, prisecBytes=0, prisecEdges=0, prisecKm=0, prisecNodes=0;
  const prisecVerified: string[] = [];
  for (const s of prisecIndex?.states ?? []) {
    if (await verifiedAsset({ path: s.file, bytes: s.bytes, sha256: s.sha256 })) {
      prisecStates++; prisecBytes += s.bytes; prisecEdges += s.edges; prisecKm += s.km; prisecNodes += s.nodes;
      prisecVerified.push(s.state);
    }
  }

  // Measure Geofabrik state stats directories (milestones/openings/stats.json) + catalog receipts
  const geoDir = path.join(process.cwd(), 'data', 'geofabrik');
  const geoStatsFiles = new Map<string, {sourceSha256?: string; extractSeconds?: number}>();
  try{
    for(const dir of await fs.readdir(geoDir)){
      const sp = path.join(geoDir, dir, 'stats.json');
      try{
        const s = JSON.parse(await fs.readFile(sp, 'utf8')) as {sourceSha256?: string; extractSeconds?: number};
        geoStatsFiles.set(dir, s);
      }catch{}
    }
  }catch{}

  const states=new Set(areas.filter(a=>countryForArea(a)==='US' && US_ABBRS.has(a.abbr)).map(a=>a.abbr));
  const counties=(tiger?.counties??[]).filter(c=>c.availability==='census-source');
  const tigerByState = new Map<string, number>();
  // Bundled TGR2 files count only when size + full SHA-256 verify on disk; US counties and CA/MX metros stay separate.
  let tigerInstalled = 0, tigerUsInstalled = 0, tigerIntlInstalled = 0, tigerBytes = 0, tigerRoads = 0, tigerUsRoads = 0;
  const tigerInstalledByState = new Map<string, number>();
  for (const c of tiger?.counties ?? []) {
    if (!c.installed || !c.file || !c.sha256) continue;
    if (!(await verifiedAsset({ path: c.file, bytes: c.bytes, sha256: c.sha256 }))) continue;
    const isIntl = c.country === 'CA' || c.country === 'MX' || !/^\d{5}$/.test(c.fips);
    tigerInstalled++; tigerBytes += c.bytes; tigerRoads += c.roads || 0;
    if (isIntl) tigerIntlInstalled++;
    else { tigerUsInstalled++; tigerUsRoads += c.roads || 0; }
    if (!isIntl && c.state) tigerInstalledByState.set(c.state, (tigerInstalledByState.get(c.state) || 0) + 1);
  }
  for(const c of counties){
    if(c.state) tigerByState.set(c.state, (tigerByState.get(c.state)||0)+1);
  }
  const regionRows=routing?.regions??[],archive=regionRows.filter(r=>!['neighborhood','subregion','backbone'].includes(r.scope??'')&&r.sha256);
  const rrows=regionRows.filter(r=>areas.some(a=>a.id===r.id));

  const verifiedRegions = new Map<string, boolean>();
  for (const row of archive) {
    if (!row.installed || !row.bytes || !row.sha256 || !/^[a-z0-9-]+\.graph\.bin$/.test(row.file)) continue;
    if (!await verifiedAsset({path:`/routing/${row.file}`, bytes:row.bytes, sha256:row.sha256})) continue;
    const addressOk = !!(row.addrFile && row.addrBytes && row.addrSha256 && await verifiedAsset({path:`/routing/${row.addrFile}`, bytes:row.addrBytes, sha256:row.addrSha256}));
    verifiedRegions.set(row.id, addressOk);
  }

  const subregions: Array<{ id:string; parentRegion?:string; country?:string; ways:number; edges:number; addressNodes:number; bytes:number; peakEstimate?:number; bbox?:R['bbox'] }> = [];
  for (const r of regionRows.filter(r => r.scope === 'subregion' && r.installed)) {
    if (!await verifiedAsset({path:`/routing/${r.file}`, bytes:r.bytes ?? 0, sha256:r.sha256 ?? ''})) continue;
    const addrOk = !!r.addrFile && await verifiedAsset({path:`/routing/${r.addrFile}`, bytes:r.addrBytes ?? 0, sha256:r.addrSha256 ?? ''});
    subregions.push({id:r.id, parentRegion:r.parentRegion, country:r.country, ways:r.ways ?? 0, edges:r.edges ?? 0,
      addressNodes:addrOk ? r.addrCount ?? 0 : 0, bytes:(r.bytes ?? 0) + (addrOk ? r.addrBytes ?? 0 : 0), peakEstimate:r.peakEstimate, bbox:r.bbox});
  }
  // Every directed payload is verified independently. Neighborhoods are counted in
  // `areas`; all other scopes are counted here once, including subregions/backbones.
  const directedRows: Array<R> = [];
  for (const r of regionRows) {
    if (r.scope === 'neighborhood' || r.scope === 'poi-index' || !r.installed || !r.file || !r.sha256) continue;
    if (await verifiedAsset({ path: `/routing/${r.file}`, bytes: r.bytes ?? 0, sha256: r.sha256 })) directedRows.push(r);
  }
  let verifiedDirectedAddressRecords = 0;
  for (const r of directedRows) {
    if (r.addrFile && await verifiedAsset({path:`/routing/${r.addrFile}`,bytes:r.addrBytes ?? 0,sha256:r.addrSha256 ?? ''})) verifiedDirectedAddressRecords += r.addrCount ?? 0;
  }
  const seamTable = await readPublicJson<{ components?: number[]; pairs?: Array<{ kept?: number }>; crossings?: number }>('routing/seams.json');
  const directedInventory = {
    shards: areas.length + directedRows.length,
    neighborhoods: areas.length,
    regionalAndMetro: directedRows.length,
    states: directedRows.filter(r => !r.scope || r.scope === 'state' || r.scope === 'region').length,
    subregions: directedRows.filter(r => r.scope === 'subregion').length,
    backbones: directedRows.filter(r => r.scope === 'backbone').length,
    bytes: directedRows.reduce((n, r) => n + (r.bytes ?? 0), 0),
    addressNodes: verifiedDirectedAddressRecords,
    seamGroups: seamTable?.components?.length ?? null,
    verifiedJoins: seamTable?.pairs?.length ?? null,
    crossings: seamTable?.crossings ?? seamTable?.pairs?.reduce((n, p) => n + (p.kept ?? 0), 0) ?? null,
    note: 'SHA-256 verified directed graph files. Seam groups are connectivity of installed shards, not continental access or legal-turn certification.',
  };

  const backboneRows: Array<{ id:string; parent?:string; country:string; ways:number; edges:number; bytes:number; pois:number; poiBytes:number; categories:{college:number;bar:number;worship:number;school:number;mall:number;park:number;rvpark:number;campsite:number;autorepair:number;pharmacy24:number;cityhall:number}; newCategories:boolean; named:number; tagged:number }> = [];
  for (const r of regionRows.filter(r => r.scope === 'backbone' && r.installed)) {
    if (!await verifiedAsset({path:`/routing/${r.file}`, bytes:r.bytes ?? 0, sha256:r.sha256 ?? ''})) continue;
    const poiOk = !!r.poiFile && await verifiedAsset({path:`/routing/${r.poiFile}`, bytes:r.poiBytes ?? 0, sha256:r.poiSha256 ?? ''});
    backboneRows.push({id:r.id, parent:r.parentRegion, country:r.country ?? 'US', ways:r.ways ?? 0, edges:r.edges ?? 0, bytes:r.bytes ?? 0,
      pois:poiOk ? r.poiCount ?? 0 : 0, poiBytes:poiOk ? r.poiBytes ?? 0 : 0, categories:poiOk && r.poiCategories ? {college:r.poiCategories.college??0,bar:r.poiCategories.bar??0,worship:r.poiCategories.worship??0,school:r.poiCategories.school??0,mall:r.poiCategories.mall??0,park:r.poiCategories.park??0,rvpark:r.poiCategories.rvpark??0,campsite:r.poiCategories.campsite??0,autorepair:r.poiCategories.autorepair??0,pharmacy24:r.poiCategories.pharmacy24??0,cityhall:r.poiCategories.cityhall??0} : {college:0,bar:0,worship:0,school:0,mall:0,park:0,rvpark:0,campsite:0,autorepair:0,pharmacy24:0,cityhall:0}, newCategories:poiOk && !!r.poiCategories && 'school' in r.poiCategories && 'mall' in r.poiCategories && 'park' in r.poiCategories && 'fuel' in r.poiCategories && 'food' in r.poiCategories,
      named:poiOk ? r.poiNamed ?? 0 : 0, tagged:poiOk ? r.poiTaggedAddress ?? 0 : 0});
  }
  const backbone = {
    regions: backboneRows.length,
    byCountry: { US: backboneRows.filter(r=>r.country==='US').length, CA: backboneRows.filter(r=>r.country==='CA').length, MX: backboneRows.filter(r=>r.country==='MX').length },
    ways: sum(backboneRows,r=>r.ways), edges: sum(backboneRows,r=>r.edges), bytes: sum(backboneRows,r=>r.bytes), poiBytes: sum(backboneRows,r=>r.poiBytes),
    pois: sum(backboneRows,r=>r.pois), poiCategories: { college: sum(backboneRows,r=>r.categories.college), bar: sum(backboneRows,r=>r.categories.bar), worship: sum(backboneRows,r=>r.categories.worship), school: sum(backboneRows,r=>r.categories.school), mall: sum(backboneRows,r=>r.categories.mall), park: sum(backboneRows,r=>r.categories.park), rvpark: sum(backboneRows,r=>r.categories.rvpark), campsite: sum(backboneRows,r=>r.categories.campsite), autorepair: sum(backboneRows,r=>r.categories.autorepair), pharmacy24: sum(backboneRows,r=>r.categories.pharmacy24) },
    poiRegionsWithNewCategories: backboneRows.filter(r=>r.newCategories).length,
    poiNamed: sum(backboneRows,r=>r.named), poiTaggedAddress: sum(backboneRows,r=>r.tagged),
    regionIds: backboneRows.map(r=>r.id).sort(),
    note: 'Highway tier: motorway to secondary plus tertiary roads that carry a ref. Not local streets. Places are OSM-tagged nodes and closed ways; relations are not resolved. High-school/mall/park categories exist only in poiRegionsWithNewCategories regions.',
  };
  let aerialWindows=0, aerialBytes=0;
  for (const row of await readPublicJson<Array<{url:string; bytes:number; sha256:string}>>('demo-tiles/index.json') ?? []) {
    if (await verifiedAsset({path:row.url, bytes:row.bytes, sha256:row.sha256})) { aerialWindows++; aerialBytes+=row.bytes; }
  }

  const geofabrikStates = archive.filter(r => Object.hasOwn(STATE_SLUG_TO_ABBR, r.id)).map((r)=>{
    const [abbr, name] = STATE_SLUG_TO_ABBR[r.id];
    const stInfo = geoStatsFiles.get(r.id);
    return {
      id: r.id,
      abbr,
      name,
      ways: r.ways ?? 0,
      edges: r.edges ?? 0,
      nodes: r.nodes ?? 0,
      shapePoints: r.shapePoints ?? 0,
      addrCount: r.addrCount ?? 0,
      restrictions: r.restrictionsEnforcedRelations ?? r.restrictions ?? 0,
      milestones: r.milestones ?? 0,
      openings: r.openings ?? 0,
      bytes: r.bytes ?? 0,
      rawBytes: r.rawBytes ?? 0,
      addrBytes: r.addrBytes ?? 0,
      sha256: r.sha256 ?? '',
      sourceSha256: r.sourceSha256 ?? stInfo?.sourceSha256 ?? '',
      generated: r.generated ?? '',
      installed: verifiedRegions.has(r.id),
      addressesVerified: verifiedRegions.get(r.id) === true,
      hasStatsJson: geoStatsFiles.has(r.id),
    };
  });

  const remainingStates = Object.entries(STATE_SLUG_TO_ABBR)
    .filter(([slug]) => !verifiedRegions.has(slug))
    .map(([slug, [abbr, name]]) => ({ id: slug, abbr, name }));

  const internationalRegional = archive
    .filter(r => !Object.hasOwn(STATE_SLUG_TO_ABBR, r.id) && verifiedRegions.has(r.id))
    .map(r => ({ id:r.id, country:r.country ?? 'unknown', ways:r.ways ?? 0, edges:r.edges ?? 0,
      addressNodes:verifiedRegions.get(r.id) ? r.addrCount ?? 0 : 0,
      bytes:(r.bytes ?? 0) + (verifiedRegions.get(r.id) ? r.addrBytes ?? 0 : 0) }));

  return {
    areas,terrainTiles,terrainBytes,aerialWindows,aerialBytes,subregions,backbone,internationalRegional,directedInventory,
    states:[...states].sort(),
    countySources:counties.length,countyUniverse:tiger?.directoryCount??3233,
    countyStates:new Set(counties.map(c=>c.state)).size,
    tigerByState, tigerInstalled, tigerUsInstalled, tigerIntlInstalled, tigerBytes, tigerRoads, tigerUsRoads, tigerInstalledByState,
    catalogRegions:regionRows.filter(r=>r.scope!=='neighborhood').length,
    prisecCataloged: prisecIndex?.states?.length ?? 0,
    prisecStates, prisecBytes, prisecEdges, prisecKm, prisecNodes, prisecVerified,
    cityCatalogCount: cityIndex?.files?.length ?? CITY_SECTOR_INDEX.length,
    cityPresent, cityPresentBytes, cityPresentRoads,
    packFilesPresent, packFilesCataloged: ROAD_PACKS.length * 2, packBytes, packWays, packAddresses,
    scenesPresent, scenesCataloged: SCENE_PACKS.length, sceneBytes, sceneBuildings,
    seedCells, seedBytes, seedBuildings, seedCataloged: structureIndex?.cells?.length ?? 0,
    geofabrikStates,
    remainingStates,
    reference:{regions:archive.length,ways:sum(archive,r=>r.ways),edges:sum(archive,r=>r.edges),nodes:sum(archive,r=>r.nodes),addressNodes:sum(archive,r=>r.addrCount),restrictions:sum(archive,r=>r.restrictionsEnforcedRelations??r.restrictions),bytes:sum(archive,r=>r.bytes),milestones:sum(archive,r=>r.milestones),openings:sum(archive,r=>r.openings),note:'Geofabrik catalog totals include archived receipts. See separately measured verified regional packs for available files.'},
    features:sum(areas,a=>a.buildings),graphWays:sum(areas,a=>a.ways),addresses:sum(areas,a=>a.addrCount),edges:sum(areas,a=>a.edges),nodes:sum(areas,a=>a.nodes),graphBytes:sum(areas,a=>a.bytes),addrBytes:sum(areas,a=>a.addrBytes),bytes:sum(areas,a=>a.bytes+(a.addrBytes||0)+a.sceneBytes),restrictions:sum(rrows,r=>r.restrictions),restrictionRelations:sum(rrows,r=>r.restrictionRelations),enforced:sum(rrows,r=>r.restrictionsEnforcedRelations),
  };
}

const pct=(n:number|null,d:number)=>n===null?null:Number((n*100/d).toFixed(7));

export async function measureInventory(){
  if (!staticPromise || Date.now() - staticMeasuredAt > 60_000) {
    staticMeasuredAt = Date.now();
    staticPromise = measureFiles().catch(error => { staticPromise = null; throw error; });
  }
  const f=await staticPromise;
  const civic=await verifiedCivicManifest().catch(() => null);
  const pharmacy24=await verifiedPharmacy24Manifest().catch(() => null);
  const museums=await verifiedMuseumsManifest().catch(() => null);
  let rows:Record<string,number>|null=null;
  let poiRows:Array<{category:string;n:number;tagged:number;named:number}>=[];
  const dbRegionWays = new Map<string, {ways: number; km: number}>();
  const dbRegionAddr = new Map<string, number>();
  const dbRegionMiles = new Map<string, number>();
  const dbRegionOpens = new Map<string, number>();

  try{
    const report=await ensureDatabase();
    if(report.status!=='done')throw Error('Seed incomplete');
    const [q, qWays, qAddr, qMiles, qOpens, qPoi] = await Promise.all([
      db.execute(sql`SELECT (select count(*)::int from osm_ways) ways,(select count(*)::int from addresses) addresses,(select coalesce(sum(length_m),0)/1000 from osm_ways)::float8 km,(select count(distinct region)::int from osm_ways) regions,(select count(*)::int from geofabrik_imports) import_receipts,(select count(*)::int from towns) towns,(select count(*)::int from natural_features) natural,(select count(*)::int from city_sectors) sectors,(select count(*)::int from highway_milestones) milestones,(select count(*)::int from median_crossovers) crossovers,(select count(*)::int from road_packs) packs,(select count(*)::int from poi_places) pois`),
      db.execute(sql`SELECT region, count(*)::int as ways, coalesce(sum(length_m),0)/1000::float8 as km FROM osm_ways GROUP BY region`),
      db.execute(sql`SELECT region, count(*)::int as addresses FROM addresses GROUP BY region`),
      db.execute(sql`SELECT region, count(*)::int as milestones FROM highway_milestones GROUP BY region`),
      db.execute(sql`SELECT region, count(*)::int as openings FROM median_crossovers GROUP BY region`),
      db.execute(sql`SELECT category, count(*)::int as n, count(*) FILTER (WHERE (housenumber IS NOT NULL AND street IS NOT NULL) OR full_address IS NOT NULL)::int as tagged, count(*) FILTER (WHERE name IS NOT NULL)::int as named FROM poi_places GROUP BY category`),
    ]);
    rows=q.rows[0] as Record<string,number>;
    for(const r of qWays.rows as Array<{region:string;ways:number;km:number}>) dbRegionWays.set(r.region, {ways: r.ways, km: r.km});
    for(const r of qAddr.rows as Array<{region:string;addresses:number}>) dbRegionAddr.set(r.region, r.addresses);
    for(const r of qMiles.rows as Array<{region:string;milestones:number}>) dbRegionMiles.set(r.region, r.milestones);
    for(const r of qOpens.rows as Array<{region:string;openings:number}>) dbRegionOpens.set(r.region, r.openings);
    poiRows=qPoi.rows as Array<{category:string;n:number;tagged:number;named:number}>;
  }catch{rows=null;}

  const geoById = new Map(f.geofabrikStates.map((g) => [g.id, g]));
  const geofabrikStates = f.geofabrikStates.map((g) => ({
    ...g,
    dbMilestones: dbRegionMiles.get(g.id) ?? 0,
    dbOpenings: dbRegionOpens.get(g.id) ?? 0,
  }));

  // Per-jurisdiction rollup (51 US states+DC + CA + MX)
  const jurisdictionMap = new Map<string, {
    abbr: string; name: string; country: 'US' | 'CA' | 'MX';
    shards: number; shardCities: string[]; dbWays: number; dbAddresses: number; dbRoadKm: number; dbBuildings: number;
    dbMilestones: number; dbOpenings: number; tigerCounties: number; tigerInstalled: number;
    geofabrikStatus: 'INSTALLED_VERIFIED' | 'RECEIPT_CATALOGED' | 'PENDING_EXTERNAL_PBF' | 'OUTSIDE_US_GEOFABRIK';
    geofabrikWays: number; geofabrikEdges: number; geofabrikAddresses: number;
  }>();

  for(const [slug, [abbr, name]] of Object.entries(STATE_SLUG_TO_ABBR)){
    const g = geoById.get(slug);
    jurisdictionMap.set(abbr, {
      abbr, name, country: 'US',
      shards: 0, shardCities: [], dbWays: dbRegionWays.get(slug)?.ways ?? 0, dbAddresses: dbRegionAddr.get(slug) ?? 0, dbRoadKm: dbRegionWays.get(slug)?.km ?? 0, dbBuildings: 0,
      dbMilestones: dbRegionMiles.get(slug) ?? 0, dbOpenings: dbRegionOpens.get(slug) ?? 0,
      tigerCounties: f.tigerByState.get(abbr) ?? 0, tigerInstalled: f.tigerInstalledByState.get(abbr) ?? 0,
      geofabrikStatus: g?.installed ? 'INSTALLED_VERIFIED' : g ? 'RECEIPT_CATALOGED' : 'PENDING_EXTERNAL_PBF',
      geofabrikWays: g?.ways ?? 0, geofabrikEdges: g?.edges ?? 0, geofabrikAddresses: g?.addrCount ?? 0,
    });
  }
  for(const a of f.areas){
    const country=countryForArea(a);
    const jurisdictionKey=country==='US'?a.abbr:`${country}:${a.abbr}`;
    const existing = jurisdictionMap.get(jurisdictionKey);
    const wInfo = dbRegionWays.get(a.id);
    const addrCnt = dbRegionAddr.get(a.id) ?? 0;
    if(existing){
      existing.shards++;
      existing.shardCities.push(a.city);
      existing.dbWays += wInfo?.ways ?? 0;
      existing.dbRoadKm += wInfo?.km ?? 0;
      existing.dbAddresses += addrCnt;
      existing.dbBuildings += a.buildings;
    }else{
      jurisdictionMap.set(jurisdictionKey, {
        abbr: a.abbr, name: a.state, country,
        shards: 1, shardCities: [a.city],
        dbWays: wInfo?.ways ?? 0, dbRoadKm: wInfo?.km ?? 0, dbAddresses: addrCnt, dbBuildings: a.buildings,
        dbMilestones: 0, dbOpenings: 0, tigerCounties: 0, tigerInstalled: 0,
        geofabrikStatus: 'OUTSIDE_US_GEOFABRIK',
        geofabrikWays: 0, geofabrikEdges: 0, geofabrikAddresses: 0,
      });
    }
  }
  const stateCoverage = [...jurisdictionMap.values()].sort((a, b) => a.abbr.localeCompare(b.abbr));
  const usCaSubdivisions = stateCoverage.filter(st => (st.country === 'US' || st.country === 'CA') && st.shards > 0).length;

  const installedGeofabrik = geofabrikStates.filter(row => row.installed);
  const geofabrikDbWays = installedGeofabrik.reduce((n, row) => n + (dbRegionWays.get(row.id)?.ways ?? 0), 0);
  const geofabrikSummary = {
    catalogedStates: geofabrikStates.length,
    totalUsJurisdictions: 51,
    remainingStates: f.remainingStates,
    installedStatePacks: installedGeofabrik.length,
    installedStateIds: installedGeofabrik.map(r=>r.id),
    verifiedSubregions: f.subregions,
    installedWayRecords: sum(installedGeofabrik,r=>r.ways),
    installedAddressNodes: sum(installedGeofabrik.filter(r=>r.addressesVerified),r=>r.addrCount),
    installedBytes: sum(installedGeofabrik,r=>r.bytes + (r.addressesVerified ? r.addrBytes : 0)),
    catalogedWays: f.reference.ways,
    catalogedEdges: f.reference.edges,
    catalogedNodes: f.reference.nodes,
    catalogedAddresses: f.reference.addressNodes,
    catalogedRestrictions: f.reference.restrictions,
    catalogedBytes: f.reference.bytes,
    seededMilestones: rows?.milestones ?? f.reference.milestones,
    seededOpenings: rows?.crossovers ?? f.reference.openings,
    note: f.reference.note,
  };

  // US-only reference ratios must not include Canadian/Mexican records.
  const installedBackboneRows = (await readPublicJson<{regions:Array<{id:string;country?:string}>}>('routing/index.json'))?.regions.filter(r => r.country === 'US' && f.backbone.regionIds.includes(r.id)) ?? [];
  const usAreaIds = new Set([...f.areas.filter(a => countryForArea(a) === 'US').map(a => a.id), ...installedGeofabrik.filter(a => a.id in STATE_SLUG_TO_ABBR).map(a => a.id), ...f.subregions.filter(r=>r.country==='US').map(r=>r.id), ...installedBackboneRows.map(r=>r.id)]);
  let usKm = 0, usAddresses = 0;
  for (const [region, value] of dbRegionWays) if (usAreaIds.has(region)) usKm += Number(value.km) || 0;
  for (const [region, value] of dbRegionAddr) if (usAreaIds.has(region)) usAddresses += Number(value) || 0;
  const measuredAt=new Date().toISOString();
  const pg=rows?{osmWays:rows.ways,geofabrikWays:geofabrikDbWays,addresses:rows.addresses,regionReceipts:rows.import_receipts,highwayMilestones:rows.milestones,medianCrossovers:rows.crossovers,citySectors:rows.sectors,roadPacks:rows.packs,towns:rows.towns,naturalFeatures:rows.natural,pois:rows.pois??0,poiByCategory:Object.fromEntries(poiRows.map(r=>[r.category,{places:r.n,taggedAddress:r.tagged,named:r.named}])),regions:[...dbRegionWays.keys()].sort().join(', ')}:null;
  const realWorldShare={osmWaysVsAllNaRoads:null,addressNodesVsAllPhysicalNaAddresses:null,routableRoadKmPctOfNorthAmerica:pct(rows?.km??null,NA_KM),routableRoadKmPctOfUS:pct(rows?usKm:null,D.usPublicRoadKm),addressPctOfNorthAmerica:pct(rows?.addresses??null,NA_ADDR),addressPctOfUSDeliveryPoints:pct(rows?usAddresses:null,D.usAddresses),usCountiesWithTigerChunk:f.tigerUsInstalled,usTigerRoadFeaturesApprox:f.tigerUsRoads,usCaSubdivisionsWithRoutableShard:usCaSubdivisions,countySourceDirectoryPct:pct(f.countySources,f.countyUniverse),usRoadKm:rows?usKm:null,usAddressNodes:rows?usAddresses:null,note:'US ratios use the DB rows assigned to verified US routing areas. The North America comparison is to US/Canada/Mexico reference totals only (not all of geographic North America). Mapped centreline lengths and tagged nodes are not a survey of physical roads or addresses.',denominators:{...D,northAmericaAddresses:NA_ADDR,northAmericaRoadKm:NA_KM}};
  const ledger={measuredAt,civic,pharmacy24,museums,directedGraphs:f.directedInventory,routing:{cataloged:f.areas.length+f.catalogRegions,installedVerified:f.areas.length,regions:f.areas.map(a=>a.id),addrPacksVerified:f.areas.filter(a=>a.addrCount).length,addrRecords:f.addresses,addrBytes:f.addrBytes,v4Shards:f.areas.length,ways:f.graphWays,edges:f.edges,nodes:f.nodes,bytes:f.graphBytes,restrictionTriples:f.restrictions,restrictionRelations:f.restrictionRelations,restrictionRelationsEnforced:f.enforced,usCaSubdivisionPct:pct(usCaSubdivisions,D.usCanadaSubdivisions)},
  tiger:{cataloged:f.countySources,installedVerified:f.tigerInstalled,usCounties:f.tigerUsInstalled,intlMetros:f.tigerIntlInstalled,roads:f.tigerRoads,usRoads:f.tigerUsRoads,bytes:f.tigerBytes,usCountyPct:Number((100*f.tigerUsInstalled/f.countyUniverse).toFixed(3)),usTigerRoadFeaturePctApprox:Number((100*f.tigerUsRoads/D.usTigerRoadFeaturesApprox).toFixed(4))},
  catalogs:{cachedTerrain:{verified:f.terrainTiles,bytes:f.terrainBytes},starterAerial:{verified:f.aerialWindows,bytes:f.aerialBytes},city:{cataloged:f.cityCatalogCount,present:f.cityPresent,roads:f.cityPresentRoads,bytes:f.cityPresentBytes},packs:{cataloged:f.packFilesCataloged,present:f.packFilesPresent,ways:f.packWays,addresses:f.packAddresses,bytes:f.packBytes},detailedScenes:{cataloged:f.scenesCataloged,present:f.scenesPresent,buildings:f.sceneBuildings,bytes:f.sceneBytes},regionalScenes:{verified:0,footprints:0,recordedHeights:0,bytes:0},structureSeeds:{cataloged:f.seedCataloged,present:f.seedCells,buildings:f.seedBuildings,bytes:f.seedBytes},prisec:{cataloged:f.prisecCataloged,present:f.prisecStates,edges:f.prisecEdges,nodes:f.prisecNodes,km:f.prisecKm,bytes:f.prisecBytes,states:f.prisecVerified}},
  postgres:pg,realWorldPercentages:realWorldShare,naOverview:NA_ROADNET_META,
  fieldAtlas:{neighborhoods:f.areas.length,locations:f.areas.map(a=>`${a.city}, ${a.abbr}`),countySources:f.countySources,countyUniverse:f.countyUniverse,bundledBuildings:f.features,bundledBytes:f.bytes,roadKm:rows?.km??null,wholeStatesInstalled:installedGeofabrik.length,structureSeedCells:f.seedCells,structureSeedBuildings:f.seedBuildings,structureSeedBytes:f.seedBytes},
  upstreamCatalog:f.reference,
   backbone:f.backbone,
   internationalRegional:f.internationalRegional,
   geofabrikSummary,
  geofabrikStates,
  stateCoverage};

  return {
    measuredAt,
    civic,
    pharmacy24,
    museums,
    database:{...pg,status:rows?'ok':'unavailable',osmWays:rows?.ways??null,addresses:rows?.addresses??null,graphRoadKm:rows?.km??null,seededRegions:rows?.import_receipts??null,tigerCountiesInstalled:f.tigerInstalled},
    realWorldShare,
    files:{neighborhoods:f.areas.length,geofabrikRegionsInstalled:installedGeofabrik.map(r=>r.id),internationalRegionalInstalled:f.internationalRegional.map(r=>r.id),geofabrikRegionsCataloged:f.catalogRegions,tigerCountiesInstalled:f.tigerInstalled,tigerCountiesCataloged:f.countySources,buildings:f.features,statesWithNeighborhoods:f.states,bundledBytes:f.bytes,citySectorsPresent:f.cityPresent,citySectorsBytes:f.cityPresentBytes,prisecStates:f.prisecStates,prisecStatesCataloged:f.prisecCataloged,prisecEdges:f.prisecEdges,prisecKm:f.prisecKm,prisecBytes:f.prisecBytes,prisecVerifiedStates:f.prisecVerified},
    internationalRegional:f.internationalRegional,
    geofabrikSummary,
    geofabrikStates,
    stateCoverage,
    ledger,
  };
}
