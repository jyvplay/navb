import {
  AdvOsmRegionPackId,
  ComputedRoute,
  EcoGlideAdvisory,
  JjLabRoutingOptions,
  NavProgress,
  RouteManeuver,
  RouteProfile,
} from '../types/navigation';
import { ADVOSM_EDGES } from '../data/advosmContinentalData';
import { computeSectorStreetRoute, getRoutingSectorFor, prefetchCitySectorsAround } from './advosmSectorEngine';
import {
  computeContinentalRoute,
  computeUpAheadAlerts,
  ContinentalRouteOptions,
  findNearestAdvOsmNode,
  haversineKm,
  initialBearingDeg,
} from './continentalRouter';
import { findNearestCorridorPoint, getCorridorGeometry, sampleCorridorElevationM } from './corridorGeometry';
import { DEFAULT_VEHICLE, planRouteStops } from './cruiseSupport';
import { demElevation } from './dem';
import { fetchOnlineOsmRoute, syncCachedOsmRouteLookup } from './onlineRoadRouter';
import { sampleOfflineElevationMeters } from './powerGovernor';
import { computeHybridOfflineRoute } from './hybridRouter';

const D2R = Math.PI / 180;
/** Live reroutes use the same strict access guard as the preparation gate (prepareRoadRoute.MAX_NA_ACCESS_SNAP_KM). */
const LIVE_REROUTE_NA_SNAP_KM = 12;
const M_PER_DEG = 111_320;

// ---------------------------------------------------------------------------
// 1. GPS Kalman filter — constant-velocity model, independent E/N axes (meters)
// ---------------------------------------------------------------------------
class AxisKF {
  x = 0;
  v = 0;
  p00 = 1e6;
  p01 = 0;
  p11 = 100;

  predict(dt: number, q: number): void {
    this.x += this.v * dt;
    const dt2 = dt * dt;
    const p00 = this.p00 + dt * (2 * this.p01 + dt * this.p11) + (q * dt2 * dt2) / 4;
    const p01 = this.p01 + dt * this.p11 + (q * dt2 * dt) / 2;
    const p11 = this.p11 + q * dt2;
    this.p00 = p00;
    this.p01 = p01;
    this.p11 = p11;
  }

  update(z: number, r: number): void {
    const s = this.p00 + r;
    const k0 = this.p00 / s;
    const k1 = this.p01 / s;
    const y = z - this.x;
    this.x += k0 * y;
    this.v += k1 * y;
    const p00 = (1 - k0) * this.p00;
    const p01 = (1 - k0) * this.p01;
    const p11 = this.p11 - k1 * this.p01;
    this.p00 = p00;
    this.p01 = p01;
    this.p11 = p11;
  }
}

export class GeoKalman {
  private e = new AxisKF();
  private n = new AxisKF();
  private originLat = 0;
  private originLon = 0;
  private lastT = 0;
  private init = false;

  reset(): void {
    this.init = false;
  }

  /** Returns smoothed lat/lon + filter velocity. accel σ≈2.5 m/s² handles walk → highway. */
  update(lat: number, lon: number, accuracyM: number, tMs: number): { lat: number; lon: number; speed: number; course: number | null } {
    const cos = Math.cos(this.originLat * D2R);
    if (!this.init || haversineKm(lat, lon, this.originLat, this.originLon) > 50) {
      this.originLat = lat;
      this.originLon = lon;
      this.e = new AxisKF();
      this.n = new AxisKF();
      this.e.p00 = this.n.p00 = accuracyM * accuracyM;
      this.lastT = tMs;
      this.init = true;
      return { lat, lon, speed: 0, course: null };
    }
    const dt = Math.min(130, Math.max(0.05, (tMs - this.lastT) / 1000));
    this.lastT = tMs;
    const zE = (lon - this.originLon) * M_PER_DEG * cos;
    const zN = (lat - this.originLat) * M_PER_DEG;
    const q = 6.25; // (2.5 m/s²)²
    const r = Math.max(9, accuracyM * accuracyM);
    // Long UltraTrac gaps: inflate velocity uncertainty so the filter re-converges fast
    if (dt > 20) {
      this.e.p11 = this.n.p11 = 400;
    }
    this.e.predict(dt, q);
    this.n.predict(dt, q);
    this.e.update(zE, r);
    this.n.update(zN, r);
    const sLat = this.originLat + this.n.x / M_PER_DEG;
    const sLon = this.originLon + this.e.x / (M_PER_DEG * cos);
    const speed = Math.hypot(this.e.v, this.n.v);
    const course = speed > 0.8 ? (Math.atan2(this.e.v, this.n.v) / D2R + 360) % 360 : null;
    return { lat: sLat, lon: sLon, speed, course };
  }
}

// ---------------------------------------------------------------------------
// 2. Route snapping & progress
// ---------------------------------------------------------------------------
export interface SnapResult {
  segIdx: number;
  t: number;
  lat: number;
  lon: number;
  crossTrackM: number;
  alongKm: number;
  segLenM: number;
}

/**
 * Windowed nearest-segment search around the previous match (O(window)), with a
 * full-scan fallback when the windowed match is poor (e.g. after a reroute).
 */
/**
 * Map-match a GPS fix onto the active navigation polyline when the nearest
 * route point lies within the GPS error diameter (2 × reported accuracy radius;
 * falls back to 15 m radius / 30 m diameter only when accuracy is unknown).
 * Returns null outside that circle so the raw GPS position is preserved.
 */
