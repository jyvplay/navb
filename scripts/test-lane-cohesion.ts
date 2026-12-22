/** JCV ↔ big-view lane cohesion: the drive-mode car lane layout must equal the JCV column layout. */
import { activeLaneIndices, buildCohesiveLaneSpec, evaluateLaneFreshness, jcvLaneLayout, laneCentreOffsetM, laneDividerOffsetM, nearestLaneIndex } from '../src/reference/engine/laneGeometry';
import { parseLaneGuidance } from '../src/reference/components/JunctionViewPanel';
import type { RouteManeuver } from '../src/reference/types/navigation';
let pass = 0, fail = 0;
const check = (name: string, ok: boolean) => { if (ok) pass++; else { fail++; console.error('FAIL', name); } };
const m = (f: Partial<RouteManeuver>) => ({ turnType: 'STRAIGHT', approachWayId: 12345, approachDirection: 1, ...f }) as RouteManeuver;
const cases: Array<[string, Partial<RouteManeuver>]> = [
  ['turn:lanes 3', { turnLanes: 'left|through|through;right', laneEvidence: 'OSM_WAY', lanes: 3 } as Partial<RouteManeuver>],
  ['turn:lanes 5 motorway', { laneEvidence: 'OSM_WAY', turnLanes: 'through|through|through|through;slight_right|slight_right' } as Partial<RouteManeuver>],
  ['destination:lanes only', { laneEvidence: 'OSM_WAY', destinationLanes: 'Denver|Denver|Boulder' } as Partial<RouteManeuver>],
];
for (const [name, f] of cases) {
  const man = m(f);
  const layout = jcvLaneLayout(man);
  check(`${name}: layout count equals JCV columns`, layout !== null && layout.count === parseLaneGuidance(man).length);
}
check('no OSM lane data → no invented lanes', jcvLaneLayout(m({})) === null);
check('lanes without OSM_WAY evidence are not trusted', jcvLaneLayout(m({ lanes: 4 } as Partial<RouteManeuver>)) === null);
check('conflicting evidence never draws lanes', parseLaneGuidance(m({ laneEvidence: 'OSM_CONFLICT', turnLanes: 'left|through', lanes: 2 })).length === 0);
check('untied snippets never draw lanes', jcvLaneLayout(m({ laneEvidence: 'OSM_WAY', approachWayId: undefined, lanes: 3 })) === null);
const countOnly = m({ laneEvidence: 'OSM_WAY', lanes: 4 });
check('count-only columns match the big view without guessed arrows', jcvLaneLayout(countOnly)?.count === 4 && parseLaneGuidance(countOnly).every(c => !c.active) && parseLaneGuidance(countOnly).length === 4);
const one = { count: 3, twoWayCentreline: false };
check('one-way carriageway lanes centred on the way', [0, 1, 2].map((i) => laneCentreOffsetM(i, one)).join() === '-3.6,0,3.6');
const two = jcvLaneLayout(m({ laneEvidence: 'OSM_WAY', lanes: 2, lanesTotal: 4 } as Partial<RouteManeuver>))!;
check('two-way centreline: travel lanes right of centreline', two.twoWayCentreline && [0, 1].map((i) => laneCentreOffsetM(i, two)).join() === '1.8,5.4');
check('car never placed outside the JCV lanes', laneCentreOffsetM(9, one) === 3.6 && laneCentreOffsetM(-4, one) === -3.6);
check('nearest lane re-clamps on layout change', nearestLaneIndex(7.2, one) === 2 && nearestLaneIndex(0, two) === 0);
const rightTurn = m({ turnType: 'RIGHT', turnLanes: 'left|through|through;right', laneEvidence: 'OSM_WAY', lanes: 3 });
const jcvActive = parseLaneGuidance(rightTurn).map((c, i) => (c.active ? i : -1)).filter((i) => i >= 0);
check('3D big-view activeLaneIndices matches JCV active columns verbatim', JSON.stringify(activeLaneIndices(rightTurn)) === JSON.stringify(jcvActive) && jcvActive.join() === '2');
const divOffsets = [0, 1, 2, 3].map((d) => Number(laneDividerOffsetM(d, one).toFixed(1))).join();
check('3D lane dividers bracket every lane centre symmetrically', divOffsets === '-5.4,-1.8,1.8,5.4');
const nowMs = Date.parse('2026-12-09T12:00:00Z');
const specRecent = buildCohesiveLaneSpec(m({ turnType: 'RIGHT', turnLanes: 'left|through|through;right', laneEvidence: 'OSM_WAY', lanes: 3, laneEvidenceUpdatedAt: '2026-11-01T00:00:00Z' }), null, nowMs);
check('buildCohesiveLaneSpec matches JCV columns & recent as-of-date freshness', specRecent !== null && specRecent.layout.count === 3 && specRecent.activeIndices.join() === '2' && specRecent.freshness.tier === 'RECENT' && specRecent.freshness.asOfDateIso === '2026-12-09' && specRecent.freshness.ageDays === 38);
const staleAudit = evaluateLaneFreshness(m({ laneEvidenceUpdatedAt: '2024-06-01T00:00:00Z' }), null, nowMs);
check('evaluateLaneFreshness marks >365d OSM survey STALE as of user date', staleAudit.tier === 'STALE' && (staleAudit.ageDays ?? 0) > 365);
const undatedAudit = evaluateLaneFreshness(m({}), null, nowMs);
check('evaluateLaneFreshness marks missing timestamp UNVERIFIED_DATE', undatedAudit.tier === 'UNVERIFIED_DATE' && undatedAudit.surveyDateIso === null);
const future = evaluateLaneFreshness(m({laneEvidenceUpdatedAt: '2026-12-10T12:00:00Z'}), null, nowMs);
check('future OSM stamps never turn into a fresh lane claim', future.tier === 'UNVERIFIED_DATE' && future.surveyDateIso === null);
const routeStamp = { diagnostics: { dataTimestamp: nowMs - 1000 } } as unknown as import('../src/reference/types/navigation').ComputedRoute;
const snapshot = evaluateLaneFreshness(m({}), routeStamp, nowMs);
check('a downloaded route snapshot does not date the lane markings', snapshot.sourceKind === 'ROUTE_SNAPSHOT' && snapshot.tier === 'UNVERIFIED_DATE' && snapshot.surveyDateIso === null);
console.log(JSON.stringify({ pass, fail }));
if (fail) process.exit(1);
