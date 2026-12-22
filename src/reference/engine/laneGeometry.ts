/**
 * Shared lane geometry so the Junction View (JCV) and the big map never disagree.
 *
 * The JCV draws one column per OSM `turn:lanes` entry (or `destination:lanes` entry), and quotes the OSM
 * `lanes` count only when lane evidence comes from the OSM way. The big map's drive-mode car and 3D
 * approach lane ribbon use this exact same layout and active-lane calculation. When OSM records no lane
 * data the layout is null and callers never invent lanes.
 */
import type { ComputedRoute, RouteManeuver } from '../types/navigation';
import { decodeTurnMarkings, type LaneIndication } from './osmEvidence';

export const LANE_WIDTH_M = 3.6;

export interface LaneLayout {
  /** Lanes in the travel direction, identical to the JCV column count. */
  count: number;
  /**
   * True when the route line is a two-way road centreline (OSM total lanes > travel lanes), so the travel
   * lanes lie entirely to its right (North American right-hand traffic). False for one-way carriageways,
   * whose way geometry runs down the middle of the travel lanes.
   */
  twoWayCentreline: boolean;
}

type LaneFields = Pick<RouteManeuver, 'turnLanes' | 'destinationLanes' | 'lanes' | 'lanesTotal' | 'laneEvidence' | 'approachWayId' | 'approachDirection'>;

/** A schematic layout, not surveyed lane width or current legal connectivity. */
export function jcvLaneLayout(m: LaneFields | null | undefined): LaneLayout | null {
  if (!m || m.laneEvidence !== 'OSM_WAY' || !m.approachWayId || !Number.isSafeInteger(m.approachWayId) || m.approachWayId < 0 || (m.approachDirection !== 1 && m.approachDirection !== -1)) return null;
  const marks = decodeTurnMarkings(m.turnLanes).length;
  const destinations = m.destinationLanes?.length && m.destinationLanes.length <= 400 ? m.destinationLanes.split('|').length : 0;
  const count = marks || destinations || m.lanes || 0;
  if (!Number.isInteger(count) || count < 1 || count > 10 || (m.lanes != null && m.lanes !== count) || (destinations && destinations !== count) || (m.lanesTotal != null && m.lanesTotal < count)) return null;
  return { count, twoWayCentreline: typeof m.lanesTotal === 'number' && m.lanesTotal > count };
}

/** Shared turn-to-marking matcher used by both JCV columns and 3D big-view lane ribbons. */
export function laneMatchesTurn(indications: LaneIndication[], turnType: RouteManeuver['turnType']): boolean {
  if (!indications.length) return false;
  switch (turnType) {
    case 'LEFT': return indications.some(i => i === 'left' || i === 'sharp_left');
    case 'SLIGHT_LEFT': return indications.some(i => i === 'slight_left' || i === 'left' || i === 'merge_to_left');
    case 'RIGHT': return indications.some(i => i === 'right' || i === 'sharp_right');
    case 'SLIGHT_RIGHT': return indications.some(i => i === 'slight_right' || i === 'right' || i === 'merge_to_right');
    case 'UTURN': return indications.includes('reverse');
    case 'STRAIGHT': return indications.includes('through');
    default: return false;
  }
}

/**
 * Returns the 0-based active lane indices (left-to-right in travel direction) that match the maneuver
 * according to recorded OSM `turn:lanes` markings. Empty when no OSM lane markings match or exist.
 */
export function activeLaneIndices(m: RouteManeuver | null | undefined): number[] {
  if (!m || !jcvLaneLayout(m) || !m.turnLanes) return [];
  const marks = decodeTurnMarkings(m.turnLanes);
  const active: number[] = [];
  for (let i = 0; i < marks.length; i++) {
    if (laneMatchesTurn(marks[i].indications, m.turnType)) active.push(i);
  }
  return active;
}

