/**
 * aerialVisionParser.ts — Real-time, strictly honest aerial pavement & lane-stripe analyzer.
 *
 * Reads already-decoded aerial tile pixels (ESRI_SAT / USGS_IMAGERY; zero extra fetches) along a
 * perpendicular cross-section behind an approach point. Estimates paved carriageway width and
 * bright longitudinal divider stripe count from observed pixels.
 *
 * SAFETY & HONESTY INVARIANT:
 * - Aerial pixels CANNOT prove legal turn-lane arrows, time-based HOV/reversible rules, or current
 *   construction closures (imagery may be outdated, shadowed, or occluded by overpasses/trees).
 * - Output is ALWAYS flagged `source: 'AERIAL_PIXEL_ESTIMATE'` and `isLegalRequirement: false`.
 * - It must NEVER overwrite verified OSM `turn:lanes` or claim 100% legal lane accuracy.
 */
import { readDecodedTileRgba, type ImagerySource } from './imageryCache';
import { citySectorsIntersecting } from './cityStore';

const D2R = Math.PI / 180;
const M_PER_DEG = 111_320;
const EARTH_CIRC_M = 40_075_016.686;

export interface AerialLaneObservation {
  source: 'AERIAL_PIXEL_ESTIMATE';
  /** Always false: aerial imagery cannot certify legal lane requirements. */
  isLegalRequirement: false;
  imagerySource: ImagerySource;
  zoom: number;
  metersPerPx: number;
  pavedWidthM: number;
  observedStripes: number;
  /** Driving lanes in one direction (shoulders are NOT counted here). */
  estimatedLanes: number;
  driveLanesPerDirection: number;
  shoulderEachSide: boolean;
  visualTotalLanes: number;
  shoulderWidthEachM: number;
  laneLayoutBasis: LaneLayoutBasis;
  occlusionRatio: number;
  /** Capped at 0.85 — aerial pixel analysis is never 100% certain. */
  confidence: number;
  warning: string;
}

export type LaneLayoutBasis = 'RURAL_SHOULDER_PATTERN' | 'RURAL_SHOULDER_PRIOR' | 'URBAN_NO_SHOULDER' | 'WIDTH_ONLY';

export interface LaneLayout {
  /** Through lanes in ONE direction (interior dividers + 1). */
  driveLanesPerDirection: number;
  /** A paved emergency / shoulder strip is present on each side of the carriageway. */
  shoulderEachSide: boolean;
  /** Visual total across both directions: 2 × driveLanesPerDirection + 2 when shoulders are present. */
  visualTotalLanes: number;
  /** Paved width per side not explained by the driving lanes (metres). */
  shoulderWidthEachM: number;
  basis: LaneLayoutBasis;
}

export interface LaneContext {
  /** true = inside a mapped city main-street sector, false = outside, null = unknown. */
  urban: boolean | null;
}

/** Real-world lane-width reference (FHWA / AASHTO standard through lane ~3.5 m). */
const STD_LANE_M = 3.5;

/**
 * Lane layout from what the aerial pixels show, with the context rule set the product requires:
 *  - 6 visual lanes in rural terrain are almost always 2 through lanes per direction + one emergency/shoulder
 *    pullover lane on each side (RURAL_SHOULDER_PATTERN; a narrower paved edge is a weaker RURAL_SHOULDER_PRIOR).
 *  - 6 visual lanes inside a city main-street sector are usually 3 + 3 with no emergency shoulder (URBAN_NO_SHOULDER).
 *  - With no context the width alone decides, with a stricter shoulder threshold (WIDTH_ONLY).
 * Pure function: no DOM, no network, fully unit-tested in scripts/test-lane-layout.mjs.
 */
