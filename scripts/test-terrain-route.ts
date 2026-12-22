import assert from 'node:assert/strict';
import { createCam3d } from '../src/reference/engine/perspective3d';
import { cameraToScreen, worldToCamera } from '../src/reference/engine/projection3d';
import { hasVerifiedRouteElevation, makeGroundFrame, reliefFromHeight, routeElevationAtKm } from '../src/reference/engine/groundFrame';
import { opaqueGroundFallbackColors } from '../src/reference/engine/ground3d';
import type { ComputedRoute } from '../src/reference/types/navigation';

const startLat = 38.9;
const route: ComputedRoute = {
  originId: 0, destinationId: 1, profile: 'AUTO_FAST', kind: 'GRAPH',
  totalDistanceKm: 2.5, totalDurationMin: 3, totalAscentM: 0, totalDescentM: 200,
  computeTimeMs: 0, ramUsedBytes: 32, crossedRegions: [],
  polyline: Float32Array.from([
    startLat, -77, 800, 0,
    startLat + 2500 / 111320, -77, 600, 2.5,
  ]),
  pointCount: 2, maneuvers: [], upAhead: [],
  diagnostics: {
    algorithm: 'OSRM_LIVE_OSM', statesExpanded: 2, roadFollowPct: 100,
    offRoadConnectorKm: 0, isOnlineFetched: true, sourceLabel: 'Test DEM route',
    elevationComplete: true, elevationSource: 'USGS_3DEP_30M', elevationResolutionM: 30,
  },
};
assert.equal(hasVerifiedRouteElevation(route), true);
assert.equal(routeElevationAtKm(route, 1.25), 700);
assert.equal(routeElevationAtKm(route, -3), 800);
assert.equal(routeElevationAtKm(route, 8), 600);
const planningPreview = { ...route, polyline: Float32Array.from([startLat, -77, 0, 0, startLat + 0.01, -77, 0, 1]), diagnostics: { ...route.diagnostics!, elevationComplete: false, elevationSource: undefined } };
assert.equal(hasVerifiedRouteElevation(planningPreview), false, 'zero placeholder elevations must not be read as sea level');
assert.equal(routeElevationAtKm(planningPreview as ComputedRoute, 0.5), null);

const cam = createCam3d(308, 330, { lat: startLat, lon: -77, headingDeg: 0, speedMps: 30, turnRateDegPerSec: 0, zoomScale: 1 });
const lat = startLat + 2500 / 111320;
const frame = makeGroundFrame(800, 1.5);
const screenY = (elevation: number) => {
  const z = reliefFromHeight(frame, cam, lat, -77, elevation);
  const xyz = [0, 0, 0];
  const pixel = [0, 0];
  worldToCamera(cam, lat, -77, z, xyz);
  cameraToScreen(cam, xyz[0], xyz[1], xyz[2], pixel);
  return pixel[1];
};
const flatY = screenY(800), downhillY = screenY(700), uphillY = screenY(900);
assert(downhillY > flatY, 'lower real topography must move the route below the flat-plane projection');
assert(uphillY < flatY, 'higher real topography may move the route above the flat-plane projection');
assert.equal(opaqueGroundFallbackColors('38,77,122')[0].startsWith('rgb('), true);
assert.equal(opaqueGroundFallbackColors('38,77,122')[1], 'rgb(33,66,105)');
assert.equal(opaqueGroundFallbackColors('nonsense')[0], 'rgb(38,77,122)');
console.log(JSON.stringify({
  trustedRouteElevationM: routeElevationAtKm(route, 1.25),
  flatScreenY: Number(flatY.toFixed(2)),
  downhillScreenY: Number(downhillY.toFixed(2)),
  uphillScreenY: Number(uphillY.toFixed(2)),
  horizonY: cam.horizonY,
  fallback: opaqueGroundFallbackColors('38,77,122'),
  planningZeroElevationRejected: true,
}, null, 2));
