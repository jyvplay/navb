import { terrainRenderRangeM } from './terrainHorizon';
import { groundToTile } from './projection3d';
import { paintGroundDrapeWebGL, setGroundDrapeTuning } from './ground3dWebGL';
import { makeGroundFrame } from './groundFrame';
import { canvasTerrainMetrics, applyDemEmbossToComposite, paintElevatedTerrainMesh } from './terrainElevation3d';
import { getTerrainEpoch } from './terrainTiles';
/**
 * ground3d.ts — what the 3D driving view puts on the ground and along the horizon, anywhere in North America.
 *
 * 1. Full-screen raster drape (satellite / topo). Three levels of detail share one camera model:
 *      L0  base zoom (Esri/USGS Topo z16, 3DEP/OpenTopoMap z15)  — the near ground, ~1.5 km ahead
 *      L1  base − 2                                                — mid band, ~6 km
 *      L2  base − 4                                                — horizon band, ~15 km (then haze)
 *    Each level is a 4×4 (Series 6: 3×3) tile composite shifted ahead of the vehicle; empty slots fall back to
 *    real lower-zoom ancestors (never synthesised). Every screen row is filled with ONE pattern fill whose
 *    transform maps the composite onto that row — no per-row clip/save/restore, which made the old drape
 *    (one zoom, ≤ 0.92 tile ≈ 450 m ahead) both short-sighted and expensive.
 * 2. Predictive prefetch: tiles along the route ahead (or the heading when no route) are requested at low priority
 *    so they are decoded before the camera arrives (demo 8× included).
 * 3. Bundled offline content that exists for every point in NA: the signed-road network (Natural Earth 10m), and a
 *    landmark index of 33k natural features + 10.7k towns for far-field horizon labels.
 */
import type { AdvOsmRoadClass, ComputedRoute } from '../types/navigation';
import { peekCachedTileImage, setPrefetchConcurrency, setPrefetchMotion, primeGoldenAerial,getCachedTileImage, getNetQueueStats, IMAGERY_SOURCE_META, isAerialImagerySource, getTileEpoch, getTileOrAncestor, prefetchTile, type ImagerySource, type TileDraw } from './imageryCache';
import { getMemoryBudgetProfile, getMemoryTier, lodAtlasSize, lodWorkLimit, naEdgeCacheCap, prefetchTileBudget } from './memoryGovernor';
import { AERIAL720_OUTPUT_PIXELS, aerial720AtlasTileCount, aerial720AtlasTilePx, aerial720ShaderGain } from './aerialBase720';
import { rasterRefinementProven } from './rasterRefinement';
import { decodeEdge, getNaGraph, isNaGraphLoaded, naEdgeName, naEdgeType, naEdgesInBBox, naRoadClassOf } from './naRoadGraph';
import { getNaPlaceIndex } from './naPlaces';
import { getPoiIndex } from './geoLayers';

export interface GroundCam {
  w: number; h: number; lat: number; lon: number; cosLat: number; mercatorY?: number;
  sinYaw: number; cosYaw: number; camBackM: number; camHeightM: number;
  sinPitch: number; cosPitch: number; sinRoll: number; cosRoll: number;
  focal: number; centerY: number; horizonY: number; maxRangeM: number;
  /** Destination-360° orbit only: ground distance from the eye to the fixed look-at target (m). Absent otherwise. */
  orbitAimM?: number;
}

const M_PER_DEG = 111_320;
const D2R = Math.PI / 180;
const EARTH_CIRC_M = 40_075_016.686;

/** Opaque non-black base pixels behind missing/invalid raster samples and WebGL discards. */
export function opaqueGroundFallbackColors(hazeRgb: string): [string, string] {
  const defaults = [38, 77, 122];
  const input = hazeRgb.split(',').slice(0, 3);
  const values = defaults.map((fallback, index) => {
    const channel = Number(input[index]?.trim());
    return Math.max(0, Math.min(255, Number.isFinite(channel) ? Math.round(channel) : fallback));
  });
  const horizon = `rgb(${values[0]},${values[1]},${values[2]})`;
  const far = `rgb(${values.map((channel) => Math.max(18, Math.round(channel * 0.86))).join(',')})`;
  return [horizon, far];
}

/** Live diagnostics of the last 3D frame (tests read window.__advosm3d; the numbers are measured, not estimated). */
export const ground3dStats = {
  /** L0 slots filled this session by composing four finer tiles after a speed-band zoom step. */
  childComposites: 0 as number,
  /** World-anchored atlas shifts that retained existing pixels instead of clearing the whole texture. */
  retainedAtlasShifts: 0 as number,
  extrudedBuildings: 0,
  footprints: 0,
  /** far-field footprint dots (cheap 2 px markers past full-extrusion range, capped by hardware tier) */
  buildingDots: 0,
  /** buildings rejected by the behind-camera / range pre-cull before any DEM or projection work */
  buildingCulled: 0,
  /** footprints hidden at decode because they intersect a mapped paved road centreline (source overlap) */
  buildingOnRoadCulled: 0,
  /** milliseconds spent in the 3D building pass last frame (drives the adaptive draw budget) */
  buildingMs: 0,
  imageryRows: 0,
  imageryRowsPainted: 0,
  lodRows: [0, 0, 0] as number[],
  exactTiles: 0,
  upscaledTiles: 0,
  missingTiles: 0,
  naRoads: 0,
  landmarks: 0,
  drapeMs: 0,
  frameMs: 0,
  farM: 0,
  /** pattern fills issued this frame (≈ rows when every near row is complete) */
  fills: 0,
  /** rows whose finest level (L0) fully contained them with every slot exact */
  rowsFineExact: 0,
  /** rows painted at their intended (finest containing) level with every slot of that level an exact tile — the "fully loaded" measure */
  rowsIntendedExact: 0,
  /** per level: every composite slot holds an exact tile this frame */
  levelComplete: [false, false, false, false] as boolean[],
  /** true when Satellite + Topo unified multiply composite ran this frame */
  unifiedSatTopo: false,
  /** true when real DEM directional hillshade embossed the composite */
  demEmbossed: false,
  /** number of 3D elevation-displaced terrain triangles drawn this frame (0 on flat plains) */
  terrainMeshTris: 0,
  /** active vertical terrain exaggeration factor (0 when flat / no DEM) */
  terrainExag: 0,
  targetImageryZoom: 0,
  /** Aerial720 output resolution; pixel count says nothing about source acquisition resolution or map accuracy. */
  aerialBaseOutputPixels: 0,
  aerialBaseOutput720p: false,
  aerialBaseSource: '' as string,
  fallbackSources: [] as ImagerySource[],
  primaryTiles: 0,
  aerialBaseExactTiles: 0,
  aerialBaseUpscaledTiles: 0,
  aerialBaseRefinedTiles: 0,
  aerialBaseShaderGain: 0,
  aerialBaseAtlasTilePx: 0,
  closeDetailFaces: 0,
  atlasUpdates: 0,
  routeSigns: 0,
  nearbyMarkers: 0,
  cameraLat: 0,
  cameraLon: 0,
  cameraHeading: 0,
  cameraHorizonY: 0,
  /** Separate view labels: the 2D and 3D canvases render at different cadences and must never race. */
  tallestHorizon: '' as string,
  tallestHorizon2D: '' as string,
  tallestHorizon3D: '' as string,
  /** Active ground renderer ('webgl-aniso' hardware projective mipmap+AF or 'canvas2d-mip' fallback) */
  renderer: 'none' as 'none' | 'webgl-aniso' | 'canvas2d-mip',
  anisotropy: 0,
  meshBuildMs: 0, terrainSampleHits: 0, terrainSampleMisses: 0, terrainCacheBytes: 0, softwareRenderer: false,
};
if (typeof window !== 'undefined') (window as unknown as { __advosm3d?: typeof ground3dStats }).__advosm3d = ground3dStats;

/** Screen point → ground point (east/north metres from the vehicle). Exact inverse of perspective3d.worldToCam. */
export function groundAt(cam: GroundCam, sx: number, sy: number, out: number[], minDen = 0.006): boolean {
  const sinP = cam.sinPitch, cosP = cam.cosPitch;
  const nx = (sx - cam.w * 0.5) / cam.focal;
  const ny = (cam.centerY - sy) / cam.focal;
  const k = -nx * cam.sinRoll + ny * cam.cosRoll;
  const den = sinP - k * cosP;
  if (den <= minDen) return false;
  const dy = (cam.camHeightM * (cosP + k * sinP)) / den;
  const zDepth = dy * cosP + cam.camHeightM * sinP;
  if (!(zDepth > 1)) return false;
  const right = zDepth * (nx * cam.cosRoll + ny * cam.sinRoll);
  const fwd = dy - cam.camBackM;
  out[0] = right * cam.cosYaw + fwd * cam.sinYaw;
  out[1] = -right * cam.sinYaw + fwd * cam.cosYaw;
  return true;
}

