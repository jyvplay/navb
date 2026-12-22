/** World-anchored, crack-stitched DEM clipmaps with GPU-resident relief (session 6).
 *
 * Static per lattice/data revision: absolute Mercator lattice positions, measured source heights,
 * parent (coarse) heights, arrival-morph start values/times. Per frame the vertex shader (or the
 * identical CPU function below for the Canvas fallback and road/building grounding) applies:
 *   1. continuous camera-distance boundary morph fine→coarse (no pop when a window shifts);
 *   2. 0.45 s arrival morph when a better DEM tile lands (a swell, never a cliff);
 *   3. the shared display relief (datum, exaggeration, curvature, foreground blend, taper, grade cap).
 * The CPU therefore does NOT touch 30k+ vertices every frame; at Mach 1 it rebuilds only when the fine
 * lattice shifts (~every 60 m) or a DEM tile arrives, reusing cached height patches.
 * Missing DEM is never invented: unavailable vertices drop their quads.
 */
import { sampleTerrainSourceUv, getTerrainDataSeq, terrainArrivalsSince, requestTerrainTile } from './terrainTiles';
import { computeDisplayReliefM, type GroundFrame } from './groundFrame';
import { EARTH_CIRCUMFERENCE_M, mercatorDegrees } from './projection3d';
import { getMemoryBudgetProfile } from './memoryGovernor';

export interface WorldTerrainCamera {
  lat: number; lon: number; cosLat: number; mercatorY?: number;
  sinYaw: number; cosYaw: number; camBackM: number; camHeightM: number;
  w: number; focal: number;
}
/** Deterministic tests inject a sampler; production uses measured Terrarium tiles. */
export type HeightSampler = (z: number, u: number, v: number) => number | null;

/** Interleaved vertex: e, n, hFine, hCoarse, prevFine, arriveFine, prevCoarse, arriveCoarse, latX, latY, z */
export const TERRAIN_FLOATS = 11;
export const MORPH_SECONDS = 3;
/** Every clipmap level samples the DEM this many zooms FINER than its own lattice (capped at z12; 0 for injected test
 *  samplers). Before this, a level read its own zoom, so the z10 and z11 rings (and the z9/z10 rings on a watch) drew
 *  two genuinely different surfaces — Terrarium's low zooms are smoothed — and the camera-distance blend slid every
 *  vertex between them as the car drove: a fixed hillside 1.5–2.5 miles ahead rose and fell by 3–13 m (measured by
 *  scripts/test-terrain-drift.ts on real tiles). With finer sampling neighbouring rings read the same data, so the
 *  blend only bridges lattice spacing. The tile cost is bounded: each level needs ~2×2 tiles at its sample zoom. */
export function terrainSampleBias(_lowRam: boolean): number { return 3; }
/** Width (cells) of the camera-relative fine→coarse blend at each clipmap rim. 12 (was 8): the same height
 *  difference is spread over 50% more ground, so the blend front passing a hillside is less visible. Must match
 *  the vertex shader in ground3dWebGL.ts. */
export const CLIPMAP_MORPH_CELLS = 12;
/** Blend width actually used: never more than half the half-window, or a small (watch) window has no stable
 *  interior and every vertex is permanently mid-blend. Must match `min(12.0, uTerrain.y * 0.5)` in ground3dWebGL.ts. */
export const morphCellsFor = (half: number) => Math.min(CLIPMAP_MORPH_CELLS, half * 0.5);
const PATCH = 8, STRIDE = PATCH + 1, MAX_CELLS = 64, MAX_LEVELS = 9;
const MAX_VERTS = MAX_LEVELS * (MAX_CELLS + 1) ** 2;
const vbuf = new Float32Array(MAX_VERTS * TERRAIN_FLOATS);
const ibuf = new Uint16Array(MAX_LEVELS * MAX_CELLS * MAX_CELLS * 6);
const valid = new Uint8Array(MAX_VERTS);
const evalVerts = new Float32Array(MAX_VERTS * 3);
const T0 = typeof performance !== 'undefined' ? performance.now() : 0;
/** Shared seconds clock for arrival morphs (shader uniform and CPU evaluation). */
let clockOverride: (() => number) | null = null;
/** Deterministic simulations only (Mach-1 regression). Never used by production code. */
export function setTerrainClockForTest(fn: (() => number) | null): void { clockOverride = fn; }
export function terrainClock(): number { return clockOverride ? clockOverride() : (performance.now() - T0) / 1000; }
const smooth = (x: number) => { const t = x < 0 ? 0 : x > 1 ? 1 : x; return t * t * (3 - 2 * t); };
export function morphed(prev: number, target: number, arrive: number, t: number): number {
  return prev + (target - prev) * smooth((t - arrive) / MORPH_SECONDS);
}

