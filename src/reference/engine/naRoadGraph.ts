/**
 * naRoadGraph.ts — Continent-wide offline road routing on the watch.
 *
 * Data: src/data/geo/naRoadNetwork.generated.ts (Natural Earth 10m North America roads, public
 * domain) — 37,955 noded junctions, 52,058 edges, 806,000 km, every edge carrying its real signed
 * designation (I-80, US-50, CA-99, ON Hwy 401, MEX-15D …). No unsigned road is in this graph.
 *
 * Design constraints (Apple Watch Series 6 / Ultra 1 WebKit):
 *   • Decoded lazily on first use into flat typed arrays (≈ 4.5 MB resident), never into objects.
 *   • Spatial index is a sorted (cellKey, edge) pair list searched by binary search — no Map/Set
 *     per cell, so it costs ~1 MB instead of ~10 MB.
 *   • A* scratch buffers (g, parent, closed, heap) are allocated once and reused across requests.
 *   • Edge geometry is decoded on demand (zig-zag varint deltas), never materialised for all edges.
 *
 * This is a highway/state-route graph, not street-level OSM: the first/last metres between the
 * request point and the nearest signed road are reported as an access distance in diagnostics and
 * in the START/ARRIVE instructions. No connector geometry is invented.
 */
import type { JjLabRoutingOptions,
  AdvOsmRegionPackId,
  AdvOsmRoadClass,
  ComputedRoute,
  RouteAvoidOptions,
  RouteManeuver,
  RouteObjective,
  RouteProfile,
} from '../types/navigation';
import { naRoadnetColumn, NA_ROADNET_META, NA_ROADNET_NAMES } from '../data/geo/naRoadNetwork.generated';

export const NA_ROAD_TYPES = ['Freeway', 'Tollway', 'Primary', 'Secondary', 'Other Paved', 'Unpaved', 'Winter', 'Ferry', 'Trail'] as const;
export type NaRoadType = (typeof NA_ROAD_TYPES)[number];
export const NA_ROAD_CLASSES = ['Interstate', 'Federal', 'State', 'Other'] as const;
const COUNTRY = ['US', 'CA', 'MX', 'BZ'] as const;

export interface NaGraph {
  nodeCount: number;
  edgeCount: number;
  /** Int32 lat/lon ×1e5 interleaved */
  nodeXY: Int32Array;
  eFrom: Uint32Array;
  eTo: Uint32Array;
  eName: Uint16Array;
  eFlags: Uint8Array;
  eCountry: Uint8Array;
  /** length in 10 m units (real full-resolution length) */
  eLen: Uint16Array;
  eGn: Uint16Array;
  eGoff: Uint32Array;
  geom: Uint8Array;
  comp: Uint32Array;
  nodeCountry: Uint8Array;
  csrStart: Uint32Array;
  csrEdge: Uint32Array;
  cellKeys: Uint32Array;
  cellVals: Uint32Array;
  /** node count per connected component id */
  compSize: Uint32Array;
  /** id of the largest (continental mainland) component */
  mainComp: number;
  /** Lazily built: 1 for nodes in the largest component of the graph WITHOUT freeway/tollway edges (US, state,
   *  provincial and federal routes only). Used to snap "avoid highways" requests onto roads that actually connect. */
  noFreewayMain?: Uint8Array;
  footprintBytes: number;
  decodeMs: number;
}

const CELL_DEG = 0.1;
const COORD = NA_ROADNET_META.coordScale;
const GEOM = NA_ROADNET_META.geomScale;
const LEN_UNIT_M = NA_ROADNET_META.lenUnitM;

// ------------------------------------------------------------------------------------------------
// Geometry helpers (local, dependency-free so Node test scripts can import this module directly)
// ------------------------------------------------------------------------------------------------
const DEG = Math.PI / 180;
export function naHaversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * DEG;
  const dLon = (lon2 - lon1) * DEG;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * DEG) * Math.cos(lat2 * DEG) * Math.sin(dLon / 2) ** 2;
  return 12742.0176 * Math.asin(Math.min(1, Math.sqrt(a)));
}
function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const y = Math.sin((lon2 - lon1) * DEG) * Math.cos(lat2 * DEG);
  const x = Math.cos(lat1 * DEG) * Math.sin(lat2 * DEG) - Math.sin(lat1 * DEG) * Math.cos(lat2 * DEG) * Math.cos((lon2 - lon1) * DEG);
  return ((Math.atan2(y, x) / DEG) + 360) % 360;
}

function b64ToBytes(s: string): Uint8Array {
  if (typeof Buffer !== 'undefined' && typeof atob === 'undefined') {
    const b = Buffer.from(s, 'base64');
    return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  }
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function aligned(bytes: Uint8Array, bpe: number): ArrayBuffer {
  if (bytes.byteOffset % bpe === 0 && bytes.byteLength % bpe === 0) return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer as ArrayBuffer;
}

// ------------------------------------------------------------------------------------------------
// Lazy singleton
// ------------------------------------------------------------------------------------------------
let GRAPH: NaGraph | null = null;

export function isNaGraphLoaded(): boolean {
  return GRAPH !== null;
}
/** Releases the decoded graph (e.g., in UltraTrac/standby). It is rebuilt on the next request. */
export function releaseNaGraph(): void {
  GRAPH = null;
  scratch = null;
}

export function getNaGraph(): NaGraph {
  if (GRAPH) return GRAPH;
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const nodeXY = new Int32Array(aligned(naRoadnetColumn('nodes'), 4));
  const rawFrom = naRoadnetColumn('from');
  const rawTo = naRoadnetColumn('to');
  const rawComp = naRoadnetColumn('comp');
  const eFlags = naRoadnetColumn('flags');
  const eCountry = naRoadnetColumn('country');
  const edgeCount = eFlags.length;
  const nodeCount = nodeXY.length / 2;
  const eFrom = rawFrom.byteLength === edgeCount * 4 ? new Uint32Array(aligned(rawFrom, 4)) : Uint32Array.from(new Uint16Array(aligned(rawFrom, 2)));
  const eTo = rawTo.byteLength === edgeCount * 4 ? new Uint32Array(aligned(rawTo, 4)) : Uint32Array.from(new Uint16Array(aligned(rawTo, 2)));
  const eName = new Uint16Array(aligned(naRoadnetColumn('name'), 2));
  const eLen = new Uint16Array(aligned(naRoadnetColumn('len'), 2));
  const eGn = new Uint16Array(aligned(naRoadnetColumn('gn'), 2));
  const geom = naRoadnetColumn('geom');
  const comp = rawComp.byteLength === nodeCount * 4 ? new Uint32Array(aligned(rawComp, 4)) : Uint32Array.from(new Uint16Array(aligned(rawComp, 2)));

  // Geometry byte offsets: one sequential varint scan.
  const eGoff = new Uint32Array(edgeCount);
  let p = 0;
  for (let e = 0; e < edgeCount; e++) {
    eGoff[e] = p;
    const n = eGn[e] * 2;
    for (let k = 0; k < n; k++) {
      while (geom[p] & 0x80) p++;
      p++;
    }
  }

  // CSR adjacency (undirected: Natural Earth carries no one-way attribute).
  const deg = new Uint32Array(nodeCount + 1);
  for (let e = 0; e < edgeCount; e++) {
    deg[eFrom[e] + 1]++;
    deg[eTo[e] + 1]++;
  }
  for (let i = 0; i < nodeCount; i++) deg[i + 1] += deg[i];
  const csrStart = deg;
  const fill = new Uint32Array(nodeCount);
  const csrEdge = new Uint32Array(edgeCount * 2);
  const nodeCountry = new Uint8Array(nodeCount);
  for (let e = 0; e < edgeCount; e++) {
    const a = eFrom[e];
    const b = eTo[e];
    csrEdge[csrStart[a] + fill[a]++] = e;
    csrEdge[csrStart[b] + fill[b]++] = e;
    nodeCountry[a] = eCountry[e];
    nodeCountry[b] = eCountry[e];
  }

  // Spatial index: (cell, edge) pairs sorted by cell key (20-bit edge slot = up to 1,048,575 edges).
  const PAIR_MOD = 1048576;
  const pairs: number[] = [];
  const seen = new Set<number>();
  const buf = new Float64Array(2 * 400);
  for (let e = 0; e < edgeCount; e++) {
    seen.clear();
    const n = decodeEdgeInto({ nodeXY, eFrom, eTo, eGn, eGoff, geom } as unknown as NaGraph, e, buf);
    for (let i = 0; i < n - 1; i++) {
      const la1 = buf[2 * i], lo1 = buf[2 * i + 1], la2 = buf[2 * i + 2], lo2 = buf[2 * i + 3];
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(la2 - la1), Math.abs(lo2 - lo1)) / (CELL_DEG * 0.5)));
      for (let s = 0; s <= steps; s++) {
        const la = la1 + (la2 - la1) * (s / steps);
        const lo = lo1 + (lo2 - lo1) * (s / steps);
        seen.add(cellKey(la, lo));
      }
    }
    for (const key of seen) pairs.push(key * PAIR_MOD + e);
  }
  const sorted = Float64Array.from(pairs).sort();
  const cellKeys = new Uint32Array(sorted.length);
  const cellVals = new Uint32Array(sorted.length);
  for (let i = 0; i < sorted.length; i++) {
    cellKeys[i] = Math.floor(sorted[i] / PAIR_MOD);
    cellVals[i] = sorted[i] % PAIR_MOD;
  }
  let maxComp = 0;
  for (let i = 0; i < nodeCount; i++) if (comp[i] > maxComp) maxComp = comp[i];
  const compSize = new Uint32Array(maxComp + 1);
  for (let i = 0; i < nodeCount; i++) compSize[comp[i]]++;
  let mainComp = 0;
  for (let c = 1; c < compSize.length; c++) if (compSize[c] > compSize[mainComp]) mainComp = c;
  const footprintBytes =
    compSize.byteLength + nodeXY.byteLength + eFrom.byteLength + eTo.byteLength + eName.byteLength + eFlags.byteLength + eCountry.byteLength + eLen.byteLength + eGn.byteLength + eGoff.byteLength + geom.byteLength + comp.byteLength + nodeCountry.byteLength + csrStart.byteLength + csrEdge.byteLength + cellKeys.byteLength + cellVals.byteLength;
  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  GRAPH = { nodeCount, edgeCount, nodeXY, eFrom, eTo, eName, eFlags, eCountry, eLen, eGn, eGoff, geom, comp, nodeCountry, csrStart, csrEdge, cellKeys, cellVals, compSize, mainComp, footprintBytes, decodeMs: t1 - t0 };
  return GRAPH;
}