// ---------------------------------------------------------------------------------------------
// 1. Multi-LOD drape (v3)
//   • L0/L1 composites hold EXACT tiles only (a missing slot stays transparent and the coarser level shows
//     through — real imagery, never a blank patch, never a blurry block with a hard edge inside the fine level).
//   • L2 keeps ancestor fallback so the horizon band always has *something* real.
//   • Each finer composite is edge-feathered (0.45 tile) so level transitions blend instead of seaming where the
//     two zoom levels were captured on different dates.
//   • Per row: the coarsest level covering the row is painted first, finer levels over it; when the finest level
//     fully contains the row and has no missing slot it is the only fill (common case: one fill per row).
// ---------------------------------------------------------------------------------------------
export const GROUND_BASE_ZOOM: Record<ImagerySource, number> = { ESRI_SAT: 16, USGS_IMAGERY: 16, USGS_TOPO: 16, USGS_RELIEF: 15, USGS_3DEP: 15, OPENTOPOMAP: 15, WEATHER_RADAR: 9, EOX_S2: 13, NASA_GIBS: 8, USGS_NAIP_PLUS: 17, NASA_LANDSAT: 12, NASA_HLS: 12, USDA_NAIP: 17, MS_PC_S2: 16 };
/** Native tile zoom depends on viewport scale + display pixel ratio only. Speed/multiplier never changes the
 *  target zoom: that invariant prevents an entire screen band from swapping captures during acceleration. */
export function groundDetailZoom(source: ImagerySource, lowRam: boolean, _speed: number, zoomScale = 1, dpr = 1): number {
  const base = GROUND_BASE_ZOOM[source];
  if (!isAerialImagerySource(source)) return base;
  if (zoomScale <= 0.62) return Math.min(IMAGERY_SOURCE_META[source].maxZoom, lowRam || dpr < 1.3 ? 18 : 19);
  if (zoomScale < 1.1 && !lowRam) return Math.min(IMAGERY_SOURCE_META[source].maxZoom, 18);
  return Math.min(IMAGERY_SOURCE_META[source].maxZoom, zoomScale < 1.5 ? 17 : 16);
}

/** Speed bands with hysteresis so LOD zooms never flap while the speed jitters around a threshold in motion. */
let stableSpeedBand = 0;
const SPEED_BAND_EDGES = [22, 32, 70, 180, 260, 440, 650]; // 440 (not 400): keeps 1,000 mph (447 m/s) clear of a band edge so GPS jitter cannot step the zoom
export function stabilizedSpeed(speed: number): number {
  const s = Math.max(0, speed || 0);
  let band = 0;
  while (band < SPEED_BAND_EDGES.length && s >= SPEED_BAND_EDGES[band] * 1.12) band++;
  while (stableSpeedBand > 0 && s < SPEED_BAND_EDGES[stableSpeedBand - 1] * 0.88) stableSpeedBand--;
  if (band > stableSpeedBand) stableSpeedBand = band;
  else if (band < stableSpeedBand - 1) stableSpeedBand = band + 1;
  const lo = stableSpeedBand === 0 ? 0 : SPEED_BAND_EDGES[stableSpeedBand - 1];
  const hi = stableSpeedBand < SPEED_BAND_EDGES.length ? SPEED_BAND_EDGES[stableSpeedBand] : 800;
  return (lo + Math.min(hi, Math.max(lo, s))) / 2;
}

/** Finest foreground imagery zoom that can actually be streamed and shown at this speed (session 9).
 * groundDetailZoom stays speed-independent (no capture swaps while cruising); this caps only L0, per
 * hysteretic speed band, so one tile spans ≥1.4 s of travel. At Mach 1–2 the old z17–19 foreground
 * could never arrive in time, so only blurry z12–14 ancestors were drawn and the atlas rebuilt
 * several times per second (the reported blur + lag). ≤32 m/s (~72 mph): no cap. */
export function sustainableImageryZoom(speedMps: number): number {
  stabilizedSpeed(speedMps);
  if (stableSpeedBand <= 1) return 19;
  const hi = stableSpeedBand < SPEED_BAND_EDGES.length ? SPEED_BAND_EDGES[stableSpeedBand] : 800;
  // One foreground tile now spans ≥1.0 s of travel (was 1.4 s): one zoom level sharper in the 70–180 m/s and
  // 260–400 m/s bands. Sustained by the forward-leading L0 window, the larger look-ahead concurrency and
  // the dual-load backup; the atlas still shifts at most about once per second.
  return Math.max(12, Math.min(19, Math.floor(Math.log2(30_860_000 / (hi * 1.0)))));
}
/** Mip LOD bias for the near-field drape. Without anisotropic filtering, trilinear mipmaps at a grazing angle pick
 * a level 1–2 steps too coarse (the smeared look ahead of the car); a negative bias restores real texels at the
 * cost of slight shimmer. With ≥4× anisotropy only a small bias is used, and only while speed-capped. */
export function groundLodBias(anisotropy: number, speedCapped: boolean): number {
  // Even with anisotropy, the default mip selection at grazing angles picks a level too coarse
  // (the soft/blurry foreground). A modest negative bias restores real texels; kept small so
  // the shimmer cost stays below the blur it removes.
  if (anisotropy >= 4) return speedCapped ? -0.5 : -0.35;
  return speedCapped ? -0.75 : -0.5;
}
/** Display-only unsharp strength for a speed-capped (magnified) foreground. 0 at normal speeds: no change there. */
export function speedSharpenStrength(lowRam: boolean): number {
  return lowRam || stableSpeedBand <= 1 ? 0 : Math.min(0.5, 0.16 + 0.085 * (stableSpeedBand - 1));
}

/**
 * Destination 360° imagery plan. The eye circles a FIXED target 185 m away at 105 m height (~0.5 m/px on a watch
 * canvas, i.e. native z18; z19 only quadruples the tiles for no visible gain). The sharp window is anchored on the target
 * and sized to hold the whole ring, and the mid level is z16 (was z14, 5 levels coarser than a z19 foreground). Series 6
 * uses one level less because its atlas is 3×3. Non-aerial sources keep their own zoom.
 */
export const ORBIT_RING_COVER_M = 460;   // eye ring (±185 m) + 45 m margin each side
export const ORBIT_MID_COVER_M = 1500;
export function orbitLodZoom(source: ImagerySource, level: number, lowRam: boolean, cosLat = 1): number | null {
  if (!isAerialImagerySource(source) || level > 1) return null;
  const max = IMAGERY_SOURCE_META[source].maxZoom;
  let z = Math.min(max, level === 0 ? (lowRam ? 17 : 18) : (lowRam ? 15 : 16));
  // Tile size in metres shrinks with latitude. Step down until the n×n window still holds the whole eye ring (L0) / the
  // surrounding blocks (L1); otherwise at high latitudes (e.g. Alaska) the ring leaves the sharp window.
  const n = lodAtlasSize(lowRam, level), cover = level === 0 ? ORBIT_RING_COVER_M : ORBIT_MID_COVER_M, c = Math.max(0.05, cosLat);
  while (z > 12 && n * (EARTH_CIRC_M * c) / 2 ** z < cover) z--;
  return z;
}
function lodZoom(source: ImagerySource, level: number, lowRam: boolean, speed: number, zoomScale = 1, dpr = 1, orbitCosLat?: number): number {
  if (orbitCosLat !== undefined) { const oz = orbitLodZoom(source, level, lowRam, orbitCosLat); if (oz !== null) return oz; }
  const z0 = groundDetailZoom(source, lowRam, stabilizedSpeed(speed), zoomScale, dpr);
  const base = GROUND_BASE_ZOOM[source];
  if (isAerialImagerySource(source)) {
    // Keep a continuous 2-zoom step pyramid (e.g. z18 → z16 → z14 → z10) instead of dropping 4 full
    // zoom levels straight from z18 to z14 (16× blur cliff right past the car). L3 at z10 spans
    // ~120 km across 4×4 tiles (90 km across 3×3), staying 2× sharper while covering the full horizon.
    const zL0 = Math.min(z0, sustainableImageryZoom(speed));
    const maxZ = IMAGERY_SOURCE_META[source].maxZoom;
    if (level === 0) return zL0;
    if (level === 1) return Math.max(4, Math.min(maxZ, zL0 - 2));
    if (level === 2) return Math.max(4, Math.min(maxZ, zL0 - 4));
    return Math.min(lowRam ? 9 : 10, Math.max(4, zL0 - 8));
  }
  // L3 at z9 spans ~180–240 km across its 3×3/4×4 composite, covering the full 36 km geometric horizon in 360°.
  if (level === 3) return Math.min(9, Math.max(4, base - 7));
  if (level === 2) return Math.max(4, base - 4); // fixed regional extent, independent of close-up zoom
  if (level === 1) return Math.max(4, base - 2);
  return z0;
}

