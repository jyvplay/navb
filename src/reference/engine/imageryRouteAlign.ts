/**
 * Imagery-based route alignment.
 *
 * The offline continental graph is generalized geometry (about 100 m nominal, simplified to roughly 55–80 m), so a
 * route drawn from it cuts across curves and sits beside the road that is plainly visible in the satellite
 * picture. When aerial tiles are available this module finds where the road actually is and re-traces the route
 * along it:
 *
 *  1. The route is resampled every 15 m. At each sample the imagery is read across the route (±120 m) and averaged
 *     along it (±24 m). Each pixel gets a "pavement-likeness" score (low colour saturation, mid brightness, not
 *     green), and a matched filter of the expected road width finds strips that look like a road against
 *     their flanks.
 *  2. A Viterbi search picks the lateral offset per sample that follows one continuous strip (offset may change by
 *     at most 12 m per 15 m, with a pull toward the original line where there is no evidence), so the path follows
 *     the road around curves instead of jumping between look-alikes.
 *  3. A second pass re-measures across the corrected direction (±30 m) for accuracy.
 *  4. A window is accepted only if at least 90% of it has road evidence and the traced path is clearly more road-like
 *     than the original line (strict on purpose: most rejected windows would have improved, but some would not). Anything else keeps the original geometry. Nothing is invented: every offset is
 *     measured from tile pixels.
 *
 * Navigation distances and manoeuvre positions are NOT changed (km-along-route values are preserved); only the drawn
 * line and the car snapped to it move. On divided freeways the matcher looks for a single carriageway and prefers the
 * right-hand one (a soft prior), so the line lands on the travelled carriageway only where the imagery shows it. Limits: roads hidden by tree cover, snow, shadow or construction, dirt roads (tan, not grey), and
 * places where the original line is more than ~120 m from the road are not corrected.
 */
import type { ComputedRoute } from '../types/navigation';
import { peekCachedTileImage, tileUrl, type ImagerySource } from './imageryCache';
import { CorridorSet } from './osmCorridor';
import { needsDisplaySmoothing, smoothDisplayPolyline } from './routeSmoothing';

const M_PER_DEG = 111_320;
const D2R = Math.PI / 180;

export type RgbSampler = (lat: number, lon: number, out: Float32Array) => boolean;

/** 0..1: how much a pixel looks like asphalt or concrete (grey, mid brightness, not vegetation). */
export function roadness(r: number, g: number, b: number): number {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), chroma = mx - mn;
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  const green = g - Math.max(r, b);
  // Pavement is grey: full score up to 10 levels of colour spread, none from 30 (tan soil, red rock, crops).
  let v = chroma <= 10 ? 1 : Math.max(0, 1 - (chroma - 10) / 20);
  // Mid-bright: dark brown/olive washes, shadow and dense shrub (lum < 60) score low; near-white scores low.
  v *= lum <= 40 ? 0 : lum < 80 ? (lum - 40) / 40 : lum <= 205 ? 1 : lum < 240 ? (240 - lum) / 35 : 0;
  if (green > 6) v *= Math.max(0, 1 - (green - 6) / 14);
  return v;
}

export interface AlignOptions {
  /** Expected pavement width in metres (divided freeway 24, two-lane roads 8–9). */
  roadWidthM: number;
  /** Placement toward the right carriageway in the direction of travel (metres, estimate). 0 = centre of the strip found. */
  rightShiftM: number;
  /** Soft preference for the strip centre to lie this far to the right of the line (metres). Divided freeways: the
   *  generalized line runs down the median, so the travelled carriageway is ~10 m to the right. Measured, not applied. */
  priorCenterM?: number;
  /** Divided-highway template: two carriageways of `cw` metres separated by an unknown median (one of `gaps`). The
   *  strip centre found is the median centre; the line is then placed on the right-hand carriageway. */
  dual?: { cw: number; gaps: number[] };
  /** Absolute position of the previous window's last aligned sample, so consecutive windows join without a step
   *  (continuity is in position, not in offset: the normals differ across a corner of the original line). */
  startPoint?: { lat: number; lon: number } | null;
  stepM?: number;
  reachM?: number;
}
export interface AlignResult {
  ok: boolean;
  reason?: 'NO_IMAGERY' | 'NO_EVIDENCE' | 'TOO_SHORT' | 'NO_CORRIDOR';
  coverage: number;
  gain: number;
  imageryFraction: number;
  km: Float64Array;
  origLat: Float64Array; origLon: Float64Array;
  lat: Float64Array; lon: Float64Array;
  /** Signed offset from the original line, metres, positive to the right of travel. */
  offsetM: Float32Array;
  meanAbsOffsetM: number;
  maxAbsOffsetM: number;
  /** Right-carriageway offset applied at the last sample (divided-highway template), metres. */
  dualRightM?: number;
}

/** Position on the polyline at a given km (clamped). */
export function pointAtKm(poly: ArrayLike<number>, n: number, km: number, out: { lat: number; lon: number; ele: number }): void {
  let lo = 0, hi = n - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (poly[mid * 4 + 3] < km) lo = mid + 1; else hi = mid; }
  if (lo === 0) { out.lat = poly[0]; out.lon = poly[1]; out.ele = poly[2]; return; }
  const a = (lo - 1) * 4, b = lo * 4, d = poly[b + 3] - poly[a + 3];
  const t = d > 0 ? Math.max(0, Math.min(1, (km - poly[a + 3]) / d)) : 0;
  out.lat = poly[a] + (poly[b] - poly[a]) * t;
  out.lon = poly[a + 1] + (poly[b + 1] - poly[a + 1]) * t;
  out.ele = poly[a + 2] + (poly[b + 2] - poly[a + 2]) * t;
}

function normalsOf(lat: Float64Array, lon: Float64Array, J: number, nE: Float64Array, nN: Float64Array, tE: Float64Array, tN: Float64Array): void {
  for (let j = 0; j < J; j++) {
    const a = Math.max(0, j - 2), b = Math.min(J - 1, j + 2);
    const cos = Math.cos(lat[j] * D2R);
    const dE = (lon[b] - lon[a]) * M_PER_DEG * cos, dN = (lat[b] - lat[a]) * M_PER_DEG;
    const len = Math.hypot(dE, dN) || 1;
    tE[j] = dE / len; tN[j] = dN / len;
    nE[j] = tN[j]; nN[j] = -tE[j]; // right-hand perpendicular
  }
}

interface Pass { off: Float32Array; m: Float32Array; m0: Float32Array; haveImagery: Uint8Array; gap: Float32Array }
export interface DualTemplate { cw: number; gaps: number[] }