interface Patch { z: number; px: number; py: number; values: Float64Array; prev: Float32Array; arrive: Float32Array; seq: number }
const patches = new Map<number, Patch>();
const keyOf = (z: number, px: number, py: number) => (z * 262144 + (px & 262143)) * 262144 + (py & 262143);
let hits = 0, misses = 0;
interface Ctx { seq: number; sampler: HeightSampler; logged: boolean; t: number; bias: number }
let patchBias = -1;
const sampleZoom = (z: number, c: Ctx) => Math.min(12, z + c.bias);

function refreshPatch(p: Patch, c: Ctx): void {
  if (p.seq === c.seq) return;
  let affected = true;
  if (c.logged) {
    const events = terrainArrivalsSince(p.seq);
    if (events) {
      affected = false;
      const n = 2 ** p.z * 256;
      const u0 = (p.px * PATCH - 1) / n, u1 = (p.px * PATCH + PATCH + 1) / n;
      const v0 = (p.py * PATCH - 1) / n, v1 = (p.py * PATCH + PATCH + 1) / n;
      for (const e of events) {
        if (e.z > sampleZoom(p.z, c)) continue; // the sampler never reads finer than the biased zoom
        const s = 2 ** e.z;
        if (e.x / s <= u1 && (e.x + 1) / s >= u0 && e.y / s <= v1 && (e.y + 1) / s >= v0) { affected = true; break; }
      }
    }
  }
  p.seq = c.seq;
  if (!affected) return;
  const n = 2 ** p.z * 256;
  for (let i = 0; i < STRIDE * STRIDE; i++) {
    const old = p.values[i];
    if (Number.isNaN(old)) continue; // never sampled yet: lazily sampled on demand
    const v = sampleConsistentDem(c, p.z, (p.px * PATCH + (i % STRIDE)) / n, (p.py * PATCH + Math.floor(i / STRIDE)) / n);
    misses++;
    const next = v === null || !Number.isFinite(v) ? Infinity : v;
    if (Number.isFinite(old) && Number.isFinite(next)) {
      if (Math.abs(next - old) > 0.01) { p.prev[i] = morphed(p.prev[i], old, p.arrive[i], c.t); p.arrive[i] = c.t; }
    } else { p.prev[i] = next; p.arrive[i] = -1e6; }
    p.values[i] = next;
  }
}

/** World-fixed 9-tap Gaussian DEM filter for z >= 9 (all rings within ~15 km sample the identical function of (u,v),
 *  eliminating inter-ring surface disagreement while preserving near-field accuracy within ~1.8 m). */
function sampleConsistentDem(c: Ctx, z: number, u: number, v: number): number | null {
  const zs = sampleZoom(z, c);
  if (!c.logged || z < 9) return c.sampler(zs, u, v);
  const step = 1 / ((1 << 11) * 256); // fixed world scale (~58 m), independent of z
  const w = [1, 2, 1, 2, 4, 2, 1, 2, 1];
  const d = [-1, 0, 1];
  let sum = 0, wt = 0, k = 0;
  for (const dy of d) for (const dx of d) {
    const wg = w[k++];
    const h = c.sampler(zs, u + dx * step, v + dy * step);
    if (h !== null && Number.isFinite(h)) { sum += h * wg; wt += wg; }
  }
  return wt > 0 ? sum / wt : c.sampler(zs, u, v);
}

