/**
 * insideLanePotential.ts — JJ's Lab "Hug Inside Lane" exact 3D sloped-curve calculator.
 *
 * Walks the actual travelled polyline (all route sources: detailed OSM packs, HD/city sectors, OSRM,
 * hybrid, and signed NA network). Continuous same-direction bends are merged into curves, measuring:
 *   1) Horizontal curved arc length L_h (m) from the real polyline vertices
 *   2) Total deflection sweep theta (rad) and semicircle diameter D = 2R = 2 * L_h / theta
 *   3) Real vertical elevation change dz (m) across the curve (from real DEM profile when present)
 *   4) Inside-lane width offset w (using OSM directional lanes where recorded -> `surveyedM`;
 *      conservative road-class width model elsewhere -> `modeledM`, clearly separated & never conflated)
 *
 * Advisory laboratory geometry comparison ONLY — never subtracts from GPS odometer or instructs
 * illegal lane changes. Obey road markings and traffic law.
 */
import type { ComputedRoute } from '../types/navigation';
import { insideLane3dCurveSaved, MIN_TURN_DEFLECTION_RAD } from './turnGeometry';

export type InsideLineScope = 'NEXT_1MI' | 'NEXT_5MI' | 'NEXT_25MI' | 'NEXT_50MI' | 'REMAINING' | 'ENTIRE_ROUTE';
export const INSIDE_SCOPE_EVENT = 'watchnav-inside-scope';

export interface InsideLanePotential {
  /** Total 3D slope-adjusted inside-lane potential across the ENTIRE route (surveyedM + modeledM) */
  totalM: number;
  /** Portion computed strictly from OSM-surveyed directional lane counts (entire route) */
  surveyedM: number;
  /** Portion computed with conservative road-class lane width model (entire route) */
  modeledM: number;
  /** Potential remaining ahead from `alongKm` to the destination */
  aheadM: number;
  /** Potential already passed from origin to `alongKm` */
  passedM: number;
  bends: number;
  measuredBends: number;
  assumedBends: number;
  /** Total horizontal distance spent inside curved segments along the route (km) */
  totalCurveArcKm: number;
  /** Arc-weighted mean semicircle diameter (2R) across all credited curves (m) */
  meanCurveDiameterM: number;
  /** Meters by which vertical hill slope reduced flat-plane savings (real DEM) */
  slopeReductionM: number;
  /** True when curve vertical slope used real DEM elevation (not flat/unloaded) */
  hasRealDemSlope: boolean;
  routeKm: number;
  /** Windowed savings inside `[alongKm, alongKm + windowKm]` when a look-ahead window is requested */
  windowKm: number | null;
  windowM: number;
  windowSurveyedM: number;
  windowModeledM: number;
  windowBends: number;
  windowMeasuredBends: number;
  windowMeanDiameterM: number;
}

const D2R = Math.PI / 180;
function bearing(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const y = Math.sin((lon2 - lon1) * D2R) * Math.cos(lat2 * D2R);
  const x = Math.cos(lat1 * D2R) * Math.sin(lat2 * D2R) - Math.sin(lat1 * D2R) * Math.cos(lat2 * D2R) * Math.cos((lon2 - lon1) * D2R);
  return ((Math.atan2(y, x) / D2R) + 360) % 360;
}

function sampleRouteEleM(route: ComputedRoute, km: number): number {
  if (route.terrain && route.terrain.eles.length >= 2 && route.terrain.stepKm > 0) {
    const f = Math.max(0, Math.min(route.terrain.eles.length - 1, km / route.terrain.stepKm));
    const i0 = Math.floor(f);
    const i1 = Math.min(route.terrain.eles.length - 1, i0 + 1);
    const t = f - i0;
    return route.terrain.eles[i0] * (1 - t) + route.terrain.eles[i1] * t;
  }
  const p = route.polyline;
  const n = route.pointCount;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (p[mid * 4 + 3] <= km) lo = mid;
    else hi = mid;
  }
  const d0 = p[lo * 4 + 3], d1 = p[hi * 4 + 3];
  const t = d1 > d0 ? Math.max(0, Math.min(1, (km - d0) / (d1 - d0))) : 0;
  return p[lo * 4 + 2] * (1 - t) + p[hi * 4 + 2] * t;
}