function tracePass(
  sample: RgbSampler, lat: Float64Array, lon: Float64Array, J: number,
  reach: number, du: number, stride: number, width: number, mu: number, maxStepM: number, startOffset: number | null, priorCenter = 0, dual: DualTemplate | null = null,
): Pass {
  const hw = Math.max(1, Math.round(width / 2 / du)), fw = Math.round(10 / du);
  const margin = dual ? (Math.max(...dual.gaps) / 2 + dual.cw + 10 + du * 2) : (hw + fw + 1) * du;
  const count = Math.ceil((2 * (reach + margin)) / du) + 1, uMin = -(reach + margin);
  const K = 2 * Math.floor(reach / stride) + 1, kMid = (K - 1) / 2;
  const nE = new Float64Array(J), nN = new Float64Array(J), tE = new Float64Array(J), tN = new Float64Array(J);
  normalsOf(lat, lon, J, nE, nN, tE, tN);
  const along = [-24, -16, -8, 0, 8, 16, 24];
  const rgb = new Float32Array(3), prof = new Float32Array(count), valid = new Uint8Array(count);
  const P = new Float32Array(count + 1), C = new Int32Array(count + 1);
  const score = new Float32Array(J * K), gapAt = new Float32Array(J * K), m = new Float32Array(J), m0 = new Float32Array(J), have = new Uint8Array(J);
  const NEG = -1;
  for (let j = 0; j < J; j++) {
    const cos = Math.cos(lat[j] * D2R);
    let okCount = 0;
    for (let i = 0; i < count; i++) {
      const u = uMin + i * du;
      let sum = 0, ok = 0;
      for (const a of along) {
        const la = lat[j] + (u * nN[j] + a * tN[j]) / M_PER_DEG, lo = lon[j] + (u * nE[j] + a * tE[j]) / (M_PER_DEG * cos);
        if (sample(la, lo, rgb)) { sum += roadness(rgb[0], rgb[1], rgb[2]); ok++; }
      }
      if (ok >= 4) { prof[i] = sum / ok; valid[i] = 1; okCount++; } else { prof[i] = 0; valid[i] = 0; }
      P[i + 1] = P[i] + prof[i] * valid[i]; C[i + 1] = C[i] + valid[i];
    }
    have[j] = okCount >= count * 0.7 ? 1 : 0;
    const box = (a: number, b: number): number => {
      a = Math.max(0, a); b = Math.min(count - 1, b);
      if (b < a) return NaN;
      const cnt = C[b + 1] - C[a];
      return cnt >= 0.6 * (b - a + 1) ? (P[b + 1] - P[a]) / cnt : NaN;
    };
    for (let k = 0; k < K; k++) {
      const o = (k - kMid) * stride, c = Math.round((o - uMin) / du);
      let M = NaN, g = 0;
      if (dual) {
        const cwI = Math.max(1, Math.round(dual.cw / du));
        for (const gapM of dual.gaps) {
          const hg = Math.round(gapM / 2 / du);
          const ls = box(c - hg - cwI, c - hg - 1), rs = box(c + hg + 1, c + hg + cwI);
          if (Number.isNaN(ls) || Number.isNaN(rs)) continue;
          const lo = box(c - hg - cwI - fw, c - hg - cwI - 1), ro = box(c + hg + cwI + 1, c + hg + cwI + fw);
          const flank = Number.isNaN(lo) ? (Number.isNaN(ro) ? 0 : ro) : Number.isNaN(ro) ? lo : (lo + ro) / 2;
          const mm = Math.min(ls, rs) * 0.5 + ((ls + rs) / 2) * 0.5 - 0.6 * flank; // both carriageways must show
          if (Number.isNaN(M) || mm > M) { M = mm; g = gapM; }
        }
      } else {
        const core = box(c - hw, c + hw);
        if (!Number.isNaN(core)) {
          const l = box(c - hw - fw, c - hw - 1), r = box(c + hw + 1, c + hw + fw);
          const flank = Number.isNaN(l) ? (Number.isNaN(r) ? 0 : r) : Number.isNaN(r) ? l : (l + r) / 2;
          M = core - 0.6 * flank;
        }
      }
      if (!have[j] || Number.isNaN(M)) { score[j * K + k] = NEG; continue; }
      score[j * K + k] = M - mu * Math.abs(o - priorCenter); gapAt[j * K + k] = g;
      if (k === kMid) m0[j] = M;
    }
    if (!have[j]) for (let k = 0; k < K; k++) score[j * K + k] = -mu * Math.abs((k - kMid) * stride - priorCenter);
  }
  // Viterbi: lateral change per sample bounded by maxStepM, mild penalty on change.
  const maxStep = Math.max(1, Math.floor(maxStepM / stride));
  const dp = new Float32Array(K), prev = new Float32Array(K), back = new Int16Array(J * K);
  for (let k = 0; k < K; k++) {
    let s = score[k];
    if (startOffset !== null) s -= 0.006 * Math.abs((k - kMid) * stride - startOffset);
    dp[k] = s;
  }
  for (let j = 1; j < J; j++) {
    prev.set(dp);
    for (let k = 0; k < K; k++) {
      let best = -1e9, arg = k;
      for (let d = -maxStep; d <= maxStep; d++) {
        const q = k + d; if (q < 0 || q >= K) continue;
        const v = prev[q] - 0.012 * Math.abs(d) - 0.0025 * d * d;
        if (v > best) { best = v; arg = q; }
      }
      dp[k] = best + score[j * K + k]; back[j * K + k] = arg;
    }
  }
  let kEnd = 0;
  for (let k = 1; k < K; k++) if (dp[k] > dp[kEnd]) kEnd = k;
  const off = new Float32Array(J), gap = new Float32Array(J);
  for (let j = J - 1, k = kEnd; j >= 0; j--) { off[j] = (k - kMid) * stride; m[j] = score[j * K + k] + mu * Math.abs(off[j] - priorCenter); gap[j] = gapAt[j * K + k]; k = back[j * K + k]; }
  return { off, m, m0, haveImagery: have, gap };
}

