#!/usr/bin/env node
/**
 * Builds native main-street arterial networks (`motorway|trunk|primary|secondary` + links)
 * for major North American cities from real OpenStreetMap data via Overpass.
 *
 * Output: src/reference/data/geo/cityMainStreets.generated.ts
 *  - Compact Int16 delta encoding (1e-5 deg ≈ 1.11m), intersection-preserving DP simplification.
 *  - Preserves real OSM way IDs so unnamed ways display `Road [OSM <id>] (name not recorded)` —
 *    never inventing road names.
 *  - Lazily decoded per city in advosmSectorEngine.ts to stay well within Series 6 RAM limits.
 */
import fs from 'node:fs';

const SCALE = 100000;
const OVERPASS_EP = 'https://maps.mail.ru/osm/tools/overpass/api/interpreter';

const CITIES = [
  { id: 'city_nyc', name: 'New York City Main Streets, NY', lat: 40.7484, lon: -73.9857, span: 0.032 },
  { id: 'city_lax', name: 'Los Angeles Main Streets, CA', lat: 34.0522, lon: -118.2437, span: 0.036 },
  { id: 'city_chi', name: 'Chicago Main Streets, IL', lat: 41.8781, lon: -87.6298, span: 0.034 },
  { id: 'city_phx', name: 'Phoenix Main Streets, AZ', lat: 33.4484, lon: -112.074, span: 0.038 },
  { id: 'city_phl', name: 'Philadelphia Main Streets, PA', lat: 39.9526, lon: -75.1652, span: 0.034 },
  { id: 'city_sat', name: 'San Antonio Main Streets, TX', lat: 29.4241, lon: -98.4936, span: 0.038 },
  { id: 'city_san', name: 'San Diego Main Streets, CA', lat: 32.7157, lon: -117.1611, span: 0.036 },
  { id: 'city_dal', name: 'Dallas Main Streets, TX', lat: 32.7767, lon: -96.797, span: 0.036 },
  { id: 'city_aus', name: 'Austin Main Streets, TX', lat: 30.2672, lon: -97.7431, span: 0.036 },
  { id: 'city_jax', name: 'Jacksonville Main Streets, FL', lat: 30.3322, lon: -81.6557, span: 0.038 },
  { id: 'city_cmh', name: 'Columbus Main Streets, OH', lat: 39.9612, lon: -82.9988, span: 0.036 },
  { id: 'city_clt', name: 'Charlotte Main Streets, NC', lat: 35.2271, lon: -80.8431, span: 0.036 },
  { id: 'city_ind', name: 'Indianapolis Main Streets, IN', lat: 39.7684, lon: -86.1581, span: 0.036 },
  { id: 'city_sea', name: 'Seattle Main Streets, WA', lat: 47.6062, lon: -122.3321, span: 0.034 },
  { id: 'city_den', name: 'Denver Main Streets, CO', lat: 39.7392, lon: -104.9903, span: 0.036 },
  { id: 'city_bos', name: 'Boston Main Streets, MA', lat: 42.3601, lon: -71.0589, span: 0.032 },
  { id: 'city_nsh', name: 'Nashville Main Streets, TN', lat: 36.1627, lon: -86.7816, span: 0.036 },
  { id: 'city_det', name: 'Detroit Main Streets, MI', lat: 42.3314, lon: -83.0458, span: 0.036 },
  { id: 'city_pdx', name: 'Portland Main Streets, OR', lat: 45.5152, lon: -122.6784, span: 0.034 },
  { id: 'city_las', name: 'Las Vegas Main Streets, NV', lat: 36.1699, lon: -115.1398, span: 0.038 },
  { id: 'city_mia', name: 'Miami Main Streets, FL', lat: 25.7617, lon: -80.1918, span: 0.034 },
  { id: 'city_atl', name: 'Atlanta Main Streets, GA', lat: 33.749, lon: -84.388, span: 0.036 },
  { id: 'city_msp', name: 'Minneapolis Main Streets, MN', lat: 44.9778, lon: -93.265, span: 0.036 },
  { id: 'city_nol', name: 'New Orleans Main Streets, LA', lat: 29.9511, lon: -90.0715, span: 0.034 },
  { id: 'city_tpa', name: 'Tampa Main Streets, FL', lat: 27.9506, lon: -82.4572, span: 0.036 },
  { id: 'city_orl', name: 'Orlando Main Streets, FL', lat: 28.5383, lon: -81.3792, span: 0.036 },
  { id: 'city_slc', name: 'Salt Lake City Main Streets, UT', lat: 40.7608, lon: -111.891, span: 0.036 },
  { id: 'city_was', name: 'Washington DC Main Streets', lat: 38.9072, lon: -77.0369, span: 0.034 },
  { id: 'city_tor', name: 'Toronto Main Streets, ON', lat: 43.6532, lon: -79.3832, span: 0.034 },
  { id: 'city_mtl', name: 'Montreal Main Streets, QC', lat: 45.5017, lon: -73.5673, span: 0.034 },
  { id: 'city_van', name: 'Vancouver Main Streets, BC', lat: 49.2827, lon: -123.1207, span: 0.034 },
  { id: 'city_cal', name: 'Calgary Main Streets, AB', lat: 51.0447, lon: -114.0719, span: 0.036 },
  { id: 'city_mex', name: 'Mexico City Main Streets, CDMX', lat: 19.4326, lon: -99.1332, span: 0.032 },
  { id: 'city_anc', name: 'Anchorage Main Streets, AK', lat: 61.2181, lon: -149.9003, span: 0.042 },
];