interface Lod {
  level: number; z: number; n: number; tilePx: number; offsetFrac: number;
  canvas: HTMLCanvasElement | null; pattern: CanvasPattern | null; tx0: number; ty0: number;
  evalEpoch: number; evalAt: number; demEpoch: number; demSetting: number; pending: boolean;
  exact: number; up: number; missing: number; complete: boolean; embossed: boolean;
  ranks: Int16Array; topoRanks: Int16Array; shade: Uint8Array; fallbacks: Array<ImagerySource | null>;
  texVersion: number;
  dirty: number[];
  fullDirty: boolean;
  mipVersion: number;
  mip2Canvas: HTMLCanvasElement | null; mip2Pattern: CanvasPattern | null;
  mip4Canvas: HTMLCanvasElement | null; mip4Pattern: CanvasPattern | null;
}
let activeStack = '';
let activeLods: Lod[] = [];
let shiftCanvas: HTMLCanvasElement | null = null;
function lodsFor(stackKey: string, baseSource: ImagerySource, lowRam: boolean, speed: number, zoomScale: number, dpr: number, orbitCosLat?: number): Lod[] {
  const key = `${stackKey}:${lowRam}:${getMemoryBudgetProfile(lowRam)}`;
  if (key !== activeStack) { activeStack = key; activeLods = []; }
  for (let level = 0; level < 4; level++) {
    const z = lodZoom(baseSource, level, lowRam, speed, zoomScale, dpr, orbitCosLat);
    const profile = getMemoryBudgetProfile(lowRam);
    const nativeTiles = lodAtlasSize(lowRam, level);
    // At Mach speed, give the L0 atlas one real extra tile of side gutter. The 4×4 window used to put the
    // screen corners outside its UV footprint on every rapid shift; a 5×5 window keeps those corners inside
    // the source pixels instead of clamping/stretching a border texel. Series 6 retains its 3×3 RAM target.
    const wideVp = typeof window !== 'undefined' && window.innerWidth > 720;
    const n = aerial720AtlasTileCount(level, nativeTiles, lowRam, speed, isAerialImagerySource(baseSource), wideVp);
    const tilePx = level === 0 ? aerial720AtlasTilePx(baseSource, level, lowRam, typeof window !== 'undefined' ? window.innerWidth : 0, speed, profile, rasterRefinementProven()) : (!lowRam ? 256 : 128);
    if (activeLods[level]?.z === z && activeLods[level]?.n === n && activeLods[level]?.tilePx === tilePx) continue;
    const size = n * n;
    activeLods[level] = { level, z, n, tilePx,
      offsetFrac: level === 3 ? 0.15 : 0.27, canvas: null, pattern: null, tx0: NaN, ty0: NaN,
      evalEpoch: -1, evalAt: -Infinity, demEpoch: -1, demSetting: -1, pending: false,
      exact: 0, up: 0, missing: size, complete: false, embossed: false,
      ranks: new Int16Array(size), topoRanks: new Int16Array(size), shade: new Uint8Array(size), fallbacks: new Array<ImagerySource | null>(size).fill(null),
      texVersion: 0, dirty: [], fullDirty: true, mipVersion: -1,
      mip2Canvas: null, mip2Pattern: null, mip4Canvas: null, mip4Pattern: null };
  }
  return activeLods;
}

function worldXY(lat: number, lon: number, out: number[]): void {
  const sl = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * D2R);
  out[0] = (lon + 180) / 360;
  out[1] = 0.5 - Math.log((1 + sl) / (1 - sl)) / (4 * Math.PI);
}

const kidScratch: CanvasImageSource[] = [];
function childTilesReady(source: ImagerySource, z: number, x: number, y: number): boolean {
  const n = 2 ** z;
  if (y < 0 || y >= n) return false;
  const wx = ((x % n) + n) % n;
  for (let k = 0; k < 4; k++) {
    const img = peekCachedTileImage(source, z + 1, wx * 2 + (k & 1), y * 2 + (k >> 1));
    if (!img) return false;
    kidScratch[k] = img;
  }
  return true;
}

function atlasRank(t: TileDraw | null, z: number): number {
  if (!t) return 0;
  // Primary-source tiles always outrank backup providers so mixed-season/mixed-capture
  // fallback imagery can never permanently lock out the primary tile once it arrives.
  if (t.fallbackSource) return Math.max(1, (16 + z - t.overzoom) * 2 - 40);
  return (16 + z - t.overzoom) * 2 + (t.refined ? 1 : 0);
}

const atlasOrders = new Map<number, number[]>();
function atlasOrder(n: number): number[] {
  let order = atlasOrders.get(n);
  if (!order) { order = Array.from({ length: n*n }, (_, i) => i).sort((a,b) => Math.hypot(a%n-(n-1)/2,Math.floor(a/n)-(n-1)/2)-Math.hypot(b%n-(n-1)/2,Math.floor(b/n)-(n-1)/2)); atlasOrders.set(n,order); }
  return order;
}

/** Whether a world-anchored atlas shift can preserve its overlapping pixel slots.
 * WebGL never creates the CanvasPattern used by the software renderer, so checking
 * for a pattern here would clear the entire GPU texture at every tile boundary. */
export function canRetainAtlasPixels(dx: number, dy: number, sideTiles: number, hasCompositedPixels: boolean): boolean {
  return hasCompositedPixels && Number.isFinite(dx) && Number.isFinite(dy)
    && Math.abs(dx) < sideTiles && Math.abs(dy) < sideTiles;
}