let sP: Patch, sI = 0;
function sampleAt(z: number, gx: number, gy: number, c: Ctx): void {
  const px = Math.floor(gx / PATCH), py = Math.floor(gy / PATCH), k = keyOf(z, px, py);
  let p = patches.get(k);
  if (!p) {
    p = { z, px, py, values: new Float64Array(STRIDE * STRIDE).fill(NaN), prev: new Float32Array(STRIDE * STRIDE), arrive: new Float32Array(STRIDE * STRIDE).fill(-1e6), seq: c.seq };
    patches.set(k, p);
  } else refreshPatch(p, c);
  const i = (gy - py * PATCH) * STRIDE + (gx - px * PATCH);
  if (Number.isNaN(p.values[i])) {
    const n = 2 ** z * 256, v = sampleConsistentDem(c, z, gx / n, gy / n);
    const val = v === null || !Number.isFinite(v) ? Infinity : v;
    p.values[i] = val; p.prev[i] = val; p.arrive[i] = -1e6; misses++;
  } else hits++;
  sP = p; sI = i;
}

export interface PreparedTerrain {
  key: string; originU: number; originV: number; metres: number; cells: number; half: number; minZ: number; farM: number;
  vertCount: number; indexCount: number; buildMs: number; sampleHits: number; sampleMisses: number; rebuilt: boolean;
  vertices: Float32Array; indices: Uint16Array; levels: number; ox: number[]; oy: number[]; bias: number;
  seq: number; mode: 'dem' | 'test'; levelsRewritten: number;
}
let prepared: PreparedTerrain | null = null;

export function terrainMinZoom(cosLat: number, farM: number, cells = 64): number {
  return Math.max(4, Math.min(11, Math.floor(Math.log2(EARTH_CIRCUMFERENCE_M * cosLat * (cells / 2) / (256 * farM * 1.15)))));
}

