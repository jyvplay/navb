/**
 * OSM corridor geometry kept on the device.
 *
 * When the device is ONLINE, the route service returns the full road path from OpenStreetMap (OSRM over OSM, about
 * 1 m precision, following every curve). This module keeps that path on the device, so the same roads can be drawn
 * offline:
 *
 *  • recordRoutePath()  — called for every OSRM route the app receives; stores its centreline (WOC1 codec, lossless at
 *                         1e-6°) in Cache Storage with a small index (bbox, bytes, retrieval time, source).
 *  • loadCorridorSet()  — offline, loads the stored centrelines that intersect a route's bounding box.
 *  • CorridorSet.snap() — for each sample of the offline (generalized) route, finds the nearest allowed centreline
 *                         point. Where a divided highway has two carriageways, the right-hand one (direction of
 *                         travel) is preferred.
 *
 * This replaces inferring the road from imagery pixels: no per-window guessing, nothing invented; a sample is either
 * snapped to a stored OpenStreetMap centreline or it is left on the generalized line.
 *
 * Limits: only roads the device has seen online are covered. Centrelines are the OSRM answer for the time it was
 * fetched (roadworks and new roads are not reflected). Heading and side rules are heuristics for the common cases
 * (single road, divided highway); a frontage road within ~25 m of the chosen carriageway can be chosen instead.
 */
import { deflateSync, inflateSync } from 'fflate';
import type { ComputedRoute } from '../types/navigation';

const M = 111_320;
const D2R = Math.PI / 180;
/** OSRM and OSM coordinates are 1e-6° precision; the codec is lossless at that precision. */
const SCALE = 1_000_000;
const MAGIC = [0x57, 0x4f, 0x43, 0x31]; // "WOC1"
export const CORRIDOR_CACHE = 'watchnav-osm-corridors-v1';
const KEY_PREFIX = '/__watchnav/corridor/';
const INDEX_KEY = `${KEY_PREFIX}index.json`;
const MAX_ROWS = 200;
const CELL_LAT = 0.002;
const CELL_LON = 0.0025;

const zig = (v: number): number => (v >= 0 ? v * 2 : -v * 2 - 1);
const unzig = (u: number): number => (u % 2 === 0 ? u / 2 : -(u + 1) / 2);
function putVarint(out: number[], value: number): void {
  let u = value;
  while (u >= 128) { out.push((u % 128) | 128); u = Math.floor(u / 128); }
  out.push(u);
}
function getVarint(buf: Uint8Array, cur: { p: number }): number {
  let u = 0, mul = 1;
  for (;;) {
    if (cur.p >= buf.length) throw new Error('corridor: truncated varint');
    const b = buf[cur.p++];
    u += (b & 127) * mul;
    if (b < 128) return u;
    mul *= 128;
  }
}

/**
 * WOC1: "WOC1" | u32 point count (LE) | raw DEFLATE of zigzag-varint deltas of the 1e-6° integers (lat, lon per point).
 * Lossless for coordinates at 1e-6° precision: encode(decode(bytes)) is byte-identical to bytes.
 */
export function encodeCorridor(lat: ArrayLike<number>, lon: ArrayLike<number>): Uint8Array {
  const n = Math.min(lat.length, lon.length);
  const body: number[] = [];
  let pl = 0, po = 0;
  for (let i = 0; i < n; i++) {
    const il = Math.round(lat[i] * SCALE), io = Math.round(lon[i] * SCALE);
    putVarint(body, zig(il - pl));
    putVarint(body, zig(io - po));
    pl = il; po = io;
  }
  const z = deflateSync(Uint8Array.from(body), { level: 9 });
  const out = new Uint8Array(8 + z.length);
  out.set(MAGIC, 0);
  new DataView(out.buffer).setUint32(4, n, true);
  out.set(z, 8);
  return out;
}

/** Decode to interleaved [lat0, lon0, lat1, lon1, …]. */
export function decodeCorridor(bytes: Uint8Array): Float64Array {
  if (bytes.length < 8 || MAGIC.some((m, i) => bytes[i] !== m)) throw new Error('not a WOC1 corridor');
  const n = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true);
  const body = inflateSync(bytes.subarray(8));
  const cur = { p: 0 };
  const out = new Float64Array(n * 2);
  let pl = 0, po = 0;
  for (let i = 0; i < n; i++) {
    pl += unzig(getVarint(body, cur));
    po += unzig(getVarint(body, cur));
    out[i * 2] = pl / SCALE;
    out[i * 2 + 1] = po / SCALE;
  }
  if (cur.p !== body.length) throw new Error('corridor: trailing bytes');
  return out;
}

