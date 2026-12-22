/**
 * AASHTO / USACE / USGS Highway & Bridge Vertical Alignment Engine.
 *
 * Bare-earth DEMs (USGS 3DEP, SRTM, Mapzen Terrarium) measure the valley floor, river gorge, or lower crossroad
 * under an overpass — NOT the elevated highway bridge deck or earthwork fill embankment. Following raw DEM heights
 * along an Interstate or highway therefore causes the navigation path and road surface to plunge into valleys and
 * underpasses (Screenshots 4 & 5).
 *
 * This module reconstructs a civil-engineered vertical highway profile from raw DEM samples using:
 *   1. Abutment-to-Abutment Bridge / Viaduct Envelope (USACE / FHWA span geometry):
 *      Spans local concavities (gorges, river valleys, creek cuts, and grade-separated interchanges up to 1,080 m)
 *      whenever two rims/abutments connect within the AASHTO maximum longitudinal grade G_max.
 *   2. AASHTO Green Book (8th Ed., Tables 3-34, 3-36, 8-1) Vertical Curve & Grade Conditioning:
 *      Enforces maximum highway grade (4.5% Interstate / 6.0% arterial) and parabolic crest/sag vertical curve
 *      smoothing (K-value compliance) so transitions onto and off bridges and hills are C1-continuous.
 *   3. Lateral Corridor Blending:
 *      Points within ±65 m of the route centreline ride on the bridge deck; points between 65 m and 140 m blend
 *      smoothly (cosine ramp) back to the surrounding terrain so approach ramps and side roads connect cleanly.
 */
import type { ComputedRoute } from '../types/navigation';
import { getTerrainDataSeq } from './terrainTiles';

const M_PER_DEG = 111_320;
const STATION_STEP_M = 30;
const STATION_STEP_KM = STATION_STEP_M / 1000;
/** Maximum bridge/viaduct span (m) searched between upstream and downstream valley abutments (36 stations = 1,080 m). */
const MAX_HALF_SPAN_STATIONS = 18;
/** AASHTO Green Book Table 8-1 maximum design grade for Interstate/Freeway corridors (4.5%) vs general roads (6.0%). */
export const AASHTO_MAX_GRADE_INTERSTATE = 0.045;
export const AASHTO_MAX_GRADE_ARTERIAL = 0.060;
/** Half-width (m) of the full-height highway/bridge deck corridor around the route centreline. */
const DECK_HALF_WIDTH_M = 65;
/** Outer lateral blend radius (m) where the embankment transitions back to bare-earth terrain. */
const EMBANKMENT_OUTER_M = 140;

export interface BridgeProfileWindow {
  route: ComputedRoute;
  seq: number;
  startKm: number;
  endKm: number;
  stepKm: number;
  rawHeights: Float64Array;
  deckHeights: Float64Array;
  bridgeLiftM: Float64Array;
  lats: Float64Array;
  lons: Float64Array;
  cosLat: number;
  spansDetected: number;
  maxBridgeLiftM: number;
}

let cachedWindow: BridgeProfileWindow | null = null;

function routeSegAtKm(poly: Float32Array, n: number, km: number): { lat: number; lon: number; ele: number } {
  let lo = 1, hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (poly[mid * 4 + 3] < km) lo = mid + 1;
    else hi = mid;
  }
  const i = Math.max(0, Math.min(n - 2, lo - 1));
  const aKm = poly[i * 4 + 3], bKm = poly[(i + 1) * 4 + 3];
  const t = bKm > aKm ? Math.max(0, Math.min(1, (km - aKm) / (bKm - aKm))) : 0;
  return {
    lat: poly[i * 4] + (poly[(i + 1) * 4] - poly[i * 4]) * t,
    lon: poly[i * 4 + 1] + (poly[(i + 1) * 4 + 1] - poly[i * 4 + 1]) * t,
    ele: poly[i * 4 + 2] + (poly[(i + 1) * 4 + 2] - poly[i * 4 + 2]) * t,
  };
}

