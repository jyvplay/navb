/**
 * JJ's Lab + 3D overlay regression (pure Node, no browser):
 *  1. Corner advisory: known-radius arc → measured radius, lateral g = v²/(r·g), advisory speed = √(a·r).
 *  2. Inside-line potential: internally consistent (surveyed + modelled = total; ahead + passed = total).
 *  3. Eco-Glide honesty: no manoeuvre → steady cruise; generalized route → "unavailable", never a made-up speed.
 *  4. Radar colour classification tolerates resampled pixels (the 3D blink bug) and ignores clutter/transparent.
 *  5. Radar sampler clears its scratch canvas; 3D cells are held; overlay level is reported for the UI chip.
 *  6. Side roads / rivers use the route's taper + translucency; the Lab HUD is mounted on the map.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { computeUpcomingCornerAdvisory } from '../src/reference/engine/watchTelemetryLab';
import { computeInsideLanePotential } from '../src/reference/engine/insideLanePotential';
import { computeEcoGlideAdvisory } from '../src/reference/engine/liveNavigator';
import { getDisplayedWeatherSeverityLevel, getRadarOverlayStatus, RADAR_SEVERITY_SCALE, reportRadarOverlay, severityFromRadarRgba } from '../src/reference/engine/weatherFx';
import { CorridorSet } from '../src/reference/engine/osmCorridor';
import { snapWindowToCorridors } from '../src/reference/engine/imageryRouteAlign';
import { findTallestHorizon2D, findTallestHorizon3D, formatHorizonPeakLabel } from '../src/reference/engine/horizonPeak';
import { computeVehiclePose } from '../src/reference/engine/vehicleModel3d';
import { getVehicleSilhouette } from '../src/reference/data/vehicleSilhouettes';
import { insideLane3dCurveSaved } from '../src/reference/engine/turnGeometry';
import type { ComputedRoute } from '../src/reference/types/navigation';

const out: string[] = [];
const pass = (n: string, d = '') => out.push(`PASS ${n}${d ? ' — ' + d : ''}`);
const LAT0 = 40, LON0 = -100, M = 111_320, COS = Math.cos((LAT0 * Math.PI) / 180);

/** Straight 600 m, then a 90° left arc of radius R, then straight 600 m (points every ~10 m). */
function arcRoute(R: number): ComputedRoute {
  const pts: Array<[number, number]> = [];
  for (let x = 0; x <= 600; x += 10) pts.push([x, 0]);
  const steps = Math.max(12, Math.round((Math.PI / 2) * R / 8));
  for (let i = 1; i <= steps; i++) { const a = (i / steps) * (Math.PI / 2); pts.push([600 + R * Math.sin(a), R * (1 - Math.cos(a))]); }
  for (let y = 10; y <= 600; y += 10) pts.push([600 + R, R + y]);
  const poly = new Float32Array(pts.length * 4);
  let km = 0;
  pts.forEach(([x, y], i) => {
    if (i) km += Math.hypot(x - pts[i - 1][0], y - pts[i - 1][1]) / 1000;
    poly[i * 4] = LAT0 + y / M; poly[i * 4 + 1] = LON0 + x / (M * COS); poly[i * 4 + 2] = 300; poly[i * 4 + 3] = km;
  });
  const turnKm = 0.6 + ((Math.PI / 2) * R) / 2000;
  return {
    originId: 0, destinationId: 0, profile: 'AUTO_FAST', kind: 'GRAPH', totalDistanceKm: km, totalDurationMin: 3, totalAscentM: 0, totalDescentM: 0,
    computeTimeMs: 0, ramUsedBytes: 0, crossedRegions: [], polyline: poly, pointCount: pts.length, upAhead: [],
    maneuvers: [
      { stepIndex: 0, nodeId: 0, nodeName: 'A', instruction: 'Depart', turnType: 'START', roadName: 'Test Rd', roadClass: 'C', legDistanceKm: turnKm, cumulativeDistanceKm: 0, etaMinutes: 0, lat: LAT0, lon: LON0, ele: 300, warnings: [], regionPack: 'USA_Central' },
      { stepIndex: 1, nodeId: 0, nodeName: 'B', instruction: 'Left', turnType: 'LEFT', roadName: 'Test Ave', roadClass: 'C', legDistanceKm: km - turnKm, cumulativeDistanceKm: turnKm, etaMinutes: 1, lat: LAT0, lon: LON0, ele: 300, warnings: [], regionPack: 'USA_Central' },
      { stepIndex: 2, nodeId: 0, nodeName: 'C', instruction: 'Arrive', turnType: 'ARRIVE', roadName: 'Test Ave', roadClass: 'C', legDistanceKm: 0, cumulativeDistanceKm: km, etaMinutes: 3, lat: LAT0, lon: LON0, ele: 300, warnings: [], regionPack: 'USA_Central' },
    ],
    diagnostics: { algorithm: 'NA_ROADNET_ASTAR', guidanceLevel: 'HIGHWAY', statesExpanded: 0, roadFollowPct: 100, offRoadConnectorKm: 0, isOnlineFetched: false, sourceLabel: 'synthetic test fixture', elevationComplete: false, warnings: [] },
  } as unknown as ComputedRoute;
}

