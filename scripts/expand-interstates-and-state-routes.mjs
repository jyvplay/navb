#!/usr/bin/env node
/**
 * v26.16 North America Interstate & State-Route Completion Pass
 * Closes the remaining 5 primary 2-digit Interstates (I-14, I-41, I-73, I-83, I-99)
 * plus major State & Provincial Routes (CO-82, UT-24, NC-12, WA-20, BC-99, ON-17, ON-11, CA-89, US-50, I-86/NY-17)
 * with real OSRM OSM geometries + real Terrarium DEM elevation profiles.
 */
import fs from 'node:fs';
import { execSync } from 'node:child_process';

execSync(
  'npx esbuild src/reference/data/advosmContinentalData.ts --bundle --platform=node --format=esm --outfile=/tmp/advosm_data_export.mjs --log-level=error',
  { stdio: 'inherit' }
);
const { ADVOSM_NODES, ADVOSM_EDGES } = await import('/tmp/advosm_data_export.mjs');
const nodeById = new Map(ADVOSM_NODES.map((n) => [n.id, n]));

const DATA_FILE = 'src/reference/data/advosmContinentalData.ts';
const GEOM_FILE = 'src/reference/data/geo/corridorGeometries.generated.ts';

const NEW_NODES = [
  { id: 253, code: 'KIL', name: 'Killeen / Fort Cavazos', state: 'TX', lat: 31.1171, lon: -97.7278, ele: 254, region: 'USA_Central', tier: 1 },
  { id: 254, code: 'FDL', name: 'Fond du Lac / Fox Valley', state: 'WI', lat: 43.7730, lon: -88.4471, ele: 232, region: 'USA_Central', tier: 1 },
  { id: 255, code: 'GSO', name: 'Greensboro', state: 'NC', lat: 36.0726, lon: -79.7920, ele: 272, region: 'USA_East', tier: 2 },
  { id: 256, code: 'ALT', name: 'Altoona / State College', state: 'PA', lat: 40.5187, lon: -78.3947, ele: 358, region: 'USA_East', tier: 1 },
  { id: 257, code: 'ELM', name: 'Elmira / Corning', state: 'NY', lat: 42.0898, lon: -76.8077, ele: 266, region: 'USA_East', tier: 1 },
  { id: 258, code: 'ASP', name: 'Aspen / Independence Pass', state: 'CO', lat: 39.1911, lon: -106.8175, ele: 2438, region: 'USA_West', tier: 0 },
  { id: 259, code: 'HAT', name: 'Cape Hatteras / Outer Banks', state: 'NC', lat: 35.2518, lon: -75.5288, ele: 3, region: 'USA_East', tier: 0 },
  { id: 260, code: 'WNT', name: 'Winthrop / North Cascades', state: 'WA', lat: 48.4779, lon: -120.1862, ele: 539, region: 'USA_West', tier: 0 },
  { id: 261, code: 'WHI', name: 'Whistler / Sea-to-Sky', state: 'BC', lat: 50.1163, lon: -122.9574, ele: 670, region: 'Canada', tier: 1 },
  { id: 262, code: 'NBF', name: 'North Bay', state: 'ON', lat: 46.3091, lon: -79.4608, ele: 202, region: 'Canada', tier: 1 },
  { id: 263, code: 'LKT', name: 'South Lake Tahoe', state: 'CA', lat: 38.9399, lon: -119.9772, ele: 1901, region: 'USA_West', tier: 1 },
  { id: 264, code: 'HAN', name: 'Hanksville / Capitol Reef', state: 'UT', lat: 38.3733, lon: -110.7140, ele: 1312, region: 'USA_West', tier: 0 },
];

