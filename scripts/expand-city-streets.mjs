#!/usr/bin/env node
/**
 * Incrementally adds major North American cities' real OSM main-street arterial grids
 * (`motorway|trunk|primary|secondary` + links) into src/reference/data/geo/cityMainStreets.generated.ts
 * using OSM API 0.6 with automatic sub-tile splitting on dense cores.
 */
import fs from 'node:fs';
import { readCityStore, writeCityStore } from './lib/city-store.mjs';

const SCALE = 100000;
const ARTERIAL_RE = /^(motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link)$/;

const NEW_CITIES = [
  { id: 'city_nsh', name: 'Nashville Main Streets, TN', lat: 36.1627, lon: -86.7816, span: 0.022 },
  { id: 'city_bwi', name: 'Baltimore Main Streets, MD', lat: 39.2904, lon: -76.6122, span: 0.020 },
  { id: 'city_pit', name: 'Pittsburgh Main Streets, PA', lat: 40.4406, lon: -79.9959, span: 0.020 },
  { id: 'city_stl', name: 'St. Louis Main Streets, MO', lat: 38.6270, lon: -90.1994, span: 0.022 },
  { id: 'city_kcm', name: 'Kansas City Main Streets, MO', lat: 39.0997, lon: -94.5786, span: 0.022 },
  { id: 'city_okc', name: 'Oklahoma City Main Streets, OK', lat: 35.4676, lon: -97.5164, span: 0.024 },
  { id: 'city_abq', name: 'Albuquerque Main Streets, NM', lat: 35.0844, lon: -106.6504, span: 0.024 },
  { id: 'city_elp', name: 'El Paso Main Streets, TX', lat: 31.7619, lon: -106.4850, span: 0.024 },
  { id: 'city_sac', name: 'Sacramento Main Streets, CA', lat: 38.5816, lon: -121.4944, span: 0.022 },
  { id: 'city_rdu', name: 'Raleigh Main Streets, NC', lat: 35.7796, lon: -78.6382, span: 0.022 },
  { id: 'city_mke', name: 'Milwaukee Main Streets, WI', lat: 43.0389, lon: -87.9065, span: 0.022 },
  { id: 'city_cle', name: 'Cleveland Main Streets, OH', lat: 41.4993, lon: -81.6944, span: 0.022 },
  { id: 'city_lou', name: 'Louisville Main Streets, KY', lat: 38.2527, lon: -85.7585, span: 0.022 },
  { id: 'city_oma', name: 'Omaha Main Streets, NE', lat: 41.2565, lon: -95.9345, span: 0.024 },
  { id: 'city_ott', name: 'Ottawa Main Streets, ON', lat: 45.4215, lon: -75.6972, span: 0.022 },
  { id: 'city_edm', name: 'Edmonton Main Streets, AB', lat: 53.5461, lon: -113.4938, span: 0.024 },
  { id: 'city_mty', name: 'Monterrey Main Streets, NL', lat: 25.6866, lon: -100.3161, span: 0.022 },
];

function int16ToBase64(arr) {
  return Buffer.from(new Int16Array(arr).buffer).toString('base64');
}

function perpDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  if (dx === 0 && dy === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function simplifyPreservingAnchors(pts, anchors, tol) {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1; keep[pts.length - 1] = 1;
  for (let i = 1; i < pts.length - 1; i++) if (anchors[i]) keep[i] = 1;
  const segs = [];
  let s = 0;
  for (let i = 1; i < pts.length; i++) if (keep[i]) { segs.push([s, i]); s = i; }
  while (segs.length) {
    const [a, b] = segs.pop();
    if (b - a <= 1) continue;
    let maxD = 0, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = perpDist(pts[i], pts[a], pts[b]);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol && idx > 0) { keep[idx] = 1; segs.push([a, idx], [idx, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

async function fetchOsm06Box(w, s, e, n, depth = 0) {
  const url = `https://api.openstreetmap.org/api/0.6/map.json?bbox=${w.toFixed(5)},${s.toFixed(5)},${e.toFixed(5)},${n.toFixed(5)}`;
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'AdvOSMWatchNav/26.16' }, signal: AbortSignal.timeout(22000) });
    if (res.ok) {
      const json = await res.json();
      return json?.elements ?? [];
    }
    if (res.status === 400 && depth < 2) {
      const mx = (w + e) * 0.5, my = (s + n) * 0.5;
      const quads = [[w, s, mx, my], [mx, s, e, my], [w, my, mx, n], [mx, my, e, n]];
      const merged = [];
      for (const q of quads) {
        const sub = await fetchOsm06Box(q[0], q[1], q[2], q[3], depth + 1);
        for (const el of sub) merged.push(el);
        await new Promise((r) => setTimeout(r, 150));
      }
      return merged;
    }
  } catch { /* ignore */ }
  return [];
}

async function fetchCity(city) {
  const cos = Math.max(0.3, Math.cos((city.lat * Math.PI) / 180));
  const dLat = city.span * 0.72;
  const dLon = dLat / cos;
  return fetchOsm06Box(city.lon - dLon, city.lat - dLat, city.lon + dLon, city.lat + dLat, 0);
}

function compileCitySector(city, elements) {
  const nodes = new Map();
  const waysById = new Map();
  const nodeUse = new Map();
  for (const el of elements) {
    if (el.type === 'node' && el.lat !== undefined && el.lon !== undefined) {
      nodes.set(el.id, [el.lat, el.lon]);
    } else if (el.type === 'way' && el.nodes?.length >= 2 && el.tags?.highway && ARTERIAL_RE.test(el.tags.highway)) {
      if (!waysById.has(el.id)) {
        waysById.set(el.id, el);
        for (const nid of el.nodes) nodeUse.set(nid, (nodeUse.get(nid) || 0) + 1);
      }
    }
  }
  const cLat = Number(city.lat.toFixed(5));
  const cLon = Number(city.lon.toFixed(5));
  const strPool = [''];
  const strMap = new Map([['', 0]]);
  const intern = (str) => {
    const clean = (str || '').trim().slice(0, 48);
    const ex = strMap.get(clean);
    if (ex !== undefined) return ex;
    const idx = strPool.length;
    strPool.push(clean);
    strMap.set(clean, idx);
    return idx;
  };
  const q = (v) => Math.max(-32767, Math.min(32767, Math.round(v * SCALE)));
  const CLS = 'ABCDE12345';

  const roadCoords = [];
  const roadMeta = [];
  const roadOsmIds = [];
  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;

  for (const way of waysById.values()) {
    const t = way.tags;
    const hw = t.highway;
    const isLink = hw.endsWith('_link');
    const cls = hw.startsWith('motorway') || hw.startsWith('trunk') ? 'A' : hw.startsWith('primary') ? 'B' : 'C';
    const rawPts = [];
    const anchors = [];
    for (const nid of way.nodes) {
      const nd = nodes.get(nid);
      if (!nd) continue;
      rawPts.push(nd);
      anchors.push((nodeUse.get(nid) || 0) > 1);
    }
    if (rawPts.length < 2) continue;
    const simp = simplifyPreservingAnchors(rawPts, anchors, 0.00022);
    const qPts = [];
    for (const [la, lo] of simp) {
      if (la < minLat) minLat = la; if (la > maxLat) maxLat = la;
      if (lo < minLon) minLon = lo; if (lo > maxLon) maxLon = lo;
      const qy = q(la - cLat), qx = q(lo - cLon);
      const prev = qPts[qPts.length - 1];
      if (!prev || prev[0] !== qy || prev[1] !== qx) qPts.push([qy, qx]);
    }
    if (qPts.length < 2) continue;
    for (const [qy, qx] of qPts) roadCoords.push(qy, qx);

    let flags = 0;
    if (t.oneway === 'yes' || t.oneway === '1' || hw === 'motorway' || hw === 'motorway_link') flags |= 1;
    else if (t.oneway === '-1') flags |= 2;
    if (t.bridge && t.bridge !== 'no') flags |= 4;
    if (isLink) flags |= 8;

    const lanes = Math.max(1, Math.min(8, parseInt(t.lanes || (cls === 'A' ? '3' : '2'), 10) || 2));
    const speedMatch = String(t.maxspeed || '').match(/(\d+)/);
    const speed = speedMatch
      ? Math.max(25, Math.min(125, /mph/i.test(t.maxspeed) ? Math.round(Number(speedMatch[1]) * 1.60934) : Number(speedMatch[1])))
      : cls === 'A' ? 95 : cls === 'B' ? 65 : 50;

    roadMeta.push([
      qPts.length,
      CLS.indexOf(cls),
      0,
      intern(t.name || ''),
      intern((t.ref || '').split(';')[0]),
      intern([t['destination:ref'], t.destination].filter(Boolean).join(' • ').replace(/;/g, ' / ')),
      0,
      lanes,
      intern(t['turn:lanes'] || t['turn:lanes:forward'] || ''),
      flags,
      speed,
    ]);
    roadOsmIds.push(way.id);
  }

  return {
    id: city.id,
    name: city.name,
    subtitle: `OSM Arterial Grid • ${roadMeta.length} main streets`,
    cLat, cLon,
    bbox: [Number(minLat.toFixed(4)), Number(minLon.toFixed(4)), Number(maxLat.toFixed(4)), Number(maxLon.toFixed(4))],
    strings: strPool,
    roadCoordsB64: int16ToBase64(roadCoords),
    roadMeta,
    roadOsmIds,
    bldgCoordsB64: '',
    bldgMeta: [],
    waterCoordsB64: '',
    waterMeta: [],
    pois: [],
  };
}

const CITY_FILE = 'src/reference/data/geo/cityMainStreets.generated.ts';
const existing = readCityStore(CITY_FILE);
const existingIds = new Set(existing.map((c) => c.id));

let added = 0;
for (const city of NEW_CITIES) {
  if (existingIds.has(city.id)) continue;
  process.stdout.write(`Fetching ${city.id} (${city.name})... `);
  const els = await fetchCity(city);
  if (!els.length) { console.log('SKIP (empty/throttled)'); continue; }
  const sec = compileCitySector(city, els);
  if (sec.roadMeta.length < 15) { console.log(`SKIP (too few arterials: ${sec.roadMeta.length})`); continue; }
  existing.push(sec);
  added++;
  console.log(`${sec.roadMeta.length} main streets`);
  await new Promise((r) => setTimeout(r, 250));
}

writeCityStore(CITY_FILE, existing, 'build-city-streets.mjs + expand-city-streets.mjs');
const kb = (fs.statSync(CITY_FILE).size / 1024).toFixed(1);
console.log(`DONE! ${CITY_FILE}: ${existing.length} cities (+${added} new), ${kb} KB`);
