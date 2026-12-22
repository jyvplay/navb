/**
 * Regression suite for WatchNav Studio v28 advances:
 *  1. Preflight Route Partition Planner & tight corridor-tube state pruning (real 52 PRZ2 + 128 WNG5 + city sectors)
 *  2. Real DEM 3x3 Horn slope/aspect/relief analyzer (Bluefield WV Terrarium tile + honest null refusal)
 *  3. JJ's Lab #2 Menger curvature corner speed & DEM-gated Eco-Glide coast cue
 *  4. JJ's Lab #3 Emergency median GeoJSON export
 *  5. JJ's Lab #4 Apple Watch RAM & Battery efficiency governor
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTripPreflightPlan } from '../src/reference/engine/preflightPlanner';
import { corridorStates, type PrsIndexEntry } from '../src/reference/engine/prisecGraph';
import { CITY_SECTOR_INDEX } from '../src/reference/data/geo/cityMainStreets.generated';
import type { Neighborhood } from '../src/reference/engine/neighborhoodBuildings';
import { computeDemSlopeAspect } from '../src/reference/engine/topoContourBackup';
import {
  computeUpcomingCornerAdvisory,
  computeWatchEfficiencyReport,
  exportMedianCrossoversGeoJson,
} from '../src/reference/engine/watchTelemetryLab';
import type { ComputedRoute, TripStatsSnapshot } from '../src/reference/types/navigation';
import { tigerPolicyMask, tigerRouteType } from '../src/reference/engine/tigerPolicy';
import { routeTigerCounties, tigerPolicyForAvoid } from '../src/reference/engine/tigerRouter';
import { computeVehicleIndicator, computeVehiclePose, drawRealisticVehicle3D, sampleVehicleRoadGradePct } from '../src/reference/engine/vehicleModel3d';
import { createCam3d, routeFarRangeM, routeTaperAt, strokeRouteTapered, strokeWay3d, ROUTE_TAPER } from '../src/reference/engine/perspective3d';
import { orbitLodZoom, orbitWarmTiles } from '../src/reference/engine/ground3d';
import { orbitPose } from '../src/reference/engine/destinationOrbit';
import { drawHydroplaneSign, hydroSeverity, HAZARD_SIGN_STYLE } from '../src/reference/engine/hazardSign';
import { AERIAL720_OUTPUT_PIXELS, aerial720AtlasTileCount, aerial720AtlasTilePx, aerial720Output, aerial720ShaderGain, clampReconstructedChannel } from '../src/reference/engine/aerialBase720';
import { TERRAIN_VERTICAL_EXAGGERATION, normalizeTerrainRelief } from '../src/reference/engine/terrainPreferences';
import type { SignagePoint } from '../src/reference/types/navigation';
import { VEHICLE_SILHOUETTES, getVehicleSilhouette } from '../src/reference/data/vehicleSilhouettes';

const areas = JSON.parse(fs.readFileSync('public/neighborhoods.json', 'utf8')) as Neighborhood[];
const prisec = JSON.parse(fs.readFileSync('public/prisec/index.json', 'utf8')) as { states: PrsIndexEntry[] };

// 1. Tight corridor-tube pruning for diagonal multi-state route (Denver CO -> Savannah GA)
const denver = { lat: 39.7392, lon: -104.9903 };
const savannah = { lat: 32.0749, lon: -81.0926 };
const diagStates = corridorStates(prisec.states, denver, savannah);
const diagCodes = new Set(diagStates.map((s) => s.state));
assert.ok(diagCodes.has('CO') && diagCodes.has('GA'), 'Diagonal corridor includes endpoints CO and GA');
assert.ok(!diagCodes.has('ME') && !diagCodes.has('CA') && !diagCodes.has('WA') && !diagCodes.has('NY') && !diagCodes.has('ND'), 'Diagonal corridor excludes far-away states');
assert.ok(diagStates.length <= 18, `Tight corridor tube limits diagonal state count (got ${diagStates.length})`);

// 2. Preflight planner: Golden -> Denver with deduplicated already-saved receipt
const golden = { lat: 39.7557, lon: -105.2207 };
const plan1 = buildTripPreflightPlan(golden, denver, {
  areas,
  prisecStates: prisec.states,
  citySectors: CITY_SECTOR_INDEX,
  savedReceipts: [],
});
assert.equal(plan1.originExcerpt?.id, 'golden-center');
assert.equal(plan1.destExcerpt?.id, 'denver-center');
assert.ok(plan1.parts.some((p) => p.layer === 'STATE_ROUTES' && p.id === 'prisec:CO'), 'Includes CO state routes');
assert.ok(plan1.totalUniqueBytes > 0 && plan1.remainingDownloadBytes === plan1.totalUniqueBytes);

const coPart = plan1.parts.find((p) => p.id === 'prisec:CO')!;
const plan2 = buildTripPreflightPlan(golden, denver, {
  areas,
  prisecStates: prisec.states,
  citySectors: CITY_SECTOR_INDEX,
  savedReceipts: [{
    id: coPart.id, label: coPart.label, kind: 'State routes', savedAt: new Date().toISOString(), bytes: coPart.bytes,
    parts: coPart.item.parts.map((x) => ({ url: x.url, bytes: x.bytes || 0, sha: x.sha || '' })),
  }],
});
assert.ok(plan2.remainingDownloadBytes < plan1.remainingDownloadBytes, 'Already-saved state chunk subtracted from remaining bytes');
assert.equal(plan2.alreadySavedBytes, coPart.bytes);

// 3. Preflight planner: Texarkana TX -> AR adjacent WNG5 seam detection
const texPlan = buildTripPreflightPlan(
  { lat: 33.4340239, lon: -94.0561373 },
  { lat: 33.4284244, lon: -94.0405174 },
  { areas, prisecStates: prisec.states, citySectors: CITY_SECTOR_INDEX, savedReceipts: [] },
);
assert.equal(texPlan.coverageTier, 'MULTI_EXCERPT_ADJACENT', `Expected MULTI_EXCERPT_ADJACENT, got ${texPlan.coverageTier}`);
assert.ok(texPlan.adjacentSeamCount >= 1, 'Detects overlapping boundary seam between TX and AR grids');

// 4. Real DEM 3x3 Horn slope/aspect analyzer: exact analytic sloped plane (10% uphill East -> downhill West 270 deg)
const cos39 = Math.cos((39.75 * Math.PI) / 180);
const planeDem = (la: number, lo: number) => 1800 + (lo - -105.2) * 111_320 * cos39 * 0.10;
const slopeReport = computeDemSlopeAspect(39.75, -105.2, planeDem);
assert.equal(slopeReport.available, true);
assert.ok(Math.abs((slopeReport.slopePct ?? 0) - 10) < 0.3, `Expected ~10% slope, got ${slopeReport.slopePct}`);
assert.equal(slopeReport.aspectCompass, 'W', `Downhill of east-rising plane faces West, got ${slopeReport.aspectCompass}`);
assert.equal(slopeReport.gradeClass, 'MODERATE');
assert.ok((slopeReport.localRelief300mM ?? 0) > 25 && (slopeReport.localRelief300mM ?? 0) < 35);

// Honest refusal when DEM tile is missing
const missingDem = computeDemSlopeAspect(39.75, -105.2, () => null);
assert.equal(missingDem.available, false);
assert.equal(missingDem.elevationM, null);
assert.equal(missingDem.slopePct, null);

// 5. JJ's Lab #2 Menger curvature corner speed & DEM-gated Eco-Glide coast cue
// Construct a quarter-circle arc of exact radius R = 80 m starting 100 m ahead, climbing +5% grade
const R = 80;
const pts: Array<[number, number, number]> = [];
for (let m = 0; m <= 100; m += 10) pts.push([39.75 + m / 111_320, -105.2, 1800 + m * 0.05]);
for (let deg = 5; deg <= 90; deg += 5) {
  const rad = (deg * Math.PI) / 180;
  const north = 100 + R * Math.sin(rad);
  const east = R * (1 - Math.cos(rad));
  pts.push([39.75 + north / 111_320, -105.2 + east / (111_320 * cos39), 1805 + (R * rad) * 0.05]);
}
const poly = new Float32Array(pts.length * 4);
let cum = 0;
for (let i = 0; i < pts.length; i++) {
  if (i > 0) cum += Math.hypot((pts[i][0] - pts[i - 1][0]) * 111.32, (pts[i][1] - pts[i - 1][1]) * 111.32 * cos39);
  poly[i * 4] = pts[i][0]; poly[i * 4 + 1] = pts[i][1]; poly[i * 4 + 2] = pts[i][2]; poly[i * 4 + 3] = cum;
}
const mockRouteDem = {
  pointCount: pts.length, totalDistanceKm: cum, polyline: poly,
  diagnostics: { elevationSource: 'TERRARIUM_DEM' },
} as unknown as ComputedRoute;
const cornerDem = computeUpcomingCornerAdvisory(mockRouteDem, 0, 26, 0.35);
assert.equal(cornerDem.available, true);
assert.ok(cornerDem.radiusM !== null && Math.abs(cornerDem.radiusM - 80) <= 6, `Expected R~80m, got ${cornerDem.radiusM}`);
assert.equal(cornerDem.requiresSlowdown, true);
assert.ok((cornerDem.demCoastDistanceM ?? 0) > 40, 'Computes DEM-verified coast-down distance');

const mockRouteNoDem = {
  pointCount: pts.length, totalDistanceKm: cum, polyline: poly,
  diagnostics: { elevationSource: 'HYPSOMETRIC_MODEL' },
} as unknown as ComputedRoute;
const cornerNoDem = computeUpcomingCornerAdvisory(mockRouteNoDem, 0, 26, 0.35);
assert.equal(cornerNoDem.demVerified, false);
assert.equal(cornerNoDem.demCoastDistanceM, null, 'Refuses coast cue without real DEM');

// 6. JJ's Lab #3 Emergency median GeoJSON export
const geoJson = JSON.parse(exportMedianCrossoversGeoJson([{
  lat: 39.74, lon: -105.2, highwayRef: 'I-70', highwayName: 'Interstate 70', direction: 'E',
  mileMarker: 261.4, mileMarkerSource: 'OSM_MILESTONE', gapWidthM: 8.5, vegetationRatio: 0.08,
  pavementScore: 0.89, confidence: 0.82, source: 'AERIAL_VISUAL_CANDIDATE', imagerySource: 'ESRI_SAT',
  verified: false, detectedAt: '2026-12-09T09:00:00Z',
}]));
assert.equal(geoJson.type, 'FeatureCollection');
assert.equal(geoJson.features.length, 1);
assert.equal(geoJson.features[0].properties.verified, false);

// 7. JJ's Lab #4 Apple Watch RAM & Battery Efficiency Governor
const mockStats = {
  watchPowerMw: 320,
  ramBreakdown: { basemapBytes: 1_200_000, sectorBytes: 900_000, contourBytes: 400_000, model3dBytes: 150_000, routeBytes: 80_000, breadcrumbBytes: 20_000, storageUsedBytes: null, storageQuotaBytes: null },
} as unknown as TripStatsSnapshot;
const effS6 = computeWatchEfficiencyReport(mockStats, 'S6_24M', 6.5, 'webgl-aniso');
assert.equal(effS6.headroomStatus, 'OPTIMAL');
assert.ok(effS6.enduranceHours.modeUltraAod > effS6.enduranceHours.mode2dTopo && effS6.enduranceHours.mode2dTopo > effS6.enduranceHours.mode3dSat);
assert.match(effS6.honestyDisclosure, /Jetsam/);

// 8. TIGER road-policy classifier shared with the national audit, and the measured audit's invariants
assert.equal(tigerRouteType('I- 70'), 'INTERSTATE'); assert.equal(tigerRouteType('US Hwy 6'), 'US'); assert.equal(tigerRouteType('State Rte 4'), 'STATE');
assert.equal(tigerRouteType('FM 1960'), 'STATE'); assert.equal(tigerRouteType('Co Rd 12'), 'COUNTY'); assert.equal(tigerRouteType('Main St'), 'LOCAL');
assert.equal(tigerRouteType('Interstate Dr'), 'LOCAL', 'a street named Interstate Dr is not an Interstate'); assert.equal(tigerRouteType('I- 35 Frontage Rd'), 'FRONTAGE');
assert.equal(tigerPolicyMask(2, 'Main St'), 15); assert.equal(tigerPolicyMask(0, 'I- 70'), 1); assert.equal(tigerPolicyMask(1, 'US Hwy 6'), 7);
assert.equal(tigerPolicyMask(1, 'State Rte 4'), 3); assert.equal(tigerPolicyMask(4, 'Private Dr'), 0); assert.equal(tigerPolicyMask(3, ''), 7);
const audit = JSON.parse(fs.readFileSync('public/tiger/national-audit.json', 'utf8'));
assert.ok(audit.counties.hosted === 3233 && audit.counties.hashVerified === 3233, 'all 3,233 US county equivalents hash-verified');
// 8b. Realistic 3D vehicle models: turn yaw/roll/steering, uphill/downhill pitch from real grade, and canvas draw for all body classes
const gtr = getVehicleSilhouette('nissan-gtr-r35');
const suv = getVehicleSilhouette('ford-bronco');
const turnGtr = computeVehiclePose(gtr, { turnRateDegPerSec: 25, gradePct: 8.5, speedMps: 25, throttle: 0.4, brakeIntensity: 0 });
const turnSuv = computeVehiclePose(suv, { turnRateDegPerSec: 25, gradePct: -7.5, speedMps: 25, throttle: 0, brakeIntensity: 0.8 });
assert.ok(turnGtr.yawDeg > 8 && turnGtr.steerDeg > 15, 'right turn steers wheels & yaws body right');
assert.equal(turnGtr.turnSignal, null, 'a turn alone NEVER lights the amber indicator');
assert.equal(computeVehiclePose(gtr, { turnRateDegPerSec: -55, speedMps: 30 }).turnSignal, null, 'sharp left bend: still no indicator');
assert.equal(computeVehiclePose(gtr, { turnRateDegPerSec: 0, indicator: 'LEFT' }).turnSignal, 'LEFT', 'explicit route-based indicator request lights it');
// Indicator only for a route turn at a surveyed stop / signal / yield, or a merge
const man = (km: number, turnType: string, lat: number, lon: number, instruction = '') => ({ cumulativeDistanceKm: km, turnType, lat, lon, instruction, stepIndex: 0 });
const sigRoute = { pointCount: 2, totalDistanceKm: 3, polyline: new Float32Array(8), maneuvers: [man(0, 'START', 39.75, -105.2), man(1.0, 'RIGHT', 39.76, -105.2, 'Turn right onto Main St'), man(2.0, 'STRAIGHT', 39.77, -105.2, 'Continue')] } as unknown as ComputedRoute;
const sg = (kind: SignagePoint['kind'], lat: number, lon: number): SignagePoint => ({ id: kind + lat, kind, lat, lon, source: 'OSM_OVERPASS' });
const stopNear = [sg('STOP', 39.76 + 0.0002, -105.2)];
assert.equal(computeVehicleIndicator({ route: sigRoute, routeProgressKm: 0.5, signagePoints: stopNear }).side, null, '500 m before the stop: not yet');
const atStop = computeVehicleIndicator({ route: sigRoute, routeProgressKm: 0.92, signagePoints: stopNear });
assert.deepEqual([atStop.side, atStop.reason], ['RIGHT', 'STOP_SIGN'], 'right turn at a surveyed stop sign signals right');
assert.equal(computeVehicleIndicator({ route: sigRoute, routeProgressKm: 0.92, signagePoints: [] }).side, null, 'uncontrolled turn: no indicator');
assert.equal(computeVehicleIndicator({ route: sigRoute, routeProgressKm: 0.92, signagePoints: [sg('STOP', 39.8, -105.2)] }).side, null, 'a stop sign elsewhere does not count');
assert.equal(computeVehicleIndicator({ route: sigRoute, routeProgressKm: 0.92, signagePoints: [...stopNear, sg('TRAFFIC_SIGNAL', 39.76, -105.2002)] }).reason, 'TRAFFIC_SIGNAL', 'red light outranks stop sign');
assert.equal(computeVehicleIndicator({ route: sigRoute, routeProgressKm: 1.92, signagePoints: [sg('TRAFFIC_SIGNAL', 39.77, -105.2)] }).side, null, 'straight through a red light: nothing to signal');
const mergeRoute = { ...sigRoute, maneuvers: [man(0, 'START', 39.75, -105.2), man(5.0, 'SLIGHT_LEFT', 39.80, -105.2, 'Merge onto I 77 South')] } as unknown as ComputedRoute;
assert.deepEqual(((r) => [r.side, r.reason])(computeVehicleIndicator({ route: mergeRoute, routeProgressKm: 4.8 })), ['LEFT', 'MERGE'], 'merge within 350 m signals its side');
assert.equal(computeVehicleIndicator({ route: mergeRoute, routeProgressKm: 4.0 }).side, null, 'merge still 1 km away');
assert.equal(computeVehicleIndicator({ route: null, routeProgressKm: 0 }).side, null);
// ---- Navigation line: width ∝ 1/depth with a floor, colour fades to the horizon
{
  const far = 76_000;
  let prev = routeTaperAt(1, far);
  assert.deepEqual([prev.scale, prev.alpha], [1, 1], 'full width and opacity at the car');
  for (const d of [200, 300, 700, 1500, 4000, 12000, 40000, 76000]) {
    const t = routeTaperAt(d, far);
    assert.ok(t.scale <= prev.scale + 1e-9 && t.alpha <= prev.alpha + 1e-9, `taper/fade must never increase with distance (${d} m)`);
    prev = t;
  }
  assert.ok(Math.abs(routeTaperAt(2 * ROUTE_TAPER.refM, far).scale - 0.5) < 0.01, 'width is proportional to 1/distance (half width at 2× the reference depth)');
  assert.equal(routeTaperAt(50000, far).scale, ROUTE_TAPER.floor, 'floor keeps a hairline');
  assert.ok(routeTaperAt(76000, far).alpha < 0.02 && routeTaperAt(20000, far).alpha < 0.3 && routeTaperAt(600, far).alpha > 0.99, 'fade reaches ~0 at the horizon and is clear before it');
  // Real camera, dense 60 km straight route: recorded strokes get thinner AND fainter as their on-screen y approaches the horizon.
  const cam = createCam3d(308, 330, { lat: 37.2, lon: -81.14, headingDeg: 0, speedMps: 30, turnRateDegPerSec: 0, zoomScale: 1 });
  const N = 12000, poly = new Float32Array(N * 4);
  for (let i = 0; i < N; i++) { poly[i * 4] = 37.2 + (i * 5) / 111320; poly[i * 4 + 1] = -81.14; poly[i * 4 + 3] = i * 0.005; }
  const strokes: Array<{ w: number; a: number; y: number }> = []; let cw = 0, ca = 1, minY = Infinity;
  const rec = { globalAlpha: 1, set lineWidth(v: number) { cw = v; }, get lineWidth() { return cw; }, strokeStyle: '', lineCap: '', lineJoin: '',
    beginPath() { minY = Infinity; }, moveTo(_x: number, y: number) { minY = Math.min(minY, y); }, lineTo(_x: number, y: number) { minY = Math.min(minY, y); },
    stroke() { strokes.push({ w: cw, a: rec.globalAlpha, y: minY }); } };
  ca = rec.globalAlpha; void ca;
  strokeRouteTapered(rec as unknown as CanvasRenderingContext2D, cam, poly, 0, N, 0.8, false, routeFarRangeM(cam, false), 6.6, '#e11d9a', 1);
  const byY = strokes.slice().sort((p, q) => q.y - p.y); // near (large y) → far (small y)
  assert.ok(strokes.length >= 6 && strokes.length <= 40, `banded, not per-segment (${strokes.length} strokes)`);
  assert.ok(byY[0].w > 5 && byY.at(-1)!.w < 2.2, `near ≈ full width, far hairline (${byY[0].w.toFixed(2)} → ${byY.at(-1)!.w.toFixed(2)} px)`);
  assert.ok(byY.at(-1)!.a < byY[0].a * 0.7, `far band fainter than near band (${byY[0].a.toFixed(2)} → ${byY.at(-1)!.a.toFixed(2)})`);
  for (let i = 1; i < byY.length; i++) assert.ok(byY[i].w <= byY[i - 1].w + 1e-9 || byY[i].y > byY[i - 1].y - 0.01, 'width never grows toward the horizon');
}
// ---- 360° orbit imagery: z18 target-anchored windows contain the whole 185 m ring at every angle; mid level z16
{
  assert.equal(orbitLodZoom('ESRI_SAT', 0, false), 18); assert.equal(orbitLodZoom('ESRI_SAT', 1, false), 16);
  assert.equal(orbitLodZoom('ESRI_SAT', 0, true), 17); assert.equal(orbitLodZoom('USGS_RELIEF', 0, false), null, 'non-aerial sources keep their own zoom');
  for (const [lat, lon] of [[36.0726, -79.792], [37.75, -122.388], [61.2, -149.9]] as const) {
    const target = { destLat: lat, destLon: lon, label: 't', startedAt: 0, endsAt: 7000 };
    const zL0 = orbitLodZoom('ESRI_SAT', 0, false, Math.cos(lat * Math.PI / 180))!;
    assert.ok(zL0 === 18 || lat > 40, `z18 at mid latitudes (${lat}: z${zL0}); steps down only where tiles shrink`);
    const tiles = orbitWarmTiles('ESRI_SAT', lat, lon, false).filter(([z]) => z === zL0), n = 4, scale = 2 ** zL0;
    const xs = tiles.map((q) => q[1]), ys = tiles.map((q) => q[2]);
    assert.equal(tiles.length, n * n, 'one 4×4 L0 window');
    const x0 = Math.min(...xs), y0 = Math.min(...ys);
    for (let step = 0; step <= 36; step++) { // eye positions around the full circle
      const eye = orbitPose(target, step * 7000 / 36);
      const ex = ((eye.lon + 180) / 360) * scale, sl = Math.sin(eye.lat * Math.PI / 180), ey = (0.5 - Math.log((1 + sl) / (1 - sl)) / (4 * Math.PI)) * scale;
      assert.ok(ex >= x0 && ex < x0 + n && ey >= y0 && ey < y0 + n, `eye at ${(step * 10)}° (${lat}) is inside the fixed z${zL0} window`);
    }
  }
}
// ---- Hydroplaning warning sign: severity colours and a real canvas draw
{
  assert.equal(hydroSeverity('High'), 'HIGH'); assert.equal(hydroSeverity('Medium'), 'MEDIUM'); assert.equal(hydroSeverity('Low'), 'LOW'); assert.equal(hydroSeverity('High', true), 'FLOOD');
  const fills = new Set(Object.values(HAZARD_SIGN_STYLE).map((v) => v.fill)); assert.equal(fills.size, 4, 'four distinct severity colours');
  let fillCalls = 0, strokeCalls = 0; const used: string[] = [];
  const g = { globalAlpha: 1, set fillStyle(v: string) { used.push(v); }, strokeStyle: '', lineWidth: 0, lineJoin: '', lineCap: '', save() {}, restore() {}, translate() {}, scale() {}, fill() { fillCalls++; }, stroke() { strokeCalls++; } };
  (globalThis as { Path2D?: unknown }).Path2D ??= class { constructor(public d?: string) {} };
  drawHydroplaneSign(g as unknown as CanvasRenderingContext2D, 100, 100, 30, 'HIGH');
  assert.ok(fillCalls >= 5 && strokeCalls >= 3 && used.includes(HAZARD_SIGN_STYLE.HIGH.fill), 'sign body, car, wheels, window, trails drawn in the severity colour');
  const before = fillCalls; drawHydroplaneSign(g as unknown as CanvasRenderingContext2D, 100, 100, 1, 'HIGH'); assert.equal(fillCalls, before, 'sub-3 px sign is not drawn');
}
// Default topo relief is 1x true scale
assert.equal(TERRAIN_VERTICAL_EXAGGERATION, 1); assert.equal(normalizeTerrainRelief(NaN), 1);
// Navigation line reaches the drawn scenery, not 4.3 km: dense 100 km route straight ahead on the real camera
{
  const cam = createCam3d(308, 330, { lat: 37.2, lon: -81.14, headingDeg: 0, speedMps: 30, turnRateDegPerSec: 0, zoomScale: 1 });
  const N = 20000, poly = new Float32Array(N * 4);
  for (let i = 0; i < N; i++) { poly[i * 4] = 37.2 + (i * 5) / 111320; poly[i * 4 + 1] = -81.14; poly[i * 4 + 3] = i * 0.005; }
  const run = (far?: number) => { let minY = Infinity, lines = 0; const rec = { moveTo(_x: number, y: number) { minY = Math.min(minY, y); }, lineTo(_x: number, y: number) { lines++; minY = Math.min(minY, y); } } as unknown as CanvasRenderingContext2D; strokeWay3d(rec, cam, poly, 0, N, 4, 0.8, false, far); return { minY, lines }; };
  const old = run(), far = run(routeFarRangeM(cam, false)), lowRam = routeFarRangeM(cam, true);
  assert.ok(cam.maxRangeM <= 4300 && routeFarRangeM(cam, false) >= 40_000 && lowRam >= 30_000 && lowRam <= 36_000, `route range ${routeFarRangeM(cam, false)} m vs vector range ${cam.maxRangeM} m`);
  assert.ok(far.minY < old.minY - 5 && far.minY >= cam.horizonY - 1 && far.minY <= cam.horizonY + 1.5, /* flat plane: the far end must sit on the horizon */ `line climbs from y=${old.minY.toFixed(1)} to y=${far.minY.toFixed(1)} (horizon ${cam.horizonY})`);
  assert.ok(far.lines < 1600, `sub-pixel thinning keeps a 100 km window cheap (${far.lines} segments)`);
}
assert.ok(turnGtr.pitchDeg > 4, 'uphill +8.5% grade pitches nose upward');
assert.ok(turnSuv.pitchDeg < -5, 'downhill -7.5% grade + braking pitches nose downward');
assert.ok(Math.abs(turnSuv.rollDeg) > Math.abs(turnGtr.rollDeg), 'higher-CG off-road SUV rolls more in turns than GT-R');
const gradeCheck = sampleVehicleRoadGradePct(39.75, -105.2, 0, mockRouteDem, 0.04);
assert.ok(gradeCheck > 3.5 && gradeCheck < 6.5, `verified DEM route grade extracted accurately (${gradeCheck.toFixed(1)}%)`);
assert.equal(sampleVehicleRoadGradePct(39.75, -105.2, 0, mockRouteNoDem, 0.04), 0, 'unverified hypsometric route returns 0 grade honestly');
// Exercise 3D mesh projection across every body archetype + Cybertruck using a minimal mock Canvas2D context
let drawnPolys = 0;
const mockCtx = {
  save() {}, restore() {}, translate() {}, rotate() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
  fill() { drawnPolys++; }, stroke() {}, ellipse() {},
  createLinearGradient: () => ({ addColorStop() {} }),
  createRadialGradient: () => ({ addColorStop() {} }),
} as unknown as CanvasRenderingContext2D;
for (const id of ['porsche-911-992', 'corvette-c8', 'bmw-m3-g80', 'vw-golf-gti', 'audi-rs6-avant', 'rivian-r1s', 'ford-f150', 'jeep-wrangler', 'tesla-cybertruck']) {
  const sp = VEHICLE_SILHOUETTES.find((v) => v.id === id)!;
  drawRealisticVehicle3D(mockCtx, sp, 150, 200, { viewMode: 'CHASE_3D', turnRateDegPerSec: -20, gradePct: 7, speedMps: 28, brakeIntensity: 0.7, isNight: true });
  drawRealisticVehicle3D(mockCtx, sp, 150, 200, { viewMode: 'MAP_2D', rotationRad: 0.6, turnRateDegPerSec: 18, gradePct: -6, speedMps: 22 });
}
assert.ok(drawnPolys > 250, `all 9 vehicle archetypes projected realistic 3D faces (${drawnPolys} polygons drawn)`);
assert.ok(audit.carRoadKm < audit.rawRecordCarKm, 'distinct geometry is below repeated record length');
const pol = audit.policies;
assert.ok(pol.all.allowedKm >= pol.noInterstate.allowedKm && pol.noInterstate.allowedKm >= pol.noInterstateNoState.allowedKm && pol.noInterstateNoState.allowedKm >= pol.localOnly.allowedKm, 'nested policies');
assert.equal(pol.noInterstateNoState.lower48HubsConnected, pol.noInterstateNoState.lower48Hubs, 'no Interstate + no state route: every lower-48 hub in one piece');
assert.ok(pol.noInterstateNoState.pairs.every((p: { connected: boolean }) => p.connected), 'coast-to-coast pairs connected without Interstates or state routes');
assert.ok(audit.coverage.countyFilesPct > 99.9);