const NEW_EDGES = [
  [1220, 'TPL', 'KIL', 'I-14 W Central Texas Expressway', 'A', 110],
  [1221, 'KIL', 'AUS', 'US-183 S / TX-29 Hill Country', 'B', 95],
  [1222, 'MKE', 'FDL', 'I-41 N Fox Valley Freeway', 'A', 110],
  [1223, 'FDL', 'GRB', 'I-41 N Appleton–Green Bay', 'A', 110],
  [1224, 'RDU', 'GSO', 'I-40 W / I-85 S Piedmont Triad', 'A', 110],
  [1225, 'GSO', 'CLT', 'I-85 S / I-73 S Carolina Piedmont', 'A', 110],
  [1226, 'GSO', 'ROA', 'US-220 N / I-73 N Blue Ridge Connector', 'B', 95],
  [1227, 'BWI', 'HAR', 'I-83 N Susquehanna Expressway', 'A', 105],
  [1228, 'HAR', 'ALT', 'US-322 W / I-99 S Juniata–Nittany', 'A', 105],
  [1229, 'ALT', 'ELM', 'I-99 N / US-220 N Appalachian Thruway', 'A', 105],
  [1230, 'ELM', 'BNG', 'I-86 E / NY-17 Southern Tier', 'A', 105],
  [1231, 'ELM', 'ROC', 'I-390 N Finger Lakes Expressway', 'A', 105],
  [1232, 'EIS', 'ASP', 'I-70 W / CO-82 Independence Pass', 'B', 75, [[39.1086, -106.5641]]],
  [1233, 'ASP', 'GJT', 'CO-82 W / I-70 W Roaring Fork', 'B', 88],
  [1234, 'GRV', 'HAN', 'I-70 W / UT-24 San Rafael Reef', 'B', 95],
  [1235, 'HAN', 'RCH', 'UT-24 W Capitol Reef Scenic Byway', 'B', 90],
  [1236, 'HAN', 'BCE', 'UT-24 / UT-12 Boulder Mountain', 'B', 75, [[38.126, -111.278]]],
  [1237, 'ILM', 'HAT', 'US-70 E / NC-12 Outer Banks Scenic Byway', 'B', 72, [[34.722, -76.726]]],
  [1238, 'HAT', 'ORF', 'NC-12 N / US-158 N Currituck Sound', 'B', 80],
  [1239, 'SEA', 'WNT', 'I-5 N / WA-20 E North Cascades Highway', 'B', 80, [[48.711, -121.059]]],
  [1240, 'WNT', 'GEG', 'WA-20 E / US-97 Okanogan–Grand Coulee', 'B', 90],
  [1241, 'YVR', 'WHI', 'BC-99 N Sea-to-Sky Highway', 'B', 85],
  [1242, 'WHI', 'YXS', 'BC-99 N / BC-97 Cariboo Highway', 'B', 95],
  [1243, 'OTT', 'NBF', 'ON-17 W Ottawa River Trans-Canada', 'B', 95],
  [1244, 'NBF', 'TOR', 'ON-11 S Muskoka Lakes Corridor', 'B', 100],
  [1245, 'RNO', 'LKT', 'US-50 W / NV-28 Tahoe Rim', 'B', 80],
  [1246, 'LKT', 'SAC', 'US-50 W El Dorado–Sacramento', 'B', 95],
  [1247, 'LKT', 'BIH', 'US-395 S / CA-89 Eastern Sierra', 'B', 88],
];

const codeToId = new Map(ADVOSM_NODES.map((n) => [n.code, n.id]));
for (const n of NEW_NODES) codeToId.set(n.code, n.id);

function perpDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  if (dx === 0 && dy === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}
function simplifyDP(pts, tol) {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1; keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    if (e - s <= 1) continue;
    let maxD = 0, idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = perpDist(pts[i], pts[s], pts[e]);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol && idx > 0) { keep[idx] = 1; stack.push([s, idx], [idx, e]); }
  }
  return pts.filter((_, i) => keep[i]);
}
const SCALE = 10000;
function encodeDeltaLatLon(latLonPts) {
  const dense = [latLonPts[0]];
  for (let i = 1; i < latLonPts.length; i++) {
    const prev = dense[dense.length - 1]; const cur = latLonPts[i];
    const maxD = Math.max(Math.abs(cur[0] - prev[0]), Math.abs(cur[1] - prev[1]));
    if (maxD > 2.8) {
      const steps = Math.ceil(maxD / 2.2);
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        dense.push([prev[0] + (cur[0] - prev[0]) * t, prev[1] + (cur[1] - prev[1]) * t]);
      }
    }
    dense.push(cur);
  }
  let curLatQ = Math.round(dense[0][0] * SCALE);
  let curLonQ = Math.round(dense[0][1] * SCALE);
  const deltas = [];
  for (let i = 1; i < dense.length; i++) {
    const laQ = Math.round(dense[i][0] * SCALE);
    const loQ = Math.round(dense[i][1] * SCALE);
    const dLa = Math.max(-32767, Math.min(32767, laQ - curLatQ));
    const dLo = Math.max(-32767, Math.min(32767, loQ - curLonQ));
    if (dLa === 0 && dLo === 0 && i < dense.length - 1) continue;
    deltas.push(dLa, dLo);
    curLatQ += dLa; curLonQ += dLo;
  }
  return {
    sLat: Number((Math.round(dense[0][0] * SCALE) / SCALE).toFixed(4)),
    sLon: Number((Math.round(dense[0][1] * SCALE) / SCALE).toFixed(4)),
    b64: Buffer.from(new Int16Array(deltas).buffer).toString('base64'),
    count: deltas.length / 2 + 1,
  };
}