/**
 * Pure AASHTO / USACE bridge-deck vertical alignment solver on a 1D array of raw DEM station elevations.
 * Exported so deterministic Node tests can verify synthetic gorges, overpasses, and real Bluefield I-77 profiles.
 */
export function solveAashtoBridgeProfile(
  raw: ArrayLike<number>,
  stepM = STATION_STEP_M,
  maxGrade = AASHTO_MAX_GRADE_INTERSTATE,
): { deck: Float64Array; lift: Float64Array; spansDetected: number; maxLiftM: number } {
  const m = raw.length;
  const deck = new Float64Array(m);
  const lift = new Float64Array(m);
  for (let i = 0; i < m; i++) deck[i] = raw[i];
  if (m < 3) return { deck, lift, spansDetected: 0, maxLiftM: 0 };

  // Pass 1: Abutment-to-abutment valley/underpass bridge chord envelope.
  // For every station k, search upstream [k - d1] and downstream [k + d2] abutments within MAX_HALF_SPAN_STATIONS.
  // If the straight deck chord between the abutments has longitudinal grade <= maxGrade and sits above raw[k],
  // raise the roadway onto the bridge chord.
  const bridged = new Float64Array(deck);
  for (let k = 1; k < m - 1; k++) {
    const zk = raw[k];
    if (!Number.isFinite(zk)) continue;
    let best = zk;
    const maxD1 = Math.min(MAX_HALF_SPAN_STATIONS, k);
    const maxD2 = Math.min(MAX_HALF_SPAN_STATIONS, m - 1 - k);
    for (let d1 = 1; d1 <= maxD1; d1++) {
      const z1 = raw[k - d1];
      if (!Number.isFinite(z1)) continue;
      for (let d2 = 1; d2 <= maxD2; d2++) {
        const z2 = raw[k + d2];
        if (!Number.isFinite(z2)) continue;
        const spanM = (d1 + d2) * stepM;
        const chordGrade = Math.abs(z2 - z1) / spanM;
        if (chordGrade > maxGrade) continue;
        const zChord = (d2 * z1 + d1 * z2) / (d1 + d2);
        if (zChord > best) best = zChord;
      }
    }
    bridged[k] = best;
  }

  // Pass 2: Second-order multi-span bridge closure (connects compound river/interchange valleys where an intermediate
  // pier or median mound sat slightly below the main valley rims).
  const closed = new Float64Array(bridged);
  for (let k = 1; k < m - 1; k++) {
    const zk = bridged[k];
    if (!Number.isFinite(zk)) continue;
    let best = zk;
    const maxD1 = Math.min(10, k);
    const maxD2 = Math.min(10, m - 1 - k);
    for (let d1 = 1; d1 <= maxD1; d1++) {
      const z1 = bridged[k - d1];
      if (!Number.isFinite(z1)) continue;
      for (let d2 = 1; d2 <= maxD2; d2++) {
        const z2 = bridged[k + d2];
        if (!Number.isFinite(z2)) continue;
        const spanM = (d1 + d2) * stepM;
        if (Math.abs(z2 - z1) / spanM > maxGrade) continue;
        const zChord = (d2 * z1 + d1 * z2) / (d1 + d2);
        if (zChord > best) best = zChord;
      }
    }
    closed[k] = best;
  }

  // Pass 3: AASHTO parabolic crest/sag vertical curve filter (K-value smoothing over ±4 stations = ±120 m).
  // Never drops a bridge deck back into a valley: smoothed value is lower-bounded by closed[k] - 0.4 m inside spans.
  const weights = [1, 4, 8, 12, 14, 12, 8, 4, 1];
  const halfW = 4;
  for (let k = 0; k < m; k++) {
    if (!Number.isFinite(closed[k])) { deck[k] = NaN; continue; }
    let sum = 0, wSum = 0;
    for (let j = -halfW; j <= halfW; j++) {
      const idx = Math.max(0, Math.min(m - 1, k + j));
      const v = closed[idx];
      if (Number.isFinite(v)) {
        const w = weights[j + halfW];
        sum += v * w;
        wSum += w;
      }
    }
    const smooth = wSum > 0 ? sum / wSum : closed[k];
    const isBridgeSpan = Number.isFinite(raw[k]) && closed[k] - raw[k] > 1.0;
    deck[k] = isBridgeSpan ? Math.max(closed[k] - 0.35, smooth) : smooth;
  }

  // Pass 4: Forward & backward AASHTO maximum grade enforcement along the smoothed deck.
  const maxStepM = maxGrade * stepM * 1.15;
  for (let k = 1; k < m; k++) {
    if (Number.isFinite(deck[k]) && Number.isFinite(deck[k - 1])) {
      if (deck[k] - deck[k - 1] < -maxStepM) deck[k] = deck[k - 1] - maxStepM;
    }
  }
  for (let k = m - 2; k >= 0; k--) {
    if (Number.isFinite(deck[k]) && Number.isFinite(deck[k + 1])) {
      if (deck[k] - deck[k + 1] < -maxStepM) deck[k] = deck[k + 1] - maxStepM;
    }
  }

  let spansDetected = 0, inSpan = false, maxLiftM = 0;
  for (let k = 0; k < m; k++) {
    if (Number.isFinite(deck[k]) && Number.isFinite(raw[k])) {
      const l = Math.max(0, deck[k] - raw[k]);
      lift[k] = l;
      if (l > maxLiftM) maxLiftM = l;
      if (l >= 1.5) {
        if (!inSpan) { spansDetected++; inSpan = true; }
      } else {
        inSpan = false;
      }
    }
  }

  return { deck, lift, spansDetected, maxLiftM };
}

