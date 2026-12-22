#!/usr/bin/env node
/**
 * expand-local-streets.mjs — adds the *local* street grid (tertiary + residential + unclassified + service,
 * plus links) of the largest North American metros to src/reference/data/geo/cityMainStreets.generated.ts as separate
 * lazily-decoded sectors (`city_<id>_loc`), so arbitrary A→B inside those metros can be routed fully offline
 * at street level — the last mile that arterial-only sectors could not cover.
 *
 * - One Overpass query per metro (polite, cached in .cache/overpass/<id>_loc.json; reruns never re-hit servers).
 * - Class mapping matches engine/otaMapSync.ts exactly: tertiary → D, residential/unclassified → E.
 * - Ways without name/ref keep their OSM way id; nothing is invented.
 * - The existing arterial sector of the same metro is untouched; the router merges overlapping sectors
 *   (getRoutingSectorFor) and shared OSM vertices join the two graphs automatically.
 *
 * Usage: node scripts/expand-local-streets.mjs [--only=city_den,city_nyc] [--max=10]
 */
import fs from 'node:fs';
import path from 'node:path';
import { readCityStore, writeCityStore } from './lib/city-store.mjs';
import { laneSpec } from './lib/lanes.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const CITY_FILE = path.join(ROOT, 'src/reference/data/geo/cityMainStreets.generated.ts');
const CACHE = path.join(ROOT, '.cache/overpass');
fs.mkdirSync(CACHE, { recursive: true });
const args = Object.fromEntries(process.argv.slice(2).map(a => { const m = a.match(/^--([^=]+)=(.*)$/); return m ? [m[1], m[2]] : [a.replace(/^--/, ''), true]; }));
const ONLY = args.only ? new Set(String(args.only).split(',')) : null;
const MAX = Number(args.max ?? 999);
const SCALE = 100000;
const ENDPOINTS = ['https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass-api.de/api/interpreter'];
const HALF = 0.026; // ~±2.9 km core — the walkable/driving last-mile area around the arterial sector

// id, label, lat, lon — largest metros first (matches build-city-streets.mjs CITIES)
const METROS = [
  ['nyc', 'New York City', 40.7484, -73.9857], ['lax', 'Los Angeles', 34.0522, -118.2437], ['chi', 'Chicago', 41.8781, -87.6298],
  ['phx', 'Phoenix', 33.4484, -112.074], ['phl', 'Philadelphia', 39.9526, -75.1652], ['sat', 'San Antonio', 29.4241, -98.4936],
  ['san', 'San Diego', 32.7157, -117.1611], ['dal', 'Dallas', 32.7767, -96.797], ['aus', 'Austin', 30.2672, -97.7431],
  ['jax', 'Jacksonville', 30.3322, -81.6557], ['cmh', 'Columbus', 39.9612, -82.9988], ['clt', 'Charlotte', 35.2271, -80.8431],
  ['ind', 'Indianapolis', 39.7684, -86.1581], ['sea', 'Seattle', 47.6062, -122.3321], ['den', 'Denver', 39.7392, -104.9903],
  ['bos', 'Boston', 42.3601, -71.0589], ['nsh', 'Nashville', 36.1627, -86.7816], ['det', 'Detroit', 42.3314, -83.0458],
  ['pdx', 'Portland', 45.5152, -122.6784], ['las', 'Las Vegas', 36.1699, -115.1398], ['mia', 'Miami', 25.7617, -80.1918],
  ['atl', 'Atlanta', 33.749, -84.388], ['msp', 'Minneapolis', 44.9778, -93.265], ['nol', 'New Orleans', 29.9511, -90.0715],
  ['tpa', 'Tampa', 27.9506, -82.4572], ['orl', 'Orlando', 28.5383, -81.3792], ['slc', 'Salt Lake City', 40.7608, -111.891],
  ['was', 'Washington DC', 38.9072, -77.0369], ['tor', 'Toronto', 43.6532, -79.3832], ['mtl', 'Montreal', 45.5017, -73.5673],
  ['mex', 'Mexico City', 19.4326, -99.1332], ['hou', 'Houston', 29.7604, -95.3698], ['sfo', 'San Francisco', 37.7749, -122.4194],
].map(([id, name, lat, lon]) => ({ id: `city_${id}`, name, lat, lon }));

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function overpass(query, label) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const ep = ENDPOINTS[attempt % ENDPOINTS.length];
    try {
      const res = await fetch(ep, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': 'AdvOSMWatchNav/26.20 (offline map build; contact via repo)' }, body: `data=${encodeURIComponent(query)}`, signal: AbortSignal.timeout(90000) });
      if (res.ok) { const j = await res.json(); if (Array.isArray(j.elements)) return j.elements; }
      else if (res.status === 429 || res.status === 504 || res.status === 406) await sleep(15000 * (attempt + 1));
    } catch { await sleep(4000 * (attempt + 1)); }
  }
  console.log(`  ${label}: all endpoints failed`);
  return null;
}
async function fetchLocal(c) {
  const f = path.join(CACHE, `${c.id}_loc.json`);
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  const cos = Math.max(0.3, Math.cos((c.lat * Math.PI) / 180));
  const box = `${(c.lat - HALF).toFixed(4)},${(c.lon - HALF / cos).toFixed(4)},${(c.lat + HALF).toFixed(4)},${(c.lon + HALF / cos).toFixed(4)}`;
  const q = `[out:json][timeout:75];(way["highway"~"^(tertiary|tertiary_link|residential|unclassified|service)$"](${box}););(._;>;);out body;`;
  const els = await overpass(q, c.id);
  if (els && els.length) fs.writeFileSync(f, JSON.stringify(els));
  return els;
}

