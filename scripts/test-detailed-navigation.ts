import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import test from 'node:test';
import { ROAD_PACKS, ROAD_PACK_TOTALS } from '../src/reference/data/geo/roadPacks.generated';
import { compileRoadTile, loadLocalRoadRoute, routeRoadTiles, type OsmElement, type RoadTile } from '../src/reference/engine/roadNetwork';
import { decodeTurnMarkings, osmLaneEvidence, osmSignKind } from '../src/reference/engine/osmEvidence';
import { dedupeRoadSigns } from '../src/reference/engine/roadSignSymbols';
import { searchPlacesEverywhere } from '../src/reference/engine/geocoder';
import { isDetailedRoadRoute, validateRoadRoute } from '../src/reference/engine/routingSupport';
import { parseOsrmRoadRoute } from '../src/reference/engine/onlineRoadRouter';
import { prepareRoadRoute } from '../src/reference/engine/prepareRoadRoute';
import { computeHybridOfflineRouteAsync } from '../src/reference/engine/hybridRouter';

const goldenFrom = { lat: 39.7464427, lon: -105.2218672, headingDeg: 90 };
const goldenTo = { lat: 39.7423381, lon: -105.1955313, label: 'West 16th Avenue' };
const moabFrom = { lat: 38.5650978, lon: -109.5543903 };
const moabTo = { lat: 38.6090887, lon: -109.605871, label: 'US 191' };
const nycFrom = { lat: 40.7297339, lon: -73.9985626 };
const nycTo = { lat: 40.7238276, lon: -73.9969962, label: 'Crosby Street' };
const read = async (name: string): Promise<RoadTile[]> => Promise.all(ROAD_PACKS.filter(p => p.id.startsWith(name)).map(async p => {
  const buf = await readFile(`public${p.roads.path}`);
  assert.equal(createHash('sha256').update(buf).digest('hex'), p.roads.sha256);
  const raw = inflateRawSync(buf, { maxOutputLength: p.roads.rawBytes });
  assert.equal(raw.length, p.roads.rawBytes);
  return JSON.parse(raw.toString());
}));

test('real Golden trip crosses extract boundary on mapped geometry and exposes an actual approach way', async () => {
  const golden = await read('golden-');
  const route = routeRoadTiles(golden, goldenFrom, goldenTo, 'AUTO_FAST');
  assert(route && isDetailedRoadRoute(route));
  assert(route.pointCount >= 100 && route.totalDistanceKm > 2 && route.totalDistanceKm < 4);
  assert(!routeRoadTiles(golden.slice(0, 1), goldenFrom, goldenTo, 'AUTO_FAST'));
  const turn = route.maneuvers.find(m => m.turnType === 'RIGHT' && m.roadName === 'Jackson Street');
  assert(turn && turn.approachWayId && turn.approachDirection === -1 && turn.junctionGeometry === 'OSM_NODE');
  const tags = golden.flatMap(t => t.ways).find(w => w.id === turn.approachWayId)?.tags;
  assert(tags && osmLaneEvidence(tags, -1, turn.approachWayId).turnLanes === turn.turnLanes);
  validateRoadRoute(route, goldenFrom, goldenTo, 100);
});

test('mapped US 191 corridor fills a real Moab coverage gap; no stitched geometry', async () => {
  const moab = await read('moab');
  assert.equal(routeRoadTiles(moab.filter(tile => tile.coverage![0] !== -109.588), moabFrom, moabTo, 'AUTO_FAST'), null);
  const route = routeRoadTiles(moab, moabFrom, moabTo, 'AUTO_FAST');
  assert(route && isDetailedRoadRoute(route));
  assert(route.totalDistanceKm > 7 && route.totalDistanceKm < 12 && route.maneuvers.some(m => m.roadName.includes('US 191')));
  assert.equal(route.diagnostics?.offRoadConnectorKm, 0);
});

