/** Ground-plane horizon in metres, from virtual camera height (not GPS altitude above sea level).
 * One range drives the imagery, projection, coarse DEM and both mesh renderers. Never expand
 * high-resolution road/building queries to this range. */
export const EARTH_RADIUS_M = 6_371_008.8;

export function terrainHorizonM(heightM: number): number {
  const h = Math.max(1, Math.min(1500, Number.isFinite(heightM) ? heightM : 98));
  return Math.max(16000, Math.ceil(Math.sqrt(h * (2 * EARTH_RADIUS_M + h)) / 1000) * 1000);
}

/** An eye's 36 km geometric horizon is NOT the limit for an elevated Appalachian ridge.
 * Budget another 40 km of low-resolution DEM for peaks above the observer, without claiming
 * that flat ground beyond the physical horizon is visible. Earth curvature + atmospheric
 * fade keep unseen terrain below the skyline. A stable range avoids distance changing
 * abruptly when a DEM tile arrives midway through a drive. */
export function terrainRenderRangeM(heightM: number): number {
  return Math.min(90_000, terrainHorizonM(heightM) + 40_000);
}

/** Shared, continuous screen-space DEM octave for roads, buildings and both mesh renderers.
 * The previous GPU mesh selected zoom from ring spacing while road ribbons always used z12;
 * across steep Bluefield WV slopes those DIFFERENT elevations placed a route metres above
 * or below the ground. This function uses the same zoom at the same distance everywhere. */
export function terrainDisplayZoom(lat: number, distM: number): number {
  return demZoomForSpacing(lat, Math.max(24, distM * 0.035));
}

/** Retain close detail; extra logarithmic rings cover the far field at a fixed vertex budget. */
export function terrainRingM(i: number, rings: number, far: number): number {
  const split = Math.floor((rings - 1) * 0.64), mid = Math.min(4500, far * 0.28);
  return i <= split ? 180 * (mid / 180) ** (i / split) : mid * (far / mid) ** ((i - split) / (rings - 1 - split));
}

/** Physical Earth curvature drop (metres) at ground distance `distM` from the camera tangent plane.
 * Prevents flat/gently-sloping plateaus 20–36 km away from floating unrealistically above the sky horizon,
 * while true mountain ranges (+500..3000 m) rise naturally at their true geographic bearings. */
export function earthCurvatureDropM(distM: number): number {
  if (!Number.isFinite(distM) || distM <= 0) return 0;
  return (distM * distM) / (2 * EARTH_RADIUS_M);
}

/** Smooth C1 taper over the final 14% of the horizon range so terrain meets the geometric horizon seamlessly
 * instead of popping over a hard far-clipping edge. */
export function horizonTaper(distM: number, farM: number): number {
  if (!Number.isFinite(distM) || !Number.isFinite(farM) || farM <= 0) return 1;
  const start = farM * 0.86;
  if (distM <= start) return 1;
  if (distM >= farM) return 0;
  const u = (farM - distM) / (farM - start);
  return u * u * (3 - 2 * u);
}

/** Continuous Nyquist-matched Terrarium DEM zoom for a mesh ring whose sample spacing is `spacingM` metres.
 * Sampling a 24 m z12 DEM with vertices spaced 1,500 m apart causes mountain ridges to wave up and down as
 * camera-relative vertices slide across narrow valleys. Matching DEM octave to vertex spacing (trilinearly
 * blended in terrainTiles.ts) eliminates sub-grid swimming AND tile-border cliffs. */
export function demZoomForSpacing(lat: number, spacingM: number): number {
  const cos = Math.max(0.07, Math.cos((lat * Math.PI) / 180));
  const mPerWorld = 40_075_016.686 * cos;
  const ideal = Math.log2(mPerWorld / (256 * Math.max(24, spacingM * 0.85)));
  return Math.max(6, Math.min(12, ideal));
}

/** Choose one parent zoom whose few tiles cover the complete rotating view, also at northern latitudes. */
export function horizonZoom(lat: number, far: number): number {
  return Math.max(4, Math.min(9, Math.floor(Math.log2(40075016.686 * Math.max(0.07, Math.cos(lat * Math.PI / 180)) / (far * 1.75)))));
}
