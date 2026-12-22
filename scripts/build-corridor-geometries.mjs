#!/usr/bin/env node
/**
 * Fetches real OpenStreetMap road & trail geometries via OSRM (router.project-osrm.org)
 * for every non-ferry edge in ADVOSM_EDGES, Douglas-Peucker simplifies to ~150-450m
 * fidelity, and encodes chained Int16 deltas (1e-4 deg ≈ 11m precision) into
 * src/reference/data/geo/corridorGeometries.generated.ts.
 */
import fs from 'node:fs';
import { execSync } from 'node:child_process';

// Bundle advosmContinentalData.ts to a temp ESM file so Node can import it cleanly
execSync(
  'npx esbuild src/reference/data/advosmContinentalData.ts --bundle --platform=node --format=esm --outfile=/tmp/advosm_data_export.mjs --log-level=error',
  { stdio: 'inherit' }
);
const { ADVOSM_NODES, ADVOSM_EDGES } = await import('/tmp/advosm_data_export.mjs');

// ---- Incremental mode: node scripts/build-corridor-geometries.mjs --only=800,801,...
// Fetches OSRM geometry only for the requested edge ids and merges them into the
// existing generated file. Used when adding new corridors without re-fetching the world.
const onlyArg = process.argv.find((a) => a.startsWith('--only='));
const ONLY = onlyArg ? new Set(onlyArg.slice('--only='.length).split(',').map((s) => Number(s.trim())).filter(Boolean)) : null;
let existingEntries = {};
if (ONLY) {
  try {
    const src = fs.readFileSync('src/reference/data/geo/corridorGeometries.generated.ts', 'utf8');
    const m = src.match(/CORRIDOR_GEOMETRIES[^=]*=\s*(\{[\s\S]*\});?\s*$/);
    if (m) {
      existingEntries = JSON.parse(m[1]);
      console.log(`Incremental build: ${Object.keys(existingEntries).length} existing geometries loaded; fetching ${ONLY.size} requested edge(s)`);
    }
  } catch (e) {
    console.warn('Could not parse existing corridorGeometries.generated.ts — merged output will contain only fetched edges:', e.message);
  }
}

const nodeById = new Map(ADVOSM_NODES.map((n) => [n.id, n]));

// Validate no unnamed roads in the edge set
const unnamedEdges = ADVOSM_EDGES.filter((e) => !e.roadName || e.roadName.trim().length === 0);
if (unnamedEdges.length > 0) {
  console.error(`ERROR: ${unnamedEdges.length} edges have no roadName:`);
  for (const e of unnamedEdges) {
    console.error(`  Edge ${e.id}: from=${e.from} to=${e.to} roadName='${e.roadName}'`);
  }
  process.exit(1);
}
console.log(`Validated: ${ADVOSM_EDGES.length} edges, all have named roads.`);

// Mid-corridor road anchor points for parallel/alternative edges that share (from, to)
// so each parallel edge follows its true physical highway (e.g. US-1 vs I-95, US-30 vs I-76, HI-11 vs HI-190)
const ALT_WAYPOINTS = {
  125: [[40.299, -74.682]], // US-1 S through Princeton/Lawrenceville NJ
  126: [[40.037, -76.305]], // US-30 W through Lancaster PA
  127: [[39.536, -76.348]], // US-1 S Bel Air / Conowingo MD
  128: [[40.489, -78.395]], // US-22 W Altoona / Hollidaysburg PA
  129: [[40.758, -82.515], [41.079, -85.139]], // US-30 W Mansfield -> Fort Wayne
  124: [[35.362, -84.294]], // TAT Tellico Plains TN
  440: [[38.403, -96.181]], // US-50 / US-77 Emporia KS
  611: [[26.512, -100.175]], // MEX-85 Libre Sabinas Hidalgo
  708: [[19.726, -155.529]], // HI-200 Saddle Rd Mauna Kea
  709: [[19.126, -155.595]], // HI-11 South Volcano Belt / Naalehu
  712: [[18.133, -66.166]], // PR-1 / PR-14 Cayey Cordillera
  1175: [[36.2704, -121.8081], [35.6433, -121.1869]], // CA-1 Big Sur -> San Simeon
  1183: [[37.7703, -111.6022]], // UT-12 Escalante
};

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
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    if (e - s <= 1) continue;
    let maxD = 0;
    let idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = perpDist(pts[i], pts[s], pts[e]);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD > tol && idx > 0) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