function cellKey(lat: number, lon: number): number {
  const row = Math.max(0, Math.min(1799, Math.floor((lat + 90) / CELL_DEG)));
  const col = Math.max(0, Math.min(3599, Math.floor((lon + 180) / CELL_DEG)));
  return row * 4096 + col;
}

/** Decodes edge e (from→to order) as interleaved lat/lon degrees into `out`; returns point count. */
export function decodeEdgeInto(g: NaGraph, e: number, out: Float64Array): number {
  const a = g.eFrom[e];
  const b = g.eTo[e];
  let n = 0;
  out[n++] = g.nodeXY[2 * a] / COORD;
  out[n++] = g.nodeXY[2 * a + 1] / COORD;
  let pLat = Math.round(out[0] * GEOM);
  let pLon = Math.round(out[1] * GEOM);
  let p = g.eGoff[e];
  const cnt = g.eGn[e];
  const geom = g.geom;
  for (let k = 0; k < cnt; k++) {
    let v = 0, shift = 0, byte;
    do { byte = geom[p++]; v += (byte & 0x7f) * 2 ** shift; shift += 7; } while (byte & 0x80);
    pLat += (v & 1) ? -(v + 1) / 2 : v / 2;
    v = 0; shift = 0;
    do { byte = geom[p++]; v += (byte & 0x7f) * 2 ** shift; shift += 7; } while (byte & 0x80);
    pLon += (v & 1) ? -(v + 1) / 2 : v / 2;
    if (n + 2 > out.length) break; // caller buffer too small — truncated display only
    out[n++] = pLat / GEOM;
    out[n++] = pLon / GEOM;
  }
  if (n + 2 <= out.length) {
    out[n++] = g.nodeXY[2 * b] / COORD;
    out[n++] = g.nodeXY[2 * b + 1] / COORD;
  }
  return n / 2;
}
export function decodeEdge(g: NaGraph, e: number): Float64Array {
  const out = new Float64Array((g.eGn[e] + 2) * 2);
  decodeEdgeInto(g, e, out);
  return out;
}

export function naEdgeName(g: NaGraph, e: number): string {
  return NA_ROADNET_NAMES[g.eName[e]];
}
/** True when an NA road edge is a ferry or an unnumbered secondary/local connector (no route shield). */
export function isUnnumberedNaRoad(name: string): boolean {
  return !name || name === 'Ferry' || name.includes('(unnumbered)');
}
export function naEdgeType(g: NaGraph, e: number): NaRoadType {
  return NA_ROAD_TYPES[g.eFlags[e] & 0x0f] ?? 'Other Paved';
}
export function naEdgeClassIdx(g: NaGraph, e: number): number {
  return (g.eFlags[e] >> 4) & 0x03;
}
export function naEdgeLengthKm(g: NaGraph, e: number): number {
  return (g.eLen[e] * LEN_UNIT_M) / 1000;
}
/** True when the edge is a flagged data-gap bridge (border bridge, ferry terminal link, same-road gap). */
export function naEdgeIsBridge(g: NaGraph, e: number): boolean {
  return (g.eFlags[e] & 0x80) !== 0;
}
export function naEdgeCountry(g: NaGraph, e: number): string {
  return COUNTRY[g.eCountry[e]] ?? 'US';
}
export function naRoadClassOf(type: NaRoadType): AdvOsmRoadClass {
  switch (type) {
    case 'Freeway':
    case 'Tollway':
      return 'A';
    case 'Primary':
      return 'B';
    case 'Secondary':
      return 'C';
    case 'Other Paved':
      return 'D';
    case 'Unpaved':
    case 'Winter':
      return '1';
    case 'Trail':
      return '5';
    case 'Ferry':
      return 'E';
  }
}
export function naRegionFor(lat: number, lon: number, country: string): AdvOsmRegionPackId {
  if (country === 'CA') return 'Canada';
  if (country === 'MX' || country === 'BZ') return 'Mexico';
  if (lat > 51 && lon < -129) return 'USA_Alaska';
  if (lon < -104) return 'USA_West';
  if (lon < -87) return 'USA_Central';
  return 'USA_East';
}

// ------------------------------------------------------------------------------------------------
// Nearest signed road
// ------------------------------------------------------------------------------------------------
export interface NaSnap {
  edge: number;
  /** segment index within decoded edge geometry */
  seg: number;
  /** fraction along that segment */
  t: number;
  /** fraction of total edge geometry length from the edge's from-node */
  frac: number;
  lat: number;
  lon: number;
  distKm: number;
  name: string;
  type: NaRoadType;
}

function lowerBound(keys: Uint32Array, key: number): number {
  let lo = 0, hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (keys[mid] < key) lo = mid + 1; else hi = mid;
  }
  return lo;
}

const snapBuf = new Float64Array(2 * 1200);

export function nearestNaRoad(lat: number, lon: number, maxKm = 40, filter?: (edge: number) => boolean): NaSnap | null {
  const g = getNaGraph();
  const cosLat = Math.cos(lat * DEG);
  const kmPerDegLat = 110.574;
  const kmPerDegLon = 111.32 * Math.max(0.05, cosLat);
  const row0 = Math.floor((lat + 90) / CELL_DEG);
  const col0 = Math.floor((lon + 180) / CELL_DEG);
  const maxRing = Math.min(60, Math.ceil(maxKm / (CELL_DEG * Math.min(kmPerDegLat, kmPerDegLon))) + 1);
  let best: NaSnap | null = null;
  const tested = new Set<number>();
  for (let ring = 0; ring <= maxRing; ring++) {
    // Any candidate in an outer ring is at least (ring-1)*cell away: stop once the best beats that.
    const ringLowerKm = Math.max(0, ring - 1) * CELL_DEG * Math.min(kmPerDegLat, kmPerDegLon);
    if (best && best.distKm < ringLowerKm) break;
    for (let dr = -ring; dr <= ring; dr++) {
      for (let dc = -ring; dc <= ring; dc++) {
        if (Math.abs(dr) !== ring && Math.abs(dc) !== ring) continue;
        const row = row0 + dr, col = col0 + dc;
        if (row < 0 || row >= 1800 || col < 0 || col >= 3600) continue;
        const key = row * 4096 + col;
        let i = lowerBound(g.cellKeys, key);
        for (; i < g.cellKeys.length && g.cellKeys[i] === key; i++) {
          const e = g.cellVals[i];
          if (tested.has(e)) continue;
          tested.add(e);
          if (filter && !filter(e)) continue;
          const n = decodeEdgeInto(g, e, snapBuf);
          // cumulative geometry length for frac
          let total = 0;
          for (let s = 0; s < n - 1; s++) total += Math.hypot((snapBuf[2 * s + 2] - snapBuf[2 * s]) * kmPerDegLat, (snapBuf[2 * s + 3] - snapBuf[2 * s + 1]) * kmPerDegLon);
          let run = 0;
          for (let s = 0; s < n - 1; s++) {
            const ax = (snapBuf[2 * s + 1] - lon) * kmPerDegLon, ay = (snapBuf[2 * s] - lat) * kmPerDegLat;
            const bx = (snapBuf[2 * s + 3] - lon) * kmPerDegLon, by = (snapBuf[2 * s + 2] - lat) * kmPerDegLat;
            const dx = bx - ax, dy = by - ay;
            const len2 = dx * dx + dy * dy;
            const segLen = Math.sqrt(len2);
            let t = 0;
            if (len2 > 0) t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
            const px = ax + t * dx, py = ay + t * dy;
            const d = Math.sqrt(px * px + py * py);
            if (d < (best?.distKm ?? Infinity) && d <= maxKm) {
              best = {
                edge: e,
                seg: s,
                t,
                frac: total > 0 ? Math.min(1, (run + t * segLen) / total) : 0,
                lat: snapBuf[2 * s] + (snapBuf[2 * s + 2] - snapBuf[2 * s]) * t,
                lon: snapBuf[2 * s + 1] + (snapBuf[2 * s + 3] - snapBuf[2 * s + 1]) * t,
                distKm: d,
                name: naEdgeName(g, e),
                type: naEdgeType(g, e),
              };
            }
            run += segLen;
          }
        }
      }
    }
  }
  return best;
}

