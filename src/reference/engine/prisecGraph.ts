/**
 * prisecGraph.ts — On-device routing on US Census TIGER/Line PRISECROADS chunks.
 *
 * Data: public/prisec/<ST>.<sha12>.prs.bin (PRS1 or its byte-exact PRZ2 transport)
 * + public/prisec/index.json (per-state file, bytes, SHA-256, measured bbox). Every state
 * chunk is SHA-256 verified against the index before it is used; a mismatch is a hard failure, never
 * a silent fallback. Only states intersecting the route corridor are loaded (bounded RAM).
 *
 * Honest limits (also stated on every route's warnings): Census centrelines carry no one-way flags,
 * ramp topology, turn restrictions, toll flags, lane counts or closures. Planning previews only, US states + DC + PR only; Canada/Mexico stay on the
 * Natural Earth signed graph. Requests asking for toll/ferry/unpaved/border avoidance are refused
 * (those attributes do not exist here) so the caller falls back to a graph that can honor them.
 */
import { inflatePrsPayload, MAX_PRS_PACKED_BYTES, MAX_PRS_RAW_BYTES, prsLayout } from './prisecCodec';
import { readBounded } from '../../lib/boundedFetch';
import { MAP_CACHE } from './deviceLibrary';
import { isAppOffline } from './offlineMode';
import type {
  AdvOsmRegionPackId,
  AdvOsmRoadClass,
  ComputedRoute,
  RouteAvoidOptions,
  RouteManeuver,
  RouteObjective,
  RouteProfile,
} from '../types/navigation';

export const PRS_CLASSES = ['Interstate', 'U.S. route', 'State route', 'County route', 'Other'] as const;
/** Class-based cruise-speed estimates (km/h). Estimates, disclosed on the route; never speed limits. */
const CLASS_KMH = [105, 90, 80, 65, 50];
const CLASS_ROAD: AdvOsmRoadClass[] = ['A', 'B', 'C', 'D', 'D'];

export interface PrsVariant { file: string; bytes: number; sha256: string; transportBytes?: number }
export interface PrsIndexEntry extends PrsVariant {
  installed?: boolean;
  fips: string; state: string; tigerYear?: number; nodes: number; edges: number; km: number;
  bbox: [number, number, number, number];
  rawBytes: number;
  /** Previous compressed representation of the SAME raw graph, for existing saved copies only. */
  previous?: PrsVariant;
}

export function stateMapPart(v: PrsVariant) {
  return { url: `${v.file}?sha256=${v.sha256}`, bytes: v.bytes, sha: v.sha256 };
}
export interface PrsState {
  st: string;
  tigerYear?: number;
  nodes: Int32Array; // [lat, lon] ×1e-6 interleaved
  a: Uint32Array; b: Uint32Array; lenDm: Uint32Array; cls: Uint8Array;
  nameIdx: Uint32Array; geomStart: Uint32Array; geomDelta: Int32Array;
  strings: string[];
}

const DEG = Math.PI / 180;
export function prsHaversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * DEG, dLon = (lon2 - lon1) * DEG;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * DEG) * Math.cos(lat2 * DEG) * Math.sin(dLon / 2) ** 2;
  return 12742.0176 * Math.asin(Math.min(1, Math.sqrt(a)));
}
function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const y = Math.sin((lon2 - lon1) * DEG) * Math.cos(lat2 * DEG);
  const x = Math.cos(lat1 * DEG) * Math.sin(lat2 * DEG) - Math.sin(lat1 * DEG) * Math.cos(lat2 * DEG) * Math.cos((lon2 - lon1) * DEG);
  return ((Math.atan2(y, x) / DEG) + 360) % 360;
}

/** Decode either transport into views of one canonical PRS1 image. */
export function decodePrsChunk(bytes: Uint8Array, transportBytes?: number): PrsState {
  let raw = inflatePrsPayload(bytes, transportBytes);
  const { header, slabs } = prsLayout(raw);
  if (raw.byteOffset % 4) raw = new Uint8Array(raw);
  const N = header.nodes, E = header.edges;
  const u32 = (i: number, n: number) => new Uint32Array(raw.buffer, raw.byteOffset + slabs[i].start, n);
  const i32 = (i: number) => new Int32Array(raw.buffer, raw.byteOffset + slabs[i].start, slabs[i].bytes / 4);
  const nodes = i32(0), a = u32(1, E), b = u32(2, E), lenDm = u32(3, E);
  const cls = raw.subarray(slabs[4].start, slabs[4].start + E);
  const nameIdx = u32(5, E), geomStart = u32(6, E + 1), geomDelta = i32(7);
  if (geomStart[0] !== 0 || geomStart[E] * 2 !== geomDelta.length) throw Error('PRS1 geometry count mismatch');
  for (let i = 0; i < E; i++) if (a[i] >= N || b[i] >= N || cls[i] > 4 || nameIdx[i] >= header.strings.length || !lenDm[i] || geomStart[i + 1] < geomStart[i]) throw Error('Invalid PRS1 edge');
  return { st: header.state, tigerYear: Number.isInteger(header.tigerYear) ? header.tigerYear : undefined, nodes, a, b, lenDm, cls, nameIdx, geomStart, geomDelta, strings: header.strings };
}

