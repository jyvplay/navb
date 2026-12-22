/* Per-city lossless sector codec.
 * - v2: retained for existing chunks
 * - v3: full-width signed varint OSM way-ID deltas
 * - v4: delta-packed Int16 road coordinates
 * - v5: also extracts bldgCoordsB64 / bldgMeta / waterCoordsB64 / waterMeta out of header JSON into
 *       lossless delta-packed binary streams (eliminates +33% base64 + JSON array bloat with zero feature loss).
 */
import { deflateSync, inflateSync } from 'fflate';
import type { EncodedAdvOsmSector } from '../data/geo/advosmSectors.generated';

const META_COLS = 11;
const te = new TextEncoder();
const td = new TextDecoder();
// Constructors keep full-width arithmetic even in build adapters targeting ES2017.
const BIG_ZERO = BigInt(0), BIG_ONE = BigInt(1), BIG_TWO = BigInt(2);
const BIG_SEVEN = BigInt(7), BIG_SEVENTY = BigInt(70), BIG_LOW = BigInt(127), BIG_CONT = BigInt(128);

function b64ToBytes(s: string): Uint8Array {
  if (typeof Buffer !== 'undefined') return Uint8Array.from(Buffer.from(s, 'base64'));
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(u: Uint8Array): string {
  if (typeof Buffer !== 'undefined') return Buffer.from(u.buffer, u.byteOffset, u.byteLength).toString('base64');
  let text = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < u.length; i += CHUNK) text += String.fromCharCode(...u.subarray(i, i + CHUNK));
  return btoa(text);
}

class Writer {
  b: number[] = [];
  u8(v: number): void { this.b.push(v & 255); }
  varint(v: number): void {
    if (!Number.isSafeInteger(v) || v < 0) throw new RangeError('Invalid city varint.');
    let n = v;
    while (n >= 128) { this.b.push((n % 128) | 128); n = Math.floor(n / 128); }
    this.b.push(n);
  }
  zig(v: number): void {
    if (!Number.isSafeInteger(v) || Math.abs(v) > Number.MAX_SAFE_INTEGER / 2) throw new RangeError('Invalid city metadata delta.');
    this.varint(v >= 0 ? v * 2 : -v * 2 - 1);
  }
  wayIdDelta(v: number): void {
    if (!Number.isSafeInteger(v)) throw new RangeError('OSM way ID exceeds safe integer range.');
    const signed = BigInt(v);
    let x = signed >= BIG_ZERO ? signed * BIG_TWO : -signed * BIG_TWO - BIG_ONE;
    while (x >= BIG_CONT) { this.b.push(Number(x & BIG_LOW) | 128); x >>= BIG_SEVEN; }
    this.b.push(Number(x));
  }
  bytes(a: Uint8Array): void {
    this.varint(a.length);
    for (let i = 0; i < a.length; i++) this.b.push(a[i]);
  }
  out(): Uint8Array { return Uint8Array.from(this.b); }
}

class Reader {
  p = 0;
  private readonly a: Uint8Array;
  constructor(a: Uint8Array) { this.a = a; }
  u8(): number {
    if (this.p >= this.a.length) throw new Error('Truncated city sector.');
    return this.a[this.p++];
  }
  varint(): number {
    let result = 0, shift = 0, byte: number;
    do {
      byte = this.u8();
      result += (byte & 127) * 2 ** shift;
      shift += 7;
      if (shift > 56 || !Number.isSafeInteger(result)) throw new Error('Invalid city varint.');
    } while (byte & 128);
    return result;
  }
  zig(): number { const n = this.varint(); return n % 2 === 0 ? n / 2 : -(n + 1) / 2; }
  wayIdDelta(): number {
    let value = BIG_ZERO, shift = BIG_ZERO, byte: bigint;
    do {
      byte = BigInt(this.u8());
      value |= (byte & BIG_LOW) << shift;
      shift += BIG_SEVEN;
      if (shift > BIG_SEVENTY) throw new Error('Invalid OSM way ID varint.');
    } while (byte & BIG_CONT);
    const signed = value % BIG_TWO === BIG_ZERO ? value / BIG_TWO : -(value + BIG_ONE) / BIG_TWO;
    const result = Number(signed);
    if (!Number.isSafeInteger(result)) throw new Error('OSM way ID exceeds safe integer range.');
    return result;
  }
  bytes(): Uint8Array {
    const n = this.varint();
    if (n > this.a.length - this.p) throw new Error('Truncated city section.');
    const out = this.a.subarray(this.p, this.p + n);
    this.p += n;
    return out;
  }
  get finished(): boolean { return this.p === this.a.length; }
}

function packInt16Polys(coords: Uint8Array, pointCounts: number[]): Uint8Array {
  const v = new DataView(coords.buffer, coords.byteOffset, coords.byteLength);
  const w = new Writer();
  let offset = 0;
  for (const ptCount of pointCounts) {
    let y0 = 0, x0 = 0;
    for (let i = 0; i < ptCount; i++, offset += 4) {
      const y = v.getInt16(offset, true), x = v.getInt16(offset + 2, true);
      w.zig(y - y0); w.zig(x - x0);
      y0 = y; x0 = x;
    }
  }
  return w.out();
}