function updateLod(
  ctx: CanvasRenderingContext2D, lod: Lod, source: ImagerySource,
  overlay: { source: ImagerySource; alpha: number } | null, cam: GroundCam, lowRam: boolean,
  now: number, epoch: number, allowRefine: boolean, demExag: number, effectiveSpeedMps = 0
) {
  const scale = 2 ** lod.z, n = lod.n, px = lod.tilePx, side = n * px;
  const tileM = EARTH_CIRC_M * cam.cosLat / scale;
  const aim = Math.min(n * tileM * 0.8, n * tileM * lod.offsetFrac);
  const world = [0, 0], probe = [0, 0];
  const orbitAim = cam.orbitAimM ?? 0;
  // 360° orbit: the finest two levels are centred on the fixed destination, so the window never slides while the eye circles.
  if (orbitAim > 0 && lod.level <= 1) groundToTile(cam, cam.sinYaw * orbitAim, cam.cosYaw * orbitAim, world);
  // Center L0 forward on the road ahead (cam.h * 0.80) so sharp tiles fill the visible foreground
  // instead of wasting half the 4×4 atlas behind the camera.
  else if (lod.level === 0 && groundAt(cam, cam.w * 0.5, cam.h * 0.80, probe) && Math.hypot(probe[0],probe[1]) < 5000) {
    // At speed, lead the sharp window ~0.9 s ahead (≤30% of its extent) so the next tile row is requested
    // and decoded before it becomes visible foreground instead of after.
    const lead = effectiveSpeedMps > 32 ? Math.min(n * tileM * 0.3, effectiveSpeedMps * 0.9) : 0;
    groundToTile(cam, probe[0] + cam.sinYaw * lead, probe[1] + cam.cosYaw * lead, world);
  } else groundToTile(cam, cam.sinYaw * aim, cam.cosYaw * aim, world);
  let tx = Math.round(world[0] * scale - n / 2), ty = Math.round(world[1] * scale - n / 2);
  // Atlas hysteresis: keep the existing world-anchored window while the probe stays
  // inside its inner margin, so tiles glide smoothly via the pattern transform instead
  // of popping one tile at a time (the in-motion "wave").
  if (Number.isFinite(lod.tx0) && Number.isFinite(lod.ty0)) {
    const fx = world[0] * scale, fy = world[1] * scale;
    const margin = n >= 5 ? 1.1 : 0.85;
    const insideX = fx - lod.tx0 > margin && lod.tx0 + n - fx > margin;
    const insideY = fy - lod.ty0 > margin && lod.ty0 + n - fy > margin;
    if (insideX && insideY) { tx = lod.tx0; ty = lod.ty0; }
  }
  const moved = lod.tx0 !== tx || lod.ty0 !== ty;
  // DEM displacement does not alter imagery pixels: the old no-op emboss path
  // rebuilt/re-uploaded every atlas at every DEM fade tick (up to 30 times/second).
  const terrainEpoch = 0;
  const restyle = false;
  const shadeChanged = false;
  if (!moved && !restyle && (now - lod.evalAt < 65 || (!shadeChanged && epoch === lod.evalEpoch && !lod.pending && now - lod.evalAt < 850))) return;
  lod.evalAt = now; lod.evalEpoch = epoch;
  if (!lod.canvas) {
    lod.canvas = document.createElement('canvas'); lod.canvas.width = side; lod.canvas.height = side;
  }
  const c = lod.canvas.getContext('2d');
  if (!c) return;
  let dirty = false;
  if (moved) {
    const dx = tx - lod.tx0, dy = ty - lod.ty0;
    const keep = canRetainAtlasPixels(dx, dy, n, lod.texVersion > 0);
    if (keep) {
      ground3dStats.retainedAtlasShifts++;
      shiftCanvas ??= document.createElement('canvas');
      if (shiftCanvas.width !== side || shiftCanvas.height !== side) { shiftCanvas.width = side; shiftCanvas.height = side; }
      const scratch = shiftCanvas.getContext('2d')!;
      scratch.clearRect(0,0,side,side); scratch.drawImage(lod.canvas,0,0);
      c.clearRect(0,0,side,side); c.drawImage(shiftCanvas,-dx*px,-dy*px);
      for (const values of [lod.ranks, lod.topoRanks, lod.shade]) {
        const prior = values.slice(); values.fill(0);
        for (let y=0; y<n; y++) for (let x=0; x<n; x++) if (x+dx>=0 && x+dx<n && y+dy>=0 && y+dy<n) values[y*n+x]=prior[(y+dy)*n+x+dx];
      }
      const priorFallbacks = lod.fallbacks.slice(); lod.fallbacks.fill(null);
      for (let y=0; y<n; y++) for (let x=0; x<n; x++) if (x+dx>=0 && x+dx<n && y+dy>=0 && y+dy<n) lod.fallbacks[y*n+x]=priorFallbacks[(y+dy)*n+x+dx];
    } else {
      c.clearRect(0,0,side,side); lod.ranks.fill(0); lod.topoRanks.fill(0); lod.shade.fill(0); lod.fallbacks.fill(null);
    }
    lod.tx0 = tx; lod.ty0 = ty; dirty = true; lod.fullDirty = true;
  }
  c.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in c) c.imageSmoothingQuality = lowRam ? 'low' : 'medium';
  const order = atlasOrder(n);
  let work = 0, more = false;
  // When shifting the atlas or painting already-decoded memory tiles, fill edge slots atomically
  // in one frame so moving forward never leaves a rolling row of unpopulated tiles.
  const baseLimit = restyle && !moved ? n*n : lodWorkLimit(lowRam, lod.level);
  const limit = moved ? Math.max(n * n, baseLimit) : baseLimit;
  for (const i of order) {
    const dx = i % n, dy = (i / n) | 0, x = tx + dx, y = ty + dy;
    const retained = lod.ranks[i];
    // Aerial720: an exact 256px source in a 512px L0 atlas must NOT be frozen as complete. Keep checking the
    // bounded worker cache until a true 512px refined bitmap arrives (rank is odd), then stop requesting it.
    const refineNativeBase = lod.level === 0 && lod.tilePx === 512 && allowRefine && effectiveSpeedMps < 28 && isAerialImagerySource(source);
    const needsNativePromotion = refineNativeBase && retained > 0 && !(retained & 1);
    if (!shadeChanged && retained >= (16+lod.z)*2 && !needsNativePromotion && (!overlay || lod.topoRanks[i] >= (16 + Math.min(lod.z, IMAGERY_SOURCE_META[overlay.source].maxZoom))*2)) continue;
    const base = getTileOrAncestor(source, lod.z, x, y, lowRam, allowRefine, refineNativeBase, refineNativeBase);
    let rank = atlasRank(base, lod.z);
    // Speed-band step to a coarser zoom (accelerating): the exact tile is still downloading, but the four finer
    // tiles that were on screen a moment ago are in memory. Compose them instead of stretching a z−2 ancestor,
    // so crossing a band no longer flashes blurry. Ranked just below exact; the real tile replaces it on arrival.
    const kidRank = (16 + lod.z) * 2 - 1;
    const kids = lod.level === 0 && rank < kidRank && retained < kidRank && lod.z < IMAGERY_SOURCE_META[source].maxZoom && childTilesReady(source, lod.z, x, y);
    if (kids) rank = kidRank;
    if ((!base && !kids) || rank < retained) continue;
    let topo: TileDraw | null = null;
    let topoRank = 0;
    if (overlay && isAerialImagerySource(source)) {
      const oz = Math.min(lod.z, IMAGERY_SOURCE_META[overlay.source].maxZoom), d = lod.z - oz;
      const k = 2 ** d, xx = Math.floor(x/k), yy = Math.floor(y/k);
      const tile = getTileOrAncestor(overlay.source, oz, xx, yy, lowRam);
      // A topo overlay stretched from more than 4x coarser ancestors paints flat colour blocks
      // that read as puzzle seams against sharp aerial neighbours; the aerial stands alone instead.
      if (tile && tile.overzoom <= 2) {
        const span = tile.sw/k;
        topo = { ...tile, sx: tile.sx + (x-xx*k)*span, sy: tile.sy + (y-yy*k)*span, sw: span, sh: span };
        topoRank = atlasRank(tile, oz);
      }
    }
    const shadeRefresh = restyle || (shadeChanged && !lod.shade[i] && lod.level <= 1);
    if (retained && topoRank < lod.topoRanks[i] && rank === retained && !restyle) continue;
    if (rank <= retained && topoRank <= lod.topoRanks[i] && !shadeRefresh) continue;
    // Empty newly-shifted edge slots fill for free; only throttle upgrades over already-painted slots.
    if (retained > 0 && work >= limit) { more = true; continue; }
    const left = dx*px, top = dy*px;
    c.clearRect(left,top,px,px);
    if (kids) { const h = px / 2; for (let k = 0; k < 4; k++) c.drawImage(kidScratch[k], left + (k & 1) * h, top + (k >> 1) * h, h, h); ground3dStats.childComposites = (ground3dStats.childComposites ?? 0) + 1; }
    else if (base) c.drawImage(base.img,base.sx,base.sy,base.sw,base.sh,left,top,px,px);
    if (lod.dirty.length < 4 * 64) lod.dirty.push(left, top, px, px); else lod.fullDirty = true;
    lod.shade[i] = Number(demExag>0 && lod.level<=1 && applyDemEmbossToComposite(c,px,x,y,lod.z,1,demExag,left,top));
    if (topo && overlay) {
      c.save(); c.globalCompositeOperation='multiply'; c.globalAlpha=overlay.alpha;
      c.drawImage(topo.img,topo.sx,topo.sy,topo.sw,topo.sh,left,top,px,px); c.restore();
    }
    lod.fallbacks[i] = kids ? null : base?.fallbackSource ?? null;
    lod.ranks[i] = rank; lod.topoRanks[i] = topoRank; dirty = true; work++;
  }
  lod.pending = more;
  if (!more) { lod.demSetting = demExag; lod.demEpoch = terrainEpoch; }
  lod.exact = 0; lod.up = 0; lod.missing = 0;
  for (const rank of lod.ranks) {
    if (!rank) lod.missing++; else if ((rank >> 1) - 16 === lod.z) lod.exact++; else lod.up++;
  }
  lod.complete = lod.exact === n*n; lod.embossed = lod.shade.some(Boolean);
  ground3dStats.atlasUpdates += work;
  if (dirty) {
    lod.texVersion++;
    lod.pattern = null; // created lazily only if Canvas2D fallback runs
  }
}

/** Lazily maintain 0.5x and 0.25x box-filtered mipmaps for the Canvas2D fallback so far scanlines avoid aliasing. */
function ensureFallbackMips(ctx: CanvasRenderingContext2D, lod: Lod): void {
  if (!lod.canvas || lod.mipVersion === lod.texVersion) return;
  lod.mipVersion = lod.texVersion;
  const s0 = lod.canvas.width;
  const s2 = Math.max(2, s0 >> 1);
  const s4 = Math.max(2, s0 >> 2);
  if (!lod.mip2Canvas) lod.mip2Canvas = document.createElement('canvas');
  if (lod.mip2Canvas.width !== s2 || lod.mip2Canvas.height !== s2) { lod.mip2Canvas.width = s2; lod.mip2Canvas.height = s2; }
  const c2 = lod.mip2Canvas.getContext('2d');
  if (c2) {
    c2.clearRect(0, 0, s2, s2);
    c2.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in c2) c2.imageSmoothingQuality = 'high';
    c2.drawImage(lod.canvas, 0, 0, s2, s2);
    lod.mip2Pattern = ctx.createPattern(lod.mip2Canvas, 'no-repeat');
  }
  if (!lod.mip4Canvas) lod.mip4Canvas = document.createElement('canvas');
  if (lod.mip4Canvas.width !== s4 || lod.mip4Canvas.height !== s4) { lod.mip4Canvas.width = s4; lod.mip4Canvas.height = s4; }
  const c4 = lod.mip4Canvas.getContext('2d');
  if (c4 && lod.mip2Canvas) {
    c4.clearRect(0, 0, s4, s4);
    c4.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in c4) c4.imageSmoothingQuality = 'high';
    c4.drawImage(lod.mip2Canvas, 0, 0, s4, s4);
    lod.mip4Pattern = ctx.createPattern(lod.mip4Canvas, 'no-repeat');
  }
}

const patternMatrix: DOMMatrix | null = typeof DOMMatrix !== 'undefined' ? new DOMMatrix() : null;
const canPatternTransform = typeof CanvasPattern !== 'undefined' && typeof CanvasPattern.prototype.setTransform === 'function' && patternMatrix !== null;
const MAX_ROWS = 600;
  const rowBuf = new Float64Array(MAX_ROWS * 8); // sy, d, wxA, wyA, wxB, wyB, wxC, wyC
const rowBasePainted = new Uint8Array(MAX_ROWS);
const rowLodTouch = new Uint8Array(4); // reused per scanline; do not allocate arrays in the render loop

const wxyScratch: number[] = [0, 0];
const gScratchA = [0, 0], gScratchB = [0, 0], gScratchC = [0, 0];
/** Exact projective scanline strip fill: uses exact `h = rowStep` (never stretched `rowStep + 1`)
 *  so adjacent rows join seamlessly with zero vertical sawtooth ripple or horizon vortex distortion. */
