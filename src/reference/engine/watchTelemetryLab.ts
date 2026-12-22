/**
 * watchTelemetryLab.ts — Pure JJ's Lab analytics for:
 *   - Lab #2: Real route polyline corner-curvature & DEM-gated Eco-Glide coast advisory
 *   - Lab #3: Emergency median crossover GeoJSON export
 *   - Lab #4: Apple Watch RAM & Battery Efficiency Envelope Governor (honest JS-tracked model)
 */
import type { ComputedRoute, TripStatsSnapshot } from '../types/navigation';
import { DEFAULT_CORNER_TARGET_G, MIN_CORNER_TARGET_G, MAX_CORNER_TARGET_G } from './skidpadEvidence';
import type { MemoryBudgetProfile } from './memoryGovernor';
import type { MedianCrossoverRecord } from './medianCrossoverParser';

const G_ACCEL = 9.80665;
/** Lateral acceleration at the mapped upcoming radius. Not a sensor/grip/safety measurement. */
export function lateralGAtSpeed(speedMps: number | null, radiusM: number | null): number | null {
  if (speedMps === null || radiusM === null || !Number.isFinite(speedMps) || !Number.isFinite(radiusM) || speedMps < 0 || radiusM <= 0) return null;
  return speedMps * speedMps / (radiusM * G_ACCEL);
}
const M_PER_DEG = 111_320;

export interface UpcomingCornerAdvisory {
  available: boolean;
  reason?: string;
  aheadMeters: number | null;
  radiusM: number | null;
  /** Arc diameter D = 2R (metres) of the tightest upcoming corner in the 1.5 km look-ahead window. */
  diameterM: number | null;
  advisorySpeedMps: number | null;
  predictedLateralG: number | null;
  requiresSlowdown: boolean;
  demCoastDistanceM: number | null;
  gradePct: number | null;
  demVerified: boolean;
}

/**
 * Inspects the next 1.5 km of the active route polyline using 3-point Menger curvature
 * to identify the tightest upcoming corner, lateral-g load at current/cruise speed,
 * and grade-adjusted Eco-Glide coast-down distance (strictly gated on real DEM elevation).
 */