function unpackInt16Polys(bytes: Uint8Array, pointCounts: number[]): Uint8Array {
  let count = 0;
  for (const c of pointCounts) {
    if (!Number.isInteger(c) || c < 0) throw new Error('Invalid city point count.');
    count += c;
  }
  if (count * 2 > bytes.length || count > 2_000_000) throw new Error('Invalid city coordinate stream.');
  const r = new Reader(bytes), output = new Uint8Array(count * 4), v = new DataView(output.buffer);
  let offset = 0;
  for (const ptCount of pointCounts) {
    let y = 0, x = 0;
    for (let i = 0; i < ptCount; i++, offset += 4) {
      y += r.zig(); x += r.zig();
      if (y < -32768 || y > 32767 || x < -32768 || x > 32767) throw new Error('City coordinate overflow.');
      v.setInt16(offset, y, true); v.setInt16(offset + 2, x, true);
    }
  }
  if (!r.finished) throw new Error('Trailing city coordinates.');
  return output;
}

function packTupleTable(w: Writer, rows: number[][] | undefined): void {
  if (!rows) { w.u8(0); return; }
  w.u8(1);
  w.varint(rows.length);
  const cols = rows.length > 0 ? rows[0].length : 0;
  w.varint(cols);
  for (let c = 0; c < cols; c++) {
    let prev = 0;
    for (let i = 0; i < rows.length; i++) {
      const val = rows[i][c];
      if (!Number.isSafeInteger(val)) throw new RangeError('City tuple metadata must be safe integers.');
      w.zig(val - prev);
      prev = val;
    }
  }
}

function unpackTupleTable(r: Reader): number[][] | undefined {
  const present = r.u8();
  if (present === 0) return undefined;
  const n = r.varint();
  const cols = r.varint();
  const columns: number[][] = [];
  for (let c = 0; c < cols; c++) {
    const arr = new Array<number>(n);
    let prev = 0;
    for (let i = 0; i < n; i++) { prev += r.zig(); arr[i] = prev; }
    columns.push(arr);
  }
  const rows = new Array<number[]>(n);
  for (let i = 0; i < n; i++) {
    const row = new Array<number>(cols);
    for (let c = 0; c < cols; c++) row[c] = columns[c][i];
    rows[i] = row;
  }
  return rows;
}

function encodeVersionBytes(city: EncodedAdvOsmSector, version: 3 | 4 | 5): Uint8Array {
  const w = new Writer();
  w.u8(version);
  const rec = city as unknown as Record<string, unknown>;
  const { strings, roadCoordsB64, roadMeta, roadOsmIds, ...restAll } = city;
  let restObj: Record<string, unknown> = { ...restAll };
  let bldgMeta: number[][] | undefined;
  let bldgCoordsB64: string | undefined;
  let waterMeta: number[][] | undefined;
  let waterCoordsB64: string | undefined;

  if (version === 5) {
    if (Array.isArray(rec.bldgMeta) && typeof rec.bldgCoordsB64 === 'string') {
      const bm = rec.bldgMeta as number[][];
      const expected = bm.reduce((s, row) => s + (row[0] ?? 0) * 4, 0);
      const rawB = b64ToBytes(rec.bldgCoordsB64);
      if (rawB.byteLength === expected && bm.every(row => row.every(Number.isSafeInteger))) {
        bldgMeta = bm;
        bldgCoordsB64 = rec.bldgCoordsB64;
        delete restObj.bldgMeta;
        delete restObj.bldgCoordsB64;
      }
    }
    if (Array.isArray(rec.waterMeta) && typeof rec.waterCoordsB64 === 'string') {
      const wm = rec.waterMeta as number[][];
      const expected = wm.reduce((s, row) => s + (row[0] ?? 0) * 4, 0);
      const rawW = b64ToBytes(rec.waterCoordsB64);
      if (rawW.byteLength === expected && wm.every(row => row.every(Number.isSafeInteger))) {
        waterMeta = wm;
        waterCoordsB64 = rec.waterCoordsB64;
        delete restObj.waterMeta;
        delete restObj.waterCoordsB64;
      }
    }
  }

  w.bytes(te.encode(JSON.stringify(restObj)));
  w.bytes(te.encode(strings.join('\u0000')));
  w.varint(roadMeta.length);
  for (let col = 0; col < META_COLS; col++) {
    let prev = 0;
    for (const row of roadMeta) {
      const val = row[col];
      if (!Number.isSafeInteger(val)) throw new RangeError('Road metadata must be safe integers.');
      w.zig(val - prev);
      prev = val;
    }
  }
  const ids = roadOsmIds || [];
  w.varint(ids.length);
  let prevId = 0;
  for (const id of ids) {
    if (!Number.isSafeInteger(id) || id < 0) throw new RangeError('Invalid OSM way ID.');
    w.wayIdDelta(id - prevId);
    prevId = id;
  }
  w.u8(roadOsmIds ? 1 : 0);
  const coords = b64ToBytes(roadCoordsB64);
  if (version >= 4) {
    w.bytes(packInt16Polys(coords, roadMeta.map(row => row[0])));
  } else {
    w.bytes(coords);
  }
  if (version === 5) {
    packTupleTable(w, bldgMeta);
    if (bldgMeta && bldgCoordsB64 !== undefined) {
      w.bytes(packInt16Polys(b64ToBytes(bldgCoordsB64), bldgMeta.map(row => row[0])));
    }
    packTupleTable(w, waterMeta);
    if (waterMeta && waterCoordsB64 !== undefined) {
      w.bytes(packInt16Polys(b64ToBytes(waterCoordsB64), waterMeta.map(row => row[0])));
    }
  }
  return deflateSync(w.out(), { level: 9, mem: 12 });
}

