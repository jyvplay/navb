/**
 * Seam-table routing across installed graph shards, one shard in memory at a time.
 *
 * The joined edge-state search in geofabrikGraph.ts is exact but decodes every shard of a chain together, so a
 * chain is capped by the graph budget (about 24 MiB on a watch) and candidate chains come from a bounded bbox
 * search. This module removes both limits for long trips:
 *
 *   1. `seamChains` runs a shortest-path search over the pre-computed seam table (public/routing/seams.json,
 *      scripts/geofabrik/build-seam-table.ts) and returns shard chains of any length, nearest crossings first.
 *   2. `routeSegmentedChain` routes each shard separately with the ordinary directed, turn-restriction-aware
 *      endpoint router. Consecutive legs meet at a published crossing: a point on the centreline of one OSM way
 *      that both shards contain. A hand-over is accepted only if the earlier leg ENDS on that way id, the next
 *      leg STARTS on the same way id within a few metres, and the direction of travel is unchanged.
 *
 * Honest limits: every leg is a real shortest directed path and the best combination of the examined crossings
 * is chosen by dynamic programming, but only a few crossings per seam are examined, so the whole trip is NOT
 * guaranteed to be the fastest possible. Callers must label it.
 * No leg, link or crossing is ever synthesised; if a seam cannot be proven the function returns null.
 */
import type { RouteFailure, SignedRoadGraph, SignedRoute } from './geofabrikGraph';

export interface SeamPair { a: string; b: string; shared: number; x: number[] }
export interface SeamTable { version: 1; generated: string; shards: Record<string, string>; pairs: SeamPair[] }
export interface SeamShard { id: string; sha256: string; bbox: [number, number, number, number]; /** Transfer size; smaller graphs are preferred when chains tie. */ bytes?: number }
export interface SeamCrossing { wayId: number; lat: number; lon: number; rank: number; /** bit 1: usable a→b, bit 2: b→a (table order); 0 = unknown, treated as both. */ dir: number }
interface Pt { lat: number; lon: number }

export interface SegmentedDeps {
  /** Return the decoded (and policy-shaped) graph for a shard id, or null. Called once per visited leg. */
  load(id: string): Promise<SignedRoadGraph | null>;
  routeLeg(g: SignedRoadGraph, from: Pt, to: Pt, limitM?: number): SignedRoute | RouteFailure;
  signal?: AbortSignal;
  /** Upper bound on single-shard searches for the whole trip (default 600). */
  legBudget?: number;
  /** Crossings kept per seam, 1..4 (default 3). Fewer is cheaper; more is closer to the exact answer. */
  candidates?: number;
  /** Snap radius for the two user endpoints in metres (default 100). */
  endpointSnapM?: number;
}

export interface SegmentedStats { legSearches: number; /** Shard in which the last attempted chain could not continue. */ failedIn?: string; crossings: Array<{ from: string; to: string; wayId: number; lat: number; lon: number }> }

const RAD = Math.PI / 180;
export function seamDistM(a: Pt, b: Pt): number {
  const dLat = (b.lat - a.lat) * RAD, dLon = (b.lon - a.lon) * RAD;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(s)));
}

export function parseSeamTable(raw: unknown): SeamTable | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw as Partial<SeamTable>;
  if (t.version !== 1 || !t.shards || typeof t.shards !== 'object' || !Array.isArray(t.pairs)) return null;
  const pairs: SeamPair[] = [];
  for (const p of t.pairs) {
    if (!p || typeof p.a !== 'string' || typeof p.b !== 'string' || !Array.isArray(p.x) || p.x.length % 4 !== 0 || !p.x.length) continue;
    if (!p.x.every((n) => Number.isFinite(n))) continue;
    if (typeof t.shards[p.a] !== 'string' || typeof t.shards[p.b] !== 'string') continue;
    pairs.push({ a: p.a, b: p.b, shared: Number(p.shared) || p.x.length / 4, x: p.x });
  }
  return { version: 1, generated: String(t.generated ?? ''), shards: t.shards as Record<string, string>, pairs };
}