export function computeUpcomingCornerAdvisory(
  route: ComputedRoute | null | undefined,
  routeProgressKm: number,
  currentSpeedMps: number,
  cornerWarnG: number,
  vehicleMaxMps?: number,
): UpcomingCornerAdvisory {
  if (!route || route.pointCount < 5) {
    return { available: false, reason: 'Activate a mapped road route to inspect upcoming corners.', aheadMeters: null, radiusM: null, diameterM: null, advisorySpeedMps: null, predictedLateralG: null, requiresSlowdown: false, demCoastDistanceM: null, gradePct: null, demVerified: false };
  }
  const p = route.polyline;
  const n = route.pointCount;
  const startKm = Math.max(0, routeProgressKm);
  const endKm = Math.min(route.totalDistanceKm, startKm + 1.5);
  if (endKm - startKm < 0.04) {
    return { available: false, reason: 'Approaching destination (<40 m remaining).', aheadMeters: null, radiusM: null, diameterM: null, advisorySpeedMps: null, predictedLateralG: null, requiresSlowdown: false, demCoastDistanceM: null, gradePct: null, demVerified: false };
  }

  // Use the SAME real DEM source check as insideLanePotential.ts so CORNER and INSIDE LINE never disagree.
  const demSrc = route.terrain?.source ?? route.diagnostics?.elevationSource;
  const demVerified = demSrc === 'SRTM_HGT' || demSrc === 'USGS_3DEP_30M' || demSrc === 'TERRARIUM_DEM' || demSrc === 'COPERNICUS_DEM_90M' || demSrc === 'SRTM_90M';
  const sampleEleAtKm = (km: number, fallbackIdx: number): number => {
    if (route.terrain && route.terrain.eles.length >= 2 && route.terrain.stepKm > 0) {
      const f = Math.max(0, Math.min(route.terrain.eles.length - 1, km / route.terrain.stepKm));
      const i0 = Math.floor(f), i1 = Math.min(route.terrain.eles.length - 1, i0 + 1), t = f - i0;
      return route.terrain.eles[i0] * (1 - t) + route.terrain.eles[i1] * t;
    }
    return p[fallbackIdx * 4 + 2];
  };
  const gLim = Math.max(MIN_CORNER_TARGET_G, Math.min(MAX_CORNER_TARGET_G,
    Number.isFinite(cornerWarnG) ? cornerWarnG : DEFAULT_CORNER_TARGET_G));
  const evalSpeed = Number.isFinite(currentSpeedMps) && currentSpeedMps >= 0 ? currentSpeedMps : NaN; // never substitute a cruising speed for zero/unknown
  // Suppress gentle sweeping geometry beyond R550 m in the compact UI. At 65 mph, R550 m is
  // about 0.16g; this is a readability filter, not a road-design or safe-speed boundary.
  const maxCreditedRadiusM = 550;

  let minRadius = Infinity;
  let bestAheadM = 0;
  let bestGradePct: number | null = null;

  for (let i = 1; i < n - 1; i++) {
    const kmB = p[i * 4 + 3];
    if (kmB < startKm + 0.025 || kmB > endKm) continue;
    // Pick neighbors at least ~28 m away to suppress Float32 coordinate quantization noise (~0.65 m ULP at -105° lon)
    let ia = i - 1;
    while (ia > 0 && (kmB - p[ia * 4 + 3]) * 1000 < 28) ia--;
    let ic = i + 1;
    while (ic < n - 1 && (p[ic * 4 + 3] - kmB) * 1000 < 28) ic++;
    const latA = p[ia * 4], lonA = p[ia * 4 + 1];
    const latB = p[i * 4], lonB = p[i * 4 + 1];
    const latC = p[ic * 4], lonC = p[ic * 4 + 1];
    const cos = Math.max(0.15, Math.cos((latB * Math.PI) / 180));
    const ax = (lonA - lonB) * M_PER_DEG * cos, ay = (latA - latB) * M_PER_DEG;
    const cx = (lonC - lonB) * M_PER_DEG * cos, cy = (latC - latB) * M_PER_DEG;
    const ab = Math.hypot(ax, ay);
    const bc = Math.hypot(cx, cy);
    const ac = Math.hypot(cx - ax, cy - ay);
    const twiceArea = Math.abs(ax * cy - ay * cx);
    if (ab < 12 || bc < 12 || ac < 12 || twiceArea < 1e-3) continue;
    // Circumradius R = (ab * bc * ac) / (4 * area) = (ab * bc * ac) / (2 * twiceArea)
    const radius = (ab * bc * ac) / (2 * twiceArea);
    if (radius < 6 || radius > maxCreditedRadiusM) continue;
    if (radius < minRadius) {
      minRadius = radius;
      bestAheadM = Math.round((kmB - startKm) * 1000);
      if (demVerified) {
        const spanM = Math.max(20, (p[ic * 4 + 3] - p[ia * 4 + 3]) * 1000);
        const dz = sampleEleAtKm(p[ic * 4 + 3], ic) - sampleEleAtKm(p[ia * 4 + 3], ia);
        if (Number.isFinite(dz)) bestGradePct = Math.round((dz / spanM) * 1000) / 10;
      }
    }
  }

  if (!Number.isFinite(minRadius)) {
    return { available: true, aheadMeters: null, radiusM: null, diameterM: null, advisorySpeedMps: null, predictedLateralG: 0, requiresSlowdown: false, demCoastDistanceM: null, gradePct: null, demVerified, reason: 'No tight corner in the next 1.5 km (all curves R > 550 m).' };
  }

  // Idealized lateral-acceleration model only. 38 m/s is a UI/model ceiling, NOT a legal limit.
  // Tire grip, banking, weather, visibility and traffic are not measured by this equation.
  const rawAdvisoryMps = Math.sqrt(gLim * G_ACCEL * minRadius);
  const vehicleCap = typeof vehicleMaxMps === 'number' && Number.isFinite(vehicleMaxMps) && vehicleMaxMps > 0 ? vehicleMaxMps : 38;
  const advisorySpeedMps = Math.min(38, vehicleCap, rawAdvisoryMps);
  const predictedLateralG = lateralGAtSpeed(evalSpeed, minRadius);
  const requiresSlowdown = evalSpeed > advisorySpeedMps * 1.05;

  // Grade-adjusted lift-and-coast distance strictly requires real DEM elevation (AGENTS honesty rule)
  let demCoastDistanceM: number | null = null;
  if (demVerified && requiresSlowdown && bestGradePct !== null) {
    const rollingDrag = 0.014;
    const gradeFactor = bestGradePct / 100;
    const effDecel = Math.max(0.25, (rollingDrag + gradeFactor) * G_ACCEL + 0.32); // coast + engine braking
    demCoastDistanceM = Math.round(Math.max(0, (evalSpeed * evalSpeed - advisorySpeedMps * advisorySpeedMps) / (2 * effDecel)));
  }

  const rRounded = Math.round(minRadius);
  return {
    available: true,
    aheadMeters: bestAheadM,
    radiusM: rRounded,
    diameterM: rRounded * 2,
    advisorySpeedMps: Math.round(advisorySpeedMps * 10) / 10,
    predictedLateralG,
    requiresSlowdown,
    demCoastDistanceM,
    gradePct: bestGradePct,
    demVerified,
  };
}

