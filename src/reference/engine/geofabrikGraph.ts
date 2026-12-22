/**
 * geofabrikGraph.ts — decoder and A* router for Geofabrik-derived signed-road graphs
 * (supports WNG1 v1, v2, and lossless contracted WNG1 v3 with exact intermediate shape preservation + multi-state handoff).
 */
import { inflateSync } from 'fflate';
import { edgeSearchBlocks } from './edgeSearchBlocks';
import type { ComputedRoute, RouteManeuver, RouteProfile } from '../types/navigation';
import { getGeofabrikCatalog, type GeofabrikRegionCatalog } from './tigerStreets';
import { countryForArea } from './regionCountry';
import { BORDER_WINDOW_IDS, type OfflineCorridor } from '../data/offlineCorridors';
import { MAP_CACHE } from './deviceLibrary';
import { readBounded } from '../../lib/boundedFetch';
import { hasUnverifiedGoldenApproach } from './routingSupport';

const MAGIC = 'WNG1';
const FLAG_FORWARD_ONLY = 1;
const FLAG_REVERSE_ONLY = 8;
// WNG3 stores speeds up to 160 km/h (and legacy shards use Uint8). The heuristic
// must never assume a lower speed than an edge, or A* can return a suboptimal path.
// 255 km/h is a conservative upper bound for every encoded Uint8 speed.
const HEURISTIC_MAX_KPH = 255;

import { parseSeamTable, routeBestSegmented, seamChains, type SeamTable } from './seamRouter';

export interface SignedRoadGraph {
  region: string;
  version: number;
  nodes: number;
  edges: number;
  shapePoints: number;
  bbox: [number, number, number, number];
  classes: string[];
  strings: string[];
  lat: Float64Array;
  lon: Float64Array;
  from: Uint32Array;
  to: Uint32Array;
  distM: Float64Array;
  speedKph: Uint8Array;
  flags: Uint8Array;
  cls: Uint8Array;
  nameIdx: Uint32Array;
  refIdx: Uint32Array;
  wayId: Float64Array;
  /** Optional WNG3 exact interior shape vertices per contracted edge (delta-decoded on reconstruction). */
  shapeStart?: Uint32Array;
  shapeLatDelta?: Int32Array;
  shapeLonDelta?: Int32Array;
  /** CSR of traversable arcs. Arc value = edgeIndex * 2 + direction (0 = from→to, 1 = to→from). */
  adjStart: Uint32Array;
  adjArc: Uint32Array;
  /** Nodes incident to any edge, including one-way sinks with no outgoing arcs. */
  incident?: Uint8Array;
  /** WNG v4: resolved simple via-node turn restrictions, enforced by the edge-based router. */
  restrictions?: TurnRestrictionTable;
}

/** (via junction, from edge, to edge, kind) triples. kind 0 = prohibited ("no_*"), 1 = mandatory ("only_*"). */
export interface TurnRestrictionTable {
  count: number;
  via: Uint32Array;
  from: Uint32Array;
  to: Uint32Array;
  kind: Uint8Array;
  /** Triple indices grouped by the edge the vehicle arrives on. */
  byFromEdge: Map<number, number[]>;
  /** Source relation counts from the builder (enforced vs recorded-only), for honest UI labels. */
  stats?: { relations: number; enforced: number; viaWay: number; conditional: number; excepted: number; unresolved: number; ignoredType: number };
}

interface SignedJunction {
  pointIndex: number;
  roadName: string;
  highway: string;
  previousHighway: string;
  approachWayId?: number;
  approachDirection: 1 | -1;
  elapsedMin: number;
}

export interface SignedRoute {
  /** True when the route was searched edge-based with WNG v4 via-node turn restrictions enforced. */
  turnRestrictionsEnforced?: boolean;
  /** Participating WNG shards, ordered from origin to destination. */
  joinedRegions?: string[];
  junctions?: SignedJunction[];
  /** Directed arc sequence (edge*2+dir) — used by scripts/test-turn-restrictions.mjs to audit legality. */
  arcSequence?: number[];
  ok: true;
  distanceKm: number;
  durationMin: number;
  points: Array<{ lat: number; lon: number }>;
  wayIds: number[];
  roadNames: string[];
  snapFromM: number;
  snapToM: number;
  nodesExpanded: number;
  computeMs: number;
}

export interface RouteFailure {
  ok: false;
  reason: 'NO_GRAPH' | 'NO_PATH' | 'SNAP_TOO_FAR';
  detail: string;
}

export function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371008.8;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dp = p2 - p1;
  const dl = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Decodes deflated WNG1 (v1, v2, or lossless contracted v3) bytes into typed arrays and CSR traversal index. */
export function decodeSignedRoadGraph(packed: Uint8Array): SignedRoadGraph {
  const raw = inflateSync(packed);
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const magic = String.fromCharCode(raw[0], raw[1], raw[2], raw[3]);
  if (magic !== MAGIC) throw new Error(`Not a WNG1 graph (magic ${magic}).`);
  const headerLen = view.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(raw.subarray(8, 8 + headerLen))) as {
    region: string;
    nodes: number;
    edges: number;
    shapePoints?: number;
    bbox: [number, number, number, number];
    classes: string[];
    strings: string[];
    version?: number;
    wayTable?: number;
    restrictions?: number;
    restrictionStats?: TurnRestrictionTable['stats'];
  };
  const ver = header.version ?? 1;
  const N = header.nodes;
  const E = header.edges;
  const S = header.shapePoints ?? 0;
  let p = 8 + headerLen;
  // WNG v5: each section = LEB128 length + varint stream; decoded to the exact v4 typed arrays (bit-identical).
  const KINDS_V5 = ['z', 'z', 'z', 'z', 'u', 'b', 'b', 'b', 'u', 'u', 'z', 'zf', 'u', 's2', 's2', 'u', 'u', 'u', 'b'];
  let v5Section = 0;
  let v5ShapeCounts: Uint16Array | null = null;
  const readVarint = (buf: Uint8Array, pos: { i: number }): number => {
    let value = 0, mul = 1, byte: number;
    do { byte = buf[pos.i++]; value += (byte & 0x7f) * mul; mul *= 128; } while (byte & 0x80);
    return value;
  };
  const unzig = (v: number) => (v % 2 === 1 ? -(v + 1) / 2 : v / 2);
  const takeV5 = <T extends ArrayBufferView>(Ctor: new (b: ArrayBuffer) => T, count: number, bytesPer: number): T => {
    const lenPos = { i: p };
    const len = readVarint(raw, lenPos);
    const data = raw.subarray(lenPos.i, lenPos.i + len);
    p = lenPos.i + len;
    const kind = KINDS_V5[v5Section++];
    const out = new Ctor(new ArrayBuffer(Math.max(0, count * bytesPer)));
    const arr = out as unknown as { [i: number]: number; length: number };
    const pos = { i: 0 };
    if (kind === 'b') {
      (out as unknown as Uint8Array).set(data.subarray(0, count));
    } else if (kind === 'u') {
      for (let i = 0; i < count; i++) arr[i] = readVarint(data, pos);
    } else if (kind === 'z') {
      for (let i = 0; i < count; i++) arr[i] = unzig(readVarint(data, pos));
    } else if (kind === 'zf') {
      let acc = 0;
      for (let i = 0; i < count; i++) { acc += unzig(readVarint(data, pos)); arr[i] = acc; }
    } else if (kind === 's2') {
      const counts = v5ShapeCounts;
      if (!counts) throw new Error('WNG v5: shape counts missing before shape section');
      let k = 0;
      for (let e = 0; e < counts.length; e++) {
        let prevD = 0;
        for (let j = 0; j < counts[e]; j++, k++) {
          const d = j === 0 ? unzig(readVarint(data, pos)) : prevD + unzig(readVarint(data, pos));
          arr[k] = d;
          prevD = d;
        }
      }
      if (k !== count) throw new Error('WNG v5: shape vertex count mismatch');
    }
    if (v5Section === 13) v5ShapeCounts = out as unknown as Uint16Array;
    return out;
  };
  const take = <T extends ArrayBufferView>(Ctor: new (b: ArrayBuffer) => T, count: number, bytesPer: number): T => {
    if (ver >= 5) return takeV5(Ctor, count, bytesPer);
    const bytes = count * bytesPer;
    const copy = raw.slice(p, p + bytes);
    p += bytes + ((8 - (bytes % 8)) % 8);
    return new Ctor(copy.buffer as ArrayBuffer);
  };

  const latI = take(Int32Array as unknown as new (b: ArrayBuffer) => Int32Array, N, 4);
  const lonI = take(Int32Array as unknown as new (b: ArrayBuffer) => Int32Array, N, 4);

  let from: Uint32Array;
  let to: Uint32Array;
  if (ver >= 3) {
    const fromD = take(Int32Array as unknown as new (b: ArrayBuffer) => Int32Array, E, 4);
    const toD = take(Int32Array as unknown as new (b: ArrayBuffer) => Int32Array, E, 4);
    from = new Uint32Array(E);
    to = new Uint32Array(E);
    let pf = 0, pt = 0;
    for (let i = 0; i < E; i++) {
      pf += fromD[i];
      pt += toD[i];
      from[i] = pf >>> 0;
      to[i] = pt >>> 0;
    }
  } else {
    from = take(Uint32Array, E, 4);
    to = take(Uint32Array, E, 4);
  }

  const distDm = take(Uint32Array, E, 4);
  const speedKph = take(Uint8Array, E, 1);
  const flags = take(Uint8Array, E, 1);
  const cls = take(Uint8Array, E, 1);
  const nameIdx = take(Uint32Array, E, 4);
  const refIdx = take(Uint32Array, E, 4);

  let wayId: Float64Array;
  if (ver >= 3) {
    const wayD = take(Int32Array as unknown as new (b: ArrayBuffer) => Int32Array, E, 4);
    const table = take(Float64Array, header.wayTable ?? 0, 8);
    wayId = new Float64Array(E);
    let pw = 0;
    for (let e = 0; e < E; e++) {
      pw += wayD[e];
      wayId[e] = table[pw];
    }
  } else if (ver >= 2) {
    const wayIdx = take(Uint32Array, E, 4);
    const table = take(Float64Array, header.wayTable ?? 0, 8);
    wayId = new Float64Array(E);
    for (let e = 0; e < E; e++) wayId[e] = table[wayIdx[e]];
  } else {
    wayId = take(Float64Array, E, 8);
  }

  let shapeStart: Uint32Array | undefined;
  let shapeLatDelta: Int32Array | undefined;
  let shapeLonDelta: Int32Array | undefined;
  if (ver >= 3) {
    const shapeCount = take(Uint16Array, E, 2);
    shapeLatDelta = take(Int32Array as unknown as new (b: ArrayBuffer) => Int32Array, S, 4);
    shapeLonDelta = take(Int32Array as unknown as new (b: ArrayBuffer) => Int32Array, S, 4);
    shapeStart = new Uint32Array(E + 1);
    let acc = 0;
    for (let e = 0; e < E; e++) {
      shapeStart[e] = acc;
      acc += shapeCount[e];
    }
    shapeStart[E] = acc;
  }

  let restrictions: TurnRestrictionTable | undefined;
  if (ver >= 4) {
    const R = header.restrictions ?? 0;
    const rVia = take(Uint32Array, R, 4);
    const rFrom = take(Uint32Array, R, 4);
    const rTo = take(Uint32Array, R, 4);
    const rKind = take(Uint8Array, R, 1);
    const byFromEdge = new Map<number, number[]>();
    for (let i = 0; i < R; i++) {
      const list = byFromEdge.get(rFrom[i]);
      if (list) list.push(i); else byFromEdge.set(rFrom[i], [i]);
    }
    restrictions = { count: R, via: rVia, from: rFrom, to: rTo, kind: rKind, byFromEdge, stats: header.restrictionStats };
  }

  const lat = new Float64Array(N);
  const lon = new Float64Array(N);
  if (ver >= 2) {
    let pa = 0, po = 0;
    for (let i = 0; i < N; i++) {
      pa += latI[i];
      po += lonI[i];
      lat[i] = pa / 1e7;
      lon[i] = po / 1e7;
    }
  } else {
    for (let i = 0; i < N; i++) {
      lat[i] = latI[i] / 1e7;
      lon[i] = lonI[i] / 1e7;
    }
  }

  const distM = new Float64Array(E);
  for (let i = 0; i < E; i++) distM[i] = distDm[i] / 10;

  // Build CSR adjacency
  const degree = new Uint32Array(N);
  const incident = new Uint8Array(N);
  let totalArcs = 0;
  for (let e = 0; e < E; e++) {
    incident[from[e]] = 1;
    incident[to[e]] = 1;
    const f = flags[e];
    if ((f & FLAG_REVERSE_ONLY) === 0) { degree[from[e]]++; totalArcs++; }
    if ((f & FLAG_FORWARD_ONLY) === 0) { degree[to[e]]++; totalArcs++; }
  }
  const adjStart = new Uint32Array(N + 1);
  for (let i = 0; i < N; i++) adjStart[i + 1] = adjStart[i] + degree[i];
  const cursor = adjStart.slice(0, N);
  const adjArc = new Uint32Array(totalArcs);
  for (let e = 0; e < E; e++) {
    const f = flags[e];
    if ((f & FLAG_REVERSE_ONLY) === 0) adjArc[cursor[from[e]]++] = e * 2;
    if ((f & FLAG_FORWARD_ONLY) === 0) adjArc[cursor[to[e]]++] = e * 2 + 1;
  }

  return {
    region: header.region,
    version: ver,
    nodes: N,
    edges: E,
    shapePoints: S,
    bbox: header.bbox,
    classes: header.classes,
    strings: header.strings,
    lat,
    lon,
    from,
    to,
    distM,
    speedKph,
    flags,
    cls,
    nameIdx,
    refIdx,
    wayId,
    shapeStart,
    shapeLatDelta,
    shapeLonDelta,
    adjStart,
    adjArc,
    incident,
    restrictions,
  };
}

