/**
 * Pre-computed seam table for installed WNG graph shards → public/routing/seams.json
 *
 *   npx tsx scripts/geofabrik/build-seam-table.ts
 *
 * A "seam" between two shards is the set of ORIGINAL OSM way ids that exist in both graph files with the
 * same geometry (Geofabrik extracts keep whole ways that straddle a boundary, so both neighbours carry them).
 * For every shared way one crossing point is published: the midpoint of the way's longest geometry segment.
 * It lies exactly on the centreline in both shards and never on a junction node, so a leg that ends there in
 * shard A and a leg that starts there in shard B are the same position on the same directed road.
 *
 * Nothing is inferred from bounding boxes and nothing is synthesised: a pair with no shared way has no seam.
 * A way whose published midpoint differs between the two shards by more than 2 m is rejected and counted.
 * Every row is bound to the SHA-256 of the two graph files; the runtime ignores rows whose hashes differ.
 *
 * The table lets the router (src/reference/engine/seamRouter.ts) find a shard chain of any length with a
 * shortest-path search instead of the bounded blind bbox search, and route it one shard at a time.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { decodeShardContainer } from '../../src/lib/shardContainer';
import { decodeSignedRoadGraph, type SignedRoadGraph } from '../../src/reference/engine/geofabrikGraph';

const ROOT = path.resolve(__dirname, '../..');
const routingDir = path.join(ROOT, 'public/routing');
const MAX_PER_PAIR = 40;
const RANK: Record<string, number> = {
  motorway: 0, trunk: 1, primary: 2, secondary: 3, tertiary: 4,
  motorway_link: 5, trunk_link: 6, primary_link: 7, secondary_link: 8, tertiary_link: 9,
};

interface Row { id: string; file: string; bytes: number; sha256: string; installed?: boolean; scope?: string; bbox: [number, number, number, number] }
interface WayHit { lat: number; lon: number; rank: number; seg: number; edge: number; inc: boolean; bits: number }
interface Summary { id: string; sha256: string; bbox: [number, number, number, number]; ways: Map<number, WayHit>; mainShare: number }

const index = JSON.parse(fs.readFileSync(path.join(routingDir, 'index.json'), 'utf8')) as { regions: Row[] };
function graphBytes(r: Row): Buffer | null {
  if (fs.existsSync(path.join(routingDir, r.file))) return fs.readFileSync(path.join(routingDir, r.file));
  if (r.scope !== 'neighborhood' || !/^[a-z0-9-]+-center$/.test(r.id)) return null;
  const container = path.join(ROOT, 'data/neighborhoods', r.id + '.wnz');
  if (fs.existsSync(container)) return decodeShardContainer(fs.readFileSync(container)).payloads.graph ?? null;
  const legacy = path.join(ROOT, 'data/neighborhoods', r.id + '.json');
  return fs.existsSync(legacy) ? Buffer.from(JSON.parse(fs.readFileSync(legacy, 'utf8')).graph, 'base64') : null;
}
const rows = index.regions.filter(r => r.installed === true && typeof r.file === 'string' && /^[a-z0-9-]+\.graph\.bin$/.test(r.file));

function summarize(row: Row): Summary | null {
  const bytes = graphBytes(row);
  if (!bytes) return null;
  if (bytes.length !== row.bytes || createHash('sha256').update(bytes).digest('hex') !== row.sha256) {
    console.warn(`skip ${row.id}: bytes/hash do not match the index`);
    return null;
  }
  const g: SignedRoadGraph = decodeSignedRoadGraph(new Uint8Array(bytes));
  const ways: Summary['ways'] = new Map();
  const cosRef = Math.cos(((row.bbox[0] + row.bbox[2]) / 2) * Math.PI / 180);
  for (let e = 0; e < g.edges; e++) {
    const wid = g.wayId[e];
    if (!(wid > 0)) continue;
    const rank = RANK[g.classes[g.cls[e]]] ?? 10;
    let hit = ways.get(wid);
    if (!hit) { hit = { lat: 0, lon: 0, rank, seg: -1, edge: e, inc: true, bits: 0 }; ways.set(wid, hit); }
    if (rank < hit.rank) hit.rank = rank;
    let la = Math.round(g.lat[g.from[e]] * 1e7), lo = Math.round(g.lon[g.from[e]] * 1e7);
    const visit = (nla: number, nlo: number) => {
      const dy = nla - la, dx = (nlo - lo) * cosRef;
      const seg = dy * dy + dx * dx;
      // Deterministic tie-break so both shards choose the same segment of the same way.
      const mla = (la + nla) / 2, mlo = (lo + nlo) / 2;
      if (seg > hit!.seg + 1e-3 || (Math.abs(seg - hit!.seg) <= 1e-3 && (mla < hit!.lat * 1e7 - 0.5 || (Math.abs(mla - hit!.lat * 1e7) <= 0.5 && mlo < hit!.lon * 1e7)))) {
        hit!.seg = seg; hit!.lat = mla / 1e7; hit!.lon = mlo / 1e7; hit!.edge = e; hit!.inc = nla > la || (nla === la && nlo > lo);
      }
      la = nla; lo = nlo;
    };
    if (g.shapeStart && g.shapeLatDelta && g.shapeLonDelta) {
      let sla = la, slo = lo;
      for (let k = g.shapeStart[e]; k < g.shapeStart[e + 1]; k++) { sla += g.shapeLatDelta[k]; slo += g.shapeLonDelta[k]; visit(sla, slo); }
    }
    visit(Math.round(g.lat[g.to[e]] * 1e7), Math.round(g.lon[g.to[e]] * 1e7));
  }
  // Reachability (node-based, turn restrictions ignored): F = nodes reachable from the main network's hub,
  // B = nodes that can reach it. A crossing is usable in a travel direction only if its edge can be ENTERED
  // from the main network of the shard being left and can EXIT into the main network of the shard being entered.
  const N = g.nodes, head = (arc: number) => ((arc & 1) ? g.from[arc >> 1] : g.to[arc >> 1]);
  const fwdOk = new Uint8Array(g.edges), revOk = new Uint8Array(g.edges);
  const revStart = new Uint32Array(N + 1);
  for (let n = 0; n < N; n++) for (let k = g.adjStart[n]; k < g.adjStart[n + 1]; k++) {
    const arc = g.adjArc[k];
    if (arc & 1) revOk[arc >> 1] = 1; else fwdOk[arc >> 1] = 1;
    revStart[head(arc) + 1]++;
  }
  for (let n = 0; n < N; n++) revStart[n + 1] += revStart[n];
  const revTail = new Uint32Array(revStart[N]), fill = revStart.slice(0, N);
  for (let n = 0; n < N; n++) for (let k = g.adjStart[n]; k < g.adjStart[n + 1]; k++) revTail[fill[head(g.adjArc[k])]++] = n;
  const bfs = (start: number, forward: boolean) => {
    const seen = new Uint8Array(N), queue = new Uint32Array(N);
    let qh = 0, qt = 0, count = 1;
    seen[start] = 1; queue[qt++] = start;
    while (qh < qt) {
      const n = queue[qh++];
      if (forward) { for (let k = g.adjStart[n]; k < g.adjStart[n + 1]; k++) { const m = head(g.adjArc[k]); if (!seen[m]) { seen[m] = 1; queue[qt++] = m; count++; } } }
      else { for (let k = revStart[n]; k < revStart[n + 1]; k++) { const m = revTail[k]; if (!seen[m]) { seen[m] = 1; queue[qt++] = m; count++; } } }
    }
    return { seen, count };
  };
  let F = new Uint8Array(N), B = new Uint8Array(N), bestMain = 0;
  for (let t = 0; t < 8 && bestMain < N * 0.5; t++) {
    let start = Math.floor(((t + 0.5) / 8) * N);
    while (start < N - 1 && g.adjStart[start + 1] === g.adjStart[start]) start++;
    const f = bfs(start, true);
    if (f.count <= bestMain) continue;
    const b = bfs(start, false);
    let both = 0;
    for (let n = 0; n < N; n++) if (f.seen[n] && b.seen[n]) both++;
    if (both > bestMain) { bestMain = both; F = f.seen; B = b.seen; }
  }
  for (const hit of ways.values()) {
    const e = hit.edge, u = g.from[e], v = g.to[e];
    const fwdEnter = fwdOk[e] && F[u] ? 1 : 0, fwdExit = fwdOk[e] && B[v] ? 1 : 0, revEnter = revOk[e] && F[v] ? 1 : 0, revExit = revOk[e] && B[u] ? 1 : 0;
    // bits: 1 enter & 2 exit travelling in increasing lat/lon order along the segment; 4 enter & 8 exit the other way.
    hit.bits = hit.inc ? (fwdEnter | fwdExit << 1 | revEnter << 2 | revExit << 3) : (revEnter | revExit << 1 | fwdEnter << 2 | fwdExit << 3);
  }
  return { id: row.id, sha256: row.sha256, bbox: row.bbox, ways, mainShare: N ? bestMain / N : 0 };
}

const metres = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
  const dy = (a.lat - b.lat) * 111320, dx = (a.lon - b.lon) * 111320 * Math.cos(a.lat * Math.PI / 180);
  return Math.hypot(dx, dy);
};
const near = (a: Summary['bbox'], b: Summary['bbox'], pad = 0.75) => a[0] - pad <= b[2] && b[0] - pad <= a[2] && a[1] - pad <= b[3] && b[1] - pad <= a[3];

const summaries: Summary[] = [];
for (const row of rows) { const s = summarize(row); if (s) summaries.push(s); }
summaries.sort((a, b) => a.id.localeCompare(b.id));

const pairs: Array<{ a: string; b: string; shared: number; kept: number; rejected: number; unreachable: number; ab: number; ba: number; x: number[] }> = [];
let rejectedTotal = 0, unreachableTotal = 0;
for (let i = 0; i < summaries.length; i++) for (let j = i + 1; j < summaries.length; j++) {
  const A = summaries[i], B = summaries[j];
  if (!near(A.bbox, B.bbox)) continue;
  const [small, large] = A.ways.size <= B.ways.size ? [A, B] : [B, A];
  const hits: Array<{ wayId: number; lat: number; lon: number; rank: number; dir: number }> = [];
  let shared = 0, rejected = 0, unreachable = 0;
  for (const wid of small.ways.keys()) {
    if (!large.ways.has(wid)) continue;
    const wa = A.ways.get(wid)!, wb = B.ways.get(wid)!;
    shared++;
    if (wa.seg <= 0 || metres(wa, wb) > 2 || wa.inc !== wb.inc) { rejected++; continue; }
    const ab = ((wa.bits & 1) && (wb.bits & 2)) || ((wa.bits & 4) && (wb.bits & 8));
    const ba = ((wb.bits & 1) && (wa.bits & 2)) || ((wb.bits & 4) && (wa.bits & 8));
    const dir = (ab ? 1 : 0) | (ba ? 2 : 0);
    if (!dir) { unreachable++; continue; }
    hits.push({ wayId: wid, lat: wa.lat, lon: wa.lon, rank: Math.min(wa.rank, wb.rank, 15), dir });
  }
  if (!shared) continue;
  rejectedTotal += rejected; unreachableTotal += unreachable;
  hits.sort((p, q) => p.rank - q.rank || p.wayId - q.wayId);
  // Keep the best-classed crossings separately for each travel direction so neither direction is starved.
  const keptSet = new Set([...hits.filter((h) => h.dir & 1).slice(0, MAX_PER_PAIR), ...hits.filter((h) => h.dir & 2).slice(0, MAX_PER_PAIR)]);
  const kept = hits.filter((h) => keptSet.has(h));
  if (!kept.length) continue;
  pairs.push({ a: A.id, b: B.id, shared, kept: kept.length, rejected, unreachable, ab: kept.filter((h) => h.dir & 1).length, ba: kept.filter((h) => h.dir & 2).length,
    x: kept.flatMap((p) => [p.wayId, Math.round(p.lat * 1e6), Math.round(p.lon * 1e6), p.rank + 16 * p.dir]) });
}

// Connected components of the seam graph, so the ledger can state honestly which shards are islands.
const parent = new Map(summaries.map((s) => [s.id, s.id]));
const find = (x: string): string => { let r = x; while (parent.get(r) !== r) r = parent.get(r)!; parent.set(x, r); return r; };
for (const p of pairs) parent.set(find(p.a), find(p.b));
const groups = new Map<string, string[]>();
for (const s of summaries) { const r = find(s.id); groups.set(r, [...(groups.get(r) ?? []), s.id]); }
const components = [...groups.values()].sort((a, b) => b.length - a.length);

const table = {
  version: 1,
  generated: new Date().toISOString(),
  note: 'Seams are exact shared OSM way ids with matching geometry in both graph files. x = flat [wayId, lat·1e6, lon·1e6, classRank + 16·dir] per crossing (midpoint of the longest segment of that way); dir bit 1 = usable travelling a→b, bit 2 = b→a, proven by reachability from and to the main connected network of each file (turn restrictions ignored). Rows are valid only for the listed graph SHA-256 values. A seam is not proof of legal border access, opening hours or a current closure.',
  shards: Object.fromEntries(summaries.map((s) => [s.id, s.sha256])),
  mainNetworkShare: Object.fromEntries(summaries.map((s) => [s.id, +s.mainShare.toFixed(4)])),
  rejectedGeometry: rejectedTotal,
  unreachableCrossings: unreachableTotal,
  components: components.map((ids) => ids.length),
  islands: components.filter((ids) => ids.length === 1).map((ids) => ids[0]),
  pairs,
};
const out = path.join(routingDir, 'seams.json');
fs.writeFileSync(out, JSON.stringify(table) + '\n');
console.log(JSON.stringify({ shards: summaries.length, pairs: pairs.length, crossings: pairs.reduce((n, p) => n + p.kept, 0), rejectedGeometry: rejectedTotal, unreachable: unreachableTotal, largestComponent: components[0]?.length ?? 0, components: components.length, islands: table.islands, bytes: fs.statSync(out).size }));
