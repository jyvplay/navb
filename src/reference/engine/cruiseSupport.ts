import { ADVOSM_NODES } from '../data/advosmContinentalData';
import {
  ComputedRoute,
  CruiseDisplayMode,
  CruiseFeaturePoint,
  CruiseSupportState,
  RoutePlannedStop,
  VehicleFuelConfig,
} from '../types/navigation';
import { fmtDist, Units } from '../utils/format';
import { haversineKm } from './continentalRouter';

export const VEHICLE_PRESETS: VehicleFuelConfig[] = [
  {
    id: 'sedan_ice',
    name: 'Gas Sedan (32 mpg)',
    powertrain: 'ICE',
    efficiency: 32,
    capacity: 14.5,
    startPct: 80,
    reservePct: 12,
    restIntervalMin: 150,
  },
  {
    id: 'suv_4x4',
    name: '4x4 SUV / Truck (20 mpg)',
    powertrain: 'ICE',
    efficiency: 20,
    capacity: 22,
    startPct: 85,
    reservePct: 15,
    restIntervalMin: 150,
  },
  {
    id: 'hybrid',
    name: 'Hybrid (48 mpg)',
    powertrain: 'HYBRID',
    efficiency: 48,
    capacity: 11.4,
    startPct: 75,
    reservePct: 10,
    restIntervalMin: 180,
  },
  {
    id: 'ev_lr',
    name: 'EV Long Range (3.6 mi/kWh)',
    powertrain: 'EV',
    efficiency: 3.6,
    capacity: 78,
    startPct: 85,
    reservePct: 12,
    restIntervalMin: 150,
  },
  {
    id: 'ev_std',
    name: 'EV Standard (3.1 mi/kWh)',
    powertrain: 'EV',
    efficiency: 3.1,
    capacity: 58,
    startPct: 80,
    reservePct: 15,
    restIntervalMin: 120,
  },
  {
    id: 'moto',
    name: 'Touring Moto (46 mpg)',
    powertrain: 'ICE',
    efficiency: 46,
    capacity: 5.2,
    startPct: 90,
    reservePct: 15,
    restIntervalMin: 110,
  },
];

export const DEFAULT_VEHICLE: VehicleFuelConfig = VEHICLE_PRESETS[0];

/**
 * Estimates energy consumed (gallons for ICE/HYBRID or kWh for EV) over a segment
 * accounting for distance, climb elevation gain, downhill recovery, and road class.
 */
export function segmentEnergyUsed(
  distKm: number,
  dEleM: number,
  speedKmh: number,
  vehicle: VehicleFuelConfig,
  isUnpaved = false
): number {
  const miles = distKm * 0.621371;
  if (miles <= 0) return 0;
  // Base consumption (units = gal or kWh)
  const baseUnits = miles / Math.max(1, vehicle.efficiency);
  // Speed aerodynamic penalty above 105 km/h (~65 mph)
  const aeroFactor = speedKmh > 105 ? 1 + ((speedKmh - 105) / 100) * 0.24 : 1.0;
  const surfaceFactor = isUnpaved ? 1.18 : 1.0;

  // Grade energy effect: ~1.8% extra per 100m climb per 10km; hybrids & EVs regen downhill
  let gradeFactor = 1.0;
  if (dEleM > 0) {
    const gradePct = (dEleM / (distKm * 1000)) * 100;
    gradeFactor += Math.min(0.85, gradePct * 0.08);
  } else if (dEleM < 0) {
    const gradePct = Math.abs(dEleM / (distKm * 1000)) * 100;
    const regenEff = vehicle.powertrain === 'EV' ? 0.055 : vehicle.powertrain === 'HYBRID' ? 0.042 : 0.025;
    gradeFactor = Math.max(0.35, 1.0 - Math.min(0.6, gradePct * regenEff));
  }

  return baseUnits * aeroFactor * surfaceFactor * gradeFactor;
}

function nearestCityLabel(lat: number, lon: number): string {
  let best = ADVOSM_NODES[0];
  let bestD = Infinity;
  for (const n of ADVOSM_NODES) {
    const d = haversineKm(lat, lon, n.lat, n.lon);
    if (d < bestD) {
      bestD = d;
      best = n;
    }
  }
  return bestD < 35 ? `${best.name}, ${best.state}` : `Near ${best.name}, ${best.state}`;
}

