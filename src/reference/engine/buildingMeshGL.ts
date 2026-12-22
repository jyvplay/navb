/** Static GPU building geometry for mapped footprints (session 6).
 * Per-footprint geometry (roof triangulation, walls, outline, sun shading) is cached once per source object.
 * Assembly copies cached arrays into one interleaved buffer around an origin; per-frame cost is uniforms only.
 * Heights keep their source semantics: recorded/levels/estimate/type default come from buildingDisplayHeight.
 * No residences are generated: only supplied mapped polygons are drawn.
 */
import { BUILDING_FLOATS } from './ground3dWebGL';
import { cachedRealElevation } from './terrainTiles';
import type { DecodedBuilding } from './advosmSectorEngine';

export interface GLBuildingSource { building: DecodedBuilding; points: ArrayLike<number> }
export interface GLBuildingStyle { rgb: [number, number, number]; alpha: number; key: string; height: number; base: number }
const K = 111_319.49;
interface Local {
  key: string; tri: Float32Array; line: Float32Array; // local vertices: le, ln, ringIndex, hAdd, r, g, b, a
  ring: Float64Array; large: boolean; cLat: number; cLon: number;
}
const cache = new WeakMap<object, Local>();
const SUN_E = -0.56, SUN_N = 0.83;

/** Ear clipping for simple polygons (typical houses: 4–12 vertices). Fan fallback for degenerate rings. */
export function triangulateRing(xs: ArrayLike<number>, ys: ArrayLike<number>): number[] {
  const n = xs.length, out: number[] = [];
  if (n < 3) return out;
  let area = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) area += xs[j] * ys[i] - xs[i] * ys[j];
  const V = Array.from({ length: n }, (_, i) => (area > 0 ? i : n - 1 - i));
  const inside = (px: number, py: number, a: number, b: number, c: number) => {
    const d1 = (px - xs[b]) * (ys[a] - ys[b]) - (xs[a] - xs[b]) * (py - ys[b]);
    const d2 = (px - xs[c]) * (ys[b] - ys[c]) - (xs[b] - xs[c]) * (py - ys[c]);
    const d3 = (px - xs[a]) * (ys[c] - ys[a]) - (xs[c] - xs[a]) * (py - ys[a]);
    return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
  };
  let guard = n * n + 8;
  while (V.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < V.length; i++) {
      const a = V[(i + V.length - 1) % V.length], b = V[i], c = V[(i + 1) % V.length];
      const cross = (xs[b] - xs[a]) * (ys[c] - ys[a]) - (ys[b] - ys[a]) * (xs[c] - xs[a]);
      if (cross <= 1e-12) continue;
      let ear = true;
      for (const p of V) if (p !== a && p !== b && p !== c && inside(xs[p], ys[p], a, b, c)) { ear = false; break; }
      if (!ear) continue;
      out.push(a, b, c); V.splice(i, 1); clipped = true; break;
    }
    if (!clipped) break;
  }
  if (V.length === 3) out.push(V[0], V[1], V[2]);
  else if (V.length > 3) for (let i = 1; i < V.length - 1; i++) out.push(V[0], V[i], V[i + 1]); // degenerate fallback
  return out;
}

function buildLocal(src: GLBuildingSource, style: GLBuildingStyle): Local | null {
  const b = src.building, pts = src.points;
  let count = b.ptCount;
  const lat0 = pts[b.startVert * 2], lon0 = pts[b.startVert * 2 + 1];
  if (count > 3 && pts[(b.startVert + count - 1) * 2] === lat0 && pts[(b.startVert + count - 1) * 2 + 1] === lon0) count--; // closing duplicate
  if (count < 3) return null;
  const cos = Math.cos(b.cLat * Math.PI / 180), xs = new Float64Array(count), ys = new Float64Array(count), ring = new Float64Array(count * 2);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, area = 0;
  for (let i = 0; i < count; i++) {
    const la = pts[(b.startVert + i) * 2], lo = pts[(b.startVert + i) * 2 + 1];
    ring[i * 2] = la; ring[i * 2 + 1] = lo;
    xs[i] = (lo - b.cLon) * K * cos; ys[i] = (la - b.cLat) * K;
    minX = Math.min(minX, xs[i]); maxX = Math.max(maxX, xs[i]); minY = Math.min(minY, ys[i]); maxY = Math.max(maxY, ys[i]);
  }
  for (let i = 0, j = count - 1; i < count; j = i++) area += xs[j] * ys[i] - xs[i] * ys[j];
  const ccw = area > 0, top = style.height, bottom = style.base > 0 ? style.base : -6; // 6 m depth-hidden skirt: LOD/morph differences never open a gap
  const [r, g, bl] = style.rgb, A = style.alpha;
  const tri: number[] = [], line: number[] = [];
  const push = (arr: number[], i: number, h: number, f: number, a = A) => arr.push(xs[i], ys[i], i, h, Math.min(1, r * f / 255), Math.min(1, g * f / 255), Math.min(1, bl * f / 255), a);
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count, de = xs[j] - xs[i], dn = ys[j] - ys[i], len = Math.hypot(de, dn);
    if (len < 1e-6) continue;
    const ne = (ccw ? dn : -dn) / len, nn = (ccw ? -de : de) / len;
    const f = 0.44 + 0.52 * Math.max(0, Math.min(1, 0.5 + 0.5 * (ne * SUN_E + nn * SUN_N)));
    push(tri, i, bottom, f); push(tri, j, bottom, f); push(tri, j, top, f);
    push(tri, i, bottom, f); push(tri, j, top, f); push(tri, i, top, f);
    push(line, i, top, 0.5, Math.min(1, A + 0.15)); push(line, j, top, 0.5, Math.min(1, A + 0.15));
    if (count <= 12) { push(line, i, Math.max(bottom, 0), 0.5, Math.min(1, A + 0.15)); push(line, i, top, 0.5, Math.min(1, A + 0.15)); }
  }
  for (const i of triangulateRing(xs, ys)) push(tri, i, top, 1.08);
  return { key: style.key, tri: Float32Array.from(tri), line: Float32Array.from(line), ring,
    large: Math.max(maxX - minX, maxY - minY) >= 60, cLat: b.cLat, cLon: b.cLon };
}

