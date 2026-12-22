#!/usr/bin/env node
/**
 * Rebuild bounded city main-street chunks from OpenStreetMap and write only the
 * files that decode. Catalog rows whose payloads are absent stay installed:false.
 *
 *   node --import tsx scripts/rebuild-hosted-mainstreets.mjs [limit]
 *
 * Does not download a state or continental extract. Each city uses its existing
 * catalog bbox (already a downtown window). Named residential streets are included
 * when the reply stays under the byte budget; otherwise the arterial+tertiary query
 * is kept and the subtitle says so.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { compileOsmElementsOnDevice } from '../src/reference/engine/otaMapSync.ts';
import { encodeCitySectorBytes } from '../src/reference/engine/cityCodec.ts';
import { decodeCitySectorBytes } from '../src/reference/engine/cityCodec.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TS = path.join(ROOT, 'src/reference/data/geo/cityMainStreets.generated.ts');
const OUT = path.join(ROOT, 'public/city');
const ENDPOINTS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
];
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function readIndex() {
  const src = fs.readFileSync(TS, 'utf8');
  const m = src.match(/CITY_SECTOR_INDEX: CitySectorIndexEntry\[\] = (\[[\s\S]*?\]);\s*\n/);
  if (!m) throw new Error('city index not found');
  return JSON.parse(m[1]);
}

function writeIndex(index, note) {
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
  const banner = `rebuild-hosted-mainstreets.mjs ${new Date().toISOString()} — hosted files only are installed:true`;
  fs.writeFileSync(TS, `/* eslint-disable */