test('real NYC main-street routing keeps only recorded approach indications', async () => {
  const nyc = await read('nyc');
  const route = routeRoadTiles(nyc, nycFrom, nycTo, 'AUTO_FAST');
  assert(route && isDetailedRoadRoute(route));
  const turn = route.maneuvers.find(m => m.roadName === 'Spring Street');
  assert.equal(turn?.turnLanes, 'left;through|none');
  assert.deepEqual(decodeTurnMarkings(turn.turnLanes)[1], { indications: [], unknown: false });
});

test('direction, empty fields, shared center lane, dynamic lanes and merge signs are conservative', () => {
  assert.deepEqual(decodeTurnMarkings('left;through||none|merge_to_left|unknown').map(x => x.indications), [['left','through'],[],[],['merge_to_left'],[]]);
  assert.equal(osmLaneEvidence({ highway: 'motorway', oneway: '-1', 'turn:lanes:backward': 'right|none', lanes: '2' }, -1, 23).turnLanes, 'right|none');
  assert.equal(osmLaneEvidence({ highway: 'motorway', oneway: 'no', 'turn:lanes': 'left|through' }, 1, 23).turnLanes, undefined);
  assert.equal(osmLaneEvidence({ lanes: '5', 'lanes:backward': '2', 'lanes:both_ways': '1' }, 1, 23).lanes, undefined);
  assert.equal(osmLaneEvidence({ oneway: 'yes', lanes: '2', 'turn:lanes': 'right' }, 1, 23).laneEvidence, 'OSM_CONFLICT');
  assert.equal(osmLaneEvidence({ oneway: 'yes', 'turn:lanes': 'right', 'turn:lanes:conditional': 'left @ (Mo)' }, 1, 23).turnLanes, undefined);
  assert.equal(osmSignKind({ highway: 'motorway_link' }), undefined);
  assert.equal(osmSignKind({ traffic_sign: 'US:W4-1R' }), 'MERGE');
  assert.equal(osmSignKind({ traffic_sign: 'US:W4-2' }), undefined);
});

test('restriction state never routes through a prohibited transition or a geometric-only crossing', () => {
  const nodes: OsmElement[] = [
    { type:'node', id:1, lat:40, lon:-105.002 }, { type:'node', id:2, lat:40, lon:-105 }, { type:'node', id:3, lat:40, lon:-104.998 },
    { type:'node', id:4, lat:39.998, lon:-105 }, { type:'node', id:5, lat:40.002, lon:-105 },
  ];
  const way = (id: number, ids: number[]): OsmElement => ({ type:'way', id, nodes: ids, tags:{ highway:'residential', oneway:'yes' } });
  const restriction: OsmElement = { type:'relation', id:200, tags:{type:'restriction:motorcar', 'restriction:motorcar':'no_straight_on'}, members:[{type:'way',role:'from',ref:101},{type:'node',role:'via',ref:2},{type:'way',role:'to',ref:102}] };
  const from = { lat:40, lon:-105.002 }, to = { lat:40, lon:-104.998, label:'End' };
  const a = compileRoadTile([...nodes,way(101,[1,2]),way(102,[2,3]),way(103,[4,5])]);
  assert(routeRoadTiles([a],from,to,'AUTO_FAST'));
  assert.equal(routeRoadTiles([a],from,{lat:40.002,lon:-105,label:'Overpass'},'AUTO_FAST'),null);
  const b = compileRoadTile([...nodes,way(101,[1,2]),way(102,[2,3]),restriction]);
  assert.equal(routeRoadTiles([b],from,to,'AUTO_FAST'),null);
});

