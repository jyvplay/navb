import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { gunzipSync, inflateRawSync } from 'node:zlib';
import { decodeSignedRoadGraph, routeSignedNetwork, sameGeofabrikJunction, snapToGraph, type SignedRoadGraph } from '../src/reference/engine/geofabrikGraph';
import { decodeTigerCounty, type TigerCountyCatalog } from '../src/reference/engine/tigerStreets';

const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const root = process.cwd();
const routing = JSON.parse(readFileSync(`${root}/public/routing/index.json`, 'utf8')) as {
  regions: Array<{ id: string; file: string; bytes: number; sha256: string; nodes: number; edges: number; installed?: boolean }>;
};
const hosted = routing.regions.filter(r => r.installed);
assert.ok(hosted.length > 0, 'at least one hash-verified graph is hosted');
for (const r of hosted) {
  const bytes = readFileSync(`${root}/public/routing/${r.file}`);
  assert.equal(bytes.length, r.bytes, `${r.id} size`);
  assert.equal(sha(bytes), r.sha256, `${r.id} sha256`);
  const g = decodeSignedRoadGraph(bytes);
  assert.equal(g.nodes, r.nodes, `${r.id} nodes`);
  assert.equal(g.edges, r.edges, `${r.id} edges`);
  assert.equal(g.shapeStart?.[g.edges], g.shapePoints, `${r.id} geometry counts`);
}
console.log(`PASS ${hosted.length} hosted Geofabrik graph hashes, sizes and decoders`);

const dc = routing.regions.find(r => r.id === 'district-of-columbia' && r.installed);
assert.ok(dc, 'D.C. graph is installed');
const graph = decodeSignedRoadGraph(readFileSync(`${root}/public/routing/${dc.file}`));
const trip = routeSignedNetwork(graph, { lat: 38.8977, lon: -77.0365 }, { lat: 38.8899, lon: -77.0091 }, 300);
assert.ok(trip.ok, trip.ok ? '' : `${trip.reason}: ${trip.detail}`);
if (trip.ok) {
  assert.ok(trip.points.length > 2 && trip.snapFromM <= 300 && trip.snapToM <= 300);
  for (const p of trip.points) assert.ok(Number.isFinite(p.lat) && Number.isFinite(p.lon));
  console.log(`PASS D.C. bounded route: ${trip.distanceKm} km, ${trip.points.length} vertices, snaps ${trip.snapFromM}/${trip.snapToM} m`);
}

// Compare the actual contracted shape of 50 graph edges to their original extracted OSM ways.
const samples: number[] = [];
for (let e = 0; e < graph.edges && samples.length < 50; e++) {
  if (graph.shapeStart && graph.shapeStart[e + 1] > graph.shapeStart[e]) samples.push(e);
}
const desired = new Set(samples.map(e => graph.wayId[e]));
const original = new Map<number, number[]>();
const waysText = gunzipSync(readFileSync(`${root}/data/geofabrik/district-of-columbia/ways.jsonl.gz`)).toString('utf8');
for (const line of waysText.split('\n')) {
  if (!line) continue;
  const way = JSON.parse(line) as { id: number; c: number[] };
  if (desired.has(way.id)) original.set(way.id, way.c);
}
for (const e of samples) {
  const source = original.get(graph.wayId[e]);
  assert.ok(source, `way ${graph.wayId[e]} exists in the extract`);
  let lat = Math.round(graph.lat[graph.from[e]] * 1e7), lon = Math.round(graph.lon[graph.from[e]] * 1e7);
  const points = [lat, lon];
  for (let k = graph.shapeStart![e]; k < graph.shapeStart![e + 1]; k++) {
    lat += graph.shapeLatDelta![k]; lon += graph.shapeLonDelta![k];
    points.push(lat, lon);
  }
  points.push(Math.round(graph.lat[graph.to[e]] * 1e7), Math.round(graph.lon[graph.to[e]] * 1e7));
  let match = false;
  for (let i = 0; i + points.length <= source.length; i += 2) {
    if (source[i] !== points[0] || source[i + 1] !== points[1]) continue;
    if (points.every((v, j) => source[i + j] === v)) { match = true; break; }
  }
  assert.ok(match, `edge ${e}: stored shape must match a contiguous source way`);
}
assert.equal(samples.length, 50);
console.log('PASS 50 contracted graph edge shapes match original OSM vertices');