export interface AssembledBuildings { verts: Float32Array; triVerts: number; lineVerts: number; count: number; originLat: number; originLon: number; version: number }
let out = new Float32Array(1 << 15), version = 0;
/** Bases that had no resident DEM at the last assembly (they sit on fallback datum until DEM arrives). */
export let lastMissingBases = 0;
/** Stable true-DEM base height: independent of camera position, clipmap LOD choice and the morph clock,
 * so a building never drifts and snaps between rebuilds. The shader applies the same per-frame reliefAt
 * transform as the terrain mesh. */
function stableBase(lat: number, lon: number): number | null { return cachedRealElevation(lat, lon); }
/** Select nearest `cap` sources within `radiusM`, seat each on the displayed terrain, write one GPU buffer. */
export function assembleBuildingsGL(
  sources: GLBuildingSource[], camLat: number, camLon: number, radiusM: number, cap: number,
  styleOf: (b: DecodedBuilding) => GLBuildingStyle, fallbackBase: number, maxBufferBytes = 4 * 1024 * 1024,
): AssembledBuildings {
  const cosO = Math.cos(camLat * Math.PI / 180), r2 = radiusM * radiusM;
  const picked: Array<{ s: GLBuildingSource; d2: number }> = [];
  for (const s of sources) {
    const e = (s.building.cLon - camLon) * K * cosO, n = (s.building.cLat - camLat) * K, d2 = e * e + n * n;
    if (d2 <= r2) picked.push({ s, d2 });
  }
  picked.sort((a, b) => a.d2 - b.d2);
  if (picked.length > cap) picked.length = cap;
  const locals: Local[] = [];
  let triFloats = 0, lineFloats = 0;
  const maxFloats = Math.floor(maxBufferBytes / 4);
  for (const { s } of picked) {
    const style = styleOf(s.building);
    let local = cache.get(s.building);
    if (!local || local.key !== style.key) { const built = buildLocal(s, style); if (!built) continue; local = built; cache.set(s.building, local); }
    if ((triFloats + lineFloats + local.tri.length + local.line.length) / 8 * BUILDING_FLOATS > maxFloats) break;
    locals.push(local); triFloats += local.tri.length; lineFloats += local.line.length;
  }
  const need = (triFloats + lineFloats) / 8 * BUILDING_FLOATS;
  if (out.length < need || out.length > maxFloats) out = new Float32Array(Math.min(maxFloats, Math.max(1 << 15, Math.ceil(need * 1.4))));
  let o = 0;
  const write = (L: Local, arr: Float32Array, cenE: number, cenN: number, base: number, perVertex: Float64Array | null) => {
    for (let i = 0; i < arr.length; i += 8) {
      const ri = arr[i + 2], e = cenE + arr[i], n = cenN + arr[i + 1];
      out[o++] = e; out[o++] = n;
      out[o++] = perVertex ? e : cenE; out[o++] = perVertex ? n : cenN;
      out[o++] = perVertex ? perVertex[ri] : base; out[o++] = arr[i + 3];
      out[o++] = arr[i + 4]; out[o++] = arr[i + 5]; out[o++] = arr[i + 6]; out[o++] = arr[i + 7];
    }
  };
  const bases: number[] = [], perVerts: Array<Float64Array | null> = [];
  let missing = 0;
  for (const L of locals) {
    let per: Float64Array | null = null;
    if (L.large) { // large footprints follow slopes at every vertex, like the Canvas renderer
      per = new Float64Array(L.ring.length / 2);
      for (let i = 0; i < per.length; i++) { const v = stableBase(L.ring[i * 2], L.ring[i * 2 + 1]); if (v === null) missing++; per[i] = v ?? fallbackBase; }
    }
    perVerts.push(per);
    { const v = stableBase(L.cLat, L.cLon); if (v === null) missing++; bases.push(v ?? fallbackBase); }
  }
  locals.forEach((L, i) => write(L, L.tri, (L.cLon - camLon) * K * cosO, (L.cLat - camLat) * K, bases[i], perVerts[i]));
  lastMissingBases = missing;
  const triVerts = o / BUILDING_FLOATS;
  locals.forEach((L, i) => write(L, L.line, (L.cLon - camLon) * K * cosO, (L.cLat - camLat) * K, bases[i], perVerts[i]));
  return { verts: out, triVerts, lineVerts: o / BUILDING_FLOATS - triVerts, count: locals.length, originLat: camLat, originLon: camLon, version: ++version };
}