test('provider lanes from another intersection are not shown as OSM way evidence', () => {
  const from = { lat:40, lon:-105 }, to = { lat:40, lon:-104.997, label:'End' };
  const route = parseOsrmRoadRoute({ code:'Ok', waypoints:[{distance:0,location:[-105,40]},{distance:0,location:[-104.997,40]}], routes:[{distance:255,duration:32,legs:[{steps:[
    {name:'A',distance:85,duration:10,geometry:{coordinates:[[-105,40],[-104.999,40]]},maneuver:{type:'depart',location:[-105,40]}},
    {name:'B',distance:170,duration:22,geometry:{coordinates:[[-104.999,40],[-104.997,40]]},maneuver:{type:'turn',modifier:'straight',location:[-104.999,40]},intersections:[{}, {lanes:[{indications:['right'],valid:true}]}]},
    {name:'End',distance:0,duration:0,geometry:{coordinates:[[-104.997,40]]},maneuver:{type:'arrive',location:[-104.997,40]}},
  ]}]}]},from,to,'AUTO_FAST');
  assert.equal(route.maneuvers[1].turnLanes,undefined);
  assert.equal(route.maneuvers[1].junctionGeometry,'PROVIDER_GEOMETRY');
  assert(!isDetailedRoadRoute({ ...route, diagnostics: { ...route.diagnostics!, algorithm: 'HYBRID_STREET_HWY' } }));
});

test('bundled assets drive new offline planning and strict mapped address lookup', async () => {
  const sf = globalThis.fetch, nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true });
  globalThis.fetch = async (input: RequestInfo | URL) => {
    const url = String(input);
    if (!url.startsWith('/packs/')) throw new Error(`Unexpected offline network: ${url}`);
    return new Response(Uint8Array.from(await readFile(`public${url}`)), { headers: {'Content-Type':'application/octet-stream'} });
  };
  try {
    const local = await loadLocalRoadRoute(goldenFrom, goldenTo, 'AUTO_FAST', {});
    assert(local && isDetailedRoadRoute(local));
    const route = await prepareRoadRoute({from: goldenFrom, to: goldenTo, profile: 'AUTO_FAST', onlineAllowed: false}, { enrichElevation: async x => x });
    assert(isDetailedRoadRoute(route) && route.diagnostics?.prepared?.geometry === 'FULL');
    const results = await searchPlacesEverywhere('659 Broadway, New York, NY 10012');
    assert(results.some(x => x.id === 'osm-address-886706963' && x.source === 'OSM_ADDRESS'));
    assert.equal((await searchPlacesEverywhere('659 Broad, New York, NY')).length, 0);
    assert(ROAD_PACK_TOTALS.uniqueAddresses > 1700);
  } finally {
    globalThis.fetch = sf;
    if (nav) Object.defineProperty(globalThis, 'navigator', nav); else Reflect.deleteProperty(globalThis, 'navigator');
  }
});

test('detailed OSM pack fills a hybrid access gap onto the signed NA network', async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL) => {
    const url = String(input);
    if (!url.startsWith('/packs/')) throw new Error(`Unexpected network: ${url}`);
    const { readFile } = await import('node:fs/promises');
    return new Response(Uint8Array.from(await readFile(`public${url}`)));
  };
  try {
    const hybrid = await computeHybridOfflineRouteAsync(
      { lat: 38.5650978, lon: -109.5543903, headingDeg: 0 },
      { lat: 38.993, lon: -110.165, label: 'Green River I-70' },
      'AUTO_FAST', {}, 12
    );
    assert(hybrid.ok && hybrid.stitched && hybrid.originLeg);
    assert(hybrid.originLeg.streetKm > 0.4 && hybrid.originLeg.streetKm < 3);
    assert(hybrid.originLeg.handoffLinkM <= 150);
    assert.equal(hybrid.route.diagnostics?.algorithm, 'HYBRID_STREET_HWY');
    assert(!hybrid.skipped.origin);
  } finally { globalThis.fetch = previous; }
});