// ---- 1. corner advisory on a known arc ------------------------------------------------------------
{
  const R = 80, v = 25, warnG = 0.15;
  const route = arcRoute(R);
  const adv = computeUpcomingCornerAdvisory(route, 0.05, v, warnG);
  assert.ok(adv.available, `corner advisory available (${adv.reason})`);
  assert.ok(adv.radiusM !== null && Math.abs(adv.radiusM - R) / R < 0.25, `radius ≈ ${R} m, got ${adv.radiusM}`);
  const expectG = (v * v) / (adv.radiusM! * 9.81);
  assert.ok(adv.predictedLateralG !== null && Math.abs(adv.predictedLateralG - expectG) < 0.08, `lateral g = v²/(r·g): ${adv.predictedLateralG} vs ${expectG.toFixed(2)}`);
  const expectV = Math.sqrt(warnG * 9.81 * adv.radiusM!);
  assert.ok(adv.advisorySpeedMps !== null && Math.abs(adv.advisorySpeedMps - expectV) / expectV < 0.12, `advisory speed = √(a·r): ${adv.advisorySpeedMps} vs ${expectV.toFixed(1)}`);
  assert.equal(adv.requiresSlowdown, true, '25 m/s into an 80 m corner at 0.35 g requires slowing');
  assert.ok(adv.aheadMeters !== null && adv.aheadMeters > 400 && adv.aheadMeters < 760, `corner distance ahead plausible (${adv.aheadMeters} m)`);
  assert.equal(adv.demVerified, false, 'no DEM source on the fixture → no coast/grade claim');
  assert.equal(adv.demCoastDistanceM, null, 'coast distance withheld without verified DEM');
  const slow = computeUpcomingCornerAdvisory(route, 0.05, 8, warnG);
  assert.equal(slow.requiresSlowdown, false, '8 m/s does not require slowing for the same corner');
  const none = computeUpcomingCornerAdvisory(null, 0, 20, warnG);
  assert.equal(none.available, false);
  pass('1. corner advisory', `R ${Math.round(adv.radiusM!)} m (truth ${R}) · ${adv.predictedLateralG!.toFixed(2)} g · advisory ${(adv.advisorySpeedMps! * 2.237).toFixed(0)} mph · ${Math.round(adv.aheadMeters!)} m ahead · DEM claims withheld`);
}

// ---- 2. inside-line potential consistency -----------------------------------------------------------
{
  const route = arcRoute(60);
  const start = computeInsideLanePotential(route, 0);
  assert.ok(start, 'inside-line potential computed');
  assert.ok(start!.totalM >= 0 && Number.isFinite(start!.totalM));
  assert.ok(Math.abs(start!.surveyedM + start!.modeledM - start!.totalM) < 0.6, `surveyed + modelled = total (${start!.surveyedM} + ${start!.modeledM} vs ${start!.totalM})`);
  assert.ok(Math.abs(start!.aheadM + start!.passedM - start!.totalM) < 0.6, 'ahead + passed = total');
  assert.equal(start!.measuredBends + start!.assumedBends, start!.bends, 'surveyed + assumed bends = bends');
  assert.equal(start!.measuredBends, 0, 'fixture has no OSM lane survey → nothing is labelled surveyed');
  assert.equal(start!.hasRealDemSlope, false, 'no DEM → no slope credit claimed');
  const end = computeInsideLanePotential(route, route.totalDistanceKm);
  assert.ok(end && end.aheadM <= start!.aheadM + 1e-6 && end.passedM >= start!.passedM - 1e-6, 'potential moves from ahead to passed along the route');
  assert.equal(computeInsideLanePotential(null, 0), null);
  pass('2. inside-line potential', `${start!.totalM.toFixed(1)} m total over ${start!.bends} bend(s) · ${start!.measuredBends} surveyed / ${start!.assumedBends} modelled · sums consistent`);
}

