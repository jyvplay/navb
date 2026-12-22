import assert from 'node:assert/strict';
import { orbitPose, ORBIT_RADIUS_M, routeDestination } from '../src/reference/engine/destinationOrbit';
import { createCam3d } from '../src/reference/engine/perspective3d';
import { geographicToGround, localToCamera, worldToCamera, cameraToScreen } from '../src/reference/engine/projection3d';
import { computeDisplayReliefM, makeGroundFrame } from '../src/reference/engine/groundFrame';
import {
  demZoomForSpacing,
  earthCurvatureDropM,
  horizonTaper,
  horizonZoom,
  terrainHorizonM,
  terrainRingM,
} from '../src/reference/engine/terrainHorizon';

for (const [lat, lon] of [[39.755, -105.22], [40.72, -74.01], [67, -149], [0, 179.9999]]) {
  const target = { destLat: lat, destLon: lon, label: 'Test destination', startedAt: 0, endsAt: 7200 };
  const eyes = new Set<string>();
  for (let i = 0; i <= 360; i++) {
    const eye = orbitPose(target, i * 20), a = [0, 0, 0], b = [0, 0];
    eyes.add(`${eye.lat.toFixed(7)},${eye.lon.toFixed(7)}`);
    const cam = createCam3d(205, 214, { ...eye, orbit: eye, speedMps: 0, zoomScale: 1, turnRateDegPerSec: 0 });
    geographicToGround(cam, lat, lon, b);
    assert.ok(Math.abs(Math.hypot(...b) - ORBIT_RADIUS_M) < 0.04, 'radius drift');
    worldToCamera(cam, lat, lon, 0, a);
    cameraToScreen(cam, a[0], a[1], a[2], b);
    assert.ok(Math.abs(b[0] - 102.5) < 0.001 && Math.abs(b[1] - 0.59 * 214) < 0.001, 'target not locked');
  }
  assert.equal(eyes.size, 360, 'camera is panning instead of orbiting');
}

assert.equal(routeDestination(null), null);
assert.equal(routeDestination({ pointCount: 1, polyline: new Float32Array([1, 2, 0, 0]) })?.destLat, 1);

for (const height of [27.44, 98, 105, 441]) {
  const far = terrainHorizonM(height);
  assert.ok(far >= Math.sqrt(2 * 6371008.8 * height));
  for (const rings of [18, 26, 28, 42]) {
    const d = Array.from({ length: rings }, (_, i) => terrainRingM(i, rings, far));
    assert.ok(d.every((v, i) => i === 0 || v > d[i - 1]));
    assert.ok(Math.abs(d.at(-1)! - far) < 0.001);
  }
}

assert.ok(horizonZoom(70, 36000) < horizonZoom(35, 36000));

// Stabilization checks:
// 1) Gentle plateau (+55 m rise over 30 km, e.g. Pepper Pike OH) stays below horizonY due to Earth curvature drop
const cam = createCam3d(410, 502, { lat: 41.48, lon: -81.47, headingDeg: 135, speedMps: 0, turnRateDegPerSec: 0, zoomScale: 1 });
const farM = terrainHorizonM(cam.camHeightM);
const frame = makeGroundFrame(300, 1.5);
const gentleUp = computeDisplayReliefM(frame, 30_000, 355, farM);
const viewPt = [0, 0, 0], scrPt = [0, 0];
localToCamera(cam, 30_000 * cam.sinYaw, 30_000 * cam.cosYaw, gentleUp, viewPt);
cameraToScreen(cam, viewPt[0], viewPt[1], viewPt[2], scrPt);
assert.ok(scrPt[1] >= cam.horizonY, `gentle 30 km plateau must not float above horizonY (${scrPt[1]} vs ${cam.horizonY})`);

// 2) True mountain peak (+1,600 m rise at 22 km, e.g. Front Range Golden CO) rises cleanly above horizonY
const peakUp = computeDisplayReliefM(frame, 22_000, 1900, farM);
localToCamera(cam, 22_000 * cam.sinYaw, 22_000 * cam.cosYaw, peakUp, viewPt);
cameraToScreen(cam, viewPt[0], viewPt[1], viewPt[2], scrPt);
assert.ok(scrPt[1] < cam.horizonY - 8, `real 22 km mountain peak must rise above horizonY (${scrPt[1]} vs ${cam.horizonY})`);

// 3) Outer horizon taper smoothly reaches 0 at farM (zero back-cliff popping)
assert.equal(horizonTaper(farM * 0.8, farM), 1);
assert.ok(horizonTaper(farM * 0.93, farM) > 0.2 && horizonTaper(farM * 0.93, farM) < 0.8);
assert.equal(horizonTaper(farM, farM), 0);
assert.ok(earthCurvatureDropM(30_000) > 65 && earthCurvatureDropM(30_000) < 75);

// 4) Nyquist DEM zoom decreases monotonically from near to far ring spacing
const zNear = demZoomForSpacing(40, 30);
const zMid = demZoomForSpacing(40, 350);
const zFar = demZoomForSpacing(40, 2200);
assert.ok(zNear > zMid && zMid > zFar && zNear === 12 && zFar <= 8.5);

console.log('PASS: full 360° orbit, horizon distance, Earth-curvature stabilization, C1 outer taper, and Nyquist band-limited DEM verified.');
