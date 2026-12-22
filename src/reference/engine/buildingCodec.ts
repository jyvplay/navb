/**
 * buildingCodec.ts — Lossless WNB1 ("WatchNav Building Pack v1") columnar binary codec.
 *
 * Replaces verbose JSON footprint arrays `[[id, tags, [lat1e7, lon1e7, ...]], ...]` with:
 *   - Magic "WNB1" + version 1
 *   - Deduplicated UTF-8 string pool for tag keys & values
 *   - 53-bit signed BigInt zigzag-varint delta stream for OSM way IDs / negative FEMA OBJECTIDs
 *   - Exact-order tag key/value index pairs
 *   - Closed-ring flag + first-vertex inter-building delta + intra-ring zigzag-varint coordinate deltas
 *   - Raw DEFLATE wrapping (Zopfli-compatible at build time; standard inflateSync on watch)
 *
 * 100% lossless: `decodeFootprintRows(encodeFootprintRows(rows))` reproduces every ID, tag key/value,
 * and 1e-7 degree integer coordinate identically with zero precision or metadata loss.
 */
import { deflateSync, inflateSync } from 'fflate';

export type RawFootprintTuple = [number, Record<string, string>, number[]];

const te = new TextEncoder();
const td = new TextDecoder();
const BIG_0 = BigInt(0);
const BIG_1 = BigInt(1);
const BIG_2 = BigInt(2);
const BIG_7 = BigInt(7);
const BIG_70 = BigInt(70);
const BIG_127 = BigInt(127);
const BIG_128 = BigInt(128);

class Writer {
  buf: Uint8Array;
  p = 0;
  constructor(cap = 16384) {
    this.buf = new Uint8Array(cap);
  }
  ensure(n: number): void {
    if (this.p + n <= this.buf.length) return;
    let nextCap = this.buf.length * 2;
    while (nextCap < this.p + n) nextCap *= 2;
    const next = new Uint8Array(nextCap);
    next.set(this.buf.subarray(0, this.p));
    this.buf = next;
  }
  u8(v: number): void {
    this.ensure(1);
    this.buf[this.p++] = v & 255;
  }
  varint(v: number): void {
    if (!Number.isSafeInteger(v) || v < 0) throw new RangeError(`Invalid WNB1 varint: ${v}`);
    this.ensure(10);
    let n = v;
    while (n >= 128) {
      this.buf[this.p++] = (n % 128) | 128;
      n = Math.floor(n / 128);
    }
    this.buf[this.p++] = n;
  }
  zig(v: number): void {
    this.varint(v >= 0 ? v * 2 : -v * 2 - 1);
  }
  zigBig(v: number): void {
    if (!Number.isSafeInteger(v)) throw new RangeError('Footprint ID exceeds safe integer range.');
    this.ensure(12);
    const s = BigInt(v);
    let x = s >= BIG_0 ? s * BIG_2 : -s * BIG_2 - BIG_1;
    while (x >= BIG_128) {
      this.buf[this.p++] = Number(x & BIG_127) | 128;
      x >>= BIG_7;
    }
    this.buf[this.p++] = Number(x);
  }
  bytes(a: Uint8Array): void {
    this.varint(a.length);
    this.ensure(a.length);
    this.buf.set(a, this.p);
    this.p += a.length;
  }
  out(): Uint8Array {
    return this.buf.subarray(0, this.p);
  }
}

class Reader {
  p = 0;
  private readonly a: Uint8Array;
  constructor(a: Uint8Array, offset = 0) {
    this.a = a;
    this.p = offset;
  }
  u8(): number {
    if (this.p >= this.a.length) throw new Error('Truncated WNB1 stream.');
    return this.a[this.p++];
  }
  varint(): number {
    let res = 0, shift = 0, b: number;
    do {
      b = this.u8();
      res += (b & 127) * 2 ** shift;
      shift += 7;
      if (shift > 56 || !Number.isSafeInteger(res)) throw new Error('Invalid WNB1 varint.');
    } while (b & 128);
    return res;
  }
  zig(): number {
    const n = this.varint();
    return n % 2 === 0 ? n / 2 : -(n + 1) / 2;
  }
  zigBig(): number {
    let val = BIG_0, shift = BIG_0, b: bigint;
    do {
      b = BigInt(this.u8());
      val |= (b & BIG_127) << shift;
      shift += BIG_7;
      if (shift > BIG_70) throw new Error('Invalid WNB1 ID varint.');
    } while (b & BIG_128);
    const signed = val % BIG_2 === BIG_0 ? val / BIG_2 : -(val + BIG_1) / BIG_2;
    const out = Number(signed);
    if (!Number.isSafeInteger(out)) throw new Error('WNB1 ID out of safe integer range.');
    return out;
  }
  bytes(): Uint8Array {
    const n = this.varint();
    if (n > this.a.length - this.p) throw new Error('Truncated WNB1 section.');
    const slice = this.a.subarray(this.p, this.p + n);
    this.p += n;
    return slice;
  }
  get finished(): boolean {
    return this.p === this.a.length;
  }
}

