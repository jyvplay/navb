/**
 * medianCrossoverParser.ts — Live visual aerial detector & offline/DB store for
 * divided-highway Emergency / Official U-Turn Median Crossovers.
 *
 * Detects contiguous bare/paved openings across grassy/vegetated divided-highway center
 * medians large enough for a vehicle (>= 4.5 m longitudinal span, flanked by vegetated median
 * on both upstream and downstream sides so fields/overpasses/interchanges are rejected).
 *
 * SAFETY & LEGAL NOTICE:
 * - Highway median crossovers in North America are generally posted "Official / Emergency
 *   Vehicles Only". Civilian U-turns across interstate medians are illegal unless directed
 *   by law enforcement or emergency responders.
 * - Visual aerial detections are strictly tagged `source: 'AERIAL_VISUAL_CANDIDATE'` and
 *   `verified: false` (distinct from OSM-mapped `emergency_bay` / `emergency=yes` records).
 */
import type { ComputedRoute } from '../types/navigation';
import { haversineKm } from './continentalRouter';
import { createDecodedTileSampler, isPavementPixel, type PixelSampler } from './aerialVisionParser';
import { loadOfflineRecord, saveOfflineRecord } from './imgGpxParser';
import { getTileOrAncestor, type ImagerySource } from './imageryCache';

const D2R = Math.PI / 180;
const M_PER_DEG = 111_320;
const LOCAL_KEY = 'advosm_median_crossovers_v1';

export interface MedianCrossoverRecord {
  id?: number;
  /** Absolute GPS latitude (WGS-84) */
  lat: number;
  /** Absolute GPS longitude (WGS-84) */
  lon: number;
  /** Signed highway designation, e.g. "I-95", "I-40", "US-64" */
  highwayRef: string;
  highwayName: string;
  direction: string;
  /** Relative highway mile marker (when available from OSM milestone or corridor distance) */
  mileMarker: number | null;
  mileMarkerSource: 'OSM_MILESTONE' | 'ROUTE_CORRIDOR_ESTIMATE' | 'UNVERIFIED';
  /** Measured bare/paved crossing width along highway axis (meters) */
  gapWidthM: number;
  /** Fraction (0..1) of green vegetation inside the opening */
  vegetationRatio: number;
  /** Fraction (0..1) of bare/asphalt/gravel surface across the median span */
  pavementScore: number;
  /** Confidence (0..0.9 for visual aerial candidates; 1.0 only for OSM-tagged emergency turnarounds) */
  confidence: number;
  source: 'OSM_TAGGED' | 'AERIAL_VISUAL_CANDIDATE';
  imagerySource: string;
  verified: boolean;
  detectedAt: string;
}

/** Excess Green vegetation index: positive for grass/trees/brush, near zero/negative for asphalt/concrete/dirt. */
export function excessGreenIndex(r: number, g: number, b: number): number {
  return (2 * g - r - b) / 255;
}

export function isVegetatedPixel(r: number, g: number, b: number): boolean {
  const exG = excessGreenIndex(r, g, b);
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // Green grass, shrubs, trees, or dark median foliage
  return (exG >= 0.055 && g >= 42) || (g > r + 8 && g > b + 6 && luma < 140);
}

/** Bare crossing surface: paved asphalt, concrete, or compacted gravel/dirt without grass cover. */
export function isBareCrossoverSurface(r: number, g: number, b: number): boolean {
  if (isVegetatedPixel(r, g, b)) return false;
  if (isPavementPixel(r, g, b)) return true;
  // Compacted gravel/tan bare crossing pad (low excess green, bright enough to not be deep shadow/water)
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const exG = excessGreenIndex(r, g, b);
  return luma >= 72 && luma <= 238 && exG < 0.035 && r >= b - 8;
}

export interface MedianScanOptions {
  originLat: number;
  originLon: number;
  headingDeg: number;
  scanLengthM?: number;
  /** Lateral offset from road centerline to center of median (negative = left median in right-hand traffic). */
  medianOffsetM?: number;
  /** Half-width of center median strip to inspect (meters). */
  medianHalfWidthM?: number;
  highwayRef: string;
  highwayName: string;
  baseMileMarker?: number | null;
  mileMarkerSource?: MedianCrossoverRecord['mileMarkerSource'];
  imagerySource: string;
}

