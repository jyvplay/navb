#!/usr/bin/env node
/**
 * expand-metros.mjs — adds metro-scale, real-OSM named arterial grids for many more North American
 * metros to src/reference/data/geo/cityMainStreets.generated.ts (resumable, polite, cached).
 *
 * Per metro: motorway|trunk|primary (+ links) in a ±0.075° box (~16 km) plus `secondary` only in the
 * ±0.035° core. Raw Overpass JSON is cached in .cache/overpass/<id>.json so reruns never re-hit servers.
 * Ways without name/ref keep their OSM way id; nothing is invented (see advosmSectorEngine labels).
 *
 * Usage: node scripts/expand-metros.mjs [--only=city_hou,city_sfo] [--max=40] [--list=test-results/metro-expansion-plan.json]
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
const HALF_METRO = 0.075, HALF_CORE = 0.035;

// id, label, lat, lon
const METROS = [
  ['hou', 'Houston, TX', 29.7604, -95.3698], ['sfo', 'San Francisco, CA', 37.7749, -122.4194], ['sjc', 'San Jose, CA', 37.3382, -121.8863],
  ['oak', 'Oakland, CA', 37.8044, -122.2712], ['fwt', 'Fort Worth, TX', 32.7555, -97.3308], ['cvg', 'Cincinnati, OH', 39.1031, -84.512],
  ['tul', 'Tulsa, OK', 36.154, -95.9928], ['mem', 'Memphis, TN', 35.1495, -90.049], ['ric', 'Richmond, VA', 37.5407, -77.436],
  ['orf', 'Norfolk, VA', 36.8508, -76.2859], ['bdl', 'Hartford, CT', 41.7658, -72.6734], ['pvd', 'Providence, RI', 41.824, -71.4128],
  ['buf', 'Buffalo, NY', 42.8864, -78.8784], ['roc', 'Rochester, NY', 43.1566, -77.6088], ['bhm', 'Birmingham, AL', 33.5186, -86.8104],
  ['hnl', 'Honolulu, HI', 21.3069, -157.8583], ['tus', 'Tucson, AZ', 32.2226, -110.9747], ['fat', 'Fresno, CA', 36.7378, -119.7871],
  ['cos', 'Colorado Springs, CO', 38.8339, -104.8214], ['boi', 'Boise, ID', 43.615, -116.2023], ['geg', 'Spokane, WA', 47.6588, -117.426],
  ['rno', 'Reno, NV', 39.5296, -119.8138], ['chs', 'Charleston, SC', 32.7765, -79.9311], ['gsp', 'Greenville, SC', 34.8526, -82.394],
  ['tys', 'Knoxville, TN', 35.9606, -83.9207], ['cha', 'Chattanooga, TN', 35.0456, -85.3097], ['lit', 'Little Rock, AR', 34.7465, -92.2896],
  ['dsm', 'Des Moines, IA', 41.5868, -93.625], ['msn', 'Madison, WI', 43.0731, -89.4012], ['grr', 'Grand Rapids, MI', 42.9634, -85.6681],
  ['alb', 'Albany, NY', 42.6526, -73.7562], ['jan', 'Jackson, MS', 32.2988, -90.1848], ['btr', 'Baton Rouge, LA', 30.4515, -91.1871],
  ['lex', 'Lexington, KY', 38.0406, -84.5037], ['day', 'Dayton, OH', 39.7589, -84.1916], ['tol', 'Toledo, OH', 41.6528, -83.5379],
  ['ict', 'Wichita, KS', 37.6872, -97.3301], ['lnk', 'Lincoln, NE', 40.8136, -96.7026], ['far', 'Fargo, ND', 46.8772, -96.7898],
  ['fsd', 'Sioux Falls, SD', 43.5446, -96.7311], ['bil', 'Billings, MT', 45.7833, -108.5007], ['jax2', 'Savannah, GA', 32.0809, -81.0912],
  ['mob', 'Mobile, AL', 30.6954, -88.0399], ['aus2', 'Corpus Christi, TX', 27.8006, -97.3964], ['lbb', 'Lubbock, TX', 33.5779, -101.8552],
  ['sbd', 'Riverside, CA', 33.9533, -117.3962], ['sna', 'Anaheim, CA', 33.8366, -117.9143], ['lgb', 'Long Beach, CA', 33.7701, -118.1937],
  ['stk', 'Stockton, CA', 37.9577, -121.2908], ['mry', 'Bakersfield, CA', 35.3733, -119.0187], ['sbp', 'Santa Barbara, CA', 34.4208, -119.6982],
  ['eug', 'Eugene, OR', 44.0521, -123.0868], ['sle', 'Salem, OR', 44.9429, -123.0351], ['tiw', 'Tacoma, WA', 47.2529, -122.4443],
  ['abq2', 'Santa Fe, NM', 35.687, -105.9378], ['lsv2', 'Henderson, NV', 36.0395, -114.9817], ['gjt', 'Grand Junction, CO', 39.0639, -108.5506],
  ['cle', 'Cleveland, OH', 41.4993, -81.6944], ['lou', 'Louisville, KY', 38.2527, -85.7585], ['oma', 'Omaha, NE', 41.2565, -95.9345],
  ['ott', 'Ottawa, ON', 45.4215, -75.6972], ['edm', 'Edmonton, AB', 53.5461, -113.4938], ['mty', 'Monterrey, NL', 25.6866, -100.3161],
  ['ywg', 'Winnipeg, MB', 49.8951, -97.1384], ['yhz', 'Halifax, NS', 44.6488, -63.5752], ['yqb', 'Quebec City, QC', 46.8139, -71.208],
  ['yhm', 'Hamilton, ON', 43.2557, -79.8711], ['yxu', 'London, ON', 42.9849, -81.2453], ['yyj', 'Victoria, BC', 48.4284, -123.3656],
  ['yxe', 'Saskatoon, SK', 52.1332, -106.67], ['yqr', 'Regina, SK', 50.4452, -104.6189], ['ykf', 'Kitchener, ON', 43.4516, -80.4925],
  ['ybl', 'Kelowna, BC', 49.888, -119.496], ['gdl', 'Guadalajara, JAL', 20.6597, -103.3496], ['tij', 'Tijuana, BC', 32.5149, -117.0382],
  ['pbc', 'Puebla, PUE', 19.0414, -98.2063], ['mid', 'Merida, YUC', 20.9674, -89.5926], ['qro', 'Queretaro, QRO', 20.5888, -100.3899],
  ['bjx', 'Leon, GTO', 21.1250, -101.6860], ['cun', 'Cancun, QROO', 21.1619, -86.8515], ['cjs', 'Ciudad Juarez, CHH', 31.6904, -106.4245],
  ['chi2', 'Chihuahua, CHH', 28.6353, -106.0889], ['hmo', 'Hermosillo, SON', 29.0729, -110.9559], ['mxl', 'Mexicali, BC', 32.6245, -115.4523],
  ['tgz', 'Toluca, MEX', 19.2826, -99.6557], ['slp', 'San Luis Potosi, SLP', 22.1565, -100.9855], ['ver', 'Veracruz, VER', 19.1738, -96.1342],
  ['acp', 'Acapulco, GRO', 16.8531, -99.8237], ['mzt', 'Mazatlan, SIN', 23.2494, -106.4111], ['mex2', 'Tampico, TAM', 22.2331, -97.8611],
].map(([id, name, lat, lon]) => ({ id: `city_${id}`, name: `${name} Metro Arterials`, lat, lon }));
// --list=<json>: extra metros produced by scripts/plan-metro-expansion.mjs ({id,name,lat,lon}[])
if (args.list) for (const m of JSON.parse(fs.readFileSync(String(args.list), 'utf8'))) METROS.push({ id: m.id, name: `${m.name} Metro Arterials`, lat: m.lat, lon: m.lon });

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function overpass(query, label) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const ep = ENDPOINTS[attempt % ENDPOINTS.length];
    try {
      const res = await fetch(ep, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': 'AdvOSMWatchNav/26.18 (offline map build; contact via repo)' }, body: `data=${encodeURIComponent(query)}`, signal: AbortSignal.timeout(70000) });
      if (res.ok) { const j = await res.json(); if (Array.isArray(j.elements)) return j.elements; }
      else if (res.status === 429 || res.status === 504 || res.status === 406) await sleep(15000 * (attempt + 1));
    } catch { await sleep(4000 * (attempt + 1)); }
  }
  console.log(`  ${label}: all endpoints failed`);
  return null;
}
async function fetchMetro(c) {
  const f = path.join(CACHE, `${c.id}.json`);
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  const cos = Math.max(0.3, Math.cos((c.lat * Math.PI) / 180));
  const box = (h) => `${(c.lat - h).toFixed(4)},${(c.lon - h / cos).toFixed(4)},${(c.lat + h).toFixed(4)},${(c.lon + h / cos).toFixed(4)}`;
  const q = `[out:json][timeout:60];(way["highway"~"^(motorway|motorway_link|trunk|trunk_link|primary|primary_link)$"](${box(HALF_METRO)});way["highway"~"^(secondary|secondary_link)$"](${box(HALF_CORE)}););(._;>;);out body;`;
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
    const cls = /^(motorway|trunk)/.test(hw) ? 'A' : hw.startsWith('primary') ? 'B' : 'C';
    const raw = [], anchors = [];
    for (const nid of way.nodes) { const nd = nodes.get(nid); if (!nd) continue; raw.push(nd); anchors.push((nodeUse.get(nid) || 0) > 1); }
    if (raw.length < 2) continue;
    const simp = simplify(raw, anchors, 0.00022), qp = [];
    for (const [la, lo] of simp) { minLat = Math.min(minLat, la); maxLat = Math.max(maxLat, la); minLon = Math.min(minLon, lo); maxLon = Math.max(maxLon, lo); const y = q(la - cLat), x = q(lo - cLon); const p = qp[qp.length - 1]; if (!p || p[0] !== y || p[1] !== x) qp.push([y, x]); }
    if (qp.length < 2) continue;
    for (const [y, x] of qp) coords.push(y, x);
    let flags = 0;
    if (t.oneway === 'yes' || t.oneway === '1' || hw === 'motorway' || hw === 'motorway_link') flags |= 1; else if (t.oneway === '-1') flags |= 2;
    if (t.bridge && t.bridge !== 'no') flags |= 4; if (isLink) flags |= 8;
    const ls = laneSpec(t); // real lanes per direction only (0 = not recorded)
    const sm = String(t.maxspeed || '').match(/(\d+)/);
    const speed = sm ? Math.max(25, Math.min(125, /mph/i.test(t.maxspeed) ? Math.round(Number(sm[1]) * 1.60934) : Number(sm[1]))) : cls === 'A' ? 95 : cls === 'B' ? 65 : 50;
    meta.push([qp.length, CLS.indexOf(cls), 0, intern(t.name || ''), intern((t.ref || '').split(';')[0]), intern([t['destination:ref'], t.destination].filter(Boolean).join(' • ').replace(/;/g, ' / ')), 0, ls.lanesF, intern(ls.spec), flags, speed]);
    osmIds.push(way.id);
  }
  return { id: city.id, name: city.name, subtitle: `OSM Metro Arterials • ${meta.length} named/ref'd main roads`, cLat, cLon, bbox: [Number(minLat.toFixed(4)), Number(minLon.toFixed(4)), Number(maxLat.toFixed(4)), Number(maxLon.toFixed(4))], strings: pool, roadCoordsB64: b64(coords), roadMeta: meta, roadOsmIds: osmIds, bldgCoordsB64: '', bldgMeta: [], waterCoordsB64: '', waterMeta: [], pois: [] };
}

const existing = readCityStore(CITY_FILE);
const have = new Set(existing.map(c => c.id));
let added = 0, tried = 0;
for (const c of METROS) {
  if (have.has(c.id) || (ONLY && !ONLY.has(c.id)) || tried >= MAX) continue;
  tried++;
  process.stdout.write(`${c.id} ${c.name}… `);
  const els = await fetchMetro(c);
  if (!els?.length) { console.log('SKIP'); continue; }
  const sec = compile(c, els);
  if (sec.roadMeta.length < 8) { console.log(`SKIP (only ${sec.roadMeta.length} ways)`); continue; }
  existing.push(sec); added++;
  console.log(`${sec.roadMeta.length} roads`);
  writeCityStore(CITY_FILE, existing, 'build-city-streets.mjs + expand-city-streets.mjs + expand-metros.mjs');
  await sleep(1500);
}
let roads = 0; for (const c of existing) roads += c.roadMeta.length;
console.log(`DONE: ${existing.length} metro/city sectors (+${added}), ${roads} metro road ways, file ${(fs.statSync(CITY_FILE).size / 1048576).toFixed(2)} MiB`);