function fillRow(ctx: CanvasRenderingContext2D, cam: GroundCam, lod: Lod, sy: number, rowStep: number, alpha: number, dpr = 1): boolean {
  const scale = 2 ** lod.z;
  const W = cam.w;
  const tileUvRect = (p: number[]): [number, number] => {
    groundToTile(cam, p[0], p[1], wxyScratch);
    return [(wxyScratch[0] * scale - lod.tx0) * lod.tilePx, (wxyScratch[1] * scale - lod.ty0) * lod.tilePx];
  };
  const draw = (x0: number, x1: number): boolean => {
    if (!groundAt(cam, x0, sy, gScratchA) || !groundAt(cam, x1, sy, gScratchB) || !groundAt(cam, x0, sy + rowStep, gScratchC)) return false;
    const [ua0, va0] = tileUvRect(gScratchA);
    const [ub0, vb0] = tileUvRect(gScratchB);
    const [uc0, vc0] = tileUvRect(gScratchC);
    // Select pre-filtered mipmap matching vertical texel-per-physical-pixel foreshortening to suppress scanline moiré.
    const vTexelsPerPx = Math.hypot(uc0 - ua0, vc0 - va0) / Math.max(0.5, rowStep * dpr);
    let mipScale = 1;
    let activePat = lod.pattern;
    let activeCanvas = lod.canvas;
    if (vTexelsPerPx >= 3.2 && lod.mip4Pattern && lod.mip4Canvas) {
      mipScale = 0.25; activePat = lod.mip4Pattern; activeCanvas = lod.mip4Canvas;
    } else if (vTexelsPerPx >= 1.65 && lod.mip2Pattern && lod.mip2Canvas) {
      mipScale = 0.5; activePat = lod.mip2Pattern; activeCanvas = lod.mip2Canvas;
    }
    const ua = ua0 * mipScale, va = va0 * mipScale;
    const ub = ub0 * mipScale, vb = vb0 * mipScale;
    const uc = uc0 * mipScale, vc = vc0 * mipScale;
    const ux = ub - ua, uy = vb - va, vx = uc - ua, vy = vc - va;
    const det = ux * vy - uy * vx;
    if (Math.abs(det) < 1e-7) return false;
    // Exact Jacobian matching `sy -> sy + rowStep` (zero 1.5x vertical stretch!).
    const w = x1 - x0, h = rowStep;
    const ma = (w * vy) / det, mc = (-w * vx) / det, mb = (-h * uy) / det, md = (h * ux) / det;
    const me = x0 - (ma * ua + mc * va), mf = sy - (mb * ua + md * va);
    ctx.globalAlpha = alpha;
    if (canPatternTransform && activePat) {
      const m = patternMatrix!;
      m.a = ma; m.b = mb; m.c = mc; m.d = md; m.e = Math.round(me * 16) / 16; m.f = Math.round(mf * 16) / 16;
      activePat.setTransform(m);
      ctx.fillStyle = activePat;
      ctx.fillRect(x0, sy, w, h);
    } else if (activeCanvas) {
      ctx.save();
      ctx.beginPath(); ctx.rect(x0, sy, w, h); ctx.clip();
      ctx.transform(ma, mb, mc, md, me, mf);
      ctx.drawImage(activeCanvas, 0, 0);
      ctx.restore();
    }
    return true;
  };
  // Four exact-endpoint strips bound perspective-map affine approximation error to a quarter viewport.
  // No overlap or pixel rounding: adjacent strips tile screen space exactly and cannot form rolling bands.
  let any = false;
  const parts = 4;
  for (let i = 0; i < parts; i++) {
    const x0 = W * i / parts, x1 = W * (i + 1) / parts;
    if (draw(x0, x1)) any = true;
  }
  return any;
}

/**
 * Single-pass Unified Embossed Satellite + Topo Ground Renderer (4-level LOD pyramid + 1.5x 3D DEM Mesh).
 * - Fuses Satellite + real 1.5x DEM directional relief + Topo (`multiply`) into ONE per-LOD texture, cutting
 *   frame fills in half and making Satellite↔Topo white flashing mathematically impossible.
 * - Renders an elevation-displaced 3D textured terrain mesh on top whenever real DEM around the camera has
 *   measurable relief (>= 10 m), matching the exact vertical exaggeration used by roads & 3D buildings.
 */
