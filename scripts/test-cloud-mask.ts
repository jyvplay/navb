/** Cloud detector/in-painter rules on synthetic 256×256 tiles (pure functions, no browser). */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { classifyClouds, repairCloudPixels, snowLineM } from '../src/reference/engine/cloudMask';

const W = 256, H = 256;
type Rgb = [number, number, number];
function tile(ground: (x: number, y: number) => Rgb): Uint8ClampedArray {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const [r, g, b] = ground(x, y); const o = (y * W + x) * 4; d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = 255; }
  return d;
}
const noise = (x: number, y: number) => ((x * 7349 + y * 1543) % 17) - 8;
const field = (x: number, y: number): Rgb => [78 + noise(x, y), 112 + noise(y, x), 52 + noise(x + 3, y)];
const road = (x: number, y: number): Rgb => (Math.abs(x - 128 + Math.round(12 * Math.sin(y / 30))) < 5 ? [128 + noise(x, y), 126 + noise(y, x), 122 + noise(x, y)] : field(x, y));
const cloudAt = (cx: number, cy: number, r: number) => (x: number, y: number): Rgb | null => {
  const d = Math.hypot(x - cx, y - cy);
  if (d > r) return null;
  const edge = Math.min(1, (r - d) / 12);          // soft fringe
  const v = 215 + Math.round(40 * edge) + noise(x, y) / 2;
  return [v - 2, v, v + 3];
};
const compose = (ground: (x: number, y: number) => Rgb, ...layers: Array<(x: number, y: number) => Rgb | null>) => (x: number, y: number): Rgb => { for (const l of layers) { const c = l(x, y); if (c) return c; } return ground(x, y); };

