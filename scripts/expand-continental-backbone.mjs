#!/usr/bin/env node
/**
 * v26.15 Named-Corridor Expansion — closes the verified gaps in the built-in
 * North America backbone while keeping every edge a REAL named highway.
 *
 * Adds 2 gateway hubs (San Diego SAN, Vancouver YVR) and 19 real named
 * corridors whose geometries are fetched live from OSRM (real OSM roads,
 * Douglas-Peucker simplified, chained Int16 delta + base64, identical format
 * to build-corridor-geometries.mjs):
 *
 *   LAX-LAS I-15   EKA-RDD US-299  GTF-BZN US-89    SAT-MFE US-281
 *   LOU-LEX I-64   ABQ-COS I-25    SFO-MRY US-101   MRY-LAX US-101/I-5
 *   YUM-ELP I-10   ROC-CLE I-90    CHI-MKE I-94     CHI-RFD I-90
 *   CHI-BNO I-55   MEM-LIT I-40    SAN-LAX I-5      SAN-YUM I-8
 *   YVR-SEA I-5    YVR-YLW TCH     YLW-CAL TCH
 *
 * Run AFTER build-corridor-geometries.mjs conventions; merges incrementally
 * into src/reference/data/geo/corridorGeometries.generated.ts.
 *
 * Usage: node scripts/expand-continental-backbone.mjs
 */
import fs from 'node:fs';
import { execSync } from 'node:child_process';

// Bundle advosmContinentalData.ts so Node can import it cleanly
execSync(
  'npx esbuild src/reference/data/advosmContinentalData.ts --bundle --platform=node --format=esm --outfile=/tmp/advosm_data_export.mjs --log-level=error',
  { stdio: 'inherit' }
);
const { ADVOSM_NODES, ADVOSM_EDGES } = await import('/tmp/advosm_data_export.mjs');
const nodeById = new Map(ADVOSM_NODES.map((n) => [n.id, n]));

const DATA_FILE = 'src/reference/data/advosmContinentalData.ts';
const GEOM_FILE = 'src/reference/data/geo/corridorGeometries.generated.ts';

// ---- new hubs (ids must not clash) ----
const NEW_NODES = [
  { id: 251, code: 'SAN', name: 'San Diego', state: 'CA', lat: 32.72, lon: -117.16, ele: 19, region: 'USA_West', tier: 2 },
  { id: 252, code: 'YVR', name: 'Vancouver', state: 'BC', lat: 49.2827, lon: -123.1207, ele: 6, region: 'Canada', tier: 2 },
];

// ---- new named corridors (ids 1201-1219) ----
// [id, fromCode, toCode, roadName, roadClass, speedLimitKmh, via?]
const NEW_EDGES = [
  [1201, 'LAX', 'LAS', 'I-15 N Mojave Desert', 'A', 110],
  [1202, 'EKA', 'RDD', 'US-299 E Trinity Range', 'B', 80],
  [1203, 'GTF', 'BZN', 'US-89 S Bridgers', 'B', 90],
  [1204, 'SAT', 'MFE', 'US-281 S Brush Country', 'B', 105],
  [1205, 'LOU', 'LEX', 'I-64 E Bluegrass', 'A', 110],
  [1206, 'ABQ', 'COS', 'I-25 N Raton Pass', 'A', 110],
  [1207, 'SFO', 'MRY', 'US-101 S Monterey Bay', 'B', 95],
  [1208, 'MRY', 'LAX', 'US-101 S / I-5 S Santa Barbara & Grapevine', 'B', 100],
  [1209, 'YUM', 'ELP', 'I-10 E Lordsburg', 'A', 110],
  [1210, 'ROC', 'CLE', 'I-90 W', 'A', 110],
  [1211, 'CHI', 'MKE', 'I-94 N', 'A', 105],
  [1212, 'CHI', 'RFD', 'I-90 W Illinois Prairie', 'A', 110],
  [1213, 'CHI', 'BNO', 'I-55 S / I-74 W', 'A', 105],
  [1214, 'MEM', 'LIT', 'I-40 W', 'A', 110],
  [1215, 'LAX', 'SAN', 'I-5 S Camp Pendleton', 'A', 110],
  [1216, 'SAN', 'YUM', 'I-8 E Imperial Sand Hills', 'A', 110],
  [1217, 'YVR', 'SEA', 'I-5 S Peace Arch Border', 'A', 110, [[48.99, -122.75]]],
  [1218, 'YVR', 'YLW', 'TCH E (BC-1)', 'A', 105],
  [1219, 'YLW', 'CAL', 'TCH E (Trans-Canada)', 'A', 105],
];

const codeToId = new Map(ADVOSM_NODES.map((n) => [n.code, n.id]));
for (const n of NEW_NODES) codeToId.set(n.code, n.id);
const maxEdgeId = Math.max(...ADVOSM_EDGES.map((e) => e.id));
if (Math.min(...NEW_EDGES.map((e) => e[0])) <= maxEdgeId) {
  console.error(`New edge ids must exceed existing max id ${maxEdgeId}`);
  process.exit(1);
}