export function paintGroundDrape(
  ctx: CanvasRenderingContext2D,
  cam: GroundCam,
  sources: Array<{ source: ImagerySource; alpha: number; blend?: 'source-over' | 'multiply' }>,
  lowRam: boolean,
  hazeRgb: string,
  allowRefine = true,
  eyeEleM: number | null = null,
  effectiveSpeedMps = 0,
  requestedRelief = 0,
  zoomScale = 1
): void {
  const t0 = performance.now();
  const st = ground3dStats;
  st.imageryRows = 0; st.imageryRowsPainted = 0; st.lodRows[0] = st.lodRows[1] = st.lodRows[2] = 0;
  st.exactTiles = 0; st.upscaledTiles = 0; st.missingTiles = 0; st.fills = 0; st.rowsFineExact = 0; st.rowsIntendedExact = 0;
  st.unifiedSatTopo = false; st.demEmbossed = false; st.terrainMeshTris = 0; st.terrainExag = 0;
  st.targetImageryZoom = 0; st.closeDetailFaces = 0; st.atlasUpdates = 0;
  st.aerialBaseOutputPixels = 0; st.aerialBaseOutput720p = false; st.aerialBaseSource = '';
  st.fallbackSources.length = 0; st.primaryTiles = 0;
  st.aerialBaseExactTiles = 0; st.aerialBaseUpscaledTiles = 0; st.aerialBaseRefinedTiles = 0;
  st.aerialBaseShaderGain = 0; st.aerialBaseAtlasTilePx = 0;
  if (!sources.length) { st.drapeMs = 0; return; }

  const primary = sources[0];
  if (isAerialImagerySource(primary.source)) primeGoldenAerial(cam.lat,cam.lon,lowRam);
  const overlay = sources.length > 1 && sources[1].blend === 'multiply' ? sources[1] : null;
  const stackKey = overlay ? `${primary.source}+${overlay.source}` : primary.source;
  st.unifiedSatTopo = Boolean(overlay);

  const now = performance.now();
  const epoch = getTileEpoch();
  const farM = terrainRenderRangeM(cam.camHeightM);
  st.farM = farM;
  const dpr = Math.max(1, ctx.getTransform().d);
  const tier = getMemoryTier(lowRam);
  const rowStep = lowRam ? 2 : 1;
  const g0 = [0, 0], g1 = [0, 0], gn = [0, 0], wxy = [0, 0];
  let rows = 0;
  let hazeEndY = cam.horizonY;

  for (let sy = Math.max(0, Math.ceil((cam.horizonY + 1) * dpr) / dpr); sy < cam.h && rows < MAX_ROWS; sy += rowStep) {
    if (!groundAt(cam, 0, sy, g0) || !groundAt(cam, cam.w, sy, g1) || !groundAt(cam, 0, sy + rowStep, gn)) continue;
    const d = Math.hypot((g0[0] + g1[0]) * 0.5, (g0[1] + g1[1]) * 0.5);
    if (d > farM) continue;
    if (d > farM * 0.58) hazeEndY = sy;
    const o = rows * 8;
    rowBuf[o] = sy; rowBuf[o + 1] = d;
    groundToTile(cam, g0[0], g0[1], wxy); rowBuf[o + 2] = wxy[0]; rowBuf[o + 3] = wxy[1];
    groundToTile(cam, g1[0], g1[1], wxy); rowBuf[o + 4] = wxy[0]; rowBuf[o + 5] = wxy[1];
    groundToTile(cam, gn[0], gn[1], wxy); rowBuf[o + 6] = wxy[0]; rowBuf[o + 7] = wxy[1];
    rows++;
  }
  rowBasePainted.fill(0, 0, rows);
  st.imageryRows = rows;

  // One frame decision shared by mesh, plane, route and contour layers (see groundFrame.ts).
  const groundFrame = makeGroundFrame(eyeEleM, requestedRelief);
  const demExag = groundFrame.exag;
  const lods = lodsFor(stackKey, primary.source, lowRam, effectiveSpeedMps, zoomScale, dpr, (cam.orbitAimM ?? 0) > 0 ? cam.cosLat : undefined);
  st.targetImageryZoom = lods[0].z;
  // Update fine-to-coarse (L0 → L1 → L2 → L3) so sharp foreground and midground tiles claim network
  // slots first instead of waiting behind distant horizon tiles.
  // Ultra refines the mid band too (L0+L1); Series 6 keeps L0-only refinement for RAM/thermal headroom.
  for (let li = 0; li < lods.length; li++) {
    const lod = lods[li];
    const refineThis = allowRefine && (lod.level === 0 || (!lowRam && lod.level === 1));
    updateLod(ctx, lod, primary.source, overlay, cam, lowRam, now, epoch, refineThis, demExag, effectiveSpeedMps);
    for (let i=0; i<lod.ranks.length; i++) {
      const alt = lod.fallbacks[i];
      if (alt && !st.fallbackSources.includes(alt)) st.fallbackSources.push(alt);
      if (lod.ranks[i] && !alt) st.primaryTiles++;
    }
    if (li <= 2) {
      st.exactTiles += lod.exact;
      st.upscaledTiles += lod.up;
      st.missingTiles += lod.missing;
    }
    st.levelComplete[lod.level] = lod.complete;
    if (lod.embossed) st.demEmbossed = true;
  }

  const baseAlpha = primary.alpha;
  // Establish an opaque, non-black ground under every WebGL discard/missing LOD
  // pixel. Do this before the blit: clear/discard regions must reveal a smooth
  // plausible ground fill, never the canvas clear color or an alpha seam.
  {
    const [horizonColor, farColor] = opaqueGroundFallbackColors(hazeRgb);
    const fill = ctx.createLinearGradient(0, cam.horizonY, 0, cam.h);
    fill.addColorStop(0, horizonColor);
    fill.addColorStop(1, farColor);
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = fill;
    ctx.fillRect(0, cam.horizonY, cam.w, Math.max(0, cam.h - cam.horizonY));
    ctx.restore();
  }
  // Primary renderer: hardware-accelerated per-pixel projective WebGL with trilinear mipmaps + anisotropic filtering
  // AND true perspective-correct GPU terrain mesh displacement (zero affine Canvas2D highway kinks!).
  {
    // Source-aware GPU reconstruction runs on the final framebuffer; it adds no extra atlas or native imagery.
    // L0 stays valid across its whole atlas; the extra 5×5 Mach gutter keeps screen corners inside real source tiles.
    const l0 = lods[0];
    const l0TileM = l0 ? (EARTH_CIRC_M * cam.cosLat) / 2 ** l0.z : 0;
    const aerial = isAerialImagerySource(primary.source);
    const gain = aerial720ShaderGain(primary.source, lowRam, false, effectiveSpeedMps, l0?.exact ?? 0, l0?.up ?? 0);
    st.aerialBaseSource = aerial ? primary.source : '';
    st.aerialBaseExactTiles = aerial ? l0.exact : 0;
    st.aerialBaseUpscaledTiles = aerial ? l0.up : 0;
    st.aerialBaseRefinedTiles = aerial ? l0.ranks.reduce((sum, rank) => sum + (rank > 0 && (rank & 1) ? 1 : 0), 0) : 0;
    st.aerialBaseAtlasTilePx = aerial ? l0.tilePx : 0;
    st.aerialBaseOutputPixels = aerial ? Math.round(cam.w * dpr) * Math.round(cam.h * dpr) : 0;
    st.aerialBaseOutput720p = st.aerialBaseOutputPixels >= AERIAL720_OUTPUT_PIXELS;
    st.aerialBaseShaderGain = gain;
    setGroundDrapeTuning(l0 ? Math.max(1500, Math.min(6000, 0.45 * l0.n * l0TileM)) : 1500,
      gain, groundLodBias(st.anisotropy, speedSharpenStrength(false) > 0), aerial ? l0.n : 0);
  }
  const glRes = paintGroundDrapeWebGL(ctx, cam, lods, dpr, farM, baseAlpha, hazeRgb, lowRam, groundFrame);
  const usedWebGL = glRes.drawn;
  st.renderer = usedWebGL ? 'webgl-aniso' : 'canvas2d-mip';
  st.anisotropy = usedWebGL ? glRes.anisotropy : 1;
  st.meshBuildMs = glRes.meshBuildMs ?? 0; st.terrainSampleHits = glRes.sampleHits ?? 0; st.terrainSampleMisses = glRes.sampleMisses ?? 0; st.terrainCacheBytes = glRes.terrainCacheBytes ?? 0; st.softwareRenderer = glRes.software ?? false;
  if (usedWebGL) {
    st.fills = glRes.terrainTris > 0 ? 2 : 1;
    st.terrainMeshTris = glRes.terrainTris;
    st.terrainExag = groundFrame.active ? demExag : 0; // diagnostics only; layers read the frame, not this field
  } else {
    for (const lod of lods) {
      if (lod.canvas && lod.missing < lod.n * lod.n) {
        if (!lod.pattern) lod.pattern = ctx.createPattern(lod.canvas, 'no-repeat');
        ensureFallbackMips(ctx, lod);
      }
    }
  }

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = lowRam ? 'medium' : 'high';
  ctx.globalCompositeOperation = 'source-over';
  for (let r = 0; r < rows; r++) {
    const o = r * 8;
    const sy = rowBuf[o], d = rowBuf[o + 1];
    const fade = d > farM * 0.72 ? Math.max(0, 1 - (d - farM * 0.72) / (farM * 0.28)) : 1;
    const rowAlpha = Math.max(0, Math.min(1, baseAlpha * fade));
    let paintedRow = false;
    let finest = -1;
    let finestContains = false;
    rowLodTouch.fill(0);
    // Distance-gated LOD: far rows must not sample the fine atlas (extreme minification
    // without mipmaps is the classic moiré "wave" while moving). Near <1.5 km L0, <6 km L1, <15 km L2, else L3.
    const minLevel = d < 1500 ? 0 : d < 6000 ? 1 : d < 15000 ? 2 : 3;
    for (let li = 0; li < lods.length; li++) {
      if (li < minLevel) continue;
      const lod = lods[li];
      if (usedWebGL ? (!lod.canvas || lod.missing >= lod.n * lod.n) : !lod.pattern) continue;
      const scale = 2 ** lod.z, size = lod.n * lod.tilePx;
      const ax = (rowBuf[o + 2] * scale - lod.tx0) * lod.tilePx, ay = (rowBuf[o + 3] * scale - lod.ty0) * lod.tilePx;
      const bx = (rowBuf[o + 4] * scale - lod.tx0) * lod.tilePx, by = (rowBuf[o + 5] * scale - lod.ty0) * lod.tilePx;
      const cx = (rowBuf[o + 6] * scale - lod.tx0) * lod.tilePx, cy = (rowBuf[o + 7] * scale - lod.ty0) * lod.tilePx;
      const dx = bx + cx - ax, dy = by + cy - ay;
      const minX = Math.min(ax, bx, cx, dx), maxX = Math.max(ax, bx, cx, dx), minY = Math.min(ay, by, cy, dy), maxY = Math.max(ay, by, cy, dy);
      if (maxX < 0 || minX > size || maxY < 0 || minY > size) continue;
      if (lod.missing) {
        const col0 = Math.max(0, Math.floor(minX / lod.tilePx)), col1 = Math.min(lod.n - 1, Math.floor(maxX / lod.tilePx));
        const row0 = Math.max(0, Math.floor(minY / lod.tilePx)), row1 = Math.min(lod.n - 1, Math.floor(maxY / lod.tilePx));
        let present = false;
        for (let row = row0; row <= row1 && !present; row++) for (let col = col0; col <= col1; col++) if (lod.ranks[row * lod.n + col]) { present = true; break; }
        if (!present) continue;
      }
      rowLodTouch[li] = 1;
      if (finest < 0) {
        finest = li;
        const inset = 0.5;
        finestContains = minX >= inset && maxX <= size - inset && minY >= inset && maxY <= size - inset;
      }
    }
    if (finest < 0) continue;
    if (usedWebGL) {
      paintedRow = rowAlpha > 0.02;
    } else {
      // Feather L0 and L1 far edges over the next coarser LOD so there is zero hard horizontal line between zooms.
      const l0Feather = d > 1050 ? Math.max(0, (1500 - d) / 450) : 1;
      const l1Feather = d > 4500 ? Math.max(0, (6000 - d) / 1500) : 1;
      const inFeatherBand = (finest === 0 && l0Feather < 1) || (finest === 1 && l1Feather < 1);
      const onlyFinest = finestContains && lods[finest].complete && !inFeatherBand;
      for (let li = lods.length - 1; li >= finest; li--) {
        if (!rowLodTouch[li] || (onlyFinest && li !== finest)) continue;
        const lod = lods[li];
        const feather = li === 0 ? l0Feather : li === 1 ? l1Feather : 1;
        const a = Math.max(0, Math.min(1, rowAlpha * feather));
        if (a > 0.02 && fillRow(ctx, cam, lod, sy, rowStep, a, dpr)) { paintedRow = true; st.fills++; }
      }
    }
    if (paintedRow) {
      rowBasePainted[r] = 1;
      st.imageryRowsPainted++;
      st.lodRows[Math.min(2, finest)]++;
      if (finest === 0 && lods[0].complete && finestContains) st.rowsFineExact++;
      if (finestContains && lods[finest].complete) st.rowsIntendedExact++;
    }
  }
  ctx.restore();

  // Draw horizon atmospheric haze BEFORE the elevated 3D mountain mesh so peaks rise cleanly out of distant mist
  if (!usedWebGL && hazeEndY > cam.horizonY + 2) {
    const haze = ctx.createLinearGradient(0, cam.horizonY, 0, hazeEndY);
    haze.addColorStop(0, `rgba(${hazeRgb},0.88)`);
    haze.addColorStop(1, `rgba(${hazeRgb},0)`);
    ctx.fillStyle = haze;
    ctx.fillRect(0, cam.horizonY, cam.w, hazeEndY - cam.horizonY);
  }

  // Software Canvas2D terrain mesh runs ONLY when WebGL is unavailable (WebGL already rendered
  // the perspective-correct GPU terrain mesh in Pass 2 without affine triangle warping).
  if (!usedWebGL && demExag > 0) {
    const detail = { sharp: 0 };
    const tris = paintElevatedTerrainMesh(ctx, cam, lods, eyeEleM, demExag, lowRam, detail);
    const metrics=canvasTerrainMetrics(); st.meshBuildMs=metrics.buildMs; st.terrainSampleHits=metrics.sampleHits; st.terrainSampleMisses=metrics.sampleMisses; st.terrainCacheBytes=metrics.cacheBytes;
    st.closeDetailFaces = detail.sharp;
    st.terrainMeshTris = tris;
    st.terrainExag = tris > 0 || st.demEmbossed ? demExag : 0;
  }
  st.drapeMs = Math.round((performance.now() - t0) * 100) / 100;
}

// ---------------------------------------------------------------------------------------------
// 2. Predictive prefetch along the route ahead
// ---------------------------------------------------------------------------------------------
function tileOf(lat: number, lon: number, z: number): [number, number] {
  const wxy = [0, 0];
  worldXY(lat, lon, wxy);
  const s = 2 ** z;
  return [Math.floor(wxy[0] * s), Math.floor(wxy[1] * s)];
}