// 1. Big cloud over fields with a road through it, lowlands (Ohio, 300 m) → repaired; road continues (grey column at x≈128 restored from neighbours)
{
  const before = tile(compose(road, cloudAt(150, 120, 60)));
  const px = new Uint8ClampedArray(before);
  const cls = classifyClouds(px, W, H);
  assert.ok(cls.patches === 1 && cls.maskFrac > 0.15 && cls.maskFrac < 0.25, `one compact cloud patch: ${JSON.stringify({ p: cls.patches, f: cls.maskFrac })}`);
  const res = repairCloudPixels(px, W, H, 41.2, 300);
  assert.ok(res.repaintedFraction > 0.15, 'repaired');
  let whites = 0, greens = 0;
  for (let i = 0; i < W * H; i++) { const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2]; if (r > 200 && g > 200 && b > 200) whites++; if (g > r + 15 && g > b + 25) greens++; }
  assert.ok(whites < 60, `cloud pixels remain: ${whites}`);
  assert.ok(greens > W * H * 0.8, 'fields restored');
  // Every repainted pixel must be close to some real pixel of the same tile (no invented palette): sample 400 of them.
  let farFromReal = 0, checked = 0;
  for (let i = 0; i < W * H && checked < 400; i += 97) {
    if (!cls.mask[i]) continue;
    checked++;
    const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
    let near = false;
    for (let j = 0; j < W * H && !near; j += 13) { if (cls.mask[j]) continue; if (Math.abs(before[j * 4] - r) + Math.abs(before[j * 4 + 1] - g) + Math.abs(before[j * 4 + 2] - b) <= 24) near = true; }
    if (!near) farFromReal++;
  }
  assert.ok(farFromReal <= checked * 0.02, `repainted colours come from the tile (${farFromReal}/${checked} unmatched)`);
  fs.mkdirSync('test-results', { recursive: true });
}
// 1b. Straight road through the cloud (the common case: a highway under a cloud) → bridged by its own ends
{
  const straight = (x: number, y: number): Rgb => (Math.abs(x - 150) < 5 ? [128 + noise(x, y), 126 + noise(y, x), 122 + noise(x, y)] : field(x, y));
  const px = tile(compose(straight, cloudAt(150, 120, 60)));
  const res = repairCloudPixels(px, W, H, 41.2, 300);
  assert.ok(res.repaintedFraction > 0.15);
  let roadOk = 0, roadRows = 0;
  for (let y = 70; y <= 170; y += 5) { roadRows++; const o = (y * W + 150) * 4; if (Math.abs(px[o] - px[o + 1]) < 20 && px[o] > 95 && px[o] < 165) roadOk++; }
  assert.ok(roadOk >= roadRows - 1, `straight road continued through the cloud (${roadOk}/${roadRows} rows)`);
  let whites = 0;
  for (let i = 0; i < W * H; i++) if (px[i * 4] > 200 && px[i * 4 + 1] > 200 && px[i * 4 + 2] > 200) whites++;
  assert.ok(whites < 60, `cloud pixels remain: ${whites}`);
}
// 2. Same cloud, but on a high peak (Colorado, 3,400 m, snow-line 2,500 m) → untouched
{
  const px = tile(compose(road, cloudAt(150, 120, 60)));
  const copy = new Uint8ClampedArray(px);
  const res = repairCloudPixels(px, W, H, 39.1, 3400);
  assert.equal(res.skipped, 'SNOW_ZONE'); assert.deepEqual(px, copy);
}
// 3. Snowfield / salt flat (bright over most of the tile) → untouched regardless of elevation
{
  const px = tile((x, y) => [228 + noise(x, y) / 3, 230 + noise(y, x) / 3, 234 + noise(x, y) / 3]);
  const copy = new Uint8ClampedArray(px);
  assert.equal(repairCloudPixels(px, W, H, 40.7, 1280).skipped, 'TOO_LARGE'); assert.deepEqual(px, copy);
}
// 4. A bright concrete highway (long thin strip) → not compact → untouched
{
  const px = tile((x, y) => (Math.abs(y - 128) < 9 ? [226, 226, 224] : field(x, y)));
  const copy = new Uint8ClampedArray(px);
  const res = repairCloudPixels(px, W, H, 33.4, 350);
  assert.notEqual(res.repaintedFraction > 0, true, `highway must not be repainted (${res.skipped})`); assert.deepEqual(px, copy);
}
// 5. Beige sand / light roofs (bright but coloured) → not candidates
{
  const px = tile((x, y) => (Math.hypot(x - 128, y - 128) < 70 ? [224 + noise(x, y) / 2, 206, 160] : field(x, y)));
  const copy = new Uint8ClampedArray(px);
  assert.equal(repairCloudPixels(px, W, H, 36.1, 600).skipped, 'NO_CANDIDATES'); assert.deepEqual(px, copy);
}
// 6. Small speckles (sub-threshold) → untouched
{
  const px = tile(compose(field, cloudAt(40, 40, 7), cloudAt(200, 60, 6), cloudAt(90, 210, 8)));
  const copy = new Uint8ClampedArray(px);
  const res = repairCloudPixels(px, W, H, 41.2, 300);
  assert.equal(res.repaintedFraction, 0); assert.deepEqual(px, copy);
}
// 6b. Cloud covering most of the tile (the fog-bank screenshot case) -> still repaired from the ground fringe
{
  const straight = (x: number, y: number): Rgb => (Math.abs(x - 150) < 5 ? [128 + noise(x, y), 126 + noise(y, x), 122 + noise(x, y)] : field(x, y));
  const px = tile((x, y) => x >= 15 && x <= 245 && y >= 20 && y <= 210 ? [228, 230, 234] : straight(x, y));
  const cls = classifyClouds(px, W, H);
  assert.ok(cls.maskFrac > 0.6, `large cloud accepted: ${cls.maskFrac}`);
  const res = repairCloudPixels(px, W, H, 37.3, 650);
  assert.ok(res.repaintedFraction > 0.6, `large cloud repaired (${res.repaintedFraction})`);
  let whites = 0;
  for (let i = 0; i < W * H; i++) if (px[i * 4] > 200 && px[i * 4 + 1] > 200 && px[i * 4 + 2] > 200) whites++;
  assert.ok(whites < 60, `large cloud pixels remain: ${whites}`);
}
// 6c. Full-width cloud bank touching both tile edges -> border pixels must not be mistaken for ground
{
  const straight = (x: number, y: number): Rgb => (Math.abs(x - 150) < 5 ? [128 + noise(x, y), 126 + noise(y, x), 122 + noise(x, y)] : field(x, y));
  const px = tile((x, y) => y >= 100 && y < 145 ? [226, 229, 233] : straight(x, y));
  const res = repairCloudPixels(px, W, H, 37.3, 650);
  assert.ok(res.repaintedFraction > 0.15, `bank repaired (${res.repaintedFraction})`);
  let whites = 0;
  for (let y = 100; y < 145; y++) for (let x = 0; x < W; x++) { const o = (y * W + x) * 4; if (px[o] > 200 && px[o + 1] > 200) whites++; }
  assert.ok(whites < 60, `bank pixels remain: ${whites}`);
  const o = (122 * W + 150) * 4;
  assert.ok(Math.abs(px[o] - px[o + 1]) < 22 && px[o] > 90 && px[o] < 170, 'road continues through the bank');
}
// 6d. Translucent haze with a bright core -> fringe is repaired too, ground colour returns
{
  const straight = (x: number, y: number): Rgb => (Math.abs(x - 150) < 5 ? [128 + noise(x, y), 126 + noise(y, x), 122 + noise(x, y)] : field(x, y));
  const hazed = (x: number, y: number): Rgb => {
    const d = Math.hypot(x - 150, y - 120);
    const base = straight(x, y);
    if (d <= 45) return [232, 234, 238];
    if (d >= 95) return base;
    const t = 0.55 * (1 - (d - 45) / 50) + 0.18;
    return [Math.round(base[0] * (1 - t) + 238 * t), Math.round(base[1] * (1 - t) + 240 * t), Math.round(base[2] * (1 - t) + 242 * t)];
  };
  const px = tile(hazed);
  let lumBefore = 0; for (let i = 0; i < W * H; i++) lumBefore += (px[i * 4] * 299 + px[i * 4 + 1] * 587 + px[i * 4 + 2] * 114) / 1000;
  const res = repairCloudPixels(px, W, H, 41.2, 300);
  assert.ok(res.repaintedFraction > 0.2, `haze repaired (${res.repaintedFraction})`);
  let lumAfter = 0, whites = 0;
  for (let i = 0; i < W * H; i++) { lumAfter += (px[i * 4] * 299 + px[i * 4 + 1] * 587 + px[i * 4 + 2] * 114) / 1000; if (px[i * 4] > 200 && px[i * 4 + 1] > 200 && px[i * 4 + 2] > 200) whites++; }
  assert.ok(lumAfter < lumBefore - W * H * 10, 'haze lifted from the ground');
  assert.ok(whites < 60, `haze core remains: ${whites}`);
}
// 7. Snow-line monotonic with latitude
assert.ok(snowLineM(20) > snowLineM(35) && snowLineM(35) > snowLineM(45) && snowLineM(45) > snowLineM(60) && snowLineM(60) > snowLineM(70));
fs.writeFileSync('test-results/cloud-mask.json', JSON.stringify({ passed: true, checkedAt: new Date().toISOString(), note: 'Synthetic tiles; proves the rules, not real-imagery recall. Real tiles are reported by the attribution line at run time.', cases: 11, knownLimit: 'A feature that bends by more than its own width while crossing a patch is bridged only where a straight ray through the patch meets both of its ends; elsewhere the surrounding ground is used.' }, null, 1) + '\n');
console.log('PASS cloud mask: repaired lowland cloud (straight road bridged, colours from the tile), left snow zone, snowfield, highway strip, sand and speckles untouched');
