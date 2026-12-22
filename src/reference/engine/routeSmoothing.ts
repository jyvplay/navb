/**
 * routeSmoothing.ts — Display-only smoothing for generalized route geometry.
 *
 * Problem: the offline highway graphs (Natural Earth ~55–100 m generalization + 11 m geometry
 * quantization, Census PRS1 Douglas–Peucker 20 m) emit polylines whose vertices form sharp kinks
 * where the real road is a smooth curve. In 3D perspective these kinks read as zig-zags that sit
 * beside the satellite road.
 *
 * Fix (honest by construction): single-pass Chaikin corner-cutting applied ONLY to the drawn line.
 * Every smoothed point lies on (or between, by linear interpolation) the original segments, so the
 * line can never wander off the mapped corridor onto another road. Maneuver vertices and an 80 m
 * window around them are locked, so real turns, exits and roundabouts keep their exact shape.
 * The km column (navigation distances, ETAs, maneuver positions) is preserved by interpolation and
 * stays monotonic; validateRoadRoute still passes on the smoothed copy.
 *
 * This never invents road position: it only removes rendering kinks inside the source geometry's
 * own error band. Max corner-cut depth is measured and reported.
 */
import type { ComputedRoute } from '../types/navigation';

const M_PER_DEG = 111_320;
const D2R = Math.PI / 180;

export interface SmoothingReport {
  method: 'CHAINKIN_DISPLAY_V1';
  verticesBefore: number;
  verticesAfter: number;
  maxCornerCutM: number;
  lockedManeuvers: number;
  skipped: string | null;
}

export const SMOOTHING_MAX_CUT_M = 8;
const CUT_RATIO = 0.22;
const LOCK_KM = 0.08;

/** Generalized-geometry algorithms whose polylines need display smoothing. Exact OSM geometry is untouched. */
export function needsDisplaySmoothing(route: ComputedRoute | null | undefined): boolean {
  if (!route || route.kind !== 'GRAPH' || route.pointCount < 3) return false;
  const algo = route.diagnostics?.algorithm;
  return algo === 'NA_ROADNET_ASTAR' || algo === 'HYBRID_STREET_HWY' || algo === 'BI_ALT_ASTAR' || algo === 'PRISEC_ASTAR';
}

function toMeters(lat: number, lon: number, refLat: number, refLon: number, cosRef: number, out: { x: number; y: number }): void {
  out.x = (lon - refLon) * M_PER_DEG * cosRef;
  out.y = (lat - refLat) * M_PER_DEG;
}

/**
 * Smooth a copy of the route polyline. Pure: no DOM, no network. Returns a new Float32Array with
 * the same [lat, lon, ele, km] stride and monotonic km.
 */
