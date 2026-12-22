/** v2: the default changed from 1.5× to 1× (true scale). A v1 value could be a never-touched default, so it is not migrated. */
export const TERRAIN_RELIEF_KEY = 'advosm-terrain-relief-v2';
export const TERRAIN_VERTICAL_EXAGGERATION = 1;
export const TERRAIN_DISPLAY_STEPS = [0, 0.5, 1, 1.5, 2, 3] as const;

/** User-facing multiplier is clamped to a documented display range; it never changes stored elevations. */
export function normalizeTerrainRelief(value: number): number {
  if (!Number.isFinite(value)) return TERRAIN_VERTICAL_EXAGGERATION;
  return Math.max(0, Math.min(3, Math.round(value * 10) / 10));
}

export function terrainRelativeHeight(groundElevationM: number | null, eyeElevationM: number | null, exaggeration = 1): number | null {
  if (groundElevationM === null || eyeElevationM === null || !Number.isFinite(groundElevationM) || !Number.isFinite(eyeElevationM)) return null;
  return (groundElevationM - eyeElevationM) * normalizeTerrainRelief(exaggeration);
}

/**
 * Slew camera elevation toward the measured local terrain surface.
 * Only an explicit camera reposition may snap. A large DEM/tile change is not
 * evidence of a teleport and must not move the entire rendered world in one frame.
 */
export const MAX_TERRAIN_EYE_RATE_MPS = 24;
export function terrainEyeRateLimitMps(speedMps: number): number {
  const speed = Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0;
  // Keep the stationary datum under 2 m/s to avoid visible scene bob, while
  // allowing a faster vehicle to follow real road grade up to a 24 m/s ceiling.
  return Math.min(MAX_TERRAIN_EYE_RATE_MPS, 2 + speed * 0.05);
}

export function advanceTerrainEye(
  currentM: number | null,
  targetM: number | null,
  dtSec: number,
  snap = false,
  speedMps = 0,
): number | null {
  if (!Number.isFinite(currentM ?? NaN)) return Number.isFinite(targetM ?? NaN) ? targetM : null;
  if (!Number.isFinite(targetM ?? NaN)) return currentM;
  if (snap) return targetM;
  const dt = Math.max(0, Math.min(0.25, Number.isFinite(dtSec) ? dtSec : 0));
  const delta = targetM! - currentM!;
  const maxDelta = dt * terrainEyeRateLimitMps(speedMps);
  // First-order low-pass and rate limit both apply, including to large DEM
  // disagreements. The old >120 m shortcut snapped on a bad/tile-boundary
  // sample and made the whole background appear to ripple.
  const want = delta * (1 - Math.exp(-dt / 0.22));
  const step = Math.abs(want) > maxDelta ? Math.sign(delta) * maxDelta : want;
  return Math.abs(delta) < 0.02 ? targetM : currentM! + step;
}