/**
 * Requests (low priority) the tiles the camera will need next. L0 along the next max(2.4 km, 20 s of travel) with
 * the full composite width (±2 tiles), L1 to ~10 km, L2 to ~30 km. Uses the route polyline when present, otherwise
 * the heading. Far samples are queued first and near ones last because the scheduler serves the newest request
 * first — so the tiles needed soonest are fetched soonest.
 */
/**
 * Warm the exact tiles the destination-360° atlas windows will ask for (L0 z18/z17 and L1 z16/z15, centred on the target),
 * once, as soon as the destination is known, so the orbit does not open on a blurry ring. Returns the tile list for tests.
 */
export function orbitWarmTiles(source: ImagerySource, lat: number, lon: number, lowRam: boolean): Array<[number, number, number]> {
  const out: Array<[number, number, number]> = [];
  for (const level of [1, 0]) {
    const z = orbitLodZoom(source, level, lowRam, Math.cos(lat * D2R));
    if (z === null) continue;
    const n = lodAtlasSize(lowRam, level), scale = 2 ** z, w = [0, 0];
    worldXY(lat, lon, w);
    const tx = Math.round(w[0] * scale - n / 2), ty = Math.round(w[1] * scale - n / 2);
    for (let dy = 0; dy < n; dy++) for (let dx = 0; dx < n; dx++) if (ty + dy >= 0 && ty + dy < scale) out.push([z, tx + dx, ty + dy]);
  }
  return out;
}
export function prefetchOrbitImagery(sources: Array<{ source: ImagerySource }>, lat: number, lon: number, lowRam: boolean): number {
  let queued = 0;
  for (const { source } of sources) {
    if (source === 'OPENTOPOMAP' || source === 'USGS_3DEP' || source === 'WEATHER_RADAR') continue;
    for (const [z, x, y] of orbitWarmTiles(source, lat, lon, lowRam)) { prefetchTile(source, z, x, y, lowRam); queued++; }
  }
  return queued;
}