/** Rebuilds static clipmap buffers only when a lattice window shifts or DEM data changes. */
export function prepareWorldTerrain(
  cam: WorldTerrainCamera, lowRam: boolean, farM: number, gridCells?: 16 | 32 | 64,
  sampler: HeightSampler = sampleTerrainSourceUv, revision?: number,
): PreparedTerrain {
  // vbuf is statically allocated for MAX_CELLS = 64; using 64 on compact profiles costs 0 extra bytes of heap
  // and keeps the 1.5–2.5 mile ring radius identical to desktop.
  const cells = gridCells ?? 64, cols = cells + 1, half = cells / 2;
  const u = (cam.lon + 180) / 360, v = 0.5 - (cam.mercatorY ?? mercatorDegrees(cam.lat)) / 360;
  const logged = sampler === sampleTerrainSourceUv;
  const bias = logged ? terrainSampleBias(lowRam) : 0;
  if (bias !== patchBias) { patches.clear(); patchBias = bias; prepared = null; }
  const seq = revision ?? getTerrainDataSeq();
  const minZ = terrainMinZoom(cam.cosLat, farM, cells);
  const ox: number[] = [], oy: number[] = [];
  // Step lattice windows every 4 cells (still even, so coarse holes align) so each ring stays locked 2x longer and rebuilds 2x less often.
  for (let z = minZ; z <= 12; z++) { const n = 2 ** z * 256; ox.push(Math.floor(u * n / 2) * 2 - half); oy.push(Math.floor(v * n / 2) * 2 - half); }
  const key = `${cells}|${minZ}|${bias}|${seq}|${logged ? 'dem' : 'test'}|${farM}|${ox.join(',')}|${oy.join(',')}`;
  if (prepared && prepared.key === key) { prepared.rebuilt = false; prepared.buildMs = 0; prepared.sampleHits = 0; prepared.sampleMisses = 0; return prepared; }
  const start = performance.now(); hits = 0; misses = 0;
  const c: Ctx = { seq, sampler, logged, t: terrainClock(), bias };
  const F = TERRAIN_FLOATS;
  // Keep the buffer origin while the camera stays within 4 km so unchanged levels need no rewrite;
  // only levels whose window shifted, or whose area received/evicted DEM, are rewritten (incremental).
  const p0 = prepared;
  const sameLayout = p0 && p0.cells === cells && p0.minZ === minZ && p0.farM === farM && p0.mode === (logged ? 'dem' : 'test')
    && Math.hypot((u - p0.originU) * p0.metres, (v - p0.originV) * p0.metres) < 4000;
  const originU = sameLayout ? p0!.originU : u, originV = sameLayout ? p0!.originV : v;
  const metres = sameLayout ? p0!.metres : EARTH_CIRCUMFERENCE_M * cam.cosLat;
  const events = sameLayout && logged && p0!.seq !== seq ? terrainArrivalsSince(p0!.seq) : null;
  let rewritten = 0;
  for (let li = 0; li <= 12 - minZ; li++) {
    const z = minZ + li, n = 2 ** z * 256, base = (12 - z) * cols * cols, lox = ox[li], loy = oy[li];
    if (sameLayout && p0!.ox[li] === lox && p0!.oy[li] === loy) {
      let touched = p0!.seq !== seq && (!logged || !events);
      if (!touched && events) {
        const u0 = (lox - 2) / n, u1 = (lox + cells + 2) / n, v0 = (loy - 2) / n, v1 = (loy + cells + 2) / n;
        for (const e of events) { if (e.z > Math.min(12, z + bias)) continue; const s2 = 2 ** e.z; if (e.x / s2 <= u1 && (e.x + 1) / s2 >= u0 && e.y / s2 <= v1 && (e.y + 1) / s2 >= v0) { touched = true; break; } }
      }
      if (!touched) continue;
    }
    rewritten++;
    for (let y = 0; y <= cells; y++) for (let x = 0; x <= cells; x++) {
      const gx = lox + x, gy = loy + y, vi = base + y * cols + x, o = vi * F;
      sampleAt(z, gx, gy, c);
      let hF = sP.values[sI], pF = sP.prev[sI];
      const aF = sP.arrive[sI];
      let hC = hF, pC = pF, aC = aF;
      if (z > minZ && Math.max(Math.abs(x - half), Math.abs(y - half)) >= half - 3 - morphCellsFor(half) && Number.isFinite(hF)) {
        const cx = Math.floor(gx / 2), cy = Math.floor(gy / 2), fx = gx / 2 - cx, fy = gy / 2 - cy;
        let sv = 0, sp = 0, sa = -1e6, ok = true;
        // Exact coarse TRIANGLE plane (diagonal a→d, as drawn), not bilinear: otherwise a window shift
        // swaps a bilinear surface for the triangulated one — a multi-metre pop on steep terrain.
        const tri = fx >= fy ? [[0, 0, 1 - fx], [1, 0, fx - fy], [1, 1, fy]] : [[0, 0, 1 - fy], [0, 1, fy - fx], [1, 1, fx]];
        for (const [dx, dy, wgt] of tri) {
          if (wgt === 0) continue;
          sampleAt(z - 1, cx + dx, cy + dy, c);
          const pv = sP.values[sI];
          if (!Number.isFinite(pv)) { ok = false; break; }
          sv += pv * wgt; sp += sP.prev[sI] * wgt; sa = Math.max(sa, sP.arrive[sI]);
        }
        if (ok) { hC = sv; pC = sp; aC = sa; }
      }
      const finite = Number.isFinite(hF);
      valid[vi] = finite ? 1 : 0;
      vbuf[o] = (gx / n - originU) * metres; vbuf[o + 1] = (originV - gy / n) * metres;
      vbuf[o + 2] = finite ? hF : 0; vbuf[o + 3] = finite ? hC : 0;
      vbuf[o + 4] = finite ? pF : 0; vbuf[o + 5] = aF;
      vbuf[o + 6] = finite ? pC : 0; vbuf[o + 7] = aC;
      vbuf[o + 8] = gx - originU * n; vbuf[o + 9] = gy - originV * n; vbuf[o + 10] = z;
    }
  }
  let ic = 0;
  let hole: { x0: number; y0: number; x1: number; y1: number } | null = null;
  for (let z = 12; z >= minZ; z--) {
    const li = z - minZ, base = (12 - z) * cols * cols;
    for (let y = 0; y < cells; y++) for (let x = 0; x < cells; x++) {
      const gx = ox[li] + x, gy = oy[li] + y;
      if (hole && gx >= hole.x0 && gy >= hole.y0 && gx + 1 <= hole.x1 && gy + 1 <= hole.y1) continue;
      const a = base + y * cols + x, b = a + 1, cc = a + cols, d = cc + 1;
      if (!(valid[a] && valid[b] && valid[cc] && valid[d])) continue;
      ibuf[ic++] = a; ibuf[ic++] = b; ibuf[ic++] = d;
      ibuf[ic++] = a; ibuf[ic++] = d; ibuf[ic++] = cc;
    }
    hole = { x0: ox[li] / 2, y0: oy[li] / 2, x1: (ox[li] + cells) / 2, y1: (oy[li] + cells) / 2 };
  }
  const cap = lowRam ? 768 : getMemoryBudgetProfile(false) === 'ULTRA_512M' ? 8192 : 3072;
  while (patches.size > cap) patches.delete(patches.keys().next().value!);
  prepared = { key, originU, originV, metres, cells, half, minZ, farM, vertCount: (13 - minZ) * cols * cols, indexCount: ic,
    buildMs: performance.now() - start, sampleHits: hits, sampleMisses: misses, rebuilt: true, vertices: vbuf, indices: ibuf,
    levels: 13 - minZ, ox, oy, bias, seq, mode: logged ? 'dem' : 'test', levelsRewritten: rewritten };
  return prepared;
}