/** Edges whose geometry touches the bbox (for map rendering). Bounded by maxEdges. */
export function naEdgesInBBox(w: number, s: number, e: number, n: number, maxEdges = 1500): number[] {
  const g = getNaGraph();
  const out: number[] = [];
  const seen = new Set<number>();
  const r0 = Math.max(0, Math.floor((s + 90) / CELL_DEG)), r1 = Math.min(1799, Math.floor((n + 90) / CELL_DEG));
  const c0 = Math.max(0, Math.floor((w + 180) / CELL_DEG)), c1 = Math.min(3599, Math.floor((e + 180) / CELL_DEG));
  if ((r1 - r0 + 1) * (c1 - c0 + 1) > 4000) return out; // too zoomed out for the live layer
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const key = r * 4096 + c;
      let i = lowerBound(g.cellKeys, key);
      for (; i < g.cellKeys.length && g.cellKeys[i] === key; i++) {
        const edge = g.cellVals[i];
        if (seen.has(edge)) continue;
        seen.add(edge);
        out.push(edge);
        if (out.length >= maxEdges) return out;
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// Cost model
// ------------------------------------------------------------------------------------------------
export interface NaRouteOptions {
  objective?: RouteObjective;
  avoid?: Partial<RouteAvoidOptions>;
  /** Max distance (km) between a request point and the nearest signed road. */
  maxSnapKm?: number;
  /** Max A* settled states before giving up (safety valve for slow watches). */
  maxStates?: number;
  /**
   * JJ's Lab turn sculpting on the signed network. The NA layer has no intersection-control data
   * (no stop signs/signals), so maximizeStopSigns/maximizeStopLights are honestly ignored here; the
   * turn-angle shaping (minimizeLeftTurns / maximizeRightTurns) is real and applied at every junction.
   */
  lab?: Partial<JjLabRoutingOptions>;
}

/** km/h cruising speed used for time cost and ETA. Conservative, not posted limits. */
export function naSpeedKmh(type: NaRoadType, classIdx: number, country: string, divided: boolean, profile: RouteProfile): number {
  if (profile === 'TOPO_TREK') return 4.8;
  let v: number;
  switch (type) {
    case 'Freeway': v = classIdx === 0 ? 108 : 100; break;
    case 'Tollway': v = 104; break;
    case 'Primary': v = divided ? 90 : 80; break;
    case 'Secondary': v = 70; break;
    case 'Other Paved': v = 58; break;
    case 'Unpaved': v = 38; break;
    case 'Winter': v = 45; break;
    case 'Ferry': v = 28; break;
    case 'Trail': v = 12; break;
    default: v = 50;
  }
  if (country === 'MX') v *= 0.9;
  if (profile === 'ADV_OVERLAND') v = Math.min(v, 90);
  return v;
}
const FERRY_FIXED_H = 0.75;
const VMAX_KMH = 112;

function edgeCostHours(g: NaGraph, e: number, profile: RouteProfile, objective: RouteObjective, avoid: RouteAvoidOptions): number {
  const type = naEdgeType(g, e);
  const km = naEdgeLengthKm(g, e);
  if (type === 'Trail' && profile !== 'TOPO_TREK') return Infinity;
  if (avoid.avoidFerries && type === 'Ferry') return Infinity;
  if (avoid.avoidUnpaved && (type === 'Unpaved' || type === 'Winter')) return Infinity;
  const classIdx = naEdgeClassIdx(g, e);
  const country = naEdgeCountry(g, e);
  const divided = (g.eFlags[e] & 0x40) !== 0;
  let mult = 1;
  // Pedestrians are prohibited on most freeways: strong avoidance, but not unreachable, because this
  // highway-level graph lacks the local streets that would otherwise provide the legal alternative.
  if (profile === 'TOPO_TREK' && (type === 'Freeway' || type === 'Tollway')) mult *= 4;
  if (avoid.avoidTolls && type === 'Tollway') return Infinity;
  // Hard exclusion, consistent with the street router and the online provider's `exclude=motorway`: with
  // "avoid highways" on, freeways and tollways are never used, so a route is built from US/state/provincial/
  // federal routes only (or fails honestly where no such connection exists).
  if (avoid.avoidHighways && (type === 'Freeway' || type === 'Tollway')) return Infinity;
  // "No Interstates": class 0 is the signed US Interstate system. Federal (US highway, Trans-Canada) and state routes stay.
  if (avoid.avoidInterstates && classIdx === 0) return Infinity;
  // "No State/Provincial routes": class 2 is excluded so routes use federal + regional/local non-state roads only.
  if (avoid.avoidStateRoutes && classIdx === 2) return Infinity;
  // Class 2 signed state/provincial tier only; unknown, unnumbered, county, federal and ferry edges are not substitutes.
  if (avoid.stateRoutesOnly && (classIdx !== 2 || type === 'Ferry' || isUnnumberedNaRoad(naEdgeName(g, e)))) return Infinity;
  if (profile === 'ADV_OVERLAND') {
    if (type === 'Unpaved') mult *= 0.7;
    else if (type === 'Secondary' || type === 'Other Paved') mult *= 0.9;
    else if (type === 'Freeway' || type === 'Tollway') mult *= 1.35;
  }
  if (objective === 'SHORTEST') return km * mult + (type === 'Ferry' ? 5 : 0);
  let v = naSpeedKmh(type, classIdx, country, divided, profile);
  if (objective === 'LOWEST_FUEL' || objective === 'MOST_EV') v = Math.min(v, 95);
  let h = km / v;
  if (type === 'Ferry') h += FERRY_FIXED_H;
  return h * mult;
}

/**
 * JJ's Lab turn-angle shaping for the signed network, mirroring the street routers' cost table
 * (sector: left ×2.1 + 30 s, right ×0.52; tile router: left ×2.2 + 30 s, right ×0.48). The NA graph is
 * node-based, so the turn is measured from the incoming edge's last segment to the outgoing edge's first.
 */
const LAB_LEFT_MULT = 2.1, LAB_LEFT_ADD_H = 30 / 3600, LAB_RIGHT_MULT = 0.52;
function labTurnCostH(g: NaGraph, inEdge: number, outEdge: number, inForward: boolean, outForward: boolean, lab?: Partial<JjLabRoutingOptions>): { mult: number; add: number } | null {
  if (!lab || (!lab.minimizeLeftTurns && !lab.maximizeRightTurns) || inEdge === outEdge) return null;
  const inPts = decodeEdge(g, inEdge);
  const outPts = decodeEdge(g, outEdge);
  const inN = inPts.length / 2;
  const a = inForward ? [inPts[2 * (inN - 2)], inPts[2 * (inN - 2) + 1]] : [inPts[2], inPts[3]];
  const b = inForward ? [inPts[2 * (inN - 1)], inPts[2 * (inN - 1) + 1]] : [inPts[0], inPts[1]];
  const c = outForward ? [outPts[2], outPts[3]] : [outPts[2 * (outPts.length / 2 - 2)], outPts[2 * (outPts.length / 2 - 2) + 1]];
  const brg = (p: number[], q: number[]) => {
    const y = Math.sin((q[1] - p[1]) * Math.PI / 180) * Math.cos(p[0] * Math.PI / 180);
    const x = Math.cos(p[0] * Math.PI / 180) * Math.sin(q[0] * Math.PI / 180) - Math.sin(p[0] * Math.PI / 180) * Math.cos(q[0] * Math.PI / 180) * Math.cos((q[1] - p[1]) * Math.PI / 180);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  };
  const delta = ((brg(b, c) - brg(a, b) + 540) % 360) - 180;
  // The NA graph is undirected: the same physical junction traversed in the opposite direction mirrors the
  // turn. The bearings above follow travel direction (a→b is the incoming travel direction, b→c the outgoing),
  // so the sign is correct for the direction actually driven.
  // Same thresholds as classifyTurn() (the maneuver builder) and deriveTurnCounts() (the Lab counter), so the
  // router optimises exactly what the HUD counts: |Δ| < 20 straight, 20–60 slight, 60–160 turn, > 160 U-turn.
  const abs = Math.abs(delta);
  // Continuing on the same signed road through a bend of < 60° is the road curving, not a turn — the maneuver
  // builder never announces it, so the Lab must not count or penalise it either.
  if (abs < 60 && naEdgeName(g, inEdge) === naEdgeName(g, outEdge)) return null;
  const isUturn = abs >= 160;
  const isLeft = !isUturn && delta <= -20;
  const isRight = !isUturn && delta >= 20;
  const sharp = abs >= 60;
  let mult = 1, add = 0;
  // A U-turn crosses all opposing traffic: always the worst option while any turn sculpting is on, so
  // "three rights make a left" loops and reversal detours can never be produced by the Lab.
  if (isUturn) return { mult: 3, add: 180 / 3600 };
  if (lab.minimizeLeftTurns && isLeft) { mult = sharp ? LAB_LEFT_MULT : 1.5; add = sharp ? LAB_LEFT_ADD_H : LAB_LEFT_ADD_H / 2; }
  if (lab.maximizeRightTurns) {
    if (isRight) mult *= sharp ? LAB_RIGHT_MULT : 0.8;
    else if (isLeft) { mult *= sharp ? 1.65 : 1.3; add += (sharp ? 15 : 8) / 3600; }
    else mult *= 1.0; // straight-on is neutral on highways (no detour incentive)
  }
  return { mult, add };
}

// ------------------------------------------------------------------------------------------------
// A* with reusable scratch buffers
// ------------------------------------------------------------------------------------------------
interface Scratch {
  g: Float64Array;
  parent: Int32Array;
  closed: Uint8Array;
  heapNode: Int32Array;
  heapKey: Float64Array;
  touched: Int32Array;
  /** edge-state A* (JJ's Lab): g/parent keyed by directed edge id (2*e + dir) */
  gE: Float64Array;
  parentE: Int32Array;
  closedE: Uint8Array;
  touchedE: Int32Array;
}
let scratch: Scratch | null = null;
function getScratch(n: number, edgeCount = 0): Scratch {
  if (!scratch || scratch.g.length < n || scratch.gE.length < 2 * edgeCount) {
    const prev = scratch;
    scratch = {
      g: new Float64Array(n), parent: new Int32Array(n), closed: new Uint8Array(n),
      heapNode: new Int32Array(1 << 16), heapKey: new Float64Array(1 << 16), touched: new Int32Array(n),
      gE: new Float64Array(2 * edgeCount), parentE: new Int32Array(2 * edgeCount), closedE: new Uint8Array(2 * edgeCount), touchedE: new Int32Array(2 * edgeCount),
    };
    scratch.g.fill(Infinity);
    scratch.parent.fill(-1);
    scratch.gE.fill(Infinity);
    scratch.parentE.fill(-1);
    if (prev) { /* fresh scratch; previous search already cleaned up */ }
  }
  return scratch;
}

class Heap {
  size = 0;
  constructor(private s: Scratch) {}
  push(node: number, key: number): void {
    if (this.size >= this.s.heapNode.length) {
      const hn = new Int32Array(this.s.heapNode.length * 2); hn.set(this.s.heapNode); this.s.heapNode = hn;
      const hk = new Float64Array(this.s.heapKey.length * 2); hk.set(this.s.heapKey); this.s.heapKey = hk;
    }
    const hn = this.s.heapNode, hk = this.s.heapKey;
    let i = this.size++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (hk[p] <= key) break;
      hn[i] = hn[p]; hk[i] = hk[p]; i = p;
    }
    hn[i] = node; hk[i] = key;
  }
  pop(): number {
    const hn = this.s.heapNode, hk = this.s.heapKey;
    const top = hn[0];
    const lastNode = hn[--this.size], lastKey = hk[this.size];
    if (this.size > 0) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        if (l >= this.size) break;
        const c = r < this.size && hk[r] < hk[l] ? r : l;
        if (hk[c] >= lastKey) break;
        hn[i] = hn[c]; hk[i] = hk[c]; i = c;
      }
      hn[i] = lastNode; hk[i] = lastKey;
    }
    return top;
  }
  peekKey(): number { return this.s.heapKey[0]; }
}