function tinyGraph(wayId: number, latOffset = 0, forwardOnly = false): SignedRoadGraph {
  return {
    region: 'fixture', version: 3, nodes: 2, edges: 1, shapePoints: 0, bbox: [0, 0, 1, 1], classes: ['residential'], strings: ['', 'Fixture'],
    lat: new Float64Array([38 + latOffset, 38.001 + latOffset]), lon: new Float64Array([-77, -77]),
    from: new Uint32Array([0]), to: new Uint32Array([1]), distM: new Float64Array([111]), speedKph: new Uint8Array([35]),
    flags: new Uint8Array([forwardOnly ? 1 : 0]), cls: new Uint8Array([0]), nameIdx: new Uint32Array([1]), refIdx: new Uint32Array([0]),
    wayId: new Float64Array([wayId]), adjStart: new Uint32Array(forwardOnly ? [0, 1, 1] : [0, 1, 2]),
    adjArc: new Uint32Array(forwardOnly ? [0] : [0, 1]), incident: new Uint8Array([1, 1]),
  };
}
const a = tinyGraph(100, 0, true);
assert.equal(snapToGraph(a, 38.001, -77)?.node, 1, 'one-way sink is a valid destination snap');
assert.equal(routeSignedNetwork(a, { lat: 38, lon: -77 }, { lat: 38.001, lon: -77 }, 1).ok, true);
assert.equal(routeSignedNetwork(a, { lat: 38.001, lon: -77 }, { lat: 38, lon: -77 }, 1).ok, false);
assert.equal(sameGeofabrikJunction(a, 0, tinyGraph(100), 0), true);
assert.equal(sameGeofabrikJunction(a, 0, tinyGraph(101), 0), false, 'same coordinates do not establish a shared road');
assert.equal(sameGeofabrikJunction(a, 0, tinyGraph(100, 0.00001), 0), false, 'nearby roads do not establish a shared junction');
console.log('PASS one-way sink and conservative cross-shard connection fixtures');

const tiger = JSON.parse(readFileSync(`${root}/public/tiger/index.json`, 'utf8')) as { counties: TigerCountyCatalog[] };
const counties = tiger.counties.filter(c => c.installed);
assert.ok(counties.length > 0);
let features = 0;
for (const c of counties) {
  const bytes = readFileSync(`${root}/public${c.file}`);
  assert.equal(bytes.length, c.bytes, `${c.fips} size`);
  assert.equal(sha(bytes), c.sha256, `${c.fips} sha256`);
  features += c.roads;
}
for (const c of counties.filter(c => ['11001', '10003', '44007', '36061'].includes(c.fips))) {
  const decoded = decodeTigerCounty(readFileSync(`${root}/public${c.file}`), c);
  assert.equal(decoded.roads, c.roads);
  assert.equal(decoded.points, c.points);
  assert.ok(decoded.cellRoad.length > 0 && decoded.coords.length === c.points * 2);
}
console.log(`PASS ${counties.length} TIGER hashes; ${features.toLocaleString()} line features; four county decoders`);

const scenes = JSON.parse(readFileSync(`${root}/src/reference/data/geo/residentialScenes.generated.json`, 'utf8')) as Array<{
  id: string; buildings: number; sourceSha256: string; asset: { path: string; bytes: number; rawBytes: number; sha256: string };
}>;
assert.ok(scenes.length > 0);
let buildings = 0;
for (const scene of scenes) {
  assert.ok(existsSync(`${root}/public${scene.asset.path}`));
  const bytes = readFileSync(`${root}/public${scene.asset.path}`);
  assert.equal(bytes.length, scene.asset.bytes);
  assert.equal(sha(bytes), scene.asset.sha256);
  const raw = inflateRawSync(bytes);
  assert.equal(raw.length, scene.asset.rawBytes);
  const data = JSON.parse(raw.toString('utf8')) as { version: number; buildings: Array<{ id: number; points: number[] }> };
  assert.equal(data.version, 1);
  assert.equal(data.buildings.length, scene.buildings);
  assert.ok(data.buildings.every(b => b.id > 0 && b.points.length >= 8));
  buildings += scene.buildings;
}
console.log(`PASS ${scenes.length} verified OSM building scenes; ${buildings.toLocaleString()} footprint records`);
console.log('All checks are data/algorithm regression tests, not certification, current road legality, or physical watch validation.');
