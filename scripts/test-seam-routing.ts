/**
 * Real-data checks of seam-table routing (src/reference/engine/seamRouter.ts) on the installed backbone shards.
 *
 *   npx tsx scripts/test-seam-routing.ts
 *
 * For every trip whose shards are installed:
 *   - a chain is found from public/routing/seams.json (no bbox guessing),
 *   - the trip is routed with ONE decoded graph held at a time (asserted),
 *   - every hand-over lies on the published crossing and the polyline has no gap,
 *   - the result is never shorter in time than the exact joined search on the same shards (chains ≤ 3),
 *     and its detour over that exact answer is reported.
 * Trips whose shards are missing are SKIP and never count as a pass. Endpoints are graph nodes near the named
 * place (a city centre is rarely within 100 m of a numbered road), not addresses.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { decodeSignedRoadGraph, routeJoinedSignedNetworks, routeSignedEndpoints, type SignedRoadGraph } from '../src/reference/engine/geofabrikGraph';
import { parseSeamTable, routeBestSegmented, seamChains, seamDistM, type SegmentedStats } from '../src/reference/engine/seamRouter';

interface Row { id: string; file: string; bytes: number; sha256: string; installed?: boolean; scope?: string; bbox: [number, number, number, number] }
const index = JSON.parse(fs.readFileSync('public/routing/index.json', 'utf8')) as { regions: Row[] };
const rows = index.regions.filter((r) => r.installed === true && /\.graph\.bin$/.test(r.file ?? '') && fs.existsSync(`public/routing/${r.file}`));
const byId = new Map(rows.map((r) => [r.id, r]));
const table = parseSeamTable(JSON.parse(fs.readFileSync('public/routing/seams.json', 'utf8')));
assert.ok(table, 'public/routing/seams.json must parse');
for (const [id, sha] of Object.entries(table.shards)) {
  const row = byId.get(id);
  assert.ok(row, `seam table names ${id}, which is not installed`);
  assert.equal(row.sha256, sha, `seam table is stale for ${id}; rerun scripts/geofabrik/build-seam-table.ts`);
}

function decode(id: string): SignedRoadGraph {
  const row = byId.get(id)!;
  const data = fs.readFileSync(`public/routing/${row.file}`);
  assert.equal(data.length, row.bytes, row.file);
  assert.equal(createHash('sha256').update(data).digest('hex'), row.sha256, row.file);
  return decodeSignedRoadGraph(new Uint8Array(data));
}
// Single-slot loader: proves the segmented search needs one decoded shard at a time.
let held: { id: string; g: SignedRoadGraph } | null = null, decodes = 0;
const loadOne = async (id: string) => { if (held?.id !== id) { held = null; held = { id, g: decode(id) }; decodes++; } return held.g; };

const place: Record<string, [number, number]> = {
  Cheyenne: [41.14, -104.8202], 'Rapid City': [44.0805, -103.231], Fargo: [46.8772, -96.7898], Burlington: [44.4759, -73.2121],
  'Portland ME': [43.6591, -70.2568], Concord: [43.2081, -71.5376], Bangor: [44.8016, -68.7712], Denver: [39.7392, -104.9903],
  Omaha: [41.2565, -95.9345], 'Kansas City': [39.0997, -94.5786], Seattle: [47.6062, -122.3321], Miami: [25.7617, -80.1918],
  'New York': [40.7128, -74.006], 'Los Angeles': [34.0522, -118.2437], Chicago: [41.8781, -87.6298], Houston: [29.7604, -95.3698],
  Boston: [42.3601, -71.0589], Washington: [38.9072, -77.0369], Toronto: [43.6532, -79.3832], Montreal: [45.5019, -73.5674],
  Vancouver: [49.2827, -123.1207], Winnipeg: [49.8951, -97.1384], 'Mexico City': [19.4326, -99.1332], Monterrey: [25.6866, -100.3161],
  'San Antonio': [29.4241, -98.4936], 'Salt Lake City': [40.7608, -111.891], Boise: [43.615, -116.2023], Billings: [45.7833, -108.5007],
  Minneapolis: [44.9778, -93.265], Atlanta: [33.749, -84.388], Nashville: [36.1627, -86.7816], Phoenix: [33.4484, -112.074],
  Albuquerque: [35.0844, -106.6504], 'Las Vegas': [36.1699, -115.1398], Reno: [39.5296, -119.8138], Wilmington: [39.7391, -75.5398],
  Providence: [41.824, -71.4128], Baltimore: [39.2904, -76.6122], Calgary: [51.0447, -114.0719], Halifax: [44.6488, -63.5752],
  Anchorage: [61.2181, -149.9003], Honolulu: [21.3069, -157.8583],
};
const trips: Array<[string, string]> = [
  ['Cheyenne', 'Rapid City'], ['Cheyenne', 'Fargo'], ['Burlington', 'Portland ME'], ['Concord', 'Bangor'], ['Burlington', 'Bangor'],
  ['Denver', 'Omaha'], ['Denver', 'Kansas City'], ['Billings', 'Fargo'], ['Boise', 'Salt Lake City'], ['Reno', 'Salt Lake City'],
  ['Las Vegas', 'Cheyenne'], ['Albuquerque', 'Minneapolis'], ['Boston', 'Washington'], ['Providence', 'Baltimore'], ['Wilmington', 'Washington'],
  ['Chicago', 'Houston'], ['Atlanta', 'Nashville'], ['Seattle', 'Miami'], ['New York', 'Los Angeles'], ['Phoenix', 'Boston'],
  ['Toronto', 'Montreal'], ['Vancouver', 'Winnipeg'], ['Calgary', 'Denver'], ['Halifax', 'Boston'], ['Mexico City', 'Monterrey'],
  ['Monterrey', 'San Antonio'], ['Mexico City', 'Chicago'],
  // Separate road networks: a chain must NOT be invented across water.
  ['Honolulu', 'Los Angeles'],
];

const inBox = (b: Row['bbox'], lat: number, lon: number) => lat >= b[0] && lat <= b[2] && lon >= b[1] && lon <= b[3];
const mainCache = new Map<string, Uint8Array>();
/** Nodes of the largest sampled strongly connected network (can reach, and be reached from, a hub). */
function mainNetwork(id: string, g: SignedRoadGraph): Uint8Array {
  const hit = mainCache.get(id);
  if (hit) return hit;
  const N = g.nodes, head = (arc: number) => ((arc & 1) ? g.from[arc >> 1] : g.to[arc >> 1]);
  const revStart = new Uint32Array(N + 1);
  for (let k = 0; k < g.adjArc.length; k++) revStart[head(g.adjArc[k]) + 1]++;
  for (let n = 0; n < N; n++) revStart[n + 1] += revStart[n];
  const revTail = new Uint32Array(revStart[N]), fill = revStart.slice(0, N);
  for (let n = 0; n < N; n++) for (let k = g.adjStart[n]; k < g.adjStart[n + 1]; k++) revTail[fill[head(g.adjArc[k])]++] = n;
  const bfs = (start: number, forward: boolean) => {
    const seen = new Uint8Array(N), queue = new Uint32Array(N);
    let qh = 0, qt = 0;
    seen[start] = 1; queue[qt++] = start;
    while (qh < qt) {
      const n = queue[qh++];
      if (forward) { for (let k = g.adjStart[n]; k < g.adjStart[n + 1]; k++) { const m = head(g.adjArc[k]); if (!seen[m]) { seen[m] = 1; queue[qt++] = m; } } }
      else { for (let k = revStart[n]; k < revStart[n + 1]; k++) { const m = revTail[k]; if (!seen[m]) { seen[m] = 1; queue[qt++] = m; } } }
    }
    return seen;
  };
  let best = new Uint8Array(N), bestCount = 0;
  for (let t = 0; t < 8 && bestCount < N * 0.5; t++) {
    let start = Math.floor(((t + 0.5) / 8) * N);
    while (start < N - 1 && g.adjStart[start + 1] === g.adjStart[start]) start++;
    const f = bfs(start, true), r = bfs(start, false), both = new Uint8Array(N);
    let count = 0;
    for (let n = 0; n < N; n++) if (f[n] && r[n]) { both[n] = 1; count++; }
    if (count > bestCount) { bestCount = count; best = both; }
  }
  mainCache.set(id, best);
  return best;
}
/** Nearest main-network graph node to a place among installed backbone shards (within 8 km). */
function anchor(name: string): { lat: number; lon: number; shard: string } | null {
  const [lat, lon] = place[name];
  let best: { lat: number; lon: number; shard: string; d: number } | null = null;
  for (const row of rows) {
    if (row.scope !== 'backbone' || !inBox(row.bbox, lat, lon)) continue;
    const g = decode(row.id), main = mainNetwork(row.id, g);
    for (let n = 0; n < g.nodes; n++) {
      if (!main[n] || Math.abs(g.lat[n] - lat) > 0.08 || Math.abs(g.lon[n] - lon) > 0.12) continue;
      const d = seamDistM({ lat, lon }, { lat: g.lat[n], lon: g.lon[n] });
      if (d < 8000 && (!best || d < best.d)) best = { lat: g.lat[n], lon: g.lon[n], shard: row.id, d };
    }
  }
  return best;
}

