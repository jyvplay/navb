import { BUNDLED_TERRAIN } from '../data/geo/bundledTerrain';
import { demElevation } from './dem';
import { loadOfflineRecord, saveOfflineRecord } from './imgGpxParser';
import { terrainMemTileCap } from './memoryGovernor';

export const TERRAIN_ATTRIBUTION = 'Elevation: Mapzen/AWS Terrain Tiles · source coverage varies; missing DEM is not interpolated.';
export const SCENE_DEM_ZOOM = 12;

interface TerrainTile {
  z: number;
  x: number;
  y: number;
  data: Uint8ClampedArray;
  lastUsed: number;
  heights?: Float32Array;
  /** performance.now() when decoded; drives the relief fade-in (no popping). */
  loadedAt?: number;
}
export interface TerrainPrefetchResult {
  done: number;
  total: number;
  failed: number;
}

const tiles = new Map<string, TerrainTile>();
// Numeric tile lookup in the sample hot path; no coordinate string allocation.
const tileNumbers = new Map<number, TerrainTile>();
const numberKey = (z: number, x: number, y: number) => z * 4294967296 + x * 65536 + y;
let sampleClock = 0;
/** Monotonic DEM data sequence + bounded arrival/eviction log. The GPU clipmap refreshes only
 * patches overlapping a changed tile, instead of invalidating everything on every fade tick. */
let dataSeq = 0, logFloor = 0;
const arrivals: Array<{ z: number; x: number; y: number; seq: number }> = [];
function logTile(z: number, x: number, y: number) {
  arrivals.push({ z, x, y, seq: ++dataSeq });
  if (arrivals.length > 768) logFloor = arrivals.shift()!.seq;
}
export function getTerrainDataSeq(): number { return dataSeq; }
/** Events after `seq`; null when the log no longer reaches back that far (caller must fully refresh). */
export function terrainArrivalsSince(seq: number): Array<{ z: number; x: number; y: number; seq: number }> | null {
  if (seq < logFloor) return null;
  let i = arrivals.length;
  while (i > 0 && arrivals[i - 1].seq > seq) i--;
  return arrivals.slice(i);
}
function heightsFor(tile: TerrainTile): Float32Array {
  if (!tile.heights) {
    const out = new Float32Array(65536), data = tile.data;
    // Terrarium's 1/256 metre precision is exactly representable by float32 for its supported range.
    for (let i=0,j=0;i<65536;i++,j+=4) out[i]=data[j]*256+data[j+1]+data[j+2]/256-32768;
    tile.heights=out;
  }
  return tile.heights;
}
const pending = new Map<string, Promise<boolean>>();
let epoch = 0;
let repaint: (() => void) | null = null;
const dbKey = (z: number, x: number, y: number) => `terrarium-dem-v1:${z}/${x}/${y}`;
const wrap = (x: number, z: number) => ((x % (1 << z)) + (1 << z)) % (1 << z);
const clampY = (y: number, z: number) => Math.max(0, Math.min((1 << z) - 1, y));

export function setTerrainRepaintCallback(callback: (() => void) | null): void { repaint = callback; }
/** Relief fade-in for freshly decoded DEM tiles: terrain grows from the coarser
 * ancestor (or the camera ground height) to full height instead of popping.
 * Fine near-field octaves fade SLOWER than horizon anchors: a z12 tile that arrives
 * with a +400 m delta over its z7 parent swells in over ~1.8 s instead of punching
 * a cliff next to the car, while horizon z7 anchors still snap in fast (0.7 s). */
const FADE_MS = 1100;
function fadeMsForZoom(zoom: number): number {
  if (zoom <= 7) return 700;
  if (zoom <= 9) return 1100;
  return 1800;
}
let fadingUntil = 0;
let fadeBaseM: number | null = null;
/** Called by the ground frame with the camera DEM datum each paint. */
export function setTerrainFadeBase(h: number | null): void { if (h != null && Number.isFinite(h)) fadeBaseM = h; }
/** Changes every ~33 ms while any tile is fading so the renderer keeps painting the transition. */
export function getTerrainEpoch(): number {
  const now = typeof performance !== 'undefined' ? performance.now() : 0;
  sampleClock = now;
  return now < fadingUntil ? epoch * 100000 + (Math.floor(now / 33) % 100000) : epoch * 100000;
}
export function getTerrainMemoryBytes(): number { let n = 0; for (const tile of tiles.values()) n += tile.data.byteLength + (tile.heights?.byteLength ?? 0); return n; }