/** Encode footprint rows into uncompressed WNB1 raw bytes (ready for DEFLATE or Zopfli). */
export function encodeWnb1Raw(rows: RawFootprintTuple[]): Uint8Array {
  const pool: string[] = [''];
  const map = new Map<string, number>([['', 0]]);
  const intern = (s: string): number => {
    let idx = map.get(s);
    if (idx === undefined) {
      idx = pool.length;
      pool.push(s);
      map.set(s, idx);
    }
    return idx;
  };

  // Pre-intern all tag keys & values
  for (const [, tags] of rows) {
    for (const [k, v] of Object.entries(tags)) {
      intern(k);
      intern(String(v));
    }
  }

  const w = new Writer(Math.max(4096, rows.length * 48));
  // Magic "WNB1" + version 1
  w.u8(0x57); w.u8(0x4e); w.u8(0x42); w.u8(0x31);
  w.u8(1);
  w.bytes(te.encode(pool.join('\u0000')));
  w.varint(rows.length);

  // Column 1: IDs (53-bit signed delta)
  let prevId = 0;
  for (const [id] of rows) {
    w.zigBig(id - prevId);
    prevId = id;
  }

  // Column 2: Tag tables
  for (const [, tags] of rows) {
    const entries = Object.entries(tags);
    w.varint(entries.length);
    for (const [k, v] of entries) {
      w.varint(intern(k));
      w.varint(intern(String(v)));
    }
  }

  // Column 3: Ring coordinates (1e-7 deg integers; omit redundant closing vertex when closed)
  let prevStartLa = 0;
  let prevStartLo = 0;
  for (const [, , coords] of rows) {
    const totalPairs = coords.length >>> 1;
    const isClosed = totalPairs >= 4 && coords[0] === coords[(totalPairs - 1) * 2] && coords[1] === coords[(totalPairs - 1) * 2 + 1];
    const storedPairs = isClosed ? totalPairs - 1 : totalPairs;
    // Pack storedPairs + closed flag in low bit: (storedPairs << 1) | (isClosed ? 1 : 0)
    w.varint(storedPairs * 2 + (isClosed ? 1 : 0));
    if (storedPairs > 0) {
      const la0 = coords[0], lo0 = coords[1];
      w.zig(la0 - prevStartLa);
      w.zig(lo0 - prevStartLo);
      prevStartLa = la0;
      prevStartLo = lo0;
      let la = la0, lo = lo0;
      for (let i = 1; i < storedPairs; i++) {
        const nLa = coords[i * 2], nLo = coords[i * 2 + 1];
        w.zig(nLa - la);
        w.zig(nLo - lo);
        la = nLa;
        lo = nLo;
      }
    }
  }

  return w.out();
}

/** Encode footprint rows into raw-deflated WNB1 bytes. */
export function encodeFootprintRows(rows: RawFootprintTuple[]): Uint8Array {
  return deflateSync(encodeWnb1Raw(rows), { level: 9 });
}

/** Decode deflated WNB1 OR legacy deflated JSON footprint bytes into exact `[id, tags, coords1e7]` tuples. */
export function decodeFootprintRows(deflated: Uint8Array): RawFootprintTuple[] {
  const raw = inflateSync(deflated);
  if (raw.length >= 5 && raw[0] === 0x57 && raw[1] === 0x4e && raw[2] === 0x42 && raw[3] === 0x31) {
    const ver = raw[4];
    if (ver !== 1) throw new Error(`Unsupported WNB1 version ${ver}`);
    const r = new Reader(raw, 5);
    const pool = td.decode(r.bytes()).split('\u0000');
    const count = r.varint();
    if (count > 25_000) throw new Error('WNB1 count exceeds watch budget.');

    const ids = new Array<number>(count);
    let prevId = 0;
    for (let i = 0; i < count; i++) {
      prevId += r.zigBig();
      ids[i] = prevId;
    }

    const tagObjs = new Array<Record<string, string>>(count);
    for (let i = 0; i < count; i++) {
      const tCount = r.varint();
      const obj: Record<string, string> = {};
      for (let k = 0; k < tCount; k++) {
        const key = pool[r.varint()] ?? '';
        const val = pool[r.varint()] ?? '';
        obj[key] = val;
      }
      tagObjs[i] = obj;
    }

    const out = new Array<RawFootprintTuple>(count);
    let prevStartLa = 0, prevStartLo = 0;
    for (let i = 0; i < count; i++) {
      const hdr = r.varint();
      const isClosed = (hdr & 1) === 1;
      const storedPairs = hdr >>> 1;
      const totalPairs = isClosed ? storedPairs + 1 : storedPairs;
      const coords = new Array<number>(totalPairs * 2);
      if (storedPairs > 0) {
        let la = prevStartLa + r.zig();
        let lo = prevStartLo + r.zig();
        prevStartLa = la;
        prevStartLo = lo;
        coords[0] = la;
        coords[1] = lo;
        for (let k = 1; k < storedPairs; k++) {
          la += r.zig();
          lo += r.zig();
          coords[k * 2] = la;
          coords[k * 2 + 1] = lo;
        }
        if (isClosed) {
          coords[storedPairs * 2] = coords[0];
          coords[storedPairs * 2 + 1] = coords[1];
        }
      }
      out[i] = [ids[i], tagObjs[i], coords];
    }
    if (!r.finished) throw new Error('Trailing bytes in WNB1 stream.');
    return out;
  }

  const parsed = JSON.parse(td.decode(raw)) as RawFootprintTuple[];
  if (!Array.isArray(parsed) || parsed.length > 25_000) throw new Error('Invalid footprint records.');
  return parsed;
}