export interface CorridorPiece {
  id: string;
  lat: Float64Array;
  lon: Float64Array;
  bbox: [number, number, number, number];
  /** 0 = primary/freeway, 1 = secondary/state/arterial, 2 = local residential, 3 = ramp */
  cls?: number;
}

export interface SnapOutput { lat: Float64Array; lon: Float64Array; side: Float32Array; found: Uint8Array }

/** Spatial index of centreline segments ("railway tracks"). Pure: usable in Node tests. */
export class CorridorSet {
  readonly pieces: CorridorPiece[];
  private readonly segs: Float64Array;
  private readonly segCls: Uint8Array;
  private readonly segPiece: Uint32Array;
  private readonly cells = new Map<string, number[]>();

  constructor(pieces: CorridorPiece[]) {
    this.pieces = pieces;
    let total = 0;
    for (const p of pieces) total += Math.max(0, p.lat.length - 1);
    this.segs = new Float64Array(total * 4);
    this.segCls = new Uint8Array(total);
    this.segPiece = new Uint32Array(total);
    let s = 0;
    for (let pi = 0; pi < pieces.length; pi++) {
      const p = pieces[pi];
      const cls = p.cls ?? 0;
      for (let i = 0; i + 1 < p.lat.length; i++) {
        const a = s * 4;
        this.segs[a] = p.lat[i]; this.segs[a + 1] = p.lon[i]; this.segs[a + 2] = p.lat[i + 1]; this.segs[a + 3] = p.lon[i + 1];
        this.segCls[s] = cls;
        this.segPiece[s] = pi;
        const la0 = Math.min(p.lat[i], p.lat[i + 1]), la1 = Math.max(p.lat[i], p.lat[i + 1]);
        const lo0 = Math.min(p.lon[i], p.lon[i + 1]), lo1 = Math.max(p.lon[i], p.lon[i + 1]);
        for (let cy = Math.floor(la0 / CELL_LAT); cy <= Math.floor(la1 / CELL_LAT); cy++) {
          for (let cx = Math.floor(lo0 / CELL_LON); cx <= Math.floor(lo1 / CELL_LON); cx++) {
            const k = `${cy}:${cx}`;
            const list = this.cells.get(k);
            if (list) list.push(s); else this.cells.set(k, [s]);
          }
        }
        s++;
      }
    }
  }

  get segmentCount(): number { return this.segs.length / 4; }