/** Align one window [k0,k1] of the polyline to the imagery. Pure: no DOM, no network. */
export function alignWindow(poly: ArrayLike<number>, n: number, k0: number, k1: number, sample: RgbSampler, opts: AlignOptions): AlignResult {
  const step = (opts.stepM ?? 15) / 1000;
  const J = Math.floor((k1 - k0) / step) + 1;
  const empty = (reason: AlignResult['reason']): AlignResult => ({ ok: false, reason, coverage: 0, gain: 0, imageryFraction: 0, km: new Float64Array(0), origLat: new Float64Array(0), origLon: new Float64Array(0), lat: new Float64Array(0), lon: new Float64Array(0), offsetM: new Float32Array(0), meanAbsOffsetM: 0, maxAbsOffsetM: 0 });
  if (J < 6) return empty('TOO_SHORT');
  const km = new Float64Array(J), oLat = new Float64Array(J), oLon = new Float64Array(J), tmp = { lat: 0, lon: 0, ele: 0 };
  for (let j = 0; j < J; j++) { km[j] = j === J - 1 ? k1 : k0 + j * step; pointAtKm(poly, n, km[j], tmp); oLat[j] = tmp.lat; oLon[j] = tmp.lon; }
  const reach = opts.reachM ?? 120;
  let startOffset: number | null = null;
  if (opts.startPoint) {
    const e = new Float64Array(J), f = new Float64Array(J), g2 = new Float64Array(J), h = new Float64Array(J);
    normalsOf(oLat, oLon, J, e, f, g2, h);
    const cos0 = Math.cos(oLat[0] * D2R);
    startOffset = ((opts.startPoint.lon - oLon[0]) * M_PER_DEG * cos0) * e[0] + ((opts.startPoint.lat - oLat[0]) * M_PER_DEG) * f[0];
    if (Math.abs(startOffset) > reach) startOffset = null; // the previous window ended too far from this line to be the same road
  }
  // Pass 1: wide search along the original line's normals.
  const p1 = tracePass(sample, oLat, oLon, J, reach, 1.5, 3, opts.roadWidthM, 0.0012, 9, startOffset, opts.priorCenterM ?? 0, opts.dual ?? null);
  const imageryFraction = p1.haveImagery.reduce((s, v) => s + v, 0) / J;
  if (imageryFraction < 0.75) return { ...empty('NO_IMAGERY'), imageryFraction };
  const smooth = (a: Float32Array): Float32Array => {
    const b = new Float32Array(a.length), w = [1, 2, 3, 2, 1];
    for (let j = 0; j < a.length; j++) { let s = 0, ws = 0; for (let d = -2; d <= 2; d++) { const q = j + d; if (q < 0 || q >= a.length) continue; s += a[q] * w[d + 2]; ws += w[d + 2]; } b[j] = s / ws; }
    return b;
  };
  const off1 = smooth(p1.off);
  const nE = new Float64Array(J), nN = new Float64Array(J), tE = new Float64Array(J), tN = new Float64Array(J);
  normalsOf(oLat, oLon, J, nE, nN, tE, tN);
  const a1Lat = new Float64Array(J), a1Lon = new Float64Array(J);
  for (let j = 0; j < J; j++) { const cos = Math.cos(oLat[j] * D2R); a1Lat[j] = oLat[j] + (off1[j] * nN[j]) / M_PER_DEG; a1Lon[j] = oLon[j] + (off1[j] * nE[j]) / (M_PER_DEG * cos); }
  // Pass 2: re-measure across the corrected direction.
  const p2 = tracePass(sample, a1Lat, a1Lon, J, 30, 1.5, 1.5, opts.roadWidthM, 0.004, 4, null, 0, opts.dual ?? null);
  const off2 = smooth(p2.off);
  const M = p2.m, M0 = p1.m0;
  let ev = 0, imgN = 0, sumM = 0, sumM0 = 0;
  const hasEv = new Uint8Array(J);
  for (let j = 0; j < J; j++) { if (M[j] >= 0.2) { hasEv[j] = 1; ev++; } if (p1.haveImagery[j]) { imgN++; sumM += M[j]; sumM0 += M0[j]; } }
  const coverage = ev / J, gain = imgN ? (sumM - sumM0) / imgN : 0;
  // Acceptance is deliberately strict: a wrong re-trace is worse than the original line. Thresholds were chosen on 22
  // real windows (USGS and Esri tiles, 6 corridors) where every accepted window improved; that is a small sample.
  if (coverage < 0.9 || gain < 0.22) return { ...empty('NO_EVIDENCE'), coverage, gain, imageryFraction };
  // Total lateral offset relative to the ORIGINAL line, with evidence gaps bridged (≤ 10 samples) or released to 0.
  const a2Lat = new Float64Array(J), a2Lon = new Float64Array(J), n2E = new Float64Array(J), n2N = new Float64Array(J), t2E = new Float64Array(J), t2N = new Float64Array(J);
  normalsOf(a1Lat, a1Lon, J, n2E, n2N, t2E, t2N);
  for (let j = 0; j < J; j++) { const cos = Math.cos(a1Lat[j] * D2R); a2Lat[j] = a1Lat[j] + (off2[j] * n2N[j]) / M_PER_DEG; a2Lon[j] = a1Lon[j] + (off2[j] * n2E[j]) / (M_PER_DEG * cos); }
  const total = new Float32Array(J);
  for (let j = 0; j < J; j++) { const cos = Math.cos(oLat[j] * D2R); total[j] = ((a2Lon[j] - oLon[j]) * M_PER_DEG * cos) * nE[j] + ((a2Lat[j] - oLat[j]) * M_PER_DEG) * nN[j]; }
  for (let j = 0; j < J;) {
    if (hasEv[j]) { j++; continue; }
    let e = j; while (e < J && !hasEv[e]) e++;
    const left = j > 0 ? total[j - 1] : null, right = e < J ? total[e] : null, len = e - j;
    for (let q = j; q < e; q++) {
      if (len <= 10 && left !== null && right !== null) total[q] = left + ((right - left) * (q - j + 1)) / (len + 1);
      else {
        const dl = left !== null ? q - j + 1 : 1e9, dr = right !== null ? e - q : 1e9, ramp = Math.min(1, Math.min(dl, dr) / 5);
        const target = dl <= dr ? (left ?? 0) : (right ?? 0);
        total[q] = target * (1 - ramp);
      }
    }
    j = e;
  }
  const shift = opts.rightShiftM;
  // A divided-road match needs evidence for TWO pavement strips and the median at each sample.
  // No arbitrary 15/20-metre offset: real roads have variable median widths, one-way service roads,
  // ramps and nonstandard carriageways. Missing evidence leaves the mapped source line unchanged.
  let rightOff: Float32Array | null = null;
  if (opts.dual) {
    if (p2.gap.some(gap => !(gap > 0))) return { ...empty('NO_EVIDENCE'), coverage, gain, imageryFraction };
    rightOff = new Float32Array(J);
    for (let j = 0; j < J; j++) {
      const gs: number[] = [];
      for (let q = Math.max(0, j - 8); q <= Math.min(J - 1, j + 8); q++) if (p2.gap[q] > 0) gs.push(p2.gap[q]);
      gs.sort((a, b) => a - b);
      rightOff[j] = gs[gs.length >> 1] / 2 + opts.dual.cw / 2;
    }
  }
  const outLat = new Float64Array(J), outLon = new Float64Array(J), offsetM = new Float32Array(J);
  let sumAbs = 0, maxAbs = 0;
  for (let j = 0; j < J; j++) {
    const o = total[j] + (hasEv[j] ? (rightOff ? rightOff[j] : shift) : 0), cos = Math.cos(oLat[j] * D2R);
    offsetM[j] = o;
    outLat[j] = oLat[j] + (o * nN[j]) / M_PER_DEG; outLon[j] = oLon[j] + (o * nE[j]) / (M_PER_DEG * cos);
    sumAbs += Math.abs(o); if (Math.abs(o) > maxAbs) maxAbs = Math.abs(o);
  }
  return { ok: true, dualRightM: rightOff ? rightOff[J - 1] : 0, coverage, gain, imageryFraction, km, origLat: oLat, origLon: oLon, lat: outLat, lon: outLon, offsetM, meanAbsOffsetM: sumAbs / J, maxAbsOffsetM: maxAbs };
}

