/** Mach-1 terrain stability on REAL Bluefield DEM tiles: fixed world probe points must not wave while the
 * camera flies at 343 m/s and z12 tiles arrive mid-run. Simulated 60 fps clock; CPU only (not GPU FPS). */
import fs from 'node:fs';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { seedTerrainPixelsForTest, clearTerrainPixelsForTest } from '../src/reference/engine/terrainTiles';
import { prepareWorldTerrain, renderedGroundHeightAt, setTerrainClockForTest, resetWorldTerrainCache } from '../src/reference/engine/worldTerrainMesh';
import { createCam3d } from '../src/reference/engine/perspective3d';
import { terrainRenderRangeM } from '../src/reference/engine/terrainHorizon';

async function main() {
  clearTerrainPixelsForTest(); resetWorldTerrainCache();
  const tiles = JSON.parse(fs.readFileSync('public/terrain/index.json', 'utf8')).tiles as Array<{ path: string }>;
  const fine: Array<[number, number, number, Uint8ClampedArray]> = [];
  for (const t of tiles) {
    const m = t.path.match(/\/(\d+)\/(\d+)\/(\d+)\.png$/)!; const z = +m[1], x = +m[2], y = +m[3];
    const px = new Uint8ClampedArray(await sharp(fs.readFileSync('public' + t.path)).ensureAlpha().raw().toBuffer());
    if (z >= 12) fine.push([z, x, y, px]); else seedTerrainPixelsForTest(z, x, y, px);
  }
  let clock = 0; setTerrainClockForTest(() => clock);
  const speed = 343, fps = 60, seconds = 14, far = terrainRenderRangeM(98);
  const start = { lat: 37.205, lon: -81.143 };
  const probes = Array.from({ length: 24 }, (_, i) => ({ lat: start.lat + (1500 + i * 220) / 111320, lon: start.lon + ((i % 5) - 2) * 0.004 }));
  const last = new Map<number, number>();
  let maxRebuildMs = 0, levelWrites = 0, maxStep = 0, maxStepAt = '', rebuilds = 0, buildMs = 0, frames = 0, arrivalsAt = -1;
  for (let f = 0; f < fps * seconds; f++) {
    clock = f / fps;
    if (clock >= 4 && arrivalsAt < 0) { for (const [z, x, y, px] of fine) seedTerrainPixelsForTest(z, x, y, px); arrivalsAt = clock; }
    const lat = start.lat + speed * clock / 111320;
    const cam = createCam3d(410, 502, { lat, lon: start.lon, headingDeg: 0, speedMps: speed, turnRateDegPerSec: 0, zoomScale: 1 });
    const p = prepareWorldTerrain(cam, false, far);
    if (p.rebuilt) { rebuilds++; buildMs += p.buildMs; maxRebuildMs = Math.max(maxRebuildMs, p.buildMs); levelWrites += p.levelsRewritten; }
    probes.forEach((q, i) => {
      if (q.lat < lat + 250 / 111320) return; // probes behind/under the car leave the test set
      const h = renderedGroundHeightAt(lat, start.lon, q.lat, q.lon);
      if (h === null) return;
      const prev = last.get(i);
      if (prev !== undefined) { const d = Math.abs(h - prev); if (d > maxStep) { maxStep = d; maxStepAt = `probe ${i} t=${clock.toFixed(2)}s`; } }
      last.set(i, h);
    });
    frames++;
  }
  setTerrainClockForTest(null);
  const report = { passed: true, measuredAt: new Date().toISOString(), location: 'Bluefield WV I-77 / East River Mountain (real Terrarium tiles)',
    speedMps: speed, simulatedSeconds: seconds, frames, fineTilesArrivedAtS: arrivalsAt, fixedProbeMaxSurfaceStepPerFrameM: +maxStep.toFixed(3), maxStepAt,
    rebuilds, rebuildsPerSecond: +(rebuilds / seconds).toFixed(2), meanRebuildMs: +(buildMs / Math.max(1, rebuilds)).toFixed(2), cpuMsPerSecond: +(buildMs / seconds).toFixed(2), maxRebuildMs: +maxRebuildMs.toFixed(2), meanLevelsRewritten: +(levelWrites / Math.max(1, rebuilds)).toFixed(2),
    note: 'Surface height at fixed world points; display relief/datum changes are uniform per frame. CPU Node timing, not hardware GPU FPS or a physical watch test.' };
  assert.ok(maxStep < 1.5, `fixed-world terrain waved ${maxStep.toFixed(2)} m in one frame at ${maxStepAt}`);
  fs.writeFileSync('test-results/mach1-terrain.json', JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