// 8c. Aerial720: output pixel count, non-generative source bounds, bounded worker slots and Mach 1.3 gutter.
const desktopAerial = aerial720Output(900, 520, 2, false, false);
assert.ok(desktopAerial.outputPixels >= AERIAL720_OUTPUT_PIXELS && desktopAerial.atLeast720pOutput && !desktopAerial.sourceResolutionProven);
const smallUltra = aerial720Output(360, 360, 2, false, false);
assert.ok(smallUltra.outputPixels >= AERIAL720_OUTPUT_PIXELS && smallUltra.dpr <= 3, 'capable small display reaches ≥720p output pixels within 3× DPR');
const series6 = aerial720Output(324, 394, 1.5, true, false);
assert.equal(series6.dpr, 1.5); assert.ok(!series6.atLeast720pOutput, 'Series 6 cache/Jetsam budget is not sacrificed for a false 720p promise');
const aod = aerial720Output(900, 520, 1, false, true);
assert.equal(aod.dpr, 1, 'AOD does not allocate a large aerial framebuffer');
assert.equal(aerial720AtlasTilePx('ESRI_SAT', 0, false, 900, 0, 'ULTRA_128M', true), 512);
assert.equal(aerial720AtlasTilePx('ESRI_SAT', 0, false, 900, 0, 'ULTRA_128M', false), 256, 'native slots until refinement proves it delivers (no sharp/blurry checkerboard)');
assert.equal(aerial720AtlasTilePx('USGS_IMAGERY', 0, false, 900, 28, 'ULTRA_128M', true), 256, 'worker 2× off at driving speed');
assert.equal(aerial720AtlasTilePx('ESRI_SAT', 0, true, 900, 0, 'S6_24M', true), 256);
assert.equal(aerial720AtlasTilePx('USGS_TOPO', 0, false, 900, 0, 'ULTRA_128M', true), 256);
const machAtlas = [0, 1, 2, 3].map((i) => aerial720AtlasTileCount(i, 4, false, 447, true));
assert.deepEqual(machAtlas, [5, 4, 3, 3]);
assert.equal(machAtlas.reduce((sum, n) => sum + n * n, 0), 59, 'Mach gutter uses fewer atlas slots than four 4×4 levels (64)');
assert.deepEqual([0, 1, 2, 3].map((i) => aerial720AtlasTileCount(i, 3, true, 447, true)), [3, 3, 3, 3], 'low-RAM atlas unchanged');
assert.equal(aerial720ShaderGain('ESRI_SAT', false, false, 0, 16, 0), 0.16);
assert.ok(aerial720ShaderGain('ESRI_SAT', false, false, 447, 0, 16) <= 0.34);
assert.equal(aerial720ShaderGain('ESRI_SAT', true, false, 447, 0, 16), 0);
assert.equal(clampReconstructedChannel(255, 80, [20, 60, 90, 110], [1, 1, 1, 1]), 110, 'never invent colour above source envelope');
assert.equal(clampReconstructedChannel(0, 80, [20, 60, 90, 110], [1, 1, 1, 1]), 20);
assert.equal(clampReconstructedChannel(0, 80, [20, 60, 90, 110], [1, 0, 1, 1]), 80, 'missing adjacent source tile does not create a dark seam');
const aerialShader = fs.readFileSync('src/reference/engine/ground3dWebGL.ts', 'utf8');
assert.ok(aerialShader.includes('vec2 edgePx = min(cell, 1.0 - cell)') && aerialShader.includes('min(min(n1.a, n2.a), min(n3.a, n4.a)) > 0.98'), 'GPU reconstruction guards internal tile seams and missing neighbors');
assert.ok(aerialShader.includes('texture2D(uTex0, clamp(cc + vec2(t, 0.0), boundLo, boundHi)') && aerialShader.includes('rgb0 = mix(rgb0, clamp(reb, rgbLo, rgbHi), seamGuard)'), 'GPU neighbor reads and RGB stay source-bounded');
const aerialSelector = fs.readFileSync('src/reference/components/AdvOsmCanvas.tsx', 'utf8');
assert.ok(aerialSelector.includes("online ? 'ESRI_SAT' : 'USGS_IMAGERY'") && !aerialSelector.includes('online && !golden'), 'Golden online aerial uses real Esri z17–18, saved USGS only offline');

