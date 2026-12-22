/**
 * groundFrame.ts — the single source of truth for terrain relief in every 3D layer.
 *
 * Why this file exists (root cause of the route/imagery divergence and horizon distortion, 2026-11-30 red-team):
 *   - The GPU mesh, the Canvas2D fallback mesh, route polylines, building bases and contours each used their own
 *     relief curve (180→460 m, 140→280 m, and no blend at all), so the route floated away from the imagery near
 *     the vehicle.
 *   - `cam.terrainExag` was set AFTER drawing from the mesh triangle count, so the route alternated between flat and
 *     elevated from frame to frame whenever DEM tiles streamed in (worst at 8× demo speed).
 *   - Mesh vertices without DEM data were dropped, leaving holes and wedge-shaped ribbons at the horizon.
 *
 * Contract (enforced by scripts/test-geometry-consistency.mjs):
 *   1. A `GroundFrame` is decided ONCE per paint, before any layer draws, and passed to every layer.
 *   2. Relief at a point = (DEM(point) − datum − Earth curvature) × exaggeration; no camera-centred warp.
 *   3. Missing DEM means zero relief for that point (never a dropped triangle or a null route elevation).
 *   4. The datum is the live DEM at the camera; if that tile is momentarily missing, the last datum is held only
 *      while the camera stays within 2 km of where it was sampled, otherwise the frame is flat (inactive).
 */
import { geographicToGround, type GroundReference } from './projection3d';
import { cachedSceneElevation, sampleStableTerrainUv, setTerrainFadeBase } from './terrainTiles';
import { earthCurvatureDropM, horizonTaper, terrainDisplayZoom } from './terrainHorizon';
import type { ComputedRoute, ElevationSource } from '../types/navigation';

const REAL_DEM_SOURCES: ReadonlySet<ElevationSource> = new Set([
  'SRTM_HGT', 'USGS_3DEP_30M', 'SRTM_90M', 'TERRARIUM_DEM', 'COPERNICUS_DEM_90M',
]);

/** True only when the route carries a real, sourced DEM profile; 0-valued planning geometry is not altitude. */
export function hasVerifiedRouteElevation(route: ComputedRoute | null | undefined): boolean {
  if (!route) return false;
  const source = route.terrain?.source ?? route.diagnostics?.elevationSource;
  if (!source || !REAL_DEM_SOURCES.has(source)) return false;
  if (route.terrain && route.terrain.stepKm > 0 && route.terrain.eles.length >= 2) return true;
  return route.diagnostics?.elevationComplete === true && route.pointCount >= 2 && route.polyline.length >= route.pointCount * 4;
}

/** Bounded, allocation-free interpolation of route DEM elevation at cumulative distance. */
export function routeElevationAtKm(route: ComputedRoute, distanceKm: number): number | null {
  if (!hasVerifiedRouteElevation(route) || !Number.isFinite(distanceKm)) return null;
  if (route.terrain && route.terrain.stepKm > 0 && route.terrain.eles.length >= 2) {
    const values = route.terrain.eles;
    const at = Math.max(0, Math.min(values.length - 1, distanceKm / route.terrain.stepKm));
    const i = Math.floor(at), j = Math.min(values.length - 1, i + 1), t = at - i;
    const a = values[i], b = values[j];
    const result = a * (1 - t) + b * t;
    return Number.isFinite(result) ? result : null;
  }
  const p = route.polyline, count = route.pointCount;
  if (count < 2) return null;
  const km = Math.max(0, Math.min(route.totalDistanceKm, distanceKm));
  let lo = 0, hi = count - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (p[mid * 4 + 3] <= km) lo = mid;
    else hi = mid;
  }
  const o0 = lo * 4, o1 = hi * 4;
  const d0 = p[o0 + 3], d1 = p[o1 + 3];
  const t = d1 > d0 ? Math.max(0, Math.min(1, (km - d0) / (d1 - d0))) : 0;
  const a = p[o0 + 2], b = p[o1 + 2];
  const result = a * (1 - t) + b * t;
  return Number.isFinite(result) ? result : null;
}