export function smoothDisplayPolyline(
  poly: ArrayLike<number>,
  pointCount: number,
  maneuverKms: number[],
  opts?: { maxCutM?: number; lockKm?: number },
): { polyline: Float32Array; pointCount: number; report: SmoothingReport } {
  const maxCutM = opts?.maxCutM ?? SMOOTHING_MAX_CUT_M;
  const lockKm = opts?.lockKm ?? LOCK_KM;
  const report: SmoothingReport = { method: 'CHAINKIN_DISPLAY_V1', verticesBefore: pointCount, verticesAfter: pointCount, maxCornerCutM: 0, lockedManeuvers: 0, skipped: null };
  if (pointCount < 3) { report.skipped = 'TOO_SHORT'; return { polyline: Float32Array.from(poly as ArrayLike<number>), pointCount, report }; }
  const n = pointCount;
  const locked = new Uint8Array(n);
  const mk = [...maneuverKms].sort((a, b) => a - b);
  for (let i = 0; i < n; i++) {
    const km = poly[i * 4 + 3];
    for (const m of mk) { if (Math.abs(km - m) <= lockKm) { locked[i] = 1; report.lockedManeuvers++; break; } }
  }
  // Densify: split segments longer than 120 m so one Chaikin pass cannot cut deep on sparse geometry.
  // Chaikin cut depth ≈ ratio × min(adjacent segment lengths); capping segment length caps the cut.
  const pts: Array<{ lat: number; lon: number; ele: number; km: number; lock: boolean }> = [];
  const pushPt = (i: number) => pts.push({ lat: poly[i * 4], lon: poly[i * 4 + 1], ele: poly[i * 4 + 2], km: poly[i * 4 + 3], lock: locked[i] === 1 });
  pushPt(0);
  const refLat = poly[0], cosRef = Math.cos(refLat * D2R);
  const A = { x: 0, y: 0 }, B = { x: 0, y: 0 };
  for (let i = 1; i < n; i++) {
    const la0 = poly[(i - 1) * 4], lo0 = poly[(i - 1) * 4 + 1], la1 = poly[i * 4], lo1 = poly[i * 4 + 1];
    toMeters(la0, lo0, refLat, 0, cosRef, A); toMeters(la1, lo1, refLat, 0, cosRef, B);
    const len = Math.hypot(B.x - A.x, B.y - A.y);
    const pieces = len > 132 ? Math.min(8, Math.ceil(len / 120)) : 1;
    for (let s = 1; s < pieces; s++) {
      const t = s / pieces;
      pts.push({
        lat: la0 + (la1 - la0) * t, lon: lo0 + (lo1 - lo0) * t,
        ele: poly[(i - 1) * 4 + 2] + (poly[i * 4 + 2] - poly[(i - 1) * 4 + 2]) * t,
        km: poly[(i - 1) * 4 + 3] + (poly[i * 4 + 3] - poly[(i - 1) * 4 + 3]) * t,
        lock: locked[i - 1] === 1 && locked[i] === 1,
      });
    }
    pushPt(i);
  }
  // Chaikin corner cut on unlocked interior vertices, with measured cut depth guard.
  const m = pts.length;
  const out: typeof pts = [pts[0]];
  let maxCut = 0;
  const P = { x: 0, y: 0 }, Q = { x: 0, y: 0 }, V = { x: 0, y: 0 };
  for (let i = 1; i < m - 1; i++) {
    const v = pts[i];
    if (v.lock) { out.push(v); continue; }
    const a = pts[i - 1], b = pts[i + 1];
    toMeters(a.lat, a.lon, refLat, 0, cosRef, P); toMeters(v.lat, v.lon, refLat, 0, cosRef, V); toMeters(b.lat, b.lon, refLat, 0, cosRef, Q);
    const inLen = Math.hypot(V.x - P.x, V.y - P.y), outLen = Math.hypot(Q.x - V.x, Q.y - V.y);
    if (inLen < 0.5 || outLen < 0.5) { out.push(v); continue; }
    // Corner-cut depth: distance from vertex to the chord between the two cut points.
    const ux = (V.x - P.x) / inLen, uy = (V.y - P.y) / inLen, wx = (Q.x - V.x) / outLen, wy = (Q.y - V.y) / outLen;
    const dot = Math.max(-1, Math.min(1, ux * wx + uy * wy));
    const sinHalf = Math.sqrt(Math.max(0, (1 - dot) / 2));
    const cutLen = CUT_RATIO * Math.min(inLen, outLen);
    const depth = cutLen * sinHalf;
    if (depth > maxCutM) {
      // Too sharp to round honestly at this ratio (likely a real unmarked turn): keep the vertex.
      out.push(v); continue;
    }
    if (depth > maxCut) maxCut = depth;
    const r = CUT_RATIO;
    out.push(
      { lat: a.lat + (v.lat - a.lat) * (1 - r), lon: a.lon + (v.lon - a.lon) * (1 - r), ele: a.ele + (v.ele - a.ele) * (1 - r), km: a.km + (v.km - a.km) * (1 - r), lock: false },
      { lat: v.lat + (b.lat - v.lat) * r, lon: v.lon + (b.lon - v.lon) * r, ele: v.ele + (b.ele - v.ele) * r, km: v.km + (b.km - v.km) * r, lock: false },
    );
  }
  out.push(pts[m - 1]);
  const flat = new Float32Array(out.length * 4);
  out.forEach((p, i) => { flat[i * 4] = p.lat; flat[i * 4 + 1] = p.lon; flat[i * 4 + 2] = p.ele; flat[i * 4 + 3] = p.km; });
  report.verticesAfter = out.length;
  report.maxCornerCutM = Math.round(maxCut * 10) / 10;
  return { polyline: flat, pointCount: out.length, report };
}

/** Convenience wrapper: smooth a route copy for display, preserving navigation fields and diagnostics. */
export function smoothedRouteForDisplay(route: ComputedRoute): { route: ComputedRoute; report: SmoothingReport } {
  const idle: SmoothingReport = { method: 'CHAINKIN_DISPLAY_V1', verticesBefore: route.pointCount, verticesAfter: route.pointCount, maxCornerCutM: 0, lockedManeuvers: 0, skipped: 'EXACT_GEOMETRY' };
  if (!needsDisplaySmoothing(route)) return { route, report: idle };
  const { polyline, pointCount, report } = smoothDisplayPolyline(route.polyline, route.pointCount, route.maneuvers.map((mm) => mm.cumulativeDistanceKm));
  return {
    route: {
      ...route, polyline, pointCount,
      diagnostics: route.diagnostics ? { ...route.diagnostics, routeSmoothing: { method: report.method, maxCutM: report.maxCornerCutM, vertices: report.verticesAfter } } : route.diagnostics,
    },
    report,
  };
}
