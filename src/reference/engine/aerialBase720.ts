/**
 * Aerial720 — non-generative satellite BASE-imagery reconstruction policy.
 *
 * Existing satellite tiles remain byte-for-byte untouched. The GPU displays the native source in a framebuffer with
 * at least 1280×720 *output pixel count* on non-low-RAM, non-AOD viewports. Where source tiles must be enlarged,
 * a five-sample, alpha-gated, source-envelope-clamped edge-aware reconstruction is applied in the WebGL drape.
 * On desktop or explicitly selected 512 MB profile when stationary, the existing off-main-thread 2× resampler may
 * refine a few exact L0 tiles into 512 px atlas slots. Neither path can recover absent source details (source imagery
 * resolution/capture dates vary); output pixel count is NOT photographic or map-data accuracy.
 */

export const AERIAL720_OUTPUT_PIXELS = 1280 * 720;
export const AERIAL720_MAX_DPR = 3;
/** Target backing-store ceilings; native canvases/GPU allocations are separate. */
export const AERIAL_MAX_OUTPUT_PIXELS = 2_621_440; // 10 MiB for one RGBA surface
export const AERIAL_MAX_COMPACT_PIXELS = 786_432; // 3 MiB for one RGBA surface
export type AerialBaseSource = 'ESRI_SAT' | 'USGS_IMAGERY';

export function isAerialBaseSource(source: string): source is AerialBaseSource {
  return source === 'ESRI_SAT' || source === 'USGS_IMAGERY';
}

export interface Aerial720Output {
  dpr: number;
  widthPx: number;
  heightPx: number;
  outputPixels: number;
  atLeast720pOutput: boolean;
  /** True only for an output framebuffer; never a statement about native source resolution. */
  sourceResolutionProven: false;
}

/**
 * Avoids upgrading Series 6, AOD, UltraTrac, or data-saving sessions. For a watch Ultra at 410×502 and 2.5× retina,
 * the existing 1025×1255 ≈1.29 MP framebuffer already exceeds 720p pixel count; no extra allocation is made.
 */
export function aerial720Output(
  width: number,
  height: number,
  requestedDpr: number,
  lowRam: boolean,
  inactive: boolean,
  saveData = false,
): Aerial720Output {
  const w = Math.max(1, Math.round(width)), h = Math.max(1, Math.round(height));
  const baseDpr = Math.max(1, Number.isFinite(requestedDpr) ? requestedDpr : 1);
  const eligible = !lowRam && !inactive && !saveData;
  const minDpr = Math.sqrt(AERIAL720_OUTPUT_PIXELS / (w * h));
  const desiredDpr = eligible ? Math.min(AERIAL720_MAX_DPR, Math.max(baseDpr, minDpr)) : baseDpr;
  const limit = lowRam || inactive || saveData ? AERIAL_MAX_COMPACT_PIXELS : AERIAL_MAX_OUTPUT_PIXELS;
  const dpr = Math.min(desiredDpr, Math.sqrt(limit / (w * h)));
  let widthPx = Math.max(1, Math.round(w * dpr)), heightPx = Math.max(1, Math.round(h * dpr));
  if (widthPx * heightPx > limit) {
    widthPx = Math.max(1, Math.floor(w * dpr)); heightPx = Math.max(1, Math.floor(h * dpr));
  }
  return { dpr, widthPx, heightPx, outputPixels: widthPx * heightPx,
    atLeast720pOutput: widthPx * heightPx >= AERIAL720_OUTPUT_PIXELS, sourceResolutionProven: false };
}

/**
 * Mach 1.3 atlas footprint. Gutter L0 gains one real tile per edge; coarser L2/L3 lose one each.
 * 4²+4²+4²+4² = 64 baseline slots; 5²+4²+3²+3² = 59 at speed, so no larger
 * decoded-tile cap is needed to protect the screen corners from border-clamp distortion.
 */
export function aerial720AtlasTileCount(level: number, normalN: number, lowRam: boolean, speedMps: number, aerial: boolean, wideViewport = false): number {
  if (!aerial || lowRam || normalN >= 8) return normalN;
  // Widescreen desktop viewports (>720 px) see ~850 m left-to-right in 3D: give L0 an extra tile column so the
  // square L0 atlas boundary stays outside the left/right screen edges instead of shimmering across them.
  const baseN = wideViewport && level === 0 && normalN < 6 ? normalN + 1 : normalN;
  if (speedMps <= 180) return baseN;
  return level === 0 ? Math.min(6, baseN + 1) : level >= 2 ? Math.max(3, normalN - 1) : normalN;
}

/** Native 2× worker atlas slots are deliberately desktop-only (or explicit Ultra 512) and stationary/slow —
 * and only after the refinement worker has proven it delivers. Before the first refined bitmap lands,
 * 512 px slots hold 2×-upscaled 256 px sources beside refined neighbours: the reported sharp/blurry
 * checkerboard. Native 256 px slots stay sharp while refinement warms up or when the worker is broken. */
export function aerial720AtlasTilePx(source: string, level: number, lowRam: boolean, viewportWidth: number, speedMps: number, profile: string, refinementProven = false): 256 | 512 {
  const eligible = isAerialBaseSource(source) && level === 0 && !lowRam && Number.isFinite(speedMps)
    && speedMps < 28 && (viewportWidth > 600 || profile === 'ULTRA_512M') && refinementProven;
  return eligible ? 512 : 256;
}

/** Strength of the GPU's conservative five-sample source-aware reconstruction (zero on tiny/AOD profiles). */
export function aerial720ShaderGain(source: string, lowRam: boolean, inactive: boolean, speedMps: number, exact: number, upscaled: number): number {
  if (!isAerialBaseSource(source) || lowRam || inactive) return 0;
  const total = Math.max(1, exact + upscaled);
  const upscaledShare = Math.max(0, Math.min(1, upscaled / total));
  // More conservative for exact native imagery; slight extra anti-blocking only where old/source ancestor tiles stretch.
  const speedFactor = Math.min(1, Math.max(0, speedMps) / 180);
  return Math.min(0.34, Math.round((0.16 + 0.08 * upscaledShare + 0.06 * speedFactor) * 1000) / 1000);
}

/**
 * Pure counterpart of the GPU's local RGB envelope guard. The reconstruction cannot leave the range of the
 * source centre + four neighbours; an empty neighbour must NOT be read as black or blended over its seam.
 */
export function clampReconstructedChannel(value: number, center: number, neighbours: readonly number[], neighbourAlphas: readonly number[]): number {
  if (neighbours.length !== neighbourAlphas.length || neighbourAlphas.some((a) => a < 0.98)) return center;
  const lo = Math.min(center, ...neighbours), hi = Math.max(center, ...neighbours);
  return Math.max(lo, Math.min(hi, value));
}