const crossingCache = new WeakMap<SeamTable, Map<string, SeamCrossing[]>>();
/** Crossings usable when travelling from shard `a` into shard `b` (direction flags come from the builder). */
export function seamCrossings(table: SeamTable, a: string, b: string): SeamCrossing[] {
  let index = crossingCache.get(table);
  if (!index) {
    index = new Map();
    for (const p of table.pairs) {
      const ab: SeamCrossing[] = [], ba: SeamCrossing[] = [];
      for (let i = 0; i < p.x.length; i += 4) {
        const c: SeamCrossing = { wayId: p.x[i], lat: p.x[i + 1] / 1e6, lon: p.x[i + 2] / 1e6, rank: p.x[i + 3] & 15, dir: p.x[i + 3] >> 4 };
        if (c.dir === 0 || (c.dir & 1)) ab.push(c);
        if (c.dir === 0 || (c.dir & 2)) ba.push(c);
      }
      index.set(`${p.a}>${p.b}`, ab);
      index.set(`${p.b}>${p.a}`, ba);
    }
    crossingCache.set(table, index);
  }
  return index.get(`${a}>${b}`) ?? [];
}

const inBox = (b: SeamShard['bbox'], p: Pt) => p.lat >= b[0] && p.lat <= b[2] && p.lon >= b[1] && p.lon <= b[3];

/**
 * Shard chains from a shard whose extent contains `from` to one whose extent contains `to`, cheapest first.
 * Only shards whose installed SHA-256 equals the hash the table was built from take part. Extents propose
 * endpoints only; adjacency comes exclusively from proven, direction-checked seams. One chain is proposed per
 * (origin shard, destination shard) pair because extents overlap near borders and only a search can tell which
 * shard really holds the endpoint.
 */
export function seamChains(table: SeamTable, shards: SeamShard[], from: Pt, to: Pt, max = 10, maxLength = 48): string[][] {
  const usable = new Map(shards.filter((s) => table.shards[s.id] === s.sha256).map((s) => [s.id, s]));
  const neighbours = new Map<string, string[]>();
  const link = (a: string, b: string) => { if (seamCrossings(table, a, b).length) neighbours.set(a, [...(neighbours.get(a) ?? []), b]); };
  for (const p of table.pairs) {
    if (!usable.has(p.a) || !usable.has(p.b)) continue;
    link(p.a, p.b); link(p.b, p.a);
  }
  // Entering a graph costs a little, more for large files, so equal-geometry chains prefer small backbone shards.
  const enter = (id: string) => 1000 + ((usable.get(id)?.bytes ?? 0) / 1048576) * 1500;
  const sources = [...usable.values()].filter((s) => inBox(s.bbox, from) && neighbours.has(s.id)).sort((a, b) => (a.bytes ?? 0) - (b.bytes ?? 0)).slice(0, 6);
  const targets = new Set([...usable.values()].filter((s) => inBox(s.bbox, to)).map((s) => s.id));
  if (!sources.length || !targets.size) return [];

  const found: Array<{ chain: string[]; cost: number }> = [];
  for (const source of sources) {
    // Best-first on (distance so far + straight line still to go), so a shard is reached by the entry that is
    // best for the whole trip, not merely the nearest entry.
    const soFar = new Map<string, number>([[source.id, enter(source.id)]]);
    const est = new Map<string, number>([[source.id, enter(source.id) + seamDistM(from, to)]]);
    const pos = new Map<string, Pt>([[source.id, from]]);
    const prev = new Map<string, string>();
    const hops = new Map<string, number>([[source.id, 1]]);
    const done = new Set<string>();
    for (;;) {
      let cur: string | null = null, curEst = Infinity;
      for (const [id, c] of est) if (!done.has(id) && c < curEst) { cur = id; curEst = c; }
      if (cur === null) break;
      done.add(cur);
      const here = pos.get(cur)!, curCost = soFar.get(cur)!;
      if (targets.has(cur) && cur !== source.id) {
        const chain = [cur];
        while (chain[0] !== source.id) chain.unshift(prev.get(chain[0])!);
        found.push({ chain, cost: curEst });
      }
      if ((hops.get(cur) ?? 1) >= maxLength) continue;
      for (const next of neighbours.get(cur) ?? []) {
        if (done.has(next)) continue;
        let pick: SeamCrossing | null = null, pickScore = Infinity;
        for (const x of seamCrossings(table, cur, next)) {
          const score = seamDistM(here, x) + seamDistM(x, to);
          if (score < pickScore) { pickScore = score; pick = x; }
        }
        if (!pick) continue;
        const total = curCost + seamDistM(here, pick) + enter(next);
        const estimate = total + seamDistM(pick, to);
        if (estimate < (est.get(next) ?? Infinity)) {
          soFar.set(next, total); est.set(next, estimate); pos.set(next, pick); prev.set(next, cur); hops.set(next, (hops.get(cur) ?? 1) + 1);
        }
      }
    }
  }
  // Diversity first: the best chain for every (origin graph, destination graph) pair, so a local pack at either end is
  // always proposed even when variants through other states are cheaper. Remaining slots go to the next-best variants.
  const sorted = found.sort((a, b) => a.cost - b.cost), picked = new Map<string, { chain: string[]; cost: number }>(), ends = new Set<string>();
  for (const f of sorted) { const end = `${f.chain[0]}>${f.chain[f.chain.length - 1]}`; if (!ends.has(end)) { ends.add(end); picked.set(f.chain.join('|'), f); } }
  for (const f of sorted) if (!picked.has(f.chain.join('|'))) picked.set(f.chain.join('|'), f);
  return [...picked.values()].slice(0, max).map((f) => f.chain);
}