function camDelta(p: PreparedTerrain, lat: number, lon: number, mercatorY?: number) {
  const du = (lon + 180) / 360 - p.originU, dv = 0.5 - (mercatorY ?? mercatorDegrees(lat)) / 360 - p.originV;
  return { du, dv, camE: du * p.metres, camN: -dv * p.metres };
}
/** Uniforms for the GPU vertex shader: (du, dv, camE, camN) relative to the static buffer origin. */
export function terrainCameraUniform(p: PreparedTerrain, cam: WorldTerrainCamera): [number, number, number, number] {
  const d = camDelta(p, cam.lat, cam.lon, cam.mercatorY);
  return [d.du, d.dv, d.camE, d.camN];
}

/** Displayed absolute height at a vertex (morphs applied) — CPU twin of the shader. */
function vertexHeight(p: PreparedTerrain, vi: number, du: number, dv: number, t: number): number {
  const o = vi * TERRAIN_FLOATS, n = 2 ** vbuf[o + 10] * 256;
  const cheb = Math.max(Math.abs(vbuf[o + 8] - du * n), Math.abs(vbuf[o + 9] - dv * n));
  const w = smooth((p.half - 2 - cheb) / morphCellsFor(p.half));
  const hF = morphed(vbuf[o + 4], vbuf[o + 2], vbuf[o + 5], t), hC = morphed(vbuf[o + 6], vbuf[o + 3], vbuf[o + 7], t);
  return hC + (hF - hC) * w;
}

function locate(p: PreparedTerrain, u: number, v: number): { a: number; b: number; c: number; d: number; fx: number; fy: number } | null | undefined {
  const cols = p.cells + 1;
  for (let z = 12; z >= p.minZ; z--) {
    const li = z - p.minZ, n = 2 ** z * 256, xx = u * n - p.ox[li], yy = v * n - p.oy[li], x = Math.floor(xx), y = Math.floor(yy);
    if (x < 0 || y < 0 || x >= p.cells || y >= p.cells) continue;
    const base = (12 - z) * cols * cols, a = base + y * cols + x, b = a + 1, c = a + cols, d = c + 1;
    if (!(valid[a] && valid[b] && valid[c] && valid[d])) return null;
    return { a, b, c, d, fx: xx - x, fy: yy - y };
  }
  return undefined;
}

let meshEpoch = 0;
const memo = { frame: null as GroundFrame | null, e: NaN, n: NaN, t: NaN, p: null as unknown, buf: null as unknown, epoch: -1, gen: 1, rel: new Float64Array(0), stamp: new Uint32Array(0) };
/** Bump whenever prepared vertex data is rewritten in place (invalidates the relief memo). */
export function bumpTerrainMeshEpoch(): void { meshEpoch++; }

/** Relief of the exact displayed triangle at camera-relative east/north.
 * undefined = no prepared clipmap covers this camera; null = genuinely unavailable DEM here. */