/** Census FULLNAME → display name + shield ref. State context supplies the state-route prefix. */
export function normalizePrsName(full: string, st: string): { display: string; shield?: string } {
  const s = (full || '').trim();
  let m = /^Interstate\s+(\d+)\s*(.*?)$/i.exec(s) || /^I\s*-\s*(\d+)\s*(.*?)$/i.exec(s);
  if (m) return { display: `I-${m[1]}${m[2] ? ' ' + m[2] : ''}`.trim(), shield: `I-${m[1]}` };
  m = /^US\s+(?:Hwy|Rte|Highway|Route)\s+(\d+)\s*(.*?)$/i.exec(s) || /^U\.S\.\s+(?:Hwy|Rte)\s+(\d+)\s*(.*?)$/i.exec(s);
  if (m) return { display: `US-${m[1]}${m[2] ? ' ' + m[2] : ''}`.trim(), shield: `US-${m[1]}` };
  m = /^State\s+(?:Rte|Hwy|Route|Highway)\s+(\d+)\s*(.*?)$/i.exec(s);
  if (m) return { display: `${st}-${m[1]}${m[2] ? ' ' + m[2] : ''}`.trim(), shield: `${st}-${m[1]}` };
  m = /^(County\s+(?:Rd|Rte|Road|Hwy)|Co\s+(?:Rd|Rte))\s+(.+)$/i.exec(s);
  if (m) return { display: s };
  return { display: s || 'Unnamed road' };
}

export type PrsPolicy = 'all' | 'noInterstate' | 'noState' | 'stateOnly' | 'noInterstateNoState' | 'localOnly';
export function policyForAvoid(avoid: Partial<RouteAvoidOptions> | undefined): PrsPolicy {
  if (avoid?.localRoadsOnly) return 'localOnly';
  if (avoid?.stateRoutesOnly) return 'stateOnly';
  if (avoid?.avoidInterstates && avoid?.avoidStateRoutes) return 'noInterstateNoState';
  if (avoid?.avoidStateRoutes) return 'noState';
  if (avoid?.avoidInterstates) return 'noInterstate';
  return 'all';
}
function allowClass(pol: PrsPolicy, c: number): boolean {
  switch (pol) {
    case 'all': return true;
    case 'noInterstate': return c !== 0;
    case 'noState': return c !== 2;
    case 'stateOnly': return c === 2;
    case 'noInterstateNoState': return c === 1 || c === 3 || c === 4;
    case 'localOnly': return c === 3 || c === 4;
  }
}

/** Minimum Euclidean distance in degrees from a bbox [s,w,n,e] to the chord A→B (0 if segment intersects box). */
export function bboxDistanceToSegmentDeg(
  b: [number, number, number, number],
  aLat: number,
  aLon: number,
  bLat: number,
  bLon: number,
): number {
  const [s, w, n, e] = b;
  const pointToBox = (lat: number, lon: number) => {
    const dy = lat < s ? s - lat : lat > n ? lat - n : 0;
    const dx = lon < w ? w - lon : lon > e ? lon - e : 0;
    return Math.hypot(dx, dy);
  };
  let best = Math.min(pointToBox(aLat, aLon), pointToBox(bLat, bLon));
  if (best === 0) return 0;
  // Sample along chord + test closest point on chord to each box corner & centre
  const dLat = bLat - aLat, dLon = bLon - aLon, len2 = dLat * dLat + dLon * dLon;
  const projectT = (lat: number, lon: number) => len2 > 1e-12 ? Math.max(0, Math.min(1, ((lat - aLat) * dLat + (lon - aLon) * dLon) / len2)) : 0;
  const probes: Array<[number, number]> = [
    [(s + n) * 0.5, (w + e) * 0.5],
    [s, w], [s, e], [n, w], [n, e],
  ];
  for (const [pLat, pLon] of probes) {
    const t = projectT(pLat, pLon);
    const d = pointToBox(aLat + dLat * t, aLon + dLon * t);
    if (d < best) best = d;
    if (best === 0) return 0;
  }
  const steps = Math.max(4, Math.min(24, Math.ceil(Math.sqrt(len2) / 0.8)));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const d = pointToBox(aLat + dLat * t, aLon + dLon * t);
    if (d < best) best = d;
    if (best === 0) return 0;
  }
  return best;
}

/** States whose measured bbox intersects the corridor tube around A→B. Pure; no I/O. */
export function corridorStates(index: PrsIndexEntry[], from: { lat: number; lon: number }, to: { lat: number; lon: number }): PrsIndexEntry[] {
  const chordDeg = Math.hypot(to.lat - from.lat, to.lon - from.lon);
  const pad = Math.min(2.2, 0.55 + 0.10 * Math.max(Math.abs(to.lat - from.lat), Math.abs(to.lon - from.lon)));
  const tubeDeg = Math.max(0.7, Math.min(1.65, 0.45 + 0.06 * chordDeg));
  const s = Math.min(from.lat, to.lat) - pad, n = Math.max(from.lat, to.lat) + pad;
  const w = Math.min(from.lon, to.lon) - pad, e = Math.max(from.lon, to.lon) + pad;
  return index.filter((st) => {
    const b = st.bbox; if (!b) return true; // no bbox, no exclusion: load it
    if (!(b[0] <= n && b[2] >= s && b[1] <= e && b[3] >= w)) return false;
    return bboxDistanceToSegmentDeg(b, from.lat, from.lon, to.lat, to.lon) <= tubeDeg;
  });
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(d)].map((v) => v.toString(16).padStart(2, '0')).join('');
}