/** Lane index 0 = leftmost lane in the travel direction; returns metres to the right of the route line. */
export function laneCentreOffsetM(index: number, layout: LaneLayout): number {
  const i = Math.max(0, Math.min(layout.count - 1, Math.round(index)));
  return layout.twoWayCentreline ? (i + 0.5) * LANE_WIDTH_M : (i - (layout.count - 1) / 2) * LANE_WIDTH_M;
}

/** Boundary offset (metres to the right of route line) for divider k in [0..layout.count]. */
export function laneDividerOffsetM(dividerIndex: number, layout: LaneLayout): number {
  return layout.twoWayCentreline
    ? dividerIndex * LANE_WIDTH_M
    : (dividerIndex - layout.count / 2) * LANE_WIDTH_M;
}

export function nearestLaneIndex(offsetM: number, layout: LaneLayout): number {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < layout.count; i++) {
    const d = Math.abs(laneCentreOffsetM(i, layout) - offsetM);
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

/** Same measured approach geometry in JCV and wide view. Never carry approach markings onto the exit road. */
export function laneApproachPoints(route: ComputedRoute, m: RouteManeuver, fromKm = 0): [number, number][] {
  const n = route.pointCount, p = route.polyline, end = Math.min(route.totalDistanceKm, m.cumulativeDistanceKm);
  const previous = route.maneuvers[m.stepIndex - 1]?.cumulativeDistanceKm ?? 0;
  const start = Math.max(0, end - 0.12, previous, fromKm);
  if (!Number.isFinite(start) || !Number.isFinite(end) || n < 2 || end - start < 0.001) return [];
  const at = (km: number) => {
    let lo = 0, hi = n - 2;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (p[(mid + 1) * 4 + 3] < km) lo = mid + 1; else hi = mid; }
    return lo;
  };
  const sample = (i: number, km: number): [number, number] => {
    const a = i * 4, b = a + 4, span = p[b + 3] - p[a + 3];
    const t = span > 0 ? Math.max(0, Math.min(1, (km - p[a + 3]) / span)) : 0;
    return [p[a] + (p[b] - p[a]) * t, p[a + 1] + (p[b + 1] - p[a + 1]) * t];
  };
  const first = at(start), last = at(end);
  const out: [number, number][] = [sample(first, start)];
  const stride = Math.max(1, Math.ceil((last - first) / 125));
  for (let i = first + 1; i <= last; i += stride) if (p[i * 4 + 3] > start && p[i * 4 + 3] < end) out.push([p[i * 4], p[i * 4 + 1]]);
  out.push(sample(last, end));
  return out.every(q => q.every(Number.isFinite)) ? out : [];
}

export function offsetLanePoint(points: [number, number][], i: number, offsetM: number): [number, number] {
  const [lat, lon] = points[i], a = points[Math.max(0, i - 1)], b = points[Math.min(points.length - 1, i + 1)];
  const cos = Math.max(0.2, Math.cos(lat * Math.PI / 180));
  const n = b[0] - a[0], e = (b[1] - a[1]) * cos, norm = Math.hypot(n, e) || 1;
  return [lat - e / norm * offsetM / 111320, lon + n / norm * offsetM / (111320 * cos)];
}

export type LaneFreshnessTier = 'RECENT' | 'AGING' | 'STALE' | 'UNVERIFIED_DATE';

export interface LaneFreshnessAudit {
  asOfDateIso: string;
  surveyDateIso: string | null;
  ageDays: number | null;
  tier: LaneFreshnessTier;
  sourceKind: 'OSM_WAY_TIMESTAMP' | 'ROUTE_SNAPSHOT' | 'NONE';
  label: string;
}

/**
 * Evaluates lane-marking freshness strictly against the user's current clock (`nowMs`).
 * Never treats a retrieval timestamp as a physical field survey date; flags stale (>365d)
 * or undated OSM tags honestly so JCV and the 3D big view share one truthful date assessment.
 */