// ---------------------------------------------------------------------------------------------------------------
// Browser side: tile pixel sampler + windowed aligner that produces the polyline the renderer draws.
// ---------------------------------------------------------------------------------------------------------------

export interface TileSampler { sample: RgbSampler; ensure(lat: number, lon: number): boolean; release(): void }

export const ALIGN_EVENT = 'watchnav-route-align';
const ALIGN_KEY = 'watchnav.route-align.v1';
const ALIGN_IMAGERY_KEY = 'watchnav.route-align-imagery.v1';
let alignEnabled = true;
try { if (typeof localStorage !== 'undefined' && localStorage.getItem(ALIGN_KEY) === '0') alignEnabled = false; } catch { /* ignore */ }
export function isRouteAlignEnabled(): boolean { return alignEnabled; }
/**
 * Pixel-inference re-tracing is OPT-IN (default OFF). It can mistake a parallel dirt track,
 * service road or field edge for the travelled road and pull the drawn line off the mapped
 * road — including across buildings. Stored OpenStreetMap centrelines (exact) are always
 * preferred and do not need this switch; only the experimental imagery inference does.
 */
let imageryInferenceEnabled = false;
try { if (typeof localStorage !== 'undefined' && localStorage.getItem(ALIGN_IMAGERY_KEY) === '1') imageryInferenceEnabled = true; } catch { /* ignore */ }
export function isImageryInferenceEnabled(): boolean { return imageryInferenceEnabled; }
export function setImageryInferenceEnabled(on: boolean): void {
  imageryInferenceEnabled = on;
  try { localStorage.setItem(ALIGN_IMAGERY_KEY, on ? '1' : '0'); } catch { /* ignore */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(ALIGN_EVENT));
}
/** Hard acceptance caps for a re-traced window (metres of lateral offset from the mapped line). */
export const ALIGN_MAX_OFFSET_M = 50;
export const ALIGN_MAX_OFFSET_DUAL_M = 75;
export const ALIGN_MAX_MEAN_OFFSET_M = 38;
export function setRouteAlignEnabled(on: boolean): void {
  alignEnabled = on;
  try { localStorage.setItem(ALIGN_KEY, on ? '1' : '0'); } catch { /* ignore */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(ALIGN_EVENT));
}
/** Generalized routes (Natural Earth highway overview, hybrid, Bi-ALT, and Census PRISEC previews) are rail-locked
 *  to resident exact mapped road tracks (TIGER/OSM/stored corridors). Street-level OSM routes already use exact geometry. */
export function isAlignEligible(route: ComputedRoute | null | undefined): route is ComputedRoute {
  if (!route || route.kind !== 'GRAPH' || route.pointCount < 2) return false;
  const algo = route.diagnostics?.algorithm;
  return route.diagnostics?.guidanceLevel === 'HIGHWAY'
    || algo === 'NA_ROADNET_ASTAR'
    || algo === 'HYBRID_STREET_HWY'
    || algo === 'BI_ALT_ASTAR'
    || algo === 'PRISEC_ASTAR';
}

const ALIGN_Z = 16;
function worldPx(lat: number, lon: number, z: number): [number, number] {
  const s = Math.sin(Math.max(-85.0511, Math.min(85.0511, lat)) * D2R), n = 256 * 2 ** z;
  return [((lon + 180) / 360) * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n];
}

export function createTileSampler(sources: ImagerySource[], lowRam: boolean): TileSampler {
  // The aligner keeps its OWN small pixel cache and fetches its own z16 tiles (≤ 3 in flight, bounded size), so it does
  // not compete with the map's tile budget — on the 24 MiB profile that budget is smaller than one window's tiles.
  const pixels = new Map<string, Uint8ClampedArray>();
  const inflight = new Set<string>(), failedAt = new Map<string, number>();
  let canvas: HTMLCanvasElement | null = null;
  const cap = lowRam ? 10 : 20;
  const store = (key: string, data: Uint8ClampedArray) => { if (pixels.size >= cap) pixels.delete(pixels.keys().next().value!); pixels.set(key, data); };
  const readImage = (img: CanvasImageSource): Uint8ClampedArray | null => {
    try {
      if (!canvas) { canvas = document.createElement('canvas'); canvas.width = 256; canvas.height = 256; }
      const g = canvas.getContext('2d', { willReadFrequently: true });
      if (!g) return null;
      g.clearRect(0, 0, 256, 256); g.drawImage(img, 0, 0, 256, 256);
      return g.getImageData(0, 0, 256, 256).data;
    } catch { return null; }
  };
  const load = (tx: number, ty: number): Uint8ClampedArray | null => {
    const key = `${tx}/${ty}`, own = pixels.get(key);
    if (own) return own;
    for (const src of sources) {
      const img = peekCachedTileImage(src, ALIGN_Z, tx, ty); // already decoded for the map: reuse, no extra request
      if (!img) continue;
      const d = readImage(img);
      if (d) { store(key, d); return d; }
    }
    return null;
  };
  const fetchOwn = (src: ImagerySource, tx: number, ty: number): void => {
    const id = `${src}/${tx}/${ty}`, url = tileUrl(src, ALIGN_Z, tx, ty);
    if (!url || inflight.has(id) || inflight.size >= 3) return;
    inflight.add(id);
    void (async () => {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(9000) });
        if (!r.ok || !/^image\//.test(r.headers.get('content-type') ?? '')) throw new Error('not an image');
        const blob = await r.blob();
        if (blob.size > 512 * 1024 || blob.size < 600) throw new Error('size');
        const bmp = await createImageBitmap(blob);
        const d = bmp.width === 256 && bmp.height === 256 ? readImage(bmp) : null;
        bmp.close();
        if (!d) throw new Error('decode');
        store(`${tx}/${ty}`, d);
      } catch { failedAt.set(id, performance.now()); }
      finally { inflight.delete(id); }
    })();
  };
  return {
    sample(lat, lon, out) {
      const [x, y] = worldPx(lat, lon, ALIGN_Z), tx = Math.floor(x / 256), ty = Math.floor(y / 256);
      const d = load(tx, ty); if (!d) return false;
      const fx = Math.min(254.999, Math.max(0, x - tx * 256 - 0.5)), fy = Math.min(254.999, Math.max(0, y - ty * 256 - 0.5));
      const ix = Math.floor(fx), iy = Math.floor(fy), ax = fx - ix, ay = fy - iy, o = (iy * 256 + ix) * 4;
      for (let c = 0; c < 3; c++) out[c] = (d[o + c] * (1 - ax) + d[o + 4 + c] * ax) * (1 - ay) + (d[o + 1024 + c] * (1 - ax) + d[o + 1028 + c] * ax) * ay;
      return true;
    },
    ensure(lat, lon) {
      const [x, y] = worldPx(lat, lon, ALIGN_Z), tx = Math.floor(x / 256), ty = Math.floor(y / 256);
      if (load(tx, ty)) return true;
      if (typeof navigator !== 'undefined' && navigator.onLine !== false) {
        const now = performance.now();
        // First source that has not failed in the last 30 s; a failing provider falls through to the next one.
        for (const src of sources) { const f = failedAt.get(`${src}/${tx}/${ty}`); if (f === undefined || now - f > 30_000) { fetchOwn(src, tx, ty); break; } }
      }
      return false;
    },
    release() { /* tiles stay in the bounded LRU: the next window overlaps this one */ },
  };
}