export function fuzzySnapOnRoute(
  route: ComputedRoute,
  lat: number,
  lon: number,
  hintSeg: number,
  accuracyM: number,
): SnapResult | null {
  const snap = snapToRoute(route, lat, lon, hintSeg);
  if (!snap) return null;
  const radiusM = Number.isFinite(accuracyM) && accuracyM > 0 ? accuracyM : 15;
  const diameterM = radiusM * 2;
  return snap.crossTrackM <= diameterM ? snap : null;
}

export function snapToRoute(route: ComputedRoute, lat: number, lon: number, hintSeg: number): SnapResult | null {
  const poly = route.polyline;
  const n = route.pointCount;
  if (n < 2) return null;
  const cos = Math.cos(lat * D2R);

  const scan = (from: number, to: number): SnapResult | null => {
    let best: SnapResult | null = null;
    for (let i = Math.max(0, from); i < Math.min(n - 1, to); i++) {
      const aLat = poly[i * 4];
      const aLon = poly[i * 4 + 1];
      const bLat = poly[(i + 1) * 4];
      const bLon = poly[(i + 1) * 4 + 1];
      const ax = (aLon - lon) * M_PER_DEG * cos;
      const ay = (aLat - lat) * M_PER_DEG;
      const bx = (bLon - lon) * M_PER_DEG * cos;
      const by = (bLat - lat) * M_PER_DEG;
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
      const px = ax + t * dx;
      const py = ay + t * dy;
      const d = Math.hypot(px, py);
      if (!best || d < best.crossTrackM) {
        const cumA = poly[i * 4 + 3];
        const cumB = poly[(i + 1) * 4 + 3];
        best = {
          segIdx: i,
          t,
          lat: aLat + (bLat - aLat) * t,
          lon: aLon + (bLon - aLon) * t,
          crossTrackM: d,
          alongKm: cumA + (cumB - cumA) * t,
          segLenM: Math.sqrt(len2),
        };
      }
    }
    return best;
  };

  let res = scan(hintSeg - 3, hintSeg + 12);
  // Full-resolution routes can have meter-spaced vertices. A 60 s GPS interval
  // can jump far beyond the hint window without actually leaving the road.
  if (!res || res.crossTrackM > (route.profile === 'TOPO_TREK' ? 20 : 40)) {
    const full = scan(0, n - 1);
    if (full && (!res || full.crossTrackM < res.crossTrackM)) res = full;
  }
  return res;
}

/**
 * Off-route corridor. The built-in AdvOSM continental graph is a coarse skeleton
 * (straight chords between junctions), so the corridor scales with segment length.
 * GPX tracks / TracBack / Go-To lines use a tight corridor.
 */
export function corridorFor(route: ComputedRoute, segLenM: number): number {
  if (route.kind === 'DIRECT') return Infinity; // Go-To never goes "off route"
  if (route.kind === 'TRACBACK') return 50;
  if (route.diagnostics?.prepared) return route.profile === 'TOPO_TREK' ? 28 : 48;
  // Street-level HD sector routes have short segments (< 600m): use tight urban/trail off-route corridor!
  if (segLenM < 600) {
    return route.profile === 'TOPO_TREK' ? 28 : 48;
  }
  const base = route.profile === 'TOPO_TREK' ? 60 : 150;
  return Math.max(base, Math.min(15000, segLenM * 0.09));
}

export function computeNavProgress(
  route: ComputedRoute,
  lat: number,
  lon: number,
  speedMps: number,
  hintSeg: number
): NavProgress | null {
  const snap = snapToRoute(route, lat, lon, hintSeg);
  if (!snap) return null;
  const corridorM = corridorFor(route, snap.segLenM);
  const total = route.totalDistanceKm;

  let remainingKm = Math.max(0, total - snap.alongKm);
  // For direct Go-To, remaining is the true geodesic distance to the destination
  if (route.kind === 'DIRECT' && route.destLat !== undefined && route.destLon !== undefined) {
    remainingKm = haversineKm(lat, lon, route.destLat, route.destLon);
  }

  let next: RouteManeuver | null = null;
  for (const m of route.maneuvers) {
    if (m.turnType === 'START') continue;
    if (m.cumulativeDistanceKm > snap.alongKm + 0.005) {
      next = m;
      break;
    }
  }
  const distToNextKm = next ? Math.max(0, next.cumulativeDistanceKm - snap.alongKm) : remainingKm;

  // ETA: fused live speed when moving, profile speed otherwise
  const profileKmh = route.profile === 'TOPO_TREK' ? 4.5 : route.profile === 'ADV_OVERLAND' ? 55 : 90;
  const liveKmh = speedMps * 3.6;
  const useKmh = liveKmh > 2 ? liveKmh * 0.6 + profileKmh * 0.4 : profileKmh;
  const etaMin = Math.round((remainingKm / Math.max(1, useKmh)) * 60);

  const target = next ?? route.maneuvers[route.maneuvers.length - 1];
  const bearingToNextDeg = target ? Math.round(initialBearingDeg(lat, lon, target.lat, target.lon)) : 0;
  const arriveM = route.profile === 'TOPO_TREK' || route.kind === 'DIRECT' ? 25 : 80;

  return {
    alongKm: snap.alongKm,
    remainingKm,
    crossTrackM: snap.crossTrackM,
    // Generalized highway centrelines sit up to ~150 m from the real carriageway: widen the corridor so a correct
    // drive is not reported as off-route, at the cost of slower wrong-road detection (disclosed in the route notes).
    corridorM: route.diagnostics?.guidanceLevel === 'HIGHWAY' ? Math.max(corridorM, 450) : corridorM,
    offRoute: snap.crossTrackM > (route.diagnostics?.guidanceLevel === 'HIGHWAY' ? Math.max(corridorM, 450) : corridorM),
    segIdx: snap.segIdx,
    nextManeuver: next,
    distToNextKm,
    etaMin,
    arrived: remainingKm * 1000 <= arriveM && snap.crossTrackM <= arriveM,
    bearingToNextDeg,
  };
}