/** True when the turn from arc `a` (arriving at node `n`) onto arc `b` is illegal under the embedded restrictions
 * or is a same-edge U-turn at a node that offers any other exit. */
export function turnBlocked(g: SignedRoadGraph, a: number, b: number, n: number): boolean {
  const ea = a >> 1;
  const eb = b >> 1;
  // At dead ends a reversal can be necessary, but an explicit no_u_turn still applies.
  if (ea === eb && g.adjStart[n + 1] - g.adjStart[n] > 1) return true;
  const rt = g.restrictions;
  if (!rt) return false;
  const list = rt.byFromEdge.get(ea);
  if (!list) return false;
  let hasOnly = false;
  let onlyAllowsB = false;
  for (let i = 0; i < list.length; i++) {
    const idx = list[i];
    if (rt.via[idx] !== n) continue;
    if (rt.kind[idx] === 0) {
      if (rt.to[idx] === eb) return true;
    } else {
      hasOnly = true;
      if (rt.to[idx] === eb) onlyAllowsB = true;
    }
  }
  return hasOnly && !onlyAllowsB;
}

export function snapToGraph(g: SignedRoadGraph, lat: number, lon: number): { node: number; distM: number } | null {
  let best = -1;
  let bestD = Infinity;
  const cos = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  for (let i = 0; i < g.nodes; i++) {
    if (g.incident && !g.incident[i]) continue;
    const dLat = g.lat[i] - lat;
    if (Math.abs(dLat) > 0.15) continue;
    const dLon = (g.lon[i] - lon) * cos;
    if (Math.abs(dLon) > 0.15) continue;
    const approx = dLat * dLat + dLon * dLon;
    if (approx < bestD) {
      bestD = approx;
      best = i;
    }
  }
  if (best < 0) {
    // Fallback full scan if point is further than 0.15°
    for (let i = 0; i < g.nodes; i++) {
      if (g.incident && !g.incident[i]) continue;
      const d = haversineM(lat, lon, g.lat[i], g.lon[i]);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best >= 0 ? { node: best, distM: bestD } : null;
  }
  return { node: best, distM: haversineM(lat, lon, g.lat[best], g.lon[best]) };
}

class MinHeap {
  keys: Float64Array;
  vals: Int32Array;
  size = 0;
  constructor(cap: number) {
    this.keys = new Float64Array(cap);
    this.vals = new Int32Array(cap);
  }
  push(key: number, val: number): void {
    if (this.size >= this.keys.length) {
      const k2 = new Float64Array(this.keys.length * 2);
      const v2 = new Int32Array(this.vals.length * 2);
      k2.set(this.keys);
      v2.set(this.vals);
      this.keys = k2;
      this.vals = v2;
    }
    let i = this.size++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] <= key) break;
      this.keys[i] = this.keys[p];
      this.vals[i] = this.vals[p];
      i = p;
    }
    this.keys[i] = key;
    this.vals[i] = val;
  }
  pop(): { key: number; val: number } {
    const top = { key: this.keys[0], val: this.vals[0] };
    const last = --this.size;
    const key = this.keys[last];
    const val = this.vals[last];
    let i = 0;
    for (;;) {
      let c = i * 2 + 1;
      if (c >= last) break;
      if (c + 1 < last && this.keys[c + 1] < this.keys[c]) c++;
      if (this.keys[c] >= key) break;
      this.keys[i] = this.keys[c];
      this.vals[i] = this.vals[c];
      i = c;
    }
    this.keys[i] = key;
    this.vals[i] = val;
    return top;
  }
}

/** Expand exact 1:1 shape points for a traversed arc (forward or reverse) without any fidelity loss. */
function appendArcPoints(g: SignedRoadGraph, arc: number, points: Array<{ lat: number; lon: number }>): void {
  const e = arc >> 1;
  const rev = (arc & 1) === 1;
  const dest = rev ? g.from[e] : g.to[e];
  if (g.shapeStart && g.shapeLatDelta && g.shapeLonDelta) {
    const s0 = g.shapeStart[e];
    const s1 = g.shapeStart[e + 1];
    if (s1 > s0) {
      // Forward delta chain starts from g.from[e]
      let la = Math.round(g.lat[g.from[e]] * 1e7);
      let lo = Math.round(g.lon[g.from[e]] * 1e7);
      const count = s1 - s0;
      if (!rev) {
        for (let k = s0; k < s1; k++) {
          la += g.shapeLatDelta[k];
          lo += g.shapeLonDelta[k];
          points.push({ lat: la / 1e7, lon: lo / 1e7 });
        }
      } else {
        const tmp: Array<{ lat: number; lon: number }> = new Array(count);
        for (let k = 0; k < count; k++) {
          la += g.shapeLatDelta[s0 + k];
          lo += g.shapeLonDelta[s0 + k];
          tmp[k] = { lat: la / 1e7, lon: lo / 1e7 };
        }
        for (let k = count - 1; k >= 0; k--) points.push(tmp[k]);
      }
    }
  }
  points.push({ lat: g.lat[dest], lon: g.lon[dest] });
}

function saveJunction(out: SignedJunction[], points: RoutePoint[], before: { g: SignedRoadGraph; arc: number } | null, g: SignedRoadGraph, arc: number, elapsedMin: number): void {
  if (!before || out.length >= 1200) return;
  const prior = before.arc >> 1, edge = arc >> 1;
  if (before.g.wayId[prior] === g.wayId[edge]) return;
  const previousHighway = before.g.classes[before.g.cls[prior]], highway = g.classes[g.cls[edge]];
  const roadName = g.strings[g.nameIdx[edge]] || g.strings[g.refIdx[edge]] || `OSM way ${g.wayId[edge]}`;
  out.push({ pointIndex: points.length - 1, roadName, highway, previousHighway, elapsedMin,
    approachWayId: before.g.wayId[prior] > 0 ? before.g.wayId[prior] : undefined, approachDirection: (before.arc & 1) ? -1 : 1 });
}

/** Time-optimal A* on the signed network. Costs are seconds; heuristic is great-circle time at HEURISTIC_MAX_KPH. */
interface EdgeSearchState { gScore: Float64Array; prevArc: Int32Array; stamp: Uint32Array; closedGen: Uint32Array; nextGen: () => number }
const edgeStates = new WeakMap<SignedRoadGraph, EdgeSearchState>();
function edgeSearchState(g: SignedRoadGraph): EdgeSearchState {
  let st = edgeStates.get(g);
  if (!st) {
    const A = g.edges * 2;
    let gen = 0;
    const s: EdgeSearchState = {
      gScore: new Float64Array(A), prevArc: new Int32Array(A), stamp: new Uint32Array(A), closedGen: new Uint32Array(A),
      nextGen: () => {
        gen++;
        if (gen >= 0xfffffff0) { gen = 1; s.stamp.fill(0); s.closedGen.fill(0); }
        return gen;
      },
    };
    st = s;
    edgeStates.set(g, st);
  }
  return st;
}