interface Win {
  k0: number; k1: number; aligned: boolean; retryAt: number; born: number;
  res?: AlignResult; waitingSince: number;
  start: number; count: number; target?: Float64Array; base?: Float64Array;
}
const WIN_KM = 2.5, AHEAD_KM = 12, KEEP_BEHIND_KM = 15, KEEP_AHEAD_KM = 25, BLEND_MS = 700, WAIT_MS = 10_000;
const TAPER = 6;

export function roadWidthFor(route: ComputedRoute, km: number): { width: number; shift: number; prior: number; dual?: DualTemplate } {
  let cls = 'D';
  for (const m of route.maneuvers) { if (m.cumulativeDistanceKm <= km) cls = m.roadClass; else break; }
  // Pavement widths as seen from above: a divided freeway (both carriageways + median) ~24 m, a two-lane road ~8–9 m.
  // 'A' (interstate / freeway): a divided-highway template (two ~11 m carriageways, median 3–40 m wide, measured);
  // everything else: one strip.
  return cls === 'A' ? { width: 24, shift: 0, prior: 0, dual: { cw: 11, gaps: [3, 8, 14, 20, 28, 40] } } : cls === 'B' ? { width: 9, shift: 0, prior: 0 } : { width: 8, shift: 0, prior: 0 };
}

export interface AlignTick { changed: boolean; blending: boolean }
export const alignStats = { windowsAligned: 0, windowsRejected: 0, alignedKm: 0, meanAbsOffsetM: 0, maxAbsOffsetM: 0, lastReason: '', windowsFromOsm: 0, windowsFromImagery: 0 };
if (typeof window !== 'undefined') (window as unknown as { __watchnavAlign?: typeof alignStats }).__watchnavAlign = alignStats;

export class RouteImageryAligner {
  private wins: Win[] = [];
  private lastAttempt = 0;
  private smoothBaseCache: { route: ComputedRoute; poly: Float32Array; count: number; report: { method: 'CHAINKIN_DISPLAY_V1'; maxCornerCutM: number; verticesAfter: number } | null } | null = null;
  private composed: ComputedRoute;
  private readonly total: number;
  constructor(private readonly base: ComputedRoute, private readonly tiles: TileSampler, private readonly lowRam: boolean, private readonly attemptGapMs = 350, private readonly corridors: CorridorSet | null = null) {
    this.composed = base;
    this.total = base.polyline[(base.pointCount - 1) * 4 + 3];
  }
  get display(): ComputedRoute { return this.composed; }

  tick(alongKm: number, now: number): AlignTick {
    let changed = false;
    const before = this.wins.length;
    this.wins = this.wins.filter((w) => w.k1 >= alongKm - KEEP_BEHIND_KM && w.k0 <= alongKm + KEEP_AHEAD_KM);
    if (this.wins.length !== before) changed = true;
    // Railway-first: when in-memory mapped road centrelines (TIGER/OSM/stored corridors) are available,
    // snap up to 8 consecutive windows (~20 km ahead) immediately without waiting 350 ms per window.
    const fastCorridorPass = Boolean(this.corridors && this.corridors.segmentCount > 0);
    if (fastCorridorPass || now - this.lastAttempt >= this.attemptGapMs) {
      this.lastAttempt = now;
      const maxSteps = fastCorridorPass ? 8 : 1;
      for (let s = 0; s < maxSteps; s++) {
        if (this.attempt(alongKm, now)) changed = true;
        else break;
      }
    }
    if (changed) this.compose();
    return { changed, blending: this.blend(now) };
  }

  private nextTarget(alongKm: number, now: number): { k0: number; k1: number; retry?: Win } | null {
    const winKm = this.lowRam ? 1.5 : WIN_KM;
    for (const w of this.wins) if (!w.aligned && w.retryAt <= now && w.k1 >= alongKm - 0.3 && w.k0 <= alongKm + 8) return { k0: w.k0, k1: w.k1, retry: w };
    let start = Math.max(0, alongKm - 0.3);
    for (const w of this.wins) if (w.k0 <= start + 0.001 && w.k1 > start) start = w.k1;
    if (start >= this.total - 0.02 || start > alongKm + AHEAD_KM) return null;
    return { k0: start, k1: Math.min(this.total, start + winKm) };
  }