// ---------------------------------------------------------------------------
// 3. Breadcrumb ring buffer (fixed RAM: 4096 pts × 2 × 4 B = 32 KB)
// ---------------------------------------------------------------------------
export class BreadcrumbTrail {
  readonly capacity: number;
  private buf: Float32Array;
  private head = 0;
  private count = 0;
  private lastLat = NaN;
  private lastLon = NaN;
  version = 0;

  constructor(capacity = 4096) {
    this.capacity = capacity;
    this.buf = new Float32Array(capacity * 2);
  }

  /** Distance-gated push (gate grows with speed to keep long drives in budget) */
  push(lat: number, lon: number, speedMps: number): boolean {
    const gate = speedMps > 15 ? 120 : speedMps > 4 ? 40 : 8;
    if (!Number.isNaN(this.lastLat) && haversineKm(lat, lon, this.lastLat, this.lastLon) * 1000 < gate) return false;
    this.buf[this.head * 2] = lat;
    this.buf[this.head * 2 + 1] = lon;
    this.head = (this.head + 1) % this.capacity;
    this.count = Math.min(this.capacity, this.count + 1);
    this.lastLat = lat;
    this.lastLon = lon;
    this.version++;
    return true;
  }

  get length(): number {
    return this.count;
  }

  /** Oldest → newest */
  forEach(fn: (lat: number, lon: number, i: number) => void): void {
    const start = (this.head - this.count + this.capacity) % this.capacity;
    for (let i = 0; i < this.count; i++) {
      const j = (start + i) % this.capacity;
      fn(this.buf[j * 2], this.buf[j * 2 + 1], i);
    }
  }

  clear(): void {
    this.head = 0;
    this.count = 0;
    this.lastLat = NaN;
    this.lastLon = NaN;
    this.version++;
  }
}

// ---------------------------------------------------------------------------
// 4. Route builders: Go-To (direct), coordinate→coordinate road route, TracBack
// ---------------------------------------------------------------------------
function polylineFromPoints(pts: Array<[number, number, number]>): { poly: Float32Array; total: number } {
  const poly = new Float32Array(pts.length * 4);
  let cum = 0;
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) cum += haversineKm(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
    poly[i * 4] = pts[i][0];
    poly[i * 4 + 1] = pts[i][1];
    poly[i * 4 + 2] = pts[i][2];
    poly[i * 4 + 3] = cum;
  }
  return { poly, total: cum };
}

function simpleRoute(
  pts: Array<[number, number, number]>,
  profile: RouteProfile,
  kind: 'DIRECT' | 'TRACBACK',
  destLabel: string
): ComputedRoute {
  const { poly, total } = polylineFromPoints(pts);
  const kmh = profile === 'TOPO_TREK' ? 4.5 : profile === 'ADV_OVERLAND' ? 45 : 70;
  const dur = Math.round((total / kmh) * 60);
  const first = pts[0];
  const last = pts[pts.length - 1];
  const brg = Math.round(initialBearingDeg(first[0], first[1], last[0], last[1]));
  const maneuvers: RouteManeuver[] = [
    {
      stepIndex: 0,
      nodeId: 0,
      nodeName: 'Current Position',
      instruction: kind === 'DIRECT' ? `Go To ${destLabel} — bearing ${brg}°` : `TracBack along your breadcrumb trail`,
      turnType: 'START',
      roadName: kind === 'DIRECT' ? `Direct ${brg}°` : 'TracBack',
      roadClass: profile === 'TOPO_TREK' ? '5' : '2',
      legDistanceKm: Math.round(total * 100) / 100,
      cumulativeDistanceKm: 0,
      etaMinutes: 0,
      lat: first[0],
      lon: first[1],
      ele: first[2],
      warnings: [],
      regionPack: 'Custom_GPX',
    },
    {
      stepIndex: 1,
      nodeId: 0,
      nodeName: destLabel,
      instruction: `Arrive at ${destLabel}`,
      turnType: 'ARRIVE',
      roadName: destLabel,
      roadClass: profile === 'TOPO_TREK' ? '5' : '2',
      legDistanceKm: 0,
      cumulativeDistanceKm: total,
      etaMinutes: dur,
      lat: last[0],
      lon: last[1],
      ele: last[2],
      warnings: [],
      regionPack: 'Custom_GPX',
    },
  ];
  return {
    originId: 0,
    destinationId: 0,
    profile,
    kind,
    destLabel,
    destLat: last[0],
    destLon: last[1],
    totalDistanceKm: Math.round(total * 100) / 100,
    totalDurationMin: dur,
    totalAscentM: 0,
    totalDescentM: 0,
    computeTimeMs: 0,
    ramUsedBytes: poly.byteLength,
    crossedRegions: [],
    polyline: poly,
    pointCount: pts.length,
    maneuvers,
    upAhead: computeUpAheadAlerts(first[0], first[1], brg),
    diagnostics: {
      algorithm: kind === 'TRACBACK' ? 'TRACBACK' : 'DIRECT_BEARING',
      statesExpanded: 0,
      roadFollowPct: kind === 'TRACBACK' ? 100 : 0,
      offRoadConnectorKm: kind === 'TRACBACK' ? 0 : Math.round(total * 10) / 10,
      isOnlineFetched: false,
      sourceLabel:
        kind === 'TRACBACK'
          ? 'Recorded Breadcrumb Trail (100% Track)'
          : 'Compass Bearing (No Local Street Map)',
    },
  };
}

