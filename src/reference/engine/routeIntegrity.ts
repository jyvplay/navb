/**
 * routeIntegrity.ts — pure geometry honesty checks for a computed route.
 *
 * Two failure classes these catch (both seen in the field):
 *  1. Corner-cut / simplified geometry whose drawn length no longer matches the route's
 *     claimed distance — the line leaves the road on curves and can cross buildings.
 *  2. A polyline that physically passes through mapped building footprints — a route
 *     must never guide through a house. Callers decide the consequence (reject, demote
 *     to planning preview, or keep the original line); this module only measures.
 *
 * No DOM, no network, no invented geometry.
 */

const D2R = Math.PI / 180;
const R_M = 6371008.8;

export function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * D2R, dLon = (lon2 - lon1) * D2R;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * D2R) * Math.cos(lat2 * D2R) * Math.sin(dLon / 2) ** 2;
  return 2 * R_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Drawn length of a [lat, lon, ele, km] stride-4 polyline, in km. */
export function geometryLengthKm(poly: ArrayLike<number>, pointCount: number): number {
  let m = 0;
  for (let i = 1; i < pointCount; i++) {
    m += haversineM(poly[(i - 1) * 4], poly[(i - 1) * 4 + 1], poly[i * 4], poly[i * 4 + 1]);
  }
  return m / 1000;
}

export interface GeometryIntegrity {
  ok: boolean;
  drawnKm: number;
  claimedKm: number;
  /** |drawn − claimed| / claimed × 100 */
  deviationPct: number;
  maxSegmentM: number;
  problems: string[];
}

/**
 * A route whose drawn geometry is materially shorter than its claimed distance has been
 * simplified across curves (or spliced); one materially longer has a splice/jump.
 * `tolerancePct` defaults to 8: legitimate chord-vs-arc shortening on curvy centrelines
 * stays well under this, while corner-cut display geometry does not.
 */
export function checkGeometryIntegrity(
  poly: ArrayLike<number>,
  pointCount: number,
  claimedKm: number,
  tolerancePct = 8,
): GeometryIntegrity {
  const problems: string[] = [];
  const drawnKm = geometryLengthKm(poly, pointCount);
  let maxSegmentM = 0;
  for (let i = 1; i < pointCount; i++) {
    const d = haversineM(poly[(i - 1) * 4], poly[(i - 1) * 4 + 1], poly[i * 4], poly[i * 4 + 1]);
    if (d > maxSegmentM) maxSegmentM = d;
  }
  const deviationPct = claimedKm > 0 ? (Math.abs(drawnKm - claimedKm) / claimedKm) * 100 : 100;
  if (!Number.isFinite(drawnKm) || drawnKm <= 0) problems.push('Route geometry has no measurable length.');
  if (deviationPct > tolerancePct) {
    problems.push(`Drawn geometry (${drawnKm.toFixed(2)} km) disagrees with route distance (${claimedKm.toFixed(2)} km) by ${deviationPct.toFixed(1)}%.`);
  }
  return { ok: problems.length === 0, drawnKm, claimedKm, deviationPct, maxSegmentM, problems };
}

// ---------------------------------------------------------------------------------------------
// Building-crossing detection (footprint rings as [lat, lon] pairs, closed or open)
// ---------------------------------------------------------------------------------------------

export type LatLon = readonly [number, number];

function pointOnSegmentM(px: number, py: number, ax: number, ay: number, bx: number, by: number): boolean {
  const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - ax, py - ay) < 0.01;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy)) < 0.01;
}

/** Ray-casting point-in-polygon in a local metre plane (x = lon metres, y = lat metres). */
export function pointInRingM(px: number, py: number, ringXy: Array<readonly [number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = ringXy.length - 1; i < ringXy.length; j = i++) {
    const [xi, yi] = ringXy[i], [xj, yj] = ringXy[j];
    if (pointOnSegmentM(px, py, xi, yi, xj, yj)) return true; // boundary counts as inside
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function segmentsCrossM(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): boolean {
  const d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  const d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

export interface BuildingCrossing {
  segmentIndex: number;
  ringIndex: number;
  /** metres of the route segment inside the footprint (approximate, sampled at segment ends) */
  kind: 'through' | 'endpoint-inside';
}

/**
 * Returns every route segment that enters a building footprint interior.
 * A segment merely touching a footprint vertex/edge is not reported; a segment with an
 * endpoint inside, or crossing two boundary edges, is. Rings are [lat, lon] pairs.
 */
export function segmentsCrossBuildings(
  poly: ArrayLike<number>,
  pointCount: number,
  rings: readonly LatLon[][],
): BuildingCrossing[] {
  const out: BuildingCrossing[] = [];
  if (pointCount < 2 || !rings.length) return out;
  const refLat = poly[0];
  const cosRef = Math.cos(refLat * D2R);
  const toXy = (lat: number, lon: number): [number, number] => [
    (lon - poly[1]) * 111_320 * cosRef,
    (lat - refLat) * 111_320,
  ];
  const ringXys = rings.map((ring) => ring.map(([la, lo]) => toXy(la, lo)));
  // Cheap bbox reject per ring.
  const boxes = ringXys.map((xy) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of xy) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    return { x0, y0, x1, y1 };
  });
  for (let i = 1; i < pointCount; i++) {
    const [ax, ay] = toXy(poly[(i - 1) * 4], poly[(i - 1) * 4 + 1]);
    const [bx, by] = toXy(poly[i * 4], poly[i * 4 + 1]);
    for (let r = 0; r < ringXys.length; r++) {
      const bb = boxes[r];
      if (Math.max(ax, bx) < bb.x0 || Math.min(ax, bx) > bb.x1 || Math.max(ay, by) < bb.y0 || Math.min(ay, by) > bb.y1) continue;
      const xy = ringXys[r];
      const aIn = pointInRingM(ax, ay, xy), bIn = pointInRingM(bx, by, xy);
      if (aIn || bIn) { out.push({ segmentIndex: i - 1, ringIndex: r, kind: 'endpoint-inside' }); continue; }
      let crossings = 0;
      for (let e = 0, j = xy.length - 1; e < xy.length; j = e++) {
        if (segmentsCrossM(ax, ay, bx, by, xy[j][0], xy[j][1], xy[e][0], xy[e][1])) crossings++;
      }
      if (crossings >= 2) out.push({ segmentIndex: i - 1, ringIndex: r, kind: 'through' });
    }
  }
  return out;
}