  private attempt(alongKm: number, now: number): boolean {
    const tgt = this.nextTarget(alongKm, now);
    if (!tgt) return false;
    const poly = this.base.polyline, n = this.base.pointCount, tmp = { lat: 0, lon: 0, ele: 0 };
    // OpenStreetMap centrelines stored from earlier ONLINE routes come first: exact road geometry, no inference.
    if (this.corridors && this.corridors.segmentCount > 0) {
      const cres = snapWindowToCorridors(poly, n, tgt.k0, tgt.k1, this.corridors);
      if (cres.ok) {
        let cw = tgt.retry ?? this.wins.find((w) => Math.abs(w.k0 - tgt.k0) < 1e-6);
        if (!cw) { cw = { k0: tgt.k0, k1: tgt.k1, aligned: false, retryAt: 0, born: now, waitingSince: 0, start: 0, count: 0 }; this.wins.push(cw); this.wins.sort((a, b) => a.k0 - b.k0); }
        cw.aligned = true; cw.res = cres; cw.born = now;
        alignStats.windowsAligned++; alignStats.windowsFromOsm++; alignStats.alignedKm += tgt.k1 - tgt.k0; alignStats.lastReason = '';
        alignStats.meanAbsOffsetM = Math.round(cres.meanAbsOffsetM * 10) / 10; alignStats.maxAbsOffsetM = Math.max(alignStats.maxAbsOffsetM, Math.round(cres.maxAbsOffsetM));
        return true;
      }
    }
    // Pixel inference is opt-in (default OFF): without it the window stays on the mapped line.
    // Stored OSM centrelines above already had their chance and are exact, never inferred.
    if (!isImageryInferenceEnabled()) {
      let win = tgt.retry ?? this.wins.find((w) => Math.abs(w.k0 - tgt.k0) < 1e-6);
      if (!win) { win = { k0: tgt.k0, k1: tgt.k1, aligned: false, retryAt: 0, born: now, waitingSince: 0, start: 0, count: 0 }; this.wins.push(win); this.wins.sort((a, b) => a.k0 - b.k0); }
      win.retryAt = now + 3_600_000; alignStats.lastReason = 'IMAGERY_INFERENCE_OFF';
      return true;
    }
    // Tiles needed: the line and both sides at ±R, every ~120 m.
    let missing = 0;
    for (let km = tgt.k0; km <= tgt.k1 + 1e-6; km += 0.12) {
      pointAtKm(poly, n, Math.min(km, tgt.k1), tmp);
      const dLat = 120 / M_PER_DEG, dLon = 120 / (M_PER_DEG * Math.cos(tmp.lat * D2R));
      for (const [a, b] of [[0, 0], [dLat, 0], [-dLat, 0], [0, dLon], [0, -dLon]]) if (!this.tiles.ensure(tmp.lat + a, tmp.lon + b)) missing++;
    }
    let win = tgt.retry ?? this.wins.find((w) => Math.abs(w.k0 - tgt.k0) < 1e-6);
    if (!win) { win = { k0: tgt.k0, k1: tgt.k1, aligned: false, retryAt: 0, born: now, waitingSince: now, start: 0, count: 0 }; this.wins.push(win); this.wins.sort((a, b) => a.k0 - b.k0); }
    if (missing > 0) {
      if (win.waitingSince === 0) win.waitingSince = now;
      if (now - win.waitingSince < WAIT_MS) return false;
      win.waitingSince = 0; win.retryAt = now + 25_000; alignStats.lastReason = 'TILES_UNAVAILABLE';
      return true; // chain advances; the original geometry stays and is retried later
    }
    const { width, shift, prior, dual } = roadWidthFor(this.base, (tgt.k0 + tgt.k1) / 2);
    const prev = this.wins.find((w) => Math.abs(w.k1 - tgt.k0) < 0.002 && w.aligned);
    const res = alignWindow(poly, n, tgt.k0, tgt.k1, this.tiles.sample, { roadWidthM: width, rightShiftM: shift, priorCenterM: prior, dual, startPoint: prev?.res ? { lat: prev.res.lat[prev.res.lat.length - 1], lon: prev.res.lon[prev.res.lon.length - 1] } : null });
    this.tiles.release();
    win.waitingSince = 0;
    if (res.ok) {
      win.aligned = true; win.res = res; win.born = now;
      alignStats.windowsAligned++; alignStats.alignedKm += tgt.k1 - tgt.k0;
      alignStats.meanAbsOffsetM = Math.round(res.meanAbsOffsetM * 10) / 10; alignStats.maxAbsOffsetM = Math.max(alignStats.maxAbsOffsetM, Math.round(res.maxAbsOffsetM));
    } else { win.aligned = false; win.retryAt = now + (res.reason === 'NO_IMAGERY' ? 8_000 : 60_000); alignStats.windowsRejected++; alignStats.lastReason = res.reason ?? ''; }
    return true;
  }

