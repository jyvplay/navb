/* global OffscreenCanvas, importScripts */
importScripts('/raster-edge-model.js');
// WebGL2 GPU path (one fragment pass per tile). Absent or unsupported => the CPU path below runs unchanged.
try { importScripts('/raster-gl-refine.js'); } catch (e) { /* CPU path only */ }

const CACHE = new Map();
function buffersFor(inSize) {
  const outSize = inSize * 2;
  let b = CACHE.get(inSize);
  if (b) return b;
  const srcCanvas = new OffscreenCanvas(inSize, inSize);
  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
  const outCanvas = new OffscreenCanvas(outSize, outSize);
  const outCtx = outCanvas.getContext('2d');
  b = {
    inSize,
    outSize,
    srcCtx,
    outCanvas,
    outCtx,
    luma: new Float32Array(inSize * inSize),
    frame: outCtx?.createImageData(outSize, outSize),
  };
  CACHE.set(inSize, b);
  return b;
}

const INV255 = 1 / 255;
const INV6 = 1 / 6;
const edgeW = typeof self.edgeWeight === 'number' ? self.edgeWeight : 8.5;
const diagW = typeof self.diagWeight === 'number' ? self.diagWeight : 5.5;
const baseDetail = typeof self.detailGain === 'number' ? self.detailGain : 0.28;

/**
 * Fast non-generative directional 2x resampler with 3x3 Sobel orientation coherence.
 * Integer-weighted luminance, branchless min/max clamping, and hoisted row indexing
 * maximize throughput on watch CPUs while guaranteeing every RGB channel stays strictly
 * inside its 2x2 source neighborhood [min4, max4] (zero overshoot, alpha-preserving).
 */