export function renderedGroundReliefAt(camLat: number, camLon: number, frame: GroundFrame, east: number, north: number): number | null | undefined {
  const p = prepared;
  if (!p || !frame.active) return undefined;
  const d = camDelta(p, camLat, camLon);
  if (Math.hypot(d.camE, d.camN) > 6000) return undefined;
  const cell = locate(p, p.originU + (d.camE + east) / p.metres, p.originV - (d.camN + north) / p.metres);
  if (!cell) return cell;
  const t = terrainClock();
  // Session 9: per-paint memo of each corner's displayed relief. Road/route/radar drawing calls this
  // thousands of times per frame and neighbouring samples share triangle corners; profiling at 1,000 mph
  // showed this path as the top JS cost. Values are identical; the memo resets whenever the frame
  // object, camera offset, terrain clock or prepared mesh changes.
  if (frame !== memo.frame || d.camE !== memo.e || d.camN !== memo.n || t !== memo.t || p !== memo.p || vbuf !== memo.buf || meshEpoch !== memo.epoch) {
    memo.frame = frame; memo.e = d.camE; memo.n = d.camN; memo.t = t; memo.p = p; memo.buf = vbuf; memo.epoch = meshEpoch;
    if (++memo.gen > 0x7ffffff0) { memo.stamp.fill(0); memo.gen = 1; }
  }
  const nv = Math.floor(vbuf.length / TERRAIN_FLOATS);
  if (memo.rel.length < nv) { memo.rel = new Float64Array(nv); memo.stamp = new Uint32Array(nv); }
  const rel = (vi: number) => {
    if (memo.stamp[vi] === memo.gen) return memo.rel[vi];
    const o = vi * TERRAIN_FLOATS;
    const v = computeDisplayReliefM(frame, Math.hypot(vbuf[o] - d.camE, vbuf[o + 1] - d.camN), vertexHeight(p, vi, d.du, d.dv, t), p.farM);
    memo.rel[vi] = v; memo.stamp[vi] = memo.gen;
    return v;
  };
  const { a, b, c, d: dd, fx, fy } = cell;
  return fx >= fy ? rel(a) * (1 - fx) + rel(b) * (fx - fy) + rel(dd) * fy : rel(a) * (1 - fy) + rel(dd) * fx + rel(c) * (fy - fx);
}

/** Absolute displayed DEM height (before display relief) at lat/lon; used to seat GPU buildings. */
export function renderedGroundHeightAt(camLat: number, camLon: number, lat: number, lon: number): number | null {
  const p = prepared;
  if (!p) return null;
  const d = camDelta(p, camLat, camLon);
  const cell = locate(p, (lon + 180) / 360, 0.5 - mercatorDegrees(lat) / 360);
  if (!cell) return null;
  const t = terrainClock(), h = (vi: number) => vertexHeight(p, vi, d.du, d.dv, t);
  const { a, b, c, d: dd, fx, fy } = cell;
  return fx >= fy ? h(a) * (1 - fx) + h(b) * (fx - fy) + h(dd) * fy : h(a) * (1 - fy) + h(dd) * fx + h(c) * (fy - fx);
}

const scratch = { vertices: evalVerts, indices: ibuf, vertCount: 0, indexCount: 0, triCount: 0, reliefSpanM: 0,
  buildMs: 0, sampleHits: 0, sampleMisses: 0, cacheBytes: 0, levels: 0 };
/** CPU evaluation (Canvas fallback + tests): camera-relative east, north, displayed relief per vertex. */
export function buildWorldTerrainMesh(
  cam: WorldTerrainCamera, ground: GroundFrame, lowRam: boolean, farM: number,
  sampler: HeightSampler = sampleTerrainSourceUv, revision?: number, gridCells?: 16 | 32 | 64,
): typeof scratch {
  const p = prepareWorldTerrain(cam, lowRam, farM, gridCells, sampler, revision);
  const d = camDelta(p, cam.lat, cam.lon, cam.mercatorY), t = terrainClock();
  let min = Infinity, max = -Infinity;
  for (let vi = 0; vi < p.vertCount; vi++) {
    const o = vi * TERRAIN_FLOATS, e = vbuf[o] - d.camE, n = vbuf[o + 1] - d.camN;
    const r = valid[vi] ? computeDisplayReliefM(ground, Math.hypot(e, n), vertexHeight(p, vi, d.du, d.dv, t), farM) : 0;
    evalVerts[vi * 3] = e; evalVerts[vi * 3 + 1] = n; evalVerts[vi * 3 + 2] = r;
    if (valid[vi]) { if (r < min) min = r; if (r > max) max = r; }
  }
  Object.assign(scratch, { vertCount: p.vertCount, indexCount: p.indexCount, triCount: p.indexCount / 3,
    reliefSpanM: max === -Infinity ? 0 : max - min, buildMs: p.buildMs, sampleHits: p.sampleHits, sampleMisses: p.sampleMisses,
    cacheBytes: worldTerrainCacheBytes(), levels: p.levels });
  return scratch;
}