/** Great-circle "Go To" line (Garmin Go-To / compass navigation) */
export function buildDirectRoute(
  from: { lat: number; lon: number },
  to: { lat: number; lon: number; label: string },
  profile: RouteProfile
): ComputedRoute {
  const dist = haversineKm(from.lat, from.lon, to.lat, to.lon);
  const steps = Math.max(2, Math.min(64, Math.ceil(dist / 25)));
  const pts: Array<[number, number, number]> = [];
  const p1 = from.lat * D2R;
  const l1 = from.lon * D2R;
  const p2 = to.lat * D2R;
  const l2 = to.lon * D2R;
  const d = (dist / 6371.0088) || 1e-9;
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const A = Math.sin((1 - f) * d) / Math.sin(d);
    const B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
    const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
    const z = A * Math.sin(p1) + B * Math.sin(p2);
    const lat = dist < 0.01 ? from.lat : Math.atan2(z, Math.hypot(x, y)) / D2R;
    const lon = dist < 0.01 ? from.lon : Math.atan2(y, x) / D2R;
    pts.push([lat, lon, 0]);
  }
  return simpleRoute(pts, profile, 'DIRECT', to.label);
}

/** TracBack: reverse breadcrumb trail as a followable route */
export function buildTracBackRoute(trail: BreadcrumbTrail, profile: RouteProfile): ComputedRoute | null {
  if (trail.length < 2) return null;
  const pts: Array<[number, number, number]> = [];
  trail.forEach((lat, lon) => pts.push([lat, lon, 0]));
  pts.reverse();
  return simpleRoute(pts, profile, 'TRACBACK', 'Trail Start');
}

/**
 * Road/trail route between arbitrary coordinates: snaps both ends onto the
 * offline AdvOSM graph, routes on-device, then appends the final off-grid leg.
 * Falls back to Go-To when both ends snap to the same junction.
 */
/**
 * Slices the real curving OpenStreetMap highway geometry when both endpoints lie along
 * the same North American / Territory corridor (eliminating straight-line fallbacks!).
 */