export interface NaPathResult {
  /** edges in travel order */
  edges: number[];
  /** true when edge i is traversed from→to */
  forward: boolean[];
  /** node sequence (length edges+1) */
  nodes: number[];
  statesExpanded: number;
  costHours: number;
}

function nodeLat(g: NaGraph, n: number): number { return g.nodeXY[2 * n] / COORD; }
function nodeLon(g: NaGraph, n: number): number { return g.nodeXY[2 * n + 1] / COORD; }

/**
 * A* between two snapped positions. Start/end partial-edge costs are included; returns the node
 * path between the chosen start endpoint and the chosen end endpoint (may be empty when the
 * best path stays on a single edge).
 */
export function naSearch(start: NaSnap, end: NaSnap, profile: RouteProfile, opts: NaRouteOptions): NaPathResult | null {
  const g = getNaGraph();
  const objective = opts.objective ?? 'FASTEST';
  const avoid: RouteAvoidOptions = { avoidTolls: false, avoidHighways: false, avoidFerries: false, avoidUnpaved: false, avoidBorders: false, avoidTraffic: false, ...opts.avoid };
  const maxStates = opts.maxStates ?? 400000;
  const s = getScratch(g.nodeCount, g.edgeCount);
  const heap = new Heap(s);
  let touchedCount = 0;
  const touch = (n: number) => { s.touched[touchedCount++] = n; };
  const cleanup = () => { for (let i = 0; i < touchedCount; i++) { const n = s.touched[i]; s.g[n] = Infinity; s.parent[n] = -1; s.closed[n] = 0; } };

  const lab = opts.lab;
  const startCost = edgeCostHours(g, start.edge, profile, objective, avoid);
  const endCost = edgeCostHours(g, end.edge, profile, objective, avoid);
  if (!Number.isFinite(startCost) || !Number.isFinite(endCost)) return null;
  const hScale = objective === 'SHORTEST' ? 1 : 1 / VMAX_KMH;
  const h = (n: number) => naHaversineKm(nodeLat(g, n), nodeLon(g, n), end.lat, end.lon) * hScale;

  // Same edge: direct partial traversal (cheapest unless graph loops shorter — accepted).
  if (start.edge === end.edge) {
    return { edges: [], forward: [], nodes: [], statesExpanded: 0, costHours: Math.abs(end.frac - start.frac) * startCost };
  }
  const sa = g.eFrom[start.edge], sb = g.eTo[start.edge];
  const ea = g.eFrom[end.edge], eb = g.eTo[end.edge];
  const startCountry = g.nodeCountry[sa];
  const endPartial = (n: number) => (n === ea ? endCost * end.frac : endCost * (1 - end.frac));

  // ------------------------------------------------------------------
  // Edge-state A* when JJ's Lab turn sculpting is active (Geisberger & Vetter 2011, same model as the
  // street routers): the search state is a *directed* edge, so the cost of the next edge can depend on the
  // turn from the edge we arrived on. Without lab options the node-based search above is exact and cheaper.
  // ------------------------------------------------------------------
  if (lab && (lab.minimizeLeftTurns || lab.maximizeRightTurns)) {
    let touchedE = 0;
    const touchE = (id: number) => { s.touchedE[touchedE++] = id; };
    const cleanupE = () => { for (let i = 0; i < touchedE; i++) { const id = s.touchedE[i]; s.gE[id] = Infinity; s.parentE[id] = -1; s.closedE[id] = 0; } };
    const edgeDir = (e: number, from: number) => (g.eFrom[e] === from ? 0 : 1); // 0 = from→to, 1 = to→from
    const edgeHead = (e: number, dir: number) => (dir === 0 ? g.eTo[e] : g.eFrom[e]);
    const edgeLenCost = (e: number) => edgeCostHours(g, e, profile, objective, avoid);
    const seed = (e: number, dir: number, g0: number) => {
      const id = 2 * e + dir;
      if (g0 >= s.gE[id]) return;
      if (s.gE[id] === Infinity) touchE(id);
      s.gE[id] = g0; s.parentE[id] = -1;
      heap.push(id, g0 + h(edgeHead(e, dir)));
    };
    // dir 0 drives from→to, so its head is eTo and the remaining part of the start edge is (1 − frac);
    // dir 1 heads to eFrom and costs frac. (Identical to the node search's s.g[sb] / s.g[sa] seeds.)
    seed(start.edge, 0, startCost * (1 - start.frac));
    seed(start.edge, 1, startCost * start.frac);
    let bestE = Infinity, bestEId = -1, expandedE = 0;
    while (heap.size > 0) {
      const key = heap.peekKey();
      if (key >= bestE) break;
      const id = heap.pop();
      if (s.closedE[id]) continue;
      s.closedE[id] = 1;
      expandedE++;
      if (expandedE > maxStates) { cleanupE(); return null; }
      const e = id >> 1, dir = id & 1;
      const u = edgeHead(e, dir);
      if (u === ea || u === eb) {
        const cand = s.gE[id] + endPartial(u);
        if (cand < bestE) { bestE = cand; bestEId = id; }
      }
      const gu = s.gE[id];
      for (let i = g.csrStart[u], iEnd = g.csrStart[u + 1]; i < iEnd; i++) {
        const ne = g.csrEdge[i];
        const ndir = edgeDir(ne, u);
        const nid = 2 * ne + ndir;
        if (ne === e) continue; // no reversal onto the edge just driven
        if (s.closedE[nid]) continue;
        const v = edgeHead(ne, ndir);
        if (avoid.avoidBorders && g.nodeCountry[v] !== startCountry) continue;
        const c = edgeLenCost(ne);
        if (!Number.isFinite(c)) continue;
        const shaped = labTurnCostH(g, e, ne, dir === 0, ndir === 0, lab);
        const step = shaped ? c * shaped.mult + (shaped.add > 0 ? Math.max(shaped.add, c * 0.5) : 0) : c;
        const ng = gu + step;
        if (ng < s.gE[nid]) {
          if (s.gE[nid] === Infinity) touchE(nid);
          s.gE[nid] = ng; s.parentE[nid] = id;
          heap.push(nid, ng + h(v));
        }
      }
    }
    if (bestEId < 0) { cleanupE(); return null; }
    // Reconstruct in the node-search format: nodes[0] is the start endpoint reached via the (partial) start
    // edge, and edges[i] joins nodes[i] → nodes[i+1]. The seed (start-edge) state itself is not an edge of the
    // path — route assembly adds the partial start piece from the snap.
    const chain: number[] = [];
    for (let cur = bestEId; cur !== -1; cur = s.parentE[cur]) chain.push(cur);
    chain.reverse();
    const edges: number[] = [], forward: boolean[] = [];
    const nodes: number[] = [edgeHead(chain[0] >> 1, chain[0] & 1)];
    for (let k = 1; k < chain.length; k++) {
      const e = chain[k] >> 1, dir = chain[k] & 1;
      edges.push(e); forward.push(dir === 0); nodes.push(edgeHead(e, dir));
    }
    const cost = bestE;
    cleanupE();
    return { edges, forward, nodes, statesExpanded: expandedE, costHours: cost };
  }

  s.g[sa] = startCost * start.frac; s.parent[sa] = -1; touch(sa); heap.push(sa, s.g[sa] + h(sa));
  if (sb !== sa) { s.g[sb] = startCost * (1 - start.frac); s.parent[sb] = -1; touch(sb); heap.push(sb, s.g[sb] + h(sb)); }
  let best = Infinity, bestNode = -1, expanded = 0;
  while (heap.size > 0) {
    const key = heap.peekKey();
    if (key >= best) break;
    const u = heap.pop();
    if (s.closed[u]) continue;
    s.closed[u] = 1;
    expanded++;
    if (expanded > maxStates) { cleanup(); return null; }
    if (u === ea || u === eb) {
      const cand = s.g[u] + endPartial(u);
      if (cand < best) { best = cand; bestNode = u; }
    }
    const gu = s.g[u];
    for (let i = g.csrStart[u], iEnd = g.csrStart[u + 1]; i < iEnd; i++) {
      const e = g.csrEdge[i];
      const v = g.eFrom[e] === u ? g.eTo[e] : g.eFrom[e];
      if (s.closed[v]) continue;
      if (avoid.avoidBorders && g.nodeCountry[v] !== startCountry) continue;
      const c = edgeCostHours(g, e, profile, objective, avoid);
      if (!Number.isFinite(c)) continue;
      const ng = gu + c;
      if (ng < s.g[v]) {
        if (s.g[v] === Infinity) touch(v);
        s.g[v] = ng; s.parent[v] = e;
        heap.push(v, ng + h(v));
      }
    }
  }
  if (bestNode < 0) { cleanup(); return null; }
  const edges: number[] = [], nodes: number[] = [bestNode];
  let cur = bestNode;
  while (s.parent[cur] !== -1) {
    const e = s.parent[cur];
    edges.push(e);
    cur = g.eFrom[e] === cur ? g.eTo[e] : g.eFrom[e];
    nodes.push(cur);
  }
  edges.reverse(); nodes.reverse();
  const forward = edges.map((e, i) => g.eFrom[e] === nodes[i]);
  const cost = best;
  cleanup();
  return { edges, forward, nodes, statesExpanded: expanded, costHours: cost };
}

