/**
 * Distance-band terrain drift on REAL Terrarium tiles (Golden / Front Range, z4–z12 in public/terrain).
 *
 * The Mach-1 test only bounds the change per frame, which cannot see a hillside that slowly rises and falls by tens
 * of metres while the car drives toward it. This test follows fixed world points while the camera approaches them at
 * driving speed and reports how far each point's DISPLAYED surface height moves (max − min) while it is in the
 * 1.5–2.5 mile band. With world-anchored data and no new tiles arriving, a fixed point must not move at all
 * (display relief and datum change uniformly; they are not part of this measurement).
 *
 *   npx tsx scripts/test-terrain-drift.ts          # asserts
 *   npx tsx scripts/test-terrain-drift.ts --report # prints, never fails (baseline measurement)
 *
 * Phase B delivers the fine z12 tiles AFTER the drive has started and measures the largest one-second swell caused
 * by an arriving tile, which is what the user sees when the ground "breathes" as data streams in.
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { seedTerrainPixelsForTest, clearTerrainPixelsForTest } from '../src/reference/engine/terrainTiles';
import { prepareWorldTerrain, renderedGroundHeightAt, setTerrainClockForTest, resetWorldTerrainCache } from '../src/reference/engine/worldTerrainMesh';
import { createCam3d } from '../src/reference/engine/perspective3d';
import { terrainRenderRangeM } from '../src/reference/engine/terrainHorizon';

const reportOnly = process.argv.includes('--report');
const MILE = 1609.344;

async function load() {
  // Real Terrarium pyramid (scripts/fetch-terrain-fixture.mjs): without coarse ancestors the far clipmap rings are empty.
  const dir = 'test-fixtures/terrain-golden';
  if (!fs.existsSync(`${dir}/index.json`)) throw new Error('Run: node scripts/fetch-terrain-fixture.mjs');
  const tiles = JSON.parse(fs.readFileSync(`${dir}/index.json`, 'utf8')).tiles as Array<{ z: number; x: number; y: number }>;
  const out: Array<[number, number, number, Uint8ClampedArray]> = [];
  for (const t of tiles) out.push([t.z, t.x, t.y, new Uint8ClampedArray(await sharp(fs.readFileSync(`${dir}/${t.z}/${t.x}/${t.y}.png`)).ensureAlpha().raw().toBuffer())]);
  return out;
}

interface Run { driftM: number; worstProbe: string; probes: number; swellM: number; swellAt: string; rebuildMs: number; frames: number }

async function drive(tiles: Awaited<ReturnType<typeof load>>, fineLate: boolean, lowRam: boolean, headingDeg: number): Promise<Run> {
  clearTerrainPixelsForTest(); resetWorldTerrainCache();
  const fine = tiles.filter(([z]) => z >= 12), coarse = tiles.filter(([z]) => z < 12);
  for (const [z, x, y, px] of coarse) seedTerrainPixelsForTest(z, x, y, px);
  if (!fineLate) for (const [z, x, y, px] of fine) seedTerrainPixelsForTest(z, x, y, px);
  let clock = 0; setTerrainClockForTest(() => clock);
  const speed = 27, fps = 30, seconds = 150, far = terrainRenderRangeM(98);
  // Start 6.5 km south-west of the Golden foothills and drive on the given heading through them.
  const h = headingDeg * Math.PI / 180, cosLat = Math.cos(39.75 * Math.PI / 180);
  const target = { lat: 39.7557, lon: -105.2207 };
  const start = { lat: target.lat - Math.cos(h) * 4200 / 111320, lon: target.lon - Math.sin(h) * 4200 / (111320 * cosLat) };
  const probes: Array<{ lat: number; lon: number }> = [];
  for (let k = 0; k < 40; k++) {
    const along = 600 + k * 95, side = ((k % 7) - 3) * 160;
    probes.push({
      lat: start.lat + (Math.cos(h) * along - Math.sin(h) * side) / 111320,
      lon: start.lon + (Math.sin(h) * along + Math.cos(h) * side) / (111320 * cosLat),
    });
  }
  const seen = new Map<number, number[]>(), series = new Map<number, Array<[number, number]>>();
  let rebuildMs = 0, frames = 0, lateAt = -1;
  for (let f = 0; f < fps * seconds; f++) {
    clock = f / fps;
    if (fineLate && clock >= 25 && lateAt < 0) { for (const [z, x, y, px] of fine) seedTerrainPixelsForTest(z, x, y, px); lateAt = clock; }
    const travelled = speed * clock;
    const lat = start.lat + Math.cos(h) * travelled / 111320, lon = start.lon + Math.sin(h) * travelled / (111320 * cosLat);
    const cam = createCam3d(410, 502, { lat, lon, headingDeg, speedMps: speed, turnRateDegPerSec: 0, zoomScale: 1 });
    const p = prepareWorldTerrain(cam, lowRam, far);
    if (p.rebuilt) rebuildMs += p.buildMs;
    probes.forEach((q, i) => {
      const along = (q.lat - lat) * 111320 * Math.cos(h) + (q.lon - lon) * 111320 * cosLat * Math.sin(h);
      const side = -(q.lat - lat) * 111320 * Math.sin(h) + (q.lon - lon) * 111320 * cosLat * Math.cos(h);
      const dist = Math.hypot(along, side);
      if (along < 0) return;
      const hgt = renderedGroundHeightAt(lat, lon, q.lat, q.lon);
      if (hgt === null) return;
      (series.get(i) ?? series.set(i, []).get(i)!).push([clock, hgt]);
      if (dist >= 1.5 * MILE && dist <= 2.5 * MILE && (!fineLate || clock < 25)) (seen.get(i) ?? seen.set(i, []).get(i)!).push(hgt);
    });
    frames++;
  }
  setTerrainClockForTest(null);
  let drift = 0, worst = '', counted = 0;
  for (const [i, v] of seen) { if (v.length < fps * 8) continue; counted++; const d = Math.max(...v) - Math.min(...v); if (d > drift) { drift = d; worst = `probe ${i}`; } }
  let swell = 0, swellAt = '';
  if (fineLate) for (const [i, s] of series) for (let a = 0; a < s.length; a++) {
    if (s[a][0] < 24) continue;
    for (let b = a + 1; b < s.length && s[b][0] - s[a][0] <= 1; b++) { const d = Math.abs(s[b][1] - s[a][1]); if (d > swell) { swell = d; swellAt = `probe ${i} t=${s[a][0].toFixed(1)}s`; } }
  }
  return { driftM: +drift.toFixed(2), worstProbe: worst, probes: counted, swellM: +swell.toFixed(2), swellAt, rebuildMs: +rebuildMs.toFixed(0), frames };
}

async function main() {
  const tiles = await load();
  const rows: Record<string, Run> = {};
  for (const [name, late, low, hd] of [['steady-north', false, false, 0], ['steady-north-low-ram', false, true, 0], ['steady-north-east', false, false, 35], ['fine-tiles-late', true, false, 0]] as const) {
    rows[name] = await drive(tiles, late, low, hd);
    console.log(name.padEnd(24), JSON.stringify(rows[name]));
  }
  fs.mkdirSync('test-results', { recursive: true });
  fs.writeFileSync(`test-results/terrain-drift${reportOnly ? '-baseline' : ''}.json`, JSON.stringify({ at: new Date().toISOString(), band: '1.5–2.5 mi ahead of the camera', speedMps: 27, rows }, null, 2) + '\n');
  if (reportOnly) return;
  for (const [name, r] of Object.entries(rows)) {
    assert.ok(r.probes >= 8, `${name}: only ${r.probes} probes stayed in the band long enough`);
    // Measured before the fix on the same tiles: 2.94 m (normal), 13.53 m (watch), 4.01 m (diagonal), 7.49 m arrival swell.
    if (name !== 'fine-tiles-late') assert.ok(r.driftM <= 2.0, `${name}: a fixed hillside moved ${r.driftM} m (${r.worstProbe}) while 1.5–2.5 mi away`);
  }
  assert.ok(rows['fine-tiles-late'].swellM <= 2.5, `an arriving tile moved the surface ${rows['fine-tiles-late'].swellM} m within one second (${rows['fine-tiles-late'].swellAt})`);
}
main();