export interface PrsLoadResult { states: PrsState[]; bytes: number; missingStates?: string[] }
let indexCache: { states: PrsIndexEntry[]; at: number } | null = null;
export async function loadPrsIndex(fetchFn: typeof fetch = fetch): Promise<PrsIndexEntry[]> {
  const useCache = fetchFn === globalThis.fetch;
  if (useCache && indexCache && Date.now() - indexCache.at < 60_000) return indexCache.states;
  const r = await fetchFn('/prisec/index.json', { cache: 'no-store' });
  if (!r.ok) throw new Error('Census state graph catalog unavailable');
  const { states } = JSON.parse(new TextDecoder().decode(await readBounded(r, 256 * 1024))) as { states: PrsIndexEntry[] };
  if (!Array.isArray(states) || states.length > 64) throw new Error('Invalid Census state graph catalog');
  // A 52-state source catalog is NOT 52 locally hosted road graphs. Only content-addressed
  // installed receipts can be proposed for routing; a missing state must fail as a gap.
  const installed = states.filter(s => s.installed !== false && validVariant(s, s.state) &&
    Number.isSafeInteger(s.edges) && s.edges > 0 && Number.isSafeInteger(s.nodes) && s.nodes > 0);
  if (useCache) indexCache = { states: installed, at: Date.now() };
  return installed;
}

function validVariant(v: PrsVariant, state: string): boolean {
  return /^[A-Z]{2}$/.test(state) && /^[a-f0-9]{64}$/.test(v.sha256)
    && v.file === `/prisec/${state}.${v.sha256.slice(0, 12)}.prs.bin`
    && Number.isSafeInteger(v.bytes) && v.bytes > 0 && v.bytes <= MAX_PRS_PACKED_BYTES;
}

/** Same immutable keys as Map Library. A save made before a pure recompression remains valid.
 * Offline never looks for state payloads on the network or in the transient worker cache. */
export async function loadPrsCorridor(
  from: { lat: number; lon: number }, to: { lat: number; lon: number },
  fetchFn: typeof fetch = fetch, maxStates = 26, maxBytes = 26 * 1048576,
  offlineOnly = isAppOffline(),
): Promise<PrsLoadResult> {
  const index = await loadPrsIndex(fetchFn);
  const candidates = corridorStates(index, from, to);
  const saved = offlineOnly && typeof caches !== 'undefined' ? await caches.open(MAP_CACHE) : null;
  if (offlineOnly && !saved) throw new Error('Offline map storage is unavailable.');
  const want: Array<{ entry: PrsIndexEntry; file: PrsVariant; response?: Response }> = [];
  const missingStates: string[] = [];
  for (const entry of candidates) {
    if (!validVariant(entry, entry.state) || !Number.isSafeInteger(entry.nodes) || entry.nodes < 1 || !Number.isSafeInteger(entry.edges) || entry.edges < 1
      || !Number.isSafeInteger(entry.rawBytes) || entry.rawBytes < 1 || entry.rawBytes > MAX_PRS_RAW_BYTES) throw new Error(`Invalid state graph receipt: ${entry.state}`);
    let file: PrsVariant = entry;
    if (saved) {
      let response = await saved.match(stateMapPart(entry).url);
      if (!response && entry.previous && validVariant(entry.previous, entry.state)) {
        file = entry.previous;
        response = await saved.match(stateMapPart(file).url);
      }
      if (!response) { missingStates.push(entry.state); continue; }
      want.push({ entry, file, response });
    } else want.push({ entry, file });
  }
  if (!want.length) throw new Error(offlineOnly ? 'No saved state graph covers this corridor. Save the required states in Map library.' : 'No Census state graph covers this corridor.');
  if (want.length > maxStates) throw new Error(`This corridor needs ${want.length} state chunks; the limit is ${maxStates}. Split the trip.`);
  const bytes = want.reduce((t, { file }) => t + file.bytes, 0);
  const workingBytes = want.reduce((t, { entry }) => t + entry.rawBytes + 110 * entry.edges + 85 * entry.nodes, 0);
  const deviceLimit = (typeof window === 'undefined' || window.innerWidth > 440 ? 144 : 24) * 1048576;
  if (bytes > maxBytes || workingBytes > deviceLimit) throw new Error('The state graph search exceeds the device budget. Split the trip into shorter legs.');
  const states: PrsState[] = [];
  for (const { entry, file, response } of want) {
    const r = response ?? await fetchFn(stateMapPart(file).url, { cache: 'force-cache', signal: AbortSignal.timeout(12_000) });
    if (!r.ok) throw new Error(`State graph unavailable: ${entry.state}`);
    const buf = await readBounded(r, file.bytes);
    if (buf.length !== file.bytes) throw new Error(`State graph size changed: ${entry.state}`);
    if ((await sha256Hex(buf)) !== file.sha256) throw new Error(`State graph checksum failed: ${entry.state}`);
    const decoded = decodePrsChunk(buf, file.transportBytes ?? entry.rawBytes);
    if (decoded.st !== entry.state || decoded.a.length !== entry.edges || decoded.nodes.length / 2 !== entry.nodes) throw new Error(`State graph identity mismatch: ${entry.state}`);
    states.push(decoded);
  }
  return { states, bytes, missingStates };
}