export function buildSameCorridorRoadRoute(
  edgeId: number,
  vStart: number,
  vEnd: number,
  from: { lat: number; lon: number },
  to: { lat: number; lon: number; label: string },
  profile: RouteProfile,
  routeOpts?: ContinentalRouteOptions
): ComputedRoute | null {
  const edge = ADVOSM_EDGES.find((e) => e.id === edgeId);
  const geom = getCorridorGeometry(edgeId);
  if (!edge || !geom || !geom.isRealRoad || vStart === vEnd) return null;

  const t0 = performance.now();
  const dir = vEnd > vStart ? 1 : -1;
  const pts: Array<[number, number, number, number]> = [];
  let cumKm = 0;
  let ascentM = 0;
  let descentM = 0;
  let realElePts = 0;
  const nVerts = Math.max(1, geom.pointCount - 1);

  const pushPt = (la: number, lo: number, vIdx: number) => {
    const srtm = demElevation(la, lo);
    const baked = sampleCorridorElevationM(edgeId, vIdx / nVerts);
    if (srtm !== null || baked !== null) realElePts++;
    const ele = srtm ?? baked ?? sampleOfflineElevationMeters(la, lo);
    if (pts.length > 0) {
      const prev = pts[pts.length - 1];
      const d = haversineKm(prev[0], prev[1], la, lo);
      if (d < 0.002) return;
      cumKm += d;
      const dE = ele - prev[2];
      if (dE > 0) ascentM += dE;
      else descentM += -dE;
    }
    pts.push([la, lo, ele, cumKm]);
  };

  for (let i = vStart; dir > 0 ? i <= vEnd : i >= vEnd; i += dir) {
    pushPt(geom.latLon[i * 2], geom.latLon[i * 2 + 1], i);
  }
  if (pts.length < 2) return null;
  const startSnapM = Math.round(haversineKm(from.lat, from.lon, pts[0][0], pts[0][1]) * 1000);
  const endSnapM = Math.round(haversineKm(to.lat, to.lon, pts[pts.length - 1][0], pts[pts.length - 1][1]) * 1000);

  const speedKmh = profile === 'TOPO_TREK' ? 4.8 : edge.speedLimitKmh * 0.92;
  const durMin = Math.max(1, Math.round((cumKm / Math.max(4, speedKmh)) * 60));
  const brg0 = Math.round(initialBearingDeg(pts[0][0], pts[0][1], pts[1][0], pts[1][1]));
  const shieldMatch = edge.roadName.match(/\b(I-\d+|US-\d+|ON-\d+|TCH-\d+|MEX-\d+D?|AK-\d+|HI-\d+|PR-\d+)\b/);

  const maneuvers: RouteManeuver[] = [
    {
      stepIndex: 0,
      nodeId: 0,
      nodeName: edge.roadName,
      instruction: `Follow ${edge.roadName} toward ${to.label}`,
      turnType: 'START',
      roadName: edge.roadName,
      roadClass: edge.roadClass,
      legDistanceKm: Math.round(cumKm * 10) / 10,
      cumulativeDistanceKm: 0,
      etaMinutes: 0,
      lat: pts[0][0],
      lon: pts[0][1],
      ele: pts[0][2],
      warnings: edge.warnings,
      regionPack: 'USA_West',
      jcvKind: 'STRAIGHT',
      shieldRef: shieldMatch ? shieldMatch[1] : undefined,
      signboardDest: to.label,
      lanes: edge.roadClass === 'A' ? 3 : 2,
      speedLimitKmh: edge.speedLimitKmh,
      departBearingDeg: brg0,
    },
    {
      stepIndex: 1,
      nodeId: 0,
      nodeName: to.label,
      instruction: `Arrive at ${to.label}`,
      turnType: 'ARRIVE',
      roadName: to.label,
      roadClass: edge.roadClass,
      legDistanceKm: 0,
      cumulativeDistanceKm: Math.round(cumKm * 10) / 10,
      etaMinutes: durMin,
      lat: pts[pts.length - 1][0],
      lon: pts[pts.length - 1][1],
      ele: pts[pts.length - 1][2],
      warnings: [],
      regionPack: 'USA_West',
    },
  ];

  const poly = new Float32Array(pts.length * 4);
  for (let i = 0; i < pts.length; i++) {
    poly[i * 4] = pts[i][0];
    poly[i * 4 + 1] = pts[i][1];
    poly[i * 4 + 2] = pts[i][2];
    poly[i * 4 + 3] = pts[i][3];
  }

  const hasRealDem = pts.length > 0 && realElePts >= Math.floor(pts.length * 0.75);
  const rt: ComputedRoute = {
    originId: 0,
    destinationId: 0,
    profile,
    objective: routeOpts?.objective ?? 'FASTEST',
    kind: 'GRAPH',
    destLabel: to.label,
    destLat: to.lat,
    destLon: to.lon,
    totalDistanceKm: Math.round(cumKm * 10) / 10,
    totalDurationMin: durMin,
    totalAscentM: Math.round(ascentM),
    totalDescentM: Math.round(descentM),
    computeTimeMs: Math.round((performance.now() - t0) * 100) / 100,
    ramUsedBytes: poly.byteLength,
    crossedRegions: [],
    polyline: poly,
    pointCount: pts.length,
    maneuvers,
    upAhead: computeUpAheadAlerts(pts[0][0], pts[0][1], brg0, maneuvers),
    diagnostics: {
      algorithm: 'BI_ALT_ASTAR',
      statesExpanded: Math.abs(vEnd - vStart),
      roadFollowPct: 100,
      offRoadConnectorKm: 0,
      startSnapM,
      endSnapM,
      elevationComplete: hasRealDem,
      elevationSource: hasRealDem ? 'TERRARIUM_DEM' : 'HYPSOMETRIC_MODEL',
      isOnlineFetched: false,
      sourceLabel: 'On-Device OSM Highway (100% Roads)',
    },
  };
  const plan = planRouteStops(rt, routeOpts?.vehicle ?? DEFAULT_VEHICLE);
  rt.plannedStops = plan.stops;
  rt.estimatedFuelUsed = plan.totalFuelUsed;
  return rt;
}

/**
 * Multi-tier offline road/trail router:
 *  1) Local AdvOSM HD/OTA Street Graph (Edge-Based Turn-Expanded A*)
 *  2) Same-corridor mid-highway real OSM road geometry slice
 *  3) Bidirectional ALT A* across the 182-corridor North America OSM Highway Graph
 *  4) Explicit Compass Bearing fallback ONLY if offline & off-network (honestly badged 0% road)
 */