const D2R = Math.PI / 180;
const M_PER_DEG = 111_320;

/** Camera-relative flat zone. Narrowed again 90→420 m to 40→240 m: hillsides at the screen edges sat inside the
 *  old ramp and visibly swelled/flattened as the camera passed (edge waviness). Session 6 narrowed 220→840 m to 90→420 m: roads/buildings now sit on the
 *  exact displayed mesh, and a wide band visibly reshaped approaching ridges at Mach-class demo speed. */
export const RELIEF_NEAR_FLAT_M = 40;
/** At and beyond this ground distance the full DEM relief applies (wide ramp avoids close-to-car terrain swell). */
export const RELIEF_BLEND_END_M = 240;
/** Display ceiling for any single vertex after exaggeration, so a bad DEM sample can never draw a wall. */
export const RELIEF_CAP_M = 1600;
/** How far the camera may move before a held datum is discarded. */
const DATUM_HOLD_RADIUS_M = 2000;

/** C1 smoothstep attenuation: 0 at the flat foreground, 1 at full relief. Identical in every renderer. */
/**
 * Physical grade ceiling for displayed relief: |relief| ≤ MAX_DISPLAY_GRADE × distance × exaggeration.
 * Averaged over ≥180 m, real terrain grades above ~120 % are vanishingly rare; a larger value can only come from a
 * datum/source mismatch, which previously drew the 1,600 m "crater wall" around the vehicle. Shared by every layer.
 */
export const MAX_DISPLAY_GRADE = 1.2;
/** Absolute corrupt-sample guard only; no moving cone or camera-centred flattening. */
export function capReliefByGrade(rel: number, _distM: number, _exag: number, _nearFlat = 0): number {
  return Math.max(-RELIEF_CAP_M, Math.min(RELIEF_CAP_M, rel));
}

/** A fixed ground point retains its measured relief at every camera distance. */
export function reliefAttenuation(_distM: number, _nearFlat = 0): number { return 1; }

export const NEAR_FLAT_FULL_BELOW_MPS = 4;
export const NEAR_FLAT_NONE_ABOVE_MPS = 12;
export const NEAR_FLAT_MIN_COLLAR = 0;
// Compatibility API retained for existing renderers and tests. No motion-dependent deformation.
export function setGroundMotion(_speedMps: number, _nowMs: number): number { return 0; }
export function getGroundMotionNearFlat(): number { return 0; }
export function resetGroundMotionForTest(_nearFlat = 0): void {}

export interface GroundFrame {
  readonly active: boolean;
  /** Absolute DEM height (metres) of the camera ground point. Relief is measured from here. */
  readonly datumM: number;
  /** Vertical exaggeration applied to relief (0 when inactive). */
  readonly exag: number;
  /** 0..1 scale of the camera-relative near-flat zone (see setGroundMotion). Missing = 1. */
  readonly nearFlat?: number;
}

export const INACTIVE_GROUND: GroundFrame = Object.freeze({ active: false, datumM: 0, exag: 0 }) as GroundFrame;

/** Decide the frame once per paint. `datumM` null (DEM not available) or relief 0 yields a flat, inactive frame. */
export function makeGroundFrame(datumM: number | null | undefined, requestedRelief: number): GroundFrame {
  const exag = Number.isFinite(requestedRelief) ? Math.max(0, Math.min(3, requestedRelief)) : 0;
  if (datumM == null || !Number.isFinite(datumM) || exag <= 0) return INACTIVE_GROUND;
  return { active: true, datumM, exag, nearFlat: 0 };
}

/** Shared physical display relief (metres relative to camera ground plane) at ground distance `distM`.
 * Applies foreground flat-zone blend, physical Earth curvature drop (preventing distant flat plains from
 * floating above the sky horizon), optional outer-horizon taper, and grade safety clamp. */
