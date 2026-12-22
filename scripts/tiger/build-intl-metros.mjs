#!/usr/bin/env node
/**
 * Builds TGR1 offline street chunks for major North American international metros:
 *   - Toronto, ON (Canada)
 *   - Mexico City, CDMX (Mexico)
 *   - Vancouver, BC (Canada)
 *
 * Uses polite, bounded OpenStreetMap Overpass queries (ODbL © OpenStreetMap contributors)
 * and writes SHA-256-verified TGR1 binary chunks into public/tiger/ + updates public/tiger/index.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { tgr1RawToTgr2Packed, packedToTgr1Raw } from '../lib/tgr-codec.mjs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT_DIR = path.join(ROOT, 'public/tiger');
const CELL_DEG = 0.02;

const INTL_METROS = [
  {
    rank: 201, fips: 'CA-TOR', metro: 'Toronto', county: 'Toronto, ON (Canada)', country: 'CA',
    bbox: [43.58, -79.64, 43.86, -79.11],
  },
  {
    rank: 202, fips: 'MX-CDMX', metro: 'Mexico City', county: 'Ciudad de México, CDMX (Mexico)', country: 'MX',
    bbox: [19.24, -99.32, 19.58, -98.96],
  },
  {
    rank: 203, fips: 'CA-VAN', metro: 'Vancouver', county: 'Metro Vancouver, BC (Canada)', country: 'CA',
    bbox: [49.14, -123.27, 49.36, -122.74],
  },
];

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

function hwToClass(hw) {
  if (hw === 'motorway' || hw === 'trunk') return 0;
  if (hw === 'primary' || hw === 'secondary') return 1;
  if (hw === 'tertiary' || hw === 'residential' || hw === 'unclassified' || hw === 'living_street') return 2;
  if (hw?.endsWith('_link')) return 3;
  if (hw === 'service') return 4;
  if (hw === 'track') return 5;
  if (hw === 'footway' || hw === 'cycleway' || hw === 'path') return 6;
  return 7;
}

async function fetchOsmRoads(entry) {
  const [s, w, n, e] = entry.bbox;
  const query = `[out:json][timeout:60];way["highway"~"^(motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link)$"](${s},${w},${n},${e});out geom;`;
  let lastErr = new Error('Overpass unavailable');
  for (const ep of OVERPASS_ENDPOINTS) {
    try {
      const res = await fetch(ep, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': 'AdvOSM-WatchNav/1.0 (intl metro builder)' },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(75_000),
      });
      if (!res.ok) { lastErr = new Error(`${ep} HTTP ${res.status}`); continue; }
      const json = await res.json();
      if (Array.isArray(json.elements) && json.elements.length > 50) return json.elements;
      lastErr = new Error(`${ep} returned ${json.elements?.length ?? 0} elements`);
    } catch (err) { lastErr = err; }
  }
  throw lastErr;
}

function buildTgr(entry, elements) {
  const strings = [''];
  const stringIdx = new Map([['', 0]]);
  const intern = (s) => { let i = stringIdx.get(s); if (i === undefined) { i = strings.length; strings.push(s); stringIdx.set(s, i); } return i; };
  const nameIdx = [], cls = [], partStart = [0], deltas = [], roadBoxes = [];
  const clsCounts = new Array(8).fill(0);
  let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180, points = 0;

  for (const el of elements) {
    if (el.type !== 'way' || !Array.isArray(el.geometry) || el.geometry.length < 2) continue;
    const c = hwToClass(el.tags?.highway);
    const label = el.tags?.name || el.tags?.ref || '';
    nameIdx.push(intern(label));
    cls.push(c);
    clsCounts[c]++;
    let bMinLat = 90, bMaxLat = -90, bMinLon = 180, bMaxLon = -180;
    let prevLat = 0, prevLon = 0;
    for (let j = 0; j < el.geometry.length; j++) {
      const lat = Math.round(el.geometry[j].lat * 1e6);
      const lon = Math.round(el.geometry[j].lon * 1e6);
      if (j === 0) deltas.push(lat, lon);
      else deltas.push(lat - prevLat, lon - prevLon);
      prevLat = lat; prevLon = lon;
      const la = lat / 1e6, lo = lon / 1e6;
      if (la < bMinLat) bMinLat = la; if (la > bMaxLat) bMaxLat = la;
      if (lo < bMinLon) bMinLon = lo; if (lo > bMaxLon) bMaxLon = lo;
    }
    points += el.geometry.length;
    partStart.push(points);
    roadBoxes.push([bMinLat, bMinLon, bMaxLat, bMaxLon]);
    if (bMinLat < minLat) minLat = bMinLat; if (bMaxLat > maxLat) maxLat = bMaxLat;
    if (bMinLon < minLon) minLon = bMinLon; if (bMaxLon > maxLon) maxLon = bMaxLon;
  }

  const R = nameIdx.length;
  const cols = Math.max(1, Math.ceil((maxLon - minLon) / CELL_DEG));
  const rows = Math.max(1, Math.ceil((maxLat - minLat) / CELL_DEG));
  const cellLists = Array.from({ length: cols * rows }, () => []);
  for (let r = 0; r < R; r++) {
    const [a, b, c, d] = roadBoxes[r];
    const x0 = Math.min(cols - 1, Math.floor((b - minLon) / CELL_DEG));
    const x1 = Math.min(cols - 1, Math.floor((d - minLon) / CELL_DEG));
    const y0 = Math.min(rows - 1, Math.floor((a - minLat) / CELL_DEG));
    const y1 = Math.min(rows - 1, Math.floor((c - minLat) / CELL_DEG));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) cellLists[y * cols + x].push(r);
  }
  const cellStart = [0], cellRoad = [];
  for (const list of cellLists) { for (const r of list) cellRoad.push(r); cellStart.push(cellRoad.length); }

  const header = {
    format: 'TGR1', version: 1, fips: entry.fips, county: entry.county, metro: entry.metro, rank: entry.rank,
    source: 'OpenStreetMap (ODbL) arterial/main-street extract',
    roads: R, points, bbox: [minLat, minLon, maxLat, maxLon], cellDeg: CELL_DEG, cols, rows,
    classCounts: { primary: clsCounts[0], secondary: clsCounts[1], local: clsCounts[2], ramp: clsCounts[3], service: clsCounts[4], vehicularTrail: clsCounts[5], walkway: clsCounts[6], other: clsCounts[7] },
    strings,
  };
  const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const sections = [Uint32Array.from(nameIdx), Uint8Array.from(cls), Uint32Array.from(partStart), Int32Array.from(deltas), Uint32Array.from(cellStart), Uint32Array.from(cellRoad)];
  const parts = [];
  for (const arr of sections) { const b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength); parts.push(b, Buffer.alloc((8 - (b.length % 8)) % 8)); }
  const prefix = Buffer.alloc(8); prefix.write('TGR1', 0, 'ascii'); prefix.writeUInt32LE(headerBytes.length, 4);
  const raw = Buffer.concat([prefix, headerBytes, ...parts]);
  const packed = tgr1RawToTgr2Packed(raw).packed; // lossless TGR2, verified byte-exact against TGR1
  if (!Buffer.from(packedToTgr1Raw(packed)).equals(raw)) throw new Error('lossless round-trip failed');
  return { header, raw, packed };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const indexPath = path.join(OUT_DIR, 'index.json');
  const index = fs.existsSync(indexPath) ? JSON.parse(fs.readFileSync(indexPath, 'utf8')) : { version: 1, source: 'TIGER 2024 + OSM Intl', scope: '', counties: [] };
  const map = new Map();
  for (const c of index.counties || []) {
    const abs = path.join(ROOT, 'public', String(c.file || '').replace(/^\/+/, ''));
    const ok = fs.existsSync(abs) && fs.statSync(abs).size === c.bytes;
    map.set(c.fips, { ...c, installed: ok });
  }
  const failures = [];
  for (const entry of INTL_METROS) {
    if (map.get(entry.fips)?.installed) { console.log(`${entry.metro}: already built`); continue; }
    const t0 = Date.now();
    try {
      const elements = await fetchOsmRoads(entry);
      const built = buildTgr(entry, elements);
      const sha = crypto.createHash('sha256').update(built.packed).digest('hex');
      const file = `${entry.fips}.${sha.slice(0, 12)}.tgr.bin`;
      fs.writeFileSync(path.join(OUT_DIR, file), built.packed);
      map.set(entry.fips, {
        fips: entry.fips, county: entry.county, metro: entry.metro, rank: entry.rank, file: `/tiger/${file}`,
        bytes: built.packed.length, rawBytes: built.raw.length, sha256: sha, roads: built.header.roads, points: built.header.points,
        bbox: built.header.bbox, classCounts: built.header.classCounts, source: 'OSM_ODBL', country: entry.country, installed: true,
      });
      console.log(`${entry.rank}. ${entry.county}: ${built.header.roads.toLocaleString()} roads · ${(built.packed.length / 1048576).toFixed(2)} MiB · ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    } catch (err) {
      failures.push({ fips: entry.fips, metro: entry.metro, error: String(err.message || err) });
      console.error(`${entry.metro}: FAILED ${err.message || err}`);
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  const counties = [...map.values()].sort((a, b) => (a.rank ?? 9999) - (b.rank ?? 9999));
  fs.writeFileSync(indexPath, JSON.stringify({ ...index, counties }, null, 1) + '\n');
  console.log(JSON.stringify({ totalCounties: counties.length, intlBuilt: INTL_METROS.filter(m => map.has(m.fips)).length, failures }, null, 2));
}

main().catch((err) => { console.error(err); process.exit(1); });