/** Encode a city sector losslessly into compressed `.deflate` bytes (picks smallest of v3/v4/v5 in auto mode). */
export function encodeCitySectorBytes(city: EncodedAdvOsmSector, format: 'auto' | 3 | 4 | 5 = 'auto'): Uint8Array {
  const canDelta = city.roadMeta.every(row => Number.isSafeInteger(row[0]) && row[0] >= 0) &&
    city.roadMeta.reduce((sum, row) => sum + row[0] * 4, 0) === b64ToBytes(city.roadCoordsB64).byteLength;
  if (format === 3) return encodeVersionBytes(city, 3);
  if (!canDelta) {
    if (format === 'auto') return encodeVersionBytes(city, 3);
    throw new Error('Coordinate count does not match the city road table.');
  }
  if (format === 4) return encodeVersionBytes(city, 4);
  if (format === 5) return encodeVersionBytes(city, 5);
  const v4 = encodeVersionBytes(city, 4);
  const v5 = encodeVersionBytes(city, 5);
  return v5.byteLength <= v4.byteLength ? v5 : v4;
}

export function decodeCitySector(b64: string): EncodedAdvOsmSector {
  return decodeCitySectorBytes(b64ToBytes(b64));
}

/** Decode a SHA-256-verified (or live-streamed) deflated city chunk delivered from /city/ on demand. */
export function decodeCitySectorBytes(chunk: Uint8Array): EncodedAdvOsmSector {
  const raw = inflateSync(chunk);
  const r = new Reader(raw);
  const version = r.u8();
  if (version !== 2 && version !== 3 && version !== 4 && version !== 5) {
    throw new Error(`Unsupported city sector codec version ${version}`);
  }
  const rest = JSON.parse(td.decode(r.bytes())) as Record<string, unknown>;
  const strings = td.decode(r.bytes()).split('\u0000');
  const n = r.varint();
  const columns: Int32Array[] = [];
  for (let c = 0; c < META_COLS; c++) {
    const col = new Int32Array(n);
    let prev = 0;
    for (let i = 0; i < n; i++) { prev += r.zig(); col[i] = prev; }
    columns.push(col);
  }
  const roadMeta = new Array<EncodedAdvOsmSector['roadMeta'][number]>(n);
  for (let i = 0; i < n; i++) {
    roadMeta[i] = [columns[0][i], columns[1][i], columns[2][i], columns[3][i], columns[4][i], columns[5][i], columns[6][i], columns[7][i], columns[8][i], columns[9][i], columns[10][i]];
  }
  const m = r.varint();
  const ids = new Array<number>(m);
  let prevId = 0;
  for (let i = 0; i < m; i++) {
    prevId += version >= 3 ? r.wayIdDelta() : r.zig();
    if (!Number.isSafeInteger(prevId)) throw new Error('OSM way ID exceeds safe integer range.');
    ids[i] = prevId;
  }
  const hasIds = r.u8() === 1;
  const section = r.bytes();
  const coords = version >= 4 ? unpackInt16Polys(section, roadMeta.map(row => row[0])) : section;
  const roadCoordsB64 = bytesToB64(coords);

  if (version === 5) {
    const bldgMeta = unpackTupleTable(r);
    if (bldgMeta) {
      const bCoords = unpackInt16Polys(r.bytes(), bldgMeta.map(row => row[0]));
      rest.bldgCoordsB64 = bytesToB64(bCoords);
      rest.bldgMeta = bldgMeta;
    }
    const waterMeta = unpackTupleTable(r);
    if (waterMeta) {
      const wCoords = unpackInt16Polys(r.bytes(), waterMeta.map(row => row[0]));
      rest.waterCoordsB64 = bytesToB64(wCoords);
      rest.waterMeta = waterMeta;
    }
  }

  if (!r.finished) throw new Error('Trailing bytes in city sector.');
  const out: EncodedAdvOsmSector = { ...rest, strings, roadCoordsB64, roadMeta } as EncodedAdvOsmSector;
  if (hasIds) out.roadOsmIds = ids;
  return out;
}