test('1-per-crossroad sign clustering collapses 4-way stops, divided signals, and duplicate exit plaques', () => {
  const raw = [
    // 4 stop approaches at one intersection (~18 m apart)
    { id: 's1', kind: 'STOP' as const, lat: 35.8150, lon: -78.8950, source: 'OSM_DATA' as const },
    { id: 's2', kind: 'STOP' as const, lat: 35.81515, lon: -78.8950, source: 'OSM_DATA' as const },
    { id: 's3', kind: 'STOP' as const, lat: 35.8150, lon: -78.89485, source: 'OSM_DATA' as const },
    { id: 's4', kind: 'STOP' as const, lat: 35.81515, lon: -78.89485, source: 'OSM_DATA' as const },
    // 4 signal nodes at one divided intersection (~35 m apart)
    { id: 't1', kind: 'TRAFFIC_SIGNAL' as const, lat: 35.8180, lon: -78.8920, source: 'OSM_DATA' as const },
    { id: 't2', kind: 'TRAFFIC_SIGNAL' as const, lat: 35.8183, lon: -78.8920, source: 'OSM_DATA' as const },
    { id: 't3', kind: 'TRAFFIC_SIGNAL' as const, lat: 35.8180, lon: -78.8917, source: 'OSM_DATA' as const },
    { id: 't4', kind: 'TRAFFIC_SIGNAL' as const, lat: 35.8183, lon: -78.8917, source: 'OSM_DATA' as const },
    // 3 EXIT 66A nodes at the same interchange (~90 m apart) + distinct EXIT 66B
    { id: 'e1', kind: 'HIGHWAY_EXIT' as const, ref: '66A', lat: 35.8200, lon: -78.8900, source: 'OSM_DATA' as const },
    { id: 'e2', kind: 'HIGHWAY_EXIT' as const, ref: '66A', lat: 35.8207, lon: -78.8904, source: 'OSM_DATA' as const },
    { id: 'e3', kind: 'HIGHWAY_EXIT' as const, ref: '66A', lat: 35.8203, lon: -78.8895, source: 'OSM_DATA' as const },
    { id: 'e4', kind: 'HIGHWAY_EXIT' as const, ref: '66B', lat: 35.8205, lon: -78.8901, source: 'OSM_DATA' as const },
  ];
  const deduped = dedupeRoadSigns(raw);
  assert.equal(deduped.filter(s => s.kind === 'STOP').length, 1);
  assert.equal(deduped.filter(s => s.kind === 'TRAFFIC_SIGNAL').length, 1);
  assert.equal(deduped.filter(s => s.kind === 'HIGHWAY_EXIT' && s.ref === '66A').length, 1);
  assert.equal(deduped.filter(s => s.kind === 'HIGHWAY_EXIT' && s.ref === '66B').length, 1);
});

test('real Cary NC-540 pack routes through a mapped OSM roundabout and counts exact exit ordinal', async () => {
  const cary = await read('cary-nc540');
  const route = routeRoadTiles(
    cary,
    { lat: 35.8199348, lon: -78.8898001 },
    { lat: 35.8198837, lon: -78.886711, label: 'Parkman Grant Dr' },
    'AUTO_FAST'
  );
  assert(route && isDetailedRoadRoute(route));
  const rb = route.maneuvers.find(m => m.jcvKind === 'ROUNDABOUT');
  assert(rb && rb.roundaboutExit === 3 && rb.junctionGeometry === 'OSM_NODE');
  assert(/3rd exit/i.test(rb.instruction));
});

test('destination:lanes is preserved only when matching directional lanes without conflict', () => {
  const good = osmLaneEvidence(
    { highway: 'motorway', oneway: 'yes', lanes: '3', 'turn:lanes': 'left|through|slight_right', 'destination:lanes': 'Durham|Raleigh|Apex;Cary' },
    1,
    12345
  );
  assert.equal(good.laneEvidence, 'OSM_WAY');
  assert.equal(good.destinationLanes, 'Durham|Raleigh|Apex;Cary');
  const mismatch = osmLaneEvidence(
    { highway: 'motorway', oneway: 'yes', lanes: '3', 'turn:lanes': 'left|through|slight_right', 'destination:lanes': 'Durham|Raleigh' },
    1,
    12346
  );
  assert.equal(mismatch.destinationLanes, undefined);
});