export function resetWorldTerrainCache(): void { patches.clear(); prepared = null; }
export function worldTerrainCacheBytes(): number { return patches.size * (STRIDE * STRIDE * 16 + 96) + (prepared ? prepared.vertCount * TERRAIN_FLOATS * 4 : 0); }

// ---------------------------------------------------------------------------------------------
// Predictive clipmap DEM prefetch: request exactly the tiles each level window will need along the
// route/heading for the next 0–45 s, coarse levels first. At Mach 1 a z12 tile (~7 km) lasts ~20 s,
// so data is resident well before the camera arrives; requests are deduplicated and concurrency-capped.
// ---------------------------------------------------------------------------------------------
let inflight = 0;
const queued = new Map<string, [number, number, number]>();
const M_PER_DEG = 111_320;
function pump(limit: number) {
  while (inflight < limit && queued.size) {
    const [k, job] = queued.entries().next().value as [string, [number, number, number]];
    queued.delete(k); inflight++;
    void requestTerrainTile(job[0], job[1], job[2]).finally(() => { inflight--; pump(limit); });
  }
}
export function prefetchTerrainAhead(
  lat: number, lon: number, headingDeg: number, speedMps: number, farM: number, lowRam: boolean,
  route?: { polyline: ArrayLike<number>; pointCount: number } | null, progressKm = 0,
): number {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || (typeof document !== 'undefined' && document.hidden)) return 0;
  const cosLat = Math.max(0.07, Math.cos(lat * Math.PI / 180));
  const cells = lowRam ? 48 : 64, half = cells / 2, minZ = terrainMinZoom(cosLat, farM, cells);
  const points: Array<[number, number]> = [];
  for (const sec of [0, 3, 8, 15, 30, 45, 75]) {
    const aheadM = Math.max(0, speedMps) * sec;
    if (sec > 0 && aheadM < 150) continue;
    if (route && route.pointCount > 1) {
      const p = route.polyline, target = progressKm + aheadM / 1000, last = route.pointCount - 1;
      let lo = 0, hi = last;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (p[mid * 4 + 3] <= target) lo = mid; else hi = mid; }
      const d0 = p[lo * 4 + 3], d1 = p[hi * 4 + 3], f = d1 > d0 ? Math.max(0, Math.min(1, (target - d0) / (d1 - d0))) : 0;
      points.push([p[lo * 4] + (p[hi * 4] - p[lo * 4]) * f, p[lo * 4 + 1] + (p[hi * 4 + 1] - p[lo * 4 + 1]) * f]);
    } else {
      const r = headingDeg * Math.PI / 180;
      points.push([lat + Math.cos(r) * aheadM / M_PER_DEG, lon + Math.sin(r) * aheadM / (M_PER_DEG * cosLat)]);
    }
  }
  let added = 0;
  const bias = terrainSampleBias(lowRam);
  for (let z = Math.max(4, minZ - 1); z <= 12; z++) { // coarse first: horizon ridges before near detail
    // Level z reads the DEM at zoom zs; its window of `half` lattice cells spans half·2^(zs−z) pixels of that zoom.
    const zs = Math.min(12, z + bias), n = 2 ** zs * 256, reach = (half + 4) * 2 ** (zs - z);
    for (const [la, lo] of points) {
      const u = (lo + 180) / 360, v = 0.5 - mercatorDegrees(la) / 360;
      const x0 = Math.floor((u * n - reach) / 256), x1 = Math.floor((u * n + reach) / 256);
      const y0 = Math.floor((v * n - reach) / 256), y1 = Math.floor((v * n + reach) / 256);
      for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) {
        const k = `${zs}/${tx}/${ty}`;
        if (!queued.has(k)) { queued.set(k, [zs, tx, ty]); added++; }
      }
    }
  }
  while (queued.size > 160) queued.delete(queued.keys().next().value!);
  pump(lowRam ? 4 : getMemoryBudgetProfile(false) === 'ULTRA_512M' ? 8 : 6);
  return added;
}