// -----------------------------------------------------------------------------------------------
// Assembled multi-state graph + A*
// -----------------------------------------------------------------------------------------------
interface Assembled {
  n: number; lat: Float64Array; lon: Float64Array;
  head: Int32Array; to: Int32Array; nxt: Int32Array; w: Float64Array; cls: Uint8Array;
  eref: Int32Array; sref: Int32Array; // edge index + state index per directed arc
  states: PrsState[];
}
function assemble(states: PrsState[], pol: PrsPolicy): Assembled {
  const key = new Map<string, number>();
  const lat: number[] = [], lon: number[] = [];
  const maps: Uint32Array[] = [];
  for (const s of states) {
    const map = new Uint32Array(s.nodes.length / 2);
    for (let i = 0; i < map.length; i++) {
      const k = s.nodes[i * 2] + ',' + s.nodes[i * 2 + 1];
      let v = key.get(k);
      if (v === undefined) { v = lat.length; key.set(k, v); lat.push(s.nodes[i * 2] / 1e6); lon.push(s.nodes[i * 2 + 1] / 1e6); }
      map[i] = v;
    }
    maps.push(map);
  }
  const n = lat.length;
  const EA: number[] = [], EB: number[] = [], W: number[] = [], C: number[] = [], ER: number[] = [], SR: number[] = [];
  states.forEach((s, si) => {
    for (let e = 0; e < s.a.length; e++) {
      if (!allowClass(pol, s.cls[e])) continue;
      const u = maps[si][s.a[e]], v = maps[si][s.b[e]];
      if (u === v) continue;
      const km = s.lenDm[e] / 10000;
      EA.push(u); EB.push(v); W.push(km); C.push(s.cls[e]); ER.push(e); SR.push(si);
    }
  });
  const head = new Int32Array(n).fill(-1);
  const m2 = EA.length * 2;
  const to = new Int32Array(m2), nxt = new Int32Array(m2), w = new Float64Array(m2), cls = new Uint8Array(m2), eref = new Int32Array(m2), sref = new Int32Array(m2);
  for (let i = 0; i < EA.length; i++) {
    for (let d = 0; d < 2; d++) {
      const a = d ? i * 2 + 1 : i * 2, u = d ? EB[i] : EA[i], v = d ? EA[i] : EB[i];
      to[a] = v; w[a] = W[i]; cls[a] = C[i]; eref[a] = ER[i]; sref[a] = SR[i]; nxt[a] = head[u]; head[u] = a;
    }
  }
  return { n, lat: Float64Array.from(lat), lon: Float64Array.from(lon), head, to, nxt, w, cls, eref, sref, states };
}

function nearestNode(g: Assembled, lat: number, lon: number, maxKm: number): { idx: number; distKm: number } | null {
  let best = -1, bd = Infinity;
  for (let i = 0; i < g.n; i++) {
    if (g.head[i] < 0 || Math.abs(g.lat[i] - lat) > 0.5 || Math.abs(g.lon[i] - lon) > 0.7) continue;
    const d = prsHaversineKm(lat, lon, g.lat[i], g.lon[i]);
    if (d < bd) { bd = d; best = i; }
  }
  return best >= 0 && bd <= maxKm ? { idx: best, distKm: bd } : null;
}