test('arrival on a roundabout is not mislabeled as an exit', async () => {
  const tile = await read('cary-nc540');
  const route = routeRoadTiles(tile, {lat:35.8199348,lon:-78.8898001}, {lat:35.8197427,lon:-78.8868633,label:'Point on circle'}, 'AUTO_FAST');
  assert(route);
  assert.equal(route.maneuvers.find(m=>m.jcvKind==='ROUNDABOUT')?.roundaboutExit,undefined);
});

test('irrelevant pedestrian nodes do not exhaust a small driving graph', () => {
  const extra: OsmElement[] = Array.from({length:22000},(_,i)=>({type:'node',id:i+100,lat:40.01+i*0.0000001,lon:-105}));
  const tile=compileRoadTile([
    {type:'node',id:1,lat:40,lon:-105.01},{type:'node',id:2,lat:40,lon:-105},
    {type:'way',id:3,nodes:[1,2],tags:{highway:'residential',name:'Mapped road'}},
    ...extra,{type:'way',id:30000,nodes:extra.map(n=>n.id),tags:{highway:'footway'}},
  ]);
  const route=routeRoadTiles([tile],{lat:40,lon:-105.009},{lat:40,lon:-105.001,label:'End'},'AUTO_FAST');
  assert(route && route.totalDistanceKm>0);
});


test('real Davis Drive screenshot neighborhood routes offline using its detailed pack', async () => {
  const sf = globalThis.fetch;
  globalThis.fetch = async input => new Response(Uint8Array.from(await readFile(`public${String(input)}`)));
  try {
    const route = await loadLocalRoadRoute({lat:35.831,lon:-78.8565},{lat:35.8345055,lon:-78.8577755,label:'Mapped restaurant'},'AUTO_FAST',{});
    assert(route && isDetailedRoadRoute(route));
    assert(route.pointCount>=20 && route.totalDistanceKm>0.3 && route.totalDistanceKm<1);
    assert((route.diagnostics?.endSnapM ?? Infinity)<30);
  } finally { globalThis.fetch = sf; }
});

test('continental signed-road overview contains sampled major NA freeway and state route references', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile('src/reference/data/geo/naRoadNetwork.generated.ts', 'utf8');
  const names: string[] = JSON.parse(src.match(/NA_ROADNET_NAMES: string\[\] = (\[[\s\S]*?\]);/)![1]);
  for (const ref of ['I-95', 'I-40', 'I-10', 'I-70', 'I-80', 'I-5', 'I-35', 'I-75', 'I-64', 'I-81', 'US-1', 'CA-99', 'MEX-57']) {
    assert(names.includes(ref), `signed network missing ${ref}`);
  }
  assert(names.some(n => n.includes('ON Hwy 401')), 'signed network missing Ontario 401');
  assert(names.some(n => n.includes('Trans-Canada')), 'signed network missing Trans-Canada');
  assert(names.length >= 8000);
});

test('junction preview follows real geometry, never supplies a lane for an unmarked roundabout', async () => {
  const { unmarkedManeuverCards } = await import('../src/reference/components/JunctionViewPanel');
  const { route, maneuver } = await (async () => {
    const cary = await read('cary-nc540');
    const route = routeRoadTiles(cary, {lat:35.8199348,lon:-78.8898001}, {lat:35.8198837,lon:-78.886711,label:'Cary'}, 'AUTO_FAST');
    assert(route);
    return {route,maneuver:route.maneuvers.find(m=>m.jcvKind==='ROUNDABOUT')!};
  })();
  assert(route.pointCount > 2 && maneuver);
  const rb = unmarkedManeuverCards(maneuver, route);
  assert(rb?.direction === 'EXIT 3' && rb.symbol === '↺');
  assert(!/use.*lane/i.test(rb.label));
  assert.equal(unmarkedManeuverCards({...maneuver,junctionGeometry:undefined}),null);
});