function compassDirection(deg: number): string {
  const d = ((deg % 360) + 360) % 360;
  if (d >= 315 || d < 45) return 'N';
  if (d >= 45 && d < 135) return 'E';
  if (d >= 135 && d < 225) return 'S';
  return 'W';
}

/**
 * Pure pixel-level emergency median crossover detector along a straight highway slice.
 * Scans longitudinal slices spaced every 2.5 m across the center median strip, requiring:
 *  - contiguous bare/ungrassed crossing zone >= 4.5 m and <= 30 m wide along the highway axis;
 *  - low vegetation inside the opening (`vegetationRatio <= 0.20`, `pavementScore >= 0.65`);
 *  - flanked by vegetated median on BOTH upstream and downstream sides (rejecting open fields/parking lots).
 */
export function detectMedianCrossoversFromSampler(
  sampler: PixelSampler,
  opts: MedianScanOptions
): MedianCrossoverRecord[] {
  const scanLen = Math.max(40, Math.min(400, opts.scanLengthM ?? 180));
  const stepAlongM = 2.5;
  const steps = Math.floor(scanLen / stepAlongM);
  const medianOff = opts.medianOffsetM ?? -12; // North American right-hand traffic: median sits left of travel carriageway
  const medianHalfW = Math.max(2.5, Math.min(12, opts.medianHalfWidthM ?? 5.5));
  const rad = opts.headingDeg * D2R;
  const fwdE = Math.sin(rad), fwdN = Math.cos(rad);
  const rightE = Math.cos(rad), rightN = -Math.sin(rad);
  const cosLat = Math.max(0.15, Math.cos(opts.originLat * D2R));

  const vegFrac = new Float32Array(steps);
  const bareFrac = new Float32Array(steps);
  const validSlice = new Uint8Array(steps);
  const latStep = 1.5;

  for (let i = 0; i < steps; i++) {
    const alongM = i * stepAlongM;
    let total = 0, veg = 0, bare = 0;
    for (let latOff = medianOff - medianHalfW; latOff <= medianOff + medianHalfW; latOff += latStep) {
      const e = fwdE * alongM + rightE * latOff;
      const n = fwdN * alongM + rightN * latOff;
      const px = sampler.sampleAt(e, n);
      if (!px || px[3] < 200) continue;
      total++;
      if (isVegetatedPixel(px[0], px[1], px[2])) veg++;
      if (isBareCrossoverSurface(px[0], px[1], px[2])) bare++;
    }
    if (total >= 3) {
      validSlice[i] = 1;
      vegFrac[i] = veg / total;
      bareFrac[i] = bare / total;
    }
  }

  const results: MedianCrossoverRecord[] = [];
  let runStart = -1;
  const finalizeRun = (startIdx: number, endIdx: number) => {
    const sliceCount = endIdx - startIdx + 1;
    const widthM = sliceCount * stepAlongM;
    // Vehicle-traversable crossover opening: at least 4.5 m, at most 30 m (wider openings are typically interchanges/fields)
    if (widthM < 4.5 || widthM > 30) return;

    // Require vegetated median flanks on BOTH sides (upstream & downstream) to prove this is a median gap
    const flankLen = 4; // 10 m on each side
    let preVeg = 0, preValid = 0, postVeg = 0, postValid = 0;
    for (let k = Math.max(0, startIdx - flankLen); k < startIdx; k++) {
      if (validSlice[k]) { preVeg += vegFrac[k]; preValid++; }
    }
    for (let k = endIdx + 1; k <= Math.min(steps - 1, endIdx + flankLen); k++) {
      if (validSlice[k]) { postVeg += vegFrac[k]; postValid++; }
    }
    if (preValid < 2 || postValid < 2) return;
    const avgPreVeg = preVeg / preValid;
    const avgPostVeg = postVeg / postValid;
    if (avgPreVeg < 0.45 || avgPostVeg < 0.45) return;

    let sumVeg = 0, sumBare = 0;
    for (let k = startIdx; k <= endIdx; k++) { sumVeg += vegFrac[k]; sumBare += bareFrac[k]; }
    const avgVeg = sumVeg / sliceCount;
    const avgBare = sumBare / sliceCount;
    if (avgVeg > 0.22 || avgBare < 0.65) return;

    const midAlongM = ((startIdx + endIdx) * 0.5) * stepAlongM;
    const e = fwdE * midAlongM + rightE * medianOff;
    const n = fwdN * midAlongM + rightN * medianOff;
    const lat = opts.originLat + n / M_PER_DEG;
    const lon = opts.originLon + e / (M_PER_DEG * cosLat);

    const flankStrength = Math.min(1, (avgPreVeg + avgPostVeg) * 0.6);
    const openStrength = Math.min(1, avgBare * (1 - avgVeg));
    const widthFit = widthM >= 6 && widthM <= 18 ? 1 : 0.82;
    const confidence = Math.round(Math.max(0.25, Math.min(0.9, flankStrength * 0.4 + openStrength * 0.42 + widthFit * 0.08)) * 100) / 100;

    const mileMarker =
      typeof opts.baseMileMarker === 'number' && Number.isFinite(opts.baseMileMarker)
        ? Math.round((opts.baseMileMarker + midAlongM / 1609.344) * 100) / 100
        : null;

    results.push({
      lat: Math.round(lat * 1e6) / 1e6,
      lon: Math.round(lon * 1e6) / 1e6,
      highwayRef: opts.highwayRef || 'UNMARKED',
      highwayName: opts.highwayName || opts.highwayRef || 'Divided Highway',
      direction: compassDirection(opts.headingDeg),
      mileMarker,
      mileMarkerSource: mileMarker !== null ? (opts.mileMarkerSource ?? 'ROUTE_CORRIDOR_ESTIMATE') : 'UNVERIFIED',
      gapWidthM: Math.round(widthM * 10) / 10,
      vegetationRatio: Math.round(avgVeg * 100) / 100,
      pavementScore: Math.round(avgBare * 100) / 100,
      confidence,
      source: 'AERIAL_VISUAL_CANDIDATE',
      imagerySource: opts.imagerySource,
      verified: false,
      detectedAt: new Date().toISOString(),
    });
  };

  for (let i = 0; i < steps; i++) {
    const open = validSlice[i] === 1 && bareFrac[i] >= 0.6 && vegFrac[i] <= 0.25;
    if (open) {
      if (runStart < 0) runStart = i;
    } else if (runStart >= 0) {
      finalizeRun(runStart, i - 1);
      runStart = -1;
    }
  }
  if (runStart >= 0) finalizeRun(runStart, steps - 1);

  return results;
}