export function routeSignedNetwork(
  g: SignedRoadGraph,
  from: { lat: number; lon: number },
  to: { lat: number; lon: number },
  maxSnapM = 5000,
): SignedRoute | RouteFailure {
  const t0 = performance.now();
  const sFrom = snapToGraph(g, from.lat, from.lon);
  const sTo = snapToGraph(g, to.lat, to.lon);
  if (!sFrom || !sTo) return { ok: false, reason: 'NO_GRAPH', detail: 'Graph has no edges.' };
  if (sFrom.distM > maxSnapM || sTo.distM > maxSnapM) {
    return {
      ok: false,
      reason: 'SNAP_TOO_FAR',
      detail: `Endpoint is ${Math.round(Math.max(sFrom.distM, sTo.distM))} m from the signed network (limit ${maxSnapM} m).`,
    };
  }
  const start = sFrom.node;
  const goal = sTo.node;
  const hMax = HEURISTIC_MAX_KPH / 3.6;
  const h = (n: number) => haversineM(g.lat[n], g.lon[n], g.lat[goal], g.lon[goal]) / hMax;

  const arcSeconds = (e: number) => g.distM[e] / (Math.max(10, g.speedKph[e]) / 3.6);
  const headOf = (arc: number) => ((arc & 1) === 0 ? g.to[arc >> 1] : g.from[arc >> 1]);
  const tailOf = (arc: number) => ((arc & 1) === 0 ? g.from[arc >> 1] : g.to[arc >> 1]);
  let expanded = 0;
  const arcs: number[] = [];
  const turnAware = !!g.restrictions && g.restrictions.count > 0;

  if (start !== goal && turnAware) {
    // Edge-based A*: the search state is the arc the vehicle is travelling on, so "no_left_turn", "only_straight_on"
    // and same-edge U-turns can be rejected at expansion time instead of being ignored by a node-based search.
    // Pooled, generation-stamped state: allocated once per graph (13 B/arc) and never cleared between searches,
    // so a 2 km query on a 2.5 M-edge state touches only the arcs it expands (no 65 MB fill / GC churn per route).
    const st = edgeSearchState(g);
    const gen = st.nextGen();
    const { gScore, prevArc, stamp, closedGen } = st;
    const touched = (a: number) => stamp[a] === gen;
    const open = new MinHeap(1 << 14);
    for (let k = g.adjStart[start]; k < g.adjStart[start + 1]; k++) {
      const arc = g.adjArc[k];
      stamp[arc] = gen; prevArc[arc] = -1;
      gScore[arc] = arcSeconds(arc >> 1);
      open.push(gScore[arc] + h(headOf(arc)), arc);
    }
    let goalArc = -1;
    while (open.size) {
      const { val: arc } = open.pop();
      if (closedGen[arc] === gen) continue;
      closedGen[arc] = gen;
      expanded++;
      const node = headOf(arc);
      if (node === goal) { goalArc = arc; break; }
      for (let k = g.adjStart[node]; k < g.adjStart[node + 1]; k++) {
        const next = g.adjArc[k];
        if (closedGen[next] === gen || turnBlocked(g, arc, next, node)) continue;
        const tentative = gScore[arc] + arcSeconds(next >> 1);
        if (!touched(next) || tentative < gScore[next]) {
          stamp[next] = gen;
          gScore[next] = tentative;
          prevArc[next] = arc;
          open.push(tentative + h(headOf(next)), next);
        }
      }
    }
    if (goalArc < 0) {
      return { ok: false, reason: 'NO_PATH', detail: 'No legal path (turn restrictions enforced) on the road network between the snapped endpoints.' };
    }
    for (let a = goalArc; a >= 0; a = prevArc[a]) arcs.push(a);
    arcs.reverse();
    if (arcs.length && tailOf(arcs[0]) !== start) {
      return { ok: false, reason: 'NO_PATH', detail: 'Internal path reconstruction mismatch.' };
    }
  } else if (start !== goal) {
    const gScore = new Float64Array(g.nodes).fill(Infinity);
    const prevArc = new Int32Array(g.nodes).fill(-1);
    const closed = new Uint8Array(g.nodes);
    const open = new MinHeap(1 << 14);
    gScore[start] = 0;
    open.push(h(start), start);
    let found = false;
    while (open.size && !found) {
      const { val: node } = open.pop();
      if (closed[node]) continue;
      closed[node] = 1;
      expanded++;
      if (node === goal) { found = true; break; }
      for (let k = g.adjStart[node]; k < g.adjStart[node + 1]; k++) {
        const arc = g.adjArc[k];
        const e = arc >> 1;
        const other = (arc & 1) === 0 ? g.to[e] : g.from[e];
        if (closed[other]) continue;
        const tentative = gScore[node] + arcSeconds(e);
        if (tentative < gScore[other]) {
          gScore[other] = tentative;
          prevArc[other] = arc;
          open.push(tentative + h(other), other);
        }
      }
    }
    if (!found) {
      return { ok: false, reason: 'NO_PATH', detail: 'No traversable path on the signed network between the snapped endpoints.' };
    }
    for (let n = goal; n !== start; ) {
      const arc = prevArc[n];
      arcs.push(arc);
      n = tailOf(arc);
    }
    arcs.reverse();
  }

  const points: Array<{ lat: number; lon: number }> = [{ lat: g.lat[start], lon: g.lon[start] }];
  const wayIds: number[] = [];
  const roadNames: string[] = [];
  const junctions: SignedJunction[] = [];
  let previous: { g: SignedRoadGraph; arc: number } | null = null;
  let distM = sFrom.distM + sTo.distM;
  let seconds = 0;
  for (const arc of arcs) {
    const e = arc >> 1;
    saveJunction(junctions, points, previous, g, arc, seconds / 60);
    previous = { g, arc };
    appendArcPoints(g, arc, points);
    distM += g.distM[e];
    seconds += g.distM[e] / (Math.max(10, g.speedKph[e]) / 3.6);
    const wid = g.wayId[e];
    if (wayIds[wayIds.length - 1] !== wid) wayIds.push(wid);
    const label = g.strings[g.refIdx[e]] || g.strings[g.nameIdx[e]];
    if (label && roadNames[roadNames.length - 1] !== label) roadNames.push(label);
  }
  return {
    ok: true,
    distanceKm: Math.round(distM / 10) / 100,
    durationMin: Math.round((seconds / 60) * 10) / 10,
    points,
    wayIds,
    roadNames,
    snapFromM: Math.round(sFrom.distM),
    snapToM: Math.round(sTo.distM),
    nodesExpanded: expanded,
    computeMs: Math.round((performance.now() - t0) * 10) / 10,
    turnRestrictionsEnforced: turnAware,
    arcSequence: arcs,
    junctions,
  };
}

type EdgeSnap = {
  edge: number;
  node: number | null;
  point: RoutePoint;
  distanceM: number;
  position: number;
  fraction: number;
  shape: RoutePoint[];
};

/** Project to the nearest traversable centreline. Scan in place; only materialize the
 * winning edge's shape so this does not retain a second spatial index on compact devices. */
function snapToCentreline(g: SignedRoadGraph, allowed: Uint8Array, target: RoutePoint, limitM: number): EdgeSnap | null {
  const cos = Math.max(0.01, Math.cos(target.lat * Math.PI / 180));
  const scale = 111_195;
  const latPad = (limitM + 2) / scale, lonPad = latPad / cos;
  let best = (limitM + 2) ** 2, edge = -1, point = target, position = 0;
  const blocks = edgeSearchBlocks(g);
  for (let e = 0; e < g.edges; e++) {
    if (blocks && e % blocks.stride === 0) {
      const i = (e / blocks.stride) * 4, b = blocks.bounds;
      if (b[i] > target.lat + latPad || b[i+2] < target.lat - latPad ||
          b[i+1] > target.lon + lonPad || b[i+3] < target.lon - lonPad) {
        e += blocks.stride - 1;
        continue;
      }
    }
    if (!allowed[e]) continue;
    const a = g.from[e], b = g.to[e];
    const first = g.shapeStart?.[e] ?? 0, end = g.shapeStart?.[e + 1] ?? first;
    let lat = g.lat[a], lon = g.lon[a];
    let la = Math.round(lat * 1e7), lo = Math.round(lon * 1e7);
    for (let i = first; i <= end; i++) {
      const inside = i < end;
      if (inside) { la += g.shapeLatDelta![i]; lo += g.shapeLonDelta![i]; }
      const nextLat = inside ? la / 1e7 : g.lat[b], nextLon = inside ? lo / 1e7 : g.lon[b];
      if (Math.min(lat, nextLat) <= target.lat + latPad && Math.max(lat, nextLat) >= target.lat - latPad &&
          Math.min(lon, nextLon) <= target.lon + lonPad && Math.max(lon, nextLon) >= target.lon - lonPad) {
        const x = (lon - target.lon) * cos, y = lat - target.lat;
        const dx = (nextLon - lon) * cos, dy = nextLat - lat;
        const length2 = dx * dx + dy * dy;
        if (length2 > 0) {
          const t = Math.max(0, Math.min(1, -(x * dx + y * dy) / length2));
          const distance2 = ((x + dx * t) ** 2 + (y + dy * t) ** 2) * scale * scale;
          if (distance2 < best) {
            best = distance2; edge = e; position = i - first + t;
            point = { lat: lat + (nextLat - lat) * t, lon: lon + (nextLon - lon) * t };
          }
        }
      }
      lat = nextLat; lon = nextLon;
    }
  }
  if (edge < 0) return null;
  const shape: RoutePoint[] = [{ lat: g.lat[g.from[edge]], lon: g.lon[g.from[edge]] }];
  appendArcPoints(g, edge * 2, shape);
  let offset = 0, length = 0;
  for (let i = 0; i < shape.length - 1; i++) {
    const p = shape[i], q = shape[i + 1];
    const metres = haversineM(p.lat, p.lon, q.lat, q.lon);
    length += metres;
    offset += metres * Math.max(0, Math.min(1, position - i));
  }
  if (!(length > 0)) return null;
  // Only an actual end junction can be entered without an incoming arc. A shape vertex
  // or a point a few metres before a turn must still carry its directed approach.
  const last = shape.length - 1;
  const node = position <= 1e-8 ? g.from[edge] : position >= last - 1e-8 ? g.to[edge] : null;
  if (node !== null) point = { lat: g.lat[node], lon: g.lon[node] };
  const distanceM = haversineM(target.lat, target.lon, point.lat, point.lon);
  return distanceM <= limitM ? { edge, node, point, distanceM, position, fraction: Math.min(1, offset / length), shape } : null;
}

function validEndpoints(from: RoutePoint, to: RoutePoint, limitM: number): boolean {
  return Number.isFinite(limitM) && limitM > 0 && limitM <= 5000 && [from, to].every(p =>
    Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180);
}

function allowedArcDirections(g: SignedRoadGraph): Uint8Array {
  const allowed = new Uint8Array(g.edges);
  for (const arc of g.adjArc) allowed[arc >> 1] |= 1 << (arc & 1);
  return allowed;
}

const snapArcRatio = (snap: EdgeSnap, arc: number) => (arc & 1) ? 1 - snap.fraction : snap.fraction;

function appendEndpointRange(g: SignedRoadGraph, arc: number, points: RoutePoint[], start?: EdgeSnap, end?: EdgeSnap): void {
  if (!start && !end) { appendArcPoints(g, arc, points); return; }
  const shape = (start ?? end)!.shape, reverse = (arc & 1) !== 0;
  const p = start?.position ?? (reverse ? shape.length - 1 : 0);
  const q = end?.position ?? (reverse ? 0 : shape.length - 1);
  if (reverse) for (let v = Math.ceil(p) - 1; v > q; v--) points.push(shape[v]);
  else for (let v = Math.floor(p) + 1; v < q; v++) points.push(shape[v]);
  points.push(end?.point ?? shape[q]);
}