function astar(g: Assembled, s: number, t: number, objective: RouteObjective): { prev: Int32Array; prevArc: Int32Array; expanded: number; found: boolean } {
  const N = g.n;
  const gg = new Float64Array(N).fill(Infinity);
  const prev = new Int32Array(N).fill(-1), prevArc = new Int32Array(N).fill(-1);
  const closed = new Uint8Array(N);
  const hn: number[] = [], hk: number[] = [];
  const h = (v: number) => prsHaversineKm(g.lat[v], g.lon[v], g.lat[t], g.lon[t]);
  const push = (v: number, k: number) => {
    let i = hn.length; hn.push(v); hk.push(k);
    while (i > 0) { const p = (i - 1) >> 1; if (hk[i] < hk[p]) { const tv = hn[i]; hn[i] = hn[p]; hn[p] = tv; const tk = hk[i]; hk[i] = hk[p]; hk[p] = tk; i = p; } else break; }
  };
  const pop = (): number => {
    const top = hn[0], lv = hn.pop()!, lk = hk.pop()!;
    if (hn.length) { hn[0] = lv; hk[0] = lk; let i = 0; for (;;) { const l = i * 2 + 1, r = l + 1; let s2 = i; if (l < hn.length && hk[l] < hk[s2]) s2 = l; if (r < hn.length && hk[r] < hk[s2]) s2 = r; if (s2 === i) break; const tv = hn[i]; hn[i] = hn[s2]; hn[s2] = tv; const tk = hk[i]; hk[i] = hk[s2]; hk[s2] = tk; i = s2; } }
    return top;
  };
  const cost = (arc: number) => {
    const km = g.w[arc];
    if (objective === 'SHORTEST') return km;
    return km / CLASS_KMH[g.cls[arc]]; // hours; SHORTEST uses km with haversine heuristic
  };
  const hh = (v: number) => objective === 'SHORTEST' ? h(v) : h(v) / 105;
  gg[s] = 0; push(s, hh(s));
  let expanded = 0;
  while (hn.length) {
    const u = pop();
    if (closed[u]) continue;
    closed[u] = 1; expanded++;
    if (u === t) return { prev, prevArc, expanded, found: true };
    for (let a = g.head[u]; a >= 0; a = g.nxt[a]) {
      const v = g.to[a];
      if (closed[v]) continue;
      const nd = gg[u] + cost(a);
      if (nd < gg[v]) { gg[v] = nd; prev[v] = u; prevArc[v] = a; push(v, nd + hh(v)); }
    }
  }
  return { prev, prevArc, expanded, found: false };
}

/** Full edge geometry (A → interior points → B). Caller orients with `forward`. Empty on corruption. */
function edgeGeometry(s: PrsState, e: number, forward: boolean): Array<[number, number]> {
  const ax = s.nodes[s.a[e] * 2] / 1e6, ay = s.nodes[s.a[e] * 2 + 1] / 1e6;
  const bx = s.nodes[s.b[e] * 2] / 1e6, by = s.nodes[s.b[e] * 2 + 1] / 1e6;
  const g0 = s.geomStart[e], g1 = s.geomStart[e + 1];
  const seq: Array<[number, number]> = [[ax, ay]];
  let pla = Math.round(ax * 1e6), plo = Math.round(ay * 1e6);
  for (let p = g0; p < g1; p++) { pla += s.geomDelta[p * 2]; plo += s.geomDelta[p * 2 + 1]; seq.push([pla / 1e6, plo / 1e6]); }
  seq.push([bx, by]);
  // The decoded interior must actually bridge A→B, else the edge is corrupt, not guessable.
  const end = seq[seq.length - 1];
  if (Math.abs(end[0] - bx) > 2e-6 || Math.abs(end[1] - by) > 2e-6) return [];
  if (!forward) seq.reverse();
  return seq;
}

const STATE_REGION: Record<string, AdvOsmRegionPackId> = (() => {
  const east = 'ME NH VT MA RI CT NY NJ PA DE MD DC VA WV NC SC GA FL OH MI IN KY TN AL MS WI IL'.split(' ');
  const central = 'ND SD NE KS MN IA MO AR LA OK TX'.split(' ');
  const m: Record<string, AdvOsmRegionPackId> = {};
  for (const s of east) m[s] = 'USA_East';
  for (const s of central) m[s] = 'USA_Central';
  for (const s of 'MT WY CO NM ID UT AZ NV WA OR CA NV'.split(' ')) if (!m[s]) m[s] = 'USA_West';
  m.AK = 'USA_Alaska'; m.HI = 'USA_Hawaii'; m.PR = 'USA_Territories';
  return m;
})();

export interface PrsRouteRequest {
  from: { lat: number; lon: number };
  to: { lat: number; lon: number; label?: string };
  profile: RouteProfile;
  options?: { objective?: RouteObjective; avoid?: Partial<RouteAvoidOptions>; maxSnapKm?: number };
  /** Never fetch state payloads from the network for an offline preparation. */
  offlineOnly?: boolean;
  fetchFn?: typeof fetch;
  loaded?: PrsLoadResult;
  /** 'TIGER_COUNTY': chunks are junction-split county street files (see tigerRouter.ts), not PRISEC states. */
  source?: 'PRISEC' | 'TIGER_COUNTY';
  policyLabel?: string;
}
export type PrsRouteResult = { ok: true; route: ComputedRoute; originSnap: { distKm: number; name: string }; destSnap: { distKm: number; name: string } }
  | { ok: false; reason: 'DISCONNECTED' | 'POLICY_UNSUPPORTED' | 'LOAD_FAILED'; message: string };

function classifyTurn(prev: number | null, next: number): RouteManeuver['turnType'] {
  if (prev === null) return 'START';
  const d = ((next - prev + 540) % 360) - 180;
  if (Math.abs(d) < 18) return 'STRAIGHT';
  if (d >= 18 && d < 55) return 'SLIGHT_RIGHT';
  if (d >= 55 && d < 160) return 'RIGHT';
  if (d <= -18 && d > -55) return 'SLIGHT_LEFT';
  if (d <= -55 && d > -160) return 'LEFT';
  return 'UTURN';
}