// 9. Street-level county routing (planning preview) honours local-only and no-Interstate/no-state policies.
(async () => {
const fsFetch = (async (url: string | URL | Request) => new Response(fs.readFileSync('public' + String(url).split('?')[0]))) as typeof fetch;
const goldenSt = { lat: 39.7557, lon: -105.2207 }, civic = { lat: 39.7392, lon: -104.9903, label: 'Denver Civic Center' };
assert.equal(tigerPolicyForAvoid({ localRoadsOnly: true }), 'localOnly'); assert.equal(tigerPolicyForAvoid({ avoidTolls: true }), null);
const local = await routeTigerCounties({ from: goldenSt, to: civic, profile: 'AUTO_FAST', policy: 'localOnly', fetchFn: fsFetch, maxCounties: 12 });
assert.ok(local.ok, local.ok ? '' : local.message);
if (!local.ok) return;
assert.equal(local.route.diagnostics?.guidanceLevel, 'PREVIEW', 'county linework is never turn-by-turn');
assert.ok(local.route.maneuvers.every((m) => m.roadClass === 'D'), 'local-only path uses only county/local classes');
assert.ok(local.route.totalDistanceKm > 18 && local.route.totalDistanceKm < 45, `Golden → Denver local streets ${local.route.totalDistanceKm} km`);
const noIS = await routeTigerCounties({ from: goldenSt, to: civic, profile: 'AUTO_FAST', policy: 'noInterstateNoState', fetchFn: fsFetch, maxCounties: 12 });
assert.ok(noIS.ok && noIS.route.maneuvers.every((m) => m.roadClass !== 'A' && m.roadClass !== 'C'), 'no Interstate- or state-class leg');
console.log(JSON.stringify({
  passed: true,
  tigerLocalOnlyGoldenDenverKm: local.route.totalDistanceKm,
  tigerCountiesUsed: local.counties,
  tigerCounties: audit.counties.hosted,
  localOnlyHubs: `${pol.localOnly.lower48HubsConnected}/${pol.localOnly.lower48Hubs}`,
  diagonalStates: diagStates.length,
  goldenDenverParts: plan1.parts.length,
  texarkanaTier: texPlan.coverageTier,
  slopePct: slopeReport.slopePct,
  cornerRadiusM: cornerDem.radiusM,
  s6EnduranceHrs: effS6.enduranceHours,
}));
})().catch((e) => { console.error(e); process.exit(1); });
