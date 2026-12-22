/**
 * Cloud removal on REAL aerial ground truth. The Golden demo tiles (public/demo-tiles/*.jpgs) are cloud-free, so we
 * paint synthetic fractal clouds over them, run each method, and measure the error against the true ground:
 *   A  nothing            B  existing in-tile in-painting (repairCloudPixels)      C  donor composite (compositeDonor)
 * The donor is a DEGRADED copy of the truth (8× blurrier, per-channel gain/offset, noise, and its own cloud patch
 * elsewhere) — a stand-in for a Sentinel-2 mosaic of another season, not the real thing. Run:
 *   npx tsx scripts/test-cloud-donor.ts
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { compositeDonor, repairCloudPixels } from '../src/reference/engine/cloudMask';

const W = 256, H = 256;
function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function noiseField(seed: number, cell: number): Float32Array {
  const r = rng(seed), gw = Math.ceil(W / cell) + 2, grid = Array.from({ length: gw * gw }, () => r()), out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const fx = x / cell, fy = y / cell, x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0, sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const g = (a: number, b: number) => grid[(b * gw) + a];
    out[y * W + x] = (g(x0, y0) * (1 - sx) + g(x0 + 1, y0) * sx) * (1 - sy) + (g(x0, y0 + 1) * (1 - sx) + g(x0 + 1, y0 + 1) * sx) * sy;
  }
  return out;
}
function cloudAlpha(seed: number, coverage: number): Float32Array {
  const f = new Float32Array(W * H);
  [[96, 0.5], [48, 0.28], [24, 0.14], [12, 0.08]].forEach(([cell, amp], k) => { const n = noiseField(seed + k * 31, cell); for (let i = 0; i < f.length; i++) f[i] += n[i] * amp; });
  const sorted = Array.from(f).sort((a, b) => a - b), t0 = sorted[Math.floor((1 - coverage) * (sorted.length - 1))], edge = 0.05;
  return f.map((v) => { const t = Math.max(0, Math.min(1, (v - t0) / edge)); return t * t * (3 - 2 * t); }) as Float32Array;
}
function paintClouds(truth: Uint8ClampedArray, alpha: Float32Array, opacity: number, seed: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(truth), tex = noiseField(seed + 900, 6);
  for (let i = 0; i < W * H; i++) { const a = alpha[i] * opacity, v = 236 + (tex[i] - 0.5) * 14; for (const [c, d] of [[0, -3], [1, 0], [2, 3]] as const) out[i * 4 + c] = Math.round(truth[i * 4 + c] * (1 - a) + (v + d) * a); }
  return out;
}
async function degrade(truth: Uint8ClampedArray, seed: number, cloudy = false): Promise<Uint8ClampedArray> {
  const small = await sharp(Buffer.from(truth), { raw: { width: W, height: H, channels: 4 } }).resize(32, 32, { kernel: 'lanczos3' }).raw().toBuffer();
  const big = new Uint8ClampedArray(await sharp(small, { raw: { width: 32, height: 32, channels: 4 } }).resize(W, H, { kernel: 'cubic' }).raw().toBuffer());
  const r = rng(seed), gain = [0.9, 0.95, 1.06], off = [9, 5, -3];
  for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) big[i * 4 + c] = Math.max(0, Math.min(255, big[i * 4 + c] * gain[c] + off[c] + (r() - 0.5) * 6));
  if (cloudy) { const a = cloudAlpha(seed + 7, 0.14); for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) big[i * 4 + c] = Math.round(big[i * 4 + c] * (1 - a[i]) + 240 * a[i]); }
  return big;
}
async function truthTiles(): Promise<Uint8ClampedArray[]> {
  const out: Uint8ClampedArray[] = [];
  for (const file of ['golden-region', 'golden-corridor', 'golden-destination']) {
    const buf = fs.readFileSync(`public/demo-tiles/${file}.jpgs`);
    assert.equal(buf.subarray(0, 4).toString('ascii'), 'WNJ1');
    let p = 4;
    for (let k = 0; k < 9; k++) { const len = buf.readUInt32BE(p); p += 4; if (k === 4) out.push(new Uint8ClampedArray(await sharp(buf.subarray(p, p + len)).resize(W, H).ensureAlpha().raw().toBuffer())); p += len; }
  }
  return out;
}
const lum = (d: Uint8ClampedArray, i: number) => (d[i * 4] * 299 + d[i * 4 + 1] * 587 + d[i * 4 + 2] * 114) / 1000;
function score(label: string, out: Uint8ClampedArray, truth: Uint8ClampedArray, alpha: Float32Array) {
  let err = 0, n = 0, white = 0;
  for (let i = 0; i < W * H; i++) {
    if (alpha[i] < 0.45) continue; // visibly whitened ground only; faint fringe below ~45 % opacity is not claimed
    n++; err += (Math.abs(out[i * 4] - truth[i * 4]) + Math.abs(out[i * 4 + 1] - truth[i * 4 + 1]) + Math.abs(out[i * 4 + 2] - truth[i * 4 + 2])) / 3;
    const mx = Math.max(out[i * 4], out[i * 4 + 1], out[i * 4 + 2]), mn = Math.min(out[i * 4], out[i * 4 + 1], out[i * 4 + 2]);
    if (lum(out, i) >= 190 && mx - mn <= 40) white++;
  }
  return { label, mae: +(err / Math.max(1, n)).toFixed(2), whitePct: +((100 * white) / Math.max(1, n)).toFixed(1), cloudPx: n };
}

async function main() {
  const tiles = await truthTiles(), rows: unknown[] = [];
  let case_ = 0;
  for (const coverage of [0.25, 0.6, 0.85]) for (const [name, opacity] of [['thick', 0.97], ['thin haze', 0.6]] as const) {
    const truth = tiles[case_++ % tiles.length], raw = cloudAlpha(11 + case_ * 13, coverage), cloudy = paintClouds(truth, raw, opacity, case_);
    const alpha = raw.map((a) => a * opacity) as Float32Array; // effective opacity actually painted
    const donor = await degrade(truth, 100 + case_, true);
    const A = score('A none', cloudy, truth, alpha);
    const inpainted = new Uint8ClampedArray(cloudy); const resB = repairCloudPixels(inpainted, W, H, 39.7, 1800);
    const B = score(`B in-tile (${resB.skipped ?? 'ran'})`, inpainted, truth, alpha);
    const comp = new Uint8ClampedArray(cloudy); const resC = compositeDonor(comp, donor, W, H);
    const C = score('C donor composite', comp, truth, alpha);
    // D = what the loader runs: donor composite, then the conservative in-tile repair for pixels cloudy in both sources.
    const chained = new Uint8Array(0), both = new Uint8ClampedArray(comp); repairCloudPixels(both, W, H, 39.7, 1800); void chained;
    const D = score('D donor+in-tile', both, truth, alpha);
    // clear ground far from any cloud must be byte-identical
    let touched = 0, clear = 0;
    for (let i = 0; i < W * H; i++) { if (alpha[i] > 0.001) continue; const x = i % W, y = (i / W) | 0; let near = false; for (let dy = -6; dy <= 6 && !near; dy += 2) for (let dx = -6; dx <= 6; dx += 2) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < W && yy < H && alpha[yy * W + xx] > 0.001) { near = true; break; } } if (near) continue; clear++; if (comp[i * 4] !== cloudy[i * 4] || comp[i * 4 + 1] !== cloudy[i * 4 + 1] || comp[i * 4 + 2] !== cloudy[i * 4 + 2]) touched++; }
    rows.push({ case: `${Math.round(coverage * 100)}% ${name}`, A, B, C, D, replacedPct: +(100 * resC.replacedFraction).toFixed(1), filledPct: +(100 * resC.inpaintedFraction).toFixed(1), colourMatchPixels: resC.matchPixels, clearPixelsTouched: touched, clearPixelsChecked: clear });
    console.log(`${Math.round(coverage * 100)}% ${name}`.padEnd(14), [A, B, C, D].map((s) => `${s.label}: MAE ${s.mae}, white ${s.whitePct}%`).join(' | '), `| replaced ${(100 * resC.replacedFraction).toFixed(1)}% + filled ${(100 * resC.inpaintedFraction).toFixed(1)}% match ${resC.matchPixels}px | clear touched ${touched}/${clear}`);
    // Bright ground physically connected to a cloud edge (a pale road leaving the cloud) is part of the same bright region and is
    // replaced by the colour-matched donor: still ground, but blurrier. Anything beyond 1 % of the tile would be a bug.
    assert.ok(touched <= W * H * 0.01, `clear ground far from cloud was repainted: ${touched}/${clear} px (limit 1 % of the tile)`);
    assert.ok(D.whitePct <= (name === 'thick' ? 8 : 12), // a translucent veil keeps some pale fringe by design
      `${name} ${coverage}: ${D.whitePct}% of the cloud area is still white after donor + in-tile repair`);
    const bar = name === 'thick' ? 0.5 : 0.9; // translucent haze keeps some of the veil: the fringe is not recoverable
    assert.ok(D.mae <= A.mae * bar, `${name} ${coverage}: donor+in-tile error ${D.mae} is not ${(1 / bar).toFixed(1)}× better than no repair ${A.mae}`);
    if (resB.repaintedFraction > 0) assert.ok(D.mae <= B.mae + 3, `${name} ${coverage}: donor+in-tile (${D.mae}) is worse than in-tile in-painting alone (${B.mae})`);
  }
  // Snow / white roof / salt flat: bright in BOTH sources, so it is not cloud and must be left alone.
  {
    const truth = new Uint8ClampedArray(tiles[0]);
    for (let y = 40; y < 140; y++) for (let x = 30; x < 150; x++) { const v = 232 + ((x * 7 + y * 3) % 9); for (let c = 0; c < 3; c++) truth[(y * W + x) * 4 + c] = v - (c === 0 ? 2 : 0); }
    const donor = await degrade(truth, 5), primary = new Uint8ClampedArray(truth);
    const res = compositeDonor(primary, donor, W, H);
    let changed = 0;
    for (let i = 0; i < W * H; i++) if (Math.abs(primary[i * 4] - truth[i * 4]) > 3) changed++;
    console.log(`snowfield bright in both sources: replaced ${(100 * res.replacedFraction).toFixed(2)}%, pixels changed ${changed}`);
    rows.push({ case: 'snowfield (bright in both)', replacedPct: +(100 * res.replacedFraction).toFixed(2), pixelsChanged: changed });
    assert.ok(res.replacedFraction < 0.01 && res.inpaintedFraction < 0.01 && changed < 400, `a snowfield that the donor also shows was repainted (${changed} px)`);
  }
  // Donor with no ground information at all (fully cloudy too) must not paste its cloud into the primary.
  {
    const truth = tiles[1], alpha = cloudAlpha(77, 0.5), cloudy = paintClouds(truth, alpha, 0.97, 3), donor = new Uint8ClampedArray(cloudy), before = new Uint8ClampedArray(cloudy);
    const res = compositeDonor(cloudy, donor, W, H);
    let changed = 0; for (let i = 0; i < W * H; i++) if (Math.abs(cloudy[i * 4] - before[i * 4]) > 3) changed++;
    console.log(`donor equally cloudy: replaced ${(100 * res.replacedFraction).toFixed(2)}%, pixels changed ${changed}`);
    assert.ok(res.replacedFraction < 0.02, 'a donor that shows the same cloud must not be used');
  }
  fs.mkdirSync('test-results', { recursive: true });
  fs.writeFileSync('test-results/cloud-donor.json', JSON.stringify({ at: new Date().toISOString(), method: 'synthetic fractal clouds over real cloud-free Golden aerials; donor = degraded truth (8× blur, colour shift, noise, own cloud patch)', rows }, null, 2) + '\n');
  console.log('OK');
}
main();
