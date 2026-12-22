/**
 * Build real City Codec v5 main-street packs (public/city/*.bin) from the installed local WNG5 OSM routing
 * graphs (public/routing/*.graph.bin) and neighborhood snapshots (data/neighborhoods/*.json) without needing
 * external Overpass network access.
 *
 *   npx tsx scripts/build-city-mainstreets-local.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { decodeCitySectorBytes, encodeCitySectorBytes } from '../src/reference/engine/cityCodec';
import { decodeSignedRoadGraph, type SignedRoadGraph } from '../src/reference/engine/geofabrikGraph';
import { compileOsmElementsOnDevice, type RawOsmElement } from '../src/reference/engine/otaMapSync';

const ROOT = process.cwd();
const TS = path.join(ROOT, 'src/reference/data/geo/cityMainStreets.generated.ts');
const OUT = path.join(ROOT, 'public/city');
const ROUTING_DIR = path.join(ROOT, 'public/routing');

interface CityEntry {
  id: string;
  name: string;
  bbox: [number, number, number, number];
  roads: number;
  installed?: boolean;
  asset: { path: string; bytes: number; sha256: string };
}

function readCityIndex(): CityEntry[] {
  const src = fs.readFileSync(TS, 'utf8');
  const m = src.match(/CITY_SECTOR_INDEX:\s*CitySectorIndexEntry\[\]\s*=\s*(\[[\s\S]*?\]);/);
  if (!m) throw new Error('CITY_SECTOR_INDEX not found');
  return JSON.parse(m[1]);
}

function writeCityIndex(index: CityEntry[], note: string): void {
  fs.mkdirSync(OUT, { recursive: true });
  const installed = index.filter((e) => e.installed === true);
  const totals = {
    sectors: index.length,
    installed: installed.length,
    roads: installed.reduce((n, e) => n + (e.roads || 0), 0),
    bytes: installed.reduce((n, e) => n + (e.asset?.bytes || 0), 0),
    rawJsonBytes: null,
    note,
  };
  const banner = `build-city-mainstreets-local.ts ${new Date().toISOString()} — hosted files only are installed:true`;
  fs.writeFileSync(
    TS,
    `/* eslint-disable */\n// AUTO-GENERATED — ${banner}\n// Real OpenStreetMap (ODbL) main streets. Each hosted city is one lossless chunk under public/city/.\n// installed:false means the catalog bbox is known and the payload is NOT in this workspace.\nexport interface CitySectorAsset { path: string; bytes: number; sha256: string }\nexport interface CitySectorIndexEntry { id: string; name: string; bbox: [number, number, number, number]; roads: number; installed?: boolean; asset: CitySectorAsset }\nexport const CITY_SECTOR_INDEX: CitySectorIndexEntry[] = ${JSON.stringify(index)};\nexport const CITY_STORE_TOTALS = ${JSON.stringify(totals)};\n`,
  );
  fs.writeFileSync(
    path.join(OUT, 'index.json'),
    JSON.stringify(
      {
        version: 1,
        files: index.map((e) => e.asset.path),
        installedFiles: installed.map((e) => e.asset.path),
        measuredAt: new Date().toISOString(),
      },
      null,
      2,
    ) + '\n',
  );
}

const boxesOverlap = (a: [number, number, number, number], b: [number, number, number, number]) =>
  a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];