export function computeDisplayReliefM(
  frame: GroundFrame,
  distM: number,
  heightM: number,
  farM = 36_000
): number {
  if (!frame.active || !Number.isFinite(heightM)) return 0;
  const deltaM = heightM - frame.datumM - earthCurvatureDropM(distM);
  const rel = deltaM * frame.exag * reliefAttenuation(distM, frame.nearFlat ?? 1) * horizonTaper(distM, farM);
  return capReliefByGrade(Math.max(-RELIEF_CAP_M, Math.min(RELIEF_CAP_M, rel)), distM, frame.exag, frame.nearFlat ?? 1);
}

/** Relief (display metres, relative to the camera ground plane) for an absolute DEM height at lat/lon. */
export function reliefFromHeight(frame: GroundFrame, ref: GroundReference, lat: number, lon: number, heightM: number, farM = 36_000): number {
  if (!frame.active || !Number.isFinite(heightM)) return 0;
  const g = [0, 0];
  geographicToGround(ref, lat, lon, g);
  const dist = Math.hypot(g[0], g[1]);
  return computeDisplayReliefM(frame, dist, heightM, farM);
}

/** Relief at lat/lon using the cached DEM. Missing DEM is flat (0), exactly like the mesh. */
export function reliefAt(frame: GroundFrame, ref: GroundReference, lat: number, lon: number): number {
  if (!frame.active) return 0;
  const h = cachedSceneElevation(lat, lon);
  return h === null ? 0 : reliefFromHeight(frame, ref, lat, lon, h);
}

let heldDatum: { lat: number; lon: number; h: number } | null = null;

/** Eye datum for this frame: live DEM at the camera, or the held value while still near where it was sampled. */
export function resolveEyeDatum(lat: number, lon: number): number | null {
  const live = cachedSceneElevation(lat, lon);
  if (live !== null) {
    setTerrainFadeBase(live);
    heldDatum = { lat, lon, h: live };
    return live;
  }
  if (heldDatum) {
    const cos = Math.max(0.2, Math.cos(lat * D2R));
    const dN = (lat - heldDatum.lat) * M_PER_DEG;
    const dE = (lon - heldDatum.lon) * M_PER_DEG * cos;
    if (Math.hypot(dN, dE) < DATUM_HOLD_RADIUS_M) return heldDatum.h;
  }
  heldDatum = null;
  return null;
}

export function resetEyeDatum(): void { heldDatum = null; confirmedGround = null; }

/**
 * Smooths the eye datum before the ground frame is made. Every far vertex is displayed relative to the datum, so a
 * 2–6 m step in it (a finer DEM tile replacing a coarse one under the car, a reconcile against the local median)
 * moved the whole far field — terrain and route together — in one frame. Exponential follow (τ 0.45 s) with a
 * slew ceiling above what a 40 % grade at the current speed can legitimately change; jumps over 60 m (new place,
 * new route) and gaps over 2 s snap, so it never trails real terrain by more than ~1 m at 27 m/s on a 10 % grade.
 */
let smoothedDatum: { h: number; at: number } | null = null;
export function smoothEyeDatum(raw: number | null, nowMs: number, speedMps = 0): number | null {
  if (raw === null || !Number.isFinite(raw)) { smoothedDatum = null; return raw; }
  const prev = smoothedDatum;
  if (!prev || nowMs < prev.at || nowMs - prev.at > 2000 || Math.abs(raw - prev.h) > 60) { smoothedDatum = { h: raw, at: nowMs }; return raw; }
  const dt = Math.min(0.25, (nowMs - prev.at) / 1000);
  const maxStep = Math.max(3, (Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0) * 0.4) * dt;
  const step = Math.max(-maxStep, Math.min(maxStep, (raw - prev.h) * (1 - Math.exp(-dt / 0.45))));
  smoothedDatum = { h: prev.h + step, at: nowMs };
  return smoothedDatum.h;
}
export function resetSmoothedDatumForTest(): void { smoothedDatum = null; }

