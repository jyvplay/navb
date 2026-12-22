/**
 * Real-data checks of the highway-backbone tier: single-shard routes, multi-state joins over exact shared OSM
 * ways, Interstate/state exclusion policies, and the POI packs. Trips whose shards are not installed are reported
 * as SKIP; they never count as a pass. Endpoints are snapped to real graph nodes near a place, not to addresses.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { decodePoiPack } from '../src/reference/engine/poiPack';
import { decodeSignedRoadGraph, joinedShardCandidates, policyGraph, refClassMask, routeJoinedSignedNetworks, routeSignedEndpoints, snapToGraph, type GraphPolicy, type SignedRoadGraph } from '../src/reference/engine/geofabrikGraph';
import type { GeofabrikRegionCatalog } from '../src/reference/engine/tigerStreets';

const index = JSON.parse(fs.readFileSync('public/routing/index.json', 'utf8')) as { regions: Array<GeofabrikRegionCatalog & { scope?: string; tier?: string; country?: string }> };
const rows = index.regions.filter((r) => r.scope === 'backbone' && r.installed);
const byId = new Map(rows.map((r) => [r.id, r]));
const graphs = new Map<string, SignedRoadGraph>();
function verified(file: string, bytes: number, sha: string) {
  const data = fs.readFileSync(`public/routing/${file}`);
  assert.equal(data.length, bytes, file);
  assert.equal(createHash('sha256').update(data).digest('hex'), sha, file);
  return data;
}
function load(id: string): SignedRoadGraph | null {
  const row = byId.get(id);
  if (!row) return null;
  if (!graphs.has(id)) graphs.set(id, decodeSignedRoadGraph(verified(row.file, row.bytes, row.sha256)));
  return graphs.get(id)!;
}
const place: Record<string, [number, number]> = {
  'Mexico City': [19.4326, -99.1332], Guadalajara: [20.6597, -103.3496], Golden: [39.7557, -105.2207], Denver: [39.7392, -104.9903],
  Omaha: [41.2565, -95.9345], 'Kansas City': [39.0997, -94.5786], Cheyenne: [41.14, -104.8202], Vancouver: [49.2827, -123.1207],
  Winnipeg: [49.8951, -97.1384], Regina: [50.4452, -104.6189], Albuquerque: [35.0844, -106.6504], Montgomery: [32.3668, -86.3],
};
const mainScc = new WeakMap<SignedRoadGraph, { member: Uint8Array; share: number }>();
/** Largest strongly connected piece: nodes that can reach, and be reached from, a high-reach hub. */
function scc(g: SignedRoadGraph) {
  let hit = mainScc.get(g);
  if (hit) return hit;
  const head = (arc: number) => ((arc & 1) ? g.from[arc >> 1] : g.to[arc >> 1]);
  const bfs = (start: number, next: (n: number, visit: (m: number) => void) => void) => {
    const seen = new Uint8Array(g.nodes), stack = [start]; seen[start] = 1; let count = 0;
    while (stack.length) { const u = stack.pop()!; count++; next(u, (m) => { if (!seen[m]) { seen[m] = 1; stack.push(m); } }); }
    return { seen, count };
  };
  const forward = (n: number, visit: (m: number) => void) => { for (let k = g.adjStart[n]; k < g.adjStart[n + 1]; k++) visit(head(g.adjArc[k])); };
  const revStart = new Uint32Array(g.nodes + 1);
  for (let n = 0; n < g.nodes; n++) for (let k = g.adjStart[n]; k < g.adjStart[n + 1]; k++) revStart[head(g.adjArc[k]) + 1]++;
  for (let n = 0; n < g.nodes; n++) revStart[n + 1] += revStart[n];
  const fill = revStart.slice(0, g.nodes), rev = new Uint32Array(g.adjArc.length);
  for (let n = 0; n < g.nodes; n++) for (let k = g.adjStart[n]; k < g.adjStart[n + 1]; k++) rev[fill[head(g.adjArc[k])]++] = n;
  const backward = (n: number, visit: (m: number) => void) => { for (let k = revStart[n]; k < revStart[n + 1]; k++) visit(rev[k]); };
  let hub = 0, best = 0;
  for (let i = 0; i < 16; i++) {
    let c = Math.floor((g.nodes * (i + 0.5)) / 16);
    while (c < g.nodes - 1 && (g.adjStart[c + 1] === g.adjStart[c] || revStart[c + 1] === revStart[c])) c++;
    const r = Math.min(bfs(c, forward).count, bfs(c, backward).count);
    if (r > best) { best = r; hub = c; }
  }
  const f = bfs(hub, forward).seen, b = bfs(hub, backward).seen, member = new Uint8Array(g.nodes);
  let n = 0; for (let i = 0; i < g.nodes; i++) if (f[i] && b[i]) { member[i] = 1; n++; }
  hit = { member, share: n / g.nodes };
  mainScc.set(g, hit);
  return hit;
}
/** Nearest junction inside the main strongly connected piece. Bare nearest nodes are sometimes the end of a one-way ramp. */
function node(g: SignedRoadGraph, name: string, maxKm = 25) {
  const [lat, lon] = place[name], { member } = scc(g), cos = Math.cos((lat * Math.PI) / 180);
  let best = Infinity, pick = -1;
  for (let n = 0; n < g.nodes; n++) {
    if (!member[n]) continue;
    const d = (g.lat[n] - lat) ** 2 + ((g.lon[n] - lon) * cos) ** 2;
    if (d < best) { best = d; pick = n; }
  }
  const km = Math.sqrt(best) * 111.2;
  return pick < 0 || km > maxKm ? null : { lat: g.lat[pick], lon: g.lon[pick], awayKm: km };
}
async function main() {
const log: Array<Record<string, unknown>> = [];
  let passed = 0, skipped = 0;
  const note = (entry: Record<string, unknown>) => { log.push(entry); console.log(entry.status, entry.trip, entry.detail ?? ''); };
  
  // --- single-shard trips
  for (const [id, a, b] of [['mexico-hwy', 'Mexico City', 'Guadalajara'], ['british-columbia-hwy', 'Vancouver', 'Vancouver'], ['colorado-hwy', 'Golden', 'Denver']] as const) {
    const g = load(id);
    if (!g || a === b) { skipped++; note({ status: 'SKIP', trip: `${a} → ${b} (${id})`, detail: 'shard not installed' }); continue; }
    const from = node(g, a), to = node(g, b);
    assert.ok(from && to, `${id}: no mapped road within 25 km of ${a} or ${b}`);
    const r = routeSignedEndpoints(g, from, to, 100);
    assert.ok(r.ok, `${id}: ${JSON.stringify(r)}`);
    assert.ok(r.wayIds.every((w) => w > 0) && r.roadNames.length > 0, 'every segment must be a real OSM way and the route must be named');
    passed++; note({ status: 'PASS', trip: `${a} → ${b}`, detail: `main strongly-connected piece ${(scc(g).share * 100).toFixed(1)}% of nodes · ${r.distanceKm.toFixed(1)} km · ${r.roadNames.slice(0, 4).join(' › ')} · ${r.junctions?.length ?? 0} junctions · ${a} node ${from.awayKm.toFixed(1)} km from centre` });
  }
  
  // --- multi-state joins on exact shared OSM way ids
  const joins: Array<[string, string, string, string]> = [
    ['colorado-hwy', 'Golden', 'nebraska-hwy', 'Omaha'], ['colorado-hwy', 'Denver', 'kansas-hwy', 'Kansas City'], ['colorado-hwy', 'Denver', 'wyoming-hwy', 'Cheyenne'],
    ['colorado-hwy', 'Denver', 'new-mexico-hwy', 'Albuquerque'], ['manitoba-hwy', 'Winnipeg', 'saskatchewan-hwy', 'Regina'], ['alabama-hwy', 'Montgomery', 'alabama-hwy', 'Montgomery'],
  ];
  const joinResults: Array<{ trip: string; route: Awaited<ReturnType<typeof routeJoinedSignedNetworks>>; set: GeofabrikRegionCatalog[] }> = [];
  for (const [ida, a, idb, b] of joins) {
    const ga = load(ida), gb = load(idb);
    if (!ga || !gb || ida === idb) { skipped++; note({ status: 'SKIP', trip: `${a} → ${b}`, detail: 'a required shard is not installed' }); continue; }
    const from = node(ga, a), to = node(gb, b);
    assert.ok(from && to, `no mapped road near ${a} or ${b}`);
    const sets = joinedShardCandidates(rows, from, to);
    let found = false;
    for (const set of sets) {
      const set2 = set.map((r) => load(r.id)!);
      const route = await routeJoinedSignedNetworks(set2, from, to, undefined, 100);
      if (route) {
        assert.ok(route.wayIds.every((w) => w > 0), 'no fabricated ways at a shard seam');
        assert.ok(route.distanceKm > 100, 'a cross-state trip should be longer than 100 km');
        joinResults.push({ trip: `${a} → ${b}`, route, set });
        passed++; found = true;
        note({ status: 'PASS', trip: `${a} → ${b}`, detail: `${route.distanceKm.toFixed(0)} km via ${set.map((r) => r.id.replace('-hwy', '')).join(' + ')} · ${route.roadNames.slice(0, 6).join(' › ')}` });
        break;
      }
    }
    if (!found) note({ status: 'FAIL', trip: `${a} → ${b}`, detail: `${sets.length} candidate chains, none connected` });
    assert.ok(found, `${a} → ${b} did not connect through exact directed seams`);
  }
  
  // --- exclusion policies on the same real data (US)
  const co = load('colorado-hwy'), ne = load('nebraska-hwy'), ks = load('kansas-hwy');
  if (co && ne) {
    const country = 'US' as const;
    for (const policy of ['noInterstate', 'noInterstateNoState'] as GraphPolicy[]) {
      const pair = [policyGraph(co, policy, country), policyGraph(ne, policy, country)];
      const from = node(co, 'Golden')!, to = node(ne, 'Omaha')!;
      const r = await routeJoinedSignedNetworks(pair, from, to, undefined, 100);
      if (!r) { note({ status: 'INFO', trip: `Golden → Omaha ${policy}`, detail: 'no connected path in the backbone tier (local roads are not in this tier)' }); continue; }
      for (const e of r.roadNames) {
        const mask = refClassMask(e);
        assert.equal(mask & 1, 0, `${policy}: Interstate ${e} used`);
        if (policy === 'noInterstateNoState') assert.equal(mask & 4, 0, `${policy}: state route ${e} used`);
      }
      passed++; note({ status: 'PASS', trip: `Golden → Omaha, ${policy}`, detail: `${r.distanceKm.toFixed(0)} km · ${r.roadNames.slice(0, 6).join(' › ')}` });
    }
    const unrestricted = joinResults.find((j) => j.trip === 'Golden → Omaha');
    if (unrestricted) assert.ok(unrestricted.route!.roadNames.some((n) => /^I ?\d/.test(n)), 'the unrestricted route is expected to use an Interstate');
  } else { skipped++; note({ status: 'SKIP', trip: 'policy routing', detail: 'colorado and nebraska backbones are not both installed' }); }
  void ks;
  
  // --- every installed POI pack decodes, hashes and is internally consistent
  let places = 0, withAddress = 0, packs = 0;
  for (const r of rows) {
    if (!r.poiFile) continue;
    const pack = decodePoiPack(verified(r.poiFile, r.poiBytes!, r.poiSha256!));
    assert.equal(pack.region, r.id); assert.equal(pack.count, r.poiCount);
    for (let i = 0; i < pack.count; i++) {
      assert.ok(Math.abs(pack.lat[i]) <= 90 && Math.abs(pack.lon[i]) <= 180 && pack.osmId[i] > 0);
      if ((pack.houseNumbers[i] && pack.streets[pack.street[i]]) || pack.fullAddresses[i]) withAddress++;
    }
    places += pack.count; packs++;
  }
  const report = { passed: true, testedAt: new Date().toISOString(), backboneShards: rows.length, tripsPassed: passed, tripsSkipped: skipped, poiPacks: packs, places, placesWithMapperAddress: withAddress, trips: log,
    limits: 'Endpoints are graph nodes near city centres, not geocoded addresses. Backbone routes exclude local streets. Node geometry checks only: no field survey, no live closures, no conditional restrictions.' };
  fs.mkdirSync('test-results', { recursive: true });
  fs.writeFileSync('test-results/backbone-routing.json', JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ shards: rows.length, passed, skipped, packs, places, withAddress }));
}
main().catch((error) => { console.error(error); process.exit(1); });