function roadAtDist(route: ComputedRoute, distKm: number): string {
  let road = route.maneuvers[0]?.roadName || 'Highway';
  for (const m of route.maneuvers) {
    if (m.cumulativeDistanceKm <= distKm + 0.5 && m.roadName && m.roadName !== 'Destination') {
      road = m.roadName;
    }
  }
  return road;
}

/**
 * Walks the computed route polyline and computes realistic Fuel / EV Charging Stops
 * and Driver Rest Stops based on vehicle tank/kWh, starting %, reserve %, and rest interval.
 */
export function planRouteStops(
  route: ComputedRoute,
  vehicle: VehicleFuelConfig
): { stops: RoutePlannedStop[]; totalFuelUsed: number } {
  const poly = route.polyline;
  const n = route.pointCount;
  if (n < 2) return { stops: [], totalFuelUsed: 0 };

  const cap = Math.max(1, vehicle.capacity);
  let tankUnits = cap * (Math.max(5, Math.min(100, vehicle.startPct)) / 100);
  const reserveUnits = cap * (Math.max(5, Math.min(35, vehicle.reservePct)) / 100);
  const restLimitMin = Math.max(45, vehicle.restIntervalMin);

  const avgSpeedKmh = Math.max(20, (route.totalDistanceKm / Math.max(1, route.totalDurationMin)) * 60);
  let minSinceRest = 0;
  let totalFuelUsed = 0;
  let fuelCount = 0;
  let restCount = 0;
  const stops: RoutePlannedStop[] = [];
  let elapsedMin = 0;

  for (let i = 1; i < n; i++) {
    const la0 = poly[(i - 1) * 4];
    const lo0 = poly[(i - 1) * 4 + 1];
    const e0 = poly[(i - 1) * 4 + 2];
    const d0 = poly[(i - 1) * 4 + 3];

    const la1 = poly[i * 4];
    const lo1 = poly[i * 4 + 1];
    const e1 = poly[i * 4 + 2];
    const d1 = poly[i * 4 + 3];

    const segKm = Math.max(0, d1 - d0);
    if (segKm <= 0.001) continue;

    const segMin = (segKm / avgSpeedKmh) * 60;
    const segUsed = segmentEnergyUsed(segKm, e1 - e0, avgSpeedKmh, vehicle, route.profile === 'ADV_OVERLAND');

    // Check if fuel/charge would drop below reserve on this segment
    if (tankUnits - segUsed <= reserveUnits && d1 < route.totalDistanceKm - 4) {
      fuelCount++;
      const remainPct = Math.max(2, Math.round((tankUnits / cap) * 100));
      const isEv = vehicle.powertrain === 'EV';
      const near = nearestCityLabel(la0, lo0);
      stops.push({
        id: `stop-f-${fuelCount}`,
        kind: isEv ? 'EV_CHARGE' : 'FUEL',
        stopNumber: fuelCount,
        label: isEv ? `EV Fast Charge #${fuelCount}` : `Fuel Stop #${fuelCount}`,
        nearPlace: near,
        highwayName: roadAtDist(route, d0),
        lat: la0,
        lon: lo0,
        ele: Math.round(e0),
        cumDistKm: Math.round(d0 * 10) / 10,
        etaMin: Math.round(elapsedMin),
        remainPctOnArrival: remainPct,
        refillMinutes: isEv ? 28 : 10,
      });
      // Refill to 90% (EV fast-charge curve) or 100% (ICE/Hybrid)
      tankUnits = cap * (isEv ? 0.9 : 1.0);
      minSinceRest = 0; // Fuel/charge stop also resets driver rest timer
    }

    tankUnits = Math.max(0, tankUnits - segUsed);
    totalFuelUsed += segUsed;
    elapsedMin += segMin;
    minSinceRest += segMin;

    // Driver rest stop check if long stretch without needing fuel
    if (minSinceRest >= restLimitMin && d1 < route.totalDistanceKm - 25) {
      restCount++;
      const remainPct = Math.max(1, Math.round((tankUnits / cap) * 100));
      stops.push({
        id: `stop-r-${restCount}`,
        kind: 'REST',
        stopNumber: restCount,
        label: `Rest Area #${restCount}`,
        nearPlace: nearestCityLabel(la1, lo1),
        highwayName: roadAtDist(route, d1),
        lat: la1,
        lon: lo1,
        ele: Math.round(e1),
        cumDistKm: Math.round(d1 * 10) / 10,
        etaMin: Math.round(elapsedMin),
        remainPctOnArrival: remainPct,
        refillMinutes: 15,
      });
      minSinceRest = 0;
    }
  }

  return {
    stops: stops.slice(0, 48), // Cap list size for watch RAM
    totalFuelUsed: Math.round(totalFuelUsed * 10) / 10,
  };
}

