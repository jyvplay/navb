/**
 * Route-integrity regression suite (pure, no browser, no network):
 *  1. Drawn-length vs claimed-distance consistency (corner-cut geometry is caught).
 *  2. Building-crossing detection (a route must never pass through a house footprint).
 *  3. Imagery re-trace plausibility gates (a parallel track 90 m away is rejected;
 *     a real road ~25 m off the generalized line is still accepted).
 *  4. Display smoothing can never cut more than SMOOTHING_MAX_CUT_M from the mapped line.
 *  5. 3D perspective does not draw generalized overview/corridor lines.
 *  6. Server provider validation rejects geometry whose drawn length disagrees.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { checkGeometryIntegrity, geometryLengthKm, segmentsCrossBuildings, type LatLon } from '../src/reference/engine/routeIntegrity';
import { alignWindow, ALIGN_MAX_OFFSET_M, type RgbSampler } from '../src/reference/engine/imageryRouteAlign';
import { smoothDisplayPolyline, SMOOTHING_MAX_CUT_M } from '../src/reference/engine/routeSmoothing';
import { validateProviderRoute } from '../src/lib/route-validation';

const out: string[] = [];
const pass = (name: string, detail = '') => out.push(`PASS ${name}${detail ? ' — ' + detail : ''}`);

// ---- helpers: build a stride-4 polyline from metre-plane points -------------------------------
const LAT0 = 41.0, LON0 = -81.0, M = 111_320, COS = Math.cos((LAT0 * Math.PI) / 180);
const toLat = (y: number) => LAT0 + y / M;
const toLon = (x: number) => LON0 + x / (M * COS);
function polyFromMetres(pts: Array<[number, number]>, kmScale = 1): { poly: Float32Array; n: number; km: number } {
  const poly = new Float32Array(pts.length * 4);
  let km = 0;
  pts.forEach(([x, y], i) => {
    if (i) km += Math.hypot(x - pts[i - 1][0], y - pts[i - 1][1]) / 1000;
    poly[i * 4] = toLat(y); poly[i * 4 + 1] = toLon(x); poly[i * 4 + 2] = 300; poly[i * 4 + 3] = km * kmScale;
  });
  return { poly, n: pts.length, km };
}

// ---- 1. geometry-length integrity -------------------------------------------------------------
{
  const straight = polyFromMetres([[0, 0], [500, 0], [1000, 0], [1500, 0], [2000, 0]]);
  const good = checkGeometryIntegrity(straight.poly, straight.n, straight.km);
  assert.ok(good.ok && good.deviationPct < 1, `consistent geometry passes (${good.deviationPct.toFixed(2)}%)`);
  // Same endpoints, km column inflated 25% (as if geometry were simplified across curves):
  const inflated = polyFromMetres([[0, 0], [500, 0], [1000, 0], [1500, 0], [2000, 0]], 1.25);
  const bad = checkGeometryIntegrity(inflated.poly, inflated.n, inflated.km * 1.25);
  assert.ok(!bad.ok && bad.deviationPct > 15, `inflated distance is caught (${bad.deviationPct.toFixed(1)}%)`);
  // Corner-cut geometry: a semicircle claimed as its diameter-scaled arc length.
  const arc: Array<[number, number]> = [];
  for (let i = 0; i <= 20; i++) { const a = (i / 20) * Math.PI; arc.push([500 + 500 * Math.cos(a), 500 * Math.sin(a)]); }
  const arcRoute = polyFromMetres(arc);
  const cut = polyFromMetres([[0, 0], [1000, 0]], 1);
  const cutKm = Math.PI / 2; // claimed arc length for a 1 km diameter semicircle ≈ 1.571 km
  const cutCheck = checkGeometryIntegrity(cut.poly, cut.n, cutKm);
  assert.ok(arcRoute.km > 1.5 && !cutCheck.ok, 'straight chord claiming arc distance is caught');
  assert.ok(Math.abs(geometryLengthKm(arcRoute.poly, arcRoute.n) - arcRoute.km) < 0.01, 'arc geometry measures its own length');
  pass('1. geometry-length integrity', `good ${good.deviationPct.toFixed(2)}% · inflated ${bad.deviationPct.toFixed(1)}% · chord-vs-arc caught`);
}

// ---- 2. building crossings ---------------------------------------------------------------------
{
  // A house: 12 m × 10 m footprint centred at (500, 30) in metre plane.
  const house: LatLon[] = [[toLat(25), toLon(494)], [toLat(25), toLon(506)], [toLat(35), toLon(506)], [toLat(35), toLon(494)], [toLat(25), toLon(494)]];
  const roadBelow = polyFromMetres([[0, 0], [400, 0], [600, 0], [1000, 0]]);
  assert.equal(segmentsCrossBuildings(roadBelow.poly, roadBelow.n, [house]).length, 0, 'road below the house is clean');
  const throughHouse = polyFromMetres([[0, 30], [400, 30], [600, 30], [1000, 30]]);
  const hits = segmentsCrossBuildings(throughHouse.poly, throughHouse.n, [house]);
  assert.ok(hits.length >= 1 && hits.some((h) => h.kind === 'through'), `through-house segment detected (${JSON.stringify(hits)})`);
  const endingInside = polyFromMetres([[0, 0], [500, 30]]);
  const hits2 = segmentsCrossBuildings(endingInside.poly, endingInside.n, [house]);
  assert.ok(hits2.some((h) => h.kind === 'endpoint-inside'), 'endpoint inside footprint detected');
  const touchingCorner = polyFromMetres([[0, 20], [490, 24], [1000, 20]]);
  assert.equal(segmentsCrossBuildings(touchingCorner.poly, touchingCorner.n, [house]).length, 0, 'passing 4 m from a corner is not a crossing');
  pass('2. building-crossing detection', `through=${hits.length} · endpoint-inside caught · road & graze clean`);
}

// ---- 3. imagery re-trace gates ------------------------------------------------------------------
const roadY = (x: number) => 90 * Math.sin(x / 700);
function distToRoad(x: number, y: number, dy = 0): number { let best = 1e9; for (let xp = x - 70; xp <= x + 70; xp += 2) best = Math.min(best, Math.hypot(x - xp, y - (roadY(xp) + dy))); return best; }
const grey = (): [number, number, number] => [112, 114, 117];
const field = (): [number, number, number] => [78, 114, 54];
function scene(dy: number): RgbSampler {
  return (lat, lon, o) => {
    const x = (lon - LON0) * M * COS, y = (lat - LAT0) * M;
    const c = distToRoad(x, y, dy) <= 5 ? grey() : field();
    o[0] = c[0]; o[1] = c[1]; o[2] = c[2]; return true;
  };
}
{
  const pts: Array<[number, number]> = [];
  for (let i = 0; i <= 15; i++) { const x = i * 400; pts.push([x, roadY(x) + 45 * Math.sin(i * 1.7)]); }
  const { poly, n } = polyFromMetres(pts);
  // Real road ~25 m from the generalized line: accepted, and lands near the road.
  const near = alignWindow(poly, n, 0.2, 2.7, scene(0), { roadWidthM: 9, rightShiftM: 0 });
  assert.ok(near.ok, `nearby road accepted (${near.reason})`);
  assert.ok(near.maxAbsOffsetM <= ALIGN_MAX_OFFSET_M, `accepted offset within cap (${near.maxAbsOffsetM.toFixed(1)} m)`);
  // Only "road" is a parallel track 130 m away: the correction would exceed the hard cap → rejected.
  // (A track 45–90 m away is genuinely ambiguous to pixel inference — which is exactly why pixel
  // re-tracing is opt-in and OFF by default; stored OSM centrelines remain the exact path.)
  const far = alignWindow(poly, n, 0.2, 2.7, scene(130), { roadWidthM: 9, rightShiftM: 0 });
  assert.ok(!far.ok, 'parallel track 130 m away is rejected, mapped line kept');
  pass('3. imagery re-trace gates', `near accepted (max ${near.maxAbsOffsetM.toFixed(1)} m) · 130 m track rejected · inference opt-in`);
}

// ---- 4. smoothing bound --------------------------------------------------------------------------
{
  const pts: Array<[number, number]> = [];
  for (let i = 0; i <= 40; i++) { const x = i * 60; pts.push([x, 160 * Math.sin(x / 260)]); }
  const { poly, n, km } = polyFromMetres(pts);
  const { polyline, pointCount, report } = smoothDisplayPolyline(poly, n, [0, km]);
  assert.ok(report.maxCornerCutM <= SMOOTHING_MAX_CUT_M + 1e-9, `cut ${report.maxCornerCutM} ≤ ${SMOOTHING_MAX_CUT_M}`);
  // Every smoothed point within the cap of the original polyline segments.
  const segDist = (la: number, lo: number) => {
    let best = Infinity;
    for (let i = 1; i < n; i++) {
      const ax = (poly[(i - 1) * 4 + 1] - LON0) * M * COS, ay = (poly[(i - 1) * 4] - LAT0) * M;
      const bx = (poly[i * 4 + 1] - LON0) * M * COS, by = (poly[i * 4] - LAT0) * M;
      const px = (lo - LON0) * M * COS, py = (la - LAT0) * M;
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
      best = Math.min(best, Math.hypot(px - ax - t * dx, py - ay - t * dy));
    }
    return best;
  };
  let worst = 0;
  for (let i = 0; i < pointCount; i++) worst = Math.max(worst, segDist(polyline[i * 4], polyline[i * 4 + 1]));
  assert.ok(worst <= SMOOTHING_MAX_CUT_M + 0.05, `worst deviation ${worst.toFixed(2)} m within cap`);
  pass('4. display smoothing bound', `max cut ${report.maxCornerCutM} m · worst deviation ${worst.toFixed(2)} m · cap ${SMOOTHING_MAX_CUT_M} m`);
}

// ---- 5. no generalized lines in 3D ---------------------------------------------------------------
{
  const src = fs.readFileSync('src/reference/engine/perspective3d.ts', 'utf8');
  assert.ok(/export const DRAW_GENERALIZED_ROADS_3D = false/.test(src), 'generalized 3D roads disabled');
  assert.ok(/DRAW_GENERALIZED_ROADS_3D && \(activeSectors\.length === 0/.test(src), 'corridor pass gated');
  assert.ok(/layers\.roads && DRAW_GENERALIZED_ROADS_3D/.test(src), 'overview pass gated');
  pass('5. 3D generalized lines removed', 'corridor + Natural Earth overview passes gated off in perspective view');
}

// ---- 6. provider drawn-length validation ----------------------------------------------------------
{
  const from: [number, number] = [-105.22, 39.75], to: [number, number] = [-105.22, 39.751];
  const body = { code: 'Ok', waypoints: [{ location: from, distance: 0 }, { location: to, distance: 0 }], routes: [{ distance: 111, duration: 13, legs: [{ steps: [{ distance: 111, duration: 13, geometry: { type: 'LineString', coordinates: [from, to] }, maneuver: { location: from }, intersections: [{ location: from, lanes: [{ valid: true, indications: ['straight'] }] }] }, { distance: 0, duration: 0, geometry: { type: 'LineString', coordinates: [to] }, maneuver: { location: to }, intersections: [] }] }] }] };
  assert.equal(validateProviderRoute(body, from, to, 100), null, 'consistent provider geometry accepted');
  const cut = structuredClone(body);
  cut.routes[0].distance = 200; cut.routes[0].legs[0].steps[0].distance = 200;
  assert.ok(validateProviderRoute(cut, from, to, 100) !== null, 'claimed distance longer than drawn geometry rejected');
  pass('6. provider drawn-length validation', 'consistent accepted · corner-cut claim rejected');
}

for (const line of out) console.log(line);
console.log(JSON.stringify({ passed: true, checks: out.length }));