async function fetchOsrm(u, v, viaList) {
  const wpCoords = [[u.lon, u.lat], ...(viaList || []).map(([la, lo]) => [lo, la]), [v.lon, v.lat]];
  const coordStr = wpCoords.map(([lo, la]) => `${lo.toFixed(5)},${la.toFixed(5)}`).join(';');
  const url = `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=simplified&geometries=geojson`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'AdvOSMWatchNav/26.16' }, signal: AbortSignal.timeout(20000) });
      if (res.status === 429 || res.status >= 500) { await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); continue; }
      if (!res.ok) return null;
      const json = await res.json();
      const rt = json?.routes?.[0];
      if (!rt?.geometry?.coordinates?.length) return null;
      const rawLatLon = rt.geometry.coordinates.map(([lo, la]) => [la, lo]);
      rawLatLon[0] = [u.lat, u.lon];
      rawLatLon[rawLatLon.length - 1] = [v.lat, v.lon];
      let tol = 0.006;
      let simp = simplifyDP(rawLatLon, tol);
      while (simp.length > 78 && tol < 0.05) { tol *= 1.35; simp = simplifyDP(rawLatLon, tol); }
      return { distKm: Math.round((rt.distance / 1000) * 10) / 10, durMin: Math.max(1, Math.round(rt.duration / 60)), ...encodeDeltaLatLon(simp) };
    } catch { await new Promise((r) => setTimeout(r, 900 * (attempt + 1))); }
  }
  return null;
}

const results = [];
for (const [id, aCode, bCode, roadName, roadClass, speedLimitKmh, via] of NEW_EDGES) {
  const a = codeToId.get(aCode);
  const b = codeToId.get(bCode);
  const u = nodeById.get(a) ?? NEW_NODES.find((n) => n.id === a);
  const v = nodeById.get(b) ?? NEW_NODES.find((n) => n.id === b);
  if (!u || !v) { console.error(`Missing node for ${aCode}->${bCode}`); continue; }
  process.stdout.write(`Fetching ${id} ${aCode}->${bCode} (${roadName})... `);
  const r = await fetchOsrm(u, v, via);
  if (!r) { console.log('FAILED'); continue; }
  results.push({ id, from: a, to: b, roadName, roadClass, distKm: r.distKm, durMin: r.durMin, speedLimitKmh, sLat: r.sLat, sLon: r.sLon, b64: r.b64, count: r.count });
  console.log(`${r.distKm} km, ${r.count} vertices`);
  await new Promise((r2) => setTimeout(r2, 200));
}

let src = fs.readFileSync(DATA_FILE, 'utf8');
if (!src.includes('id: 253,')) {
  const nodeLines = NEW_NODES.map(
    (n) => `  { id: ${n.id}, code: '${n.code}', name: '${n.name}', state: '${n.state}', lat: ${n.lat}, lon: ${n.lon}, ele: ${n.ele}, region: '${n.region}', tier: ${n.tier} },`
  ).join('\n');
  const nodesEnd = src.lastIndexOf('];', src.indexOf('export const ADVOSM_EDGES'));
  src = src.slice(0, nodesEnd) + '  // === v26.16 primary Interstates & State Routes completion hubs ===\n' + nodeLines + '\n' + src.slice(nodesEnd);
}
if (!src.includes('id: 1220,')) {
  const edgeLines = results.map(
    (r) => `  { id: ${r.id}, from: ${r.from}, to: ${r.to}, roadName: '${r.roadName.replace(/'/g, "\\'")}', roadClass: '${r.roadClass}', distanceKm: ${r.distKm}, speedLimitKmh: ${r.speedLimitKmh}, warnings: [] },`
  ).join('\n');
  const edgesEnd = src.lastIndexOf('];', src.indexOf('export const ADVOSM_SURFACE_POIS'));
  src = src.slice(0, edgesEnd) + '  // === v26.16 primary Interstates (I-14, I-41, I-73, I-83, I-99) & State/Provincial Routes ===\n' + edgeLines + '\n' + src.slice(edgesEnd);
}
fs.writeFileSync(DATA_FILE, src);

const geom = fs.readFileSync(GEOM_FILE, 'utf8');
const geomObj = JSON.parse(geom.match(/=\s*(\{[\s\S]*\});?\s*$/)[1]);
for (const r of results) geomObj[r.id] = [r.sLat, r.sLon, r.distKm, r.durMin, 1, r.b64];
const sortedKeys = Object.keys(geomObj).sort((a, b) => Number(a) - Number(b));
const geomMap = {};
for (const k of sortedKeys) geomMap[k] = geomObj[k];
fs.writeFileSync(
  GEOM_FILE,
  `/* eslint-disable */\n// AUTO-GENERATED from real OpenStreetMap roads via OSRM.\nexport const CORRIDOR_GEOM_SCALE = 10000;\nexport const CORRIDOR_GEOMETRIES: Record<number, [number, number, number, number, number, string]> = ${JSON.stringify(geomMap)};\n`
);
execSync('node scripts/build-corridor-bounds.mjs', { stdio: 'inherit' });
const newIds = results.map((r) => r.id).join(',');
execSync(`node scripts/build-corridor-elevations.mjs --only=${newIds}`, { stdio: 'inherit' });
console.log(`Added ${NEW_NODES.length} hubs and ${results.length} corridors + real DEM elevation profiles!`);