// ---- 3. Eco-Glide honesty ---------------------------------------------------------------------------
{
  const cruise = computeEcoGlideAdvisory(null, 20, 0.35, null, 'imperial');
  assert.equal(cruise.active, false); assert.equal(cruise.coastNow, false); assert.equal(cruise.label, 'Steady Cruise');
  const route = arcRoute(80);
  const progress = { nextManeuver: route.maneuvers[1], distToNextKm: 0.4, alongKm: 0.2 } as never;
  const eco = computeEcoGlideAdvisory(progress, 25, 0.35, route, 'imperial');
  assert.equal(eco.active, false, 'generalized route without measured radius/limit/DEM → no coasting advice');
  assert.equal(eco.coastNow, false);
  assert.equal(eco.recommendedKmh, 0, 'no invented recommended speed');
  assert.equal(eco.efficiencyScore, 0, 'no invented efficiency score');
  assert.ok(/unavailable/i.test(eco.label), `label says unavailable: "${eco.label}"`);
  assert.equal(eco.distToTurnM, 400, 'distance to the turn is still reported from guidance');
  pass('3. Eco-Glide honesty', `no manoeuvre → "${cruise.label}" · missing inputs → "${eco.label}" (0 km/h, score 0)`);
}

// ---- 4. radar colour classification ------------------------------------------------------------------
{
  for (let i = 1; i <= 5; i++) { const c = RADAR_SEVERITY_SCALE[i].rgb; assert.equal(severityFromRadarRgba(c[0], c[1], c[2], 255), i, `palette level ${i} exact`); }
  // resampled / blended pixels a few levels off the palette (this was the 3D blink)
  assert.equal(severityFromRadarRgba(246, 198, 30, 210), 2, 'blended moderate');
  assert.equal(severityFromRadarRgba(243, 122, 30, 180), 3, 'blended heavy');
  assert.equal(severityFromRadarRgba(214, 45, 44, 120), 4, 'blended severe');
  assert.equal(severityFromRadarRgba(186, 44, 204, 90), 5, 'blended extreme');
  assert.equal(severityFromRadarRgba(250, 204, 21, 30), 0, 'nearly transparent edge ignored');
  assert.equal(severityFromRadarRgba(120, 120, 120, 255), 0, 'grey clutter ignored');
  assert.equal(severityFromRadarRgba(0, 255, 0, 0), 0, 'transparent ignored');
  pass('4. radar classification', 'exact palette 1–5 · blended samples classified · clutter/transparent ignored');
}

