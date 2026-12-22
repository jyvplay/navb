import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import type { OsmAddressPoint, RoadPackIndex } from '../src/reference/engine/bundledRoadPacks';
import { ROAD_PACKS as EXISTING_PACKS } from '../src/reference/data/geo/roadPacks.generated';
import { compileRoadTile, type OsmElement, type RoadBBox, type RoadTile } from '../src/reference/engine/roadNetwork';
import { decodeTurnMarkings, osmLaneEvidence } from '../src/reference/engine/osmEvidence';

type Extract = { id: string; name: string; areaAliases: string[]; bbox: RoadBBox; file?: string; sourceUrl?: string };
const samples: Extract[] = [
  { id: 'golden-west', name: 'Golden, CO · West', areaAliases: ['Golden', 'CO', 'Colorado'], bbox: [-105.2395, 39.742, -105.213, 39.757] },
  { id: 'golden-east', name: 'Golden, CO · East', areaAliases: ['Golden', 'CO', 'Colorado'], bbox: [-105.215, 39.742, -105.19, 39.757] },
  { id: 'moab', name: 'Moab, UT · Town', areaAliases: ['Moab', 'UT', 'Utah'], bbox: [-109.56, 38.56, -109.52, 38.60] },
  { id: 'moab-north', name: 'Moab, UT · North', areaAliases: ['Moab', 'UT', 'Utah'], bbox: [-109.614, 38.596, -109.526, 38.628] },
  { id: 'moab-corridor', name: 'Moab, UT · US 191 corridor', areaAliases: ['Moab', 'UT', 'Utah'], bbox: [-109.588, 38.572, -109.548, 38.612] },
  { id: 'nyc', name: 'New York, NY · Lower Manhattan', areaAliases: ['Manhattan', 'New York', 'New York City', 'NY', 'SoHo'], bbox: [-74.006, 40.721, -73.993, 40.731] },
  { id: 'denver', name: 'Denver, CO · Downtown', areaAliases: ['Denver', 'CO', 'Colorado'], bbox: [-104.998, 39.742, -104.985, 39.753] },
  { id: 'houston', name: 'Houston, TX · Downtown', areaAliases: ['Houston', 'TX', 'Texas'], bbox: [-95.372, 29.752, -95.351, 29.768] },
  { id: 'sf', name: 'San Francisco, CA · Downtown', areaAliases: ['San Francisco', 'SF', 'CA', 'California'], bbox: [-122.410, 37.784, -122.397, 37.794] },
  { id: 'chicago', name: 'Chicago, IL · Loop', areaAliases: ['Chicago', 'IL', 'Illinois'], bbox: [-87.637, 41.876, -87.618, 41.890] },
  { id: 'dallas', name: 'Dallas, TX · Downtown', areaAliases: ['Dallas', 'TX', 'Texas'], bbox: [-96.808, 32.776, -96.790, 32.792] },
  { id: 'phoenix', name: 'Phoenix, AZ · Downtown', areaAliases: ['Phoenix', 'AZ', 'Arizona'], bbox: [-112.082, 33.445, -112.062, 33.460] },
  { id: 'cary-nc540', name: "Cary, NC · O'Kelly Chapel & NC-540", areaAliases: ['Cary', 'Apex', 'Morrisville', 'Raleigh', 'NC', 'North Carolina'], bbox: [-78.918, 35.804, -78.882, 35.826] },
  { id: 'la', name: 'Los Angeles, CA · Downtown', areaAliases: ['Los Angeles', 'LA', 'CA', 'California'], bbox: [-118.258, 34.044, -118.242, 34.057] },
  { id: 'seattle', name: 'Seattle, WA · Downtown', areaAliases: ['Seattle', 'WA', 'Washington'], bbox: [-122.340, 47.603, -122.326, 47.614] },
  { id: 'boston', name: 'Boston, MA · Downtown', areaAliases: ['Boston', 'MA', 'Massachusetts'], bbox: [-71.064, 42.352, -71.050, 42.362] },
  { id: 'miami', name: 'Miami, FL · Downtown', areaAliases: ['Miami', 'FL', 'Florida'], bbox: [-80.198, 25.768, -80.184, 25.780] },
  { id: 'atlanta', name: 'Atlanta, GA · Downtown', areaAliases: ['Atlanta', 'GA', 'Georgia'], bbox: [-84.396, 33.751, -84.382, 33.763] },
  { id: 'dc', name: 'Washington, DC · Downtown', areaAliases: ['Washington', 'DC', 'District of Columbia'], bbox: [-77.040, 38.894, -77.024, 38.904] },
  { id: 'austin', name: 'Austin, TX · Downtown', areaAliases: ['Austin', 'TX', 'Texas'], bbox: [-97.752, 30.262, -97.737, 30.274] },
  { id: 'philadelphia', name: 'Philadelphia, PA · Center City', areaAliases: ['Philadelphia', 'Philly', 'PA', 'Pennsylvania'], bbox: [-75.170, 39.947, -75.156, 39.957] },
  { id: 'toronto', name: 'Toronto, ON · Downtown', areaAliases: ['Toronto', 'ON', 'Ontario'], bbox: [-79.389, 43.645, -79.375, 43.656] },
  { id: 'montreal', name: 'Montréal, QC · Centre-Ville', areaAliases: ['Montreal', 'Montréal', 'QC', 'Quebec'], bbox: [-73.574, 45.497, -73.560, 45.507] },
  { id: 'vancouver', name: 'Vancouver, BC · Downtown', areaAliases: ['Vancouver', 'BC', 'British Columbia'], bbox: [-123.126, 49.277, -123.111, 49.288] },
  { id: 'cdmx', name: 'Ciudad de México, CDMX · Reforma', areaAliases: ['Mexico City', 'Ciudad de México', 'CDMX', 'MX'], bbox: [-99.172, 19.423, -99.158, 19.434] },
  { id: 'cary-east', name: 'Cary, NC · Eastern connector', areaAliases: ['Cary', 'Morrisville', 'NC', 'North Carolina'], bbox: [-78.891, 35.818, -78.863, 35.840] },
  { id: 'morrisville-davis', name: 'Morrisville / Cary, NC · Davis Drive', areaAliases: ['Morrisville', 'Cary', 'NC', 'North Carolina'], bbox: [-78.871, 35.826, -78.847, 35.843] },
  { id: 'orlando-rollins', name: 'Winter Park / Orlando, FL · Rollins College', areaAliases: ['Winter Park', 'Orlando', 'Rollins College', 'FL', 'Florida'], bbox: [-81.360, 28.587, -81.340, 28.603] },
  { id: 'charlotte', name: 'Charlotte, NC · Uptown', areaAliases: ['Charlotte', 'NC', 'North Carolina'], bbox: [-80.850, 35.220, -80.835, 35.232] },
  { id: 'raleigh', name: 'Raleigh, NC · Downtown', areaAliases: ['Raleigh', 'NC', 'North Carolina'], bbox: [-78.647, 35.774, -78.631, 35.786] },
  { id: 'slc', name: 'Salt Lake City, UT · Downtown', areaAliases: ['Salt Lake City', 'SLC', 'UT', 'Utah'], bbox: [-111.898, 40.761, -111.882, 40.773] },
  { id: 'portland', name: 'Portland, OR · Downtown', areaAliases: ['Portland', 'PDX', 'OR', 'Oregon'], bbox: [-122.684, 45.514, -122.670, 45.525] },
  { id: 'sandiego', name: 'San Diego, CA · Downtown', areaAliases: ['San Diego', 'CA', 'California'], bbox: [-117.168, 32.708, -117.152, 32.720] },
  { id: 'lasvegas', name: 'Las Vegas, NV · Downtown', areaAliases: ['Las Vegas', 'NV', 'Nevada'], bbox: [-115.148, 36.164, -115.133, 36.176] },
  { id: 'minneapolis', name: 'Minneapolis, MN · Downtown', areaAliases: ['Minneapolis', 'MN', 'Minnesota'], bbox: [-93.277, 44.972, -93.261, 44.983] },
  { id: 'nashville', name: 'Nashville, TN · Downtown', areaAliases: ['Nashville', 'TN', 'Tennessee'], bbox: [-86.786, 36.156, -86.770, 36.168] },
  { id: 'ottawa', name: 'Ottawa, ON · Downtown', areaAliases: ['Ottawa', 'ON', 'Ontario'], bbox: [-75.706, 45.417, -75.690, 45.428] },
  { id: 'calgary', name: 'Calgary, AB · Downtown', areaAliases: ['Calgary', 'AB', 'Alberta'], bbox: [-114.078, 51.042, -114.060, 51.053] },
  { id: 'monterrey', name: 'Monterrey, NL · Centro', areaAliases: ['Monterrey', 'Nuevo Leon', 'Nuevo León', 'NL', 'MX'], bbox: [-100.320, 25.664, -100.304, 25.676] },
  { id:'greenlevel', name:'Cary, NC · Green Level Church corridor', areaAliases:['Cary','Green Level','NC','North Carolina'], bbox:[-78.912,35.782,-78.888,35.807] },
  { id:'apex', name:'Apex, NC · Downtown', areaAliases:['Apex','NC','North Carolina'], bbox:[-78.863,35.721,-78.842,35.739] },
  { id:'florence-sc', name:'Florence, SC · Downtown', areaAliases:['Florence','SC','South Carolina'], bbox:[-79.783,34.186,-79.750,34.211] },
  { id:'quebec', name:'Québec City, QC · Old Québec', areaAliases:['Quebec','Quebec City','Québec','QC'], bbox:[-71.230,46.805,-71.208,46.817] },
  { id:'tijuana', name:'Tijuana, BC · Zona Centro', areaAliases:['Tijuana','Baja California','BC','MX'], bbox:[-117.054,32.527,-117.043,32.536] },
  { id:'cary-us64', name:'Cary / Apex, NC · US-64 & NC-540 corridor', areaAliases:['Cary','Apex','NC','North Carolina'], bbox:[-78.908,35.758,-78.878,35.785] },
  { id:'apex-north', name:'Apex, NC · North NC-55 & US-64 connector', areaAliases:['Apex','Cary','NC','North Carolina'], bbox:[-78.882,35.736,-78.854,35.762] },
  { id:'baltimore', name:'Baltimore, MD · Inner Harbor', areaAliases:['Baltimore','MD','Maryland'], bbox:[-76.620,39.282,-76.606,39.293] },
  { id:'pittsburgh', name:'Pittsburgh, PA · Golden Triangle', areaAliases:['Pittsburgh','PA','Pennsylvania'], bbox:[-80.008,40.437,-79.993,40.446] },
  { id:'columbus', name:'Columbus, OH · Downtown', areaAliases:['Columbus','OH','Ohio'], bbox:[-83.007,39.957,-82.993,39.967] },
  { id:'edmonton', name:'Edmonton, AB · Jasper Ave', areaAliases:['Edmonton','AB','Alberta'], bbox:[-113.505,53.537,-113.490,53.546] },
];