const SCALE = 10000; // 1e-4 deg (~11.1m)

function encodeDeltaLatLon(latLonPts) {
  // Ensure no single step exceeds 2.8 deg so Int16 never overflows
  const dense = [latLonPts[0]];
  for (let i = 1; i < latLonPts.length; i++) {
    const prev = dense[dense.length - 1];
    const cur = latLonPts[i];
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
    curLatQ += dLa;
    curLonQ += dLo;
  }
  return {
    sLat: Number((Math.round(dense[0][0] * SCALE) / SCALE).toFixed(4)),
    sLon: Number((Math.round(dense[0][1] * SCALE) / SCALE).toFixed(4)),
    b64: Buffer.from(new Int16Array(deltas).buffer).toString('base64'),
    count: deltas.length / 2 + 1,
  };
}

async function fetchOsrmEdge(edge) {
  const u = nodeById.get(edge.from);
  const v = nodeById.get(edge.to);
  if (!u || !v) return null;

  if (edge.isFerry) {
    // Sea / ferry route: smooth great-circle waypoints (never claims to be a land road)
    const pts = [];
    const steps = 10;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      pts.push([u.lat + (v.lat - u.lat) * t, u.lon + (v.lon - u.lon) * t]);
    }
    return {
      id: edge.id,
      distKm: edge.distanceKm,
      durMin: Math.round((edge.distanceKm / Math.max(20, edge.speedLimitKmh)) * 60),
      realRoad: false,
      ...encodeDeltaLatLon(pts),
    };
  }

  const viaList = ALT_WAYPOINTS[edge.id] || (edge.via ? edge.via.map(([la, lo]) => [la, lo]) : []);
  const wpCoords = [
    [u.lon, u.lat],
    ...viaList.map(([la, lo]) => [lo, la]),
    [v.lon, v.lat],
  ];
  const coordStr = wpCoords.map(([lo, la]) => `${lo.toFixed(5)},${la.toFixed(5)}`).join(';');
  const osrmProfile = edge.roadClass === '5' ? 'foot' : 'driving';
  const url = `https://router.project-osrm.org/route/v1/${osrmProfile}/${coordStr}?overview=simplified&geometries=geojson`;

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'AdvOSMWatchNav/26.0 (corridor-builder)' },
        signal: AbortSignal.timeout(18000),
      });
      if (res.status === 429 || res.status >= 500) {
        await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
        continue;
      }
      if (!res.ok) break;
      const json = await res.json();
      const rt = json?.routes?.[0];
      if (!rt?.geometry?.coordinates?.length) break;

      const rawLatLon = rt.geometry.coordinates.map(([lo, la]) => [la, lo]);
      // Ensure exact endpoints so adjacent edges meet cleanly
      rawLatLon[0] = [u.lat, u.lon];
      rawLatLon[rawLatLon.length - 1] = [v.lat, v.lon];

      // Adaptive Douglas-Peucker simplification keeping max ~75 vertices per edge
      let tol = edge.distanceKm > 800 ? 0.008 : edge.distanceKm > 300 ? 0.0045 : 0.0022;
      let simp = simplifyDP(rawLatLon, tol);
      while (simp.length > 78 && tol < 0.05) {
        tol *= 1.35;
        simp = simplifyDP(rawLatLon, tol);
      }
      return {
        id: edge.id,
        distKm: Math.round((rt.distance / 1000) * 10) / 10,
        durMin: Math.max(1, Math.round(rt.duration / 60)),
        realRoad: true,
        ...encodeDeltaLatLon(simp),
      };
    } catch {
      await new Promise((r) => setTimeout(r, 900 * (attempt + 1)));
    }
  }

  // Fallback only if OSRM could not connect an isolated wilderness trail
  const fallbackPts = [
    [u.lat, u.lon],
    ...viaList,
    [v.lat, v.lon],
  ];
  return {
    id: edge.id,
    distKm: edge.distanceKm,
    durMin: Math.round((edge.distanceKm / Math.max(5, edge.speedLimitKmh)) * 60),
    realRoad: false,
    ...encodeDeltaLatLon(fallbackPts),
  };
}