function perpDist(p, a, b) { const dx = b[0] - a[0], dy = b[1] - a[1]; if (!dx && !dy) return Math.hypot(p[0] - a[0], p[1] - a[1]); const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy))); return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy)); }
function simplify(pts, anchors, tol) {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  for (let i = 1; i < pts.length - 1; i++) if (anchors[i]) keep[i] = 1;
  const segs = []; let s = 0; for (let i = 1; i < pts.length; i++) if (keep[i]) { segs.push([s, i]); s = i; }
  while (segs.length) { const [a, b] = segs.pop(); if (b - a <= 1) continue; let md = 0, ix = -1; for (let i = a + 1; i < b; i++) { const d = perpDist(pts[i], pts[a], pts[b]); if (d > md) { md = d; ix = i; } } if (md > tol && ix > 0) { keep[ix] = 1; segs.push([a, ix], [ix, b]); } }
  return pts.filter((_, i) => keep[i]);
}
const b64 = arr => Buffer.from(new Int16Array(arr).buffer).toString('base64');

function compile(city, elements) {
  const nodes = new Map(), ways = new Map(), nodeUse = new Map();
  for (const el of elements) {
    if (el.type === 'node' && el.lat !== undefined) nodes.set(el.id, [el.lat, el.lon]);
    else if (el.type === 'way' && el.nodes?.length >= 2 && el.tags?.highway) { if (!ways.has(el.id)) { ways.set(el.id, el); for (const n of el.nodes) nodeUse.set(n, (nodeUse.get(n) || 0) + 1); } }
  }
  const cLat = Number(city.lat.toFixed(5)), cLon = Number(city.lon.toFixed(5));
  const pool = [''], pmap = new Map([['', 0]]);
  const intern = s => { const c = (s || '').trim().slice(0, 48); const e = pmap.get(c); if (e !== undefined) return e; pool.push(c); pmap.set(c, pool.length - 1); return pool.length - 1; };
  const q = v => Math.max(-32767, Math.min(32767, Math.round(v * SCALE)));
  const CLS = 'ABCDE12345';
  const coords = [], meta = [], osmIds = [];
  let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
  for (const way of ways.values()) {
    const t = way.tags, hw = t.highway, isLink = hw.endsWith('_link');
    const cls = hw.startsWith('tertiary') ? 'D' : 'E'; // matches otaMapSync.ts
    const raw = [], anchors = [];
    for (const nid of way.nodes) { const nd = nodes.get(nid); if (!nd) continue; raw.push(nd); anchors.push((nodeUse.get(nid) || 0) > 1); }
    if (raw.length < 2) continue;
    const simp = simplify(raw, anchors, 0.00022), qp = [];
    for (const [la, lo] of simp) { minLat = Math.min(minLat, la); maxLat = Math.max(maxLat, la); minLon = Math.min(minLon, lo); maxLon = Math.max(maxLon, lo); const y = q(la - cLat), x = q(lo - cLon); const p = qp[qp.length - 1]; if (!p || p[0] !== y || p[1] !== x) qp.push([y, x]); }
    if (qp.length < 2) continue;
    for (const [y, x] of qp) coords.push(y, x);
    let flags = 0;
    if (t.oneway === 'yes' || t.oneway === '1') flags |= 1; else if (t.oneway === '-1') flags |= 2;
    if (t.bridge && t.bridge !== 'no') flags |= 4; if (isLink) flags |= 8;
    const ls = laneSpec(t); // real lanes per direction only (0 = not recorded)
    const sm = String(t.maxspeed || '').match(/(\d+)/);
    const speed = sm ? Math.max(25, Math.min(125, /mph/i.test(t.maxspeed) ? Math.round(Number(sm[1]) * 1.60934) : Number(sm[1]))) : cls === 'D' ? 45 : 35;
    meta.push([qp.length, CLS.indexOf(cls), 0, intern(t.name || ''), intern((t.ref || '').split(';')[0]), intern([t['destination:ref'], t.destination].filter(Boolean).join(' • ').replace(/;/g, ' / ')), 0, ls.lanesF, intern(ls.spec), flags, speed]);
    osmIds.push(way.id);
  }
  return { id: `${city.id}_loc`, name: `${city.name} Local Streets`, subtitle: `OSM Local Streets • ${meta.length} tertiary/residential ways`, cLat, cLon, bbox: [Number(minLat.toFixed(4)), Number(minLon.toFixed(4)), Number(maxLat.toFixed(4)), Number(maxLon.toFixed(4))], strings: pool, roadCoordsB64: b64(coords), roadMeta: meta, roadOsmIds: osmIds, bldgCoordsB64: '', bldgMeta: [], waterCoordsB64: '', waterMeta: [], pois: [] };
}

const existing = readCityStore(CITY_FILE);
const have = new Set(existing.map(c => c.id));
let added = 0, tried = 0;
for (const c of METROS) {
  const locId = `${c.id}_loc`;
  if (have.has(locId) || (ONLY && !ONLY.has(c.id)) || tried >= MAX) continue;
  tried++;
  process.stdout.write(`${locId} ${c.name}… `);
  const els = await fetchLocal(c);
  if (!els?.length) { console.log('SKIP'); continue; }
  const sec = compile(c, els);
  if (sec.roadMeta.length < 50) { console.log(`SKIP (only ${sec.roadMeta.length} ways)`); continue; }
  existing.push(sec); added++;
  console.log(`${sec.roadMeta.length} roads`);
  writeCityStore(CITY_FILE, existing, 'build-city-streets.mjs + expand-city-streets.mjs + expand-metros.mjs + expand-local-streets.mjs');
  await sleep(1500);
}
let roads = 0; for (const c of existing) roads += c.roadMeta.length;
console.log(`DONE: ${existing.length} metro/city sectors (+${added}), ${roads} metro road ways, file ${(fs.statSync(CITY_FILE).size / 1048576).toFixed(2)} MiB`);