// ------------------------------------------------------------------------------------------------
// Route assembly → ComputedRoute
// ------------------------------------------------------------------------------------------------
function classifyTurn(prev: number, next: number): RouteManeuver['turnType'] {
  const d = ((next - prev + 540) % 360) - 180;
  if (Math.abs(d) < 20) return 'STRAIGHT';
  if (d >= 20 && d < 60) return 'SLIGHT_RIGHT';
  if (d >= 60 && d < 160) return 'RIGHT';
  if (d <= -20 && d > -60) return 'SLIGHT_LEFT';
  if (d <= -60 && d > -160) return 'LEFT';
  return 'UTURN';
}
function cardinal(b: number): string {
  return ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'][Math.round(((b % 360) + 360) % 360 / 45) % 8];
}

export interface NaRouteRequest {
  from: { lat: number; lon: number; headingDeg?: number };
  to: { lat: number; lon: number; label?: string };
  profile: RouteProfile;
  options?: NaRouteOptions;
}

export interface NaRouteFailure { ok: false; reason: 'NO_ROAD_NEAR_ORIGIN' | 'NO_ROAD_NEAR_DEST' | 'DISCONNECTED' | 'SEARCH_LIMIT' | 'SAME_POINT'; message: string; originSnap?: NaSnap | null; destSnap?: NaSnap | null }
export interface NaRouteSuccess { ok: true; route: ComputedRoute; originSnap: NaSnap; destSnap: NaSnap }