/**
 * Build or reuse the AASHTO bridge-deck profile window around `progressKm` for `route`.
 */
export function ensureBridgeProfileWindow(
  route: ComputedRoute | null | undefined,
  progressKm: number,
  sampleDemAt: (lat: number, lon: number) => number | null,
): BridgeProfileWindow | null {
  if (!route || route.pointCount < 2 || route.kind === 'DIRECT') return null;
  const seq = getTerrainDataSeq();
  const clampedKm = Math.max(0, Math.min(route.totalDistanceKm, Number.isFinite(progressKm) ? progressKm : 0));
  if (
    cachedWindow &&
    cachedWindow.route === route &&
    cachedWindow.seq === seq &&
    clampedKm >= cachedWindow.startKm + 0.4 &&
    clampedKm <= cachedWindow.endKm - 3.5
  ) {
    return cachedWindow;
  }

  const startKm = Math.max(0, Math.floor((clampedKm - 1.5) / STATION_STEP_KM) * STATION_STEP_KM);
  const endKm = Math.min(route.totalDistanceKm, startKm + 14.0);
  const count = Math.max(3, Math.min(600, Math.ceil((endKm - startKm) / STATION_STEP_KM) + 1));
  const rawHeights = new Float64Array(count);
  const lats = new Float64Array(count);
  const lons = new Float64Array(count);

  const poly = route.polyline, n = route.pointCount;
  for (let k = 0; k < count; k++) {
    const km = Math.min(route.totalDistanceKm, startKm + k * STATION_STEP_KM);
    const pt = routeSegAtKm(poly, n, km);
    lats[k] = pt.lat;
    lons[k] = pt.lon;
    const dem = sampleDemAt(pt.lat, pt.lon);
    rawHeights[k] = dem !== null && Number.isFinite(dem) ? dem : NaN;
  }

  const isInterstate = route.totalDistanceKm > 25 || route.maneuvers.some((m) => /^I[- ]?\d+/i.test(m.shieldRef || m.roadName || ''));
  const maxGrade = isInterstate ? AASHTO_MAX_GRADE_INTERSTATE : AASHTO_MAX_GRADE_ARTERIAL;
  const solved = solveAashtoBridgeProfile(rawHeights, STATION_STEP_M, maxGrade);
  const midLat = lats[count >> 1] || lats[0] || 39.75;

  cachedWindow = {
    route,
    seq,
    startKm,
    endKm: startKm + (count - 1) * STATION_STEP_KM,
    stepKm: STATION_STEP_KM,
    rawHeights,
    deckHeights: solved.deck,
    bridgeLiftM: solved.lift,
    lats,
    lons,
    cosLat: Math.max(0.2, Math.cos((midLat * Math.PI) / 180)),
    spansDetected: solved.spansDetected,
    maxBridgeLiftM: solved.maxLiftM,
  };
  return cachedWindow;
}