const trail = /^(path|footway|track|bridleway|cycleway|steps)$/;
const sha = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');
const root = 'public/packs';
const D2R = Math.PI / 180;
function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * D2R;
  const dLon = (lon2 - lon1) * D2R;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * D2R) * Math.cos(lat2 * D2R) * Math.sin(dLon / 2) ** 2;
  return 6371.0088 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

async function encode<T>(id: string, name: string, data: T) {
  const raw = Buffer.from(JSON.stringify(data));
  if (raw.byteLength > 4 * 1024 * 1024) throw new Error(`${id} ${name} is too large; split its coverage first.`);
  const compressed = deflateRawSync(raw, { level: 9 });
  if (!inflateRawSync(compressed).equals(raw)) throw new Error('Lossless round-trip failed.');
  const sha256 = sha(compressed);
  const file = `${id}.${name}.${sha256.slice(0, 12)}.bin`;
  await writeFile(`${root}/${file}`, compressed);
  return { path: `/packs/${file}`, bytes: compressed.byteLength, rawBytes: raw.byteLength, sha256 };
}

async function readExisting<T>(asset: { path: string; bytes: number; rawBytes: number; sha256: string }): Promise<T> {
  const buf = await readFile(`public${asset.path}`);
  if (buf.length !== asset.bytes || sha(buf) !== asset.sha256) throw new Error(`Existing pack hash mismatch: ${asset.path}`);
  const out = inflateRawSync(buf, { maxOutputLength: asset.rawBytes });
  return JSON.parse(out.toString('utf8')) as T;
}