// AUTO-GENERATED — ${banner}
// Real OpenStreetMap (ODbL) main streets. Each hosted city is one lossless chunk under public/city/.
// installed:false means the catalog bbox is known and the payload is NOT in this workspace.
export interface CitySectorAsset { path: string; bytes: number; sha256: string }
export interface CitySectorIndexEntry { id: string; name: string; bbox: [number, number, number, number]; roads: number; installed?: boolean; asset: CitySectorAsset }
export const CITY_SECTOR_INDEX: CitySectorIndexEntry[] = ${JSON.stringify(index)};
export const CITY_STORE_TOTALS = ${JSON.stringify(totals)};
`);
  fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify({
    version: 1,
    files: index.map((e) => e.asset.path),
    installedFiles: installed.map((e) => e.asset.path),
    measuredAt: new Date().toISOString(),
  }, null, 2) + '\n');
}

function withGeom(elements) {
  const out = [];
  let synth = -1;
  for (const el of elements) {
    if (el.type === 'way' && Array.isArray(el.geometry) && el.geometry.length >= 2) {
      const ids = [];
      const closed = el.geometry.length > 2 && el.geometry[0].lat === el.geometry.at(-1).lat && el.geometry[0].lon === el.geometry.at(-1).lon;
      const geom = closed ? el.geometry.slice(0, -1) : el.geometry;
      for (const g of geom) {
        const id = synth--;
        ids.push(id);
        out.push({ type: 'node', id, lat: g.lat, lon: g.lon });
      }
      if (closed) ids.push(ids[0]);
      out.push({ type: 'way', id: el.id, tags: el.tags, nodes: ids });
    } else if (el.type === 'node' && el.lat != null) {
      out.push(el);
    }
  }
  return out;
}

async function overpass(query) {
  let last = 'no endpoint';
  for (const ep of ENDPOINTS) {
    try {
      const res = await fetch(ep, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          'User-Agent': 'WatchNav/26 bounded city main-street rebuild',
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(40_000),
      });
      if (!res.ok) { last = `${ep} HTTP ${res.status}`; continue; }
      const text = await res.text();
      if (text.length > 12_000_000 || text.startsWith('<')) { last = `${ep} oversized or html`; continue; }
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed.elements) && parsed.elements.length) return parsed.elements;
      last = `${ep} empty`;
    } catch (err) {
      last = `${ep} ${err.message || err}`;
    }
  }
  throw new Error(last);
}

function queryFor(bbox, residential) {
  const [s, w, n, e] = bbox;
  const box = `${s},${w},${n},${e}`;
  const hw = residential
    ? 'motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street'
    : 'motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link';
  return `[out:json][timeout:35];(way["highway"~"^(${hw})$"](${box});node["highway"~"^(motorway_junction|traffic_signals|stop|give_way)$"](${box}););out geom;`;
}

async function buildOne(entry) {
  let residential = true;
  let elements;
  try {
    elements = await overpass(queryFor(entry.bbox, true));
  } catch (err) {
    residential = false;
    elements = await overpass(queryFor(entry.bbox, false));
    if (!elements) throw err;
  }
  const adapted = withGeom(elements);
  const label = residential
    ? `OSM main streets incl. named residential, retrieved ${new Date().toISOString().slice(0, 10)}; not every street`
    : `OSM arterial and tertiary streets, retrieved ${new Date().toISOString().slice(0, 10)}; residential reply exceeded the budget`;
  const compiled = compileOsmElementsOnDevice(adapted, entry.id, entry.name, label, { controlsSurveyed: true });
  if (!compiled.roadMeta?.length) throw new Error('no roads');
  const packed = encodeCitySectorBytes(compiled, 5);
  const decoded = decodeCitySectorBytes(packed);
  if (decoded.id !== entry.id || decoded.roadMeta.length !== compiled.roadMeta.length) throw new Error('round trip failed');
  const hash = sha256(packed);
  const file = `${entry.id}.${hash.slice(0, 12)}.deflate`;
  fs.writeFileSync(path.join(OUT, file), packed);
  return {
    ...entry,
    bbox: compiled.bbox,
    roads: compiled.roadMeta.length,
    installed: true,
    asset: { path: `/city/${file}`, bytes: packed.length, sha256: hash },
  };
}

const GOLDEN = {
  id: 'city_golden',
  name: 'Golden Main Streets, CO',
  bbox: [39.712, -105.242, 39.772, -105.178],
  roads: 0,
  installed: false,
  asset: { path: '/city/city_golden.pending.deflate', bytes: 0, sha256: '' },
};

const limit = Number(process.argv[2] || 36);
const index = readIndex();
if (!index.some((e) => e.id === 'city_golden')) index.unshift(GOLDEN);
for (const entry of index) {
  const rel = String(entry.asset?.path || '').replace(/^\//, '');
  const abs = path.join(ROOT, 'public', rel);
  let ok = false;
  if (entry.asset?.sha256 && fs.existsSync(abs)) {
    const buf = fs.readFileSync(abs);
    ok = buf.length === entry.asset.bytes && sha256(buf) === entry.asset.sha256;
  }
  entry.installed = ok;
}
writeIndex(index, 'flags synced to files before rebuild');

const wanted = [];
const golden = index.find((e) => e.id === 'city_golden');
if (golden && !golden.installed) wanted.push(golden);
for (const entry of index) {
  if (wanted.length >= limit) break;
  if (entry.installed || wanted.includes(entry)) continue;
  if (/city_(nyc|lax|chi|phx|phl|sea|den|bos|atl|slc|tor|van|mex|rdu|was|dal|hou|mia|msp|dtw|stl|pdx|san|sat|aus|mke|cle|pit|bwi|nsh)/.test(entry.id) || entry.id.endsWith('_loc')) wanted.push(entry);
}
for (const entry of index) {
  if (wanted.length >= limit) break;
  if (!entry.installed && !wanted.includes(entry)) wanted.push(entry);
}

let built = 0;
const failures = [];
for (const entry of wanted) {
  process.stdout.write(`BUILD ${entry.id} ... `);
  try {
    const next = await buildOne(entry);
    Object.assign(entry, next);
    built++;
    writeIndex(index, `hosted ${built} this run`);
    console.log(`${next.roads} roads · ${next.asset.bytes} B · residential=${next.residential}`);
  } catch (err) {
    entry.installed = false;
    failures.push({ id: entry.id, error: String(err.message || err) });
    console.log('FAIL', err.message || err);
  }
  await new Promise((r) => setTimeout(r, 1200));
}
writeIndex(index, `hosted ${index.filter((e) => e.installed).length} of ${index.length}`);
console.log(JSON.stringify({ built, hosted: index.filter((e) => e.installed).length, catalog: index.length, failures: failures.slice(0, 12) }, null, 2));