  /**
   * Railway-first road snapper:
   * For each sample (lat/lon with the generalized route's unit tangent t and right-hand normal n, both in local
   * east/north metres): locks onto the matching mapped road centreline within `maxM` whose direction runs with the
   * route (|cos| ≥ 0.65).
   *  - Prefers arterial/highway classes (`cls <= 1` or `3`) over local residential streets (`cls === 2`) so a highway
   *    route never jumps onto a parallel subdivision street (e.g. Sulgrave Oval next to OH-175).
   *  - On a divided highway (two parallel carriageways separated by 5..48 m), locks onto the RIGHT-hand carriageway
   *    in the direction of travel and maintains railway-track continuity from sample to sample so the route never
   *    zig-zags across the median (e.g. Outerbelt East Fwy / I-271).
   */
  snap(lat: ArrayLike<number>, lon: ArrayLike<number>, tE: ArrayLike<number>, tN: ArrayLike<number>, nE: ArrayLike<number>, nN: ArrayLike<number>, maxM = 40): SnapOutput {
    const J = lat.length;
    const outLat = new Float64Array(J), outLon = new Float64Array(J), side = new Float32Array(J), found = new Uint8Array(J);
    type Cand = { d: number; lat: number; lon: number; side: number; cls: number; piece: number; align: number };
    let prevSide = 0, prevPiece = -1, havePrev = false;
    for (let j = 0; j < J; j++) {
      outLat[j] = lat[j]; outLon[j] = lon[j];
      const cos = Math.cos(lat[j] * D2R);
      const cy = Math.floor(lat[j] / CELL_LAT), cx = Math.floor(lon[j] / CELL_LON);
      const cands: Cand[] = [];
      const seen = new Set<number>();
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const list = this.cells.get(`${cy + dy}:${cx + dx}`);
        if (!list) continue;
        for (const s of list) {
          if (seen.has(s)) continue;
          seen.add(s);
          const a = s * 4;
          const ax = (this.segs[a + 1] - lon[j]) * M * cos, ay = (this.segs[a] - lat[j]) * M;
          const bx = (this.segs[a + 3] - lon[j]) * M * cos, by = (this.segs[a + 2] - lat[j]) * M;
          const ex = bx - ax, ey = by - ay, l2 = ex * ex + ey * ey;
          const t = l2 > 0 ? Math.max(0, Math.min(1, -(ax * ex + ay * ey) / l2)) : 0;
          const px = ax + t * ex, py = ay + t * ey;
          const d = Math.hypot(px, py);
          if (d > maxM) continue;
          const sl = Math.sqrt(l2) || 1;
          // Evaluate alignment against current tangent AND immediate neighbour tangents so a true
          // mapped road corner (90° turn onto OH-175 or highway ramp) stays locked onto the track
          // instead of dropping out and cutting diagonally across fields/buildings.
          let align = Math.abs(ex * tE[j] + ey * tN[j]) / sl;
          if (j > 0) align = Math.max(align, Math.abs(ex * tE[j - 1] + ey * tN[j - 1]) / sl);
          if (j + 1 < J) align = Math.max(align, Math.abs(ex * tE[j + 1] + ey * tN[j + 1]) / sl);
          if (align < 0.58) continue; // crossing road, not this corridor
          cands.push({
            d,
            lat: this.segs[a] + (this.segs[a + 2] - this.segs[a]) * t,
            lon: this.segs[a + 1] + (this.segs[a + 3] - this.segs[a + 1]) * t,
            side: px * nE[j] + py * nN[j],
            cls: this.segCls[s],
            piece: this.segPiece[s],
            align,
          });
        }
      }
      if (!cands.length) { havePrev = false; continue; }
      const hasMajor = cands.some((c) => c.cls <= 1 && c.d <= maxM * 0.9);
      let chosen = cands[0], bestCost = Infinity;
      for (const c of cands) {
        // Penalize residential local streets (cls 2) when a primary/secondary arterial is present in the corridor
        const clsPenalty = hasMajor && c.cls === 2 ? 55 : c.cls === 3 ? 8 : 0;
        // Divided-highway right-hand carriageway rule: if another major carriageway lies 5..48 m further right,
        // this candidate is the oncoming (left) carriageway and gets a strong penalty.
        let oncomingPenalty = 0;
        if (c.cls <= 1) {
          for (const o of cands) {
            if (o === c || o.cls > 1) continue;
            const sep = o.side - c.side;
            if (sep >= 5 && sep <= 48 && o.d <= c.d + 35) { oncomingPenalty = 55; break; }
          }
          // On divided highways where the generalized route runs in the median, strongly penalize left (oncoming) lanes
          if (hasMajor && c.side < -3) oncomingPenalty = Math.max(oncomingPenalty, 35);
        }
        const contPenalty = havePrev ? Math.abs(c.side - prevSide) * 1.15 + (c.piece === prevPiece ? -5 : 0) : (c.side < -2 ? 15 : 0);
        const cost = c.d + clsPenalty + oncomingPenalty + contPenalty - (c.align - 0.65) * 6;
        if (cost < bestCost) { bestCost = cost; chosen = c; }
      }
      outLat[j] = chosen.lat; outLon[j] = chosen.lon; side[j] = chosen.side; found[j] = 1;
      prevSide = chosen.side; prevPiece = chosen.piece; havePrev = true;
    }
    return { lat: outLat, lon: outLon, side, found };
  }
}

/** Bounding box of a route, [minLat, minLon, maxLat, maxLon]. */
export function routeBbox(route: ComputedRoute): [number, number, number, number] {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (let i = 0; i < route.pointCount; i++) {
    const la = route.polyline[i * 4], lo = route.polyline[i * 4 + 1];
    if (la < a) a = la; if (la > c) c = la; if (lo < b) b = lo; if (lo > d) d = lo;
  }
  return [a, b, c, d];
}