const results = [];
let okRoad = 0;
let ferryOrFallback = 0;
let totalVerts = 0;

// Polite concurrency = 4
const queue = [...(ONLY ? ADVOSM_EDGES.filter((e) => ONLY.has(e.id)) : ADVOSM_EDGES)];
if (ONLY) {
  const missing = [...ONLY].filter((id) => !ADVOSM_EDGES.some((e) => e.id === id));
  if (missing.length) console.warn(`WARNING: edge ids not found in ADVOSM_EDGES: ${missing.join(', ')}`);
  console.log(`Fetching ${queue.length} edge(s): ${queue.map((e) => e.id).join(', ')}`);
}
async function worker() {
  while (queue.length > 0) {
    const edge = queue.shift();
    if (!edge) break;
    const item = await fetchOsrmEdge(edge);
    if (item) {
      results.push(item);
      totalVerts += item.count;
      if (item.realRoad) okRoad++;
      else ferryOrFallback++;
    }
    if (results.length % 25 === 0) {
      console.log(`Progress: ${results.length}/${ADVOSM_EDGES.length} (real OSM roads=${okRoad}, ferry/fallback=${ferryOrFallback})`);
    }
    await new Promise((r) => setTimeout(r, 80));
  }
}

await Promise.all([worker(), worker(), worker(), worker()]);
results.sort((a, b) => a.id - b.id);

const mapObj = {};
for (const r of results) {
  mapObj[r.id] = [r.sLat, r.sLon, r.distKm, r.durMin, r.realRoad ? 1 : 0, r.b64];
}
// Incremental mode: merge newly fetched geometries over the existing table
if (ONLY) {
  const merged = { ...existingEntries, ...mapObj };
  for (const r of results) merged[r.id] = [r.sLat, r.sLon, r.distKm, r.durMin, r.realRoad ? 1 : 0, r.b64];
  // Drop keys for edges no longer present (none expected in incremental mode)
  var finalObj = merged;
} else {
  var finalObj = mapObj;
}

// Keep a stable, sorted key order in the generated file
const sortedObj = {};
for (const k of Object.keys(finalObj).map(Number).sort((a, b) => a - b)) sortedObj[k] = finalObj[k];

const tsOut = `/* eslint-disable */
// AUTO-GENERATED by scripts/build-corridor-geometries.mjs from real OpenStreetMap roads via OSRM.
// Format per edge id: [startLat, startLon, realOsmDistKm, realOsmDurMin, isRealRoad(1|0), chainedInt16DeltaB64]
export const CORRIDOR_GEOM_SCALE = ${SCALE};
export const CORRIDOR_GEOMETRIES: Record<number, [number, number, number, number, number, string]> = ${JSON.stringify(sortedObj)};
`;

fs.writeFileSync('src/reference/data/geo/corridorGeometries.generated.ts', tsOut);
execSync('node scripts/build-corridor-bounds.mjs', { stdio: 'inherit' });
const kb = (fs.statSync('src/reference/data/geo/corridorGeometries.generated.ts').size / 1024).toFixed(1);
console.log(`DONE! Wrote src/reference/data/geo/corridorGeometries.generated.ts (${kb} KB)`);
console.log(`Edges=${results.length} (table now holds ${Object.keys(sortedObj).length} geometries), Real OSM roads=${okRoad}, Ferries/Fallbacks=${ferryOrFallback}, Total road vertices=${totalVerts}`);