// ---------------------------------------------------------------------------
// CRUISE SUPPORT: Terrain crest/trough awareness, not a driving instruction
// ---------------------------------------------------------------------------
function sampleTerrainProfile(t: NonNullable<ComputedRoute['terrain']>, km: number): number {
  const f = Math.max(0, Math.min(t.eles.length - 1, km / t.stepKm));
  const i = Math.floor(f);
  const j = Math.min(t.eles.length - 1, i + 1);
  return t.eles[i] + (t.eles[j] - t.eles[i]) * (f - i);
}

function sampleEleAtRouteKm(poly: Float32Array, pointCount: number, targetKm: number): number {
  if (targetKm <= poly[3]) return poly[2];
  if (targetKm >= poly[(pointCount - 1) * 4 + 3]) return poly[(pointCount - 1) * 4 + 2];
  let lo = 0;
  let hi = pointCount - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (poly[mid * 4 + 3] <= targetKm) lo = mid;
    else hi = mid;
  }
  const d0 = poly[lo * 4 + 3];
  const d1 = poly[hi * 4 + 3];
  const t = d1 > d0 ? (targetKm - d0) / (d1 - d0) : 0;
  return poly[lo * 4 + 2] + (poly[hi * 4 + 2] - poly[lo * 4 + 2]) * t;
}

/**
 * Scans a sufficiently dense, real DEM profile for crests and troughs. Never
 * instructs a driver to shift to neutral, accelerate, or ignore road conditions.
 */