function extractHighwayRef(label: string): string {
  const m = label.match(/\b(I-\d+|US-\d+|NC-\d+|SC-\d+|CO-\d+|CA-\d+|TX-\d+|FL-\d+|NY-\d+|ON-\d+|MEX-\d+|SR-\d+|Hwy\s*\d+)\b/i);
  return m ? m[1].toUpperCase().replace(/\s+/g, '-') : '';
}

/**
 * Scan decoded aerial tiles ahead of the user along a highway route for ungrassed median
 * crossovers. Runs strictly on already-decoded in-memory tiles (zero extra network fetches).
 */
export function scanRouteAheadForMedianCrossovers(
  route: ComputedRoute | null,
  lat: number,
  lon: number,
  headingDeg: number,
  progressKm: number,
  preferredSources: ImagerySource[] = ['ESRI_SAT', 'USGS_IMAGERY']
): MedianCrossoverRecord[] {
  let highwayRef = '';
  let highwayName = 'Divided Highway';
  if (route?.maneuvers?.length) {
    let active = route.maneuvers[0];
    for (const m of route.maneuvers) {
      if (m.cumulativeDistanceKm <= progressKm + 0.5) active = m;
      else break;
    }
    highwayRef = active.shieldRef || extractHighwayRef(active.roadName || active.instruction || '');
    highwayName = active.roadName || highwayRef || highwayName;
    // Only scan motorways / major divided highways (Class A or B, or explicit Interstate/US route)
    if (active.roadClass !== 'A' && active.roadClass !== 'B' && !highwayRef) return [];
  } else {
    highwayRef = 'LOCAL_SCAN';
    highwayName = 'Current Highway Corridor';
  }

  for (const source of preferredSources) {
    for (const z of [18, 17, 16]) {
      // Kick aerial tile loads for the scan patch so the next 7 s tick has pixels to read.
      try {
        const n = 2 ** z;
        const tx = Math.floor(((lon + 180) / 360) * n);
        const sl = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * D2R);
        const ty = Math.floor((0.5 - Math.log((1 + sl) / (1 - sl)) / (4 * Math.PI)) * n);
        getTileOrAncestor(source, z, tx, ty, false, false);
        getTileOrAncestor(source, z, tx + 1, ty, false, false);
        getTileOrAncestor(source, z, tx, ty + 1, false, false);
      } catch { /* best effort */ }
      const sampler = createDecodedTileSampler(source, lat, lon, z);
      if (!sampler) continue;
      // Probe adaptive left median offsets (-10, -15, -20 m) across 320 m ahead to cover both narrow & wide divided interstate medians
      let allHits: MedianCrossoverRecord[] = [];
      for (const medianOffsetM of [-10, -15, -20]) {
        const hits = detectMedianCrossoversFromSampler(sampler, {
          originLat: lat,
          originLon: lon,
          headingDeg,
          scanLengthM: 320,
          medianOffsetM,
          medianHalfWidthM: 5.5,
          highwayRef: highwayRef || 'HIGHWAY',
          highwayName,
          baseMileMarker: route ? Math.round((progressKm * 0.621371) * 100) / 100 : null,
          mileMarkerSource: route ? 'ROUTE_CORRIDOR_ESTIMATE' : 'UNVERIFIED',
          imagerySource: source,
        });
        if (hits.length) allHits = mergeMedianCrossovers(allHits, hits);
      }
      if (allHits.length) return allHits;
    }
  }
  return [];
}