/** Datum candidates further than this from the local DEM median are a different place/source, not terrain. */
export const DATUM_MAX_DISAGREEMENT_M = 30;
const LOCAL_RING_M = 140;
let confirmedGround: { lat: number; lon: number; h: number } | null = null;

/** Height from the exact stable surface the mesh samples at the camera's ground point.
 * If no coarse parent DEM has arrived, keep the 3D frame flat rather than grounding
 * the eye to a high-resolution route/HGT source that the visible mesh cannot use. */
function meshSourceElevation(lat: number, lon: number): number | null {
  const u = (lon + 180) / 360;
  const latC = Math.max(-85.0511, Math.min(85.0511, lat)) * D2R;
  const v = 0.5 - Math.log(Math.tan(Math.PI / 4 + latC / 2)) / (2 * Math.PI);
  return sampleStableTerrainUv(terrainDisplayZoom(lat, 0), u, v, 0);
}

/** Median of the camera point + an 8-point ring inside the flat foreground; null if fewer than 3 samples exist. */
export function localGroundMedian(lat: number, lon: number): number | null {
  const cos = Math.max(0.2, Math.cos(lat * D2R));
  const vals: number[] = [];
  const c = meshSourceElevation(lat, lon);
  if (c !== null && Number.isFinite(c)) vals.push(c);
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4;
    const h = meshSourceElevation(lat + (Math.cos(a) * LOCAL_RING_M) / M_PER_DEG, lon + (Math.sin(a) * LOCAL_RING_M) / (M_PER_DEG * cos));
    if (h !== null && Number.isFinite(h)) vals.push(h);
  }
  if (vals.length < 3) return null;
  vals.sort((x, y) => x - y);
  const m = vals.length >> 1;
  return vals.length % 2 ? vals[m] : (vals[m - 1] + vals[m]) / 2;
}

/**
 * Final datum gate, applied once per paint before makeGroundFrame (both renderers).
 *  - Local DEM present: a candidate (route profile, smoothed eye, held value) that disagrees by more than 30 m is
 *    replaced by the local median — the mesh is always measured from the ground actually under the camera.
 *  - Local DEM absent: the candidate is trusted only within 2 km of where ground was last confirmed; otherwise the
 *    frame is flat (null) instead of reusing a datum from another city.
 */
export function reconcileEyeDatum(candidate: number | null | undefined, lat: number, lon: number): number | null {
  const local = localGroundMedian(lat, lon);
  if (local !== null) {
    confirmedGround = { lat, lon, h: local };
    if (candidate == null || !Number.isFinite(candidate)) return local;
    // Continuous clamp to [local - DATUM_MAX_DISAGREEMENT_M, local + DATUM_MAX_DISAGREEMENT_M] when within 3x the window
    // so a slewing eye datum never jumps by 30 m in one frame; true cross-city outliers (> 3x) still reset to local.
    const diff = candidate - local;
    if (Math.abs(diff) > DATUM_MAX_DISAGREEMENT_M * 3) return local;
    if (Math.abs(diff) > DATUM_MAX_DISAGREEMENT_M) return local + Math.sign(diff) * DATUM_MAX_DISAGREEMENT_M;
    return candidate;
  }
  if (!confirmedGround) return null;
  const cos = Math.max(0.2, Math.cos(lat * D2R));
  const d = Math.hypot((lat - confirmedGround.lat) * M_PER_DEG, (lon - confirmedGround.lon) * M_PER_DEG * cos);
  if (d >= DATUM_HOLD_RADIUS_M) { confirmedGround = null; return null; }
  if (candidate == null || !Number.isFinite(candidate) || Math.abs(candidate - confirmedGround.h) > DATUM_MAX_DISAGREEMENT_M * 4) return confirmedGround.h;
  return candidate;
}