export function classifyLaneLayout(input: { pavedWidthM: number; interiorDividers: number; urban: boolean | null }): LaneLayout {
  const perDirection = Math.max(1, Math.min(4, Math.round(input.interiorDividers) + 1));
  const spare = input.pavedWidthM - perDirection * STD_LANE_M;
  const eachSide = Math.max(0, Math.round((spare / 2) * 10) / 10);
  let shoulder = false;
  let basis: LaneLayoutBasis;
  if (input.urban === true) {
    basis = 'URBAN_NO_SHOULDER';
    shoulder = eachSide >= 3.0; // only a wide parking / turn-out strip counts inside a city
  } else if (input.urban === false) {
    if (eachSide >= 1.6) { basis = 'RURAL_SHOULDER_PATTERN'; shoulder = true; }
    else if (eachSide >= 0.8) { basis = 'RURAL_SHOULDER_PRIOR'; shoulder = true; } // narrow paved edge, rural prior
    else basis = 'RURAL_SHOULDER_PATTERN';
  } else {
    basis = 'WIDTH_ONLY';
    shoulder = eachSide >= 2.5;
  }
  return {
    driveLanesPerDirection: perDirection,
    shoulderEachSide: shoulder,
    visualTotalLanes: perDirection * 2 + (shoulder ? 2 : 0),
    shoulderWidthEachM: eachSide,
    basis,
  };
}

/** Urban context from the bundled city main-street index (index only: no chunk is fetched for this check). */
export function isUrbanAt(lat: number, lon: number): boolean {
  return citySectorsIntersecting(lat - 0.002, lon - 0.002, lat + 0.002, lon + 0.002).length > 0;
}

export interface PixelSampler {
  metersPerPx: number;
  /** Sample RGBA at (eastM, northM) offset from origin, returning null if out of bounds. */
  sampleAt(eastM: number, northM: number): [number, number, number, number] | null;
}

function latLonToWorldFrac(lat: number, lon: number): [number, number] {
  const sl = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * D2R);
  return [(lon + 180) / 360, 0.5 - Math.log((1 + sl) / (1 - sl)) / (4 * Math.PI)];
}

/** Build a local metric RGBA sampler over decoded tiles around `(lat, lon)` at zoom `z`. */
export function createDecodedTileSampler(
  source: ImagerySource,
  lat: number,
  lon: number,
  zoom: number
): PixelSampler | null {
  const cosLat = Math.max(0.15, Math.cos(lat * D2R));
  const scale = 2 ** zoom;
  const metersPerPx = (EARTH_CIRC_M * cosLat) / (scale * 256);
  const [u0, v0] = latLonToWorldFrac(lat, lon);
  const cx = Math.floor(u0 * scale);
  const cy = Math.floor(v0 * scale);
  // Check center tile exists in memory before scanning neighbors (zero network fetches).
  if (!readDecodedTileRgba(source, zoom, cx, cy)) return null;
  const localTiles = new Map<string, { data: Uint8ClampedArray; width: number; height: number } | null>();

  const getTile = (tx: number, ty: number) => {
    const k = `${tx}/${ty}`;
    if (localTiles.has(k)) return localTiles.get(k) ?? null;
    const t = readDecodedTileRgba(source, zoom, tx, ty);
    localTiles.set(k, t);
    return t;
  };

  return {
    metersPerPx,
    sampleAt(eastM: number, northM: number) {
      const sLat = lat + northM / M_PER_DEG;
      const sLon = lon + eastM / (M_PER_DEG * cosLat);
      const [u, v] = latLonToWorldFrac(sLat, sLon);
      const gx = u * scale * 256;
      const gy = v * scale * 256;
      const tx = Math.floor(gx / 256);
      const ty = Math.floor(gy / 256);
      const tile = getTile(tx, ty);
      if (!tile) return null;
      const px = Math.max(0, Math.min(255, Math.floor(gx - tx * 256)));
      const py = Math.max(0, Math.min(255, Math.floor(gy - ty * 256)));
      const o = (py * tile.width + px) * 4;
      return [tile.data[o], tile.data[o + 1], tile.data[o + 2], tile.data[o + 3]];
    },
  };
}