// ---- 5. radar overlay stability plumbing -------------------------------------------------------------
{
  const cache = fs.readFileSync('src/reference/engine/imageryCache.ts', 'utf8');
  assert.ok(/sampleCtx\.clearRect\(0, 0, 48, 48\);\s*\n\s*sampleCtx\.imageSmoothingEnabled = source !== 'WEATHER_RADAR';\s*\n\s*sampleCtx\.drawImage/.test(cache), 'sampler clears scratch canvas before drawing a tile');
  const p3d = fs.readFileSync('src/reference/engine/perspective3d.ts', 'utf8');
  assert.ok(/RADAR_CELL_HOLD_MS = 6000/.test(p3d) && /radarCellHold\.set\(cellKey/.test(p3d), 'world-anchored cell hold');
  assert.ok(/reportRadarOverlay\(radarViewMax, radarNearLevel, radar3dCells\)/.test(p3d), 'overlay level reported for the UI');
  // performance.now() exists in Node: the report is visible to the HUD getters for 3 s
  reportRadarOverlay(4, 0, 12);
  assert.equal(getDisplayedWeatherSeverityLevel(), 4, 'in-view radar band reaches the HUD even when the echo is not at the vehicle');
  assert.deepEqual(getRadarOverlayStatus(), { level: 4, near: 0, cells: 12 });
  reportRadarOverlay(1, 1, 0);
  assert.equal(getRadarOverlayStatus().level, 0, 'light echoes are not a warning band');
  pass('5. radar overlay stability', 'scratch canvas cleared · 6 s cell hold · view-max band reported to the UI chip');
}

// ---- 6. side translucency + HUD mount ------------------------------------------------------------------
{
  const p3d = fs.readFileSync('src/reference/engine/perspective3d.ts', 'utf8');
  assert.equal((p3d.match(/sideStroke\(ctx, SIDE_WATER_ALPHA\)/g) ?? []).length, 3, 'rivers, lakes/parks and sector waterways tapered');
  assert.ok((p3d.match(/sideStroke\(ctx, SIDE_ROAD_ALPHA\)/g) ?? []).length >= 3 && /sideStroke\(ctx, SIDE_CASING_ALPHA\)/.test(p3d), 'TIGER, overlay and sector roads tapered');
  assert.ok(/const sink = sinkArg \?\? \(sideTaperOn \? taperSink : undefined\)/.test(p3d), 'side geometry uses the route taper sink');
  const m = /SIDE_ROAD_ALPHA = ([0-9.]+), SIDE_CASING_ALPHA = ([0-9.]+), SIDE_WATER_ALPHA = ([0-9.]+)/.exec(p3d);
  assert.ok(m && [m[1], m[2], m[3]].every((v) => Number(v) > 0.4 && Number(v) < 1), 'side layers are translucent, not opaque');
  const app = fs.readFileSync('src/reference/components/WatchApp.tsx', 'utf8');
  assert.ok(/<LabNavHud/.test(app) && /computeUpcomingCornerAdvisory\(route, labCornerKm/.test(app) && /computeInsideLanePotential\(route, labInsideKm/.test(app), 'Lab HUD mounted on the map with live inputs');
   const hud = fs.readFileSync('src/reference/components/LabNavHud.tsx', 'utf8');
   assert.ok(/data-lab-chip=\{testId\}/.test(hud), 'dock buttons carry data-lab-chip ids');
   for (const tag of ['"eco"', '"corner"', '"inside"', '"radar"', 'data-lab-detail', 'data-glide-sensor-status']) assert.ok(hud.includes(tag), `HUD chip ${tag}`);
   assert.ok(hud.includes('TOTAL ACCUMULATED GLIDE DISTANCE') && hud.includes('data-glide-total-distance'), 'Eco detail displays cumulative measured glide distance');
   assert.ok(hud.includes('data-glide-total-time') && hud.includes('GPS + IMU CONFIRMED'), 'Eco detail exposes coast time and explicit confirmation state');
   assert.ok(hud.includes('determine fuel saved') && hud.includes('Orbitron'), 'Eco readout uses the corner typeface style and does not claim fuel savings');
   // Icons-only default: no text pills rendered in the collapsed dock (details live behind tap-to-expand)
   assert.ok(/right-10 bottom-16/.test(hud) && /flex-row/.test(hud) && /data-map-occluder/.test(hud), 'compact Lab dock sits bottom-right, horizontally, outside left DataStrip and route banner');
   assert.ok(!/data-lab-chip=\"horizon\"/.test(hud), 'horizon is not in the Lab dock');
   assert.ok(/<HorizonChip/.test(fs.readFileSync('src/reference/components/WatchApp.tsx','utf8')) && /data-horizon-chip/.test(fs.readFileSync('src/reference/components/HorizonChip.tsx','utf8')), 'peak summary is in the separate non-blocking compact chip');
   assert.ok(!/max-w-\[82%\]/.test(hud), 'full-width text strip removed');
   // Peak badges remain numbered icons; only a confirmed rank promotion draws an outline arrow.
   const hp = fs.readFileSync('src/reference/engine/horizonPeak.ts', 'utf8');
   assert.ok(/drawForewarningArrow/.test(hp) && /nextRank/.test(hp), 'pending rank changes draw a rank-coloured forewarning arrow');
   assert.ok(/ctx\.globalAlpha = 0\.48/.test(hp), 'forewarning arrow is transparent');
   assert.ok(!/roundRect\(bx, by, tw, bh/.test(hp), 'no text pill background drawn for horizon peaks');
   assert.ok(!/fillText\(labelText/.test(hp), 'no badge label text drawn on the map canvas');
  pass('6. side translucency + Lab HUD', `road ${m![1]} · casing ${m![2]} · water ${m![3]} alpha; bottom-right horizontal dock with Eco/Corner/Inside/Radar; horizon label in separate top bar`);
}

// ---- 7. railway-first road snap: prefers arterial over residential & right carriageway on divided freeway ----
{
  // Generalized route runs due north along lon = LON0 for 2 km; a residential street (cls 2) sits 10 m left (-10 m),
  // an arterial road (cls 1, like OH-175) sits 35 m right (+35 m). Railway snap must lock onto the arterial (+35 m).
  const n = 21;
  const poly = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    poly[i * 4] = LAT0 + (i * 100) / M;
    poly[i * 4 + 1] = LON0;
    poly[i * 4 + 2] = 300;
    poly[i * 4 + 3] = (i * 100) / 1000;
  }
  const makeTrack = (id: string, eastM: number, cls: number) => ({
    id,
    cls,
    lat: Float64Array.from({ length: n }, (_, i) => LAT0 + (i * 100) / M),
    lon: Float64Array.from({ length: n }, () => LON0 + eastM / (M * COS)),
    bbox: [LAT0, LON0 - 0.01, LAT0 + 0.03, LON0 + 0.01] as [number, number, number, number],
  });
  const set1 = new CorridorSet([makeTrack('sulgrave-local', -10, 2), makeTrack('oh175-arterial', 35, 1)]);
  const res1 = snapWindowToCorridors(poly, n, 0, 2.0, set1);
  assert.ok(res1.ok, 'arterial corridor snap accepted');
  for (let j = 0; j < res1.offsetM.length; j++) assert.ok(Math.abs(res1.offsetM[j] - 35) < 1.5, `locked onto OH-175 arterial (+35 m), not residential (-10 m): got ${res1.offsetM[j]}`);

  // Divided freeway (Outerbelt East Fwy): left oncoming carriageway at -14 m, right carriageway at +14 m.
  const set2 = new CorridorSet([makeTrack('i271-left', -14, 0), makeTrack('i271-right', 14, 0)]);
  const res2 = snapWindowToCorridors(poly, n, 0, 2.0, set2);
  assert.ok(res2.ok, 'divided freeway snap accepted');
  for (let j = 0; j < res2.offsetM.length; j++) assert.ok(Math.abs(res2.offsetM[j] - 14) < 1.5, `locked onto right-hand carriageway (+14 m) with zero median jump: got ${res2.offsetM[j]}`);
  pass('7. railway-first road snap', 'arterial chosen over closer residential street · right carriageway locked on divided freeway');
}

// ---- 8. windowed inside-line scope + tallest visible horizon 2D & 3D + arc-diameter vehicle turn ------------
{
  const route = arcRoute(75);
  const wNear = computeInsideLanePotential(route, 0, 0.3)!; // first 300 m is straight
  const wFull = computeInsideLanePotential(route, 0, 1.5)!; // 1.5 km window includes the 75 m arc at 600 m
  assert.equal(wNear.windowBends, 0, 'first 300 m window has 0 bends');
  assert.equal(wNear.windowM, 0, 'first 300 m window has 0 m potential');
  assert.ok(wFull.windowBends >= 1 && Math.abs(wFull.windowM - wFull.totalM) < 0.2, '1.5 km window captures the bend');

  // Tallest visible horizon point in 3D and 2D
  const fakePeaks = () => [
    { name: 'Mount Morrison', cat: 'peak', lat: 39.669, lon: -105.219, ele: 2401, pop: 0, imp: 4 },
    { name: 'South Table Mountain', cat: 'peak', lat: 39.752, lon: -105.214, ele: 1930, pop: 0, imp: 4 },
  ];
  const p3d = findTallestHorizon3D(39.725, -105.20, 195, 410, 502, 140, () => [200, 148, 6000], () => 1750, fakePeaks);
  assert.ok(p3d && p3d.name === 'Mount Morrison' && p3d.eleM === 2401, `3D tallest horizon peak found: ${JSON.stringify(p3d)}`);
  assert.match(formatHorizonPeakLabel(p3d!, 'imperial'), /▲1 · Mount Morrison · 7,877 ft/);
  const p2d = findTallestHorizon2D(39.60, -105.30, 39.80, -105.10, 39.725, -105.20, 410, 502, () => [180, 210], () => 1750, fakePeaks);
  assert.ok(p2d && p2d.name === 'Mount Morrison' && p2d.eleM === 2401, '2D tallest horizon peak matches');

  // Arc-diameter vehicle pose: pure Ackermann rolling tangent (≤ 3.5°), zero sideways mini-drift
  const gtr = getVehicleSilhouette('coupe_gtr');
  const arcPose = computeVehiclePose(gtr, { arcDiameterM: 60, speedMps: 18, turnRateDegPerSec: 35 });
  assert.ok(arcPose.steerDeg > 6 && arcPose.yawDeg > 0 && arcPose.yawDeg <= 3.5, `Ackermann arc-diameter pose avoids drift (yaw ${arcPose.yawDeg}°, steer ${arcPose.steerDeg}°)`);
  const straightPose = computeVehiclePose(gtr, { arcDiameterM: Infinity, speedMps: 30, turnRateDegPerSec: 0 });
  assert.equal(straightPose.yawDeg, 0); assert.equal(straightPose.steerDeg, 0);

  // Red-teamed insideLane3dCurveSaved scales strictly with directionalLanes (1 < 2 < 3; 3 lanes = 3.4 * pi)
  const s1 = insideLane3dCurveSaved(Math.PI * 50, 180, 0, 1);
  const s2 = insideLane3dCurveSaved(Math.PI * 50, 180, 0, 2);
  const s3 = insideLane3dCurveSaved(Math.PI * 50, 180, 0, 3);
  assert.ok(s1.savedM < s2.savedM && s2.savedM < s3.savedM, `lane-count scaling: 1L=${s1.savedM.toFixed(2)}, 2L=${s2.savedM.toFixed(2)}, 3L=${s3.savedM.toFixed(2)}`);
  assert.ok(Math.abs(s3.savedM - 3.4 * Math.PI) < 0.02, '3-lane semicircle matches exact 3.4 * pi');

  // DEM verification parity: CORNER reads route.terrain.source just like INSIDE LINE
  const demRoute = { ...route, terrain: { source: 'TERRARIUM_DEM', stepKm: 0.05, eles: Array.from({ length: 40 }, (_, i) => 1600 - i * 1.5) } } as unknown as ComputedRoute;
  const cornerDem = computeUpcomingCornerAdvisory(demRoute, 0.05, 25, 0.35);
  assert.equal(cornerDem.demVerified, true, 'CORNER recognizes route.terrain.source === TERRARIUM_DEM');
  assert.ok(cornerDem.gradePct !== null && cornerDem.demCoastDistanceM !== null, 'CORNER computes real DEM grade & coast distance');

  // Exact mapped road tracks are NOT blurred by σ=120 m Gaussian smoothing
  const alignSrc = fs.readFileSync('src/reference/engine/imageryRouteAlign.ts', 'utf8');
  assert.ok(/if \(isExactTrackRun\)/.test(alignSrc), 'exact mapped road tracks bypass Gaussian blur');

  pass('8. red-teamed math + railway track preservation + tallest horizon + Ackermann turn', `1L/2L/3L=${s1.savedM.toFixed(1)}/${s2.savedM.toFixed(1)}/${s3.savedM.toFixed(1)} m · DEM parity · tallest "${p3d!.name}" · arc yaw ${arcPose.yawDeg}°`);
}

fs.mkdirSync('test-results', { recursive: true });
fs.writeFileSync('test-results/lab-nav-hud.json', JSON.stringify({ passed: true, testedAt: new Date().toISOString(), checks: out }, null, 1) + '\n');
for (const l of out) console.log(l);
console.log(JSON.stringify({ passed: true, checks: out.length }));
