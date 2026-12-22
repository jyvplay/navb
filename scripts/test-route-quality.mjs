#!/usr/bin/env node
/** Single routing and transport regression suite: all state bytes, old-save compatibility,
 * endpoint/policy invariants, real OSM corridors, bounded seam search, and measured bytes/km. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { decodePrsChunk, computePrisecRoute, corridorStates, loadPrsCorridor, normalizePrsName } from '../src/reference/engine/prisecGraph.ts';
import { inflatePrsPayload } from '../src/reference/engine/prisecCodec.ts';
import { decodeTigerCounty } from '../src/reference/engine/tigerStreets.ts';
import { OFFLINE_CORRIDORS } from '../src/reference/data/offlineCorridors.ts';
import { computeCorridorFromGraphs, decodeSignedRoadGraph, joinedShardCandidates, localStreetGraph, routeJoinedSignedNetworks } from '../src/reference/engine/geofabrikGraph.ts';
import { readShardSync } from '../src/lib/shardContainer.ts';
import { computeNaRoadRoute, getNaGraph, naEdgeType, naHaversineKm, naSearch } from '../src/reference/engine/naRoadGraph.ts';
import { validateRoadRoute, isGuidableRoute } from '../src/reference/engine/routingSupport.ts';
import { NA_ROADNET_META } from '../src/reference/data/geo/naRoadNetwork.generated.ts';
import { NORTH_AMERICA_ROAD_KM } from '../src/db/roadInventory.ts';
import { smoothDisplayPolyline, needsDisplaySmoothing } from '../src/reference/engine/routeSmoothing.ts';

const out = [];
const pass = (n, d) => out.push(`PASS ${n}${d ? ' — ' + d : ''}`);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const M = 111320;

// ---- 1. PRS1 parity + index verification -------------------------------------------
const idx = JSON.parse(fs.readFileSync('public/prisec/index.json', 'utf8'));
assert.equal(idx.states.length, 52, 'expected 52 PRS1 state entries');
let totalBytes = 0, totalKm = 0, totalEdges = 0;
const decoded = new Map();
const repack = JSON.parse(fs.readFileSync('docs/prisec-compression-receipt.json', 'utf8'));
const rawHashes = new Map(repack.receipts.map(s => [s.state, s.decodedSha256]));
for (const s of idx.states) {
  const buf = fs.readFileSync('public' + s.file);
  assert.equal(buf.length, s.bytes, `${s.state} size`);
  assert.equal(sha(buf), s.sha256, `${s.state} sha256`);
  const canonical = inflatePrsPayload(buf, s.transportBytes ?? s.rawBytes);
  assert.equal(canonical.length, s.rawBytes);
  assert.equal(sha(canonical), rawHashes.get(s.state), `${s.state} exact pre-repack PRS1 bytes`);
  assert.throws(() => inflatePrsPayload(buf, (s.transportBytes ?? s.rawBytes) - 1), /length mismatch/);
  const st = decodePrsChunk(buf, s.transportBytes ?? s.rawBytes);
  assert.equal(st.st, s.state);
  assert.equal(st.a.length, s.edges, `${s.state} edges`);
  assert.equal(st.nodes.length / 2, s.nodes, `${s.state} nodes`);
  totalBytes += s.bytes; totalKm += s.km; totalEdges += s.edges;
  decoded.set(s.state, st);
}
assert.equal(totalBytes, idx.totals.bytes);
assert.equal(repack.after, totalBytes);
pass('1. 52 PRZ2 files match exact pre-repack PRS1 SHA-256', `52 states · ${totalEdges.toLocaleString()} edges · ${totalKm.toLocaleString()} km · ${(totalBytes / 1048576).toFixed(1)} MiB`);
assert.equal(zlib.inflateRawSync(fs.readFileSync('public' + idx.states[0].file)).toString('ascii', 0, 4), 'PRZ2');

// ---- 2. Name normalization ------------------------------------------------------------
assert.deepEqual(normalizePrsName('Interstate 71', 'OH'), { display: 'I-71', shield: 'I-71' });
assert.deepEqual(normalizePrsName('US Hwy 20 Alt', 'OH'), { display: 'US-20 Alt', shield: 'US-20' });
assert.deepEqual(normalizePrsName('State Rte 4 Byp', 'OH'), { display: 'OH-4 Byp', shield: 'OH-4' });
pass('2. Census name → shield normalization');

// ---- 3. Real routes -------------------------------------------------------------------
const OH = { lat: 39.9612, lon: -82.9988 };   // Columbus downtown
const IND = { lat: 39.7684, lon: -86.1581 };  // Indianapolis downtown
const want = corridorStates(idx.states, OH, IND).map((s) => s.state);
assert.ok(want.includes('OH') && want.includes('IN'), `corridor must include OH+IN, got ${want}`);
const loaded = { states: want.map((st) => decoded.get(st)), bytes: want.reduce((t, st) => t + idx.states.find((x) => x.state === st).bytes, 0) };
const req = (avoid) => ({ from: OH, to: { ...IND, label: 'Indianapolis, IN' }, profile: 'AUTO_FAST', options: { avoid, maxSnapKm: 12 }, loaded });
// Exercise the real offline loader with only two selected states in the same saved-cache
// keys as the library. Network is explicitly forbidden, and every body is re-hashed.
{
  const previousCaches = globalThis.caches;
  const saved = new Map(idx.states.filter(s => ['OH', 'IN'].includes(s.state)).map(s => [`${s.file}?sha256=${s.sha256}`, fs.readFileSync('public' + s.file)]));
  // Simulate a cache created by the pre-upgrade writer, with a deterministic PRS1
  // compression of the same decoded bytes. Current catalog lists its legacy key.
  const inEntry = idx.states.find(s => s.state === 'IN');
  const rawIn = inflatePrsPayload(fs.readFileSync('public' + inEntry.file), inEntry.transportBytes);
  const legacy = zlib.deflateRawSync(rawIn);
  const legacySha = sha(legacy), legacyFile = `/prisec/IN.${legacySha.slice(0, 12)}.prs.bin`;
  const upgraded = { ...idx, states: idx.states.map(s => s.state === 'IN' ? { ...s, previous: { file: legacyFile, bytes: legacy.length, sha256: legacySha } } : s) };
  saved.delete(`${inEntry.file}?sha256=${inEntry.sha256}`);
  saved.set(`${legacyFile}?sha256=${legacySha}`, legacy);
  let graphFetches = 0;
  globalThis.caches = { open: async (name) => {
    assert.equal(name, 'watchnav-explicit-maps-v1');
    return { match: async (url) => saved.has(url) ? new Response(saved.get(url)) : undefined };
  } };
  try {
    const noNetwork = async (url) => {
      if (url === '/prisec/index.json') return Response.json(upgraded);
      graphFetches++; throw new Error('network must not be used for offline state files');
    };
    const offline = await loadPrsCorridor(OH, IND, noNetwork, 26, 26 * 1048576, true);
    assert.deepEqual(offline.states.map(s => s.st).sort(), ['IN', 'OH']);
    assert.equal(graphFetches, 0);
    const route = await computePrisecRoute({ ...req({}), loaded: offline });
    assert.equal(route.ok, true, 'saved-state graph can be routed without network');
    const corruptKey = [...saved.keys()][0];
    saved.set(corruptKey, Buffer.alloc(saved.get(corruptKey).length, 7));
    await assert.rejects(loadPrsCorridor(OH, IND, noNetwork, 26, 26 * 1048576, true), /checksum failed/);
    pass('3. saved state chunks read offline using SHA-qualified keys', 'current PRZ2 + saved legacy PRS1 routed; corrupted bytes rejected');
  } finally {
    if (previousCaches === undefined) delete globalThis.caches; else globalThis.caches = previousCaches;
  }
}

function checkRoute(r, label, allowed) {
  assert.equal(r.ok, true, `${label}: ${r.ok ? '' : r.message}`);
  const rt = r.route;
  assert.equal(rt.diagnostics.algorithm, 'PRISEC_ASTAR');
  assert.equal(rt.diagnostics.guidanceLevel, 'PREVIEW', 'Census lacks legal-turn and access data');
  assert.ok(rt.maneuvers.every(m => m.speedLimitKmh === undefined), 'class speed must not be a posted speed limit');
  assert.ok(rt.pointCount >= 2 && rt.polyline.length === rt.pointCount * 4);
  let prevKm = -Infinity;
  for (let i = 0; i < rt.pointCount; i++) {
    const la = rt.polyline[i * 4], lo = rt.polyline[i * 4 + 1], km = rt.polyline[i * 4 + 3];
    assert.ok(Number.isFinite(la) && Number.isFinite(lo) && km >= prevKm, `${label} vertex ${i}`);
    prevKm = km;
  }
  assert.ok(Math.abs(prevKm - rt.totalDistanceKm) < Math.max(0.05, rt.totalDistanceKm * 0.02), `${label} km/total match`);
  assert.ok(rt.maneuvers.length >= 2 && rt.maneuvers[0].turnType === 'START' && rt.maneuvers.at(-1).turnType === 'ARRIVE');
  // Endpoint honesty: route ends within the disclosed snap of the request.
  const d0 = Math.hypot((rt.polyline[0] - OH.lat) * M, (rt.polyline[1] - OH.lon) * M * Math.cos(OH.lat * Math.PI / 180));
  assert.ok(d0 <= rt.diagnostics.startSnapM + 5, `${label} origin snap`);
  return rt;
}
const rAll = checkRoute(await computePrisecRoute(req({})), 'all-roads', null);
assert.ok(rAll.totalDistanceKm > 240 && rAll.totalDistanceKm < 330, `Columbus→Indy plausible (I-70 ≈ 283 km), got ${rAll.totalDistanceKm}`);
assert.ok(rAll.crossedRegions.length >= 1, 'crossed regions recorded');
pass('3a. Columbus OH → Indianapolis IN', `${rAll.totalDistanceKm} km · ${rAll.pointCount} pts · ${rAll.maneuvers.length} maneuvers · cross-state join proven`);

const rNoI = checkRoute(await computePrisecRoute(req({ avoidInterstates: true })), 'noInterstate', null);
assert.ok(!rNoI.maneuvers.some((m) => m.roadClass === 'A'), 'noInterstate uses no class-A leg');
pass('3b. noInterstate policy', `${rNoI.totalDistanceKm} km · 0 km Interstate`);

// avoidHighways cannot be inferred from RTTYP: US and state routes can also be freeways.
const rNoINoS = await computePrisecRoute(req({ avoidInterstates: true, avoidHighways: true }));
assert.equal(rNoINoS.ok, false);
assert.equal(rNoINoS.reason, 'POLICY_UNSUPPORTED');
pass('3c. freeway avoidance refused honestly', rNoINoS.message);
const rState = await computePrisecRoute(req({ stateRoutesOnly: true }));
if (rState.ok) {
  assert.ok(rState.route.maneuvers.every((m) => m.roadClass === 'C' || m.turnType === 'ARRIVE'), 'state-only legs');
  pass('3d. stateRoutesOnly', `${rState.route.totalDistanceKm} km · state routes only`);
} else {
  pass('3d. stateRoutesOnly', `honest failure: ${rState.message}`);
}
const rLocal = await computePrisecRoute(req({ localRoadsOnly: true }));
assert.equal(rLocal.ok, false);
assert.equal(rLocal.reason, 'POLICY_UNSUPPORTED', 'county/other does not prove local-only');
pass('3e. local-only refusal', rLocal.message);
const sameNode = await computePrisecRoute({ ...req({}), to: { ...OH, label: 'same' } });
assert.equal(sameNode.ok, false, 'coincident endpoints must not crash or invent a route');
assert.equal(sameNode.reason, 'DISCONNECTED');
// Policy the layer cannot honor must refuse, not silently ignore.
const rToll = await computePrisecRoute(req({ avoidTolls: true }));
assert.equal(rToll.ok, false); assert.equal(rToll.reason, 'POLICY_UNSUPPORTED');
pass('3f. toll avoidance refused honestly (no toll flags in Census layer)');
// Short in-state hop still works on one state file.
const rShort = await computePrisecRoute({ from: { lat: 39.7557, lon: -105.2207 }, to: { lat: 39.7392, lon: -104.9903, label: 'Denver, CO' }, profile: 'AUTO_FAST', options: { maxSnapKm: 12 }, loaded: { states: [decoded.get('CO')], bytes: 0 } });
assert.equal(rShort.ok, true, `Golden→Denver: ${rShort.ok ? '' : rShort.message}`);
pass('3g. Golden CO → Denver CO in-state', `${rShort.route.totalDistanceKm} km`);

// ---- 4. Smoothing ---------------------------------------------------------------------
const fake = { kind: 'GRAPH', pointCount: 5, polyline: new Float32Array(20), maneuvers: [], diagnostics: { algorithm: 'NA_ROADNET_ASTAR' } };
assert.equal(needsDisplaySmoothing(fake), true);
assert.equal(needsDisplaySmoothing({ ...fake, diagnostics: { algorithm: 'OSM_TILE_ASTAR' } }), false);
assert.equal(needsDisplaySmoothing({ ...fake, kind: 'DIRECT' }), false);
pass('4a. smoothing gated to generalized GRAPH routes only');
// Synthetic 11 m-quantized curve: straight east-west line with alternating ±8 m kinks every 30 m,
// plus a real 90° turn at a maneuver km. 1° lon ≈ 85 km at 40°N → 30 m ≈ 0.000353°.
const base = [];
const stepLon = 30 / (M * Math.cos(40 * Math.PI / 180));
for (let i = 0; i <= 20; i++) base.push([40 + (i % 2 ? 8 : -8) / M, -105 + i * stepLon]);
// Real turn north at the end (maneuver).
for (let i = 1; i <= 6; i++) base.push([40 + (i * 30) / M, -105 + 20 * stepLon]);
const kmOf = (i) => i * 0.03;
const poly = new Float32Array(base.length * 4);
base.forEach((p, i) => { poly[i * 4] = p[0]; poly[i * 4 + 1] = p[1]; poly[i * 4 + 2] = 0; poly[i * 4 + 3] = kmOf(i); });
const manKm = kmOf(20);
const sm = smoothDisplayPolyline(poly, base.length, [manKm]);
const headChange = (pl, n) => {
  let mx = 0;
  for (let i = 1; i < n - 1; i++) {
    const b1 = Math.atan2((pl[i * 4 + 1] - pl[(i - 1) * 4 + 1]) * Math.cos(40 * Math.PI / 180), pl[i * 4] - pl[(i - 1) * 4]);
    const b2 = Math.atan2((pl[(i + 1) * 4 + 1] - pl[i * 4 + 1]) * Math.cos(40 * Math.PI / 180), pl[(i + 1) * 4] - pl[i * 4]);
    let d = Math.abs(b2 - b1); if (d > Math.PI) d = 2 * Math.PI - d; mx = Math.max(mx, d);
  }
  return mx;
};
// Kink amplitude: max heading change away from the maneuver window must shrink.
const win = (pl, n) => {
  const idxs = [];
  for (let i = 1; i < n - 1; i++) { const km = pl[i * 4 + 3]; if (Math.abs(km - manKm) > 0.12) idxs.push(i); }
  let mx = 0;
  for (const i of idxs) {
    const b1 = Math.atan2((pl[i * 4 + 1] - pl[(i - 1) * 4 + 1]) * Math.cos(40 * Math.PI / 180), pl[i * 4] - pl[(i - 1) * 4]);
    const b2 = Math.atan2((pl[(i + 1) * 4 + 1] - pl[i * 4 + 1]) * Math.cos(40 * Math.PI / 180), pl[(i + 1) * 4] - pl[i * 4]);
    let d = Math.abs(b2 - b1); if (d > Math.PI) d = 2 * Math.PI - d; mx = Math.max(mx, d);
  }
  return mx;
};
assert.ok(win(sm.polyline, sm.pointCount) < win(poly, base.length) * 0.75, `kinks reduced ${win(poly, base.length).toFixed(2)} → ${win(sm.polyline, sm.pointCount).toFixed(2)} rad`);
// Every smoothed point within 14 m of the original segments; km monotonic; endpoints + maneuver exact.
const segDist = (la, lo) => {
  let best = Infinity;
  for (let i = 1; i < base.length; i++) {
    const ax = (base[i - 1][1]) * M * Math.cos(40 * Math.PI / 180), ay = base[i - 1][0] * M;
    const bx = base[i][1] * M * Math.cos(40 * Math.PI / 180), by = base[i][0] * M;
    const px = lo * M * Math.cos(40 * Math.PI / 180), py = la * M;
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2));
    best = Math.min(best, Math.hypot(px - ax - t * dx, py - ay - t * dy));
  }
  return best;
};
let pk = -Infinity;
for (let i = 0; i < sm.pointCount; i++) {
  assert.ok(segDist(sm.polyline[i * 4], sm.polyline[i * 4 + 1]) <= 14.01, `point ${i} on corridor`);
  assert.ok(sm.polyline[i * 4 + 3] >= pk, 'km monotonic'); pk = sm.polyline[i * 4 + 3];
}
assert.equal(sm.polyline[0], poly[0]); assert.equal(sm.polyline[1], poly[1]);
assert.equal(sm.polyline[(sm.pointCount - 1) * 4], poly[(base.length - 1) * 4]);
assert.ok(sm.report.maxCornerCutM <= 14, `max cut ${sm.report.maxCornerCutM} m`);
pass('4b. smoothing', `kinks ${(win(poly, base.length) * 57.3).toFixed(0)}° → ${(win(sm.polyline, sm.pointCount) * 57.3).toFixed(0)}° max · max cut ${sm.report.maxCornerCutM} m · ${sm.report.lockedManeuvers} locked · endpoints exact`);

// ---- 5. Real local corridors and a bounded multi-shard engine --------------------------------
const routingCatalog = JSON.parse(fs.readFileSync('public/routing/index.json', 'utf8')).regions;
const auditedCorridors = [];
for (const plan of OFFLINE_CORRIDORS) {
  const rows = plan.shards.map(id => routingCatalog.find(r => r.id === id));
  assert.ok(rows.every(r => r?.installed), plan.id);
  const graphs = rows.map(row => {
    const packed = readShardSync('data/neighborhoods', row.id).payloads.graph;
    assert.equal(sha(packed), row.sha256);
    return decodeSignedRoadGraph(packed);
  });
  const routed = await computeCorridorFromGraphs(plan, graphs, rows);
  assert.ok(routed);
  validateRoadRoute(routed, plan.from, plan.to, 105);
  assert.deepEqual(routed.diagnostics.sourceShards, plan.shards);
  assert.equal(routed.diagnostics.algorithm, 'WNG_EDGE_ASTAR');
  assert.equal(isGuidableRoute(routed), plan.localOnly, 'port stays planning-only');
  const path = await routeJoinedSignedNetworks(plan.localOnly ? graphs.map(localStreetGraph) : graphs, plan.from, plan.to, undefined, 100);
  assert.ok(path && path.wayIds.every(id => id > 0), 'no artificial ways');
  if (plan.localOnly) for (const id of path.wayIds) {
    assert.ok(graphs.some(g => g.wayId.some((way, i) => way === id && !g.strings[g.refIdx[i]]?.trim() && /^(residential|living_street|unclassified)$/.test(g.classes[g.cls[i]]))), `local road class: ${id}`);
  }
  auditedCorridors.push({ id: plan.id, km: +routed.totalDistanceKm.toFixed(3), guidance: routed.diagnostics.guidanceLevel, policy: plan.localOnly ? 'local-only' : 'mapped-approach', shards: plan.shards });
}
// Four disjoint source slices with only one overlapping directed approach at each handoff.
const four = Array.from({length:4}, (_,i) => {
  const first=i*2, lat=new Float64Array(4).fill(40), lon=Float64Array.from({length:4},(_,j)=> -105+(first+j)*0.001);
  return { version:5, region:`fixture-${i}`, shapePoints:0, nodes:4, edges:3,
    bbox:[40,lon[0],40,lon[3]], lat, lon, from:Uint32Array.of(0,1,2), to:Uint32Array.of(1,2,3),
    distM:new Float64Array(3).fill(86), speedKph:new Uint8Array(3).fill(30), flags:new Uint8Array(3).fill(1),
    cls:new Uint8Array(3), nameIdx:new Uint32Array(3), refIdx:new Uint32Array(3), wayId:Float64Array.of(100+first,101+first,102+first),
    classes:['residential'],strings:[''], adjStart:Uint32Array.of(0,1,2,3,3), adjArc:Uint32Array.of(0,2,4) };
});
const first={lat:40,lon:four[0].lon[0]}, last={lat:40,lon:four[3].lon[3]};
const candidates=four.map(q=>({id:q.region,bytes:100,rawBytes:200,bbox:q.bbox,nodes:q.nodes,edges:q.edges}));
assert.equal(joinedShardCandidates(candidates,first,last)[0]?.length,4);
const joined=await routeJoinedSignedNetworks(four, first,last);
assert.deepEqual(joined?.joinedRegions, four.map(v=>v.region));
assert.deepEqual(joined?.wayIds, Array.from({ length: 9 }, (_, i) => 100+i));
assert.equal(await routeJoinedSignedNetworks(four.slice().reverse(),last,first),null,'no reverse-only edge invented');
pass('5. real saved-corridor routes and four-shard search', `${auditedCorridors.map(v => `${v.id} ${v.km} km ${v.guidance}`).join('; ')}`);

// Find a stable adjacent-edge fixture on the current overview. This specifically exercises
// a route with one shared junction but zero intervening A* edges (previously rendered as one edge).
const g = getNaGraph();
let twoPieces = null;
const at = (a,b) => ({ lat: (g.nodeXY[2*a]*0.58+g.nodeXY[2*b]*0.42)/1e5, lon: (g.nodeXY[2*a+1]*0.58+g.nodeXY[2*b+1]*0.42)/1e5 });
for (let n=0; n<g.nodeCount && !twoPieces; n++) {
  if (g.comp[n] !== g.mainComp) continue;
  for (let i=g.csrStart[n]; i<g.csrStart[n+1]-1 && !twoPieces; i++) {
    const a=g.csrEdge[i], b=g.csrEdge[i+1];
    if (g.eGn[a] || g.eGn[b] || g.eLen[a]<10 || g.eLen[b]<10 || g.eLen[a]>100 || g.eLen[b]>100 || [a,b].some(e=>g.eFlags[e]&128 || !['Primary','Secondary','Other Paved'].includes(naEdgeType(g,e)))) continue;
    const u = g.eFrom[a] === n ? g.eTo[a] : g.eFrom[a], v = g.eFrom[b] === n ? g.eTo[b] : g.eFrom[b];
    if (u === v || n === u || n === v) continue;
    const from=at(n,u), to=at(n,v);
    const result=computeNaRoadRoute({from,to,profile:'AUTO_FAST',options:{maxSnapKm:0.02}});
    if (!result.ok || result.originSnap.edge !== a || result.destSnap.edge !== b) continue;
    const path=naSearch(result.originSnap,result.destSnap,'AUTO_FAST',{});
    if (path?.nodes.length !== 1 || path.edges.length !== 0) continue;
    validateRoadRoute(result.route,from,to,10); twoPieces=result.route.pointCount;
  }
}
assert.ok(twoPieces >= 3);
pass('6. overview shared-junction partial legs retain both endpoints', `${twoPieces} vertices`);

// ---- 7. Density evidence, not a continental-size predictor -----------------------------------
const naModuleBytes = fs.statSync('src/reference/data/geo/naRoadNetwork.generated.ts').size;
const tigerIndex = JSON.parse(fs.readFileSync('public/tiger/index.json','utf8')).counties;
const countySamples = ['36061','17031','53033','50019','04023','13103'].map(fips => {
  const row = tigerIndex.find(c => c.fips === fips && c.installed);
  assert.ok(row, fips);
  const packed = fs.readFileSync('public'+row.file);
  assert.equal(sha(packed), row.sha256);
  const data = decodeTigerCounty(packed, row);
  let km = 0;
  for(let r=0;r<data.roads;r++) for(let i=data.partStart[r]+1;i<data.partStart[r+1];i++) {
    const pts=data.coords, a=i*2; km+=naHaversineKm(pts[a-2]/1e6,pts[a-1]/1e6,pts[a]/1e6,pts[a+1]/1e6);
  }
  return { fips, county: row.county, bytes: packed.length, km: Math.round(km), features: data.roads, vertices: data.points, bytesPerKm: +(packed.length/km).toFixed(2) };
});
const density = { na: { bytes: naModuleBytes, km: NA_ROADNET_META.totalKm, bytesPerKm: +(naModuleBytes/NA_ROADNET_META.totalKm).toFixed(2) },
  prisec: { bytes: totalBytes, km: totalKm, bytesPerKm: +(totalBytes/totalKm).toFixed(2) }, countySamples, referenceKm: NORTH_AMERICA_ROAD_KM,
  naiveOverviewMiB: +(naModuleBytes/NA_ROADNET_META.totalKm*NORTH_AMERICA_ROAD_KM/1048576).toFixed(2),
  note: 'Ratios use source line kilometres, not distinct physical public roads. TIGER features include multiple classes and only linework, no turn restrictions. Not a sample-based extrapolation or minimum filesize.' };
console.log(JSON.stringify(density));
fs.mkdirSync('test-results', { recursive: true });
fs.writeFileSync('test-results/route-quality.json', JSON.stringify({ at: new Date().toISOString(), pass: out.length, checks: out, density, auditedCorridors, prisec: { states: 52, edges: totalEdges, km: totalKm, bytes: totalBytes }, routes: { columbusToIndyKm: rAll.totalDistanceKm, noInterstateKm: rNoI.totalDistanceKm } }, null, 1) + '\n');
for (const line of out) console.log(line);