function computeNaRoadRouteRaw(req: NaRouteRequest): NaRouteSuccess | NaRouteFailure {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const g = getNaGraph();
  const profile = req.profile;
  const opts = req.options ?? {};
  const maxSnapKm = opts.maxSnapKm ?? 25;
  const objective = opts.objective ?? 'FASTEST';
  const avoid: RouteAvoidOptions = { avoidTolls: false, avoidHighways: false, avoidFerries: false, avoidUnpaved: false, avoidBorders: false, avoidTraffic: false, ...opts.avoid };
  if (avoid.avoidStateRoutes && avoid.stateRoutesOnly) {
    return { ok: false, reason: 'DISCONNECTED', message: 'Cannot both exclude state/provincial routes and restrict to state/provincial routes only.' };
  }
  const usable = (e: number) => Number.isFinite(edgeCostHours(g, e, profile, objective, avoid));
  // Prefer the continental mainland component so a 2-node stub fragment near a city centre never
  // masquerades as "the" highway; fall back to any component for genuine islands (Hawaii, PR, NL).
  // With a road class excluded, a point often snaps first to a short stub whose only outlet is the excluded class (e.g. a
  // 5-node "MO-9" fragment beside I-70). Snap onto the largest connected piece of the allowed network so the search
  // starts on roads that connect; the access distance is still measured and disclosed. State-routes-only networks have
  // no dominant piece (the largest holds about 10% of nodes), so there the nearest allowed road is used and the
  // connectivity check below reports honestly when two places are in different pieces.
  const mode = activeSubgraph(avoid);
  const sub = mode ? subgraphComponents(g, mode) : null;
  const inMain = (e: number) => !sub || mode === 'stateOnly' || sub.label[g.eFrom[e]] === sub.mainLabel;
  const onMain = (e: number) => usable(e) && (mode === 'stateOnly' || g.comp[g.eFrom[e]] === g.mainComp) && inMain(e);
  let a = nearestNaRoad(req.from.lat, req.from.lon, maxSnapKm, onMain);
  let b = nearestNaRoad(req.to.lat, req.to.lon, maxSnapKm, onMain);
  if (!a || !b) {
    const anyA = nearestNaRoad(req.from.lat, req.from.lon, maxSnapKm, usable);
    const anyB = nearestNaRoad(req.to.lat, req.to.lon, maxSnapKm, usable);
    if (!anyA) return { ok: false, reason: 'NO_ROAD_NEAR_ORIGIN', message: `No ${mode ? 'connected allowed ' : 'signed '}road within ${maxSnapKm} km of the origin in the offline North America network.`, originSnap: null };
    if (!anyB) return { ok: false, reason: 'NO_ROAD_NEAR_DEST', message: `No signed road within ${maxSnapKm} km of the destination in the offline North America network.`, originSnap: anyA, destSnap: null };
    // Same island component on both ends → route inside it; otherwise choose the largest shared component.
    if (g.comp[g.eFrom[anyA.edge]] === g.comp[g.eFrom[anyB.edge]]) { a = anyA; b = anyB; }
    else {
      const compA = g.comp[g.eFrom[anyA.edge]], compB = g.comp[g.eFrom[anyB.edge]];
      const bOnA = nearestNaRoad(req.to.lat, req.to.lon, maxSnapKm, e => usable(e) && g.comp[g.eFrom[e]] === compA);
      const aOnB = nearestNaRoad(req.from.lat, req.from.lon, maxSnapKm, e => usable(e) && g.comp[g.eFrom[e]] === compB);
      if (bOnA) { a = anyA; b = bOnA; } else if (aOnB) { a = aOnB; b = anyB; } else { a = a ?? anyA; b = b ?? anyB; }
    }
  }
  if (sub && sub.label[g.eFrom[a.edge]] !== sub.label[g.eFrom[b.edge]]) {
    const na = sub.sizes.get(sub.label[g.eFrom[a.edge]]) ?? 0, nb = sub.sizes.get(sub.label[g.eFrom[b.edge]]) ?? 0, total = g.nodeCount;
    const what = mode === 'stateOnly' ? 'State and provincial routes alone'
      : mode === 'noInterstateNoState' || mode === 'noInterstateNoStateNoFreeway' ? 'Non-Interstate, non-state routes'
      : mode === 'noState' ? 'Without state/provincial routes'
      : mode === 'noInterstate' ? 'Without Interstates' : 'Without freeways';
    return { ok: false, reason: 'DISCONNECTED', message: `${what} do not connect ${a.name} and ${b.name} in the offline data (they lie in separate pieces of ${na.toLocaleString()} and ${nb.toLocaleString()} of ${total.toLocaleString()} junctions). No route was invented; relax road exclusions for this trip.`, originSnap: a, destSnap: b };
  }
  if (g.comp[g.eFrom[a.edge]] !== g.comp[g.eFrom[b.edge]]) {
    return { ok: false, reason: 'DISCONNECTED', message: `${a.name} and ${b.name} are on separate road networks (island/ferry gap) in the offline data. No route was invented.`, originSnap: a, destSnap: b };
  }
  if (a.edge === b.edge && Math.abs(a.frac - b.frac) < 1e-6) return { ok: false, reason: 'SAME_POINT', message: 'Origin and destination resolve to the same road point.', originSnap: a, destSnap: b };
  const path = naSearch(a, b, profile, opts);
  if (!path) return { ok: false, reason: 'SEARCH_LIMIT', message: 'No road path found within the offline network (search limit or avoid options exclude every connection).', originSnap: a, destSnap: b };

  // ---- Geometry assembly: list of traversed pieces [edge, forward, fromFrac, toFrac]
  type Piece = { edge: number; forward: boolean; f0: number; f1: number };
  const pieces: Piece[] = [];
  if (path.edges.length === 0 && a.edge === b.edge) {
    pieces.push({ edge: a.edge, forward: b.frac >= a.frac, f0: a.frac, f1: b.frac });
  } else {
    if (!path.nodes.length) return { ok: false, reason: 'DISCONNECTED', message: 'The snapped roads do not have a mapped junction.' };
    const firstNode = path.nodes[0];
    const startForward = firstNode === g.eTo[a.edge];
    pieces.push({ edge: a.edge, forward: startForward, f0: a.frac, f1: startForward ? 1 : 0 });
    for (let i = 0; i < path.edges.length; i++) pieces.push({ edge: path.edges[i], forward: path.forward[i], f0: path.forward[i] ? 0 : 1, f1: path.forward[i] ? 1 : 0 });
    const lastNode = path.nodes[path.nodes.length - 1];
    const endForward = lastNode === g.eFrom[b.edge];
    pieces.push({ edge: b.edge, forward: endForward, f0: endForward ? 0 : 1, f1: b.frac });
  }

  const lat: number[] = [], lon: number[] = [], pieceStartIdx: number[] = [];
  const buf = new Float64Array(2 * 1200);
  const pushPt = (la: number, lo: number) => {
    const n = lat.length;
    if (n > 0 && Math.abs(lat[n - 1] - la) < 1e-7 && Math.abs(lon[n - 1] - lo) < 1e-7) return;
    lat.push(la); lon.push(lo);
  };
  for (const pc of pieces) {
    const n = decodeEdgeInto(g, pc.edge, buf);
    // cumulative fractions along geometry
    const cum = new Float64Array(n);
    for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + naHaversineKm(buf[2 * i - 2], buf[2 * i - 1], buf[2 * i], buf[2 * i + 1]);
    const total = cum[n - 1] || 1;
    const lo = Math.min(pc.f0, pc.f1) * total, hi = Math.max(pc.f0, pc.f1) * total;
    const pts: Array<[number, number]> = [];
    const interp = (d: number): [number, number] => {
      let i = 1; while (i < n - 1 && cum[i] < d) i++;
      const segLen = cum[i] - cum[i - 1] || 1;
      const t = Math.max(0, Math.min(1, (d - cum[i - 1]) / segLen));
      return [buf[2 * i - 2] + (buf[2 * i] - buf[2 * i - 2]) * t, buf[2 * i - 1] + (buf[2 * i + 1] - buf[2 * i - 1]) * t];
    };
    pts.push(interp(lo));
    for (let i = 0; i < n; i++) if (cum[i] > lo && cum[i] < hi) pts.push([buf[2 * i], buf[2 * i + 1]]);
    pts.push(interp(hi));
    if (pc.f1 < pc.f0) pts.reverse();
    pushPt(pts[0][0], pts[0][1]);
    pieceStartIdx.push(lat.length - 1); // start at the actual shared vertex even when it was deduplicated
    for (let i = 1; i < pts.length; i++) pushPt(pts[i][0], pts[i][1]);
  }
  const pointCount = lat.length;
  if (pointCount < 2) return { ok: false, reason: 'SAME_POINT', message: 'Route geometry collapsed to a single point.', originSnap: a, destSnap: b };
  const polyline = new Float32Array(pointCount * 4);
  let cumKm = 0;
  for (let i = 0; i < pointCount; i++) {
    if (i > 0) cumKm += naHaversineKm(lat[i - 1], lon[i - 1], lat[i], lon[i]);
    polyline[i * 4] = lat[i]; polyline[i * 4 + 1] = lon[i]; polyline[i * 4 + 2] = 0; polyline[i * 4 + 3] = cumKm;
  }
  // Float32 rounding: make the stored cumulative total authoritative.
  const totalDistanceKm = polyline[(pointCount - 1) * 4 + 3];

  // ---- Durations / per-piece stats
  let totalHours = 0, ferryKm = 0, unpavedKm = 0, tollKm = 0, freewayKm = 0, interstateKm = 0, stateKm = 0, federalKm = 0, otherKm = 0, winterKm = 0, bridgeCount = 0, bridgeKm = 0;
  const countries = new Set<string>();
  const regions = new Set<AdvOsmRegionPackId>();
  let borderCrossings = 0, prevCountry = '';
  const pieceHours: number[] = [];
  for (const pc of pieces) {
    const frac = Math.abs(pc.f1 - pc.f0);
    const hrs = edgeCostHoursForEta(g, pc.edge, profile) * frac;
    pieceHours.push(hrs);
    totalHours += hrs;
    const km = naEdgeLengthKm(g, pc.edge) * frac;
    const type = naEdgeType(g, pc.edge);
    if (type === 'Ferry') ferryKm += km;
    if (type === 'Unpaved') unpavedKm += km;
    if (type === 'Winter') winterKm += km;
    if (type === 'Tollway') tollKm += km;
    if (type === 'Freeway' || type === 'Tollway') freewayKm += km;
    { const ci = naEdgeClassIdx(g, pc.edge); if (ci === 0) interstateKm += km; else if (ci === 1) federalKm += km; else if (ci === 2) stateKm += km; else otherKm += km; }
    if (naEdgeIsBridge(g, pc.edge)) { bridgeCount++; bridgeKm += km; }
    const c = naEdgeCountry(g, pc.edge);
    if (prevCountry && c !== prevCountry) borderCrossings++;
    prevCountry = c;
    countries.add(c);
    regions.add(naRegionFor(nodeLat(g, g.eFrom[pc.edge]), nodeLon(g, g.eFrom[pc.edge]), c));
  }
  const totalDurationMin = Math.max(1, totalHours * 60);
  const kmPerHourAvg = totalDistanceKm / Math.max(1e-6, totalHours);

  // ---- Maneuvers (name change or significant deflection)
  const maneuvers: RouteManeuver[] = [];
  const destLabel = req.to.label ?? 'Destination';
  const pieceName = (i: number) => naEdgeName(g, pieces[i].edge);
  const cumAt = (ptIdx: number) => polyline[Math.min(pointCount - 1, ptIdx) * 4 + 3];
  const bearingAt = (ptIdx: number, forward: boolean) => {
    const i = Math.max(0, Math.min(pointCount - 2, forward ? ptIdx : ptIdx - 1));
    return bearingDeg(lat[i], lon[i], lat[i + 1], lon[i + 1]);
  };
  const startBearing = bearingAt(0, true);
  const mk = (ptIdx: number, turnType: RouteManeuver['turnType'], instruction: string, roadName: string, pieceIdx: number, accessKm = 0): RouteManeuver => {
    const e = pieces[Math.min(pieceIdx, pieces.length - 1)].edge;
    const type = naEdgeType(g, e);
    const cum = cumAt(ptIdx);
    const country = naEdgeCountry(g, e);
    return {
      stepIndex: maneuvers.length,
      nodeId: g.eFrom[e],
      nodeName: roadName,
      instruction,
      turnType,
      roadName,
      roadClass: naRoadClassOf(type),
      legDistanceKm: 0,
      cumulativeDistanceKm: cum,
      etaMinutes: (cum / Math.max(1e-6, totalDistanceKm)) * totalDurationMin,
      lat: lat[Math.min(pointCount - 1, ptIdx)],
      lon: lon[Math.min(pointCount - 1, ptIdx)],
      ele: 0,
      warnings: [],
      regionPack: naRegionFor(lat[Math.min(pointCount - 1, ptIdx)], lon[Math.min(pointCount - 1, ptIdx)], country),
      shieldRef: isUnnumberedNaRoad(roadName) ? undefined : roadName,
      jcvKind: type === 'Freeway' || type === 'Tollway' ? 'HIGHWAY_SPLIT' : 'URBAN_TURN',
      signSource: 'NONE',
      accessNote: accessKm > 0 ? `${Math.round(accessKm * 1000)} m access via local streets (not in offline network)` : undefined,
    };
  };
  const firstName = pieceName(0);
  maneuvers.push(mk(0, 'START', `Head ${cardinal(startBearing)} on ${firstName}${a.distKm > 0.1 ? ` (reach it ${fmtAccess(a.distKm)} from your start — local streets are not in the offline network)` : ''}`, firstName, 0, a.distKm));
  for (let i = 1; i < pieces.length; i++) {
    const name = pieceName(i), prevName = pieceName(i - 1);
    const ptIdx = pieceStartIdx[i];
    if (ptIdx <= 0 || ptIdx >= pointCount - 1) continue;
    const bIn = bearingAt(ptIdx, false), bOut = bearingAt(ptIdx, true);
    const turn = classifyTurn(bIn, bOut);
    const typeNow = naEdgeType(g, pieces[i].edge), typePrev = naEdgeType(g, pieces[i - 1].edge);
    const nameChanged = name !== prevName;
    if (!nameChanged && turn === 'STRAIGHT') continue;
    // Merge trivial jitter: same name, slight turn within 1 km of previous maneuver
    const last = maneuvers[maneuvers.length - 1];
    if (!nameChanged && (turn === 'SLIGHT_LEFT' || turn === 'SLIGHT_RIGHT') && cumAt(ptIdx) - last.cumulativeDistanceKm < 1.0) continue;
    let instruction: string;
    if (typeNow === 'Ferry') instruction = `Board the ferry (${name === 'Ferry' ? 'vehicle ferry crossing' : name})`;
    else if (typePrev === 'Ferry') instruction = `Disembark the ferry onto ${name}`;
    else if (!nameChanged) instruction = `${turn === 'UTURN' ? 'Make a U-turn to stay' : turn.includes('LEFT') ? 'Keep left to stay' : 'Keep right to stay'} on ${name}`;
    else if ((typePrev === 'Freeway' || typePrev === 'Tollway') && typeNow !== 'Freeway' && typeNow !== 'Tollway') instruction = `Take the exit ${turn.includes('LEFT') ? 'on the left ' : ''}onto ${name}`;
    else if (turn === 'STRAIGHT') instruction = `Continue onto ${name}`;
    else if (turn === 'SLIGHT_LEFT') instruction = `Keep left onto ${name}`;
    else if (turn === 'SLIGHT_RIGHT') instruction = `Keep right onto ${name}`;
    else if (turn === 'LEFT') instruction = `Turn left onto ${name}`;
    else if (turn === 'RIGHT') instruction = `Turn right onto ${name}`;
    else instruction = `Make a U-turn onto ${name}`;
    const m = mk(ptIdx, turn === 'STRAIGHT' && nameChanged ? 'STRAIGHT' : turn, instruction, name, i);
    if ((typePrev === 'Freeway' || typePrev === 'Tollway') && typeNow !== 'Freeway' && typeNow !== 'Tollway') m.jcvKind = 'FREEWAY_EXIT';
    if (typeNow === 'Ferry' || typePrev === 'Ferry') m.jcvKind = 'BORDER_HANDOFF';
    maneuvers.push(m);
  }
  const lastName = pieceName(pieces.length - 1);
  const arrive = mk(pointCount - 1, 'ARRIVE', `Arrive at ${destLabel}${b.distKm > 0.1 ? ` — ${fmtAccess(b.distKm)} beyond ${lastName} via local streets (not in offline network)` : ''}`, lastName, pieces.length - 1, b.distKm);
  arrive.cumulativeDistanceKm = totalDistanceKm;
  arrive.etaMinutes = totalDurationMin;
  maneuvers.push(arrive);
  for (let i = 0; i < maneuvers.length - 1; i++) maneuvers[i].legDistanceKm = Math.max(0, maneuvers[i + 1].cumulativeDistanceKm - maneuvers[i].cumulativeDistanceKm);

  const warnings: string[] = [
    'Computed fully offline on the built-in signed North America highway & state-route network (Natural Earth 10m). Local streets between your endpoints and the nearest signed road are not included.',
  ];
  warnings.push('Highway-level guidance only: signed-route changes and distances on generalized centrelines (about 100 m). Ramps, lanes, one-way carriageways, turn restrictions and closures are not mapped. Follow road signs.');
  if (a.distKm > 0.1) warnings.push(`Origin is ${fmtAccess(a.distKm)} from ${a.name}; that access leg is not drawn.`);
  if (b.distKm > 0.1) warnings.push(`Destination is ${fmtAccess(b.distKm)} from ${b.name}; that access leg is not drawn.`);
  if (ferryKm > 0) warnings.push(`Includes ${ferryKm.toFixed(0)} km of ferry crossing (schedules not modelled; 45 min boarding allowance per crossing).`);
  if (unpavedKm > 0) warnings.push(`Includes ${unpavedKm.toFixed(0)} km of unpaved road.`);
  if (winterKm > 0) warnings.push(`Includes ${winterKm.toFixed(0)} km of seasonal winter/ice road — may be closed.`);
  if (avoid.avoidInterstates) warnings.push(interstateKm > 0 ? `Interstate avoidance could not exclude ${interstateKm.toFixed(0)} km.` : `No Interstate used: ${federalKm.toFixed(0)} km on US/federal highways, ${stateKm.toFixed(0)} km on state/provincial routes, and ${otherKm.toFixed(0)} km on regional/local connectors. Non-Interstate freeways may still appear.`);
  if (avoid.avoidStateRoutes) warnings.push(stateKm > 0 ? `State-route avoidance could not exclude ${stateKm.toFixed(0)} km.` : `No state/provincial routes used: ${federalKm.toFixed(0)} km on federal routes and ${otherKm.toFixed(0)} km on non-state regional/local roads.`);
  if (avoid.stateRoutesOnly) warnings.push(interstateKm + federalKm + otherKm > 0 ? `State-route restriction could not exclude ${(interstateKm + federalKm + otherKm).toFixed(0)} km.` : 'Mapped state/provincial routes only: excludes local, ferry, Interstate and federal routes.');
  if (avoid.avoidHighways) warnings.push(freewayKm > 0 ? `Highway avoidance could not exclude ${freewayKm.toFixed(0)} km.` : 'Freeways and tollways excluded as requested: this route uses US, state, provincial and federal routes only.');
  if (borderCrossings > 0) warnings.push(`Crosses an international border ${borderCrossings} time(s) (${[...countries].join(' → ')}); documents and port-of-entry hours apply.`);
  if (profile === 'TOPO_TREK' && freewayKm > 0) warnings.push(`On foot: ${freewayKm.toFixed(0)} km follow freeway/tollway corridors where pedestrians are usually prohibited — use the parallel frontage/local roads, which are not in this offline layer.`);
  if (bridgeCount > 0) warnings.push(`${bridgeCount} short data-gap link(s) totalling ${(bridgeKm * 1000).toFixed(0)} m were inferred where source road stubs do not meet. They are not verified mapped roads or border crossings.`);
  warnings.push('No one-way, turn-restriction, closure, or live-traffic data exists in this offline layer; obey signage.');

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const route: ComputedRoute = {
    originId: 0,
    destinationId: 0,
    profile,
    kind: 'GRAPH',
    destLabel,
    destLat: req.to.lat,
    destLon: req.to.lon,
    totalDistanceKm,
    totalDurationMin,
    totalAscentM: 0,
    totalDescentM: 0,
    computeTimeMs: t1 - t0,
    ramUsedBytes: g.footprintBytes + (scratch ? scratch.g.byteLength + scratch.parent.byteLength + scratch.closed.byteLength + scratch.heapKey.byteLength + scratch.heapNode.byteLength : 0) + polyline.byteLength,
    crossedRegions: [...regions],
    polyline,
    pointCount,
    maneuvers,
    upAhead: [],
    objective,
    avoid,
    tollSegmentsCount: tollKm > 0 ? 1 : 0,
    ferrySegmentsCount: ferryKm > 0 ? pieces.filter(p => naEdgeType(g, p.edge) === 'Ferry').length : 0,
    diagnostics: {
      algorithm: 'NA_ROADNET_ASTAR',
      guidanceLevel: 'HIGHWAY',
      statesExpanded: path.statesExpanded,
      roadFollowPct: bridgeCount ? Math.max(0, Math.min(99, Math.round(100 * (1 - bridgeKm / Math.max(totalDistanceKm, 0.001))))) : 100,
      offRoadConnectorKm: 0,
      isOnlineFetched: false,
      sourceLabel: 'Natural Earth 10m North America roads (offline, built-in)',
      startSnapM: Math.round(a.distKm * 1000),
      endSnapM: Math.round(b.distKm * 1000),
      unrecordedNames: 0,
      elevationComplete: false,
      elevationSource: 'UNAVAILABLE',
      warnings,
      dataTimestamp: Date.parse(NA_ROADNET_META.builtAt),
      requestedFrom: { lat: req.from.lat, lon: req.from.lon, label: 'Origin' },
      requestedTo: { lat: req.to.lat, lon: req.to.lon, label: destLabel },
    },
    analytics: undefined,
  };
  // Expose a few extra honest figures without widening the shared type.
  (route as ComputedRoute & { naStats?: Record<string, number> }).naStats = { freewayKm, interstateKm, federalKm, stateKm, otherKm, ferryKm, unpavedKm, tollKm, bridgeCount, bridgeKm, avgKmh: kmPerHourAvg, pieces: pieces.length, decodeMs: g.decodeMs };
  return { ok: true, route, originSnap: a, destSnap: b };
}