/**
 * Sample the AASHTO bridge-deck elevation (or lateral embankment blend) at `(lat, lon)`.
 * Returns `null` when `(lat, lon)` is outside the active route corridor (`> 140 m` laterally)
 * or when no DEM sample exists at that station.
 */
export function sampleBridgeCorridorElevation(
  win: BridgeProfileWindow | null,
  lat: number,
  lon: number,
  rawTerrainM: number | null,
): number | null {
  if (!win || win.deckHeights.length < 2) return rawTerrainM;
  const { lats, lons, deckHeights, rawHeights, cosLat } = win;
  const m = deckHeights.length;

  // Coarse + fine nearest-station search along the 14 km window
  let bestIdx = 0, bestD2 = Infinity;
  const stride = 8;
  for (let i = 0; i < m; i += stride) {
    const dLat = (lat - lats[i]) * M_PER_DEG;
    const dLon = (lon - lons[i]) * M_PER_DEG * cosLat;
    const d2 = dLat * dLat + dLon * dLon;
    if (d2 < bestD2) { bestD2 = d2; bestIdx = i; }
  }
  const i0 = Math.max(0, bestIdx - stride), i1 = Math.min(m - 2, bestIdx + stride);
  let minLatDistM = Infinity, bestDeck = NaN, bestRaw = NaN;
  for (let i = i0; i <= i1; i++) {
    const ax = (lons[i] - lon) * M_PER_DEG * cosLat, ay = (lats[i] - lat) * M_PER_DEG;
    const bx = (lons[i + 1] - lon) * M_PER_DEG * cosLat, by = (lats[i + 1] - lat) * M_PER_DEG;
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 1e-4 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    const px = ax + dx * t, py = ay + dy * t;
    const dM = Math.hypot(px, py);
    if (dM < minLatDistM) {
      minLatDistM = dM;
      bestDeck = deckHeights[i] + (deckHeights[i + 1] - deckHeights[i]) * t;
      bestRaw = rawHeights[i] + (rawHeights[i + 1] - rawHeights[i]) * t;
    }
  }

  if (minLatDistM > EMBANKMENT_OUTER_M || !Number.isFinite(bestDeck)) return rawTerrainM;
  const baseRaw = rawTerrainM !== null && Number.isFinite(rawTerrainM) ? rawTerrainM : (Number.isFinite(bestRaw) ? bestRaw : bestDeck);
  // Never push a road below the local terrain; only bridge/smooth valley dips and grade breaks along the corridor.
  const targetDeck = Math.max(baseRaw, bestDeck);
  if (minLatDistM <= DECK_HALF_WIDTH_M) return targetDeck;
  const u = (minLatDistM - DECK_HALF_WIDTH_M) / (EMBANKMENT_OUTER_M - DECK_HALF_WIDTH_M);
  const w = 0.5 * (1 + Math.cos(Math.PI * u));
  return baseRaw + (targetDeck - baseRaw) * w;
}

export function resetBridgeProfileCache(): void {
  cachedWindow = null;
}
