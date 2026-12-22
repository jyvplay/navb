/** Session 9 regression for Mach-class demo rendering (CPU + shader source; not GPU FPS, not a watch).
 *  A. fixed-world-point display relief at 447 m/s (1,000 mph) on real Bluefield DEM: old camera-relative flat
 *     zone vs speed-adaptive zone; B. sustainable foreground imagery zoom + hysteresis; C. CPU/GLSL relief mirror;
 *  D. radar tile source; E. offline route labels from maneuvers. Writes test-results/highspeed-render.json. */
import fs from 'node:fs';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { seedTerrainPixelsForTest, clearTerrainPixelsForTest, cachedRealElevation } from '../src/reference/engine/terrainTiles';
import { computeDisplayReliefM, makeGroundFrame, setGroundMotion, resetGroundMotionForTest, reliefAttenuation, capReliefByGrade, RELIEF_NEAR_FLAT_M, RELIEF_BLEND_END_M, RELIEF_CAP_M, MAX_DISPLAY_GRADE } from '../src/reference/engine/groundFrame';
import { sustainableImageryZoom, canRetainAtlasPixels } from '../src/reference/engine/ground3d';
import { shouldDeferAtlasUpload } from '../src/reference/engine/ground3dWebGL';
import { speculativeTileMinAgeMs, shouldRepairClouds } from '../src/reference/engine/imageryCache';
import { getWeatherRadarTileUrl, refreshRadarFramePath } from '../src/reference/engine/weatherRoadModel';
import { routeRoadLabelAt, routePointAt } from '../src/reference/engine/routeLabels';