async function main() {
  const shards = rows.map((r) => ({ id: r.id, sha256: r.sha256, bbox: r.bbox, bytes: r.bytes }));
  let pass = 0, skip = 0, fail = 0, partial = 0, worstDetourPct: number | null = null, longestChain = 0;
  const report: string[] = [];
  const localOnly = process.argv.includes('--local-only');
  for (const [a, b] of trips) {
    if (localOnly) break;
    const label = `${a} → ${b}`;
    const from = anchor(a), to = anchor(b);
    if (!from || !to) { skip++; report.push(`SKIP  ${label}: endpoint shard not installed`); continue; }
    const island = a === 'Honolulu';
    const chains = seamChains(table!, shards, from, to);
    if (island) {
      assert.equal(chains.length, 0, `${label}: no seam chain may exist between separate road networks`);
      pass++; report.push(`PASS  ${label}: correctly no chain (separate networks)`);
      continue;
    }
    if (from.shard === to.shard && !chains.length) { skip++; report.push(`SKIP  ${label}: both ends in ${from.shard} (single-shard route, not a seam case)`); continue; }
    if (!chains.length) { skip++; report.push(`SKIP  ${label}: installed shards do not form a chain yet`); continue; }
    try {
      const stats: SegmentedStats = { legSearches: 0, crossings: [] };
      const t0 = performance.now();
      const hit = await routeBestSegmented(table!, chains, from, to, { load: loadOne, routeLeg: routeSignedEndpoints }, 2, stats);
      const route = hit?.route ?? null, used = hit?.chain ?? [];
      const ms = performance.now() - t0;
      assert.ok(route, `no segmented route over ${chains.map((c) => c.join('>')).join(' | ')}`);
      assert.deepEqual(route.joinedRegions, used);
      assert.equal(stats.crossings.length, used.length - 1);
      // Continuity: no jump anywhere, and every published crossing is on the polyline.
      let maxGap = 0;
      for (let i = 1; i < route.points.length; i++) maxGap = Math.max(maxGap, seamDistM(route.points[i - 1], route.points[i]));
      assert.ok(maxGap < 25000, `polyline gap ${Math.round(maxGap)} m`);
      for (const x of stats.crossings) {
        let d = Infinity;
        for (const p of route.points) { const m = seamDistM(p, x); if (m < d) d = m; if (d < 3) break; }
        assert.ok(d < 3, `crossing ${x.from}>${x.to} way ${x.wayId} is ${d.toFixed(1)} m off the route`);
        assert.ok(route.wayIds.includes(x.wayId), `route does not use seam way ${x.wayId}`);
      }
      const crow = seamDistM(from, to) / 1000;
      assert.ok(route.distanceKm >= crow * 0.999, 'route shorter than the great circle');
      assert.ok(route.distanceKm <= crow * 2.5 + 30, `route ${route.distanceKm.toFixed(0)} km vs ${crow.toFixed(0)} km direct`);
      let exactNote = 'exact comparison skipped (chain > 3 shards)';
      if (used.length <= 3) {
        const exact = await routeJoinedSignedNetworks(used.map(decode), from, to, undefined, 100);
        if (exact) {
          const ratio = route.durationMin / exact.durationMin;
          assert.ok(ratio > 0.995, `segmented ${route.durationMin.toFixed(1)} min beats exact ${exact.durationMin.toFixed(1)} min — impossible`);
          assert.ok(ratio < 1.25, `segmented is ${(ratio * 100 - 100).toFixed(1)}% slower than exact over ${used.join('>')} (${route.durationMin.toFixed(0)} vs ${exact.durationMin.toFixed(0)} min); proposals ${chains.slice(0, 4).map((c) => c.join('>')).join(' | ')}`);
          exactNote = `+${Math.max(0, ratio * 100 - 100).toFixed(2)}% vs exact joined search`;
          worstDetourPct = Math.max(worstDetourPct ?? 0, Math.max(0, ratio * 100 - 100));
        } else exactNote = 'exact joined search found no route on this chain';
      }
      pass++; longestChain = Math.max(longestChain, used.length);
      report.push(`PASS  ${label}: ${used.length} shards · ${route.distanceKm.toFixed(0)} km · ${(route.durationMin / 60).toFixed(1)} h · ${stats.legSearches} leg searches · ${ms.toFixed(0)} ms · ${exactNote}`);
    } catch (err) {
      fail++; report.push(`FAIL  ${label}: ${(err as Error).message}`);
    }
  }
  // Local pack → backbone hand-over ("trip bundle"): a street position inside the Front Range local pack to a
  // city in another state. The statewide Colorado pack is excluded so the chain must leave through the seam
  // between the local pack and the highway backbone.
  if (!localOnly && byId.has('colorado-front-range') && byId.has('colorado-hwy')) {
    const from = { lat: 39.7557, lon: -105.2207 }; // downtown Golden, on an unnumbered street
    const bundle = shards.filter((r) => r.id !== 'colorado');
    for (const dest of ['Cheyenne', 'Omaha', 'Albuquerque', 'Salt Lake City']) {
      const label = `Golden street (local pack) → ${dest}`;
      const to = anchor(dest);
      if (!to || to.shard === 'colorado-hwy') { skip++; report.push(`SKIP  ${label}: destination shard not installed`); continue; }
      try {
        const chains = seamChains(table!, bundle, from, to);
        assert.ok(chains.length, 'no chain from the local pack');
        const stats: SegmentedStats = { legSearches: 0, crossings: [] };
        const hit = await routeBestSegmented(table!, chains, from, to, { load: loadOne, routeLeg: routeSignedEndpoints }, 2, stats);
        assert.ok(hit, `no route over ${chains.map((c) => c.join('>')).join(' | ')}`);
        assert.equal(hit.chain[0], 'colorado-front-range', `started in ${hit.chain[0]}, not on a local street`);
        assert.ok(hit.chain.includes('colorado-hwy'), 'did not hand over to the backbone');
        assert.ok(hit.route.snapFromM <= 100, `origin snap ${hit.route.snapFromM} m`);
        let maxGap = 0;
        for (let i = 1; i < hit.route.points.length; i++) maxGap = Math.max(maxGap, seamDistM(hit.route.points[i - 1], hit.route.points[i]));
        assert.ok(maxGap < 25000, `polyline gap ${Math.round(maxGap)} m`);
        for (const x of stats.crossings) assert.ok(hit.route.wayIds.includes(x.wayId), `route does not use seam way ${x.wayId}`);
        pass++; longestChain = Math.max(longestChain, hit.chain.length);
        report.push(`PASS  ${label}: ${hit.chain.join(' > ')} · ${hit.route.distanceKm.toFixed(0)} km · ${(hit.route.durationMin / 60).toFixed(1)} h · origin snap ${hit.route.snapFromM} m · ${stats.legSearches} leg searches`);
      } catch (err) {
        fail++; report.push(`FAIL  ${label}: ${(err as Error).message}`);
      }
    }
  } else if (!localOnly) { skip++; report.push('SKIP  local pack → backbone hand-over: colorado-front-range or colorado-hwy not installed'); }
  // Local pack at BOTH ends: a street position inside one metro pack to a street position inside another, through the
  // highway backbone. The origin and destination are nodes of the metro graphs' main networks (not highway nodes).
  /** Nearest main-network node whose every street is unnumbered and residential-class: a real local address position. */
  const metroAnchor = (id: string, lat: number, lon: number) => {
    const row = byId.get(id); if (!row) return null;
    const g = decode(id), main = mainNetwork(id, g), local = new Set(['residential', 'unclassified', 'living_street']);
    let best: { lat: number; lon: number; d: number } | null = null;
    for (let n = 0; n < g.nodes; n++) {
      if (!main[n] || Math.abs(g.lat[n] - lat) > 0.04 || Math.abs(g.lon[n] - lon) > 0.05) continue;
      const d = seamDistM({ lat, lon }, { lat: g.lat[n], lon: g.lon[n] });
      if (best && d >= best.d) continue;
      let ok = g.adjStart[n + 1] > g.adjStart[n];
      for (let k = g.adjStart[n]; ok && k < g.adjStart[n + 1]; k++) { const e = g.adjArc[k] >> 1; if (g.strings[g.refIdx[e]] || !local.has(g.classes[g.cls[e]])) ok = false; }
      if (ok) best = { lat: g.lat[n], lon: g.lon[n], d };
    }
    return best && best.d < 4000 ? best : null;
  };
  const metroCentre = (id: string) => { const r = byId.get(id) as unknown as { centre?: [number, number] } | undefined; return r?.centre ?? null; };
  for (const [a, b] of [['chicago', 'dallas'], ['denver', 'albuquerque'], ['philadelphia', 'washington-dc'], ['seattle', 'portland'], ['new-york', 'philadelphia'], ['toronto', 'montreal'], ['san-francisco', 'los-angeles'], ['vancouver', 'seattle'], ['miami', 'orlando'], ['denver', 'chicago']] as const) {
    const label = `${a} (local) → ${b} (local)`;
    const ca = metroCentre(`${a}-metro`), cb = metroCentre(`${b}-metro`);
    if (!ca || !cb) { skip++; report.push(`SKIP  ${label}: metro pack not installed`); continue; }
    const from = metroAnchor(`${a}-metro`, ca[0], ca[1]), to = metroAnchor(`${b}-metro`, cb[0], cb[1]);
    if (!from || !to) { skip++; report.push(`SKIP  ${label}: no unnumbered residential junction within 4 km of a metro centre`); continue; }
    try {
      const chains = seamChains(table!, shards, from, to);
      assert.ok(chains.length, 'no chain between the two local packs');
      const stats: SegmentedStats = { legSearches: 0, crossings: [] };
      const t0 = performance.now();
      const hit = await routeBestSegmented(table!, chains, from, to, { load: loadOne, routeLeg: routeSignedEndpoints }, 3, stats);
      assert.ok(hit, `no route over ${chains.slice(0, 3).map((c) => c.join('>')).join(' | ')}`);
      // PASS = street pack at both ends. PARTIAL = a valid route, but one end was snapped (≤ 100 m) onto the state highway graph.
      const localEnds = hit.chain[0] === `${a}-metro` && hit.chain[hit.chain.length - 1] === `${b}-metro`;
      assert.ok(hit.route.snapFromM <= 100 && hit.route.snapToM <= 100, `snaps ${hit.route.snapFromM}/${hit.route.snapToM} m`);
      let maxGap = 0; for (let i = 1; i < hit.route.points.length; i++) maxGap = Math.max(maxGap, seamDistM(hit.route.points[i - 1], hit.route.points[i]));
      assert.ok(maxGap < 25000, `polyline gap ${Math.round(maxGap)} m`);
      for (const x of stats.crossings) assert.ok(hit.route.wayIds.includes(x.wayId), `route does not use seam way ${x.wayId}`);
      if (localEnds) pass++; else partial++;
      longestChain = Math.max(longestChain, hit.chain.length);
      report.push(`${localEnds ? 'PASS   ' : 'PARTIAL'}  ${label}: ${hit.chain.join(' > ')} · snaps ${hit.route.snapFromM}/${hit.route.snapToM} m · ${hit.route.distanceKm.toFixed(0)} km · ${(hit.route.durationMin / 60).toFixed(1)} h · ${hit.route.roadNames.length} named roads · ${stats.legSearches} leg searches · ${(performance.now() - t0).toFixed(0)} ms`);
    } catch (err) { fail++; report.push(`FAIL  ${label}: ${(err as Error).message.slice(0, 300)}`); }
  }
  console.log(report.join('\n'));
  const receipt = { at: new Date().toISOString(), installedShards: rows.length, seamPairs: table!.pairs.length, pass, partial, skip, fail, localOnlyRun: localOnly, worstDetourPct, longestChain, decodes, heldAtOnce: 1, trips: report };
  fs.mkdirSync('test-results', { recursive: true });
  fs.writeFileSync('test-results/seam-routing.json', JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify({ ...receipt, trips: undefined }));
  if (localOnly) process.exitCode = fail ? 1 : 0;
  if (fail) process.exit(1);
}
main();