export function computeInsideLanePotential(route: ComputedRoute | null, alongKm = 0, windowKm: number | null = null): InsideLanePotential | null {
  if (!route || route.pointCount < 3) return null;
  const p = route.polyline;
  const n = route.pointCount;
  const mans = route.maneuvers;

  const eleSrc = route.terrain?.source ?? route.diagnostics?.elevationSource;
  const realDem = route.diagnostics?.elevationComplete === true && ['SRTM_HGT','USGS_3DEP_30M','TERRARIUM_DEM','COPERNICUS_DEM_90M','SRTM_90M'].includes(eleSrc ?? '');
  const sampleSpacingM = Math.max(route.diagnostics?.elevationResolutionM ?? Infinity, (route.terrain?.stepKm ?? 0) * 1000);
  let hasRealDemSlope = false;

  let mi = 0;
  const laneAt = (km: number): { lanes: number; measured: boolean } => {
    while (mi + 1 < mans.length && mans[mi + 1].cumulativeDistanceKm <= km) mi++;
    const near = [mans[mi], mans[mi + 1]]
      .filter(m => m && Math.abs(m.cumulativeDistanceKm - km) <= 0.12)
      .sort((a, b) => Math.abs(a.cumulativeDistanceKm - km) - Math.abs(b.cumulativeDistanceKm - km));
    for (const m of near) {
      if (m.laneEvidence === 'OSM_WAY' && m.lanes && m.lanes >= 1) return { lanes: m.lanes, measured: true };
      if (m.laneEvidence === 'OSM_WAY' && m.turnLanes) return { lanes: Math.max(1, m.turnLanes.split('|').length), measured: true };
    }
    const active = mans[Math.max(0, Math.min(mi, mans.length - 1))];
    // Conservative modeled directional lanes by road class (honestly counted as modeled, NOT surveyed)
    const modeledLanes = active && active.roadClass === 'A' ? 2 : active && active.roadClass === 'B' ? 2 : 1;
    return { lanes: modeledLanes, measured: false };
  };

  let total = 0;
  let surveyedM = 0;
  let modeledM = 0;
  let ahead = 0;
  let bends = 0;
  let measuredBends = 0;
  let totalCurveArcM = 0;
  let weightedDiameterSum = 0;
  let slopeReductionSum = 0;

  const winEndKm = windowKm !== null && Number.isFinite(windowKm) && windowKm > 0 ? alongKm + windowKm : Infinity;
  let winSaved = 0, winSurveyed = 0, winModeled = 0, winBends = 0, winMeasuredBends = 0, winArcM = 0, winDiamSum = 0;

  let runSumDeg = 0;
  let runStartKm = 0;
  let runEndKm = 0;
  let runArcM = 0;
  let runSign = 0;

  const flush = () => {
    const absDeg = Math.abs(runSumDeg);
    const theta = absDeg * D2R;
    // Use accumulated curved-segment arc length (capped per straight leg so long straight approaches into a
    // 90° intersection turn do not inflate the bend's arc length and diameter to >1 km!).
    const arcLenM = Math.max(8, runArcM > 0 ? runArcM : (runEndKm - runStartKm) * 1000);
    // Reject near-straight highway drift where mean radius R = arcLenM / theta exceeds 2,200 m (diameter > 4.4 km)
    const radiusM = theta > 1e-6 ? arcLenM / theta : Infinity;
    if (runSign !== 0 && theta >= MIN_TURN_DEFLECTION_RAD && radiusM <= 2200) {
      const midKm = (runStartKm + runEndKm) * 0.5;
      const { lanes, measured } = laneAt(midKm);
      const structure = route.terrainExclusions?.some(([start,end])=> start < runEndKm && end > runStartKm);
      const slopeEligible = realDem && !structure && sampleSpacingM <= arcLenM && sampleSpacingM <= 250;
      const dz = slopeEligible ? sampleRouteEleM(route, runEndKm) - sampleRouteEleM(route, runStartKm) : 0;
      if (slopeEligible && Number.isFinite(dz)) hasRealDemSlope = true;
      const res = insideLane3dCurveSaved(arcLenM, absDeg, dz, lanes);
      if (res.savedM > 0.01) {
        total += res.savedM;
        if (measured) {
          surveyedM += res.savedM;
          measuredBends++;
        } else {
          modeledM += res.savedM;
        }
        bends++;
        totalCurveArcM += arcLenM;
        weightedDiameterSum += res.diameterM * arcLenM;
        slopeReductionSum += res.slopeReductionM;
        if (runEndKm >= alongKm) ahead += res.savedM;
        if (runEndKm >= alongKm && runStartKm <= winEndKm) {
          winSaved += res.savedM;
          if (measured) { winSurveyed += res.savedM; winMeasuredBends++; }
          else winModeled += res.savedM;
          winBends++;
          winArcM += arcLenM;
          winDiamSum += res.diameterM * arcLenM;
        }
      }
    }
    runSumDeg = 0;
    runArcM = 0;
    runSign = 0;
  };

  let prevB = bearing(p[0], p[1], p[4], p[5]);
  for (let i = 1; i < n - 1; i++) {
    const nb = bearing(p[i * 4], p[i * 4 + 1], p[(i + 1) * 4], p[(i + 1) * 4 + 1]);
    const d = ((nb - prevB + 540) % 360) - 180;
    prevB = nb;
    const prevKm = p[(i - 1) * 4 + 3];
    const km = p[i * 4 + 3];
    const nextKm = p[(i + 1) * 4 + 3];
    if (Math.abs(d) < 0.8) {
      if (runSign !== 0 && km - runEndKm > 0.08) flush();
      continue;
    }
    const sign = d > 0 ? 1 : -1;
    // Allow sweeping highway curves up to 1.2 km continuous arc before flushing
    if (runSign !== 0 && (sign !== runSign || km - runStartKm > 1.2)) flush();
    const inLegM = Math.min(40, Math.max(0, (km - prevKm) * 1000));
    const outLegM = Math.min(40, Math.max(0, (nextKm - km) * 1000));
    if (runSign === 0) {
      runSign = sign;
      runStartKm = Math.max(prevKm, km - inLegM / 1000);
      runArcM = inLegM * 0.5 + outLegM * 0.5;
    } else {
      runArcM += Math.min(80, Math.max(0, (km - runEndKm) * 1000)) + outLegM * 0.5;
    }
    runSumDeg += d;
    runEndKm = Math.min(nextKm, km + outLegM / 1000);
  }
  flush();

  const meanCurveDiameterM = totalCurveArcM > 0 ? Math.round(weightedDiameterSum / totalCurveArcM) : 0;
  const windowMeanDiameterM = winArcM > 0 ? Math.round(winDiamSum / winArcM) : meanCurveDiameterM;
  return {
    totalM: Math.round(total * 10) / 10,
    surveyedM: Math.round(surveyedM * 10) / 10,
    modeledM: Math.round(modeledM * 10) / 10,
    aheadM: Math.round(ahead * 10) / 10,
    passedM: Math.round((total - ahead) * 10) / 10,
    bends,
    measuredBends,
    assumedBends: bends - measuredBends,
    totalCurveArcKm: Math.round((totalCurveArcM / 1000) * 100) / 100,
    meanCurveDiameterM,
    slopeReductionM: Math.round(slopeReductionSum * 100) / 100,
    hasRealDemSlope,
    routeKm: route.totalDistanceKm,
    windowKm: windowKm !== null && Number.isFinite(windowKm) && windowKm > 0 ? windowKm : null,
    windowM: Math.round(winSaved * 10) / 10,
    windowSurveyedM: Math.round(winSurveyed * 10) / 10,
    windowModeledM: Math.round(winModeled * 10) / 10,
    windowBends: winBends,
    windowMeasuredBends: winMeasuredBends,
    windowMeanDiameterM,
  };
}

/** Right/left turn counts from manoeuvres for routes that carry no engine analytics (stop signs/lights unknown). */
export function deriveTurnCounts(route: ComputedRoute): { right: number; left: number } {
  let right = 0, left = 0;
  for (const m of route.maneuvers) {
    if (m.turnType === 'RIGHT' || m.turnType === 'SLIGHT_RIGHT') right++;
    else if (m.turnType === 'LEFT' || m.turnType === 'SLIGHT_LEFT') left++;
  }
  return { right, left };
}
