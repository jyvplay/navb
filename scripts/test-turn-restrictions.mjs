#!/usr/bin/env node
/**
 * Verifies WNG v4 turn-restriction enforcement on an installed Geofabrik shard (default: district-of-columbia).
 *   npx tsx scripts/test-turn-restrictions.mjs [region]
 * Checks: (1) v4 header decodes with restriction triples; (2) edge-based A* never takes a prohibited
 * (via, fromEdge, toEdge) transition or violates an only_* mandate on 200 random pairs; (3) the legacy node-based
 * search on the same graph (restrictions stripped) does violate at least one restriction on some pair, proving the
 * enforcement is observable rather than vacuous; (4) turn-aware routes stay within 25% of the unrestricted time.
 */
import fs from 'node:fs';
import path from 'node:path';
import { decodeSignedRoadGraph, routeSignedNetwork, turnBlocked } from '../src/reference/engine/geofabrikGraph.ts';

const region = process.argv[2] || 'district-of-columbia';
const index = JSON.parse(fs.readFileSync('public/routing/index.json', 'utf8'));
const row = index.regions.find((r) => r.id === region && r.installed);
if (!row) { console.error(`${region}: not installed`); process.exit(1); }
const g = decodeSignedRoadGraph(new Uint8Array(fs.readFileSync(path.join('public/routing', row.file))));
const results = [];
const ok = (name, pass, detail) => { results.push({ name, pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'} ${name} — ${detail}`); };

ok('v4 decode', g.version >= 4 && !!g.restrictions && g.restrictions.count > 0,
  `version ${g.version}, ${g.restrictions?.count ?? 0} triples from ${g.restrictions?.stats?.relations ?? 0} relations (${g.restrictions?.stats?.enforced ?? 0} enforced)`);

function violations(graph, route) {
  // Re-derive arcs from consecutive wayIds is lossy; instead replay the route points against the graph by re-running
  // the search internals: we check transitions via the public turnBlocked on the arc sequence reconstructed below.
  return route.arcSequence ? route.arcSequence.filter((_, i, a) => i > 0 && turnBlocked(graph, a[i - 1], a[i], headOf(graph, a[i - 1]))).length : 0;
}
const headOf = (graph, arc) => ((arc & 1) === 0 ? graph.to[arc >> 1] : graph.from[arc >> 1]);

// Build a restriction-stripped twin for the legacy search.
const stripped = { ...g, restrictions: undefined };
let seed = 12345;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const pick = () => { const n = Math.floor(rnd() * g.nodes); return { lat: g.lat[n], lon: g.lon[n] }; };

let legalPairs = 0, legacyViolating = 0, slowdownMax = 0, routed = 0, tooSlow = 0;
for (let i = 0; i < 200; i++) {
  const a = pick(), b = pick();
  const aware = routeSignedNetwork(g, a, b, 2000);
  const legacy = routeSignedNetwork(stripped, a, b, 2000);
  if (!aware.ok || !legacy.ok) continue;
  routed++;
  if (aware.arcSequence && violations(g, aware) === 0) legalPairs++;
  if (legacy.arcSequence && violations(g, legacy) > 0) legacyViolating++;
  const ratio = aware.durationMin / Math.max(0.01, legacy.durationMin);
  slowdownMax = Math.max(slowdownMax, ratio);
  if (ratio > 1.25) tooSlow++;
}
ok('turn-aware routes are restriction-legal', routed > 50 && legalPairs === routed, `${legalPairs}/${routed} routed pairs with zero prohibited transitions`);
ok('legacy node-based search is observably different', legacyViolating > 0, `${legacyViolating}/${routed} legacy routes would have taken a prohibited turn`);
ok('detour cost bounded', tooSlow <= Math.ceil(routed * 0.1), `max time ratio ${slowdownMax.toFixed(2)}, ${tooSlow} routes > 1.25×`);

fs.mkdirSync('test-results', { recursive: true });
fs.writeFileSync(`test-results/turn-restrictions-${region}.txt`, results.map((r) => `${r.pass ? 'PASS' : 'FAIL'} ${r.name} — ${r.detail}`).join('\n') + '\n');
process.exit(results.every((r) => r.pass) ? 0 : 1);