/** Single-shard edge-state search with virtual endpoints on mapped road segments.
 * Partial first/last arcs retain their real direction and via-node restrictions; no
 * synthetic connector is drawn and distances exclude travel to the snapped road. */
export function routeSignedEndpoints(g: SignedRoadGraph, from: RoutePoint, to: RoutePoint, limitM = 100): SignedRoute | RouteFailure {
  const started = performance.now();
  if (!g.edges) return { ok: false, reason: 'NO_GRAPH', detail: 'Graph has no edges.' };
  if (!validEndpoints(from, to, limitM)) {
    return { ok: false, reason: 'SNAP_TOO_FAR', detail: 'Invalid geographic endpoint or snap radius.' };
  }
  const allowed = allowedArcDirections(g);
  const start = snapToCentreline(g, allowed, from, limitM), end = snapToCentreline(g, allowed, to, limitM);
  if (!start || !end) return { ok: false, reason: 'SNAP_TOO_FAR', detail: `No traversable mapped road within ${limitM} m of an endpoint.` };
  if (haversineM(start.point.lat, start.point.lon, end.point.lat, end.point.lon) < 0.25) {
    return { ok: false, reason: 'NO_PATH', detail: 'Both endpoints resolve to the same point on the road.' };
  }
  const seconds = (arc: number) => g.distM[arc >> 1] / (Math.max(10, g.speedKph[arc >> 1]) / 3.6);
  const head = (arc: number) => (arc & 1) ? g.from[arc >> 1] : g.to[arc >> 1];
  const heuristic = (n: number) => haversineM(g.lat[n], g.lon[n], end.point.lat, end.point.lon) / (HEURISTIC_MAX_KPH / 3.6);
  const st = edgeSearchState(g), gen = st.nextGen(), open = new MinHeap(512);
  // Admissible heuristic is unchanged; desktop can examine more arcs without changing
  // the tight limit on an embedded watch. The same graph/geometry gives the same costs.
  const maxExpanded = compactGraphRuntime() ? 250_000 : 1_200_000;
  let expanded = 0, bestCost = Infinity, bestArrival = -1, bestLast = -1;
  const offer = (arc: number, prev: number, cost: number) => {
    if (st.closedGen[arc] === gen || (st.stamp[arc] === gen && cost >= st.gScore[arc])) return;
    st.stamp[arc] = gen; st.gScore[arc] = cost; st.prevArc[arc] = prev;
    open.push(cost + heuristic(head(arc)), arc);
  };
  const finish = (arrival: number, last: number, cost: number) => {
    if (cost < bestCost) { bestCost = cost; bestArrival = arrival; bestLast = last; }
  };
  if (start.edge === end.edge) {
    const reverse = end.position < start.position ? 1 : 0;
    const arc = start.edge * 2 + reverse;
    if (allowed[start.edge] & (1 << reverse)) finish(-1, arc, seconds(arc) * Math.abs(end.fraction - start.fraction));
  }
  const atNode = (node: number, arrival: number, cost: number) => {
    if (end.node === node) { finish(arrival, -1, cost); return; }
    for (let k = g.adjStart[node]; k < g.adjStart[node + 1]; k++) {
      const next = g.adjArc[k];
      if (arrival >= 0 && turnBlocked(g, arrival, next, node)) continue;
      if (end.node === null && (next >> 1) === end.edge) finish(arrival, next, cost + seconds(next) * snapArcRatio(end, next));
      offer(next, arrival, cost + seconds(next));
    }
  };
  if (start.node !== null) atNode(start.node, -1, 0);
  else for (let dir = 0; dir < 2; dir++) if (allowed[start.edge] & (1 << dir)) {
    const arc = start.edge * 2 + dir;
    offer(arc, -1, seconds(arc) * (1 - snapArcRatio(start, arc)));
  }
  while (open.size) {
    const { key, val } = open.pop();
    if (key >= bestCost) break;
    if (st.closedGen[val] === gen) continue;
    st.closedGen[val] = gen;
    if (++expanded > maxExpanded) return { ok: false, reason: 'NO_PATH', detail: 'Offline search budget exceeded. Use shorter legs or an online route.' };
    atNode(head(val), val, st.gScore[val]);
  }
  if (!Number.isFinite(bestCost)) return { ok: false, reason: 'NO_PATH', detail: 'No connected directed route between these mapped road positions.' };

  const arcs: number[] = [];
  for (let arc = bestArrival; arc >= 0; arc = st.prevArc[arc]) arcs.push(arc);
  arcs.reverse();
  if (bestLast >= 0) arcs.push(bestLast);
  const points: RoutePoint[] = [start.point], wayIds: number[] = [], roadNames: string[] = [], junctions: SignedJunction[] = [];
  let elapsed = 0, previous: { g: SignedRoadGraph; arc: number } | null = null;
  for (let i = 0; i < arcs.length; i++) {
    const arc = arcs[i], e = arc >> 1;
    const first = i === 0 && start.node === null, last = i === arcs.length - 1 && end.node === null;
    saveJunction(junctions, points, previous, g, arc, elapsed / 60);
    appendEndpointRange(g, arc, points, first ? start : undefined, last ? end : undefined);
    elapsed += seconds(arc) * Math.max(0, (last ? snapArcRatio(end, arc) : 1) - (first ? snapArcRatio(start, arc) : 0));
    const way = g.wayId[e], name = g.strings[g.refIdx[e]] || g.strings[g.nameIdx[e]];
    if (wayIds.at(-1) !== way) wayIds.push(way);
    if (name && roadNames.at(-1) !== name) roadNames.push(name);
    previous = { g, arc };
  }
  let metres = 0;
  for (let i = 1; i < points.length; i++) metres += haversineM(points[i - 1].lat, points[i - 1].lon, points[i].lat, points[i].lon);
  return { ok: true, points, roadNames, wayIds, arcSequence: arcs, junctions, distanceKm: metres / 1000, durationMin: bestCost / 60,
    snapFromM: Math.round(start.distanceM), snapToM: Math.round(end.distanceM), nodesExpanded: expanded, computeMs: performance.now() - started,
    turnRestrictionsEnforced: g.version >= 4 };
}

const loadedShards = new Map<string, { graph: SignedRoadGraph; estimate: number }>();
let shardLifecycleBound = false;
const estimateGraphBytes = (r: GeofabrikRegionCatalog) => r.rawBytes * 2 + r.nodes * 28 + r.edges * 110
  + (r.edges < 512 ? 0 : Math.min(131072, Math.ceil(r.edges / 128) * 32));
const compactGraphRuntime = () => typeof window !== 'undefined' && window.innerWidth <= 540;
const graphBudgetBytes = () => (compactGraphRuntime() ? 24 : 128) * 1048576;
const graphTransferBytes = () => (compactGraphRuntime() ? 8 : 24) * 1048576;
function evictShards(reserve = 0) {
  let occupied = 0;
  for (const entry of loadedShards.values()) occupied += entry.estimate;
  for (const [key, entry] of loadedShards) {
    if (loadedShards.size < 2 && occupied + reserve <= graphBudgetBytes()) break;
    loadedShards.delete(key);
    occupied -= entry.estimate;
  }
}
const shardInFlight = new Map<string, Promise<SignedRoadGraph | null>>();

function inRegionBox(box: [number, number, number, number], lat: number, lon: number): boolean {
  return lat >= box[0] && lat <= box[2] && lon >= box[1] && lon <= box[3];
}