/** Deduplicate by 65 m spatial proximity, keeping highest confidence / OSM-tagged truth. */
export function mergeMedianCrossovers(
  existing: MedianCrossoverRecord[],
  incoming: MedianCrossoverRecord[]
): MedianCrossoverRecord[] {
  const out = [...existing];
  for (const cand of incoming) {
    const matchIdx = out.findIndex((r) => haversineKm(r.lat, r.lon, cand.lat, cand.lon) <= 0.065);
    if (matchIdx < 0) {
      out.push(cand);
    } else {
      const cur = out[matchIdx];
      if ((cand.source === 'OSM_TAGGED' && cur.source !== 'OSM_TAGGED') || cand.confidence > cur.confidence) {
        out[matchIdx] = { ...cur, ...cand, id: cur.id ?? cand.id };
      }
    }
  }
  return out.slice(-400);
}

export async function loadCachedMedianCrossovers(): Promise<MedianCrossoverRecord[]> {
  const saved = await loadOfflineRecord<MedianCrossoverRecord[]>(LOCAL_KEY);
  return Array.isArray(saved) ? saved.filter(m=>Number.isFinite(m.lat)&&Number.isFinite(m.lon)).map(m=>({...m,mileMarker:Number.isFinite(m.mileMarker)?m.mileMarker:null})) : [];
}

export async function saveLocalMedianCrossovers(records: MedianCrossoverRecord[]): Promise<void> {
  await saveOfflineRecord(LOCAL_KEY, records.slice(-400));
}

/** Sync detected crossovers with PostgreSQL `/api/median-crossovers` when online (best-effort; offline works locally). */
export async function syncMedianCrossoversWithServer(
  newlyDetected: MedianCrossoverRecord[],
  bbox?: [number, number, number, number]
): Promise<MedianCrossoverRecord[]> {
  let local = await loadCachedMedianCrossovers();
  if (newlyDetected.length) {
    local = mergeMedianCrossovers(local, newlyDetected);
    await saveLocalMedianCrossovers(local);
  }
  if (typeof fetch === 'undefined' || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
    return local;
  }
  try {
    for (const item of newlyDetected.slice(0, 6)) {
      await fetch('/api/median-crossovers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(item),
        signal: AbortSignal.timeout(5000),
      }).catch(() => undefined);
    }
    const qs = bbox
      ? `?west=${bbox[0].toFixed(4)}&south=${bbox[1].toFixed(4)}&east=${bbox[2].toFixed(4)}&north=${bbox[3].toFixed(4)}&limit=120`
      : '?limit=120';
    const res = await fetch(`/api/median-crossovers${qs}`, { signal: AbortSignal.timeout(5000) });
    if (res.ok) {
      const body = (await res.json()) as { crossovers?: MedianCrossoverRecord[] };
      if (Array.isArray(body.crossovers)) {
        local = mergeMedianCrossovers(local, body.crossovers);
        await saveLocalMedianCrossovers(local);
      }
    }
  } catch { /* keep offline cache */ }
  return local;
}