export async function computePrisecRoute(req: PrsRouteRequest): Promise<PrsRouteResult> {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const avoid: RouteAvoidOptions = { avoidTolls: false, avoidHighways: false, avoidFerries: false, avoidUnpaved: false, avoidBorders: false, avoidTraffic: false, ...req.options?.avoid };
  const objective: RouteObjective = req.options?.objective ?? 'FASTEST';
  if (avoid.avoidStateRoutes && avoid.stateRoutesOnly) return { ok: false, reason: 'POLICY_UNSUPPORTED', message: 'State-only and avoid-state options cannot be combined.' };
  // Census RTTYP is not a freeway/access classification: a US or state route may
  // still be a freeway, and county/other is not proof of an unnumbered local street.
  // Never relabel those classes as a satisfied strict highway or local-only policy.
  if (avoid.avoidTolls || avoid.avoidFerries || avoid.avoidUnpaved || avoid.avoidBorders || avoid.avoidHighways || avoid.localRoadsOnly || avoid.avoidTraffic) {
    return { ok: false, reason: 'POLICY_UNSUPPORTED', message: 'The Census centreline layer cannot verify the selected access, freeway, local-only, toll, surface, border or traffic restrictions.' };
  }
  if (req.profile === 'TOPO_TREK') {
    return { ok: false, reason: 'POLICY_UNSUPPORTED', message: 'Census road centrelines do not establish pedestrian access or trail connectivity.' };
  }
  if (objective === 'LOWEST_FUEL' || objective === 'MOST_EV') {
    return { ok: false, reason: 'POLICY_UNSUPPORTED', message: 'Fuel/EV objectives need a model the Census centreline layer does not carry.' };
  }
  const pol = policyForAvoid(avoid);
  const maxSnapKm = req.options?.maxSnapKm ?? 12;
  let loaded = req.loaded;
  try {
    loaded ??= await loadPrsCorridor(req.from, req.to, req.fetchFn, 26, 26 * 1048576, req.offlineOnly || isAppOffline());
  } catch (e) {
    return { ok: false, reason: 'LOAD_FAILED', message: e instanceof Error ? e.message : String(e) };
  }
  const g = assemble(loaded.states, pol);
  const a = nearestNode(g, req.from.lat, req.from.lon, maxSnapKm);
  const b = nearestNode(g, req.to.lat, req.to.lon, maxSnapKm);
  if (!a || !b) {
    const missing = !a ? 'origin' : 'destination';
    return { ok: false, reason: 'DISCONNECTED', message: `No ${pol === 'all' ? '' : pol + ' '}mapped road within ${maxSnapKm} km of the ${missing}.` };
  }
  if (a.idx === b.idx) return { ok: false, reason: 'DISCONNECTED', message: 'Both points snap to the same mapped junction; use a detailed local road graph for this short trip.' };
  const path = astar(g, a.idx, b.idx, objective);
  if (!path.found) return { ok: false, reason: 'DISCONNECTED', message: `No connected ${pol === 'all' ? '' : pol + ' '}route between these points on the loaded state graphs${loaded.missingStates?.length ? `; unsaved corridor states: ${loaded.missingStates.join(', ')}` : ''}.` };
  // Reconstruct arc list s→t.
  const arcs: number[] = [];
  for (let v = b.idx; v !== a.idx;) { const arc = path.prevArc[v]; if (arc < 0) return { ok: false, reason: 'DISCONNECTED', message: 'Route reconstruction failed; no route returned.' }; arcs.push(arc); v = path.prev[v]; }
  arcs.reverse();
  // Emit geometry + maneuvers.
  const sampled: Array<[number, number, number, number]> = [];
  const maneuvers: RouteManeuver[] = [];
  const regions = new Set<AdvOsmRegionPackId>();
  const clsKm = [0, 0, 0, 0, 0];
  let cumKm = 0, totalMin = 0;
  const destLabel = req.to.label || 'Destination';
  const tiger = req.source === 'TIGER_COUNTY';
  const pushPt = (la: number, lo: number, km: number) => {
    const prev = sampled[sampled.length - 1];
    if (prev && Math.abs(prev[0] - la) < 1e-7 && Math.abs(prev[1] - lo) < 1e-7) return;
    sampled.push([la, lo, 0, km]);
  };
  const fmtAccess = (km: number) => km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`;
  type Leg = { name: string; shield?: string; cls: number; st: string; pts: Array<[number, number]>; km: number };
  const legs: Leg[] = [];
  let cur = a.idx;
  for (const arc of arcs) {
    const s = g.states[g.sref[arc]], e = g.eref[arc];
    const nxt = g.to[arc];
    // Orient by matching assembled walk coordinates against state-local endpoints.
    const ax = s.nodes[s.a[e] * 2] / 1e6, ay = s.nodes[s.a[e] * 2 + 1] / 1e6;
    const bx = s.nodes[s.b[e] * 2] / 1e6, by = s.nodes[s.b[e] * 2 + 1] / 1e6;
    const atA = Math.abs(g.lat[cur] - ax) < 2e-6 && Math.abs(g.lon[cur] - ay) < 2e-6;
    const atB = Math.abs(g.lat[cur] - bx) < 2e-6 && Math.abs(g.lon[cur] - by) < 2e-6;
    if (!atA && !atB) return { ok: false, reason: 'DISCONNECTED', message: 'Route walk left the mapped graph; no route returned.' };
    const geo = edgeGeometry(s, e, atA);
    if (!geo.length) return { ok: false, reason: 'DISCONNECTED', message: 'A route edge failed geometry decode; no route returned.' };
    cur = nxt;
    const { display, shield } = normalizePrsName(s.strings[s.nameIdx[e]], s.st);
    const km = s.lenDm[e] / 10000;
    const last = legs[legs.length - 1];
    if (last && last.name === display && last.cls === s.cls[e] && last.st === s.st) {
      last.pts.push(...geo.slice(1)); last.km += km;
    } else {
      legs.push({ name: display, shield, cls: s.cls[e], st: s.st, pts: [...geo], km });
    }
    clsKm[s.cls[e]] += km;
    const rg = STATE_REGION[s.st]; if (rg) regions.add(rg);
  }
  // Flatten legs to the polyline with per-leg km scaled to authoritative edge lengths.
  const firstLeg = legs[0];
  pushPt(firstLeg.pts[0][0], firstLeg.pts[0][1], 0);
  maneuvers.push({
    stepIndex: 0, nodeId: 0, nodeName: firstLeg.name, instruction: `Depart on ${firstLeg.name}${a.distKm > 0.1 ? ` — origin is ${fmtAccess(a.distKm)} ${tiger ? 'from the nearest mapped road (not drawn)' : 'away via local streets (not in this layer)'}` : ''}`,
    turnType: 'START', roadName: firstLeg.name, roadClass: CLASS_ROAD[firstLeg.cls], legDistanceKm: 0, cumulativeDistanceKm: 0,
    etaMinutes: 0, lat: firstLeg.pts[0][0], lon: firstLeg.pts[0][1], ele: 0, warnings: [], regionPack: STATE_REGION[firstLeg.st] ?? 'USA_Central',
    shieldRef: firstLeg.shield, signSource: 'NONE',
  });
  for (const leg of legs) {
    let chord = 0;
    for (let i = 1; i < leg.pts.length; i++) chord += prsHaversineKm(leg.pts[i - 1][0], leg.pts[i - 1][1], leg.pts[i][0], leg.pts[i][1]);
    const scale = chord > 1e-6 ? leg.km / chord : 1;
    let acc = 0;
    for (let i = 1; i < leg.pts.length; i++) {
      acc += prsHaversineKm(leg.pts[i - 1][0], leg.pts[i - 1][1], leg.pts[i][0], leg.pts[i][1]) * scale;
      pushPt(leg.pts[i][0], leg.pts[i][1], cumKm + acc);
    }
    cumKm += leg.km;
    totalMin += (leg.km / CLASS_KMH[leg.cls]) * 60;
  }
  // Maneuvers at leg boundaries.
  let runKm = 0;
  for (let i = 1; i < legs.length; i++) {
    runKm += legs[i - 1].km;
    const prev = legs[i - 1], cur = legs[i];
    const bIn = bearingDeg(prev.pts[prev.pts.length - 2][0], prev.pts[prev.pts.length - 2][1], prev.pts[prev.pts.length - 1][0], prev.pts[prev.pts.length - 1][1]);
    const bOut = bearingDeg(cur.pts[0][0], cur.pts[0][1], cur.pts[1][0], cur.pts[1][1]);
    const turn = classifyTurn(bIn, bOut);
    maneuvers.push({
      stepIndex: maneuvers.length, nodeId: 0, nodeName: cur.name,
      instruction: turn === 'STRAIGHT' ? `Continue onto ${cur.name}` : `${turn.replace('_', ' ')} onto ${cur.name}`,
      turnType: turn, roadName: cur.name, roadClass: CLASS_ROAD[cur.cls], legDistanceKm: 0, cumulativeDistanceKm: Math.round(runKm * 10) / 10,
      etaMinutes: Math.round(totalMin * runKm / Math.max(1e-6, cumKm)), lat: cur.pts[0][0], lon: cur.pts[0][1], ele: 0,
      warnings: [], regionPack: STATE_REGION[cur.st] ?? 'USA_Central', shieldRef: cur.shield, signSource: 'NONE',
      approachBearingDeg: Math.round(bIn), departBearingDeg: Math.round(bOut),
    });
  }
  const lastLeg = legs[legs.length - 1], lastPt = lastLeg.pts[lastLeg.pts.length - 1];
  maneuvers.push({
    stepIndex: maneuvers.length, nodeId: 0, nodeName: destLabel, instruction: `Arrive at ${destLabel}${b.distKm > 0.1 ? ` — ${fmtAccess(b.distKm)} beyond ${lastLeg.name} ${tiger ? 'from the nearest mapped road (not drawn)' : 'via local streets (not in this layer)'}` : ''}`,
    turnType: 'ARRIVE', roadName: lastLeg.name, roadClass: CLASS_ROAD[lastLeg.cls], legDistanceKm: 0,
    cumulativeDistanceKm: Math.round(cumKm * 10) / 10, etaMinutes: Math.round(totalMin), lat: lastPt[0], lon: lastPt[1], ele: 0,
    warnings: [], regionPack: STATE_REGION[lastLeg.st] ?? 'USA_Central',
  });
  for (let i = 0; i < maneuvers.length - 1; i++) maneuvers[i].legDistanceKm = Math.max(0, maneuvers[i + 1].cumulativeDistanceKm - maneuvers[i].cumulativeDistanceKm);
  const polyline = new Float32Array(sampled.length * 4);
  sampled.forEach((p, i) => { polyline[i * 4] = p[0]; polyline[i * 4 + 1] = p[1]; polyline[i * 4 + 2] = p[2]; polyline[i * 4 + 3] = p[3]; });
  const totalDistanceKm = Math.round(cumKm * 10) / 10, totalDurationMin = Math.round(totalMin);
  const vintage = [...new Set(loaded.states.flatMap(s => s.tigerYear ? [s.tigerYear] : []))].sort().join('/') || 'vintage not recorded';
  const label = `US Census TIGER/Line ${vintage} ${tiger ? 'ROADS (county street files)' : 'PRISECROADS (state chunks)'}`;
  const warnings = tiger ? [
    `Computed locally on ${loaded.states.length} Census county files (${vintage}). Missing street features are possible.`,
    'Planning preview only: county linework has no one-way, turn-restriction, grade-separation or closure data (a shared vertex can be an overpass). Do not use this path as turn-by-turn guidance.',
    ...(req.policyLabel ? [`Policy: ${req.policyLabel}. Classes are read from TIGER primary road names; designations held only as alternate names can be missed.`] : []),
  ] : [
    `Computed locally on primary/secondary centreline chunks (${vintage}; ${loaded.states.map(s => s.st).join(', ')}).`,
    'Planning preview only: these centrelines omit one-way access, ramp topology, turn restrictions, lanes and closures. Do not use this path as turn-by-turn guidance.',
  ];
  if (loaded.missingStates?.length) warnings.push(`Not saved in this corridor: ${loaded.missingStates.join(', ')}. The available graph may be incomplete.`);
  if (a.distKm > 0.1) warnings.push(`Origin is ${fmtAccess(a.distKm)} from the nearest mapped road; that access leg is not drawn.`);
  if (b.distKm > 0.1) warnings.push(`Destination is ${fmtAccess(b.distKm)} from the nearest mapped road; that access leg is not drawn.`);
  if (pol === 'noInterstate') warnings.push(`No edge classified Interstate in the selected Census source; multiplexes, ramps and classifications may be incomplete. ${clsKm[1].toFixed(0)} km US-class, ${clsKm[2].toFixed(0)} km state-class, ${(clsKm[3] + clsKm[4]).toFixed(0)} km county/other-class.`);
  if (pol === 'stateOnly') warnings.push('Only edges classified state-route in the selected Census source; multiplexes and source omissions are not verified. Coverage is fragmented.');
  if (pol === 'noInterstateNoState') warnings.push(`No Interstate and no state route: ${clsKm[1].toFixed(0)} km US routes, ${(clsKm[3] + clsKm[4]).toFixed(0)} km county/other.`);
  if (pol === 'localOnly') warnings.push('County/other roads only: no numbered Interstate, US or state route used. Coverage is fragmented; many pairs cannot connect.');
  warnings.push('Durations use class-based cruise estimates (Interstate 105, US 90, state 80, county 65, other 50 km/h), not speed limits or live traffic.');
  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const route: ComputedRoute = {
    originId: 0, destinationId: 0, profile: req.profile, kind: 'GRAPH', destLabel, destLat: req.to.lat, destLon: req.to.lon,
    totalDistanceKm, totalDurationMin, totalAscentM: 0, totalDescentM: 0, computeTimeMs: Math.round((t1 - t0) * 100) / 100,
    ramUsedBytes: loaded.bytes + polyline.byteLength,
    crossedRegions: [...regions], polyline, pointCount: sampled.length, maneuvers, upAhead: [],
    objective, avoid,
    diagnostics: {
      algorithm: 'PRISEC_ASTAR', guidanceLevel: 'PREVIEW', statesExpanded: path.expanded, roadFollowPct: 100,
      offRoadConnectorKm: 0, isOnlineFetched: false, sourceLabel: label,
      sourceUrl: /^\d{4}$/.test(vintage) ? `https://www2.census.gov/geo/tiger/TIGER${vintage}/${tiger ? 'ROADS' : 'PRISECROADS'}/` : 'https://www.census.gov/geographies/mapping-files/time-series/geo/tiger-line-file.html', startSnapM: Math.round(a.distKm * 1000), endSnapM: Math.round(b.distKm * 1000),
      elevationComplete: false, warnings,
      requestedFrom: { lat: req.from.lat, lon: req.from.lon, label: 'Origin' },
      requestedTo: { lat: req.to.lat, lon: req.to.lon, label: destLabel },
    },
  };
  return {
    ok: true, route,
    originSnap: { distKm: a.distKm, name: legs[0].name },
    destSnap: { distKm: b.distKm, name: lastLeg.name },
  };
}