self.onmessage = ({ data }) => {
  const bitmap = data && data.bitmap ? data.bitmap : data;
  const mode = data && data.mode ? data.mode : 'sat';
  if (!bitmap || (bitmap.width !== 128 && bitmap.width !== 256) || bitmap.width !== bitmap.height) {
    if (bitmap && typeof bitmap.close === 'function') bitmap.close();
    self.postMessage(null);
    return;
  }
  if (typeof self.glRefineBitmap === 'function') {
    const gpu = self.glRefineBitmap(bitmap, mode);
    if (gpu) { self.postMessage(gpu, [gpu]); return; }
  }
  const size = bitmap.width;
  const buf = buffersFor(size);
  if (!buf.srcCtx || !buf.outCtx) {
    bitmap.close();
    self.postMessage(null);
    return;
  }

  buf.srcCtx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const input = buf.srcCtx.getImageData(0, 0, size, size).data;
  const luma = buf.luma;
  const dim = buf.outSize;
  const totalIn = size * size;
  // Fast integer Rec.709 luminance scaled to [0..1]
  for (let i = 0, o = 0; i < totalIn; i++, o += 4) {
    luma[i] = ((input[o] * 54 + input[o + 1] * 183 + input[o + 2] * 19) >> 8) * INV255;
  }

  // Aerial720 is BASE imagery: the GPU drape also does a conservative local, source-bounded pass.
  // Use less worker sharpening than generic satellite previews to avoid double-edges at high contrast roads.
  const sharpenBoost = mode === 'aerial720' ? baseDetail * 0.82 : mode === 'topo' ? baseDetail * 1.32 : mode === 'map' ? baseDetail * 1.4 : baseDetail * 1.1;
  const frame = buf.frame;
  const out = frame.data;
  const maxIn = size - 1;
  const dimM1 = dim - 1;

  for (let y = 0; y < dim; y++) {
    let py = (y + 0.5) * 0.5 - 0.5;
    if (py < 0) py = 0;
    else if (py > maxIn) py = maxIn;
    const iy = py | 0;
    const fy = py - iy;
    const iy1 = iy < maxIn ? iy + 1 : iy;
    const rowP = (iy > 0 ? iy - 1 : iy) * size;
    const row0 = iy * size;
    const row1 = iy1 * size;
    const rowN = (iy1 < maxIn ? iy1 + 1 : iy1) * size;
    const borderY = y < dimM1 - y ? y : dimM1 - y;
    const outRow = y * dim;

    for (let x = 0; x < dim; x++) {
      let px = (x + 0.5) * 0.5 - 0.5;
      if (px < 0) px = 0;
      else if (px > maxIn) px = maxIn;
      const ix = px | 0;
      const fx = px - ix;
      const ix1 = ix < maxIn ? ix + 1 : ix;
      const ixPrev = ix > 0 ? ix - 1 : ix;
      const ixNext = ix1 < maxIn ? ix1 + 1 : ix1;

      const a = row0 + ix;
      const b = row0 + ix1;
      const c = row1 + ix;
      const d = row1 + ix1;

      const la = luma[a];
      const lb = luma[b];
      const lc = luma[c];
      const ld = luma[d];

      // Pareto fast-path: uniform 2×2 water/sky/field cells skip Sobel & diagonal warp with zero visual loss.
      const lMin = la < lb ? (la < lc ? (la < ld ? la : ld) : (lc < ld ? lc : ld)) : (lb < lc ? (lb < ld ? lb : ld) : (lc < ld ? lc : ld));
      const lMax = la > lb ? (la > lc ? (la > ld ? la : ld) : (lc > ld ? lc : ld)) : (lb > lc ? (lb > ld ? lb : ld) : (lc > ld ? lc : ld));
      if (lMax - lMin < 0.014) {
        const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
        const ia = a << 2, ib = b << 2, ic = c << 2, id = d << 2;
        const dst = (outRow + x) << 2;
        out[dst] = (input[ia] * w00 + input[ib] * w10 + input[ic] * w01 + input[id] * w11 + 0.5) | 0;
        out[dst + 1] = (input[ia + 1] * w00 + input[ib + 1] * w10 + input[ic + 1] * w01 + input[id + 1] * w11 + 0.5) | 0;
        out[dst + 2] = (input[ia + 2] * w00 + input[ib + 2] * w10 + input[ic + 2] * w01 + input[id + 2] * w11 + 0.5) | 0;
        out[dst + 3] = (input[ia + 3] * w00 + input[ib + 3] * w10 + input[ic + 3] * w01 + input[id + 3] * w11 + 0.5) | 0;
        continue;
      }

      const dgx2 = lb + ld - la - lc;
      const dgy2 = lc + ld - la - lb;
      const gx2 = (dgx2 < 0 ? -dgx2 : dgx2) * 0.5;
      const gy2 = (dgy2 < 0 ? -dgy2 : dgy2) * 0.5;
      const dgx3 = (luma[row0 + ixNext] + luma[row1 + ixNext]) - (luma[row0 + ixPrev] + luma[row1 + ixPrev]);
      const dgy3 = (luma[rowN + ix] + luma[rowN + ix1]) - (luma[rowP + ix] + luma[rowP + ix1]);
      const gx = gx2 * 0.72 + (dgx3 < 0 ? -dgx3 : dgx3) * 0.07;
      const gy = gy2 * 0.72 + (dgy3 < 0 ? -dgy3 : dgy3) * 0.07;
      const d1 = ld - la;
      const d2 = lc - lb;
      const gd1 = d1 < 0 ? -d1 : d1;
      const gd2 = d2 < 0 ? -d2 : d2;

      const bx = x < dimM1 - x ? x : dimM1 - x;
      const bMin = bx < borderY ? bx : borderY;
      const border = bMin >= 6 ? 1 : bMin * INV6;

      const hvScore = (gy - gx) * edgeW;
      const absHv = hvScore < 0 ? -hvScore : hvScore;
      let strength = (absHv - 0.58) * 0.4;
      if (strength < 0) strength = 0;
      else if (strength > 0.86) strength = 0.86;
      strength *= border;

      let tx = fx;
      let ty = fy;
      if (strength > 0.001) {
        if (hvScore < 0) {
          const f2 = fx * fx, om = 1 - fx;
          tx = fx + strength * (f2 / (f2 + om * om) - fx);
        } else {
          const f2 = fy * fy, om = 1 - fy;
          ty = fy + strength * (f2 / (f2 + om * om) - fy);
        }
      }

      const maxDiag = gd1 > gd2 ? gd1 : gd2;
      const maxAxis = gx > gy ? gx : gy;
      if (maxDiag > maxAxis * 1.12) {
        const diagScore = (gd1 - gd2) * diagW;
        const absDiag = diagScore < 0 ? -diagScore : diagScore;
        let ds = (absDiag - 0.78) * 0.28;
        if (ds > 0.02) {
          if (ds > 0.48) ds = 0.48;
          ds *= border;
          if (diagScore > 0) {
            const s = (tx + ty) * 0.5, s2 = s * s, om = 1 - s;
            const delta = ds * (s2 / (s2 + om * om) - s);
            tx = tx + delta; ty = ty + delta;
          } else {
            const s = (tx + (1 - ty)) * 0.5, s2 = s * s, om = 1 - s;
            const delta = ds * (s2 / (s2 + om * om) - s);
            tx = tx + delta; ty = ty - delta;
          }
          if (tx < 0) tx = 0; else if (tx > 1) tx = 1;
          if (ty < 0) ty = 0; else if (ty > 1) ty = 1;
        }
      }

      const diagMix = (gd1 + gd2) * 0.38;
      const contrast = maxAxis > diagMix ? maxAxis : diagMix;
      const gainRaw = contrast * 2.3;
      const gain = border * (gainRaw > 0.48 ? 0.48 : gainRaw) * sharpenBoost;

      const j = (outRow + x) << 2;
      const oA = a << 2, oB = b << 2, oC = c << 2, oD = d << 2;
      const omtx = 1 - tx, omty = 1 - ty;
      const w00 = omty * omtx, w10 = omty * tx, w01 = ty * omtx, w11 = ty * tx;

      const aA = input[oA + 3], aB = input[oB + 3], aC = input[oC + 3], aD = input[oD + 3];
      const alpha = aA * w00 + aB * w10 + aC * w01 + aD * w11;

      if (alpha < 254.99) {
        if (alpha > 0) {
          const invA = 1 / alpha;
          const p00 = aA * w00, p10 = aB * w10, p01 = aC * w01, p11 = aD * w11;
          out[j]     = (input[oA]     * p00 + input[oB]     * p10 + input[oC]     * p01 + input[oD]     * p11) * invA;
          out[j + 1] = (input[oA + 1] * p00 + input[oB + 1] * p10 + input[oC + 1] * p01 + input[oD + 1] * p11) * invA;
          out[j + 2] = (input[oA + 2] * p00 + input[oB + 2] * p10 + input[oC + 2] * p01 + input[oD + 2] * p11) * invA;
        } else {
          out[j] = 0; out[j + 1] = 0; out[j + 2] = 0;
        }
      } else {
        for (let k = 0; k < 3; k++) {
          const aa = input[oA + k], bb = input[oB + k], cc = input[oC + k], dd = input[oD + k];
          const warped = aa * w00 + bb * w10 + cc * w01 + dd * w11;
          const val = warped + (warped - (aa + bb + cc + dd) * 0.25) * gain;
          const lo1 = aa < bb ? aa : bb, lo2 = cc < dd ? cc : dd;
          const hi1 = aa > bb ? aa : bb, hi2 = cc > dd ? cc : dd;
          const lo = lo1 < lo2 ? lo1 : lo2;
          const hi = hi1 > hi2 ? hi1 : hi2;
          out[j + k] = val < lo ? lo : val > hi ? hi : val;
        }
      }
      out[j + 3] = alpha;
    }
  }

  buf.outCtx.putImageData(frame, 0, 0);
  const refined = buf.outCanvas.transferToImageBitmap();
  self.postMessage(refined, [refined]);
};