export function buildCoordinateRoute(
  from: { lat: number; lon: number; headingDeg: number },
  to: { lat: number; lon: number; label: string },
  profile: RouteProfile,
  regions: AdvOsmRegionPackId[],
  labOpts?: Partial<JjLabRoutingOptions>,
  routeOpts?: ContinentalRouteOptions
): ComputedRoute {
  // Tier 1: Exact local street-level Edge-Based A* inside any loaded HD or OTA sector(s)
  const sec = getRoutingSectorFor(from.lat, from.lon, to.lat, to.lon);
  if (sec) {
    const streetRoute = computeSectorStreetRoute(sec, from, to, profile, labOpts, routeOpts);
    if (streetRoute) return streetRoute;
  }

  // Tier 1b: Synchronous offline hit from previously cached city-to-city OSM routes
  const cachedOsm = syncCachedOsmRouteLookup(from, to, profile);
  if (cachedOsm) return cachedOsm;

  // Tier 1c: Continent-wide signed-road network with city main-street access legs (HYBRID_STREET_HWY).
  // The same engine the preparation gate uses, so live reroutes never degrade to the sparse hub backbone
  // when a real signed road is within reach. Strict 12 km access guard; any gap is disclosed, never drawn.
  // City chunks are lazy. The visible-bbox render loop keeps the cities around the vehicle resident; this
  // fire-and-forget prefetch covers the destination sector so the next periodic reroute can snap synchronously.
  void prefetchCitySectorsAround([from, to], 0.01).catch(() => undefined);
  try {
    const hybrid = computeHybridOfflineRoute(from, to, profile, {
      objective: routeOpts?.objective,
      avoid: routeOpts?.avoid,
      lab: labOpts,
    }, LIVE_REROUTE_NA_SNAP_KM, routeOpts?.vehicle ?? DEFAULT_VEHICLE, routeOpts?.liveTraffic);
    if (hybrid.ok && hybrid.route.pointCount >= 2) {
      return { ...hybrid.route, destLabel: to.label, destLat: to.lat, destLon: to.lon };
    }
  } catch {
    // fall through to corridor / backbone tiers; they disclose their own limits
  }

  // Tier 2: Mid-corridor highway snap — if both points are near the SAME real highway, slice its actual OSM road!
  const snapA = findNearestCorridorPoint(from.lat, from.lon);
  const snapB = findNearestCorridorPoint(to.lat, to.lon);
  if (snapA && snapB && snapA.edgeId === snapB.edgeId && snapA.distKm < 35 && snapB.distKm < 35 && snapA.vertexIdx !== snapB.vertexIdx) {
    const sameHwy = buildSameCorridorRoadRoute(snapA.edgeId, snapA.vertexIdx, snapB.vertexIdx, from, to, profile, routeOpts);
    if (sameHwy) return sameHwy;
  }

  // Tier 3: Bidirectional ALT A* across real OSM Continental Highway Network
  const destNode = findNearestAdvOsmNode(to.lat, to.lon);
  const originNode = findNearestAdvOsmNode(from.lat, from.lon);
  const direct = haversineKm(from.lat, from.lon, to.lat, to.lon);
  if (originNode.node.id === destNode.node.id || direct < (profile === 'TOPO_TREK' ? 4 : 12)) {
    return buildDirectRoute(from, to, profile);
  }
  const base = computeContinentalRoute(0, destNode.node.id, profile, regions, from, {
    ...routeOpts,
    avoid: {
      ...routeOpts?.avoid,
      avoidUnpaved: labOpts?.avoidUnpaved ?? routeOpts?.avoid?.avoidUnpaved,
      avoidTraffic: labOpts?.avoidTraffic ?? routeOpts?.avoid?.avoidTraffic,
    },
  });
  if (!base) return buildDirectRoute(from, to, profile);

  const lastLegKm = destNode.distKm;
  if (lastLegKm < 0.3) return { ...base, kind: 'GRAPH', destLabel: to.label, destLat: to.lat, destLon: to.lon };

  // Append final off-network connector & accurately report roadFollowPct!
  const n = base.pointCount;
  const poly = new Float32Array((n + 1) * 4);
  poly.set(base.polyline);
  const total = base.totalDistanceKm + lastLegKm;
  poly[n * 4] = to.lat;
  poly[n * 4 + 1] = to.lon;
  poly[n * 4 + 2] = sampleOfflineElevationMeters(to.lat, to.lon);
  poly[n * 4 + 3] = total;

  const maneuvers = base.maneuvers.slice();
  const arrive = maneuvers.pop()!;
  const brg = Math.round(initialBearingDeg(arrive.lat, arrive.lon, to.lat, to.lon));
  maneuvers.push({
    ...arrive,
    turnType: 'STRAIGHT',
    instruction: `Leave highway at ${arrive.nodeName}: connector ${brg}° for ${lastLegKm.toFixed(1)} km`,
    roadName: 'Off-network connector',
    legDistanceKm: Math.round(lastLegKm * 10) / 10,
  });
  maneuvers.push({
    ...arrive,
    stepIndex: arrive.stepIndex + 1,
    nodeId: 0,
    nodeName: to.label,
    instruction: `Arrive at ${to.label}`,
    turnType: 'ARRIVE',
    roadName: to.label,
    cumulativeDistanceKm: Math.round(total * 10) / 10,
    lat: to.lat,
    lon: to.lon,
  });

  const prevOff = base.diagnostics?.offRoadConnectorKm ?? 0;
  const totalOff = Math.round((prevOff + lastLegKm) * 10) / 10;
  const roadPct = Math.max(0, Math.min(100, Math.round(((total - totalOff) / Math.max(0.1, total)) * 100)));

  return {
    ...base,
    kind: 'GRAPH',
    destLabel: to.label,
    destLat: to.lat,
    destLon: to.lon,
    totalDistanceKm: Math.round(total * 10) / 10,
    polyline: poly,
    pointCount: n + 1,
    maneuvers,
    ramUsedBytes: base.ramUsedBytes + 16,
    diagnostics: base.diagnostics
      ? {
          ...base.diagnostics,
          offRoadConnectorKm: totalOff,
          roadFollowPct: roadPct,
          sourceLabel: `On-Device Bi-ALT (${roadPct}% OSM Roads)`,
        }
      : undefined,
  };
}