/** Classify whether an RGB pixel looks like paved asphalt/concrete (low chroma, non-vegetated, non-deep-shadow). */
export function isPavementPixel(r: number, g: number, b: number): boolean {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const sat = max > 0 ? (max - min) / max : 0;
  const exG = (2 * g - r - b) / 255;
  // Asphalt / sun-bleached concrete / lane paint: moderate-to-high luminance, low saturation, not green vegetation
  return luma >= 48 && luma <= 252 && sat <= 0.28 && exG < 0.065;
}

/** Classify bright painted lane markings (white or yellow road paint). */
export function isLaneMarkingPixel(r: number, g: number, b: number, localBgLuma: number): boolean {
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const sat = max > 0 ? (max - min) / max : 0;
  const isWhiteStripe = luma >= Math.max(150, localBgLuma + 26) && sat <= 0.18;
  const isYellowStripe = r >= 150 && g >= 130 && b <= 115 && (r - b) >= 42 && luma >= localBgLuma + 16;
  return isWhiteStripe || isYellowStripe;
}

/**
 * Pure pixel cross-section analyzer (testable offline & in Node without DOM).
 * Scans perpendicular to `headingDeg` across `±halfWidthM` averaged over `alongSamples` longitudinal slices.
 */
export function analyzeApproachFromSampler(
  sampler: PixelSampler,
  headingDeg: number,
  imagerySource: ImagerySource,
  zoom: number,
  context: LaneContext = { urban: null }
): AerialLaneObservation | null {
  const rad = headingDeg * D2R;
  const fwdE = Math.sin(rad), fwdN = Math.cos(rad);
  const rightE = Math.cos(rad), rightN = -Math.sin(rad);

  const halfW = 20;
  const stepM = Math.max(0.35, Math.min(0.85, sampler.metersPerPx * 0.9));
  const bins = Math.floor((halfW * 2) / stepM) + 1;
  const alongOffsets = [-34, -26, -20, -14, -8];

  const pavementHits = new Float32Array(bins);
  const lumaSum = new Float32Array(bins);
  const stripeHits = new Float32Array(bins);
  const sampleCounts = new Float32Array(bins);
  let totalSamples = 0;
  let occludedSamples = 0;

  for (let bi = 0; bi < bins; bi++) {
    const latOff = -halfW + bi * stepM;
    for (const fwdOff of alongOffsets) {
      const e = fwdE * fwdOff + rightE * latOff;
      const n = fwdN * fwdOff + rightN * latOff;
      const px = sampler.sampleAt(e, n);
      if (!px || px[3] < 200) continue;
      const [r, g, b] = px;
      totalSamples++;
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const exG = (2 * g - r - b) / 255;
      if (luma < 44 || exG >= 0.09) occludedSamples++;
      if (isPavementPixel(r, g, b)) pavementHits[bi]++;
      lumaSum[bi] += luma;
      sampleCounts[bi]++;
    }
  }
  if (totalSamples < bins * 2) return null;

  // Locate contiguous paved carriageway containing the road centerline (bin index near center).
  const centerBin = bins >> 1;
  const isPavedBin = (i: number) => sampleCounts[i] > 0 && pavementHits[i] / sampleCounts[i] >= 0.55;
  let seed = -1;
  for (let d = 0; d <= Math.min(8, centerBin); d++) {
    if (isPavedBin(centerBin + d)) { seed = centerBin + d; break; }
    if (isPavedBin(centerBin - d)) { seed = centerBin - d; break; }
  }
  if (seed < 0) return null;

  let leftBin = seed;
  while (leftBin > 0 && isPavedBin(leftBin - 1)) leftBin--;
  let rightBin = seed;
  while (rightBin < bins - 1 && isPavedBin(rightBin + 1)) rightBin++;

  const pavedBins = rightBin - leftBin + 1;
  const pavedWidthM = Math.round(pavedBins * stepM * 10) / 10;
  if (pavedWidthM < 3.0) return null;

  // Compute median asphalt background luminance inside the carriageway
  const bgLumas: number[] = [];
  for (let i = leftBin; i <= rightBin; i++) {
    if (sampleCounts[i] > 0) bgLumas.push(lumaSum[i] / sampleCounts[i]);
  }
  bgLumas.sort((a, b) => a - b);
  const bgLuma = bgLumas[bgLumas.length >> 1] ?? 100;

  // Re-scan carriageway interior for longitudinal bright stripe consistency (suppressing isolated cars)
  for (let bi = leftBin + 1; bi <= rightBin - 1; bi++) {
    const latOff = -halfW + bi * stepM;
    let hits = 0;
    for (const fwdOff of alongOffsets) {
      const e = fwdE * fwdOff + rightE * latOff;
      const n = fwdN * fwdOff + rightN * latOff;
      const px = sampler.sampleAt(e, n);
      if (!px || px[3] < 200) continue;
      if (isLaneMarkingPixel(px[0], px[1], px[2], bgLuma)) hits++;
    }
    stripeHits[bi] = hits / alongOffsets.length;
  }

  // Count distinct interior stripe peaks separated by at least 2.4 m (standard minimum lane width)
  const minSepBins = Math.max(2, Math.round(2.4 / stepM));
  let observedStripes = 0;
  let lastPeak = -999;
  for (let bi = leftBin + 2; bi <= rightBin - 2; bi++) {
    if (stripeHits[bi] >= 0.4 && stripeHits[bi] >= stripeHits[bi - 1] && stripeHits[bi] >= stripeHits[bi + 1]) {
      if (bi - lastPeak >= minSepBins) {
        observedStripes++;
        lastPeak = bi;
      }
    }
  }

  // Lane layout: interior dividers give driving lanes per direction; paved width beyond those lanes is the shoulder test.
  const layout = classifyLaneLayout({ pavedWidthM, interiorDividers: observedStripes, urban: context.urban });

  const occlusionRatio = Math.round((occludedSamples / Math.max(1, totalSamples)) * 100) / 100;
  const resScore = sampler.metersPerPx <= 0.45 ? 0.35 : sampler.metersPerPx <= 0.85 ? 0.25 : 0.12;
  const stripeScore = observedStripes > 0 ? 0.3 : 0.1;
  const clearScore = Math.max(0, 0.22 * (1 - occlusionRatio * 1.4));
  // Hard cap at 0.85: pixel heuristics can never certify 100% legal lane connectivity.
  const confidence = Math.round(Math.max(0.15, Math.min(0.85, resScore + stripeScore + clearScore)) * 100) / 100;

  return {
    source: 'AERIAL_PIXEL_ESTIMATE',
    isLegalRequirement: false,
    imagerySource,
    zoom,
    metersPerPx: Math.round(sampler.metersPerPx * 100) / 100,
    pavedWidthM,
    observedStripes,
    estimatedLanes: layout.driveLanesPerDirection,
    driveLanesPerDirection: layout.driveLanesPerDirection,
    shoulderEachSide: layout.shoulderEachSide,
    visualTotalLanes: layout.visualTotalLanes,
    shoulderWidthEachM: layout.shoulderWidthEachM,
    laneLayoutBasis: layout.basis,
    occlusionRatio,
    confidence,
    warning: 'Aerial pixel estimate only (unverified — NOT a legal lane assignment). Driving lanes come from painted dividers; shoulder/emergency lanes are inferred from paved width and urban context. Shadows, trees and outdated imagery can change the result.',
  };
}

/**
 * Inspect already-decoded aerial tiles behind `(lat, lon)` along `headingDeg`.
 * Tries highest available zoom (19 → 18 → 17 → 16) in memory with zero network fetches.
 */
export function analyzeAerialApproachLanes(
  lat: number,
  lon: number,
  headingDeg: number,
  preferredSources: ImagerySource[] = ['ESRI_SAT', 'USGS_IMAGERY']
): AerialLaneObservation | null {
  for (const source of preferredSources) {
    for (const z of [19, 18, 17, 16, 15]) {
      const sampler = createDecodedTileSampler(source, lat, lon, z);
      if (!sampler) continue;
      const obs = analyzeApproachFromSampler(sampler, headingDeg, source, z, { urban: isUrbanAt(lat, lon) });
      if (obs) return obs;
    }
  }
  return null;
}