export function evaluateLaneFreshness(
  m: RouteManeuver | null | undefined,
  route?: ComputedRoute | null,
  nowMs: number = Date.now(),
): LaneFreshnessAudit {
  const safeNow = Number.isFinite(new Date(nowMs).getTime()) ? nowMs : Date.now();
  const calendar = new Date(safeNow);
  const asOfDateIso = `${String(calendar.getFullYear()).padStart(4, '0')}-${String(calendar.getMonth() + 1).padStart(2, '0')}-${String(calendar.getDate()).padStart(2, '0')}`;
  const stamp = m?.laneEvidenceUpdatedAt;
  const parsedMs = stamp && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(stamp) ? Date.parse(stamp) : Number.NaN;
  if (!Number.isFinite(parsedMs) || parsedMs > safeNow) {
    const dataDate = route?.diagnostics?.dataTimestamp;
    const snapshot = dataDate != null && dataDate > 0 && dataDate <= safeNow && Number.isFinite(new Date(dataDate).getTime())
      ? new Date(dataDate).toISOString().slice(0, 10) : null;
    return {
      asOfDateIso, surveyDateIso: null, ageDays: null, tier: 'UNVERIFIED_DATE', sourceKind: snapshot ? 'ROUTE_SNAPSHOT' : 'NONE',
      label: `${snapshot ? `Route snapshot ${snapshot} · lane edit date unknown` : 'Lane edit date unknown'} as of ${asOfDateIso} · obey signs`,
    };
  }
  const surveyDateIso = new Date(parsedMs).toISOString().slice(0, 10);
  const ageDays = Math.floor((safeNow - parsedMs) / 86_400_000);
  const tier: LaneFreshnessTier = ageDays <= 90 ? 'RECENT' : ageDays <= 365 ? 'AGING' : 'STALE';
  const ageText = ageDays === 0 ? '<1d old' : `${ageDays}d old`;
  return {
    asOfDateIso, surveyDateIso, ageDays, tier, sourceKind: 'OSM_WAY_TIMESTAMP',
    label: `OSM edit ${surveyDateIso} (${ageText} as of ${asOfDateIso})`,
  };
}

export interface CohesiveLaneSpec {
  layout: LaneLayout;
  activeIndices: number[];
  hasRecordedArrows: boolean;
  freshness: LaneFreshnessAudit;
  /** Exact divider offsets left-to-right (length = layout.count + 1), metres right of route line. */
  dividerOffsetsM: number[];
  /** Exact lane-centre offsets left-to-right (length = layout.count), metres right of route line. */
  centreOffsetsM: number[];
}

/**
 * Single source of truth consumed by BOTH JunctionViewPanel and perspective3d's 3D carriageway
 * lane overlay so the JCV columns, highlighted active lanes, lateral offsets, and date-freshness
 * indicators can never diverge.
 */
export function buildCohesiveLaneSpec(
  m: RouteManeuver | null | undefined,
  route?: ComputedRoute | null,
  nowMs: number = Date.now(),
): CohesiveLaneSpec | null {
  const layout = jcvLaneLayout(m);
  if (!m || !layout) return null;
  const activeIndices = activeLaneIndices(m);
  const marks = decodeTurnMarkings(m.turnLanes);
  const hasRecordedArrows = marks.some((c) => c.indications.length > 0);
  const dividerOffsetsM: number[] = [];
  for (let d = 0; d <= layout.count; d++) dividerOffsetsM.push(laneDividerOffsetM(d, layout));
  const centreOffsetsM: number[] = [];
  for (let i = 0; i < layout.count; i++) centreOffsetsM.push(laneCentreOffsetM(i, layout));
  return {
    layout,
    activeIndices,
    hasRecordedArrows,
    freshness: evaluateLaneFreshness(m, route, nowMs),
    dividerOffsetsM,
    centreOffsetsM,
  };
}