// ---- geometry helpers (identical encoding to build-corridor-geometries.mjs) ----
function perpDist(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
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
  const wpCoords = [
    [u.lon, u.lat],
    ...(viaList || []).map(([la, lo]) => [lo, la]),
    [v.lon, v.lat],
  ];
  const coordStr = wpCoords.map(([lo, la]) => `${lo.toFixed(5)},${la.toFixed(5)}`).join(';');
  const url = `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=simplified&geometries=geojson`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'AdvOSMWatchNav/26.15 (corridor-builder)' },
        signal: AbortSignal.timeout(20000),
      });
      if (res.status === 429 || res.status >= 500) {
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
        continue;
      }
      if (!res.ok) return null;
      const json = await res.json();
      const rt = json?.routes?.[0];
      if (!rt?.geometry?.coordinates?.length) return null;
      const rawLatLon = rt.geometry.coordinates.map(([lo, la]) => [la, lo]);
      rawLatLon[0] = [u.lat, u.lon];
      rawLatLon[rawLatLon.length - 1] = [v.lat, v.lon];
      let tol = 0.008;
      let simp = simplifyDP(rawLatLon, tol);
      while (simp.length > 78 && tol < 0.05) {
        tol *= 1.35;
        simp = simplifyDP(rawLatLon, tol);
      }
      return {
        distKm: Math.round((rt.distance / 1000) * 10) / 10,
        durMin: Math.max(1, Math.round(rt.duration / 60)),
        ...encodeDeltaLatLon(simp),
      };
    } catch {
      await new Promise((r) => setTimeout(r, 900 * (attempt + 1)));
    }
  }
  return null;
}

const results = [];
for (const [id, aCode, bCode, roadName, roadClass, speedLimitKmh, via] of NEW_EDGES) {
  const a = codeToId.get(aCode);
  const b = codeToId.get(bCode);
  const u = nodeById.get(a) ?? NEW_NODES.find((n) => n.id === a);
  const v = nodeById.get(b) ?? NEW_NODES.find((n) => n.id === b);
  process.stdout.write(`Fetching ${id} ${aCode}->${bCode} (${roadName})... `);
  const r = await fetchOsrm(u, v, via);
  if (!r) {
    console.log('FAILED (skipped)');
    continue;
  }
  results.push({ id, from: a, to: b, roadName, roadClass, distKm: r.distKm, durMin: r.durMin, speedLimitKmh, sLat: r.sLat, sLon: r.sLon, b64: r.b64, count: r.count });
  console.log(`${r.distKm} km, ${r.count} vertices`);
  await new Promise((r2) => setTimeout(r2, 250));
}

if (results.length !== NEW_EDGES.length) {
  console.error(`WARNING: ${NEW_EDGES.length - results.length} corridors failed to fetch and were skipped.`);
}

// ---- rewrite ADVOSM_NODES / ADVOSM_EDGES in the data module ----
// Insert BEFORE the closing '];' that immediately precedes the next export block
// (trailing comment lines between arrays would defeat an end-anchored regex).
if (src.includes('id: 251,') || src.includes('id: 1201,')) {
  console.log('Data module already contains v26.15 additions — skipping insertion.');
} else {
  let src2 = fs.readFileSync(DATA_FILE, 'utf8');
  const nodeLines = NEW_NODES.map(
    (n) => `  { id: ${n.id}, code: '${n.code}', name: '${n.name}', state: '${n.state}', lat: ${n.lat}, lon: ${n.lon}, ele: ${n.ele}, region: '${n.region}', tier: ${n.tier} },`
  ).join('\n');
  const edgesStart = src2.indexOf('export const ADVOSM_EDGES');
  const poisStart = src2.indexOf('export const ADVOSM_SURFACE_POIS');
  const nodesEnd = src2.lastIndexOf('];', edgesStart);
  src2 = src2.slice(0, nodesEnd) + '  // === v26.15 gateway hubs (San Diego, Vancouver) ===\n' + nodeLines + '\n' + src2.slice(nodesEnd);
  const edgeLines = results.map(
    (r) => `  { id: ${r.id}, from: ${r.from}, to: ${r.to}, roadName: '${r.roadName.replace(/'/g, "\\'")}', roadClass: '${r.roadClass}', distanceKm: ${r.distKm}, speedLimitKmh: ${r.speedLimitKmh}, warnings: [] },`
  ).join('\n');
  const edgesEnd = src2.lastIndexOf('];', src2.indexOf('export const ADVOSM_SURFACE_POIS'));
  src2 = src2.slice(0, edgesEnd) + '  // === v26.15 verified named-corridor additions (real OSM geometry via OSRM) ===\n' + edgeLines + '\n' + src2.slice(edgesEnd);
  fs.writeFileSync(DATA_FILE, src2);
}

// ---- merge geometries into the generated map ----
let geom = fs.readFileSync(GEOM_FILE, 'utf8');
const geomMatch = geom.match(/=\s*(\{[\s\S]*\});?\s*$/);
const geomObj = JSON.parse(geomMatch[1]);
for (const r of results) {
  geomObj[r.id] = [r.sLat, r.sLon, r.distKm, r.durMin, 1, r.b64];
}
const sortedKeys = Object.keys(geomObj).sort((a, b) => Number(a) - Number(b));
const geomMap = {};
for (const k of sortedKeys) geomMap[k] = geomObj[k];
const geomTs = `/* eslint-disable */
// AUTO-GENERATED by scripts/build-corridor-geometries.mjs (+ v26.15 incremental expansion) from real OpenStreetMap roads via OSRM.
// Format per edge id: [startLat, startLon, realOsmDistKm, realOsmDurMin, isRealRoad(1|0), chainedInt16DeltaB64]
export const CORRIDOR_GEOM_SCALE = 10000;
export const CORRIDOR_GEOMETRIES: Record<number, [number, number, number, number, number, string]> = ${JSON.stringify(geomMap)};
`;
fs.writeFileSync(GEOM_FILE, geomTs);
execSync('node scripts/build-corridor-bounds.mjs', { stdio: 'inherit' });

console.log(`\nDONE: added ${NEW_NODES.length} hubs and ${results.length} real named corridors (${Math.round(results.reduce((a, r) => a + r.count, 0))} vertices).`);
console.log('Next: node scripts/build-corridor-elevations.mjs --only=' + results.map((r) => r.id).join(','));