export interface WatchEfficiencyReport {
  profile: MemoryBudgetProfile;
  targetBudgetBytes: number;
  trackedAppBytes: number;
  utilizationPct: number;
  headroomStatus: 'OPTIMAL' | 'ELEVATED' | 'PRESSURE';
  livePowerMw: number;
  enduranceHours: {
    mode3dSat: number;
    mode2dTopo: number;
    modeUltraAod: number;
  };
  batteryCapacityWh: number;
  recommendations: string[];
  honestyDisclosure: string;
}

/**
 * Honest Apple Watch RAM & Battery envelope model derived from live tracked app bytes and render duty.
 * Explicitly distinguishes JS-tracked caches from unmeasurable native WebKit/GPU/Jetsam memory.
 */
export function computeWatchEfficiencyReport(
  stats: TripStatsSnapshot,
  profile: MemoryBudgetProfile,
  drapeMs: number,
  rendererKind: string,
): WatchEfficiencyReport {
  const targetBudgetBytes =
    profile === 'S6_24M' ? 24 * 1048576 : profile === 'ULTRA_512M' ? 512 * 1048576 : 128 * 1048576;
  const b = stats.ramBreakdown;
  const trackedAppBytes =
    b.basemapBytes + b.sectorBytes + b.contourBytes + b.model3dBytes + b.routeBytes + b.breadcrumbBytes;
  const utilizationPct = Math.round((trackedAppBytes / Math.max(1, targetBudgetBytes)) * 1000) / 10;
  const headroomStatus: WatchEfficiencyReport['headroomStatus'] =
    utilizationPct < 55 ? 'OPTIMAL' : utilizationPct < 82 ? 'ELEVATED' : 'PRESSURE';

  // Series 6 (~1.17 Wh) vs Apple Watch Ultra (~2.18 Wh) nominal battery energy
  const batteryCapacityWh = profile === 'S6_24M' ? 1.17 : 2.18;
  const baseMw = Math.max(120, stats.watchPowerMw || (profile === 'S6_24M' ? 310 : 380));
  const mode3dSatMw = Math.max(260, baseMw * (rendererKind === 'webgl-aniso' ? 1.0 : 1.15));
  const mode2dTopoMw = Math.max(145, mode3dSatMw * 0.62);
  const modeUltraAodMw = Math.max(78, mode3dSatMw * 0.34);

  const hrs = (mw: number) => Math.round(((batteryCapacityWh * 1000) / mw) * 10) / 10;
  const recommendations: string[] = [];
  if (utilizationPct >= 75) {
    recommendations.push('Trim transient tile/contour caches to keep WebKit cache footprint lean.');
  }
  if (drapeMs > 14) {
    recommendations.push(`Ground drape averaging ${drapeMs.toFixed(1)} ms; switch to 2D Topo or lower relief for cooler watch operation.`);
  }
  if (profile === 'S6_24M' && b.model3dBytes > 250_000) {
    recommendations.push('Remove unused custom 3D .OBJ models on Series 6 24 MiB target.');
  }
  if (!recommendations.length) {
    recommendations.push('Tracked caches and drape latency are well inside the selected watch cache target.');
  }

  return {
    profile,
    targetBudgetBytes,
    trackedAppBytes,
    utilizationPct,
    headroomStatus,
    livePowerMw: Math.round(baseMw),
    enduranceHours: {
      mode3dSat: hrs(mode3dSatMw),
      mode2dTopo: hrs(mode2dTopoMw),
      modeUltraAod: hrs(modeUltraAodMw),
    },
    batteryCapacityWh,
    recommendations,
    honestyDisclosure:
      'Tracks JS/IndexedDB app structures only; WebKit cannot expose native watchOS GPU memory, Jetsam headroom, or hardware battery SoC.',
  };
}

/** RFC 7946 GeoJSON export for JJ's Lab #3 Emergency Median Crossovers (preserving verified/candidate status). */
export function exportMedianCrossoversGeoJson(records: MedianCrossoverRecord[]): string {
  return JSON.stringify(
    {
      type: 'FeatureCollection',
      generatedAt: new Date().toISOString(),
      notice: 'OFFICIAL / EMERGENCY VEHICLES ONLY. AERIAL_VISUAL_CANDIDATE entries are unverified; obey posted signs.',
      features: records.map((mc) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [mc.lon, mc.lat] },
        properties: {
          highwayRef: mc.highwayRef,
          highwayName: mc.highwayName,
          direction: mc.direction,
          mileMarker: mc.mileMarker,
          mileMarkerSource: mc.mileMarkerSource,
          gapWidthM: mc.gapWidthM,
          vegetationRatio: mc.vegetationRatio,
          pavementScore: mc.pavementScore,
          confidence: mc.confidence,
          source: mc.source,
          verified: mc.verified,
          detectedAt: mc.detectedAt,
        },
      })),
    },
    null,
    2,
  );
}