async function main() {
  clearTerrainPixelsForTest();
  for (const t of JSON.parse(fs.readFileSync('public/terrain/index.json', 'utf8')).tiles as Array<{ path: string }>) {
    const m = t.path.match(/\/(\d+)\/(\d+)\/(\d+)\.png$/)!;
    seedTerrainPixelsForTest(+m[1], +m[2], +m[3], new Uint8ClampedArray(await sharp(fs.readFileSync('public' + t.path)).ensureAlpha().raw().toBuffer()));
  }
  const speed = 447, fps = 60, start = { lat: 37.205, lon: -81.143 };
  const probes: Array<{ lat: number; lon: number }> = [];
  for (let i = 0; i < 40; i++) for (const side of [-260, -120, 90, 210]) probes.push({ lat: start.lat + (500 + i * 120) / 111320, lon: start.lon + side / (111320 * Math.cos(start.lat * Math.PI / 180)) });
  const run = (adaptive: boolean) => {
    resetGroundMotionForTest(1);
    const datum = cachedRealElevation(start.lat, start.lon) ?? 600; // fixed datum isolates distance-dependent warping
    const last = new Map<number, number>(); let maxStep = 0, sum = 0, n = 0;
    for (let f = 0; f < fps * 8; f++) {
      const t = f / fps, lat = start.lat + (speed * t) / 111320;
      if (adaptive) setGroundMotion(speed, t * 1000); // ramp happens in the first ~3 s
      const frame = makeGroundFrame(datum, 1.5);
      probes.forEach((q, i) => {
        const dN = (q.lat - lat) * 111320, dE = (q.lon - start.lon) * 111320 * Math.cos(lat * Math.PI / 180), d = Math.hypot(dN, dE);
        if (dN < 30 || t < 4) { last.delete(i); return; } // measure after the ramp, probes ahead of the car
        const h = cachedRealElevation(q.lat, q.lon); if (h === null) return;
        const r = computeDisplayReliefM(frame, d, h), prev = last.get(i);
        if (prev !== undefined) { const s = Math.abs(r - prev); maxStep = Math.max(maxStep, s); sum += s; n++; }
        last.set(i, r);
      });
    }
    return { maxStepM: +maxStep.toFixed(3), meanStepM: +(sum / Math.max(1, n)).toFixed(4), samples: n };
  };
  const before = run(false), after = run(true);
  assert.ok(after.samples > 1000 && before.samples > 1000, 'probes must be measured');
  assert.ok(after.maxStepM < before.maxStepM / 3, `adaptive zone must cut per-frame warping (before ${before.maxStepM} m, after ${after.maxStepM} m)`);
  assert.ok(after.maxStepM < 0.5, `fixed points must move < 0.5 m/frame at 1,000 mph, got ${after.maxStepM}`);
  // B. imagery zoom: driving keeps full detail, Mach speed gets a streamable z15, no flapping at an edge.
  const z = (v: number) => sustainableImageryZoom(v);
  for (let i = 0; i < 5; i++) z(0);
  const zooms = { mph60: z(27), mph150: (z(50), z(67)), mph300: (z(100), z(134)), mph1000: (z(300), z(447)) };
  assert.equal(zooms.mph60, 19); assert.ok(zooms.mph150 >= 17); assert.ok(zooms.mph1000 >= 14 && zooms.mph1000 <= 16);
  const flap = new Set<number>(); for (let i = 0; i < 200; i++) flap.add(z(447 + (i % 2 ? 2 : -2)));
  assert.equal(flap.size, 1, 'speed jitter at 1,000 mph must not flap the imagery zoom');
  // An atlas shift must retain composited pixels on both WebGL and Canvas. The old
  // WebGL path lacked a CanvasPattern and cleared all slots on every tile boundary.
  assert.equal(canRetainAtlasPixels(1, -1, 4, true), true);
  assert.equal(canRetainAtlasPixels(4, 0, 4, true), false);
  assert.equal(canRetainAtlasPixels(NaN, 0, 4, true), false);
  assert.equal(canRetainAtlasPixels(1, 0, 4, false), false);
  assert.equal(speculativeTileMinAgeMs(447), 3000);
  assert.equal(speculativeTileMinAgeMs(27), 20000);
  assert.equal(shouldRepairClouds(false, 0), false);
  assert.equal(shouldRepairClouds(true, 447), false);
  assert.equal(shouldRepairClouds(true, 27), true);
  // C. CPU attenuation == GLSL formula (same constants), for many d / nearFlat.
  const src = fs.readFileSync('src/reference/engine/ground3dWebGL.ts', 'utf8');
  assert.ok(src.includes('float nf = clamp(uRelief.w - 1.0, 0.0, 1.0);') && (src.match(/1 \+ Math\.max\(0, Math\.min\(1, [^)]*nearFlat \?\? 1\)\)/g) || []).length === 2, 'shader + both uniform sets carry nearFlat');
  const glsl = (d: number, nf: number) => { const t = nf < 0.001 ? 1 : Math.max(0, Math.min(1, (d - RELIEF_NEAR_FLAT_M * nf) / ((RELIEF_BLEND_END_M - RELIEF_NEAR_FLAT_M) * nf))); return t * t * (3 - 2 * t); };
  const glslCap = (r: number, d: number, nf: number) => { const lim = Math.min(RELIEF_CAP_M, MAX_DISPLAY_GRADE * Math.max(0, d + (1 - nf) * 2000) * 1.5); return Math.max(-lim, Math.min(lim, r)); };
  assert.ok(src.includes('max(0.0, d + (1.0 - nf) * 2000.0)'), 'shader grade cone mirrors CPU');
  for (const nf of [0, 0.0005, 0.2, 0.5, 1]) for (let d = 0; d < 900; d += 7) {
    assert.ok(Math.abs(reliefAttenuation(d, nf) - glsl(d, nf)) < 1e-9);
    for (const r of [-900, -40, 0, 35, 400, 1500]) assert.ok(Math.abs(capReliefByGrade(r, d, 1.5, nf) - glslCap(r, d, nf)) < 1e-9);
  }
  // D. Radar requires a verified timestamp; street-scale zoom overzooms the parent.
  const baseFetch = globalThis.fetch;
  assert.equal(getWeatherRadarTileUrl(8, 70, 98), '');
  try {
    globalThis.fetch = async () => Response.json({meta:{ product:'lcref', end_valid: new Date(Date.now()-400_000).toISOString() }});
    await refreshRadarFramePath(38, -81);
  } finally { globalThis.fetch = baseFetch; }
  const u8 = getWeatherRadarTileUrl(8, 70, 98), u10 = getWeatherRadarTileUrl(10, 280, 392);
  assert.match(u8, /^https:\/\/mesonet\.agron\.iastate\.edu\/cache\/tile\.py\/1\.0\.0\/mrms::lcref-\d{12}\/8\/70\/98\.png$/); assert.equal(u10, '');
  // E. offline route labels from maneuver data.
  const poly = new Float32Array([37, -81, 0, 0, 37.1, -81, 0, 11.1, 37.2, -81, 0, 22.2]);
  const route = { polyline: poly, pointCount: 3, maneuvers: [{ cumulativeDistanceKm: 0, roadName: 'Main St', shieldRef: '' }, { cumulativeDistanceKm: 5, roadName: 'Interstate 77', shieldRef: 'I 77' }] } as never;
  assert.equal(routeRoadLabelAt(route, 2), 'Main St'); assert.equal(routeRoadLabelAt(route, 9), 'I 77');
  assert.deepEqual(routePointAt(route, 11.1)?.map(v => +v.toFixed(4)), [37.1, -81]);
  const out = { passed: true, measuredAt: new Date().toISOString(), speedMps: speed, displayReliefStepAtFixedPoints: { oldFlatZone: before, speedAdaptive: after }, imageryZoom: zooms, radarSample: u8,
    note: 'CPU relief model on real Terrarium DEM (Bluefield WV) and shader-source checks. Not GPU FPS and not a physical watch test.' };
  fs.writeFileSync('test-results/highspeed-render.json', JSON.stringify(out, null, 2) + '\n');
  console.log('PASS high-speed render:', JSON.stringify(out));
}
main().catch(e => { console.error(e); process.exitCode = 1; });