function boxesOverlap(a: [number, number, number, number], b: [number, number, number, number]): boolean {
  // A directed handoff cannot exist if the decoded extents do not intersect.
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

function regionCountry(r: GeofabrikRegionCatalog) {
  if (r.country === 'US' || r.country === 'CA' || r.country === 'MX') return r.country;
  if (!r.abbr) return null;
  try { return countryForArea({ abbr: r.abbr, state: r.state }); } catch { return null; }
}

async function fetchGeofabrikCatalogAsync(signal?: AbortSignal): Promise<GeofabrikRegionCatalog[]> {
  const existing = getGeofabrikCatalog();
  if (existing.length) return existing;
  if (typeof window === 'undefined') return [];
  try {
    const res = await fetch('/routing/index.json', { signal, cache: 'default' });
    if (!res.ok) return [];
    const data = await res.json() as { regions?: GeofabrikRegionCatalog[] };
    return Array.isArray(data.regions) ? data.regions : [];
  } catch { return []; }
}

async function loadGeofabrikShard(region: GeofabrikRegionCatalog, signal?: AbortSignal): Promise<SignedRoadGraph | null> {
  signal?.throwIfAborted();
  if (!routeSetFits([region])) return null;
  if (typeof document !== 'undefined' && !shardLifecycleBound) {
    shardLifecycleBound = true;
    document.addEventListener('visibilitychange', () => { if (document.hidden) loadedShards.clear(); });
    window.addEventListener('pagehide', () => loadedShards.clear());
  }
  const key = `${region.id}:${region.sha256}`;
  const hit = loadedShards.get(key);
  if (hit) {
    loadedShards.delete(key);
    loadedShards.set(key, hit);
    return hit.graph;
  }
  const inflight = shardInFlight.get(key);
  if (inflight) return inflight;
  const task = (async () => {
    try {
      // Hash in the URL prevents an older explicitly saved shard from silently shadowing a newer catalog version.
      if (!/^[a-z0-9-]+\.graph\.bin$/.test(region.file) || !/^[a-f0-9]{64}$/i.test(region.sha256) || !globalThis.crypto?.subtle) return null;
      const res = await fetch(`/routing/${region.file}?sha256=${region.sha256}`, { signal, cache: 'force-cache' });
      if (!res.ok) return null;
      const bytes = await readBounded(res, region.bytes);
      if (bytes.byteLength !== region.bytes) return null;
      const hash = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
      const hex = Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
      if (hex.toLowerCase() !== region.sha256.toLowerCase()) return null;
      signal?.throwIfAborted();
      const estimate = estimateGraphBytes(region);
      evictShards(estimate);
      const g = decodeSignedRoadGraph(bytes);
      if (g.region !== region.id || g.nodes !== region.nodes || g.edges !== region.edges) return null;
      if (typeof document === 'undefined' || !document.hidden) loadedShards.set(key, { graph:g, estimate });
      return g;
    } catch { return null; }
    finally { shardInFlight.delete(key); }
  })();
  shardInFlight.set(key, task);
  return task;
}

function buildComputedFromSigned(
  res: SignedRoute,
  regionLabel: string,
  to: { lat: number; lon: number; label?: string },
  profile: RouteProfile,
  sourceCountries: Array<'US' | 'CA' | 'MX'> = [],
): ComputedRoute {
  // A match in the OSM graph is not evidence of port access, immigration rules or hours.
  const international = new Set(sourceCountries).size > 1 || res.joinedRegions?.some(id => BORDER_WINDOW_IDS.has(id));
  const goldenApproachHeld = hasUnverifiedGoldenApproach(res.joinedRegions);
  const n = res.points.length;
  const polyline = new Float32Array(n * 4);
  let cumKm = 0;
  for (let i = 0; i < n; i++) {
    const pt = res.points[i];
    if (i > 0) cumKm += haversineM(res.points[i - 1].lat, res.points[i - 1].lon, pt.lat, pt.lon) / 1000;
    polyline[i * 4] = pt.lat;
    polyline[i * 4 + 1] = pt.lon;
    polyline[i * 4 + 2] = 0;
    polyline[i * 4 + 3] = cumKm;
  }
  const firstRoad = res.roadNames[0] || `${regionLabel} mapped road`;
  const lastRoad = res.roadNames[res.roadNames.length - 1] || to.label || 'Destination';
  const regionPack = sourceCountries.at(-1) === 'CA' ? 'Canada' : sourceCountries.at(-1) === 'MX' ? 'Mexico' : to.lon < -101 ? 'USA_West' : to.lon < -91 ? 'USA_Central' : 'USA_East';
  const bearing = (a: RoutePoint, b: RoutePoint) => {
    const d = Math.PI / 180, dl = (b.lon - a.lon) * d, ap = a.lat * d, bp = b.lat * d;
    return (Math.atan2(Math.sin(dl) * Math.cos(bp), Math.cos(ap) * Math.sin(bp) - Math.sin(ap) * Math.cos(bp) * Math.cos(dl)) / d + 360) % 360;
  };
  const base = (i: number, stepIndex: number) => ({ stepIndex, nodeId: i, lat: res.points[i].lat, lon: res.points[i].lon,
    cumulativeDistanceKm: polyline[i * 4 + 3], legDistanceKm: 0, ele: 0, warnings: [] as RouteManeuver['warnings'], regionPack } as const);
  const maneuvers: RouteManeuver[] = [{ ...base(0, 0), instruction: `Depart on ${firstRoad}`, nodeName: firstRoad,
    turnType: 'START', roadName: firstRoad, roadClass: 'B', etaMinutes: 0,
    accessNote: res.snapFromM > 15 ? `${res.snapFromM} m from the mapped road; access path not included` : undefined }];
  for (const j of res.junctions ?? []) {
    const i = j.pointIndex;
    if (i <= 0 || i >= n - 1) continue;
    const along = polyline[i * 4 + 3];
    let left = i - 1, right = i + 1;
    while (left > 0 && along - polyline[left * 4 + 3] < 0.011) left--;
    while (right < n - 1 && polyline[right * 4 + 3] - along < 0.011) right++;
    const approach = bearing(res.points[left], res.points[i]), depart = bearing(res.points[i], res.points[right]);
    const change = (depart - approach + 540) % 360 - 180;
    const abs = Math.abs(change), ramp = j.highway.endsWith('_link') && !j.previousHighway.endsWith('_link');
    if (abs < 22 && !ramp && (maneuvers[maneuvers.length - 1].roadName === j.roadName || /^OSM way /.test(j.roadName))) continue;
    const turnType = abs >= 164 ? 'UTURN' : abs >= 60 ? change < 0 ? 'LEFT' : 'RIGHT'
      : abs >= 22 ? change < 0 ? 'SLIGHT_LEFT' : 'SLIGHT_RIGHT' : 'STRAIGHT';
    const roadName = j.roadName;
    const action = ramp ? 'Take the mapped ramp onto' : turnType === 'UTURN' ? 'Turn back onto' : turnType === 'STRAIGHT' ? 'Continue onto'
      : turnType.startsWith('SLIGHT') ? `Bear ${change < 0 ? 'left' : 'right'} onto` : `Turn ${change < 0 ? 'left' : 'right'} onto`;
    const roadClass = /^(motorway|trunk)/.test(j.highway) ? 'A' : /^primary/.test(j.highway) ? 'B'
      : /^secondary/.test(j.highway) ? 'C' : /^tertiary/.test(j.highway) ? 'D' : 'E';
    maneuvers.push({ ...base(i, maneuvers.length), nodeName: roadName, roadName, roadClass, instruction: `${action} ${roadName}`,
      turnType, etaMinutes: j.elapsedMin, approachBearingDeg: approach, departBearingDeg: depart,
      junctionGeometry: 'OSM_NODE', jcvKind: ramp ? 'FREEWAY_EXIT' : turnType === 'UTURN' ? 'UTURN' : turnType === 'STRAIGHT' ? 'STRAIGHT' : 'URBAN_TURN',
      approachWayId: j.approachWayId, approachDirection: j.approachDirection, isJunctionRamp: ramp });
  }
  maneuvers.push({ ...base(n - 1, maneuvers.length), nodeName: to.label || lastRoad, roadName: lastRoad, roadClass: 'E', turnType: 'ARRIVE',
    instruction: `${res.snapToM > 15 ? 'End on mapped road near' : 'Arrive near'} ${to.label || lastRoad}`,
    etaMinutes: res.durationMin, accessNote: res.snapToM > 15 ? `${res.snapToM} m remain off the mapped itinerary` : undefined });
  for (let i = 0; i + 1 < maneuvers.length; i++) maneuvers[i].legDistanceKm = Math.max(0, maneuvers[i + 1].cumulativeDistanceKm - maneuvers[i].cumulativeDistanceKm);
  return {
    originId: 0,
    destinationId: 1,
    profile,
    kind: 'GRAPH',
    destLabel: to.label || lastRoad,
    destLat: to.lat,
    destLon: to.lon,
    totalDistanceKm: cumKm,
    totalDurationMin: res.durationMin,
    totalAscentM: 0,
    totalDescentM: 0,
    computeTimeMs: res.computeMs,
    ramUsedBytes: polyline.byteLength,
    crossedRegions: [regionPack],
    polyline,
    pointCount: n,
    maneuvers,
    upAhead: [],
    diagnostics: {
      algorithm: 'WNG_EDGE_ASTAR',
      guidanceLevel: res.turnRestrictionsEnforced && !international && !goldenApproachHeld ? 'STREET' : 'PREVIEW',
      sourceShards: res.joinedRegions,
      statesExpanded: res.nodesExpanded,
      roadFollowPct: Math.round(100 * cumKm / Math.max(0.001, cumKm + (res.snapFromM + res.snapToM) / 1000)),
      offRoadConnectorKm: Math.round(((res.snapFromM + res.snapToM) / 1000) * 100) / 100,
      isOnlineFetched: false,
      sourceLabel: `${regionLabel.endsWith('-CENTER')?'OSM neighborhood excerpt':'Geofabrik OSM extract'} (${regionLabel} ${res.turnRestrictionsEnforced ? 'WNG public roads; edge-based search with represented via-node restrictions' : 'WNG3 public road candidates; node-based planning'})`,
      startSnapM: res.snapFromM,
      endSnapM: res.snapToM,
      warnings: [
        ...(international ? ['International OSM planning preview only: border access, restrictions, hours and current operations are not verified.'] : []),
        ...(goldenApproachHeld ? ['Golden approach join is simulation only: online and offline carriageway matches differ. Do not use this path for live guidance.'] : []),
        res.turnRestrictionsEnforced
          ? 'Offline OSM route. Represented simple via-node turn restrictions and one-way rules are enforced. Border joins, missing or via-way/conditional restrictions, time-based access, lane legality and live closures are not certified. Verify road signs.'
          : 'Planning preview only. Turn restrictions, conditional access, lane legality and live closures are not enforced; verify road signs and do not use as sole driving guidance.',
      ],
    },
  };
}

/** A shared coordinate is not enough: grade-separated roads can cross at identical positions.
 * Require the exact WNG3 coordinate AND an incident OSM way ID shared by both shards.
 * WNG3 does not store node IDs, so this is a conservative planning-only check, not full topology proof. */
export function sameGeofabrikJunction(a: SignedRoadGraph, aNode: number, b: SignedRoadGraph, bNode: number): boolean {
  if (aNode < 0 || aNode >= a.nodes || bNode < 0 || bNode >= b.nodes) return false;
  if (Math.round(a.lat[aNode] * 1e7) !== Math.round(b.lat[bNode] * 1e7) ||
      Math.round(a.lon[aNode] * 1e7) !== Math.round(b.lon[bNode] * 1e7)) return false;
  const incidentWays = new Set<number>();
  for (let e = 0; e < a.edges; e++) {
    if ((a.from[e] === aNode || a.to[e] === aNode) && Number.isSafeInteger(a.wayId[e]) && a.wayId[e] > 0) incidentWays.add(a.wayId[e]);
  }
  if (!incidentWays.size) return false;
  for (let e = 0; e < b.edges; e++) {
    if ((b.from[e] === bNode || b.to[e] === bNode) && incidentWays.has(b.wayId[e])) return true;
  }
  return false;
}

type RoutePoint = { lat: number; lon: number };

const arcEnd = (g: SignedRoadGraph, arc: number) => (arc & 1) ? g.from[arc >> 1] : g.to[arc >> 1];
const arcStart = (g: SignedRoadGraph, arc: number) => (arc & 1) ? g.to[arc >> 1] : g.from[arc >> 1];
const coord7 = (n: number) => Math.round(n * 1e7);

/** The node plus its immediately adjacent shape vertex and way ID distinguish direction and parallel approaches. */
function arcSideKey(g: SignedRoadGraph, arc: number, atHead: boolean): string {
  const n = atHead ? arcEnd(g, arc) : arcStart(g, arc);
  const other = atHead ? arcStart(g, arc) : arcEnd(g, arc);
  let nearLat = coord7(g.lat[other]), nearLon = coord7(g.lon[other]);
  const e = arc >> 1;
  const start = g.shapeStart?.[e] ?? 0, end = g.shapeStart?.[e + 1] ?? 0;
  if (end > start && g.shapeLatDelta && g.shapeLonDelta) {
    nearLat = coord7(g.lat[g.from[e]]);
    nearLon = coord7(g.lon[g.from[e]]);
    const atForwardStart = atHead ? (arc & 1) !== 0 : (arc & 1) === 0;
    const limit = atForwardStart ? start + 1 : end;
    for (let i = start; i < limit; i++) { nearLat += g.shapeLatDelta[i]; nearLon += g.shapeLonDelta[i]; }
  }
  return `${coord7(g.lat[n])},${coord7(g.lon[n])}:${g.wayId[e]}:${nearLat},${nearLon}`;
}

/** Project a restriction from another copy of the same arrival arc onto an outgoing approach. */
function blockedByOtherShard(g: SignedRoadGraph, incoming: number, outgoingKey: () => string): boolean {
  const via = arcEnd(g, incoming);
  const edge = incoming >> 1;
  const matchesDeparture = (other: number) =>
    (g.from[other] === via && arcSideKey(g, other * 2, false) === outgoingKey()) ||
    (g.to[other] === via && arcSideKey(g, other * 2 + 1, false) === outgoingKey());
  if (g.adjStart[via + 1] - g.adjStart[via] > 1 && matchesDeparture(edge)) return true;
  const table = g.restrictions;
  const rowIds = table?.byFromEdge.get(edge);
  if (!table || !rowIds?.length) return false;
  let only = false, allowed = false;
  for (const r of rowIds) {
    if (table.via[r] !== via) continue;
    const match = matchesDeparture(table.to[r]);
    if (table.kind[r] === 0 && match) return true;
    if (table.kind[r] === 1) { only = true; allowed ||= match; }
  }
  // An only-turn relation without a matched outgoing approach is not permission to bypass it.
  return only && !allowed;
}

const maxJoinShards = () => (typeof window !== 'undefined' && window.innerWidth <= 540 ? 6 : 14);

/** Edge-state A* across up to six installed shards. The relabel operation has no geometry or cost:
 * it changes which copy of the same already-traversed directed OSM approach can supply outgoing arcs.
 * WNG v5 does not store global node IDs; ambiguous keys are deliberately ineligible for a handoff. */
export async function routeJoinedSignedNetworks(
  graphs: SignedRoadGraph[], from: RoutePoint, to: RoutePoint, signal?: AbortSignal, maxSnapM = 300,
  endpointMode: 'segment' | 'junction-preview' = 'segment',
): Promise<SignedRoute | null> {
  if (graphs.length < 2 || graphs.length > maxJoinShards() || !validEndpoints(from, to, maxSnapM)) return null;
  signal?.throwIfAborted();
  const started = performance.now();
  const first = graphs[0], lastIndex = graphs.length - 1, last = graphs[lastIndex];
  const firstDirections = allowedArcDirections(first);
  const junctionPreview = (g: SignedRoadGraph, p: RoutePoint): EdgeSnap | null => {
    const snap = snapToGraph(g, p.lat, p.lon);
    return snap && snap.distM <= maxSnapM ? { edge: -1, node: snap.node, point: { lat:g.lat[snap.node], lon:g.lon[snap.node] },
      distanceM:snap.distM, position:0, fraction:0, shape:[] } : null;
  };
  const origin = endpointMode === 'junction-preview' ? junctionPreview(first, from) : snapToCentreline(first, firstDirections, from, maxSnapM);
  const destination = endpointMode === 'junction-preview' ? junctionPreview(last, to) : snapToCentreline(last, allowedArcDirections(last), to, maxSnapM);
  if (!origin || !destination || haversineM(origin.point.lat, origin.point.lon, destination.point.lat, destination.point.lon) < 0.25) return null;
  const offsets = [0];
  for (const g of graphs) offsets.push(offsets[offsets.length - 1] + g.edges * 2);
  const total = offsets[graphs.length];
  if (total < 1 || total > 5_000_000) return null;
  const shardOf = (arc: number) => {
    // Six slabs max; return the last interval containing this global arc ID.
    let i = 0; while (arc >= offsets[i + 1] && i + 1 < graphs.length) i++;
    return i;
  };
  const aliases = new Map<number, number[]>();
  const add = (a: number, b: number) => { const arr = aliases.get(a); if (arr) arr.push(b); else aliases.set(a, [b]); };
  for (let a = 0; a < graphs.length; a++) for (let b = a + 1; b < graphs.length; b++) {
    signal?.throwIfAborted();
    const l = graphs[a], r = graphs[b];
    const box: SignedRoadGraph['bbox'] = [Math.max(l.bbox[0], r.bbox[0]), Math.max(l.bbox[1], r.bbox[1]), Math.min(l.bbox[2], r.bbox[2]), Math.min(l.bbox[3], r.bbox[3])];
    if (box[0] > box[2] || box[1] > box[3]) continue;
    const collect = (g: SignedRoadGraph, offset: number, filter?: Map<string, number>) => {
      const keys = new Map<string, number>();
      for (const arc of g.adjArc) {
        const e = arc >> 1, n = arcEnd(g, arc);
        if (!Number.isSafeInteger(g.wayId[e]) || g.wayId[e] < 1 || !inRegionBox(box, g.lat[n], g.lon[n])) continue;
        const key = arcSideKey(g, arc, true);
        if (filter && (filter.get(key) ?? -1) < 0) continue;
        keys.set(key, keys.has(key) ? -1 : offset + arc);
        // A badly overlapping catalog must not create an unbounded string table or freeze the map.
        if (keys.size > 150_000) return null;
      }
      return keys;
    };
    const left = collect(l, offsets[a]);
    if (!left) continue;
    const right = collect(r, offsets[b], left);
    if (!right) continue;
    for (const [key, y] of right) {
      const x = left.get(key) ?? -1;
      if (x >= 0 && y >= 0) { add(x, y); add(y, x); }
    }
  }
  if (!aliases.size) return null;
  const cost = new Float64Array(total);
  const parent = new Int32Array(total);
  const visited = new Uint8Array(total); // 0 unseen, 1 open, 2 expanded
  const queue = new MinHeap(4096);
  const h = (g: SignedRoadGraph, n: number) => haversineM(g.lat[n], g.lon[n], destination.point.lat, destination.point.lon) / (HEURISTIC_MAX_KPH / 3.6);
  const seconds = (g: SignedRoadGraph, arc: number) => g.distM[arc >> 1] / (Math.max(10, g.speedKph[arc >> 1]) / 3.6);
  const offer = (i: number, arc: number, after: number, value: number) => {
    const g = graphs[i], id = offsets[i] + arc;
    if (visited[id] === 2 || (visited[id] === 1 && cost[id] <= value)) return;
    visited[id] = 1; cost[id] = value; parent[id] = after;
    queue.push(value + h(g, arcEnd(g, arc)), id);
  };
  if (origin.node !== null) {
    for (let k = first.adjStart[origin.node]; k < first.adjStart[origin.node + 1]; k++) {
      const arc = first.adjArc[k];
      offer(0, arc, -1, seconds(first, arc));
    }
  } else {
    for (let direction = 0; direction < 2; direction++) {
      if (!(firstDirections[origin.edge] & (1 << direction))) continue;
      const arc = origin.edge * 2 + direction;
      offer(0, arc, -1, seconds(first, arc) * (1 - snapArcRatio(origin, arc)));
    }
  }
  let expanded = 0, goal = -1, bestLast = -1, bestCost = Infinity;
  const finish = (arrival: number, lastArc: number, value: number) => {
    if (value < bestCost) { goal = arrival; bestLast = lastArc; bestCost = value; }
  };
  while (queue.size) {
    const item = queue.pop(), current = item.val;
    if (item.key >= bestCost) break;
    if (visited[current] === 2) continue;
    visited[current] = 2;
    if (++expanded > 1_600_000) return null;
    if ((expanded & 8191) === 0) {
      // Yield the event loop for the watch UI and let cancelled route preparations stop promptly.
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      signal?.throwIfAborted();
    }
    const copies = aliases.get(current);
    const expand = (incoming: number) => {
      const i = shardOf(incoming), g = graphs[i], arc = incoming - offsets[i], node = arcEnd(g, arc);
      if (i === lastIndex && destination.node === node) { finish(current, -1, cost[current]); return; }
      for (let k = g.adjStart[node]; k < g.adjStart[node + 1]; k++) {
        const next = g.adjArc[k];
        if (turnBlocked(g, arc, next, node)) continue;
        if (copies) {
          let key: string | undefined;
          const departure = () => key ??= arcSideKey(g, next, false);
          const blocked = (remote: number) => {
            if (remote === incoming) return false;
            const j = shardOf(remote);
            return blockedByOtherShard(graphs[j], remote - offsets[j], departure);
          };
          if (blocked(current) || copies.some(blocked)) continue;
        }
        const duration = seconds(g, next);
        if (i === lastIndex && destination.node === null && (next >> 1) === destination.edge) {
          finish(current, offsets[i] + next, cost[current] + duration * snapArcRatio(destination, next));
        }
        offer(i, next, current, cost[current] + duration);
      }
    };
    expand(current);
    if (copies) for (const candidate of copies) expand(candidate);
  }
  if (goal < 0) return null;
  const path: number[] = [];
  for (let id = goal; id >= 0; id = parent[id]) path.push(id);
  path.reverse();
  if (bestLast >= 0) path.push(bestLast);
  const points: RoutePoint[] = [origin.point];
  const wayIds: number[] = [], roadNames: string[] = [];
  const joinedRegions = [first.region];
  const junctions: SignedJunction[] = [];
  let previous: { g: SignedRoadGraph; arc: number } | null = null, elapsed = 0;
  for (let leg = 0; leg < path.length; leg++) {
    const id = path[leg], i = shardOf(id), g = graphs[i], arc = id - offsets[i], e = arc >> 1;
    const partialStart = leg === 0 && origin.node === null ? origin : undefined;
    const partialEnd = id === bestLast && leg === path.length - 1 ? destination : undefined;
    if (!joinedRegions.includes(g.region)) joinedRegions.push(g.region);
    // Reconstruct only traversed geometry, never an artificial inter-shard line.
    const tail = arcStart(g, arc), point = points[points.length - 1];
    if (!partialStart && (coord7(point.lat) !== coord7(g.lat[tail]) || coord7(point.lon) !== coord7(g.lon[tail]))) return null;
    saveJunction(junctions, points, previous, g, arc, elapsed / 60);
    appendEndpointRange(g, arc, points, partialStart, partialEnd);
    previous = { g, arc };
    elapsed += seconds(g, arc) * ((partialEnd ? snapArcRatio(partialEnd, arc) : 1) - (partialStart ? snapArcRatio(partialStart, arc) : 0));
    if (wayIds.at(-1) !== g.wayId[e]) wayIds.push(g.wayId[e]);
    const label = g.strings[g.refIdx[e]] || g.strings[g.nameIdx[e]];
    if (label && roadNames.at(-1) !== label) roadNames.push(label);
  }
  if (!joinedRegions.includes(last.region)) joinedRegions.push(last.region);
  let distance = 0;
  for (let i = 1; i < points.length; i++) distance += haversineM(points[i-1].lat, points[i-1].lon, points[i].lat, points[i].lon);
  return { ok: true, distanceKm: distance / 1000, durationMin: bestCost / 60, points, wayIds, roadNames,
    snapFromM: Math.round(origin.distanceM), snapToM: Math.round(destination.distanceM), nodesExpanded: expanded,
    computeMs: performance.now() - started, turnRestrictionsEnforced: graphs.every(g => g.version >= 4), joinedRegions, junctions };
}

/** Estimate peak bytes before decoding. Compact WebKit does not promise a JS heap budget. */
function routeSetFits(regions: GeofabrikRegionCatalog[]): boolean {
  return regions.every(r => Number.isSafeInteger(r.bytes) && r.bytes > 0 && r.bytes <= graphTransferBytes() && Number.isSafeInteger(r.rawBytes) && r.rawBytes >= r.bytes && Number.isSafeInteger(r.nodes) && r.nodes > 0 && Number.isSafeInteger(r.edges) && r.edges > 0)
    && regions.reduce((bytes, r) => bytes + estimateGraphBytes(r), 0) <= graphBudgetBytes();
}

/** Unnumbered ordinary motor roads, including city arterials; never motorway/trunk/link classes.
 * OSM class/ref evidence is not a survey of road ownership. Original via-node restrictions are retained. */
export function localStreetGraph(g: SignedRoadGraph): SignedRoadGraph {
  const allow = new Uint8Array(g.edges);
  for (let e = 0; e < g.edges; e++) {
    if (g.wayId[e] > 0 && /^(primary|secondary|tertiary|residential|living_street|unclassified)$/.test(g.classes[g.cls[e]]) && !g.strings[g.refIdx[e]]?.trim()) allow[e] = 1;
  }
  const adjStart = new Uint32Array(g.nodes + 1);
  const incident = new Uint8Array(g.nodes);
  const adjArc = new Uint32Array(g.adjArc.length);
  let count = 0;
  for (let n = 0; n < g.nodes; n++) {
    for (let i = g.adjStart[n]; i < g.adjStart[n + 1]; i++) {
      const arc = g.adjArc[i], e = arc >> 1;
      if (!allow[e]) continue;
      adjArc[count++] = arc;
      incident[g.from[e]] = incident[g.to[e]] = 1;
    }
    adjStart[n + 1] = count;
  }
  return { ...g, adjStart, adjArc: adjArc.subarray(0, count), incident };
}

export type GraphPolicy = 'noInterstate' | 'noState' | 'noInterstateNoState' | 'stateOnly';
/** Bit 1 Interstate, 2 federal, 4 state/provincial, 8 explicitly county. Multiplexes retain every class.
 * Ref tags are source evidence, not a verified road-authority register. */
export function refClassMask(ref: string): number {
  let mask = 0;
  for (const part of ref.split(/[;,]/)) {
    const r = part.trim().toUpperCase().replace(/[-_]/g, ' ');
    if (/^I ?\d/.test(r)) mask |= 1;
    else if (/^(US|MEX|TC) ?\d/.test(r)) mask |= 2;
    else if (/^(?:CR|CTH|CSAH|COUNTY(?: ROAD| ROUTE)?|CO RD) ?[A-Z0-9]/.test(r)) mask |= 8;
    else if (/^[A-Z]{1,3} ?\d/.test(r)) mask |= 4;
  }
  return mask;
}
export function graphPolicyForAvoid(avoid?: { avoidInterstates?: boolean; avoidStateRoutes?: boolean; stateRoutesOnly?: boolean } | null): GraphPolicy | null {
  if (avoid?.stateRoutesOnly) return 'stateOnly';
  if (avoid?.avoidInterstates && avoid?.avoidStateRoutes) return 'noInterstateNoState';
  if (avoid?.avoidStateRoutes) return 'noState';
  return avoid?.avoidInterstates ? 'noInterstate' : null;
}
/** Restrict adjacency by OSM ref class. The U.S. has the Interstate system; Canada and Mexico have none, so there
 * "Interstate" means every motorway-class edge. Unnumbered roads pass every policy except stateOnly. */
export function policyGraph(g: SignedRoadGraph, policy: GraphPolicy, country: 'US' | 'CA' | 'MX' | null): SignedRoadGraph {
  const allow = new Uint8Array(g.edges);
  for (let e = 0; e < g.edges; e++) {
    const mask = refClassMask(g.strings[g.refIdx[e]] ?? '');
    const freeway = /^motorway/.test(g.classes[g.cls[e]] ?? '');
    // An unsigned motorway/link may be an Interstate: do not silently treat missing ref as local.
    const interstate = country === 'US' ? (mask & 1) !== 0 || (freeway && mask === 0) : freeway || (mask & 1) !== 0;
    const state = (mask & 4) !== 0;
    allow[e] = policy === 'noInterstate' ? Number(!interstate) : policy === 'noState' ? Number(!state)
      : policy === 'stateOnly' ? Number(state) : Number(!interstate && !state);
  }
  const adjStart = new Uint32Array(g.nodes + 1), incident = new Uint8Array(g.nodes), adjArc = new Uint32Array(g.adjArc.length);
  let count = 0;
  for (let n = 0; n < g.nodes; n++) {
    for (let i = g.adjStart[n]; i < g.adjStart[n + 1]; i++) {
      const arc = g.adjArc[i], e = arc >> 1;
      if (!allow[e]) continue;
      adjArc[count++] = arc; incident[g.from[e]] = incident[g.to[e]] = 1;
    }
    adjStart[n + 1] = count;
  }
  return { ...g, adjStart, adjArc: adjArc.subarray(0, count), incident };
}

/** Cheap extent search proposes candidate chains, not connections. Only the directed arc
 * search below can prove a seam. Bounds on breadth, depth and decoded bytes are intentional. */
export function joinedShardCandidates(regions: GeofabrikRegionCatalog[], from: RoutePoint, to: RoutePoint): GeofabrikRegionCatalog[][] {
  const eligible = regions.filter(r => routeSetFits([r])).sort((a, b) => a.bytes - b.bytes || a.id.localeCompare(b.id));
  const starts = eligible.filter(r => inRegionBox(r.bbox, from.lat, from.lon));
  const dest = new Set(eligible.filter(r => inRegionBox(r.bbox, to.lat, to.lon)).map(r => r.id));
  if (!dest.size) return [];
  const routes: GeofabrikRegionCatalog[][] = [];
  const queue = starts.slice(0, 24).map(r => [r]);
  const links = new Map<string, GeofabrikRegionCatalog[]>();
  const limit = 512;
  for (let i = 0; i < queue.length && routes.length < 12; i++) {
    const chain = queue[i], last = chain[chain.length - 1];
    if (chain.length > 1 && dest.has(last.id)) routes.push(chain);
    if (chain.length === maxJoinShards() || queue.length === limit) continue;
    let next = links.get(last.id);
    if (!next) {
      next = eligible.filter(r => r.id !== last.id && boxesOverlap(r.bbox, last.bbox));
      next.sort((a, b) => Number(dest.has(b.id)) - Number(dest.has(a.id)) || a.bytes - b.bytes);
      links.set(last.id, next);
    }
    for (const r of next) {
      if (chain.some(p => p.id === r.id)) continue;
      const candidate = [...chain, r];
      if (routeSetFits(candidate)) queue.push(candidate);
      if (queue.length === limit) break;
    }
  }
  return routes;
}

export const SEGMENTED_ROUTE_NOTE = 'Segmented shard chain: each leg is an exact directed search inside one saved graph and legs meet on the same OSM way in both graphs. The crossing choice is heuristic, so the path follows represented graph constraints, but current legality and the globally fastest route are not verified.';
let seamTableOverride: SeamTable | null | undefined;
let seamTableMemo: { at: number; table: SeamTable | null } | null = null;
/** Node test hook and explicit injection point; pass undefined to restore network/cache loading. */
export function setSeamTable(table: SeamTable | null | undefined): void { seamTableOverride = table; seamTableMemo = null; }
/** Network first (small JSON), then the explicitly saved map cache so a chain still resolves offline. */
async function loadSeamTable(signal?: AbortSignal): Promise<SeamTable | null> {
  if (seamTableOverride !== undefined) return seamTableOverride;
  if (typeof window === 'undefined') return null;
  if (seamTableMemo && Date.now() - seamTableMemo.at < 600000) return seamTableMemo.table;
  let table: SeamTable | null = null;
  try {
    const res = await fetch('/routing/seams.json', { signal, cache: 'no-cache' });
    if (res.ok) {
      const copy = res.clone();
      table = parseSeamTable(await res.json());
      if (table && typeof caches !== 'undefined') void caches.open(MAP_CACHE).then(c => c.put('/routing/seams.json', copy)).catch(() => undefined);
    }
  } catch { if (signal?.aborted) throw signal.reason; }
  if (!table && typeof caches !== 'undefined') {
    try {
      const hit = await (await caches.open(MAP_CACHE)).match('/routing/seams.json');
      if (hit) table = parseSeamTable(await hit.json());
    } catch { /* no saved table */ }
  }
  seamTableMemo = { at: Date.now(), table };
  return table;
}

/** Bounded motor-road routing. Missing/conditional restrictions and port access are not certified. */
export async function routeOfflineGeofabrik(
  from: { lat: number; lon: number },
  to: { lat: number; lon: number; label?: string },
  profile: RouteProfile,
  signal?: AbortSignal,
  localOnly = false,
  policy: GraphPolicy | null = null,
): Promise<ComputedRoute | null> {
  if (profile === 'TOPO_TREK') return null;
  const shape = (g: SignedRoadGraph, row: GeofabrikRegionCatalog) => { const local = localOnly ? localStreetGraph(g) : g; return policy ? policyGraph(local, policy, regionCountry(row)) : local; };
  const note = (route: ComputedRoute): ComputedRoute => {
    if (!policy && !localOnly) return route;
    return { ...route, diagnostics: { ...route.diagnostics!, warnings: [
      ...(route.diagnostics?.warnings ?? []),
      ...(localOnly ? ['Local-only uses unnumbered ordinary OSM motor roads, including city arterials; motorway, trunk and link classes are excluded. Missing ref tags are not proof of administrative ownership or current legality.'] : []),
      ...(policy ? [`Road policy ${policy}: edges are classified from OSM ref and road class (Canada and Mexico treat motorways as Interstate-equivalent). Unknown unsigned freeway arcs are excluded when avoiding Interstates.`] : []),
    ] } };
  };
  const available = await fetchGeofabrikCatalogAsync(signal);
  const pinned = typeof caches !== 'undefined' ? new Set((await (await caches.open(MAP_CACHE)).keys()).map(k => { const u = new URL(k.url); return u.pathname + u.search; })) : new Set<string>();
  const regions = available.filter(r => r.installed === true || pinned.has(`/routing/${r.file}?sha256=${r.sha256}`));
  const same = regions.filter(r => routeSetFits([r]) && inRegionBox(r.bbox, from.lat, from.lon) && inRegionBox(r.bbox, to.lat, to.lon)).sort((a, b) => Number(a.tier === 'highway-backbone') - Number(b.tier === 'highway-backbone') || a.bytes - b.bytes);
  for (const region of same.slice(0, 12)) {
    signal?.throwIfAborted();
    const graph = await loadGeofabrikShard(region, signal);
    if (!graph || (localOnly && graph.version < 5)) continue;
    const res = routeSignedEndpoints(shape(graph, region), from, to, 100);
    if (res.ok && res.points.length >= 2) {
      const cc = regionCountry(region);
      return note(buildComputedFromSigned({ ...res, joinedRegions: [region.id] }, region.id.toUpperCase(), to, profile, cc ? [cc] : []));
    }
  }

  // Seam table first: chains proven by shared OSM ways. Short ones are searched exactly (all shards joined);
  // long ones are routed one shard at a time so memory stays at a single decoded graph.
  const seams = await loadSeamTable(signal);
  const fitRows = new Map(regions.filter(r => routeSetFits([r])).map(r => [r.id, r]));
  const chains = seams ? seamChains(seams, [...fitRows.values()], from, to) : [];
  const exactLimit = Math.min(4, maxJoinShards());
  const seamSets = chains.filter(c => c.length <= exactLimit).map(c => c.map(id => fitRows.get(id)!)).filter(set => routeSetFits(set));
  const trySegmented = async (): Promise<ComputedRoute | null> => {
    if (!seams) return null;
    const hit = await routeBestSegmented(seams, chains, from, to, {
      signal,
      candidates: compactGraphRuntime() ? 2 : 3,
      routeLeg: routeSignedEndpoints,
      load: async (id) => {
        const row = fitRows.get(id);
        if (!row) return null;
        // Compact runtimes keep exactly one decoded shard while a segmented trip is searched.
        if (compactGraphRuntime()) for (const key of loadedShards.keys()) if (key !== `${row.id}:${row.sha256}`) loadedShards.delete(key);
        const graph = await loadGeofabrikShard(row, signal);
        return graph && !(localOnly && graph.version < 5) ? shape(graph, row) : null;
      },
    }, compactGraphRuntime() ? 1 : 2);
    if (hit) {
      const cc = hit.chain.flatMap(id => { const r = fitRows.get(id); const c = r && regionCountry(r); return c ? [c] : []; });
      const computed = note(buildComputedFromSigned(hit.route, hit.chain.map(id => id.toUpperCase()).join('→'), to, profile, cc));
      return { ...computed, diagnostics: { ...computed.diagnostics!, warnings: [...(computed.diagnostics?.warnings ?? []), SEGMENTED_ROUTE_NOTE] } };
    }
    return null;
  };
  const longTrip = chains.length > 0 && chains[0].length > exactLimit;
  if (longTrip) { const hit = await trySegmented(); if (hit) return hit; }
  const seenSets = new Set<string>();
  const candidateSets = [...seamSets, ...joinedShardCandidates(regions, from, to)].filter(set => {
    const key = set.map(r => r.id).join('|');
    if (seenSets.has(key)) return false;
    seenSets.add(key);
    return true;
  });
  for (const set of candidateSets) {
    signal?.throwIfAborted();
    const ids = new Set(set.map(row => `${row.id}:${row.sha256}`));
    for (const id of loadedShards.keys()) if (!ids.has(id)) loadedShards.delete(id);
    const graphs: SignedRoadGraph[] = [];
    for (const row of set) {
      const graph = await loadGeofabrikShard(row, signal);
      if (!graph || (localOnly && graph.version < 5)) break;
      graphs.push(shape(graph, row));
    }
    if (graphs.length !== set.length) continue;
    const route = await routeJoinedSignedNetworks(graphs, from, to, signal, 100);
    if (route && route.points.length >= 2) {
      const used = route.joinedRegions ?? set.map(row => row.id);
      const cc = used.flatMap(id => { const r = set.find(row => row.id === id); const c = r && regionCountry(r); return c ? [c] : []; });
      return note(buildComputedFromSigned(route, used.map(id => id.toUpperCase()).join('→'), to, profile, cc));
    }
  }
  return longTrip ? null : trySegmented();
}

/** Recompute one named demo from its selected, saved shards only. The catalog supplies
 * the expected hashes; no approximate overview or other network fallback is allowed. */
export async function routeSavedCorridor(plan: OfflineCorridor, signal?: AbortSignal): Promise<ComputedRoute | null> {
  const catalog = await fetchGeofabrikCatalogAsync(signal);
  if (typeof caches === 'undefined') return null;
  const cache = await caches.open(MAP_CACHE);
  const rows = plan.shards.map(id => catalog.find(row => row.id === id));
  if (!rows.every(row => row !== undefined) || !routeSetFits(rows)) return null;
  for (const row of rows) if (!(await cache.match(`/routing/${row.file}?sha256=${row.sha256}`))) return null;
  const graphs: SignedRoadGraph[] = [];
  for (const row of rows) {
    signal?.throwIfAborted();
    const g = await loadGeofabrikShard(row, signal);
    if (!g || g.version < 5) return null;
    graphs.push(g);
  }
  return computeCorridorFromGraphs(plan, graphs, rows, signal);
}

/**
 * Extract visible OSM road ways in `box` ([minLon, minLat, maxLon, maxLat]) directly from installed WNG5 routing shards
 * (neighborhood snapshots, metro packs, subregions, and state highway backbones) so 3D and 2D views always render real
 * streets and highways immediately even when legacy /packs/*.bin files are absent.
 */
export async function loadVisibleGraphWays(
  box: [number, number, number, number],
  maxLines = 2800,
  signal?: AbortSignal,
): Promise<{
  lines: Array<{ osmId: number; label: string; ref?: string; hw: string; points: Float32Array; bbox: [number, number, number, number] }>;
  detailBounds: Array<[number, number, number, number]>;
}> {
  const [wLon, sLat, eLon, nLat] = box;
  const queryBox: [number, number, number, number] = [sLat, wLon, nLat, eLon];
  const catalog = await fetchGeofabrikCatalogAsync(signal);
  const candidates = catalog
    .filter((r) => r.installed === true && Array.isArray(r.bbox) && boxesOverlap(r.bbox, queryBox) && routeSetFits([r]))
    .sort((a, b) => {
      const rank = (r: GeofabrikRegionCatalog) =>
        r.scope === 'neighborhood' ? 0 : r.tier === 'metro-local' || r.scope === 'subregion' ? 1 : r.scope === 'backbone' ? 2 : 3;
      return rank(a) - rank(b) || a.bytes - b.bytes;
    });

  // Load up to 2 local/neighborhood shards + 1 backbone shard so both local streets and major routes are present.
  const picked: GeofabrikRegionCatalog[] = [];
  let hasBackbone = false;
  for (const c of candidates) {
    if (picked.length >= 3) break;
    if (c.scope === 'backbone') {
      if (hasBackbone) continue;
      hasBackbone = true;
    }
    picked.push(c);
  }

  const lines: Array<{ osmId: number; label: string; ref?: string; hw: string; points: Float32Array; bbox: [number, number, number, number] }> = [];
  const detailBounds: Array<[number, number, number, number]> = [];
  const seenWays = new Set<number>();

  for (const row of picked) {
    signal?.throwIfAborted();
    const g = await loadGeofabrikShard(row, signal);
    if (!g) continue;
    if (row.scope !== 'backbone') {
      detailBounds.push([row.bbox[1], row.bbox[0], row.bbox[3], row.bbox[2]]);
    }
    for (let e = 0; e < g.edges; e++) {
      if (lines.length >= maxLines) break;
      const u = g.from[e], v = g.to[e];
      const uLat = g.lat[u], uLon = g.lon[u], vLat = g.lat[v], vLon = g.lon[v];
      if (Math.max(uLat, vLat) < sLat - 0.015 || Math.min(uLat, vLat) > nLat + 0.015) continue;
      if (Math.max(uLon, vLon) < wLon - 0.015 || Math.min(uLon, vLon) > eLon + 0.015) continue;
      const wid = g.wayId[e] > 0 ? g.wayId[e] : e + 1;
      const s0 = g.shapeStart ? g.shapeStart[e] : 0;
      const s1 = g.shapeStart ? g.shapeStart[e + 1] : 0;
      const interior = Math.max(0, s1 - s0);
      const totalPts = 2 + interior;
      const pts = new Float32Array(totalPts * 2);
      pts[0] = uLat; pts[1] = uLon;
      let minLa = Math.min(uLat, vLat), maxLa = Math.max(uLat, vLat);
      let minLo = Math.min(uLon, vLon), maxLo = Math.max(uLon, vLon);
      if (interior > 0 && g.shapeLatDelta && g.shapeLonDelta) {
        let la = Math.round(uLat * 1e7), lo = Math.round(uLon * 1e7);
        for (let k = 0; k < interior; k++) {
          la += g.shapeLatDelta[s0 + k];
          lo += g.shapeLonDelta[s0 + k];
          const pLa = la / 1e7, pLo = lo / 1e7;
          pts[(k + 1) * 2] = pLa;
          pts[(k + 1) * 2 + 1] = pLo;
          if (pLa < minLa) minLa = pLa; if (pLa > maxLa) maxLa = pLa;
          if (pLo < minLo) minLo = pLo; if (pLo > maxLo) maxLo = pLo;
        }
      }
      pts[(totalPts - 1) * 2] = vLat;
      pts[(totalPts - 1) * 2 + 1] = vLon;
      if (maxLa < sLat || minLa > nLat || maxLo < wLon || minLo > eLon) continue;
      // Allow multiple graph edges of the same long OSM way by combining wayId with edge index when needed
      const edgeKey = wid * 131072 + (e & 131071);
      if (seenWays.has(edgeKey)) continue;
      seenWays.add(edgeKey);
      const hw = g.classes[g.cls[e]] || 'residential';
      const name = g.strings[g.nameIdx[e]] || '';
      const refRaw = g.strings[g.refIdx[e]] || '';
      const ref = refRaw ? refRaw.split(';')[0].trim() : undefined;
      lines.push({
        osmId: wid,
        label: name || ref || '',
        ref,
        hw,
        points: pts,
        bbox: [minLo, minLa, maxLo, maxLa],
      });
    }
  }
  return { lines, detailBounds };
}

export async function computeCorridorFromGraphs(plan: OfflineCorridor, graphs: SignedRoadGraph[], rows: GeofabrikRegionCatalog[], signal?: AbortSignal): Promise<ComputedRoute | null> {
  // Browser and audit both enforce the policy before joining any of these graphs.
  if (graphs.length !== plan.shards.length || graphs.some((g, i) => g.region !== plan.shards[i])) return null;
  const eligible = plan.localOnly ? graphs.map(localStreetGraph) : graphs;
  let path = await routeJoinedSignedNetworks(eligible, plan.from, plan.to, signal, 100);
  // Historical Golden playback uses a junction-snapped preview if the precise route
  // rejects its ambiguous approach. No general planner uses this endpoint mode.
  const junctionPreview = !path && hasUnverifiedGoldenApproach(plan.shards);
  if (junctionPreview) path = await routeJoinedSignedNetworks(eligible, plan.from, plan.to, signal, 100, 'junction-preview');
  if (!path || path.points.length < 2) return null;
  const used = path.joinedRegions ?? plan.shards;
  const cc = used.flatMap(id => { const row = rows.find(r => r.id === id); const c = row && regionCountry(row); return c ? [c] : []; });
  const route = buildComputedFromSigned(path, `OSM corridor · ${plan.title}`, plan.to, 'AUTO_FAST', cc);
  if (junctionPreview) {
    const diagnostic = route.diagnostics!;
    diagnostic.warnings = [...(diagnostic.warnings ?? []), 'Junction-snapped historical preview, not a segment-level route. Simulation only.'];
  }
  if (plan.localOnly) {
    const diagnostic = route.diagnostics!;
    diagnostic.warnings = [...(diagnostic.warnings ?? []), 'Only unnumbered mapped residential, living-street or unclassified OSM edges. Missing tags are not road surveys.'];
  }
  return route;
}