/**
 * Upgrades an offline route with door-to-door live OpenStreetMap road/trail geometry
 * whenever the watch is online and the local offline database had an off-road connector
 * or compass-bearing gap (caches result to IndexedDB for subsequent offline use).
 */
export async function upgradeRouteWithLiveOsmIfNeeded(
  offlineRoute: ComputedRoute,
  from: { lat: number; lon: number; headingDeg: number },
  to: { lat: number; lon: number; label: string },
  opts?: {
    onlineAllowed?: boolean;
    objective?: ContinentalRouteOptions['objective'];
    avoid?: ContinentalRouteOptions['avoid'];
    vehicle?: ContinentalRouteOptions['vehicle'];
  }
): Promise<ComputedRoute | null> {
  if (!opts?.onlineAllowed) return null;
  const diag = offlineRoute.diagnostics;
  // Already 100% street-accurate on-device or already fetched online
  if (diag?.algorithm === 'EDGE_BASED_ASTAR' && diag.roadFollowPct >= 99) return null;
  if (diag?.algorithm === 'OSRM_LIVE_OSM') return null;
  // Upgrade any off-sector route (direct bearing, coarse corridor connector, or city-to-city outside HD sectors)
  const needsUpgrade =
    offlineRoute.kind === 'DIRECT' ||
    !diag ||
    diag.roadFollowPct < 98 ||
    diag.offRoadConnectorKm > 0.4;
  if (!needsUpgrade) return null;
  return fetchOnlineOsmRoute(from, to, offlineRoute.profile, {
    objective: opts.objective,
    avoid: opts.avoid,
    vehicle: opts.vehicle,
  });
}

// ---------------------------------------------------------------------------
// 5. Guidance output (voice + haptics), threshold-based, de-duplicated
// ---------------------------------------------------------------------------
export class GuidanceAnnouncer {
  private spoken = new Set<string>();
  voiceEnabled = false;

  reset(): void {
    this.spoken.clear();
  }

  private emit(key: string, text: string, pattern: number[]): void {
    if (this.spoken.has(key)) return;
    this.spoken.add(key);
    try {
      navigator.vibrate?.(pattern);
    } catch {
      /* not supported on WebKit — silently ignored */
    }
    if (this.voiceEnabled && typeof speechSynthesis !== 'undefined') {
      try {
        speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.rate = 1.05;
        speechSynthesis.speak(u);
      } catch {
        /* ignore */
      }
    }
  }

  update(p: NavProgress, profile: RouteProfile): void {
    if (p.arrived) {
      this.emit('arrive', 'You have arrived.', [200, 100, 200, 100, 400]);
      return;
    }
    const m = p.nextManeuver;
    if (!m) return;
    const thresholds = profile === 'TOPO_TREK' ? [0.5, 0.1, 0.03] : [5, 1, 0.3];
    for (const t of thresholds) {
      if (p.distToNextKm <= t) {
        const dist = t >= 1 ? `${t} kilometers` : `${Math.round(t * 1000)} meters`;
        this.emit(`${m.stepIndex}-${t}`, `In ${dist}, ${m.instruction}`, t === thresholds[2] ? [300, 80, 300] : [120]);
      }
    }
  }

  offRoute(): void {
    this.emit(`off-${Math.floor(Date.now() / 30000)}`, 'Off route. Recalculating.', [500]);
  }
}

/**
 * Measures minimum geometric Menger curvature radius (meters) around a route distance
 * from real polyline vertices, returning null when vertices are too sparse.
 */
function measureTurnRadiusM(route: ComputedRoute, targetKm: number): { radiusM: number | null; gradePct: number } {
  const n = route.pointCount;
  const poly = route.polyline;
  if (n < 3) return { radiusM: null, gradePct: 0 };
  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (poly[mid * 4 + 3] <= targetKm) lo = mid;
    else hi = mid;
  }
  const idx = Math.max(1, Math.min(n - 2, lo));
  const cos = Math.max(0.2, Math.cos(poly[idx * 4] * D2R));
  const p0x = poly[(idx - 1) * 4 + 1] * M_PER_DEG * cos;
  const p0y = poly[(idx - 1) * 4] * M_PER_DEG;
  const p1x = poly[idx * 4 + 1] * M_PER_DEG * cos;
  const p1y = poly[idx * 4] * M_PER_DEG;
  const p2x = poly[(idx + 1) * 4 + 1] * M_PER_DEG * cos;
  const p2y = poly[(idx + 1) * 4] * M_PER_DEG;
  const a = Math.hypot(p1x - p0x, p1y - p0y);
  const b = Math.hypot(p2x - p1x, p2y - p1y);
  const c = Math.hypot(p2x - p0x, p2y - p0y);
  const area2 = Math.abs((p1x - p0x) * (p2y - p0y) - (p2x - p0x) * (p1y - p0y));
  const radiusM = a > 3 && b > 3 && a < 220 && b < 220 && area2 > 1 ? Math.max(14, Math.min(240, (a * b * c) / (2 * area2))) : null;

  // Terrain, not deck elevation. Use a full DEM sample window instead of tiny shape-node spacings.
  const resolutionM = route.diagnostics?.elevationResolutionM ?? Infinity;
  const backKm = Math.max(0.10, resolutionM / 1000);
  const from = Math.max(0, targetKm - backKm), to = targetKm;
  const spanKm = Math.max(0.02, to - from);
  const sample = (km: number) => {
    let j = 0, k = n - 1;
    while (k - j > 1) { const at = (j + k) >> 1; if (poly[at * 4 + 3] <= km) j = at; else k = at; }
    const d = poly[k * 4 + 3] - poly[j * 4 + 3];
    const f = d ? Math.max(0, Math.min(1, (km - poly[j * 4 + 3]) / d)) : 0;
    return poly[j * 4 + 2] * (1 - f) + poly[k * 4 + 2] * f;
  };
  const dEleM = sample(to) - sample(from);
  const gradePct = Math.max(-15, Math.min(15, Math.round((dEleM / (spanKm * 1000)) * 1000) / 10));
  return { radiusM, gradePct };
}