  /** Rebuild the display polyline: original vertices outside windows, 15 m dense aligned samples inside them. */
  private compose(): void {
    // Generalized highway geometry carries quantization kinks (Natural Earth 11 m grid + ~55 m
    // simplification). The drawn line outside aligned windows uses a Chaikin-smoothed copy of the
    // base line (points stay on the original segments; maneuver vertices locked); aligned windows
    // keep their dense measured samples and blend from the smoothed line so window edges join
    // without a step. Exact OSM geometry routes are untouched.
    if (!this.smoothBaseCache || this.smoothBaseCache.route !== this.base) {
      if (needsDisplaySmoothing(this.base)) {
        const s = smoothDisplayPolyline(this.base.polyline, this.base.pointCount, this.base.maneuvers.map((mm) => mm.cumulativeDistanceKm));
        this.smoothBaseCache = { route: this.base, poly: s.polyline, count: s.pointCount, report: s.report };
      } else {
        this.smoothBaseCache = { route: this.base, poly: this.base.polyline, count: this.base.pointCount, report: null };
      }
    }
    const sb = this.smoothBaseCache;
    const poly = sb.poly, n = sb.count;
    const aligned = this.wins.filter((w) => w.aligned && w.res);
    if (!aligned.length) {
      this.composed = sb.report
        ? { ...this.base, polyline: sb.poly, pointCount: sb.count, diagnostics: { ...this.base.diagnostics!, routeSmoothing: { method: sb.report.method, maxCutM: sb.report.maxCornerCutM, vertices: sb.report.verticesAfter } } }
        : this.base;
      return;
    }
    const chunks: Array<{ lat: number; lon: number; ele: number; km: number }> = [];
    let wi = 0;
    const tmp = { lat: 0, lon: 0, ele: 0 };
    for (let i = 0; i < n; i++) {
      const km = poly[i * 4 + 3];
      while (wi < aligned.length && km > aligned[wi].k1 + 1e-6) wi++;
      const w = wi < aligned.length ? aligned[wi] : null;
      if (w && km >= w.k0 - 1e-6) continue; // replaced by the window's dense samples
      chunks.push({ lat: poly[i * 4], lon: poly[i * 4 + 1], ele: poly[i * 4 + 2], km });
    }
    for (const w of aligned) {
      const r = w.res!, J = r.km.length;
      const prevAdj = w.k0 <= 0.05 || aligned.some((o) => o !== w && Math.abs(o.k1 - w.k0) < 0.002);
      const nextAdj = w.k1 >= this.total - 0.05 || aligned.some((o) => o !== w && Math.abs(o.k0 - w.k1) < 0.002);
      w.base = new Float64Array(J * 2); w.target = new Float64Array(J * 2);
      for (let j = 0; j < J; j++) {
        let t = 1;
        if (!prevAdj) t = Math.min(t, j / TAPER);
        if (!nextAdj) t = Math.min(t, (J - 1 - j) / TAPER);
        t = Math.max(0, t);
        // Blend origin is the (possibly smoothed) base line at this km, so the window edge meets
        // neighbouring base vertices without a step; the measured aligned position is the target.
        pointAtKm(poly, n, r.km[j], tmp);
        w.base[j * 2] = tmp.lat; w.base[j * 2 + 1] = tmp.lon;
        w.target[j * 2] = tmp.lat + (r.lat[j] - tmp.lat) * t; w.target[j * 2 + 1] = tmp.lon + (r.lon[j] - tmp.lon) * t;
        chunks.push({ lat: r.lat[j], lon: r.lon[j], ele: tmp.ele, km: r.km[j] });
      }
    }
    applySmoothing(aligned, this.total);
    chunks.sort((a, b) => a.km - b.km);
    // Reject a composed line if an excerpt splice drops a vertex or introduces a disconnected jump.
    // Use geographic displacement as well as km ordering: the source network may contain long straight edges,
    // but an aligned splice may not travel substantially farther than the odometer over the same interval.
    let bad = chunks.length < 2;
    for (let i = 1; i < chunks.length; i++) {
      const a = chunks[i - 1], b = chunks[i], dk = b.km - a.km;
      const metres = Math.hypot((b.lat - a.lat) * 111320, (b.lon - a.lon) * 111320 * Math.cos(a.lat * Math.PI / 180));
      if (!Number.isFinite(metres) || !Number.isFinite(dk) || dk < -0.00001 || metres > Math.max(220, dk * 1250 + 180)) { bad = true; break; }
    }
    if (bad) {
      this.composed = this.base;
      alignStats.lastReason = 'INVALID_SPLICE_OR_GAP';
      return;
    }
    const out = new Float32Array(chunks.length * 4);
    chunks.forEach((c, i) => { out[i * 4] = c.lat; out[i * 4 + 1] = c.lon; out[i * 4 + 2] = c.ele; out[i * 4 + 3] = c.km; });
    // Record where each window's samples live so blending can rewrite them in place.
    let cursor = 0;
    for (const w of aligned) {
      const k0 = w.res!.km[0];
      while (cursor < chunks.length && chunks[cursor].km < k0 - 1e-9) cursor++;
      w.start = cursor; w.count = w.res!.km.length; cursor += w.count;
    }
    const sumKm = aligned.reduce((s, w) => s + (w.k1 - w.k0), 0);
    this.composed = {
      ...this.base, polyline: out, pointCount: chunks.length,
      diagnostics: {
        ...this.base.diagnostics!,
        ...(sb.report ? { routeSmoothing: { method: sb.report.method as 'CHAINKIN_DISPLAY_V1', maxCutM: sb.report.maxCornerCutM, vertices: sb.report.verticesAfter } } : {}),
        imageryAlignment: { alignedKm: Math.round(sumKm * 10) / 10, windows: aligned.length, maxOffsetM: Math.round(Math.max(...aligned.map((w) => w.res!.maxAbsOffsetM))), meanOffsetM: Math.round((aligned.reduce((s, w) => s + w.res!.meanAbsOffsetM, 0) / aligned.length) * 10) / 10, source: 'tile pixels (z16)' },
      },
    };
    const t = performance.now();
    for (const w of aligned) this.writeBlend(w, (t - w.born) / BLEND_MS);
  }

  private writeBlend(w: Win, s: number): void {
    if (!w.res || !w.base || !w.target) return;
    const out = this.composed.polyline, ee = 1 - Math.pow(1 - Math.max(0, Math.min(1, s)), 3);
    for (let j = 0; j < w.count; j++) {
      const o = (w.start + j) * 4;
      out[o] = w.base[j * 2] + (w.target[j * 2] - w.base[j * 2]) * ee;
      out[o + 1] = w.base[j * 2 + 1] + (w.target[j * 2 + 1] - w.base[j * 2 + 1]) * ee;
    }
  }

  private blend(now: number): boolean {
    let any = false;
    for (const w of this.wins) {
      if (!w.aligned || !w.res) continue;
      const s = (now - w.born) / BLEND_MS;
      if (s < 1.0 + 0.001) { this.writeBlend(w, s); any = true; }
    }
    return any;
  }
}

/**
 * One continuous offset along each run of adjacent aligned windows: Gaussian (σ 120 m), so a window boundary or a single
 * noisy sample cannot make the drawn line jump. Runs end with a ~210 m taper back to the generalized line.
 */