interface IndexRow { id: string; bbox: [number, number, number, number]; bytes: number; fetchedAt: string; source: string; points: number }

async function readIndex(cache: Cache): Promise<IndexRow[]> {
  const r = await cache.match(INDEX_KEY);
  if (!r) return [];
  try { const rows = (await r.json()) as IndexRow[]; return Array.isArray(rows) ? rows : []; } catch { return []; }
}

/**
 * Store the centreline of an OSRM (OpenStreetMap) route received while online. Other route kinds are ignored: only
 * geometry that came from the road-path service is treated as OSM centreline.
 */
export async function recordRoutePath(route: ComputedRoute): Promise<boolean> {
  if (typeof caches === 'undefined' || route.diagnostics?.algorithm !== 'OSRM_LIVE_OSM' || route.pointCount < 2) return false;
  const n = route.pointCount, lat = new Float64Array(n), lon = new Float64Array(n);
  for (let i = 0; i < n; i++) { lat[i] = route.polyline[i * 4]; lon[i] = route.polyline[i * 4 + 1]; }
  const bytes = encodeCorridor(lat, lon);
  const bbox = routeBbox(route);
  const id = `${lat[0].toFixed(5)},${lon[0].toFixed(5)}>${lat[n - 1].toFixed(5)},${lon[n - 1].toFixed(5)}:${n}`;
  const cache = await caches.open(CORRIDOR_CACHE);
  await cache.put(`${KEY_PREFIX}${encodeURIComponent(id)}`, new Response(bytes as BodyInit, { headers: { 'Content-Type': 'application/octet-stream' } }));
  const rows = (await readIndex(cache)).filter((r) => r.id !== id);
  rows.push({ id, bbox, bytes: bytes.length, fetchedAt: new Date().toISOString(), source: 'OSRM_LIVE_OSM', points: n });
  while (rows.length > MAX_ROWS) {
    const old = rows.shift()!;
    await cache.delete(`${KEY_PREFIX}${encodeURIComponent(old.id)}`);
  }
  await cache.put(INDEX_KEY, new Response(JSON.stringify(rows), { headers: { 'Content-Type': 'application/json' } }));
  return true;
}

/** Load the stored centrelines whose bounding boxes touch `bbox` (at most 40 pieces, the largest budget for one route). */
export async function loadCorridorSet(bbox: [number, number, number, number]): Promise<CorridorSet> {
  if (typeof caches === 'undefined') return new CorridorSet([]);
  const cache = await caches.open(CORRIDOR_CACHE);
  const rows = await readIndex(cache);
  const hit = rows.filter((r) => r.bbox[2] >= bbox[0] && r.bbox[0] <= bbox[2] && r.bbox[3] >= bbox[1] && r.bbox[1] <= bbox[3]).slice(-40);
  const pieces: CorridorPiece[] = [];
  for (const r of hit) {
    const res = await cache.match(`${KEY_PREFIX}${encodeURIComponent(r.id)}`);
    if (!res) continue;
    const flat = decodeCorridor(new Uint8Array(await res.arrayBuffer()));
    const n = flat.length / 2, lat = new Float64Array(n), lon = new Float64Array(n);
    for (let i = 0; i < n; i++) { lat[i] = flat[i * 2]; lon[i] = flat[i * 2 + 1]; }
    pieces.push({ id: r.id, lat, lon, bbox: r.bbox });
  }
  return new CorridorSet(pieces);
}

/** Stored-corridor summary for the stats page: what the device actually holds. */
export async function corridorCacheSummary(): Promise<{ pieces: number; bytes: number; points: number; oldest: string | null }> {
  if (typeof caches === 'undefined') return { pieces: 0, bytes: 0, points: 0, oldest: null };
  const rows = await readIndex(await caches.open(CORRIDOR_CACHE));
  return {
    pieces: rows.length,
    bytes: rows.reduce((s, r) => s + r.bytes, 0),
    points: rows.reduce((s, r) => s + (r.points ?? 0), 0),
    oldest: rows.length ? rows.map((r) => r.fetchedAt).sort()[0] : null,
  };
}