export function prefetchGroundAhead(
  sources: Array<{ source: ImagerySource }>,
  route: ComputedRoute | null,
  progressKm: number,
  lat: number,
  lon: number,
  headingDeg: number,
  effectiveSpeedMps: number,
  lowRam: boolean,
  zoomScale = 1,
  dpr = 1
): void {
  setPrefetchMotion(effectiveSpeedMps);
  if (!sources.length || (typeof document !== 'undefined' && document.hidden) || getNetQueueStats().queued > 56) return;
  // At Mach 1 (343 m/s) 12 km of look-ahead is only ~35 s of travel; keep a
  // longer, denser prefetch so L0 tiles are decoded before the camera arrives.
  setPrefetchConcurrency(effectiveSpeedMps > 180 ? 9 : effectiveSpeedMps > 70 ? 8 : 5);
  const horizonKm = Math.min(80, Math.max(12, (effectiveSpeedMps * 40) / 1000));
  const l0Km = Math.min(24, Math.max(2.6, (effectiveSpeedMps * 16) / 1000));
  const plan: Array<[number, number]> = []; // aheadKm, level
  // Always keep L3 (z9 regional anchor) warm far ahead along the route so zero white/blank flashes can occur even at 8x demo
  for (let k = Math.max(45, horizonKm * 2); k >= 10; k -= 18) plan.push([k, 3]);
  for (let k = Math.max(32, horizonKm); k > 10; k -= 4.5) plan.push([k, 2]);
  for (let k = Math.max(11, l0Km + 3); k > l0Km; k -= 1.4) plan.push([k, 1]);
  // Dense L0 sampling (≤180 m) so Mach-class prefetch never skips a 230 m z17 tile column (blurry rows).
  for (let k = l0Km; k >= 0.1; k -= Math.max(0.12, Math.min(0.18, l0Km / 30))) plan.push([k, 0]);
  const samples: Array<[number, number, number]> = [];
  if (route && route.pointCount > 1) {
    const p = route.polyline;
    const endKm = p[(route.pointCount - 1) * 4 + 3];
    for (const [ahead, level] of plan) {
      const target = progressKm + ahead;
      if (target > endKm) continue;
      let lo = 0, hi = route.pointCount - 2;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (p[(mid + 1) * 4 + 3] < target) lo = mid + 1; else hi = mid; }
      const d0 = p[lo * 4 + 3], d1 = p[(lo + 1) * 4 + 3];
      const t = d1 > d0 ? Math.max(0, Math.min(1, (target - d0) / (d1 - d0))) : 0;
      samples.push([p[lo * 4] + (p[(lo + 1) * 4] - p[lo * 4]) * t, p[lo * 4 + 1] + (p[(lo + 1) * 4 + 1] - p[lo * 4 + 1]) * t, level]);
    }
  } else {
    const cos = Math.max(0.2, Math.cos(lat * D2R));
    for (const [ahead, level] of plan) {
      samples.push([lat + (Math.cos(headingDeg * D2R) * ahead * 1000) / M_PER_DEG, lon + (Math.sin(headingDeg * D2R) * ahead * 1000) / (M_PER_DEG * cos), level]);
    }
  }
  for (const { source } of sources) {
    if (source === 'OPENTOPOMAP' || source === 'USGS_3DEP' || source === 'WEATHER_RADAR') continue;
    const wanted = new Map<string, [number, number, number]>();
    // Per-level quotas: dense L0 sampling used to consume the whole prefetch budget, starving the
    // mid/far levels whose exact tiles never arrived — the persistently blurry background. Quotas keep
    // L1/L2/L3 exact tiles flowing so the background sharpens instead of stretching ancestors.
    const budget = prefetchTileBudget(lowRam);
    const quota = [Math.max(4, Math.floor(budget * 0.5)), Math.max(2, Math.floor(budget * 0.25)), Math.max(2, Math.floor(budget * 0.15)), Math.max(2, budget)];
    const used = [0, 0, 0, 0];
    for (let i = samples.length - 1; i >= 0; i--) {
      const [la, lo, level] = samples[i];
      if (used[level] >= quota[level]) continue;
      const z = lodZoom(source, level, lowRam, effectiveSpeedMps, zoomScale, dpr);
      const [tx, ty] = tileOf(la, lo, z);
      const add = (x: number, y: number) => {
        if (used[level] >= quota[level]) return;
        const k = `${z}/${x}/${y}`;
        if (!wanted.has(k)) { wanted.set(k, [z, x, y]); used[level]++; }
      };
      add(tx, ty);
      if (level <= 2) { add(tx - 1, ty); add(tx + 1, ty); add(tx, ty - 1); add(tx, ty + 1); }
      if (wanted.size >= budget) break;
    }
    const jobs = [...wanted.values()];
    for (const [z, x, y] of jobs.reverse()) prefetchTile(source, z, x, y, lowRam);
    // One coarse coverage anchor per heading or route prediction, including first load at 8×.
    const coarse = samples.find(sample => sample[2] === 3);
    if (coarse) {
      const z = lodZoom(source, 3, lowRam, effectiveSpeedMps, zoomScale, dpr);
      const [x,y] = tileOf(coarse[0], coarse[1], z);
      prefetchTile(source, z, x, y, lowRam);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// 3a. Signed-road network around the camera (offline, all of NA)
// ---------------------------------------------------------------------------------------------
export interface NaRoad3d {
  pts: Float32Array; // lat, lon pairs
  cls: AdvOsmRoadClass;
  name: string;
  /** true when the road runs along the active route (the route ribbon already represents it) */
  alongRoute: boolean;
}
const naEdgeCache = new Map<number, { pts: Float32Array; cls: AdvOsmRoadClass; name: string }>();
let naNearKey = '';
let naNear: NaRoad3d[] = [];
let naDecodeAt = -1e9;

// Hashed ~130 m grid of the active route (densified every ≤ 100 m), built once per route. A road "runs along the
// route" when ≥ 60 % of its vertices fall in (or next to) a route cell. O(vertices) per road instead of
// O(vertices × route points), and results are cached per road until the route changes.
const GRID_DEG = 0.0012;
let gridRoute: ComputedRoute | null = null;
let routeGrid: Set<number> | null = null;
const alongCache = new Map<number, boolean>();
function cellKey(lat: number, lon: number): number {
  const la = Math.floor(lat / GRID_DEG);
  const cos = Math.max(0.2, Math.cos((la + 0.5) * GRID_DEG * D2R));
  return la * 1_000_000 + Math.floor((lon * cos) / GRID_DEG);
}
function ensureRouteGrid(route: ComputedRoute | null): Set<number> | null {
  if (route === gridRoute) return routeGrid;
  gridRoute = route;
  alongCache.clear();
  if (!route || route.pointCount < 2) { routeGrid = null; return null; }
  const p = route.polyline;
  const grid = new Set<number>();
  for (let i = 0; i < route.pointCount - 1; i++) {
    const la0 = p[i * 4], lo0 = p[i * 4 + 1], la1 = p[(i + 1) * 4], lo1 = p[(i + 1) * 4 + 1];
    const segM = Math.hypot((la1 - la0) * M_PER_DEG, (lo1 - lo0) * M_PER_DEG * Math.cos(la0 * D2R));
    const steps = Math.max(1, Math.ceil(segM / 100));
    for (let k = 0; k <= steps; k++) grid.add(cellKey(la0 + ((la1 - la0) * k) / steps, lo0 + ((lo1 - lo0) * k) / steps));
  }
  routeGrid = grid;
  return grid;
}
function nearRoute(e: number, pts: Float32Array, grid: Set<number> | null): boolean {
  if (!grid) return false;
  const hit = alongCache.get(e);
  if (hit !== undefined) return hit;
  let close = 0, total = 0;
  for (let v = 0; v < pts.length; v += 2) {
    total++;
    const la = Math.floor(pts[v] / GRID_DEG);
    const cos = Math.max(0.2, Math.cos((la + 0.5) * GRID_DEG * D2R));
    const lo = Math.floor((pts[v + 1] * cos) / GRID_DEG);
    let found = false;
    for (let dy = -1; dy <= 1 && !found; dy++) for (let dx = -1; dx <= 1 && !found; dx++) if (grid.has((la + dy) * 1_000_000 + lo + dx)) found = true;
    if (found) close++;
  }
  const along = total > 0 && close / total >= 0.6;
  alongCache.set(e, along);
  if (alongCache.size > 6000) alongCache.delete(alongCache.keys().next().value as number);
  return along;
}

/**
 * Natural Earth signed roads within `radiusM` (cached per ~1 km cell). Respects UltraTrac: when the graph has been
 * released from RAM and decoding is not allowed, nothing is decoded just to draw the map.
 */
export function naRoadsNear(lat: number, lon: number, radiusM: number, lowRam: boolean, allowDecode: boolean, route: ComputedRoute | null): NaRoad3d[] {
  if (!isNaGraphLoaded()) {
    const now = performance.now();
    if (allowDecode && now - naDecodeAt > 30_000) {
      naDecodeAt = now;
      setTimeout(() => { try { getNaGraph(); } catch { /* best effort */ } }, 30);
    }
    return [];
  }
  const grid = ensureRouteGrid(route);
  const key = `${Math.round(lat / 0.01)}:${Math.round(lon / 0.01)}:${Math.round(radiusM / 1000)}:${route ? route.pointCount : 0}:${route ? route.totalDistanceKm : 0}`;
  if (key === naNearKey) return naNear;
  const g = getNaGraph();
  const cos = Math.max(0.2, Math.cos(lat * D2R));
  const dLat = radiusM / M_PER_DEG, dLon = dLat / cos;
  const edges = naEdgesInBBox(lon - dLon, lat - dLat, lon + dLon, lat + dLat, lowRam ? 400 : 1200);
  const out: NaRoad3d[] = [];
  for (const e of edges) {
    let r = naEdgeCache.get(e);
    if (!r) {
      const raw = decodeEdge(g, e);
      r = { pts: Float32Array.from(raw), cls: naRoadClassOf(naEdgeType(g, e)), name: naEdgeName(g, e) };
      naEdgeCache.set(e, r);
      const cap = naEdgeCacheCap(lowRam);
      if (naEdgeCache.size > cap) naEdgeCache.delete(naEdgeCache.keys().next().value as number);
    }
    out.push({ ...r, alongRoute: nearRoute(e, r.pts, grid) });
  }
  naNearKey = key;
  naNear = out;
  return out;
}

// ---------------------------------------------------------------------------------------------
// 3b. Landmark index (natural features + towns) for far-field horizon labels
// ---------------------------------------------------------------------------------------------
export interface Landmark {
  name: string;
  /** 'peak' | 'water' | 'rock' | 'valley' | 'park' | 'ice' | 'town' */
  cat: string;
  lat: number;
  lon: number;
  ele: number;
  pop: number;
  /** base importance (higher = more important) */
  imp: number;
}
const LM_CELL = 0.25;
let lmCells: Map<number, Landmark[]> | null = null;
const lmKey = (la: number, lo: number) => Math.floor((la + 90) / LM_CELL) * 4000 + Math.floor((lo + 180) / LM_CELL);
const EXCLUDED_KINDS = new Set(['fuel', 'food', 'emergency', 'hazard', 'city', 'capital', 'service', 'parking', 'airport', 'trek']);

function categorize(sub: string, kind: string): { cat: string; imp: number } {
  if (/Summit|Peak|Spot elevation|Mountain range|Range/i.test(sub) || kind === 'peak') return { cat: 'peak', imp: /range/i.test(sub) ? 3 : 4 };
  if (/River|Lake|Reservoir|Falls|Rapids|waterfall|Canal/i.test(sub)) return { cat: 'water', imp: /River|Lake/.test(sub) ? 4 : 3 };
  if (/Arch|Pillar|Cliff|Crater|Lava/i.test(sub)) return { cat: 'rock', imp: 2.5 };
  if (/Valley|Gap|Pass|Depression/i.test(sub) || kind === 'pass') return { cat: 'valley', imp: 2 };
  if (/Glacier/i.test(sub)) return { cat: 'ice', imp: 3 };
  if (/National Park|NPS|park/i.test(sub) || kind === 'park') return { cat: 'park', imp: 5 };
  return { cat: 'rock', imp: 1.5 };
}

/** Elevation embedded in POI label text (e.g. "2219m \u2022 peak", "4,346 m"). GNIS summits carry none. */
function parseLabelElevation(sub: string | undefined): number {
  if (!sub) return 0;
  const m = /(\d[\d,]*)\s*m\b/i.exec(sub);
  if (!m) return 0;
  const v = Number(m[1].replace(/,/g, ''));
  return Number.isFinite(v) && v > 0 && v < 9000 ? v : 0;
}

function buildLandmarks(): Map<number, Landmark[]> {
  const m = new Map<number, Landmark[]>();
  const add = (l: Landmark) => {
    const k = lmKey(l.lat, l.lon);
    let a = m.get(k);
    if (!a) m.set(k, (a = []));
    a.push(l);
  };
  for (const p of getPoiIndex()) {
    if (EXCLUDED_KINDS.has(p.kind) || !p.name) continue;
    if (!/Natural Earth|GNIS|NPS|River|Lake|Peak|Summit/i.test(p.sub ?? '') && p.kind !== 'peak' && p.kind !== 'pass') continue;
    const { cat, imp } = categorize(p.sub ?? '', p.kind);
    const name = p.name.replace(/\u0000+/g, '').trim();
    if (!name) continue;
    // Recorded elevation wins; label-embedded elevation (viewpoints) is next.
    // GNIS summits without either stay 0 here and get a real DEM sample in horizonPeak.
    const ele = p.ele && p.ele > 0 ? p.ele : parseLabelElevation(p.sub);
    add({ name, cat, lat: p.lat, lon: p.lon, ele, pop: 0, imp });
  }
  const idx = getNaPlaceIndex();
  for (let i = 0; i < idx.names.length; i++) {
    const pop = idx.pop[i];
    add({ name: idx.names[i], cat: 'town', lat: idx.lat[i], lon: idx.lon[i], ele: 0, pop, imp: 2 + Math.log10(Math.max(5000, pop)) - 3.7 });
  }
  return m;
}

let lmNearKey = '';
let lmNear: Landmark[] = [];
/** Landmarks within `radiusKm` of the camera (cached per ~2 km cell). */
export function landmarksNear(lat: number, lon: number, radiusKm: number): Landmark[] {
  const key = `${Math.round(lat / 0.02)}:${Math.round(lon / 0.02)}:${radiusKm}`;
  if (key === lmNearKey) return lmNear;
  if (!lmCells) lmCells = buildLandmarks();
  const cos = Math.max(0.2, Math.cos(lat * D2R));
  const dLat = radiusKm / 111.32, dLon = dLat / cos;
  const out: Landmark[] = [];
  const seen = new Set<number>();
  for (let la = lat - dLat; la <= lat + dLat + LM_CELL; la += LM_CELL) {
    for (let lo = lon - dLon; lo <= lon + dLon + LM_CELL; lo += LM_CELL) {
      const k = lmKey(Math.min(la, lat + dLat), Math.min(lo, lon + dLon));
      if (seen.has(k)) continue; // each landmark lives in exactly one cell → no duplicates
      seen.add(k);
      const cell = lmCells.get(k);
      if (!cell) continue;
      for (const l of cell) {
        const dy = (l.lat - lat) * 111.32, dx = (l.lon - lon) * 111.32 * cos;
        if (dx * dx + dy * dy <= radiusKm * radiusKm) out.push(l);
      }
    }
  }
  lmNearKey = key;
  lmNear = out;
  return out;
}

// ---------------------------------------------------------------------------------------------
// 4. Country lookup (offline) — picks the topo raster with the richest coverage for the area
// ---------------------------------------------------------------------------------------------
const ccCache = new Map<number, string>();
/** ISO country of the nearest GeoNames town (US / CA / MX), cached per 0.25° cell. */
export function countryAt(lat: number, lon: number): string {
  const k = lmKey(lat, lon);
  const hit = ccCache.get(k);
  if (hit) return hit;
  const idx = getNaPlaceIndex();
  const cos = Math.max(0.2, Math.cos(lat * D2R));
  let best = Infinity, cc = 'US';
  for (let i = 0; i < idx.names.length; i++) {
    const dy = idx.lat[i] - lat, dx = (idx.lon[i] - lon) * cos;
    const d = dx * dx + dy * dy;
    if (d < best) { best = d; cc = idx.cc[i]; }
  }
  ccCache.set(k, cc);
  return cc;
}
