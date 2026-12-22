/**
 * Honesty gate for bounded neighborhood shards: a shard ships only if its decoded graph yields a real A→B route
 * (same criteria as scripts/test-neighborhood-routes.ts). Failing shards are removed and recorded, never faked.
 *   npx tsx scripts/prune-unroutable-shards.ts
 */
import fs from 'node:fs';
import { readShardSync } from '../src/lib/shardContainer';
import { decodeSignedRoadGraph, routeSignedNetwork, haversineM } from '../src/reference/engine/geofabrikGraph';
type Meta = { id: string; city: string; abbr: string; center: [number, number]; bounds: number[]; edges: number };
const meta: Meta[] = JSON.parse(fs.readFileSync('public/neighborhoods.json', 'utf8'));
const rejects: { id: string; city: string; abbr: string; reason: string }[] = [];
for (const a of meta) {
  let reason = '';
  try {
    const g = decodeSignedRoadGraph(readShardSync('data/neighborhoods', a.id).payloads.graph!);
    const c = { lat: a.center[0], lon: a.center[1] };
    const nodes = Array.from({ length: g.nodes }, (_, i) => ({ lat: g.lat[i], lon: g.lon[i] }))
      .filter((p) => p.lat >= a.bounds[1] && p.lat <= a.bounds[3] && p.lon >= a.bounds[0] && p.lon <= a.bounds[2])
      .sort((p, q) => haversineM(p.lat, p.lon, c.lat, c.lon) - haversineM(q.lat, q.lon, c.lat, c.lon));
    let ok = false;
    outer: for (const from of nodes.slice(0, 20)) for (const to of nodes.slice(-50).reverse()) {
      const r = routeSignedNetwork(g, from, to, 20);
      if (r.ok && r.distanceKm > 0.35 && r.distanceKm < 2.8 && r.roadNames.length > 1) { ok = true; break outer; }
    }
    if (!ok) reason = `no routable A→B pair of 0.35–2.8 km with ≥2 named roads (${g.nodes} nodes / ${g.edges} edges)`;
  } catch (e) { reason = String((e as Error).message).slice(0, 120); }
  if (reason) rejects.push({ id: a.id, city: a.city, abbr: a.abbr, reason });
}
const bad = new Set(rejects.map((r) => r.id));
for (const id of bad) for (const ext of ['json', 'wnz']) fs.rmSync(`data/neighborhoods/${id}.${ext}`, { force: true });
const kept = meta.filter((m) => !bad.has(m.id));
fs.writeFileSync('public/neighborhoods.json', JSON.stringify(kept));
const rp = JSON.parse(fs.readFileSync('public/routing/index.json', 'utf8'));
rp.regions = rp.regions.filter((r: { id: string; scope?: string }) => !(r.scope === 'neighborhood' && bad.has(r.id)));
fs.writeFileSync('public/routing/index.json', JSON.stringify(rp, null, 2) + '\n');
fs.writeFileSync('docs/shard-rejects.json', JSON.stringify({ checkedAt: new Date().toISOString(), kept: kept.length, rejected: rejects }, null, 2) + '\n');
console.log(JSON.stringify({ kept: kept.length, rejected: rejects.length, ids: [...bad] }));
