import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { decodeSignedRoadGraph, haversineM, localStreetGraph, routeSignedEndpoints, type SignedRoadGraph } from '../src/reference/engine/geofabrikGraph';
import { isGuidableRoute } from '../src/reference/engine/routingSupport';
import type { ComputedRoute } from '../src/reference/types/navigation';

const pt = (lat: number, lon: number) => ({ lat, lon });
const origin = pt(39, -105), vertex = pt(39.002, -104.99), junction = pt(39, -104.98), finish = pt(39, -104.96);
const along = (p: typeof origin, q: typeof origin, t: number) => pt(p.lat + (q.lat - p.lat) * t, p.lon + (q.lon - p.lon) * t);
const metres = (p: typeof origin, q: typeof origin) => haversineM(p.lat, p.lon, q.lat, q.lon);
const graph: SignedRoadGraph = {
  version: 5, region: 'fixture', bbox: [39, -105, 39.002, -104.96], nodes: 3, edges: 2, shapePoints: 1,
  classes: ['residential', 'primary'], strings: ['', 'First Street', 'State Road'],
  lat: Float64Array.from([origin.lat, junction.lat, finish.lat]), lon: Float64Array.from([origin.lon, junction.lon, finish.lon]),
  from: Uint32Array.from([0, 1]), to: Uint32Array.from([1, 2]),
  distM: Float64Array.from([metres(origin, vertex) + metres(vertex, junction), metres(junction, finish)]), speedKph: Uint8Array.from([45, 55]),
  flags: Uint8Array.from([1, 1]), cls: Uint8Array.from([0, 1]), nameIdx: Uint32Array.from([1, 2]), refIdx: new Uint32Array(2), wayId: Float64Array.from([1234, 5678]),
  shapeStart: Uint32Array.from([0, 1, 1]), shapeLatDelta: Int32Array.from([20_000]), shapeLonDelta: Int32Array.from([100_000]),
  adjStart: Uint32Array.from([0, 1, 2, 2]), adjArc: Uint32Array.from([0, 2]),
};
const start = along(origin, vertex, 0.4), end = along(vertex, junction, 0.6);
const same = routeSignedEndpoints(graph, start, end);
assert.ok(same.ok && same.points.length === 3, JSON.stringify(same));
assert.deepEqual(same.arcSequence, [0]);
assert.ok(metres(same.points[0], start) < 0.1 && metres(same.points[1], vertex) < 0.1 && metres(same.points[2], end) < 0.1);
assert.ok(Math.abs(same.distanceKm * 1000 - metres(start, vertex) - metres(vertex, end)) < 0.1);
assert.ok(!routeSignedEndpoints(graph, end, start).ok, 'reverse one-way movement must be rejected');
assert.ok(!routeSignedEndpoints(graph, pt(39.1, -105), end).ok, 'off-road position must not get a synthetic connector');

const afterTurn = along(junction, finish, 0.5);
const connected = routeSignedEndpoints(graph, start, afterTurn);
assert.ok(connected.ok && connected.turnRestrictionsEnforced);
assert.deepEqual(connected.arcSequence, [0, 2]);
assert.equal(connected.junctions?.[0]?.approachWayId, 1234);
assert.ok(metres(connected.points.at(-1)!, afterTurn) < 0.1);
const restricted: SignedRoadGraph = { ...graph, restrictions: { count: 1, via: Uint32Array.from([1]), from: Uint32Array.from([0]), to: Uint32Array.from([1]), kind: Uint8Array.from([0]), byFromEdge: new Map([[0, [0]]]) } };
assert.ok(!routeSignedEndpoints(restricted, start, afterTurn).ok, 'interior endpoints must still respect the represented turn restriction');
assert.ok(routeSignedEndpoints(restricted, junction, afterTurn).ok, 'departing from the junction has no incoming approach');
assert.ok(!routeSignedEndpoints(localStreetGraph(graph), start, afterTurn).ok, 'not allowed to snap to a filtered-out road class');

const overview = { kind: 'GRAPH', diagnostics: { algorithm: 'NA_ROADNET_ASTAR', guidanceLevel: 'HIGHWAY' }, pointCount: 2, polyline: new Float32Array(8), maneuvers: [{}, {}] } as unknown as ComputedRoute;
assert.equal(isGuidableRoute(overview), false, 'historical generalized overview cannot start live guidance');
const oldGolden = { ...overview, diagnostics: { algorithm: 'WNG_EDGE_ASTAR', guidanceLevel: 'STREET', roadFollowPct: 100,
  sourceShards: ['golden-approach-center', 'golden-sixth-center'] } } as unknown as ComputedRoute;
assert.equal(isGuidableRoute(oldGolden), false, 'a cached Golden seam cannot bypass its current verification hold');

for (const [id, a, b] of [
  ['district-of-columbia', pt(38.89767, -77.03221), pt(38.90739, -77.04248)],
  ['delaware', pt(39.74509, -75.55397), pt(39.68115, -75.75260)],
  ['rhode-island', pt(41.82415, -71.41210), pt(41.82639, -71.40408)],
  ['vermont', pt(44.47572, -73.21245), pt(44.49132, -73.18580)],
] as const) {
  const file = `public/routing/${id}.graph.bin`;
  if (!existsSync(file) && process.argv.includes('--installed-only')) { console.log(`SKIP ${id}: graph fixture not hosted on this deployment`); continue; }
  const g = decodeSignedRoadGraph(readFileSync(file));
  const r = routeSignedEndpoints(g, a, b);
  assert.ok(r.ok, `${id}: ${JSON.stringify(r)}`);
  assert.ok(r.distanceKm > 0.5 && r.durationMin > 0 && r.snapFromM <= 100 && r.snapToM <= 100 && r.wayIds.length > 1);
  console.log(`PASS ${id}: ${r.distanceKm.toFixed(2)} km on mapped roads; snaps ${r.snapFromM} m / ${r.snapToM} m`);
}
console.log('PASS interior geometry, directed travel, via-node restrictions, offline policies and live-guidance guard.');