/** Node/browser regression seam tests inject ACTUAL decoded Mapzen PNG pixels here.
 * Not exposed on window, not persisted and never called by production navigation. */
export function seedTerrainPixelsForTest(z: number, x: number, y: number, rgba: Uint8ClampedArray): void {
  if (rgba.length !== 256 * 256 * 4 || z < 0 || z > 15) throw new Error('Expected 256x256 Terrarium RGBA pixels');
  const tile = { z, x, y, data: rgba, lastUsed: performance.now(), loadedAt: performance.now() - 1801 };
  tiles.set(`${z}/${x}/${y}`,tile); tileNumbers.set(numberKey(z,x,y),tile); sampleClock=performance.now(); logTile(z,x,y);
  epoch++;
}
export function clearTerrainPixelsForTest(): void { tiles.clear(); tileNumbers.clear(); epoch++; logFloor = ++dataSeq; arrivals.length = 0; }

export function terrainTileAt(lat: number, lon: number, z: number): { x: number; y: number } {
  const zoom = Math.max(0, Math.min(16, Math.floor(z)));
  const n = 1 << zoom;
  const la = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const x = Math.floor(((lon + 180) / 360) * n);
  const rad = (la * Math.PI) / 180;
  const y = Math.floor(((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * n);
  return { x: wrap(x, zoom), y: clampY(y, zoom) };
}

export function terrainZoomForSpan(spanDeg: number): number {
  return spanDeg > 12 ? 7 : spanDeg > 5 ? 8 : spanDeg > 2 ? 9 : spanDeg > 0.8 ? 10 : spanDeg > 0.2 ? 11 : 12;
}

function canvas(): HTMLCanvasElement | OffscreenCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(256, 256);
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  return c;
}

async function decode(bytes: ArrayBuffer, z: number, x: number, y: number): Promise<TerrainTile | null> {
  try {
    const blob = new Blob([bytes], { type: 'image/png' });
    const surface = canvas();
    const ctx = surface.getContext('2d');
    if (!ctx) return null;
    if (typeof createImageBitmap === 'function') {
      const image = await createImageBitmap(blob);
      ctx.drawImage(image, 0, 0, 256, 256);
      image.close();
    } else {
      const url = URL.createObjectURL(blob);
      try {
        const image = new Image();
        image.src = url;
        await image.decode();
        ctx.drawImage(image, 0, 0, 256, 256);
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    return { z, x, y, data: ctx.getImageData(0, 0, 256, 256).data, lastUsed: performance.now() };
  } catch {
    return null;
  }
}

let terrainLowRam = true;
export function setTerrainLowRam(v: boolean) { terrainLowRam = v; }
function remember(tile: TerrainTile): void {
  const now = performance.now();
  tile.loadedAt = now;
  fadingUntil = Math.max(fadingUntil, now + fadeMsForZoom(tile.z));
  tiles.set(`${tile.z}/${tile.x}/${tile.y}`, tile);
  tileNumbers.set(numberKey(tile.z,tile.x,tile.y),tile);
  logTile(tile.z,tile.x,tile.y);
  // Keep horizon-anchor octaves (z<=8), mid-horizon (z=9), and near-field (z>=10) in separate LRU pools
  // so loading detailed tiles near the car NEVER evicts the horizon terrain behind/ahead of the camera.
  const bandId = tile.z <= 8 ? 0 : tile.z === 9 ? 1 : 2;
  const cap = bandId === 0 ? 24 : bandId === 1 ? (terrainLowRam ? 18 : 28) : terrainMemTileCap(terrainLowRam);
  const band = [...tiles.entries()].filter(([, t]) => (t.z <= 8 ? 0 : t.z === 9 ? 1 : 2) === bandId);
  if (band.length > cap) {
    band.sort((a, b) => a[1].lastUsed - b[1].lastUsed);
    for (const [key,t] of band.slice(0, band.length - cap)) { tiles.delete(key); tileNumbers.delete(numberKey(t.z,t.x,t.y)); logTile(t.z,t.x,t.y); }
  }
  epoch++;
  repaint?.();
}

function pixel(data: Uint8ClampedArray, x: number, y: number): number {
  const i = (Math.max(0, Math.min(255, y)) * 256 + Math.max(0, Math.min(255, x))) * 4;
  return data[i] * 256 + data[i + 1] + data[i + 2] / 256 - 32768;
}

/**
 * Exact bilinear Terrarium DEM sampler across the 4 neighboring pixels (eliminating the
 * ~30 m nearest-neighbor elevation staircase that previously caused slow vertical waviness on climbs).
 */
function sampleBilinearUv(z: number, u: number, v: number): number | null {
  const zoom=Math.max(0,Math.min(16,Math.floor(z))),n=1<<zoom;
  const raw=sampleBilinearRaw(zoom,u,v); if(raw===null)return null;
  const tile=tileNumbers.get(numberKey(zoom,wrap(Math.floor(u*n),zoom),clampY(Math.floor(v*n),zoom)));
  const fadeMs=fadeMsForZoom(zoom), age=tile?.loadedAt!=null?sampleClock-tile.loadedAt:fadeMs;
  if(age>=fadeMs)return raw;
  let base: number|null=null;
  for(let a=zoom-1;a>=4&&base===null;a--)base=sampleBilinearRaw(a,u,v);
  if(base===null)base=fadeBaseM;
  if(base===null)return raw;
  const t=Math.max(0,Math.min(1,age/fadeMs));
  return base+(raw-base)*(t*t*(3-2*t));
}

/** Measured source height without time-based fade: finest loaded level <= z, else coarser ancestor. */
export function sampleTerrainSourceUv(z: number, u: number, v: number): number | null {
  for (let k = Math.max(0, Math.min(16, Math.floor(z))); k >= 4; k--) {
    const h = sampleBilinearRaw(k, u, v);
    if (h !== null) return h;
  }
  return null;
}

function sampleBilinearRaw(z: number, u: number, v: number): number | null {
  const zoom = Math.max(0, Math.min(16, Math.floor(z)));
  const widthPx = (1 << zoom) * 256;
  // Interpolate in GLOBAL pixel coordinates. The old implementation clamped to the
  // edge of each tile: at mountainous borders, two different edge pixels caused
  // a visible cliff and repeated ridges as the camera crossed tile seams.
  const fxGlobal = (((u % 1) + 1) % 1) * widthPx - 0.5;
  const fyGlobal = Math.max(0, Math.min(widthPx - 1, v * widthPx - 0.5));
  const x0 = Math.floor(fxGlobal), y0 = Math.floor(fyGlobal);
  const x1 = x0 + 1, y1 = Math.min(widthPx - 1, y0 + 1);
  const fx = fxGlobal - x0, fy = fyGlobal - y0;
  const tx0=((x0%widthPx)+widthPx)%widthPx,tx1=((x1%widthPx)+widthPx)%widthPx;
  const tile=tileNumbers.get(numberKey(zoom,tx0>>>8,y0>>>8));
  if(!tile)return null;
  tile.lastUsed=sampleClock;
  const data=heightsFor(tile);
  if((tx0>>>8)===(tx1>>>8)&&(y0>>>8)===(y1>>>8)) {
    const i=(y0&255)*256+(tx0&255),dx=tx1-tx0,dy=(y1-y0)*256;
    return (data[i]*(1-fx)+data[i+dx]*fx)*(1-fy)+(data[i+dy]*(1-fx)+data[i+dy+dx]*fx)*fy;
  }
  const at=(x:number,y:number):number|null=>{
    const t=tileNumbers.get(numberKey(zoom,x>>>8,y>>>8));if(!t)return null;
    t.lastUsed=sampleClock;return heightsFor(t)[(y&255)*256+(x&255)];
  };
  const h00=at(tx0,y0),h10=at(tx1,y0),h01=at(tx0,y1),h11=at(tx1,y1);
  if (h00 === null || h10 === null || h01 === null || h11 === null) return null;
  return (h00 * (1 - fx) + h10 * fx) * (1 - fy) + (h01 * (1 - fx) + h11 * fx) * fy;
}

function sample(lat: number, lon: number, z: number): number | null {
  const rad = (Math.max(-85.05112878, Math.min(85.05112878, lat)) * Math.PI) / 180;
  const u = (lon + 180) / 360;
  const v = (1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2;
  return sampleBilinearUv(z, u, v);
}

export function cachedRealElevation(lat: number, lon: number): number | null {
  const rad = Math.max(-85.0511, Math.min(85.0511,lat)) * Math.PI/180;
  return demElevation(lat,lon) ?? cachedTerrariumUv(SCENE_DEM_ZOOM,(lon+180)/360,(1-Math.asinh(Math.tan(rad))/Math.PI)/2);
}
export function cachedSceneElevation(lat: number, lon: number): number | null { return cachedRealElevation(lat,lon); }
export function cachedTerrariumUv(z: number, u: number, v: number): number | null {
  for (let k = z; k >= 4; k--) {
    const value = sampleBilinearUv(k, u, v);
    if (value !== null) return value;
  }
  return null;
}

/**
 * Trilinear band-limited DEM sampler: blends between floor(targetZ) and ceil(targetZ) so
 * mid- and far-field mesh vertices sample an octave matched to their triangle spacing rather
 * than aliasing against fine z12 features or jumping across loaded/unloaded z12 tile borders.
 */
export function sampleBandLimitedDemUv(targetZ: number, u: number, v: number): number | null {
  const zClamped = Math.max(4, Math.min(SCENE_DEM_ZOOM, targetZ));
  const zLo = Math.floor(zClamped);
  const zHi = Math.min(SCENE_DEM_ZOOM, zLo + 1);
  const frac = zClamped - zLo;
  const hLo = cachedTerrariumUv(zLo, u, v);
  // NEVER fall forward to z12 when a distant low-frequency DEM is absent: one
  // far-mesh corner at 30 m resolution against a neighbour at 1 km resolution
  // created huge, camera-dependent triangular terrain spikes in Appalachia.
  if (hLo === null) return null;
  if (zHi === zLo || frac <= 0.01) return hLo;
  const hHi = sampleBilinearUv(zHi, u, v);
  return hHi !== null ? hLo + (hHi - hLo) * frac : hLo;
}

const smooth = (x: number) => {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
};

/** Single, position-stable DEM surface used by GPU mesh, Canvas fallback, route ribbons,
 * buildings, and waypoint flags. A z7 ancestor is the shared far-field ground truth.
 * z9 only refines within 26 km and high-frequency z10-12 only within 6 km;
 * both fade into that same measured parent at fixed WORLD distances, never at a
 * tile seam. A truly absent parent stays null (unmapped), never an invented hill. */
/** 5-tap Nyquist prefilter matched to mid/far triangle footprint so camera-relative mesh vertices
 *  glide smoothly across mountain ridges instead of waving up and down on sub-grid peaks.
 *  Adaptive: where the coarse octaves already agree the ground is gentle (< 10 m spread),
 *  the 4 extra taps are skipped — most of North America is flat, so this removes ~80% of
 *  far-field DEM work with no visible change (far relief under 10 m is sub-pixel past 3 km). */
function sampleFilteredDemUv(targetZoom: number, u: number, v: number, distanceM: number): number | null {
  const c = sampleBandLimitedDemUv(targetZoom, u, v);
  if (c === null || distanceM < 1_100) return c;
  if (distanceM > 3_000) {
    const coarseHi = sampleBilinearUv(7, u, v);
    const coarseLo = sampleBilinearUv(6, u, v);
    if (coarseHi !== null && coarseLo !== null && Math.abs(coarseHi - coarseLo) < 10) return c;
  }
  const rUv = Math.min(0.0018, (distanceM * 0.014) / 40_075_016.686);
  const n = sampleBandLimitedDemUv(targetZoom, u, Math.max(0.0001, v - rUv));
  const s = sampleBandLimitedDemUv(targetZoom, u, Math.min(0.9999, v + rUv));
  const w = sampleBandLimitedDemUv(targetZoom, u - rUv, v);
  const e = sampleBandLimitedDemUv(targetZoom, u + rUv, v);
  if (n === null || s === null || w === null || e === null) return c;
  return c * 0.5 + (n + s + w + e) * 0.125;
}

export function sampleStableTerrainUv(
  targetZoom: number,
  u: number,
  v: number,
  distanceM: number
): number | null {
  // Coarse-parent discipline: a z7/z6 horizon anchor is the only trusted far-field truth.
  // When ONLY fine octaves (z8/z9) have arrived — the classic "terrain loads too close" case —
  // their detail is damped to 50% until the coarse parent lands, so near-field hills swell
  // gently instead of punching a cliff next to the car. A truly absent parent stays null.
  let base: number | null = sampleBilinearUv(7, u, v) ?? sampleBilinearUv(6, u, v);
  let coarse = true;
  if (base === null) {
    base = sampleBilinearUv(8, u, v) ?? sampleBilinearUv(9, u, v);
    coarse = false;
  }
  if (base === null) return null;
  const damp = coarse ? 1 : 0.5;
  let height = base;
  if (distanceM < 34_000) {
    const middle = sampleBilinearUv(9, u, v);
    if (middle !== null) {
      const midWeight = (1 - smooth((distanceM - 15_000) / 19_000)) * damp;
      height += (middle - height) * midWeight;
    }
  }
  if (distanceM < 11_500) {
    const fine = sampleFilteredDemUv(Math.max(9, targetZoom), u, v, distanceM);
    if (fine !== null) {
      const nearWeight = (1 - smooth((distanceM - 2_200) / 9_300)) * damp;
      height += (fine - height) * nearWeight;
    }
  }
  return height;
}

const failures = new Map<string,number>();
export async function requestTerrainTile(z: number, x: number, y: number): Promise<boolean> {
  const zoom = Math.max(0, Math.min(16, Math.floor(z)));
  const tx = wrap(Math.floor(x), zoom);
  const ty = clampY(Math.floor(y), zoom);
  const key = `${zoom}/${tx}/${ty}`;
  if (tiles.has(key)) return true;
  if ((failures.get(key) ?? 0) > Date.now()) return false;
  const active = pending.get(key);
  if (active) return active;
  const task = (async () => {
    try {
      let bytes: ArrayBuffer | null = null;
      if (BUNDLED_TERRAIN.has(key)) {
        const local = await fetch(`/terrain/${key}.png`, { signal: AbortSignal.timeout(3500), cache: 'force-cache' }).catch(() => null);
        if (local?.ok) { const buf = await local.arrayBuffer(); if (buf.byteLength <= 700_000) bytes = buf; }
      }
      bytes ??= await loadOfflineRecord<ArrayBuffer>(dbKey(zoom, tx, ty)).catch(() => null);
      if (!bytes) {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
        // Prefer same-origin stream-to-cache proxy so Service Worker caches terrain tiles cleanly on watchOS WebKit,
        // with direct Mapzen/AWS S3 fallback if proxy is unavailable (e.g. static bundle).
        let res = await fetch(`/api/map-asset/terrain/${zoom}/${tx}/${ty}.png`, {
          signal: AbortSignal.timeout(8000),
          headers: { Accept: 'image/png' },
          credentials: 'same-origin',
        }).catch(() => null);
        if (!res || !res.ok) {
          res = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${zoom}/${tx}/${ty}.png`, {
            signal: AbortSignal.timeout(8000),
            headers: { Accept: 'image/png' },
          }).catch(() => null);
        }
        if (!res || !res.ok) return false;
        const length = Number(res.headers.get('content-length'));
        if (Number.isFinite(length) && length > 700_000) return false;
        bytes = await res.arrayBuffer();
        if (bytes.byteLength > 700_000) return false;
      }
      const tile = await decode(bytes, zoom, tx, ty);
      if (!tile) return false;
      remember(tile);
      if (!BUNDLED_TERRAIN.has(key) && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        void saveOfflineRecord(dbKey(zoom, tx, ty), bytes).catch(() => undefined);
      }
      return true;
    } catch {
      return false;
    } finally {
      pending.delete(key);
    }
  })();
  void task.then(ok => { if (!ok) {failures.set(key,Date.now()+45000); if(failures.size>128) failures.delete(failures.keys().next().value!);} else failures.delete(key); });
  pending.set(key, task);
  return task;
}

export async function prefetchTerrainArea(lat: number, lon: number, spanDeg: number, headingDeg = 0): Promise<TerrainPrefetchResult> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { done: 0, total: 0, failed: 0 };
  const z = terrainZoomForSpan(spanDeg);
  const center = terrainTileAt(lat, lon, z);
  // 3×3 grid around the camera plus two tiles ahead along the heading: the old
  // 2-tile prefetch left the foreground DEM arriving late, which rolled the
  // terrain as each tile popped in at highway speed.
  const seen = new Set<string>();
  const coords: Array<[number, number]> = [];
  const push = (x: number, y: number) => {
    const k = `${x},${y}`;
    if (!seen.has(k)) { seen.add(k); coords.push([x, y]); }
  };
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) push(center.x + dx, center.y + dy);
  const rad = (headingDeg * Math.PI) / 180;
  for (const f of [0.5, 1.1]) {
    const a = terrainTileAt(lat + Math.cos(rad) * spanDeg * f, lon + Math.sin(rad) * spanDeg * f, z);
    push(a.x, a.y);
  }
  // Foreground first: nearest tiles resolve before far ones.
  const results: boolean[] = [];
  for (let i = 0; i < coords.length; i += 4) {
    const batch = await Promise.all(coords.slice(i, i + 4).map(([x, y]) => requestTerrainTile(z, x, y)));
    results.push(...batch);
  }
  const done = results.filter(Boolean).length;
  return { done, total: coords.length, failed: coords.length - done };
}

export function paintTerrainRelief(
  ctx: CanvasRenderingContext2D,
  vp: { w: number; h: number; cx: number; cy: number; centerLat: number; centerLon: number; cMy: number; k: number; rotated: boolean },
  _light = false,
): number {
  if (!tiles.size) return 0;
  let drawn = 0;
  const z = SCENE_DEM_ZOOM;
  const n = 1 << z;
  for (const tile of tiles.values()) {
    if (tile.z !== z) continue;
    const west = (tile.x / n) * 360 - 180;
    const east = ((tile.x + 1) / n) * 360 - 180;
    const north = (Math.atan(Math.sinh(Math.PI * (1 - (2 * tile.y) / n))) * 180) / Math.PI;
    const south = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (tile.y + 1)) / n))) * 180) / Math.PI;
    const x = vp.cx + (west - vp.centerLon) * vp.k;
    const y = vp.cy + (vp.cMy - (Math.log(Math.tan(Math.PI / 4 + (north * Math.PI) / 360)) * 180) / Math.PI) * vp.k;
    const w = (east - west) * vp.k;
    const h =
      ((Math.log(Math.tan(Math.PI / 4 + (north * Math.PI) / 360)) * 180) / Math.PI -
        (Math.log(Math.tan(Math.PI / 4 + (south * Math.PI) / 360)) * 180) / Math.PI) *
      vp.k;
    if (x + w < 0 || y + h < 0 || x > vp.w || y > vp.h) continue;
    const shade = ctx.createImageData(256, 256);
    for (let py = 1; py < 255; py += 2) {
      for (let px = 1; px < 255; px += 2) {
        const i = (py * 256 + px) * 4;
        const z0 = pixel(tile.data, px, py);
        const zx = pixel(tile.data, px + 1, py);
        const zy = pixel(tile.data, px, py + 1);
        const value = Math.max(0, Math.min(105, 110 + (zx - z0) * 0.65 - (zy - z0) * 0.7));
        shade.data[i] = 80;
        shade.data[i + 1] = 126;
        shade.data[i + 2] = 92;
        shade.data[i + 3] = Math.round(90 + (105 - value) * 0.55);
      }
    }
    const buffer = canvas();
    const bctx = buffer.getContext('2d');
    if (!bctx) continue;
    bctx.putImageData(shade, 0, 0);
    ctx.save();
    ctx.globalAlpha = 0.24;
    ctx.drawImage(buffer as CanvasImageSource, x, y, w, h);
    ctx.restore();
    drawn++;
  }
  return drawn;
}
