/** Real Bluefield DEM: displayed clipmap error by distance band. Nested clipmap levels double in radius and cell size, so the
 * displayed-vs-DEM error grows by level; this pins today's measured envelope so a regression (or a deliberate LOD change) is visible.
 * The navigation line is drawn beyond all of these bands (see routeFarRangeM). CPU only; no imagery, not a GPU/visual test. */
import fs from 'node:fs';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { seedTerrainPixelsForTest, clearTerrainPixelsForTest, cachedRealElevation } from '../src/reference/engine/terrainTiles';
import { prepareWorldTerrain, renderedGroundHeightAt, setTerrainClockForTest, resetWorldTerrainCache } from '../src/reference/engine/worldTerrainMesh';
import { createCam3d, routeFarRangeM } from '../src/reference/engine/perspective3d';
import { terrainRenderRangeM, terrainRingM } from '../src/reference/engine/terrainHorizon';
async function main() {
  clearTerrainPixelsForTest(); resetWorldTerrainCache();
  const tiles = JSON.parse(fs.readFileSync('public/terrain/index.json', 'utf8')).tiles as Array<{ path: string }>;
  for (const t of tiles) { const m = t.path.match(/\/(\d+)\/(\d+)\/(\d+)\.png$/)!; seedTerrainPixelsForTest(+m[1], +m[2], +m[3], new Uint8ClampedArray(await sharp(fs.readFileSync('public' + t.path)).ensureAlpha().raw().toBuffer())); }
  let clock = 10; setTerrainClockForTest(() => clock);
  const lat0 = 37.205, lon0 = -81.143, far = terrainRenderRangeM(98);
  const cam = createCam3d(410, 502, { lat: lat0, lon: lon0, headingDeg: 0, speedMps: 20, turnRateDegPerSec: 0, zoomScale: 1 });
  prepareWorldTerrain(cam, false, far);
  console.log(JSON.stringify({ maxRangeM: cam.maxRangeM, routeFarM: routeFarRangeM(cam, false), routeFarLowRamM: routeFarRangeM(cam, true), terrainFarM: far,
    rings: Array.from({ length: 28 }, (_, i) => Math.round(terrainRingM(i, 28, far))).join(',') }));
  const rows: string[] = [], stats: Array<{ band: string; mean: number; max: number; kink: number }> = [];
  const bands = [[500, 2000], [2000, 4000], [4000, 4800], [4800, 7000], [7000, 12000], [12000, 24000]];
  for (const [a, b] of bands) {
    let maxK = 0, maxDev = 0, n = 0, sumDev = 0;
    for (let d = a; d < b; d += 25) {
      const h = (m: number) => renderedGroundHeightAt(lat0, lon0, lat0 + m / 111320, lon0 + 0.002 * 0);
      const h0 = h(d - 25), h1 = h(d), h2 = h(d + 25);
      const tr = cachedRealElevation(lat0 + d / 111320, lon0);
      if (h0 === null || h1 === null || h2 === null) continue;
      maxK = Math.max(maxK, Math.abs(h0 - 2 * h1 + h2));
      if (tr !== null) { const dev = Math.abs(h1 - tr); maxDev = Math.max(maxDev, dev); sumDev += dev; n++; }
    }
    stats.push({ band: `${a}-${b}`, mean: n ? sumDev / n : 0, max: maxDev, kink: maxK });
    rows.push(`${a}-${b} m  max|d2h|(25 m)=${maxK.toFixed(2)} m  meshVsDEM max=${maxDev.toFixed(1)} m mean=${n ? (sumDev / n).toFixed(1) : '-'} m`);
  }
  console.log(rows.join('\n'));
  assert.ok(stats[0].mean < 3 && stats[1].mean < 8, `near field must stay within DEM detail: ${JSON.stringify(stats.slice(0, 2))}`);
  assert.ok(stats.every((x) => x.mean < 45 && x.kink < 20), `no band may exceed the measured envelope: ${JSON.stringify(stats)}`);
  fs.writeFileSync('test-results/terrain-seam.json', JSON.stringify({ measuredAt: new Date().toISOString(), location: 'Bluefield WV (real Terrarium tiles)', bands: stats }, null, 1) + '\n');
  setTerrainClockForTest(null);
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