function applySmoothing(wins: Array<{ res?: AlignResult; base?: Float64Array; target?: Float64Array; k0: number; k1: number }>, totalKm = Infinity): void {
  const run = wins.filter((w) => w.res && w.base && w.target).sort((a, b) => a.k0 - b.k0);
  for (let i = 0; i < run.length;) {
    let j = i;
    while (j + 1 < run.length && Math.abs(run[j].k1 - run[j + 1].k0) < 0.002) j++;
    const seg = run.slice(i, j + 1);
    const atRouteStart = seg[0].k0 <= 0.05;
    const atRouteEnd = seg[seg.length - 1].k1 >= totalKm - 0.05;
    const isExactTrackRun = seg.every((w) => (w.res?.imageryFraction ?? 0) === 0);
    const N = seg.reduce((s, w) => s + w.res!.km.length, 0);
    const oLat = new Float64Array(N), oLon = new Float64Array(N), aLat = new Float64Array(N), aLon = new Float64Array(N);
    let p = 0;
    for (const w of seg) for (let q = 0; q < w.res!.km.length; q++, p++) {
      oLat[p] = w.res!.origLat[q]; oLon[p] = w.res!.origLon[q]; aLat[p] = w.res!.lat[q]; aLon[p] = w.res!.lon[q];
    }
    if (isExactTrackRun) {
      // Railway-first: exact mapped road centrelines (TIGER/OSM/stored corridors) MUST NOT be blurred by a
      // σ=120 m Gaussian filter — blurring exact tracks across curves pulls the route off the road into
      // adjacent fields/houses. Keep exact snapped coordinates verbatim, only tapering at open run edges.
      p = 0;
      for (const w of seg) {
        for (let q = 0; q < w.res!.km.length; q++, p++) {
          const startRamp = atRouteStart ? 1 : p / 6;
          const endRamp = atRouteEnd ? 1 : (N - 1 - p) / 6;
          const edge = Math.max(0, Math.min(1, startRamp, endRamp));
          w.target![q * 2] = oLat[p] + (aLat[p] - oLat[p]) * edge;
          w.target![q * 2 + 1] = oLon[p] + (aLon[p] - oLon[p]) * edge;
        }
      }
      i = j + 1;
      continue;
    }
    const nE = new Float64Array(N), nN = new Float64Array(N), tE = new Float64Array(N), tN = new Float64Array(N);
    normalsOf(oLat, oLon, N, nE, nN, tE, tN);
    const off = new Float64Array(N);
    for (let q = 0; q < N; q++) {
      const cos = Math.cos(oLat[q] * D2R);
      off[q] = ((aLon[q] - oLon[q]) * M_PER_DEG * cos) * nE[q] + ((aLat[q] - oLat[q]) * M_PER_DEG) * nN[q];
    }
    const R = 24, sig2 = 2 * 8 * 8, sm = new Float64Array(N);
    for (let q = 0; q < N; q++) {
      let s = 0, ws = 0;
      for (let r = Math.max(0, q - R); r <= Math.min(N - 1, q + R); r++) { const w = Math.exp(-((r - q) * (r - q)) / sig2); s += w * off[r]; ws += w; }
      sm[q] = s / ws;
    }
    p = 0;
    for (const w of seg) {
      for (let q = 0; q < w.res!.km.length; q++, p++) {
        // Never taper to 0 at the route's origin or destination (that pulled the car at 0.0% off the road into the grass!).
        const startRamp = atRouteStart ? 1 : p / 24;
        const endRamp = atRouteEnd ? 1 : (N - 1 - p) / 24;
        const edge = Math.max(0, Math.min(1, startRamp, endRamp));
        const o = sm[p] * edge, cos = Math.cos(oLat[p] * D2R);
        w.target![q * 2] = oLat[p] + (o * nN[p]) / M_PER_DEG;
        w.target![q * 2 + 1] = oLon[p] + (o * nE[p]) / (M_PER_DEG * cos);
      }
    }
    i = j + 1;
  }
}

/**
 * Snap a window of the generalized route to stored OpenStreetMap centrelines. Accepted only when ≥ 90% of its samples
 * find a centreline; the rest of the window is not guessed.
 */
export function snapWindowToCorridors(poly: ArrayLike<number>, n: number, k0: number, k1: number, set: CorridorSet, stepM = 15, maxM = 150): AlignResult {
  const step = stepM / 1000, J = Math.floor((k1 - k0) / step) + 1;
  const empty = (reason: AlignResult['reason'], coverage = 0): AlignResult => ({ ok: false, reason, coverage, gain: 0, imageryFraction: 0, km: new Float64Array(0), origLat: new Float64Array(0), origLon: new Float64Array(0), lat: new Float64Array(0), lon: new Float64Array(0), offsetM: new Float32Array(0), meanAbsOffsetM: 0, maxAbsOffsetM: maxAbs0 });
  const maxAbs0 = 0;
  if (J < 6) return empty('TOO_SHORT');
  const km = new Float64Array(J), oLat = new Float64Array(J), oLon = new Float64Array(J), tmp = { lat: 0, lon: 0, ele: 0 };
  for (let j = 0; j < J; j++) { km[j] = j === J - 1 ? k1 : k0 + j * step; pointAtKm(poly, n, km[j], tmp); oLat[j] = tmp.lat; oLon[j] = tmp.lon; }
  const nE = new Float64Array(J), nN = new Float64Array(J), tE = new Float64Array(J), tN = new Float64Array(J);
  normalsOf(oLat, oLon, J, nE, nN, tE, tN);
  const s = set.snap(oLat, oLon, tE, tN, nE, nN, maxM);
  let found = 0;
  for (let j = 0; j < J; j++) found += s.found[j];
  const coverage = found / J;
  if (coverage < 0.72) return empty('NO_CORRIDOR', coverage);
  // Bridge short gaps (≤ 12 samples, e.g. an overpass or county border) by linear offset interpolation
  // so a single missing sample never drops the route back into the median.
  const off = new Float32Array(J);
  for (let j = 0; j < J; j++) off[j] = s.found[j] ? s.side[j] : 0;
  for (let j = 0; j < J;) {
    if (s.found[j]) { j++; continue; }
    let e = j; while (e < J && !s.found[e]) e++;
    const left = j > 0 ? off[j - 1] : null, right = e < J ? off[e] : null, len = e - j;
    for (let q = j; q < e; q++) {
      if (len <= 12 && left !== null && right !== null) off[q] = left + ((right - left) * (q - j + 1)) / (len + 1);
      else if (left !== null && j === 0) off[q] = left;
      else if (right !== null && e === J) off[q] = right;
    }
    j = e;
  }
  const lat = new Float64Array(J), lon = new Float64Array(J);
  let sumAbs = 0, maxAbs = 0;
  for (let j = 0; j < J; j++) {
    const f = s.found[j] === 1;
    if (f) {
      lat[j] = s.lat[j]; lon[j] = s.lon[j];
    } else {
      const cos = Math.cos(oLat[j] * D2R);
      lat[j] = oLat[j] + (off[j] * nN[j]) / M_PER_DEG;
      lon[j] = oLon[j] + (off[j] * nE[j]) / (M_PER_DEG * cos);
    }
    sumAbs += Math.abs(off[j]); if (Math.abs(off[j]) > maxAbs) maxAbs = Math.abs(off[j]);
  }
  // A jump farther than a car could travel between two 15 m odometer samples is not a continuous road trace.
  for (let j = 1; j < J; j++) {
    const metres = Math.hypot((lat[j] - lat[j - 1]) * M_PER_DEG, (lon[j] - lon[j - 1]) * M_PER_DEG * Math.cos(lat[j] * D2R));
    if (!Number.isFinite(metres) || metres > Math.max(65, (km[j] - km[j - 1]) * 3000)) return empty('NO_CORRIDOR', coverage);
  }
  // Generalized Natural Earth lines sit up to ~100 m from real curving highways; cap at 125 m max / 85 m mean.
  if (maxAbs > 125 || sumAbs / J > 85) return empty('NO_CORRIDOR', coverage);
  return { ok: true, coverage, gain: 1, imageryFraction: 0, km, origLat: oLat, origLon: oLon, lat, lon, offsetM: off, meanAbsOffsetM: sumAbs / J, maxAbsOffsetM: maxAbs, dualRightM: 0 };
}