/** Left/right counts exactly as the JJ's Lab counter (deriveTurnCounts) and the HUD see them. */
function labTurnCounts(r: ComputedRoute): { left: number; right: number; uturn: number } {
  let left = 0, right = 0, uturn = 0;
  for (const m of r.maneuvers) {
    if (m.turnType === 'UTURN') uturn++;
    else if (m.turnType === 'LEFT' || m.turnType === 'SLIGHT_LEFT') left++;
    else if (m.turnType === 'RIGHT' || m.turnType === 'SLIGHT_RIGHT') right++;
  }
  return { left, right, uturn };
}

/**
 * Public entry point. Without JJ's Lab turn sculpting this is the plain node A*. With sculpting it also runs the
 * edge-state search and applies a Pareto guard: the sculpted route is used only if it is at least as good on every
 * metric the user asked for (fewer-or-equal lefts for "Min Left Turns", more-or-equal rights for "Max Right
 * Turns", never more U-turns) and strictly better on at least one; otherwise the unshaped route is returned with
 * a note. The Lab can therefore never make a route worse on the metric it is meant to improve.
 */
/**
 * Year-round vehicle ferries that the open road dataset omits but that are the only road link to a province.
 * Each is one real, scheduled crossing with published distance and sailing time. They are used only when the two
 * endpoints are otherwise on separate networks, are always announced as a ferry step, and are never drawn as road.
 */
export const NA_FERRY_LINKS = [
  {
    id: 'marine-atlantic-north-sydney-port-aux-basques',
    name: 'Marine Atlantic ferry (North Sydney, NS – Port aux Basques, NL)',
    a: { lat: 46.2087, lon: -60.2525, label: 'North Sydney ferry terminal, NS' },
    b: { lat: 47.5722, lon: -59.1364, label: 'Port aux Basques ferry terminal, NL' },
    km: 178, hours: 7,
  },
] as const;

function joinWithFerry(r1: ComputedRoute, r2: ComputedRoute, link: (typeof NA_FERRY_LINKS)[number]): ComputedRoute {
  const n1 = r1.pointCount, n2 = r2.pointCount;
  const polyline = new Float32Array((n1 + n2) * 4);
  polyline.set(r1.polyline.subarray(0, n1 * 4), 0);
  const kmOffset = r1.totalDistanceKm + link.km;
  for (let i = 0; i < n2; i++) {
    const o = (n1 + i) * 4;
    polyline[o] = r2.polyline[i * 4]; polyline[o + 1] = r2.polyline[i * 4 + 1]; polyline[o + 2] = r2.polyline[i * 4 + 2];
    polyline[o + 3] = r2.polyline[i * 4 + 3] + kmOffset;
  }
  const ferryMin = (link.hours + FERRY_FIXED_H) * 60;
  const minOffset = r1.totalDurationMin + ferryMin;
  const before = r1.maneuvers.filter((m) => m.turnType !== 'ARRIVE');
  const last = r1.maneuvers[r1.maneuvers.length - 1];
  const board: RouteManeuver = {
    ...last, turnType: 'STRAIGHT', nodeName: link.name, roadName: link.name,
    instruction: `Board the ${link.name}: about ${link.km} km, ${link.hours} h at sea. Check sailings and reservations.`,
    legDistanceKm: link.km, cumulativeDistanceKm: r1.totalDistanceKm, etaMinutes: r1.totalDurationMin,
    lat: r1.polyline[(n1 - 1) * 4], lon: r1.polyline[(n1 - 1) * 4 + 1],
    shieldRef: undefined, exitRef: undefined, signboardDest: undefined, signSource: 'NONE', isJunctionRamp: false,
  };
  const after = r2.maneuvers.filter((m) => m.turnType !== 'START').map((m) => ({ ...m, cumulativeDistanceKm: m.cumulativeDistanceKm + kmOffset, etaMinutes: m.etaMinutes + minOffset }));
  const maneuvers = [...before, board, ...after].map((m, i) => ({ ...m, stepIndex: i }));
  const note = `Includes the ${link.name}: ${link.km} km and about ${link.hours} h at sea plus a 45 min boarding allowance. Sailings, reservations, fares and weather cancellations are not modelled; the crossing is drawn as a straight line.`;
  const route: ComputedRoute = {
    ...r2,
    originId: r1.originId,
    totalDistanceKm: r1.totalDistanceKm + link.km + r2.totalDistanceKm,
    totalDurationMin: r1.totalDurationMin + ferryMin + r2.totalDurationMin,
    totalAscentM: r1.totalAscentM + r2.totalAscentM, totalDescentM: r1.totalDescentM + r2.totalDescentM,
    computeTimeMs: r1.computeTimeMs + r2.computeTimeMs, ramUsedBytes: polyline.byteLength,
    crossedRegions: [...new Set([...r1.crossedRegions, ...r2.crossedRegions])],
    polyline, pointCount: n1 + n2, maneuvers,
    ferrySegmentsCount: (r1.ferrySegmentsCount ?? 0) + (r2.ferrySegmentsCount ?? 0) + 1,
    tollSegmentsCount: (r1.tollSegmentsCount ?? 0) + (r2.tollSegmentsCount ?? 0),
    diagnostics: {
      ...r2.diagnostics!,
      statesExpanded: (r1.diagnostics?.statesExpanded ?? 0) + (r2.diagnostics?.statesExpanded ?? 0),
      startSnapM: r1.diagnostics?.startSnapM, requestedFrom: r1.diagnostics?.requestedFrom,
      warnings: [...new Set([note, ...(r1.diagnostics?.warnings ?? []), ...(r2.diagnostics?.warnings ?? [])])],
    },
  };
  const s1 = (r1 as ComputedRoute & { naStats?: Record<string, number> }).naStats ?? {}, s2 = (r2 as ComputedRoute & { naStats?: Record<string, number> }).naStats ?? {};
  (route as ComputedRoute & { naStats?: Record<string, number> }).naStats = {
    freewayKm: (s1.freewayKm ?? 0) + (s2.freewayKm ?? 0), ferryKm: (s1.ferryKm ?? 0) + (s2.ferryKm ?? 0) + link.km,
    interstateKm: (s1.interstateKm ?? 0) + (s2.interstateKm ?? 0), federalKm: (s1.federalKm ?? 0) + (s2.federalKm ?? 0), stateKm: (s1.stateKm ?? 0) + (s2.stateKm ?? 0), otherKm: (s1.otherKm ?? 0) + (s2.otherKm ?? 0),
    unpavedKm: (s1.unpavedKm ?? 0) + (s2.unpavedKm ?? 0), tollKm: (s1.tollKm ?? 0) + (s2.tollKm ?? 0),
    bridgeCount: (s1.bridgeCount ?? 0) + (s2.bridgeCount ?? 0),
    bridgeKm: (s1.bridgeKm ?? 0) + (s2.bridgeKm ?? 0),
    pieces: (s1.pieces ?? 0) + (s2.pieces ?? 0) + 1, modelledFerryLinks: 1,
  };
  return route;
}