export function computeCruiseSupport(
  route: ComputedRoute | null,
  alongKm: number,
  speedMps: number,
  enabled = true,
  units: Units = 'imperial'
): CruiseSupportState {
  const empty: CruiseSupportState = {
    enabled,
    phase: 'STEADY',
    currentGradePct: 0,
    nextPeak: null,
    nextValley: null,
    headline: 'CRUISE READY',
    subline: 'No route active',
    elevationSource: 'UNAVAILABLE',
  };
  if (!enabled || !route || route.pointCount < 3) return empty;

  const eleSource =
    route.diagnostics?.elevationSource ??
    (route.diagnostics?.elevationComplete === true ? 'SRTM_HGT' : 'HYPSOMETRIC_MODEL');

  // Real elevation is not sufficient: coarse samples can invent apparent crests.
  const realSource = route.diagnostics?.elevationComplete === true &&
    (eleSource === 'SRTM_HGT' || eleSource === 'USGS_3DEP_30M' || eleSource === 'TERRARIUM_DEM' || eleSource === 'COPERNICUS_DEM_90M' || eleSource === 'SRTM_90M');
  const resolutionM = route.diagnostics?.elevationResolutionM;
  if (realSource && resolutionM !== undefined && resolutionM > 500) {
    return { ...empty, enabled: true, headline: 'REAL TERRAIN - LOW RESOLUTION', subline: `No crest cues (DEM samples up to ${Math.round(resolutionM)} m apart)`, elevationSource: eleSource };
  }
  if (!realSource) {
    return {
      ...empty,
      enabled: true,
      headline: eleSource === 'UNAVAILABLE' ? 'CRUISE — NO TERRAIN DEM' : 'TERRAIN ESTIMATE ONLY',
      subline: 'No coast cues (load .hgt or prepare online ~250 m DEM)',
      elevationSource: eleSource,
    };
  }

  const poly = route.polyline;
  const n = route.pointCount;
  const totalKm = route.totalDistanceKm;
  const effSpeedMps = Math.max(route.profile === 'TOPO_TREK' ? 0.5 : 4, speedMps > 0.5 ? speedMps : route.profile === 'TOPO_TREK' ? 1.5 : 24);
  const lookAheadKm = route.totalDistanceKm > 80 ? 32 : 4.5;
  const stepKm = route.totalDistanceKm > 80 ? 0.45 : 0.06;
  const triggerWindowKm = Math.max(0.08, (effSpeedMps * 4.5) / 1000); // ~4.5s window at current speed
  const prominenceThresholdM = route.totalDistanceKm > 80 ? 14 : 3.5;

  // Build evenly spaced elevation samples along [alongKm - stepKm*2 .. alongKm + lookAheadKm]
  const samples: Array<{ d: number; e: number }> = [];
  const startD = Math.max(0, alongKm - stepKm * 2);
  const endD = Math.min(totalKm, alongKm + lookAheadKm);
  const exclusions = route.terrainExclusions ?? [];
  const activeStructure = exclusions.some(([a, b]) => alongKm + stepKm >= a && alongKm - stepKm <= b);
  if (activeStructure) return { ...empty, headline: 'ROAD GRADE UNAVAILABLE', subline: 'Bare-earth DEM cannot measure a bridge, ferry, or tunnel.', elevationSource: eleSource };
  for (let d = startD; d <= endD + 1e-6; d += stepKm) {
    if (exclusions.some(([a, b]) => a <= d + stepKm && b >= d - stepKm)) break;
    samples.push({ d, e: route.terrain ? sampleTerrainProfile(route.terrain, d) : sampleEleAtRouteKm(poly, n, d) });
  }
  if (samples.length < 5 || samples.some(s => !Number.isFinite(s.e))) {
    return { ...empty, headline: 'TERRAIN TREND UNAVAILABLE', subline: 'Insufficient verified ground samples ahead', elevationSource: eleSource };
  }

  // Honest check: if every elevation sample is identically 0 (no DEM available), say so explicitly
  let minRaw = Infinity;
  let maxRaw = -Infinity;
  for (const s of samples) {
    if (s.e < minRaw) minRaw = s.e;
    if (s.e > maxRaw) maxRaw = s.e;
  }
  if (minRaw === 0 && maxRaw === 0) {
    return {
      ...empty,
      enabled: true,
      headline: 'CRUISE — NO TERRAIN DEM',
      subline: 'Import SRTM .hgt or connect once for 90m DEM',
      elevationSource: 'UNAVAILABLE',
    };
  }

  // Smooth elevation slightly (3-tap box filter) to avoid false micro-jitter peaks
  const smooth = samples.map((s, idx) => {
    const prev = samples[Math.max(0, idx - 1)].e;
    const next = samples[Math.min(samples.length - 1, idx + 1)].e;
    return { d: s.d, e: (prev + s.e * 2 + next) * 0.25 };
  });

  // Compact 16-point normalized terrain silhouette for watch HUD sparkline
  const sparkLen = 16;
  const aheadSamples = smooth.filter((s) => s.d >= alongKm - stepKm * 0.5);
  const sparkSpan = Math.max(4, maxRaw - minRaw);
  const gradeSpark: number[] = [];
  if (aheadSamples.length >= 2) {
    for (let k = 0; k < sparkLen; k++) {
      const idx = Math.round((k * (aheadSamples.length - 1)) / (sparkLen - 1));
      gradeSpark.push(Math.max(0.08, Math.min(1, (aheadSamples[idx].e - minRaw) / sparkSpan)));
    }
  }

  // Current local grade at alongKm
  const curIdx = Math.min(smooth.length - 2, Math.max(1, Math.round((alongKm - startD) / stepKm)));
  const dDistM = Math.max(10, (smooth[curIdx + 1].d - smooth[curIdx - 1].d) * 1000);
  const currentGradePct = Math.round(((smooth[curIdx + 1].e - smooth[curIdx - 1].e) / dDistM) * 1000) / 10;

  let nextPeak: CruiseFeaturePoint | null = null;
  let nextValley: CruiseFeaturePoint | null = null;

  for (let i = 1; i < smooth.length - 1; i++) {
    const pt = smooth[i];
    if (pt.d < alongKm - triggerWindowKm * 0.5) continue;
    const gIn = pt.e - smooth[i - 1].e;
    const gOut = smooth[i + 1].e - pt.e;

    // Peak (Crest): rising or plateauing into crest, then dropping (gated by real prominenceThresholdM)
    if (!nextPeak && gIn >= -0.02 && gOut <= 0.02 && (gIn > 0.04 || gOut < -0.04)) {
      // Measure downhill distance & prominence until next trough or flat
      let minAfter = pt.e;
      let endDownD = pt.d;
      for (let j = i + 1; j < smooth.length; j++) {
        if (smooth[j].e < minAfter) {
          minAfter = smooth[j].e;
          endDownD = smooth[j].d;
        } else if (smooth[j].e - minAfter > prominenceThresholdM * 0.4) {
          break;
        }
      }
      if (pt.e - minAfter >= prominenceThresholdM) {
        const distKm = Math.max(0, pt.d - alongKm);
        nextPeak = {
          distKm: Math.round(distKm * 100) / 100,
          etaSec: Math.round((distKm * 1000) / effSpeedMps),
          eleM: Math.round(pt.e),
          remainingSpanKm: Math.round(Math.max(stepKm, endDownD - pt.d) * 100) / 100,
        };
      }
    }

    // Valley (Trough): dropping or bottoming into trough, then rising (gated by real prominenceThresholdM)
    if (!nextValley && gIn <= 0.02 && gOut >= -0.02 && (gIn < -0.04 || gOut > 0.04)) {
      let maxAfter = pt.e;
      let endUpD = pt.d;
      for (let j = i + 1; j < smooth.length; j++) {
        if (smooth[j].e > maxAfter) {
          maxAfter = smooth[j].e;
          endUpD = smooth[j].d;
        } else if (maxAfter - smooth[j].e > prominenceThresholdM * 0.4) {
          break;
        }
      }
      if (maxAfter - pt.e >= prominenceThresholdM) {
        const distKm = Math.max(0, pt.d - alongKm);
        nextValley = {
          distKm: Math.round(distKm * 100) / 100,
          etaSec: Math.round((distKm * 1000) / effSpeedMps),
          eleM: Math.round(pt.e),
          remainingSpanKm: Math.round(Math.max(stepKm, endUpD - pt.d) * 100) / 100,
        };
      }
    }

    if (nextPeak && nextValley) break;
  }

  // Decide active phase & clear actionable prompt
  let phase: CruiseSupportState['phase'] = 'STEADY';
  let headline = 'STEADY CRUISE';
  let subline = `Est. ground grade ${currentGradePct >= 0 ? '+' : ''}${currentGradePct}%`;

  const peakNear = nextPeak && nextPeak.distKm <= triggerWindowKm;
  const valleyNear = nextValley && nextValley.distKm <= triggerWindowKm;

  const coastSavingsPct = undefined; // terrain alone cannot measure fuel savings
  if (peakNear && (!valleyNear || nextPeak!.distKm <= nextValley!.distKm)) {
    phase = 'CRUISE_NOW_PEAK';
    headline = 'MAPPED TERRAIN CREST';
    subline = `Bare-earth estimate · ${fmtDist(nextPeak!.remainingSpanKm, units)} downhill`;
  } else if (valleyNear) {
    phase = 'ACCEL_NOW_VALLEY';
    headline = 'MAPPED TERRAIN VALLEY';
    subline = `Bare-earth estimate · ${fmtDist(nextValley!.remainingSpanKm, units)} climb`;
  } else if (nextPeak && (!nextValley || nextPeak.distKm <= nextValley.distKm)) {
    phase = 'APPROACHING_PEAK';
    headline = 'TERRAIN CREST AHEAD';
    subline = `Est. ground grade ${currentGradePct >= 0 ? '+' : ''}${currentGradePct}%`;
  } else if (nextValley) {
    phase = 'APPROACHING_VALLEY';
    headline = 'TERRAIN VALLEY AHEAD';
    subline = `Est. ground grade ${currentGradePct >= 0 ? '+' : ''}${currentGradePct}%`;
  }

  return {
    enabled: true,
    phase,
    currentGradePct,
    nextPeak,
    nextValley,
    headline,
    subline,
    elevationSource: eleSource,
    gradeSpark,
    coastSavingsPct,
  };
}

export function fmtSecMmSs(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, '0')}`;
}

export function formatCruiseFeatureMetric(
  pt: CruiseFeaturePoint,
  kind: 'PEAK' | 'VALLEY',
  mode: CruiseDisplayMode,
  units: Units
): string {
  const spanWord = kind === 'PEAK' ? 'downhill' : 'climb';
  const timeStr = fmtSecMmSs(pt.etaSec);
  const distStr = fmtDist(pt.distKm, units);
  const remStr = fmtDist(pt.remainingSpanKm, units);

  if (mode === 'TIME') return `${kind === 'PEAK' ? 'Peak' : 'Valley'} in ${timeStr}`;
  if (mode === 'DISTANCE') return `${kind === 'PEAK' ? 'Peak' : 'Valley'} ${distStr}`;
  if (mode === 'REMAINING') return `${remStr} ${spanWord} left`;
  return `${timeStr} • ${distStr} • ${remStr} ${spanWord}`;
}