/**
 * JJ's Lab Function #2: Eco-Glide & Predictive Corner Advisor
 * Models corner radius and terrain grade where the detailed snapshot and real DEM permit it. Never a safe-speed claim.
 */
export function computeEcoGlideAdvisory(
  progress: NavProgress | null,
  speedMps: number,
  cornerWarnG = 0.35,
  route?: ComputedRoute | null,
  units: 'imperial' | 'metric' = 'imperial'
): EcoGlideAdvisory {
  const speedKmh = speedMps * 3.6;
  const m = progress?.nextManeuver;
  if (!progress || !m) {
    return {
      active: false,
      coastNow: false,
      distToTurnM: 0,
      recommendedKmh: 80,
      turnSeverity: 'MILD',
      efficiencyScore: speedKmh > 110 ? 72 : speedKmh > 25 ? 94 : 88,
      label: 'Steady Cruise',
    };
  }

  const distM = Math.round(progress.distToNextKm * 1000);
  const isUTurn = m.turnType === 'UTURN';
  const isSharp = m.turnType === 'LEFT' || m.turnType === 'RIGHT' || isUTurn || m.turnType === 'ARRIVE';
  const isMod = m.turnType === 'SLIGHT_LEFT' || m.turnType === 'SLIGHT_RIGHT';
  const severity: EcoGlideAdvisory['turnSeverity'] = isSharp ? 'SHARP' : isMod ? 'MODERATE' : 'MILD';

  const resolution = route?.diagnostics?.elevationResolutionM ?? Infinity;
  const details = route?.diagnostics;
  const structure = route?.terrainExclusions;
  const usable = Boolean(route && details?.algorithm === 'OSM_TILE_ASTAR' && details.elevationComplete === true &&
    resolution > 0 && resolution <= 250 && details.elevationSource !== 'HYPSOMETRIC_MODEL' && details.elevationSource !== 'UNAVAILABLE' &&
    structure && !structure.some(([a, b]) => a <= m.cumulativeDistanceKm + 0.05 && b >= m.cumulativeDistanceKm - 0.30));
  const geom = usable && route ? measureTurnRadiusM(route, m.cumulativeDistanceKm) : null;
  const effectiveRadiusM = geom?.radiusM;
  if (!geom || !effectiveRadiusM || !Number.isFinite(geom.gradePct) || !m.speedLimitKmh) {
    return { active: false, coastNow: false, distToTurnM: distM, recommendedKmh: 0, turnSeverity: severity, efficiencyScore: 0, label: 'Coasting estimate unavailable here' };
  }
  const aLat = Math.max(0.2, Math.min(0.65, cornerWarnG)) * 9.81;
  const recKmh = Math.min(m.speedLimitKmh || 95, Math.max(15, Math.round(Math.sqrt(aLat * effectiveRadiusM) * 3.6)));

  // Grade-adjusted coast deceleration: uphill aids slowing, downhill requires lifting off earlier
  const aCoast = Math.max(0.42, Math.min(2.2, 0.9 + 9.81 * (geom.gradePct / 100)));
  const targetMps = recKmh / 3.6;
  const excess = Math.max(0, speedMps * speedMps - targetMps * targetMps);
  const coastDistM = Math.round(excess / (2 * aCoast));
  const coastNow = (isSharp || isMod) && speedKmh > recKmh + 8 && distM <= Math.max(90, coastDistM + 35) && distM > 10;

  // Efficiency score rewards smooth moderate speed and early coasting
  const aeroPenalty = speedKmh > 95 ? (speedKmh - 95) * 0.6 : 0;
  const overspeedPenalty = coastNow ? Math.min(28, (speedKmh - recKmh) * 0.6) : 0;
  const efficiencyScore = Math.max(35, Math.min(100, Math.round(96 - aeroPenalty - overspeedPenalty)));

  const distLabel = units === 'imperial'
    ? distM >= 400 ? `${(distM / 1609.344).toFixed(2)} mi` : `${Math.round(distM * 3.28084)} ft`
    : `${distM}m`;

  return {
    active: isSharp || isMod,
    coastNow,
    distToTurnM: distM,
    recommendedKmh: recKmh,
    turnSeverity: severity,
    efficiencyScore,
    measuredCurveRadiusM: Math.round(effectiveRadiusM),
    upcomingGradePct: geom.gradePct,
    coastDistM,
    label: coastNow
      ? `Modeled coast window · ${distLabel}`
      : isSharp && distM < 450 ? `Corner ${distLabel} · terrain estimate` : 'Terrain estimate',
  };
}