export type NaSubgraph = 'noFreeway' | 'noInterstate' | 'noState' | 'noInterstateNoState' | 'noInterstateNoStateNoFreeway' | 'stateOnly' | 'otherOnly';
const subgraphCache = new WeakMap<NaGraph, Map<NaSubgraph, { label: Int32Array; mainLabel: number; sizes: Map<number, number>; activeNodes: number }>>();
function subgraphAllows(g: NaGraph, e: number, which: NaSubgraph): boolean {
  const t = naEdgeType(g, e);
  if (t === 'Trail') return false;
  const cls = naEdgeClassIdx(g, e);
  if (which === 'noFreeway') return t !== 'Freeway' && t !== 'Tollway';
  if (which === 'noInterstate') return cls !== 0;
  if (which === 'noState') return cls !== 2;
  if (which === 'noInterstateNoState') return cls !== 0 && cls !== 2;
  if (which === 'noInterstateNoStateNoFreeway') return cls !== 0 && cls !== 2 && t !== 'Freeway' && t !== 'Tollway';
  if (which === 'otherOnly') return cls === 3 && t !== 'Ferry';
  return cls === 2 && t !== 'Ferry' && !isUnnumberedNaRoad(naEdgeName(g, e));
}
/** Connected components of the graph restricted to the roads a routing mode may use (built once per mode). */
export function subgraphComponents(g: NaGraph, which: NaSubgraph): { label: Int32Array; mainLabel: number; sizes: Map<number, number>; activeNodes: number } {
  let perGraph = subgraphCache.get(g);
  if (!perGraph) { perGraph = new Map(); subgraphCache.set(g, perGraph); }
  const hit = perGraph.get(which);
  if (hit) return hit;
  const parent = new Int32Array(g.nodeCount);
  const used = new Uint8Array(g.nodeCount);
  for (let i = 0; i < g.nodeCount; i++) parent[i] = i;
  const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  for (let e = 0; e < g.edgeCount; e++) {
    if (!subgraphAllows(g, e, which)) continue;
    used[g.eFrom[e]] = 1; used[g.eTo[e]] = 1;
    const a = find(g.eFrom[e]), b = find(g.eTo[e]);
    if (a !== b) parent[a] = b;
  }
  const label = new Int32Array(g.nodeCount), sizes = new Map<number, number>();
  let mainLabel = -1, best = 0, activeNodes = 0;
  for (let n = 0; n < g.nodeCount; n++) {
    const r = find(n); label[n] = r;
    if (used[n]) activeNodes++;
    const c = (sizes.get(r) ?? 0) + 1; sizes.set(r, c); if (c > best) { best = c; mainLabel = r; }
  }
  const out = { label, mainLabel, sizes, activeNodes };
  perGraph.set(which, out);
  return out;
}
/** Which restricted subgraph (if any) a request is confined to. Stricter modes win. */
function activeSubgraph(avoid: RouteAvoidOptions): NaSubgraph | null {
  if (avoid.stateRoutesOnly) return 'stateOnly';
  if (avoid.avoidInterstates && avoid.avoidStateRoutes && avoid.avoidHighways) return 'noInterstateNoStateNoFreeway';
  if (avoid.avoidInterstates && avoid.avoidStateRoutes) return 'noInterstateNoState';
  if (avoid.avoidStateRoutes) return 'noState';
  if (avoid.avoidHighways) return 'noFreeway';
  if (avoid.avoidInterstates) return 'noInterstate';
  return null;
}

export function computeNaRoadRoute(req: NaRouteRequest): NaRouteSuccess | NaRouteFailure {
  if (req.options?.avoid?.localRoadsOnly) return { ok: false, reason: 'DISCONNECTED', message: 'Local roads only requires a connected detailed OSM extract; this is a signed highway overview.' };
  const direct = computeNaRoadRouteOnGraph(req);
  if (direct.ok || direct.reason !== 'DISCONNECTED' || (req.options?.avoid?.avoidFerries || req.options?.avoid?.stateRoutesOnly)) return direct;
  for (const link of NA_FERRY_LINKS) {
    for (const [near, far] of [[link.a, link.b], [link.b, link.a]] as const) {
      const leg1 = computeNaRoadRouteOnGraph({ ...req, to: { lat: near.lat, lon: near.lon, label: near.label } });
      if (!leg1.ok) continue;
      const leg2 = computeNaRoadRouteOnGraph({ ...req, from: { lat: far.lat, lon: far.lon } });
      if (!leg2.ok) continue;
      return { ok: true, route: joinWithFerry(leg1.route, leg2.route, link), originSnap: leg1.originSnap, destSnap: leg2.destSnap };
    }
  }
  return direct;
}

function computeNaRoadRouteOnGraph(req: NaRouteRequest): NaRouteSuccess | NaRouteFailure {
  const lab = req.options?.lab;
  const sculpt = Boolean(lab && (lab.minimizeLeftTurns || lab.maximizeRightTurns));
  if (!sculpt) return computeNaRoadRouteRaw(req);
  const base = computeNaRoadRouteRaw({ ...req, options: { ...req.options, lab: undefined } });
  if (!base.ok) return base;
  const shaped = computeNaRoadRouteRaw(req);
  const b = labTurnCounts(base.route);
  const note = (r: ComputedRoute, text: string) => { r.diagnostics = { ...r.diagnostics!, warnings: [...(r.diagnostics?.warnings ?? []), text] }; };
  if (!shaped.ok) { note(base.route, "JJ's Lab turn sculpting found no alternative on the signed network; the fastest route is shown."); return base; }
  const sh = labTurnCounts(shaped.route);
  const leftOk = !lab!.minimizeLeftTurns || sh.left <= b.left;
  const rightOk = !lab!.maximizeRightTurns || sh.right >= b.right;
  const uOk = sh.uturn <= b.uturn;
  const strictly = (lab!.minimizeLeftTurns && sh.left < b.left) || (lab!.maximizeRightTurns && sh.right > b.right) || sh.uturn < b.uturn;
  if (leftOk && rightOk && uOk && strictly) {
    const extra = shaped.route.totalDurationMin - base.route.totalDurationMin;
    note(shaped.route, `JJ's Lab turn sculpting: lefts ${b.left}→${sh.left}, rights ${b.right}→${sh.right}, U-turns ${b.uturn}→${sh.uturn}; ${extra >= 0 ? '+' : ''}${extra.toFixed(0)} min vs fastest. Signed network has no stop-sign/signal data, so those Lab options are not applied here.`);
    return shaped;
  }
  note(base.route, `JJ's Lab turn sculpting: no signed-network alternative improves the requested turn counts without making another worse (fastest: ${b.left} left / ${b.right} right); the fastest route is kept.`);
  return base;
}

function edgeCostHoursForEta(g: NaGraph, e: number, profile: RouteProfile): number {
  const type = naEdgeType(g, e);
  const km = naEdgeLengthKm(g, e);
  let h = km / naSpeedKmh(type, naEdgeClassIdx(g, e), naEdgeCountry(g, e), (g.eFlags[e] & 0x40) !== 0, profile);
  if (type === 'Ferry') h += FERRY_FIXED_H;
  return h;
}
function fmtAccess(km: number): string {
  return km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`;
}

export function naGraphStats(): { nodes: number; edges: number; names: number; totalKm: number; footprintBytes: number; loaded: boolean; decodeMs: number } {
  return { nodes: NA_ROADNET_META.nodes, edges: NA_ROADNET_META.edges, names: NA_ROADNET_META.names, totalKm: NA_ROADNET_META.totalKm, footprintBytes: GRAPH?.footprintBytes ?? 0, loaded: GRAPH !== null, decodeMs: GRAPH?.decodeMs ?? 0 };
}
