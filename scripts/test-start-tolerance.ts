/**
 * Start-navigation GPS tolerance + mid-route join + catch-up regression.
 *   npx tsx scripts/test-start-tolerance.ts
 * Uses the production snapToRoute / computeNavProgress on a synthetic 5 km
 * east-west route at 39.75°N (one vertex every ~50 m).
 */
import fs from 'node:fs';
import { snapToRoute, computeNavProgress, fuzzySnapOnRoute } from '../src/reference/engine/liveNavigator';
import type { ComputedRoute } from '../src/reference/types/navigation';

const LAT = 39.75, LON0 = -105.0, N = 101, STEP_KM = 0.05;
const mPerDegLon = 111_320 * Math.cos((LAT * Math.PI) / 180);
const poly = new Float32Array(N * 4);
for (let i = 0; i < N; i++) {
  poly[i * 4] = LAT;
  poly[i * 4 + 1] = LON0 + (i * STEP_KM * 1000) / mPerDegLon;
  poly[i * 4 + 2] = 0;
  poly[i * 4 + 3] = i * STEP_KM;
}
const route = {
  originId: 0, destinationId: 1, profile: 'AUTO_FAST', kind: 'GRAPH', destLabel: 'Test',
  destLat: LAT, destLon: poly[(N - 1) * 4 + 1], totalDistanceKm: (N - 1) * STEP_KM, totalDurationMin: 5,
  totalAscentM: 0, totalDescentM: 0, computeTimeMs: 0, ramUsedBytes: 0, crossedRegions: [],
  polyline: poly, pointCount: N, maneuvers: [], upAhead: [],
} as unknown as ComputedRoute;

const START_TOLERANCE_M = 500;
const offsetLat = (m: number) => LAT + m / 111_320;
const lonAtKm = (km: number) => LON0 + (km * 1000) / mPerDegLon;
const lines: string[] = [];
let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail: string) => {
  lines.push(`${ok ? 'PASS' : 'FAIL'} ${name} — ${detail}`);
  if (ok) pass++; else fail++;
};
const startDecision = (lat: number, lon: number) => {
  const originM = Math.hypot((lat - LAT) * 111_320, (lon - LON0) * mPerDegLon);
  const snap = snapToRoute(route, lat, lon, 0);
  const pathM = snap ? snap.crossTrackM : Infinity;
  return { allowed: Math.min(originM, pathM) <= START_TOLERANCE_M, originM, pathM, snap };
};

let d = startDecision(offsetLat(450), LON0);
check('origin + 450 m is accepted (GPS tolerance)', d.allowed, `origin ${d.originM.toFixed(0)} m`);
d = startDecision(offsetLat(-520), LON0 - 0.001);
check('origin + 520 m is rejected', !d.allowed, `min ${Math.min(d.originM, d.pathM).toFixed(0)} m`);
d = startDecision(offsetLat(30), lonAtKm(2.5));
check('start on path at 2.5 km joins mid-route', d.allowed && !!d.snap && Math.abs(d.snap.alongKm - 2.5) < 0.06,
  `alongKm ${d.snap?.alongKm.toFixed(3)} · cross ${d.pathM.toFixed(0)} m`);
d = startDecision(offsetLat(480), lonAtKm(3.7));
check('480 m beside the path at 3.7 km is accepted (approach)', d.allowed && !!d.snap && Math.abs(d.snap.alongKm - 3.7) < 0.06,
  `alongKm ${d.snap?.alongKm.toFixed(3)} · cross ${d.pathM.toFixed(0)} m`);

// Catch-up: hint is stuck at segment 0 while the user is really at 4.1 km.
const p = computeNavProgress(route, offsetLat(10), lonAtKm(4.1), 25, 0);
check('progress catches up from a stale origin hint to 4.1 km', !!p && Math.abs(p.alongKm - 4.1) < 0.06 && !p.offRoute,
  `alongKm ${p?.alongKm.toFixed(3)} · remaining ${p?.remainingKm.toFixed(3)} km · offRoute ${p?.offRoute}`);
// Approach phase: 300 m beside the route at 1 km is off-corridor but within tolerance.
const a = computeNavProgress(route, offsetLat(300), lonAtKm(1.0), 0, 0);
check('approach at 300 m reports off-corridor but within start tolerance (no reroute)', !!a && a.offRoute && a.crossTrackM <= START_TOLERANCE_M,
  `cross ${a?.crossTrackM.toFixed(0)} m · corridor ${a?.corridorM.toFixed(0)} m`);

const fzIn = fuzzySnapOnRoute(route, offsetLat(20), lonAtKm(1.2), 0, 15);
check('fuzzy nav snaps 20 m offset when GPS accuracy 15 m (diameter 30 m)', !!fzIn && Math.abs(fzIn.alongKm - 1.2) < 0.06 && fzIn.crossTrackM < 25,
  `along ${fzIn?.alongKm.toFixed(3)} · cross ${fzIn?.crossTrackM.toFixed(0)} m`);
const fzOut = fuzzySnapOnRoute(route, offsetLat(45), lonAtKm(1.2), 0, 15);
check('fuzzy nav keeps raw GPS at 45 m offset when error diameter is 30 m', fzOut === null, `snap ${fzOut ? fzOut.crossTrackM.toFixed(0) : 'null'}`);
const fzWide = fuzzySnapOnRoute(route, offsetLat(80), lonAtKm(1.2), 0, 50);
check('fuzzy nav snaps 80 m offset when GPS accuracy 50 m (diameter 100 m)', !!fzWide && fzWide.crossTrackM < 85,
  `cross ${fzWide?.crossTrackM.toFixed(0)} m`);

lines.push('', `${pass}/${pass + fail} start-tolerance checks passed`);
fs.mkdirSync('test-results', { recursive: true });
fs.writeFileSync('test-results/start-tolerance.txt', lines.join('\n') + '\n');
console.log(lines.join('\n'));
process.exit(fail ? 1 : 0);
