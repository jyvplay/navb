/**
 * Reference corridor-graph regression, not continent-wide arbitrary-road verification.
 * The 500-mile threshold is 804.672 km, not the old 500 km threshold.
 * Ferry edges are excluded. Checks include independent endpoint and distance sanity.
 * Usage: node scripts/test-500mile-routes.mjs --runs=10 --seed=42
 */

import { createServer } from "vite";

const MIN_DISTANCE_KM = 500 * 1.609344;
// CLI: node scripts/test-500mile-routes.mjs [--runs 10] [--seed 1729]
const argVal = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`)) || (process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : undefined);
  const n = hit === undefined ? NaN : Number(hit.startsWith('--') ? hit.slice(hit.indexOf('=') + 1) : hit);
  return Number.isFinite(n) ? n : fallback;
};
const RUNS = argVal("runs", 10);
const SEED = argVal("seed", 1729);
if (!Number.isInteger(RUNS) || RUNS < 1 || RUNS > 1000) throw new Error('runs must be an integer from 1 through 1000');

// ---------- deterministic pseudo-random ----------
let rngState = SEED;
function rand() {
  rngState = (rngState * 1664525 + 1013904223) >>> 0;
  return rngState / 4294967296;
}
function pick(arr) {
  return arr[Math.floor(rand() * arr.length)];
}

// ---------- haversine ----------
const D2R = (Math.PI / 180);
function haversineKm(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * D2R;
  const dLon = (lon2 - lon1) * D2R;
  const a =
    Math.sin(dLat * 0.5) * Math.sin(dLat * 0.5) +
    Math.cos(lat1 * D2R) * Math.cos(lat2 * D2R) *
    Math.sin(dLon * 0.5) * Math.sin(dLon * 0.5);
  return 2 * 6371.0088 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

async function main() {
  const server = await createServer({
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });

  let computeContinentalRoute;
  let mod;
  let dataMod;
  try {
    mod = await server.ssrLoadModule("/src/reference/engine/continentalRouter.ts");
    computeContinentalRoute = mod.computeContinentalRoute;
    dataMod = await server.ssrLoadModule("/src/reference/data/advosmContinentalData.ts");
  } catch (e) {
    console.error("SSR load failed, cannot run tests:", e.message);
    await server.close();
    process.exit(1);
  }

  const nodes = dataMod.ADVOSM_NODES;
  const edges = dataMod.ADVOSM_EDGES;
  const corridorCount = edges.length;
  const ALL_REGIONS = [...new Set(nodes.map(n => n.region))];

  console.log("=".repeat(70));
  console.log("ADVOSM WatchNav 26 — 500+ Mile Navigation Test Suite");
  console.log("=".repeat(70));
  console.log(`Nodes (hubs):        ${nodes.length}`);
  console.log(`Edges (corridors):   ${edges.length}`);
  console.log(`Corridor geometries: ${corridorCount}`);
  console.log(`Runs:                ${RUNS}`);
  console.log(`Min distance:        ${MIN_DISTANCE_KM} km`);
  console.log(`Seed:                ${SEED}`);
  console.log("".repeat(70));

  // Build adjacency so we only test connected hubs
  const adj = new Map();
  for (const e of edges) {
    if (e.isFerry) continue;
    if (!adj.has(e.from)) adj.set(e.from, []);
    if (!adj.has(e.to)) adj.set(e.to, []);
    adj.get(e.from).push(e.to);
    adj.get(e.to).push(e.from);
  }

  // All node pairs > MIN_DISTANCE_KM apart that are in the same connected component
  const allPairs = [];
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];
      const d = haversineKm(a.lat, a.lon, b.lat, b.lon);
      if (d < MIN_DISTANCE_KM) continue;
      // same region family (avoid Hawaii <-> mainland, etc. where no road exists)
      // Road-connected eligibility (honest): CONUS + Alaska are joined by the Alcan,
      // Canada-wide and Mexico-wide are road-connected, and Puerto Rico is road-connected internally.
      // Hawaii and the island territories are reachable ONLY by ferry/air — never a road —
      // so they are excluded from a roadFollowPct>0 test by design.
      const ROAD_OK = new Set(["USA_East", "USA_Central", "USA_West", "USA_Alaska"]);
      const roadOkPair =
        (ROAD_OK.has(a.region) && ROAD_OK.has(b.region)) ||
        (a.region === "Canada" && b.region === "Canada") ||
        (a.region === "Mexico" && b.region === "Mexico") ||
        (a.region === "USA_Territories" && b.region === "USA_Territories");
      if (!roadOkPair) continue;
      allPairs.push({ a, b, dist: d });
    }
  }

  // Filter to pairs that have a graph path (reachable via edges)
  function reachable(startId, goalId) {
    const seen = new Set([startId]);
    const stack = [startId];
    while (stack.length) {
      const cur = stack.pop();
      if (cur === goalId) return true;
      for (const n of adj.get(cur) || []) {
        if (!seen.has(n)) {
          seen.add(n);
          stack.push(n);
        }
      }
    }
    return false;
  }

  const candidatePairs = allPairs.filter((p) => reachable(p.a.id, p.b.id));
  console.log(`Candidate hub pairs >${MIN_DISTANCE_KM} km & reachable: ${candidatePairs.length}`);

  if (candidatePairs.length < RUNS) {
    console.error(`ERROR: Only ${candidatePairs.length} candidate pairs, need ${RUNS}.`);
    await server.close();
    process.exit(1);
  }

  // Pick RUNS random pairs
  const chosen = [];
  const used = new Set();
  while (chosen.length < RUNS) {
    const p = pick(candidatePairs);
    const key = `${p.a.id}->${p.b.id}`;
    if (used.has(key)) continue;
    used.add(key);
    chosen.push(p);
  }

  console.log("-".repeat(70));
  let pass = 0;
  let fail = 0;

  for (let run = 0; run < RUNS; run++) {
    const { a, b, dist } = chosen[run];
    const t0 = performance.now();

    try {
      const route = computeContinentalRoute(
        a.id,
        b.id,
        "AUTO_FAST",
        ALL_REGIONS,
        { lat: a.lat, lon: a.lon, headingDeg: 0 },
        { objective: "FASTEST", avoid: { avoidTolls: false, avoidHighways: false, avoidFerries: true, avoidUnpaved: false, avoidBorders: false, avoidTraffic: false }, vehicle: { id: "gas_sedan", name: "Gas Sedan", powertrain: "ICE", capacity: 15, startPct: 100, restIntervalMin: 120, efficiency: 30 } }
      );

      const elapsed = Math.round((performance.now() - t0) * 100) / 100;
      const checks = [];
      let routeOk = true;

      if (!route) {
        checks.push("FAIL: route is null");
        routeOk = false;
      } else {
        if (route.pointCount < 2) { checks.push("FAIL: pointCount < 2"); routeOk = false; }
        else checks.push(`PASS: points=${route.pointCount}`);

        if (route.totalDistanceKm < MIN_DISTANCE_KM) { checks.push(`FAIL: dist=${route.totalDistanceKm.toFixed(1)}km < ${MIN_DISTANCE_KM}`); routeOk = false; }
        else checks.push(`PASS: dist=${route.totalDistanceKm.toFixed(1)}km`);

        if (!route.diagnostics) { checks.push("FAIL: no diagnostics"); routeOk = false; }
        else {
          const d = route.diagnostics;
          if (d.roadFollowPct <= 0) { checks.push(`FAIL: roadFollowPct=${d.roadFollowPct} (no road connection)`); routeOk = false; }
          else if (d.roadFollowPct < 100) { checks.push(`WARN: roadFollowPct=${d.roadFollowPct}% (ferry segments present)`); }
          else checks.push(`PASS: roadFollowPct=${d.roadFollowPct}% algo=${d.algorithm}`);

          if (!d.sourceLabel) { checks.push("FAIL: no sourceLabel"); routeOk = false; }
          else checks.push(`PASS: source="${d.sourceLabel}"`);

          if (d.statesExpanded === undefined) { checks.push("FAIL: no statesExpanded"); routeOk = false; }
          else checks.push(`PASS: statesExpanded=${d.statesExpanded}`);
        }

        if (route.maneuvers.length < 2) { checks.push(`FAIL: maneuvers=${route.maneuvers.length}`); routeOk = false; }
        else checks.push(`PASS: maneuvers=${route.maneuvers.length}`);

        if (route.totalDurationMin <= 0) { checks.push("FAIL: duration <= 0"); routeOk = false; }
        else checks.push(`PASS: duration=${Math.round(route.totalDurationMin)}min`);

        if (!Number.isFinite(route.totalDistanceKm) || route.totalDistanceKm < dist * 0.98) { checks.push("FAIL: road distance is shorter than independent endpoint geodesic"); routeOk = false; }
        const last = (route.pointCount - 1) * 4;
        if (haversineKm(a.lat, a.lon, route.polyline[0], route.polyline[1]) > 0.15 || haversineKm(b.lat, b.lon, route.polyline[last], route.polyline[last + 1]) > 0.15) { checks.push("FAIL: geometry does not reach the requested hub endpoints"); routeOk = false; }
        for (let i = 0; i < route.pointCount; i++) {
          if (!Number.isFinite(route.polyline[i * 4]) || !Number.isFinite(route.polyline[i * 4 + 1]) || !Number.isFinite(route.polyline[i * 4 + 3]) || (i && route.polyline[i * 4 + 3] < route.polyline[(i - 1) * 4 + 3])) { checks.push("FAIL: non-finite or non-monotonic geometry"); routeOk = false; break; }
        }
        if (route.ramUsedBytes > 24 * 1024 * 1024) { checks.push("FAIL: RAM > 24MB"); routeOk = false; }
      }

      if (routeOk) {
        pass++;
        console.log(`\n[RUN ${run + 1}/${RUNS}] PASS — ${a.code} (${a.name}) → ${b.code} (${b.name})`);
        console.log(`         crow=${dist.toFixed(1)}km route=${route.totalDistanceKm.toFixed(1)}km ${elapsed}ms`);
        checks.forEach((c) => console.log(`         ${c}`));
      } else {
        fail++;
        console.log(`\n[RUN ${run + 1}/${RUNS}] FAIL — ${a.code} (${a.name}) → ${b.code} (${b.name})`);
        console.log(`         crow=${dist.toFixed(1)}km`);
        checks.forEach((c) => console.log(`         ${c}`));
      }
    } catch (err) {
      fail++;
      console.log(`\n[RUN ${run + 1}/${RUNS}] ERROR — ${a.code} → ${b.code}: ${err.message}`);
    }
  }

  console.log("-".repeat(70));
  console.log(`RESULTS: ${pass}/${RUNS} passed, ${fail}/${RUNS} failed`);
  console.log("=".repeat(70));

  await server.close();

  if (fail > 0) {
    process.exit(1);
  }
  console.log("ALL REFERENCE 500+ MILE CORRIDOR CHECKS PASSED (not a road coverage certificate)");
}

main().catch((e) => {
  console.error("FATAL:", e);
  process.exit(1);
});