function bearing(a: Pt, b: Pt): number {
  const y = Math.sin((b.lon - a.lon) * RAD) * Math.cos(b.lat * RAD);
  const x = Math.cos(a.lat * RAD) * Math.sin(b.lat * RAD) - Math.sin(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.cos((b.lon - a.lon) * RAD);
  return Math.atan2(y, x);
}
/** True when the next leg continues in the direction the previous leg arrived (no mid-road reversal). */
function sameHeading(prev: SignedRoute, next: SignedRoute): boolean {
  const n = prev.points.length;
  if (n < 2 || next.points.length < 2) return false;
  let a = n - 2;
  while (a > 0 && seamDistM(prev.points[a], prev.points[n - 1]) < 0.5) a--;
  let b = 1;
  while (b < next.points.length - 1 && seamDistM(next.points[0], next.points[b]) < 0.5) b++;
  const diff = Math.abs(Math.atan2(Math.sin(bearing(prev.points[a], prev.points[n - 1]) - bearing(next.points[0], next.points[b])), Math.cos(bearing(prev.points[a], prev.points[n - 1]) - bearing(next.points[0], next.points[b]))));
  return diff < 75 * RAD;
}

export function mergeSegmentedLegs(legs: SignedRoute[], chain: string[]): SignedRoute {
  const points: Pt[] = [], wayIds: number[] = [], roadNames: string[] = [];
  const junctions: NonNullable<SignedRoute['junctions']> = [];
  let distanceKm = 0, durationMin = 0, nodesExpanded = 0, computeMs = 0;
  for (const leg of legs) {
    const skip = points.length && seamDistM(points[points.length - 1], leg.points[0]) < 5 ? 1 : 0;
    const offset = points.length - skip;
    for (const j of leg.junctions ?? []) junctions.push({ ...j, pointIndex: Math.max(0, j.pointIndex + offset), elapsedMin: j.elapsedMin + durationMin });
    for (let i = skip; i < leg.points.length; i++) points.push(leg.points[i]);
    for (const w of leg.wayIds) if (wayIds[wayIds.length - 1] !== w) wayIds.push(w);
    for (const name of leg.roadNames) if (roadNames[roadNames.length - 1] !== name) roadNames.push(name);
    distanceKm += leg.distanceKm; durationMin += leg.durationMin; nodesExpanded += leg.nodesExpanded; computeMs += leg.computeMs;
  }
  return {
    ok: true, points, wayIds, roadNames, junctions, distanceKm, durationMin, nodesExpanded, computeMs,
    snapFromM: legs[0].snapFromM, snapToM: legs[legs.length - 1].snapToM,
    turnRestrictionsEnforced: legs.every((l) => l.turnRestrictionsEnforced === true), joinedRegions: chain.slice(),
  };
}

/** Nearest crossings first, but always interleave the nearest motorway/trunk crossings so a fast road is examined. */
function orderCandidates(list: SeamCrossing[], ref: Pt, to: Pt): SeamCrossing[] {
  const scored = list.map((x) => ({ x, h: seamDistM(ref, x) + seamDistM(x, to) })).sort((p, q) => p.h - q.h || p.x.rank - q.x.rank);
  const major = scored.filter((c) => c.x.rank <= 1);
  const out: SeamCrossing[] = [], seen = new Set<SeamCrossing>();
  const push = (c?: { x: SeamCrossing }) => { if (c && !seen.has(c.x)) { seen.add(c.x); out.push(c.x); } };
  for (let k = 0; k < 2; k++) { push(scored[k]); push(major[k]); }
  for (const c of scored) push(c);
  return out;
}

/**
 * Route `chain` shard by shard, visiting each shard exactly once and in order, so peak memory is one decoded
 * graph. A small frontier of crossings is carried across each seam and the cheapest combination wins.
 * Returns null when any hand-over cannot be proven on a shared way.
 */
export async function routeSegmentedChain(
  table: SeamTable, chain: string[], from: Pt, to: Pt, deps: SegmentedDeps, stats?: SegmentedStats,
): Promise<SignedRoute | null> {
  if (chain.length < 2) return null;
  const snapM = deps.endpointSnapM ?? 100;
  const keep = Math.max(1, Math.min(4, Math.round(deps.candidates ?? 3)));
  const maxTry = 10, MPS = 27.8;
  let budget = deps.legBudget ?? 600;
  interface State { x: SeamCrossing | null; at: Pt; cost: number; legs: SignedRoute[]; xs: SeamCrossing[] }
  let frontier: State[] = [{ x: null, at: from, cost: 0, legs: [], xs: [] }];

  for (let i = 0; i < chain.length; i++) {
    deps.signal?.throwIfAborted();
    const g = await deps.load(chain[i]);
    if (!g) return null;
    const lastShard = i === chain.length - 1;
    const targets: Array<SeamCrossing | null> = lastShard ? [null] : orderCandidates(seamCrossings(table, chain[i], chain[i + 1]), frontier[0].at, to);
    const limit = i === 0 || lastShard ? snapM : 15;
    const next: State[] = [];
    let tried = 0;
    for (const x of targets) {
      if (next.length >= keep || tried >= maxTry || budget <= 0) break;
      tried++;
      let best: State | null = null;
      for (const s of frontier) {
        if (x && s.x && x.wayId === s.x.wayId && seamDistM(x, s.at) < 1) continue;
        if (budget-- <= 0) break;
        if (stats) stats.legSearches++;
        const leg = deps.routeLeg(g, s.at, x ?? to, limit);
        if (!leg.ok || leg.points.length < 2) continue;
        const end = leg.points[leg.points.length - 1];
        // The leg must arrive ON the published way at the published point, not on a nearby parallel road.
        if (x && (leg.wayIds[leg.wayIds.length - 1] !== x.wayId || seamDistM(end, x) > 3)) continue;
        // ...and must leave the previous crossing on the same way, at the same point, in the same direction.
        if (s.x && !(leg.wayIds[0] === s.x.wayId && seamDistM(leg.points[0], s.at) < 3 && sameHeading(s.legs[s.legs.length - 1], leg))) continue;
        const cost = s.cost + leg.durationMin;
        if (!best || cost < best.cost) best = { x, at: end, cost, legs: [...s.legs, leg], xs: x ? [...s.xs, x] : s.xs };
      }
      if (best) next.push(best);
      if (tried % 3 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    if (!next.length) { if (stats) stats.failedIn = `${chain[i]} (leg ${i + 1}/${chain.length}, ${tried} crossings tried, ${frontier.length} entries)`; return null; }
    next.sort((p, q) => (p.cost + seamDistM(p.at, to) / MPS / 60) - (q.cost + seamDistM(q.at, to) / MPS / 60));
    frontier = next;
  }

  const best = frontier[0];
  if (stats) stats.crossings = best.xs.map((x, i) => ({ from: chain[i], to: chain[i + 1], wayId: x.wayId, lat: x.lat, lon: x.lon }));
  return mergeSegmentedLegs(best.legs, chain);
}

/**
 * Try the proposed chains in order and return the fastest of the first `maxChains` that can be proven.
 * Chain proposals are ranked by straight-line geometry, so the first routable chain is not always the best.
 */
export async function routeBestSegmented(
  table: SeamTable, chains: string[][], from: Pt, to: Pt, deps: SegmentedDeps, maxChains = 3, stats?: SegmentedStats,
): Promise<{ route: SignedRoute; chain: string[] } | null> {
  let best: { route: SignedRoute; chain: string[] } | null = null, proven = 0;
  for (const chain of chains) {
    if (proven >= maxChains) break;
    deps.signal?.throwIfAborted();
    const local: SegmentedStats = { legSearches: 0, crossings: [] };
    const route = await routeSegmentedChain(table, chain, from, to, deps, local);
    if (stats) stats.legSearches += local.legSearches;
    if (!route || route.points.length < 2) continue;
    proven++;
    // The straight hop from the requested point to the road at each end is real time on foot (1.4 m/s = 84 m/min):
    // count it, or a cheap 90 m snap onto an arterial beats the local pack the address actually sits in.
    const total = (r: SignedRoute) => r.durationMin + (r.snapFromM + r.snapToM) / 84;
    if (!best || total(route) < total(best.route)) {
      best = { route, chain };
      if (stats) stats.crossings = local.crossings;
    }
  }
  return best;
}