test('OSM directional access is enforced and the posted directional speed is used', () => {
  const tile=compileRoadTile([
    {type:'node',id:701,lat:39,lon:-104}, {type:'node',id:702,lat:39,lon:-103.996},
    {type:'way',id:703,nodes:[701,702],tags:{highway:'residential',name:'One Direction Test',motorcar:'no','motorcar:forward':'yes','maxspeed:forward':'25 mph'}},
  ]);
  const a={lat:39,lon:-104}, b={lat:39,lon:-103.996};
  const forward=routeRoadTiles([tile],a,{...b,label:'east'},'AUTO_FAST');
  assert(forward && isDetailedRoadRoute(forward));
  assert.equal(forward.maneuvers[0].speedLimitKmh,40);
  assert.equal(routeRoadTiles([tile],b,{...a,label:'west'},'AUTO_FAST'),null);
});

test('new Green Level Church extent prepares a legal mapped road and carries observed signs', async () => {
  const tiles = await read('greenlevel');
  const route = routeRoadTiles(tiles,{lat:35.7851704,lon:-78.9036471},{lat:35.8047799,lon:-78.9020054,label:'Green Level Church north'},'AUTO_FAST');
  assert(route && isDetailedRoadRoute(route) && route.totalDistanceKm > 2);
  assert(tiles.some(tile=>tile.signs?.some(sign=>sign.kind==='TRAFFIC_SIGNAL' || sign.kind==='STOP')));
});

test('single via-way no_u_turn blocks the median turnaround without blocking straight travel on the approach carriageway', () => {
  const nodes: OsmElement[] = [
    { type: 'node', id: 1, lat: 40.000, lon: -105.004 },
    { type: 'node', id: 2, lat: 40.000, lon: -105.000 },
    { type: 'node', id: 3, lat: 40.000, lon: -104.996 },
    { type: 'node', id: 4, lat: 40.001, lon: -105.000 },
    { type: 'node', id: 5, lat: 40.001, lon: -105.004 },
  ];
  const way = (id: number, ids: number[]): OsmElement => ({ type: 'way', id, nodes: ids, tags: { highway: 'primary', oneway: 'yes', name: `Way ${id}` } });
  const viaWayNoUturn: OsmElement = {
    type: 'relation',
    id: 900,
    tags: { type: 'restriction', restriction: 'no_u_turn' },
    members: [
      { type: 'way', role: 'from', ref: 101 },
      { type: 'way', role: 'via', ref: 104 },
      { type: 'way', role: 'to', ref: 105 },
    ],
  };
  const tile = compileRoadTile([...nodes, way(101, [1, 2]), way(102, [2, 3]), way(104, [2, 4]), way(105, [4, 5]), viaWayNoUturn]);
  assert(!tile.blockedWays.includes(101), 'from way must remain open for legal straight travel');
  const straight = routeRoadTiles([tile], { lat: 40.000, lon: -105.004 }, { lat: 40.000, lon: -104.996, label: 'Eastbound' }, 'AUTO_FAST');
  assert(straight && isDetailedRoadRoute(straight));
  const forbiddenUturn = routeRoadTiles([tile], { lat: 40.000, lon: -105.004 }, { lat: 40.001, lon: -105.004, label: 'Westbound' }, 'AUTO_FAST');
  assert.equal(forbiddenUturn, null);
});

test('continuous 4-pack Triangle corridor routes from Green Level Church to Downtown Apex across cary-us64 and apex-north seams', async () => {
  const sf = globalThis.fetch;
  globalThis.fetch = async input => new Response(Uint8Array.from(await readFile(`public${String(input)}`)));
  try {
    const route = await loadLocalRoadRoute(
      { lat: 35.7851704, lon: -78.9036471 },
      { lat: 35.73255, lon: -78.85035, label: 'Downtown Apex' },
      'AUTO_FAST',
      {}
    );
    assert(route && isDetailedRoadRoute(route));
    assert(route.totalDistanceKm > 7 && route.totalDistanceKm < 14 && route.pointCount >= 200);
    assert.equal(route.diagnostics?.offRoadConnectorKm, 0);
  } finally {
    globalThis.fetch = sf;
  }
});