function main() {
  const cities = readCityIndex();
  const routingIdx = JSON.parse(fs.readFileSync(path.join(ROUTING_DIR, 'index.json'), 'utf8')) as {
    regions: Array<{ id: string; file: string; bytes: number; sha256: string; installed?: boolean; scope?: string; tier?: string; bbox: [number, number, number, number] }>;
  };
  const installedShards = routingIdx.regions.filter(
    (r) => r.installed === true && r.file && fs.existsSync(path.join(ROUTING_DIR, r.file)),
  );
  const graphCache = new Map<string, SignedRoadGraph>();
  const getGraph = (id: string, file: string): SignedRoadGraph | null => {
    const hit = graphCache.get(id);
    if (hit) return hit;
    try {
      const g = decodeSignedRoadGraph(new Uint8Array(fs.readFileSync(path.join(ROUTING_DIR, file))));
      if (graphCache.size >= 18) graphCache.delete(graphCache.keys().next().value!);
      graphCache.set(id, g);
      return g;
    } catch {
      return null;
    }
  };

  let built = 0;
  for (const city of cities) {
    const [s, w, n, e] = city.bbox;
    const matching = installedShards
      .filter((r) => Array.isArray(r.bbox) && boxesOverlap(r.bbox, city.bbox))
      .sort((a, b) => {
        const rank = (x: typeof a) =>
          x.scope === 'neighborhood' ? 0 : x.tier === 'metro-local' || x.scope === 'subregion' ? 1 : x.scope === 'backbone' ? 3 : 2;
        return rank(a) - rank(b) || a.bytes - b.bytes;
      })
      .slice(0, 3);
    if (!matching.length) {
      city.installed = false;
      continue;
    }

    const elements: RawOsmElement[] = [];
    const seenWays = new Set<number>();
    let synthNodeId = -1;
    let waysAdded = 0;

    for (const shard of matching) {
      const g = getGraph(shard.id, shard.file);
      if (!g) continue;
      for (let edge = 0; edge < g.edges; edge++) {
        if (waysAdded >= 2800) break;
        const u = g.from[edge], v = g.to[edge];
        const uLat = g.lat[u], uLon = g.lon[u], vLat = g.lat[v], vLon = g.lon[v];
        if (Math.max(uLat, vLat) < s || Math.min(uLat, vLat) > n) continue;
        if (Math.max(uLon, vLon) < w || Math.min(uLon, vLon) > e) continue;
        const wid = g.wayId[edge] > 0 ? g.wayId[edge] : edge + 1;
        const key = wid * 65536 + (edge & 65535);
        if (seenWays.has(key)) continue;
        seenWays.add(key);

        const nodeIds: number[] = [];
        const pushPt = (la: number, lo: number) => {
          const nid = synthNodeId--;
          nodeIds.push(nid);
          elements.push({ type: 'node', id: nid, lat: la, lon: lo });
        };
        pushPt(uLat, uLon);
        if (g.shapeStart && g.shapeLatDelta && g.shapeLonDelta) {
          const s0 = g.shapeStart[edge], s1 = g.shapeStart[edge + 1];
          let la = Math.round(uLat * 1e7), lo = Math.round(uLon * 1e7);
          for (let k = s0; k < s1; k++) {
            la += g.shapeLatDelta[k];
            lo += g.shapeLonDelta[k];
            pushPt(la / 1e7, lo / 1e7);
          }
        }
        pushPt(vLat, vLon);

        const hw = g.classes[g.cls[edge]] || 'secondary';
        const name = g.strings[g.nameIdx[edge]] || '';
        const ref = g.strings[g.refIdx[edge]] || '';
        const fl = g.flags[edge] || 0;
        const tags: Record<string, string> = { highway: hw };
        if (name) tags.name = name;
        if (ref) tags.ref = ref;
        if ((fl & 3) === 1) tags.oneway = 'yes';
        else if ((fl & 3) === 2) tags.oneway = '-1';
        if (fl & 4) tags.bridge = 'yes';
        elements.push({ type: 'way', id: wid, nodes: nodeIds, tags });
        waysAdded++;
      }
    }

    if (waysAdded < 3) {
      city.installed = false;
      continue;
    }

    try {
      const label = `OSM roads from verified WNG5 extracts (${matching.map((m) => m.id).join(', ')})`;
      const compiled = compileOsmElementsOnDevice(elements, city.id, city.name, label, { controlsSurveyed: false });
      if (!compiled.roadMeta?.length) {
        city.installed = false;
        continue;
      }
      const packed = encodeCitySectorBytes(compiled, 5);
      const decoded = decodeCitySectorBytes(packed);
      if (decoded.id !== city.id || decoded.roadMeta.length !== compiled.roadMeta.length) {
        throw new Error('City sector round-trip verification failed');
      }
      const hash = crypto.createHash('sha256').update(packed).digest('hex');
      const file = `${city.id}.${hash.slice(0, 12)}.bin`;
      fs.mkdirSync(OUT, { recursive: true });
      fs.writeFileSync(path.join(OUT, file), packed);
      city.bbox = compiled.bbox;
      city.roads = compiled.roadMeta.length;
      city.installed = true;
      city.asset = { path: `/city/${file}`, bytes: packed.length, sha256: hash };
      built++;
    } catch {
      city.installed = false;
    }
  }

  writeCityIndex(cities, `Actual size/hash-verified local files built from verified WNG5 extracts (${built} of ${cities.length} cities).`);
  console.log(JSON.stringify({ built, total: cities.length, totalRoads: cities.filter((c) => c.installed).reduce((a, b) => a + b.roads, 0) }));
}
main();