async function main() {
  const dir = process.argv.find(a => a.startsWith('--input='))?.slice(8);
  const manifest = process.argv.find(a => a.startsWith('--extracts='))?.slice(11);
  const preserveExisting = process.argv.includes('--preserve-existing');
  const existingById = new Map(EXISTING_PACKS.map(p => [p.id, p]));
  const extracts: Extract[] = manifest ? JSON.parse(await readFile(manifest, 'utf8')) : samples;
  if (!extracts.length) throw new Error('No extracts specified.');
  await mkdir(root, { recursive: true });
  const packs: RoadPackIndex[] = [];
  const ways = new Set<number>(), nodes = new Set<number>(), addresses = new Set<number>(), trails = new Set<number>(), laneWays = new Set<number>(), roundabouts = new Set<number>(), signs = new Set<string>();
  let uniqueRoadKm = 0;

  for (const extract of extracts) {
    const { id, name, areaAliases, bbox } = extract;
    if (!/^[a-z0-9-]{1,50}$/.test(id) || packs.some(p => p.id === id) || bbox.length !== 4 || bbox.some(v => !Number.isFinite(v)) || bbox[0] >= bbox[2] || bbox[1] >= bbox[3] || bbox[0] < -180 || bbox[2] > 180 || bbox[1] < -90 || bbox[3] > 90) {
      throw new Error(`Invalid pack index entry ${id}.`);
    }
    const sourceUrl = extract.sourceUrl ?? `https://api.openstreetmap.org/api/0.6/map.json?bbox=${bbox.join(',')}`;
    const candidateFile = extract.file ?? (dir ? `${dir}/watchnav-${id}.osm.json` : undefined);
    let tile: RoadTile;
    let addr: OsmAddressPoint[];
    let roadsAsset: RoadPackIndex['roads'];
    let addrAsset: RoadPackIndex['addresses'];

    if (preserveExisting && (!candidateFile || !existsSync(candidateFile)) && existingById.has(id)) {
      const prev = existingById.get(id)!;
      tile = await readExisting<RoadTile>(prev.roads);
      addr = await readExisting<OsmAddressPoint[]>(prev.addresses);
      roadsAsset = prev.roads;
      addrAsset = prev.addresses;
    } else {
      let raw: string;
      if (candidateFile) raw = await readFile(candidateFile, 'utf8');
      else {
        if (manifest) throw new Error('Custom extracts must reference an on-disk OSM JSON file.');
        const response = await fetch(sourceUrl, { signal: AbortSignal.timeout(60_000), headers: { 'User-Agent': 'WatchNav regional data refresh' } });
        if (!response.ok) throw new Error(`${id}: HTTP ${response.status}`);
        raw = await response.text();
        await new Promise(resolve => setTimeout(resolve, 1100));
      }
      const doc = JSON.parse(raw) as { elements: OsmElement[]; remark?: string; osm3s?: { timestamp_osm_base?: string } };
      if (doc.remark) throw new Error(`${id}: partial extract: ${doc.remark}`);
      tile = compileRoadTile(doc.elements, bbox);
      const rawProbe = Buffer.byteLength(JSON.stringify(tile));
      if (rawProbe > 4 * 1024 * 1024) {
        console.warn(`skip ${id}: compiled topology ${rawProbe} bytes exceeds the 4 MiB pack budget`);
        continue;
      }
      tile.downloadedAt = undefined;
      const snapshot = Date.parse(doc.osm3s?.timestamp_osm_base ?? '');
      if (Number.isFinite(snapshot)) tile.downloadedAt = snapshot;
      addr = doc.elements.flatMap((el): OsmAddressPoint[] => {
        const t = el.tags;
        if (el.type !== 'node' || !t?.['addr:street']?.trim() || !t['addr:housenumber']?.trim()) return [];
        const { lat, lon } = el;
        if (lat === undefined || lon === undefined || lon < bbox[0] || lon > bbox[2] || lat < bbox[1] || lat > bbox[3]) return [];
        return [{ id: el.id, lat, lon, street: t['addr:street'].trim(), number: t['addr:housenumber'].trim(), city: t['addr:city'], region: t['addr:state'] ?? t['addr:province'], postcode: t['addr:postcode'] }];
      });
      roadsAsset = await encode(id, 'roads', tile);
      addrAsset = await encode(id, 'addresses', addr);
    }

    const nodeMap = new Map<number, [number, number]>();
    for (const n of tile.nodes) {
      nodes.add(n[0]);
      nodeMap.set(n[0], [n[1], n[2]]);
    }
    for (const a of addr) addresses.add(a.id);
    for (const p of tile.signs ?? []) signs.add(p.id);
    let trailWays = 0, marked = 0;
    for (const w of tile.ways) {
      const isNewWay = !ways.has(w.id);
      ways.add(w.id);
      if (isNewWay) {
        for (let i = 1; i < w.nodes.length; i++) {
          const p0 = nodeMap.get(w.nodes[i - 1]);
          const p1 = nodeMap.get(w.nodes[i]);
          // Clip measured km strictly to the pack's real surveyed bbox (exclude out-of-bounds recursed tail nodes).
          if (
            p0 && p1 &&
            p0[1] >= bbox[0] && p0[1] <= bbox[2] && p0[0] >= bbox[1] && p0[0] <= bbox[3] &&
            p1[1] >= bbox[0] && p1[1] <= bbox[2] && p1[0] >= bbox[1] && p1[0] <= bbox[3]
          ) {
            uniqueRoadKm += haversineKm(p0[0], p0[1], p1[0], p1[1]);
          }
        }
      }
      if (trail.test(w.tags.highway ?? '')) { trails.add(w.id); trailWays++; }
      if (w.tags.junction === 'roundabout' || w.tags.junction === 'circular') roundabouts.add(w.id);
      if ([1, -1].some(d => decodeTurnMarkings(osmLaneEvidence(w.tags, d as 1 | -1, w.id).turnLanes).some(l => l.indications.length))) { laneWays.add(w.id); marked++; }
    }
    packs.push({
      id, name, areaAliases, bbox, sourceUrl,
      nodes: tile.nodes.length, ways: tile.ways.length, addressCount: addr.length,
      trailWays, laneWays: marked, controlPoints: tile.signs?.length ?? 0,
      roads: roadsAsset, addresses: addrAsset,
    });
  }

  const totals = {
    packs: packs.length,
    uniqueWays: ways.size,
    uniqueNodes: nodes.size,
    uniqueRoadKm: Math.round(uniqueRoadKm * 10) / 10,
    uniqueAddresses: addresses.size,
    uniqueTrails: trails.size,
    uniqueLaneWays: laneWays.size,
    uniqueRoundabouts: roundabouts.size,
    uniqueSigns: signs.size,
    bytes: packs.reduce((n, p) => n + p.roads.bytes + p.addresses.bytes, 0),
  };
  const path = 'src/reference/data/geo/roadPacks.generated.ts';
  const header = (await readFile(path, 'utf8')).split('export const ROAD_PACKS:')[0];
  await writeFile(path, `${header}export const ROAD_PACKS: RoadPackIndex[] = ${JSON.stringify(packs, null, 2)};\nexport const ROAD_PACK_TOTALS = ${JSON.stringify(totals)};\n`);
  const files = packs.flatMap(p => [p.roads.path, p.addresses.path]);
  await writeFile(`${root}/index.json`, `${JSON.stringify({ version: 1, files }, null, 2)}\n`);
  for (const f of await readdir(root)) {
    if (/^[a-z0-9-]+\.(?:roads|addresses)\.[a-f0-9]{12}\.(?:deflate|bin)$/.test(f) && !files.includes(`/packs/${f}`)) {
      await unlink(`${root}/${f}`);
    }
  }
  console.log(totals);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