function int16ToBase64(arr) {
  return Buffer.from(new Int16Array(arr).buffer).toString('base64');
}

function perpDist(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  if (dx === 0 && dy === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function simplifyPreservingAnchors(pts, anchors, tol) {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  for (let i = 1; i < pts.length - 1; i++) {
    if (anchors[i]) keep[i] = 1;
  }
  const segs = [];
  let s = 0;
  for (let i = 1; i < pts.length; i++) {
    if (keep[i]) {
      segs.push([s, i]);
      s = i;
    }
  }
  while (segs.length) {
    const [a, b] = segs.pop();
    if (b - a <= 1) continue;
    let maxD = 0;
    let idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = perpDist(pts[i], pts[a], pts[b]);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD > tol && idx > 0) {
      keep[idx] = 1;
      segs.push([a, idx], [idx, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

async function fetchCity(city) {
  const cos = Math.max(0.3, Math.cos((city.lat * Math.PI) / 180));
  const dLat = Math.min(0.026, city.span * 0.72);
  const dLon = dLat / cos;
  const s = (city.lat - dLat).toFixed(4);
  const w = (city.lon - dLon).toFixed(4);
  const n = (city.lat + dLat).toFixed(4);
  const e = (city.lon + dLon).toFixed(4);
  const q = `[out:json][timeout:18];way["highway"~"^(motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary)$"](${s},${w},${n},${e});(._;>;);out body;`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(OVERPASS_EP, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: `data=${encodeURIComponent(q)}`,
        signal: AbortSignal.timeout(22000),
      });
      if (!res.ok) {
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        continue;
      }
      const data = await res.json();
      if (Array.isArray(data?.elements) && data.elements.length > 0) return data.elements;
    } catch {
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
  return null;
}

function compileCitySector(city, elements) {
  const nodes = new Map();
  const ways = [];
  const nodeUse = new Map();
  for (const el of elements) {
    if (el.type === 'node' && el.lat !== undefined && el.lon !== undefined) {
      nodes.set(el.id, [el.lat, el.lon]);
    } else if (el.type === 'way' && el.nodes?.length >= 2 && el.tags?.highway) {
      ways.push(el);
      for (const nid of el.nodes) nodeUse.set(nid, (nodeUse.get(nid) || 0) + 1);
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

  for (const way of ways) {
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
      if (la < minLat) minLat = la;
      if (la > maxLat) maxLat = la;
      if (lo < minLon) minLon = lo;
      if (lo > maxLon) maxLon = lo;
      const qy = q(la - cLat);
      const qx = q(lo - cLon);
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
    cLat,
    cLon,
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

const sectors = [];
for (const city of CITIES) {
  const els = await fetchCity(city);
  if (!els) {
    console.warn(`WARN: Failed ${city.id}, skipping`);
    continue;
  }
  const sec = compileCitySector(city, els);
  sectors.push(sec);
  console.log(`OK ${city.id}: ${sec.roadMeta.length} main streets`);
  await new Promise((r) => setTimeout(r, 250));
}

const ts = `/* eslint-disable */
// AUTO-GENERATED by scripts/build-city-streets.mjs from real OpenStreetMap arterial streets.
import type { EncodedAdvOsmSector } from './advosmSectors.generated';
export const CITY_MAIN_STREET_SECTORS: EncodedAdvOsmSector[] = ${JSON.stringify(sectors)};
`;
fs.writeFileSync('src/reference/data/geo/cityMainStreets.generated.ts', ts);
const kb = (fs.statSync('src/reference/data/geo/cityMainStreets.generated.ts').size / 1024).toFixed(1);
console.log(`DONE! Wrote src/reference/data/geo/cityMainStreets.generated.ts (${kb} KB, ${sectors.length} cities)`);
