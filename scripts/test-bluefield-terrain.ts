import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import sharp from 'sharp';
import {
  clearTerrainPixelsForTest,
  seedTerrainPixelsForTest,
  sampleStableTerrainUv,
  sampleBandLimitedDemUv,
} from '../src/reference/engine/terrainTiles';
import {
  terrainHorizonM,
  terrainRenderRangeM,
  terrainDisplayZoom,
} from '../src/reference/engine/terrainHorizon';
import { createCam3d } from '../src/reference/engine/perspective3d';
import { computeDisplayReliefM, makeGroundFrame } from '../src/reference/engine/groundFrame';
import { cameraToScreen, geographicToGround, groundToTile, localToCamera } from '../src/reference/engine/projection3d';

async function main() {
const DATA = JSON.parse(await fs.readFile('public/terrain/index.json', 'utf8')) as {
  tiles: Array<{ path: string; bytes: number; sha256: string; scope?: string }>;
};
const bluefield = DATA.tiles.filter((t) => t.scope?.includes('Bluefield'));
assert.ok(bluefield.length >= 12, 'Bluefield bounded DEM regression tiles not present');
const encoded = new Map<string, Uint8ClampedArray>();
for (const row of bluefield) {
  const packed = await fs.readFile(`public${row.path}`);
  assert.equal(packed.length, row.bytes);
  assert.equal(crypto.createHash('sha256').update(packed).digest('hex'), row.sha256);
  const pixels = await sharp(packed).ensureAlpha().raw().toBuffer();
  assert.equal(pixels.length, 256 * 256 * 4);
  const id = row.path.replace('/terrain/', '').replace('.png', '');
  encoded.set(id, new Uint8ClampedArray(pixels));
}

// Bug repro: a high-resolution tile without a measured coarse parent used to
// fill 20–36 km mesh vertices, stretching a cliff down to missing zero-height neighbours.
const fine = [...encoded.entries()].find(([id]) => id.startsWith('12/'))!;
clearTerrainPixelsForTest();
seedTerrainPixelsForTest(...(fine[0].split('/').map(Number) as [number, number, number]), fine[1]);
const camera = { lat: 37.275, lon: -81.143 };
const uv = (lat: number, lon: number) => [
  (lon + 180) / 360,
  (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2,
];
const [u0, v0] = uv(camera.lat, camera.lon);
assert.equal(sampleStableTerrainUv(7, u0, v0, 30_000), null, 'fine z12 must never fill an absent horizon z7 tile');
assert.equal(sampleBandLimitedDemUv(7, u0, v0), null, 'z7 query must not silently promote z12');

// Enable the actually bundled coarse → mid → near Mapzen DEM measurements.
clearTerrainPixelsForTest();
for (const [id, pixels] of encoded) {
  const [z, x, y] = id.split('/').map(Number) as [number, number, number];
  seedTerrainPixelsForTest(z, x, y, pixels);
}
const here = sampleStableTerrainUv(terrainDisplayZoom(camera.lat, 0), u0, v0, 0);
assert.ok(here !== null && here > 550 && here < 1400, 'Bluefield eye must use measured elevation');
const limit = terrainRenderRangeM(98);
assert.ok(limit >= terrainHorizonM(98) + 39_000, 'mountain ridges must sample beyond flat-ground horizon');

const elevations: Array<{ bearing: number; samples: number; min: number; max: number }> = [];
for (const bearing of [0, 45, 90, 135, 180, 225, 270, 315]) {
  const rad = (bearing * Math.PI) / 180;
  const heights: number[] = [];
  for (const dist of [0, 100, 300, 750, 1500, 3000, 6000, 12_000, 25_000, 40_000, 70_000]) {
    const la = camera.lat + (Math.cos(rad) * dist) / 111_320;
    const lo = camera.lon + (Math.sin(rad) * dist) / (111_320 * Math.cos((camera.lat * Math.PI) / 180));
    const [u, v] = uv(la, lo);
    const h = sampleStableTerrainUv(terrainDisplayZoom(camera.lat, dist), u, v, dist);
    assert.ok(h !== null && Number.isFinite(h), `missing measured DEM at ${bearing}°/${dist} m`);
    heights.push(h);
  }
  elevations.push({ bearing, samples: heights.length, min: Math.min(...heights), max: Math.max(...heights) });
}
assert.ok(Math.max(...elevations.map((a) => a.max)) - Math.min(...elevations.map((a) => a.min)) > 400,
  'steep Appalachian regression did not include a real ridge/valley');

// Projection check: the same world point must stay near the same screen location
// as the eye moves a few metres along I-77; no backwards/inverted/waving cliffs.
const testPoint = { lat: camera.lat + 0.018, lon: camera.lon + 0.002 };
const projected: Array<[number, number]> = [];
for (const cameraShiftM of [0, 1, 2, 3, 4, 5]) {
  const eyeLat = camera.lat + cameraShiftM / 111_320;
  const cam = createCam3d(308, 376, {
    lat: eyeLat, lon: camera.lon, headingDeg: 0, speedMps: 28, turnRateDegPerSec: 0, zoomScale: 1,
  });
  const g = [0, 0], tex = [0, 0], xyz = [0, 0, 0], screen = [0, 0];
  geographicToGround(cam, testPoint.lat, testPoint.lon, g);
  groundToTile(cam, g[0], g[1], tex);
  const distance = Math.hypot(...g);
  const h = sampleStableTerrainUv(terrainDisplayZoom(cam.lat, distance), tex[0], tex[1], distance);
  assert.ok(h !== null);
  const relative = computeDisplayReliefM(makeGroundFrame(here, 1.5), distance, h!, terrainRenderRangeM(cam.camHeightM));
  localToCamera(cam, g[0], g[1], relative, xyz);
  cameraToScreen(cam, xyz[0], xyz[1], xyz[2], screen);
  assert.ok(screen.every(Number.isFinite) && screen[1] > -200 && screen[1] < 550);
  projected.push([screen[0], screen[1]]);
}
for (let i = 1; i < projected.length; i++) {
  const movement = Math.hypot(projected[i][0] - projected[i - 1][0], projected[i][1] - projected[i - 1][1]);
  assert.ok(movement < 4, `1 m eye movement caused ${movement.toFixed(2)} px terrain wave at Bluefield`);
}

// Verify actual z7 tile-boundary interpolation: a source tile edge must not be clamped
// to a different edge pixel on either side of the same ridge.
let seamChecks = 0;
for (const [id] of encoded) {
  if (!id.startsWith('7/')) continue;
  const [, x, y] = id.split('/').map(Number);
  const crossU = (x + 1) / 128;
  const atV = (y + 0.4) / 128;
  const left = sampleStableTerrainUv(7, crossU - 1e-8, atV, 40_000);
  const right = sampleStableTerrainUv(7, crossU + 1e-8, atV, 40_000);
  if (left === null || right === null) continue;
  assert.ok(Math.abs(left - right) < 1, `z7 tile border has ${Math.abs(left - right)} m cliff`);
  seamChecks++;
}
assert.ok(seamChecks > 0, 'need at least one actual Bluefield parent-tile seam check');

const report = {
  measuredAt: new Date().toISOString(),
  location: 'East River Mountain / I-77 near Bluefield, WV',
  lat: camera.lat, lon: camera.lon,
  parentTiles: bluefield.length,
  localElevationM: Number(here!.toFixed(2)),
  geometricEyeHorizonKm: terrainHorizonM(98) / 1000,
  elevatedRidgeDrawBudgetKm: limit / 1000,
  seamChecks,
  ridgeDirections: elevations,
  maxPixelJitterPerMetre: Math.max(...projected.slice(1).map((p, i) => Math.hypot(p[0] - projected[i][0], p[1] - projected[i][1]))),
  missingParentRejected: true,
};
await fs.writeFile('test-results/bluefield-terrain.json', JSON.stringify(report, null, 2) + '\n');
console.log('PASS Bluefield WV real DEM: 8 steep bearings, far ridges, seamless z7 borders, no fine-tile fallback and stable camera projection.');
console.log(JSON.stringify(report));
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
