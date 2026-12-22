import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
let failures = 0, passed = 0;
const run = async (name, fn) => {
  try { await fn(); console.log(`PASS ${name}`); passed++; }
  catch (error) { console.error(`FAIL ${name}\n`, error); failures++; }
};
const independentKm = (a, b) => {
  const r = Math.PI / 180;
  const h = Math.sin((b[1] - a[1]) * r / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin((b[0] - a[0]) * r / 2) ** 2;
  return 12742.0176 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
};
function fixture(coords, name = 'Synthetic fixture road') {
  const meters = coords.slice(1).reduce((sum, p, i) => sum + independentKm(coords[i], p) * 1000, 0);
  return {
    code: 'Ok', waypoints: [{ location: coords[0], distance: 0 }, { location: coords.at(-1), distance: 0 }],
    routes: [{ distance: meters, duration: meters / 20, legs: [{ steps: [
      { name, distance: meters, duration: meters / 20, mode: 'driving', geometry: { coordinates: coords }, maneuver: { type: 'depart', location: coords[0] } },
      { distance: 0, duration: 0, geometry: { coordinates: [coords.at(-1)] }, maneuver: { type: 'arrive', location: coords.at(-1) } },
    ] }] }],
  };
}
const point = ([lon, lat]) => ({ lat, lon });

try {
  const online = await server.ssrLoadModule('/src/reference/engine/onlineRoadRouter.ts');
  const support = await server.ssrLoadModule('/src/reference/engine/routingSupport.ts');
  const graph = await server.ssrLoadModule('/src/reference/engine/roadNetwork.ts');
  const preparation = await server.ssrLoadModule('/src/reference/engine/prepareRoadRoute.ts');
  const db = await server.ssrLoadModule('/src/reference/engine/routingDatabase.ts');
  const coords = Array.from({ length: 6001 }, (_, i) => [-105 + i * 0.000001, 40 + Math.sin(i / 6000 * Math.PI) * 0.0001]);
  const from = { ...point(coords[0]), headingDeg: 0 }, to = { ...point(coords.at(-1)), label: 'Fixture destination' };
  const raw = fixture(coords);
  const route = online.parseOsrmRoadRoute(raw, from, to, 'AUTO_FAST');
  const request = { from, to, profile: 'AUTO_FAST', onlineAllowed: true };

  await run('full geometry retains all 6001 vertices (no 2400-point decimation)', () => {
    assert.equal(route.pointCount, 6001);
    support.validateRoadRoute(route, from, to);
    coords.forEach((p, i) => assert.ok(independentKm(p, [route.polyline[i * 4 + 1], route.polyline[i * 4]]) < 0.001));
    assert.equal(route.maneuvers[0].speedLimitKmh, undefined);
    assert.equal(route.maneuvers[0].lanes, undefined);
  });
  await run('unrecorded official names are disclosed, not invented', () => {
    const missing = online.parseOsrmRoadRoute(fixture(coords, ''), from, to, 'AUTO_FAST');
    assert.match(missing.maneuvers[0].roadName, /name not recorded/);
    assert.equal(missing.diagnostics.unrecordedNames, 1);
    assert.throws(() => online.parseOsrmRoadRoute(raw, from, to, 'TOPO_TREK'), /non-pedestrian/);
    assert.equal(support.roadLabel('', '', 123), 'Road [OSM 123] (name not recorded)');
  });
  await run('invalid, incomplete, or distant road geometry is rejected', () => {
    assert.throws(() => online.parseOsrmRoadRoute({ code: 'NoRoute' }, from, to, 'AUTO_FAST'), /connected route/);
    const invalid = structuredClone(raw); invalid.routes[0].distance = NaN;
    assert.throws(() => online.parseOsrmRoadRoute(invalid, from, to, 'AUTO_FAST'), /distance/);
    const missing = structuredClone(raw); delete missing.routes[0].legs[0].steps[0].geometry;
    assert.throws(() => online.parseOsrmRoadRoute(missing, from, to, 'AUTO_FAST'), /full step geometry/);
    const gap = structuredClone(raw); gap.routes[0].legs[0].steps[1].geometry.coordinates = [[-104, 41]];
    assert.throws(() => online.parseOsrmRoadRoute(gap, from, to, 'AUTO_FAST'), /gap/);
    assert.throws(() => support.validateRoadRoute(route, { lat: from.lat + 0.006, lon: from.lon }, to), /100 m/);
    assert.throws(() => support.validateRoadRoute({ ...route, kind: 'DIRECT' }, from, to), /Compass lines/);
  });
  await run('cache identity includes direction, exact endpoints, profile, objective, every avoid flag', () => {
    const base = support.routingKey(from, to, 'AUTO_FAST');
    const keys = new Set([base,
      support.routingKey(to, from, 'AUTO_FAST'), support.routingKey(from, { ...to, lat: to.lat + 0.0001 }, 'AUTO_FAST'),
      support.routingKey(from, to, 'TOPO_TREK'), support.routingKey(from, to, 'AUTO_FAST', { objective: 'SHORTEST' }),
      ...['avoidTolls', 'avoidHighways', 'avoidFerries', 'avoidUnpaved', 'avoidBorders', 'avoidTraffic'].map(k => support.routingKey(from, to, 'AUTO_FAST', { avoid: { [k]: true } })),
    ]);
    assert.equal(keys.size, 11);
  });
  await run('IndexedDB commits typed geometry, independent metadata, and deletion', async () => {
    const key = 'test:persist'; await db.savePreparedRoute(key, route);
    const restored = await db.loadPreparedRoute(key);
    assert.ok(restored.polyline instanceof Float32Array); assert.deepEqual(restored.polyline, route.polyline);
    assert.ok((await db.listRoutingRecords('route')).some(r => r.key === key));
    await db.deleteRoutingRecord(key); assert.equal(await db.loadPreparedRoute(key), null);
    await assert.rejects(() => db.putRoutingRecord({ key: 'large', kind: 'roads', bytes: 13 * 1048576, savedAt: Date.now(), data: {} }), /limit/);
  });
  await run('nothing returns ready before fetch and completed storage read-back', async () => {
    let deliver, committed = false, result = null, memory = null;
    const stages = [];
    const pending = preparation.prepareRoadRoute({ ...request, onProgress: s => stages.push(s.stage) }, {
      loadRoute: async () => memory,
      fetchRoute: () => new Promise(resolve => { deliver = resolve; }),
      saveRoute: async (_key, value) => { await new Promise(resolve => setTimeout(resolve, 5)); memory = structuredClone(value); committed = true; },
    }).then(r => { result = r; return r; });
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(result, null); assert.equal(committed, false); assert.equal(stages.includes('ready'), false);
    deliver(route); const prepared = await pending;
    assert.equal(committed, true); assert.equal(prepared.diagnostics.prepared.geometry, 'FULL');
    assert.deepEqual(stages, ['checking', 'routing', 'validating', 'saving', 'ready']);
  });
  await run('storage failure cannot publish a route or claim offline readiness', async () => {
    const stages = [];
    await assert.rejects(() => preparation.prepareRoadRoute({ ...request, onProgress: s => stages.push(s.stage) }, {
      loadRoute: async () => null, fetchRoute: async () => route, saveRoute: async () => { throw new Error('QuotaExceededError'); },
    }), /QuotaExceeded/);
    assert.equal(stages.includes('ready'), false); assert.equal(stages.at(-1), 'error');
  });
  await run('failed read-back cannot publish a route', async () => {
    await assert.rejects(() => preparation.prepareRoadRoute(request, { loadRoute: async () => null, fetchRoute: async () => route, saveRoute: async () => {} }), /read back/);
  });
  await run('cancelled late network responses cannot activate or persist', async () => {
    const controller = new AbortController(); let deliver, saves = 0;
    const stages = [];
    const pending = preparation.prepareRoadRoute({ ...request, signal: controller.signal, onProgress: s => stages.push(s.stage) }, {
      loadRoute: async () => null, fetchRoute: () => new Promise(resolve => { deliver = resolve; }), saveRoute: async () => { saves++; },
    });
    const rejected = assert.rejects(pending, e => e.name === 'AbortError');
    await new Promise(resolve => setTimeout(resolve, 5)); controller.abort(); deliver(route); await rejected;
    assert.equal(saves, 0); assert.equal(stages.at(-1), 'cancelled'); assert.equal(stages.includes('ready'), false);
  });
  await run('cancel during persistence cannot return a route', async () => {
    const controller = new AbortController(); let finish;
    const pending = preparation.prepareRoadRoute({ ...request, signal: controller.signal }, {
      loadRoute: async () => null, fetchRoute: async () => route,
      saveRoute: () => new Promise(resolve => { finish = resolve; }),
    });
    const rejected = assert.rejects(pending, e => e.name === 'AbortError');
    await new Promise(resolve => setTimeout(resolve, 5)); controller.abort(); finish(); await rejected;
  });
  await run('offline missing coverage fails without asking a server or drawing a line', async () => {
    let calls = 0;
    await assert.rejects(() => preparation.prepareRoadRoute({ ...request, onlineAllowed: false }, {
      loadRoute: async () => null, localRoute: async () => null, fetchRoute: async () => { calls++; return route; },
    }), /coverage is missing/);
    assert.equal(calls, 0);
  });
  await run('a failed corridor tile blocks publication; no itinerary-mode downgrade', async () => {
    let saves = 0;
    await assert.rejects(() => preparation.prepareRoadRoute({ ...request, mode: 'CORRIDOR', roadUrl: 'https://roads.example/api/interpreter' }, {
      loadRoute: async () => null, fetchRoute: async () => route, downloadTile: async () => { throw new Error('road tile unavailable'); }, saveRoute: async () => { saves++; },
    }), /tile unavailable/);
    assert.equal(saves, 0);
  });
  await run('corridor planning fills intervening grid cells and refuses truncation', () => {
    const longCoords = [[-105.123, 40.123], [-104.9, 40.123]];
    const longRoute = online.parseOsrmRoadRoute(fixture(longCoords), point(longCoords[0]), { ...point(longCoords[1]), label: 'Test' }, 'AUTO_FAST');
    const cells = preparation.planRoadCorridor(longRoute, 96);
    assert.ok(cells.length >= 12);
    for (let lon = -105.12; lon < -104.90; lon += 0.01) assert.ok(cells.some(c => c.key === graph.roadTileAt({ lat: 40.123, lon }).key));
    assert.throws(() => preparation.planRoadCorridor(longRoute, 2), /No partial corridor/);
  });

  const node = (id, lon, lat) => ({ type: 'node', id, lon, lat });
  const way = (id, nodes, tags = {}) => ({ type: 'way', id, nodes, tags: { highway: 'residential', name: `Synthetic way ${id}`, ...tags } });
  const elements = [node(1, -105, 40), node(2, -104.996, 40), node(3, -104.992, 40), node(4, -104.996, 40.004), node(5, -104.992, 40.004), way(101, [1, 2], { oneway: 'yes' }), way(102, [2, 3]), way(103, [2, 4, 5, 3])];
  const A = { lat: 40, lon: -104.999 }, B = { lat: 40, lon: -104.993, label: 'Synthetic B' };
  await run('local A* routes arbitrary interior road points without endpoint chords', () => {
    const tile = graph.compileRoadTile(elements);
    const r = graph.routeRoadTiles([tile], A, B, 'AUTO_FAST');
    assert.ok(r); support.validateRoadRoute(r, A, B);
    assert.ok(independentKm([A.lon, A.lat], [r.polyline[1], r.polyline[0]]) < 0.001);
    assert.equal(r.diagnostics.algorithm, 'OSM_TILE_ASTAR');
  });
  await run('oneway direction cannot be silently reversed', () => {
    const r = graph.routeRoadTiles([graph.compileRoadTile(elements)], B, { ...A, label: 'A' }, 'AUTO_FAST');
    assert.equal(r, null);
  });
  await run('no-turn restriction forces a connected detour', () => {
    const restriction = { type: 'relation', id: 201, tags: { type: 'restriction', restriction: 'no_straight_on' }, members: [{ type: 'way', ref: 101, role: 'from' }, { type: 'node', ref: 2, role: 'via' }, { type: 'way', ref: 102, role: 'to' }] };
    const r = graph.routeRoadTiles([graph.compileRoadTile([...elements, restriction])], A, { lat: 40, lon: -104.992, label: 'B' }, 'AUTO_FAST');
    assert.ok(r); assert.ok(Array.from(r.polyline).some((value, i) => i % 4 === 0 && value > 40.003));
  });
  await run('no-U-turn relation does not ban legal continuation on the same way', () => {
    const line = [node(1, -105, 40), node(2, -104.996, 40), node(3, -104.992, 40), way(101, [1, 2, 3]), { type: 'relation', id: 201, tags: { type: 'restriction', restriction: 'no_u_turn' }, members: [{ type: 'way', ref: 101, role: 'from' }, { type: 'node', ref: 2, role: 'via' }, { type: 'way', ref: 101, role: 'to' }] }];
    assert.ok(graph.routeRoadTiles([graph.compileRoadTile(line)], A, B, 'AUTO_FAST'));
  });
  await run('bridges/crossing coordinates do not create nonexistent junctions', () => {
    const crossing = [node(11, -105, 40.01), node(12, -104.992, 40.01), node(13, -104.996, 40.01), node(21, -104.996, 40.006), node(22, -104.996, 40.014), node(23, -104.996, 40.01), way(111, [11, 13, 12]), way(112, [21, 23, 22], { bridge: 'yes', layer: '1' })];
    assert.equal(graph.routeRoadTiles([graph.compileRoadTile(crossing)], { lat: 40.01, lon: -105 }, { lat: 40.014, lon: -104.996, label: 'Upper road' }, 'AUTO_FAST'), null);
  });
  await run('private roads, conditional access, and car-on-footpath are refused', () => {
    for (const tags of [{ access: 'private' }, { 'access:conditional': 'no @ (wet)' }, { highway: 'footway' }]) {
      const tile = graph.compileRoadTile([node(1, -105, 40), node(2, -104.992, 40), way(101, [1, 2], tags)]);
      assert.equal(graph.routeRoadTiles([tile], A, B, 'AUTO_FAST'), null);
    }
  });
  await run('incomplete OSM topology cannot be stored as a complete road tile', () => {
    assert.throws(() => graph.compileRoadTile([node(1, -105, 40), way(101, [1, 2])]), /missing node/);
    assert.throws(() => graph.compileRoadTile([]), /No road ways/);
  });
  await run('shared OSM IDs join separate packs and route offline from persisted packs', async () => {
    const first = graph.compileRoadTile(elements.filter(e => e.type === 'node' || e.id === 101));
    const second = graph.compileRoadTile(elements.filter(e => e.type === 'node' || e.id === 102));
    await graph.storeRoadTile('roads-test:1', [-105.001, 39.999, -104.995, 40.001], first);
    await graph.storeRoadTile('roads-test:2', [-104.997, 39.999, -104.991, 40.001], second);
    const r = await graph.loadLocalRoadRoute(A, B, 'AUTO_FAST', {});
    assert.ok(r); support.validateRoadRoute(r, A, B);
  });
  await run('unsupported objectives/options are not mislabeled as honored', async () => {
    const tile = graph.compileRoadTile(elements);
    assert.throws(() => graph.routeRoadTiles([tile], A, B, 'AUTO_FAST', { objective: 'MOST_EV' }), /EV\/fuel/);
    await assert.rejects(() => online.fetchOnlineOsmRoute(from, to, 'AUTO_FAST', { objective: 'SHORTEST' }), /Fastest only/);
    await assert.rejects(() => online.fetchOnlineOsmRoute(from, to, 'AUTO_FAST', { avoid: { avoidBorders: true } }), /cannot guarantee/);
  });
  await run('provider fallback preserves exclusions; walking uses a real foot endpoint', async () => {
    const originalFetch = globalThis.fetch;
    const urls = [];
    globalThis.fetch = async (url) => {
      urls.push(String(url));
      if (urls.length === 1) return new Response('Unavailable', { status: 503 });
      return Response.json(raw);
    };
    try {
      await online.fetchOnlineOsmRoute(from, to, 'AUTO_FAST', { avoid: { avoidTolls: true, avoidFerries: true }, deferSave: true });
      assert.equal(urls.length, 2);
      for (const url of urls) assert.equal(new URL(url).searchParams.get('exclude'), 'toll,ferry');
      urls.length = 0;
      globalThis.fetch = async url => { urls.push(String(url)); const foot = structuredClone(raw); foot.routes[0].legs[0].steps[0].mode = 'walking'; return Response.json(foot); };
      await online.fetchOnlineOsmRoute(from, to, 'TOPO_TREK', { deferSave: true });
      assert.match(urls[0], /routed-foot/); assert.doesNotMatch(urls[0], /router.project-osrm/);
    } finally { globalThis.fetch = originalFetch; }
  });
  await run('response byte limits and cancellation are enforced before parsing', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response('x'.repeat(500), { headers: { 'content-length': '500' } });
    try { await assert.rejects(() => support.fetchBoundedJson('https://example.test', {}, 32), /memory limit/); }
    finally { globalThis.fetch = originalFetch; }
    const controller = new AbortController(); controller.abort();
    await assert.rejects(() => support.fetchBoundedJson('https://example.test', { signal: controller.signal }), e => e.name === 'AbortError');
  });

  await run('dense-geometry snapping handles long GPS gaps instead of false off-route rerouting', async () => {
    const { snapToRoute, computeNavProgress } = await server.ssrLoadModule('/src/reference/engine/liveNavigator.ts');
    const end = route.pointCount - 1;
    const snap = snapToRoute(route, route.polyline[end * 4], route.polyline[end * 4 + 1], 0);
    assert.ok(snap.crossTrackM < 1);
    assert.ok(snap.segIdx > route.pointCount - 10);
    const far = computeNavProgress(route, to.lat + 1, to.lon, 0, 0);
    assert.equal(far.arrived, false);
  });
  await run('distance-window lookup is correct at starts, interiors, and route ends', () => {
    assert.equal(support.routeDistanceIndex(route.polyline, route.pointCount, -1), 0);
    assert.equal(support.routeDistanceIndex(route.polyline, route.pointCount, route.totalDistanceKm + 1), route.pointCount - 1);
    const i = support.routeDistanceIndex(route.polyline, route.pointCount, route.totalDistanceKm / 2);
    assert.ok(route.polyline[i * 4 + 3] >= route.totalDistanceKm / 2);
    assert.ok(i === 0 || route.polyline[(i - 1) * 4 + 3] < route.totalDistanceKm / 2);
  });
  await run('rate-limited road services receive a real cooldown rather than a retry storm', async () => {
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => { calls++; return new Response('', { status: 429, headers: { 'retry-after': '30' } }); };
    try {
      await assert.rejects(() => support.fetchBoundedJson('https://rate-limit-fixture.test/data'), /HTTP 429/);
      await assert.rejects(() => support.fetchBoundedJson('https://rate-limit-fixture.test/data'), /cooling down/);
      assert.equal(calls, 1);
    } finally { globalThis.fetch = original; }
  });
  await run('unknown lane guidance never generates default three-lane instructions', async () => {
    const { parseLaneGuidance } = await server.ssrLoadModule('/src/reference/components/JunctionViewPanel.tsx');
    assert.deepEqual(parseLaneGuidance(route.maneuvers[0]), []);
    const known = parseLaneGuidance({ ...route.maneuvers[0], turnType: 'RIGHT', turnLanes: 'left|through|right' });
    assert.deepEqual(known.map(lane => lane.active), [false, false, true]);
  });
  await run('routing metadata budget failure leaves no partial record', async () => {
    const added = [];
    try {
      for (let i = 0; i < 6; i++) {
        const key = `budget-test:${i}`;
        if (i === 5) {
          await assert.rejects(() => db.putRoutingRecord({ key, kind: 'roads', bytes: 12 * 1048576, savedAt: Date.now(), data: {} }), /64 MiB/);
          assert.equal(await db.getRoutingRecord(key), null);
        } else { await db.putRoutingRecord({ key, kind: 'roads', bytes: 12 * 1048576, savedAt: Date.now(), data: {} }); added.push(key); }
      }
    } finally { for (const key of added) await db.deleteRoutingRecord(key); }
  });

  await run("JJ's Lab #1 shapes turns and OSM stop signs/signals on local road tiles", () => {
    // Two parallel paths between node 1 and node 4:
    // Upper path (1->2->4) has a stop sign at node 2; lower path (1->3->4) has a traffic signal at node 3
    const labEls = [
      node(1, -105.000, 40.000),
      { ...node(2, -104.996, 40.002), tags: { highway: 'stop' } },
      { ...node(3, -104.996, 39.998), tags: { highway: 'traffic_signals' } },
      node(4, -104.992, 40.000),
      way(301, [1, 2], { name: 'North Stop Ave' }),
      way(302, [2, 4], { name: 'North Exit St' }),
      way(303, [1, 3], { name: 'South Signal Blvd' }),
      way(304, [3, 4], { name: 'South Exit St' }),
    ];
    const tile = graph.compileRoadTile(labEls);
    assert.deepEqual(tile.stopNodes, [2]);
    assert.deepEqual(tile.signalNodes, [3]);
    const stopRoute = graph.routeRoadTiles([tile], { lat: 40.0, lon: -105.0 }, { lat: 40.0, lon: -104.992, label: 'End' }, 'AUTO_FAST', { lab: { maximizeStopSigns: true } });
    assert.ok(stopRoute && stopRoute.analytics.stopSigns >= 1);
    const sigRoute = graph.routeRoadTiles([tile], { lat: 40.0, lon: -105.0 }, { lat: 40.0, lon: -104.992, label: 'End' }, 'AUTO_FAST', { lab: { maximizeStopLights: true } });
    assert.ok(sigRoute && sigRoute.analytics.stopLights >= 1);
  });

  await run('Cruise Support shows TERRAIN ESTIMATE ONLY with no cues on synthetic/estimate elevation, and emits cues on real DEM', async () => {
    const { computeCruiseSupport } = await server.ssrLoadModule('/src/reference/engine/cruiseSupport.ts');
    // 1. Flat 0m route reports UNAVAILABLE honestly
    const flatRes = computeCruiseSupport(route, 0.1, 20, true, 'imperial');
    assert.equal(flatRes.elevationSource, 'UNAVAILABLE');
    assert.match(flatRes.headline, /NO REAL TERRAIN|NO TERRAIN DEM/);
    assert.equal(flatRes.nextPeak, null);
    assert.equal(flatRes.nextValley, null);
    // 2. Wavy hills with HYPSOMETRIC_MODEL MUST NOT emit fake Peak/Valley coast cues!
    const hillPoly = new Float32Array(25 * 4);
    for (let i = 0; i < 25; i++) {
      const dKm = i * 0.15;
      const ele = 1500 + Math.sin((i / 24) * Math.PI * 2) * 55;
      hillPoly.set([40 + i * 0.001, -105, ele, dKm], i * 4);
    }
    const estRoute = {
      ...route,
      polyline: hillPoly,
      pointCount: 25,
      totalDistanceKm: 24 * 0.15,
      diagnostics: { ...route.diagnostics, elevationSource: 'HYPSOMETRIC_MODEL', elevationComplete: false },
    };
    const estRes = computeCruiseSupport(estRoute, 0.88, 22, true, 'imperial');
    assert.equal(estRes.elevationSource, 'HYPSOMETRIC_MODEL');
    assert.equal(estRes.headline, 'TERRAIN ESTIMATE ONLY');
    assert.equal(estRes.phase, 'STEADY');
    assert.equal(estRes.nextPeak, null);
    assert.equal(estRes.nextValley, null);
    // 3. Same hill with REAL DEM (TERRARIUM_DEM / COPERNICUS_DEM_90M / SRTM_HGT) emits Peak Coast & 16-pt sparkline
    const realRoute = {
      ...estRoute,
      diagnostics: { ...route.diagnostics, elevationSource: 'TERRARIUM_DEM', elevationComplete: true },
    };
    const peakRes = computeCruiseSupport(realRoute, 0.88, 22, true, 'imperial');
    assert.equal(peakRes.elevationSource, 'TERRARIUM_DEM');
    assert.ok(peakRes.phase === 'CRUISE_NOW_PEAK' || peakRes.phase === 'APPROACHING_PEAK');
    assert.ok(peakRes.nextPeak !== null);
    assert.equal(peakRes.gradeSpark.length, 16);
  });

  await run('Rural offline requests route on the signed NA network; hidden hub jumps stay rejected far from any signed road; address parser handles NA street addresses', async () => {
    const geocoder = await server.ssrLoadModule('/src/reference/engine/geocoder.ts');
    const parsed = geocoder.parseAddressInput('1600 Pennsylvania Ave, Washington, DC 20500');
    assert.ok(parsed && parsed.houseNumber === '1600' && parsed.state === 'DC' && parsed.zip === '20500');
    // 1. Rural eastern Colorado (near US-34 / US-385, >100 km from any legacy hub) now resolves fully
    //    offline on the continent-wide signed-road network and passes the whole preparation gate.
    let memory = null;
    const rural = await preparation.prepareRoadRoute({
      from: { lat: 40.35, lon: -102.50, headingDeg: 0 },
      to: { lat: 39.7392, lon: -104.9903, label: 'Denver' },
      profile: 'AUTO_FAST',
      onlineAllowed: false,
      allowOfflineBackbone: true,
    }, { loadRoute: async () => memory, localRoute: async () => null, saveRoute: async (_key, value) => { memory = structuredClone(value); }, enrichElevation: async rt => rt });
    // 26.19: the offline tier is the hybrid router; a rural origin with no sector returns the plain NA route,
    // and a stitched route must still be ≥ 99.5% on real road geometry with ≤ 300 m of disclosed junction links.
    assert.ok(['NA_ROADNET_ASTAR', 'HYBRID_STREET_HWY'].includes(rural.diagnostics.algorithm), rural.diagnostics.algorithm);
    assert.ok(rural.diagnostics.roadFollowPct >= 99.5, `roadFollowPct ${rural.diagnostics.roadFollowPct}`);
    assert.ok((rural.diagnostics.offRoadConnectorKm ?? 0) <= 0.3, `connector ${rural.diagnostics.offRoadConnectorKm} km`);
    assert.ok(rural.totalDistanceKm > 180 && rural.totalDistanceKm < 320, `distance ${rural.totalDistanceKm}`);
    assert.ok(rural.maneuvers.every(m => m.roadName && !/unnamed|not recorded/i.test(m.roadName)));
    assert.ok(rural.maneuvers.some(m => /^(US-34|US-385|I-76|I-70|US-6)$/.test(m.roadName)), rural.maneuvers.map(m => m.roadName).join(','));
    assert.ok((rural.diagnostics.startSnapM ?? 0) <= 12000 && (rural.diagnostics.endSnapM ?? 0) <= 12000);
    // 2. A point on Alaska's North Slope wilderness (>150 km from the Dalton Hwy) is still refused:
    //    no connector is invented and the failure names the coverage gap.
    await assert.rejects(
      () => preparation.prepareRoadRoute({
        from: { lat: 69.0, lon: -155.0, headingDeg: 0 },
        to: { lat: 64.8378, lon: -147.7164, label: 'Fairbanks' },
        profile: 'AUTO_FAST',
        onlineAllowed: false,
        allowOfflineBackbone: true,
      }, { loadRoute: async () => null, localRoute: async () => null }),
      /No signed road within|Hidden hub jumps are disabled|coverage is missing/
    );
    // 3. Offline gazetteer: any NA city/town resolves without network.
    const hits = geocoder.searchOfflinePlaces('Monterrey');
    assert.ok(hits.some(h => /^Monterrey, Nuevo Le/i.test(h.name)), hits.map(h => h.name).join(' | '));
  });

  await run("JJ's Lab avoids only roads within 250 m of real incidents, supports Hug Inside Lane, and never invents unnamed sector roads", async () => {
    const secMod = await server.ssrLoadModule('/src/reference/engine/advosmSectorEngine.ts');
    const otaMod = await server.ssrLoadModule('/src/reference/engine/otaMapSync.ts');
    // Build a synthetic two-path grid with an unnamed way (OSM id 999888) and a 90-degree turn
    const enc = otaMod.compileOsmElementsOnDevice([
      { type: 'node', id: 1, lat: 40.0000, lon: -105.0000 },
      { type: 'node', id: 2, lat: 40.0060, lon: -105.0000 },
      { type: 'node', id: 3, lat: 40.0060, lon: -104.9900 },
      { type: 'node', id: 4, lat: 39.9970, lon: -104.9890 },
      { type: 'way', id: 999888, nodes: [1, 2, 3], tags: { highway: 'primary', lanes: '2' } }, // shorter/faster intentionally unnamed arterial
      { type: 'way', id: 999889, nodes: [1, 4, 3], tags: { highway: 'residential', name: 'Detour Blvd', lanes: '2' } },
    ], 'test_unnamed_traffic', 'Test Sector', 'Test');
    const dec = secMod.decodeAdvOsmSector(enc, true);
    const noIncRoute = secMod.computeSectorStreetRoute(dec, { lat: 40.0, lon: -105.0 }, { lat: 40.006, lon: -104.990, label: 'End' }, 'AUTO_FAST', { avoidTraffic: true, hugInsideLane: true }, { liveTraffic: [] });
    assert.ok(noIncRoute);
    assert.match(noIncRoute.maneuvers[0].roadName, /OSM 999888.*name not recorded/);
    assert.equal(noIncRoute.analytics.trafficSegmentsAvoided, 0);
    assert.equal(noIncRoute.analytics.trafficMinutesSaved, 0);
    assert.match(noIncRoute.analytics.trafficNotice, /No current DOT road incidents loaded/);
    assert.ok(noIncRoute.analytics.insideLaneSavedM > 0);
    // Now place a REAL incident within 250 m of way 999888's midpoint/corner (at 40.0060, -105.0000, >650m from Detour Blvd) -> must divert onto Detour Blvd!
    const withIncRoute = secMod.computeSectorStreetRoute(dec, { lat: 40.0, lon: -105.0 }, { lat: 40.006, lon: -104.990, label: 'End' }, 'AUTO_FAST', { avoidTraffic: true }, {
      liveTraffic: [{ id: 'inc-1', title: 'Lane Blocked', severity: 'HIGH', routeName: 'North', lat: 40.0060, lon: -105.0000, delayMin: 6, source: 'CALTRANS' }],
    });
    assert.ok(withIncRoute);
    assert.ok(withIncRoute.maneuvers.some(m => m.roadName.includes('Detour Blvd')));
    assert.ok(withIncRoute.analytics.trafficSegmentsAvoided >= 1);
  });

  await run("JJ's Lab #2 Eco-Glide computes curvature radius and lift-and-coast ahead of sharp turn", async () => {
    const { computeEcoGlideAdvisory } = await server.ssrLoadModule('/src/reference/engine/liveNavigator.ts');
    const bendPoly = new Float32Array([
      40.0000, -105.0000, 1600, 0.00,
      40.0010, -105.0000, 1600, 0.11,
      40.0010, -104.9988, 1600, 0.21,
    ]);
    const bendRoute = { ...route, polyline: bendPoly, pointCount: 3, totalDistanceKm: 0.21 };
    const fakeProg = {
      alongKm: 0.03,
      remainingKm: 0.18,
      crossTrackM: 2,
      corridorM: 48,
      offRoute: false,
      segIdx: 0,
      nextManeuver: { ...route.maneuvers[0], turnType: 'RIGHT', cumulativeDistanceKm: 0.11, speedLimitKmh: 65 },
      distToNextKm: 0.08,
      etaMin: 1,
      arrived: false,
      bearingToNextDeg: 0,
    };
    const adv = computeEcoGlideAdvisory(fakeProg, 22, 0.35, bendRoute, 'imperial');
    assert.equal(adv.active, true);
    assert.equal(adv.coastNow, true);
    assert.ok(adv.measuredCurveRadiusM >= 14 && adv.measuredCurveRadiusM <= 240);
    assert.match(adv.label, /Lift & Coast/);
  });

  await run('Expanded 264-hub / 510-corridor NA backbone + 499 Terrarium elevation profiles + 44 city grids have zero unnamed roads & cover all primary Interstates', async () => {
    const data = await server.ssrLoadModule('/src/reference/data/advosmContinentalData.ts');
    const geom = await server.ssrLoadModule('/src/reference/data/geo/corridorGeometries.generated.ts');
    const elev = await server.ssrLoadModule('/src/reference/data/geo/corridorElevations.generated.ts');
    const cities = await server.ssrLoadModule('/src/reference/data/geo/cityMainStreets.generated.ts');
    assert.ok(data.ADVOSM_NODES.length >= 264);
    assert.ok(data.ADVOSM_EDGES.length >= 510);
    assert.ok(cities.CITY_SECTOR_INDEX.length >= 44);
    for (const e of data.ADVOSM_EDGES) {
      assert.ok(e.roadName && e.roadName.trim().length > 2 && !/unnamed/i.test(e.roadName), `Bad roadName on edge ${e.id}`);
      assert.ok(geom.CORRIDOR_GEOMETRIES[e.id], `Missing geometry for edge ${e.id}`);
      if (!e.isFerry) {
        assert.ok(elev.CORRIDOR_ELEVATIONS[e.id], `Missing real elevation profile for land edge ${e.id}`);
      }
    }
    const allNames = data.ADVOSM_EDGES.map((e) => e.roadName).join(' | ');
    for (const iNum of [14, 41, 73, 83, 99]) {
      assert.match(allNames, new RegExp(`\\bI-${iNum}\\b`), `Missing primary Interstate I-${iNum}`);
    }
    // Verify offline NYC -> LA backbone routing succeeds through prepareRoadRoute when allowOfflineBackbone is enabled
    const nyc = { lat: 40.7128, lon: -74.006, headingDeg: 270 };
    const la = { lat: 34.0522, lon: -118.2437, label: 'Los Angeles' };
    const offNycLa = await preparation.prepareRoadRoute({
      from: nyc, to: la, profile: 'AUTO_FAST', onlineAllowed: false, allowOfflineBackbone: true,
    });
    assert.ok(offNycLa.totalDistanceKm > 4000 && offNycLa.diagnostics.roadFollowPct === 100);
  });

  await run('10 seeds x 10 synthetic 500+ mile cases preserve full geometry and preparation contracts', async () => {
    let tested = 0;
    for (const seed of [7, 19, 42, 101, 777, 1337, 2026, 9001, 31415, 271828]) {
      let state = seed;
      const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
      for (let i = 0; i < 10; i++) {
        const west = -124 + random() * 7, east = -82 + random() * 12, lat = 30 + random() * 17;
        const points = Array.from({ length: 1001 }, (_, j) => [west + (east - west) * j / 1000, lat + Math.sin(j / 1000 * Math.PI * 4) * 0.2]);
        assert.ok(independentKm(points[0], points.at(-1)) > 804.672);
        const origin = { ...point(points[0]), headingDeg: 90 }, destination = { ...point(points.at(-1)), label: `Synthetic ${seed}/${i}` };
        const parsed = online.parseOsrmRoadRoute(fixture(points), origin, destination, 'AUTO_FAST');
        const prepared = await preparation.prepareRoadRoute({ from: origin, to: destination, profile: 'AUTO_FAST', onlineAllowed: true }, { fetchRoute: async () => parsed });
        assert.equal(prepared.pointCount, 1001); assert.equal(prepared.diagnostics.prepared.geometry, 'FULL');
        support.validateRoadRoute(prepared, origin, destination);
        const key = support.routingKey(origin, destination, 'AUTO_FAST', { objective: 'FASTEST' });
        const offline = await preparation.prepareRoadRoute({ from: origin, to: destination, profile: 'AUTO_FAST', onlineAllowed: false }, { fetchRoute: async () => { throw new Error('Offline route contacted the network'); } });
        assert.equal(offline.pointCount, prepared.pointCount);
        await db.deleteRoutingRecord(key); tested++;
      }
    }
    assert.equal(tested, 100);
  });
} finally {
  await server.close();
}
console.log(`\nRoad-routing regression groups: ${passed} passed, ${failures} failed. Synthetic cases are NOT real-map coverage verification.`);
if (failures) process.exitCode = 1;