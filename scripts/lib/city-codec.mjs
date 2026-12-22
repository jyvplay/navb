/* Lossless per-city sector codec.
 * - v2: readable for legacy chunks
 * - v3: full-width 53-bit signed varint OSM way-ID deltas
 * - v4: delta-packed exact Int16 road coordinates
 * - v5: delta-packed exact Int16 building & waterway coordinates + metadata columns (eliminates base64+JSON bloat).
 * Output is raw DEFLATE+base64; city-store writes individual SHA-256 indexed files.
 */
import { deflateSync, inflateSync } from 'fflate';

const META_COLS = 11;
const te = new TextEncoder();
const td = new TextDecoder();

class Writer {
  constructor() { this.b = []; }
  u8(v) { this.b.push(v & 255); }
  varint(v) {
    if (!Number.isSafeInteger(v) || v < 0) throw new RangeError('Invalid city varint.');
    while (v >= 128) { this.b.push((v % 128) | 128); v = Math.floor(v / 128); }
    this.b.push(v);
  }
  zig(v) {
    if (!Number.isSafeInteger(v) || Math.abs(v) > Number.MAX_SAFE_INTEGER / 2) throw new RangeError('Invalid city metadata delta.');
    this.varint(v >= 0 ? v * 2 : -v * 2 - 1);
  }
  signedWayDelta(v) {
    if (!Number.isSafeInteger(v)) throw new RangeError('OSM way ID exceeds safe integer range.');
    const signed = BigInt(v);
    let x = signed >= 0n ? signed * 2n : -signed * 2n - 1n;
    while (x >= 128n) { this.b.push(Number(x & 127n) | 128); x >>= 7n; }
    this.b.push(Number(x));
  }
  bytes(a) { this.varint(a.length); for (const byte of a) this.b.push(byte); }
  out() { return Uint8Array.from(this.b); }
}

class Reader {
  constructor(a) { this.a = a; this.p = 0; }
  u8() { if (this.p >= this.a.length) throw new Error('Truncated city sector.'); return this.a[this.p++]; }
  varint() {
    let result = 0, shift = 0, byte;
    do {
      byte = this.u8(); result += (byte & 127) * 2 ** shift; shift += 7;
      if (shift > 56 || !Number.isSafeInteger(result)) throw new Error('Invalid city varint.');
    } while (byte & 128);
    return result;
  }
  zig() { const n = this.varint(); return n % 2 === 0 ? n / 2 : -(n + 1) / 2; }
  signedWayDelta() {
    let value = 0n, shift = 0n, byte;
    do {
      byte = BigInt(this.u8()); value |= (byte & 127n) << shift; shift += 7n;
      if (shift > 70n) throw new Error('Invalid OSM way ID varint.');
    } while (byte & 128n);
    const signed = value % 2n === 0n ? value / 2n : -(value + 1n) / 2n;
    const result = Number(signed);
    if (!Number.isSafeInteger(result)) throw new Error('OSM way ID exceeds safe integer range.');
    return result;
  }
  bytes() { const n = this.varint(); if (n > this.a.length - this.p) throw new Error('Truncated city section.'); const out = this.a.subarray(this.p, this.p + n); this.p += n; return out; }
}

const b64ToBytes = (s) => Uint8Array.from(Buffer.from(s, 'base64'));
const bytesToB64 = (u) => Buffer.from(u.buffer, u.byteOffset, u.byteLength).toString('base64');

function packInt16Polys(coords, pointCounts) {
  const v = new DataView(coords.buffer, coords.byteOffset, coords.byteLength);
  const deltas = new Writer();
  let offset = 0;
  for (const ptCount of pointCounts) {
    let y0 = 0, x0 = 0;
    for (let n = 0; n < ptCount; n++, offset += 4) {
      const y = v.getInt16(offset, true), x = v.getInt16(offset + 2, true);
      deltas.zig(y - y0); deltas.zig(x - x0); y0 = y; x0 = x;
    }
  }
  return deltas.out();
}

function expandInt16Polys(bytes, pointCounts) {
  const count = pointCounts.reduce((sum, c) => {
    if (!Number.isInteger(c) || c < 0) throw Error('Invalid city point count.');
    return sum + c;
  }, 0);
  if (count * 2 > bytes.length || count > 2_000_000) throw Error('Invalid city coordinate stream.');
  const r = new Reader(bytes), output = new Uint8Array(count * 4), v = new DataView(output.buffer);
  let offset = 0;
  for (const ptCount of pointCounts) {
    let y = 0, x = 0;
    for (let i = 0; i < ptCount; i++, offset += 4) {
      y += r.zig(); x += r.zig();
      if (y < -32768 || y > 32767 || x < -32768 || x > 32767) throw Error('City coordinate overflow.');
      v.setInt16(offset, y, true); v.setInt16(offset + 2, x, true);
    }
  }
  if (r.p !== r.a.length) throw Error('Trailing city coordinates.');
  return output;
}

function packTupleTable(w, rows) {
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
      w.zig(val - prev); prev = val;
    }
  }
}

function unpackTupleTable(r) {
  if (r.u8() === 0) return undefined;
  const n = r.varint();
  const cols = r.varint();
  const columns = [];
  for (let c = 0; c < cols; c++) {
    const arr = new Array(n); let prev = 0;
    for (let i = 0; i < n; i++) { prev += r.zig(); arr[i] = prev; }
    columns.push(arr);
  }
  const rows = new Array(n);
  for (let i = 0; i < n; i++) rows[i] = columns.map((col) => col[i]);
  return rows;
}

function encodeVersion(city, version) {
  const w = new Writer(); w.u8(version);
  const { strings, roadCoordsB64, roadMeta, roadOsmIds, ...restAll } = city;
  const rest = { ...restAll };
  let bldgMeta, bldgCoordsB64, waterMeta, waterCoordsB64;

  if (version === 5) {
    if (Array.isArray(rest.bldgMeta) && typeof rest.bldgCoordsB64 === 'string') {
      const expected = rest.bldgMeta.reduce((s, row) => s + (row[0] ?? 0) * 4, 0);
      if (Buffer.byteLength(rest.bldgCoordsB64, 'base64') === expected && rest.bldgMeta.every(row => row.every(Number.isSafeInteger))) {
        bldgMeta = rest.bldgMeta;
        bldgCoordsB64 = rest.bldgCoordsB64;
        delete rest.bldgMeta;
        delete rest.bldgCoordsB64;
      }
    }
    if (Array.isArray(rest.waterMeta) && typeof rest.waterCoordsB64 === 'string') {
      const expected = rest.waterMeta.reduce((s, row) => s + (row[0] ?? 0) * 4, 0);
      if (Buffer.byteLength(rest.waterCoordsB64, 'base64') === expected && rest.waterMeta.every(row => row.every(Number.isSafeInteger))) {
        waterMeta = rest.waterMeta;
        waterCoordsB64 = rest.waterCoordsB64;
        delete rest.waterMeta;
        delete rest.waterCoordsB64;
      }
    }
  }

  w.bytes(te.encode(JSON.stringify(rest)));
  w.bytes(te.encode(strings.join('\u0000')));
  w.varint(roadMeta.length);
  for (let col = 0; col < META_COLS; col++) {
    let prev = 0;
    for (const row of roadMeta) {
      const value = row[col];
      if (!Number.isSafeInteger(value)) throw new RangeError('Road metadata must be safe integers.');
      w.zig(value - prev); prev = value;
    }
  }
  const ids = roadOsmIds || []; w.varint(ids.length);
  let prevId = 0;
  for (const id of ids) {
    if (!Number.isSafeInteger(id) || id < 0) throw new RangeError('Invalid OSM way ID.');
    w.signedWayDelta(id - prevId); prevId = id;
  }
  w.u8(roadOsmIds ? 1 : 0);
  const coords = b64ToBytes(roadCoordsB64);
  if (version >= 4) w.bytes(packInt16Polys(coords, roadMeta.map(row => row[0])));
  else w.bytes(coords);

  if (version === 5) {
    packTupleTable(w, bldgMeta);
    if (bldgMeta) w.bytes(packInt16Polys(b64ToBytes(bldgCoordsB64), bldgMeta.map(row => row[0])));
    packTupleTable(w, waterMeta);
    if (waterMeta) w.bytes(packInt16Polys(b64ToBytes(waterCoordsB64), waterMeta.map(row => row[0])));
  }
  return deflateSync(w.out(), { level: 9, mem: 12 });
}

export function encodeCity(city, format = 'auto') {
  const canDelta = city.roadMeta.every(row => Number.isSafeInteger(row[0]) && row[0] >= 0) &&
    city.roadMeta.reduce((count, row) => count + row[0] * 4, 0) === Buffer.byteLength(city.roadCoordsB64, 'base64');
  const v3 = (format === 4 || format === 5) ? null : encodeVersion(city, 3);
  if (format === 3 || (!canDelta && v3)) return bytesToB64(v3);
  if (!canDelta) throw Error('Coordinate count does not match the city road table.');
  if (format === 4) return bytesToB64(encodeVersion(city, 4));
  if (format === 5) return bytesToB64(encodeVersion(city, 5));
  const v4 = encodeVersion(city, 4);
  const v5 = encodeVersion(city, 5);
  let best = v4;
  if (v5.length < best.length) best = v5;
  if (v3 && v3.length < best.length) best = v3;
  return bytesToB64(best);
}

export function decodeCity(b64) {
  const r = new Reader(inflateSync(b64ToBytes(b64)));
  const version = r.u8();
  if (version !== 2 && version !== 3 && version !== 4 && version !== 5) throw new Error('Unsupported city codec version.');
  const rest = JSON.parse(td.decode(r.bytes()));
  const strings = td.decode(r.bytes()).split('\u0000');
  const n = r.varint(); const columns = [];
  for (let col = 0; col < META_COLS; col++) {
    const values = new Array(n); let prev = 0;
    for (let i = 0; i < n; i++) { prev += r.zig(); values[i] = prev; }
    columns.push(values);
  }
  const roadMeta = new Array(n);
  for (let i = 0; i < n; i++) roadMeta[i] = columns.map((col) => col[i]);
  const m = r.varint(); const ids = new Array(m); let prevId = 0;
  for (let i = 0; i < m; i++) {
    prevId += version >= 3 ? r.signedWayDelta() : r.zig();
    ids[i] = prevId;
  }
  const hasIds = r.u8() === 1;
  const section = r.bytes();
  const coords = version >= 4 ? expandInt16Polys(section, roadMeta.map(row => row[0])) : section;
  const roadCoordsB64 = bytesToB64(coords);

  if (version === 5) {
    const bldgMeta = unpackTupleTable(r);
    if (bldgMeta) {
      rest.bldgCoordsB64 = bytesToB64(expandInt16Polys(r.bytes(), bldgMeta.map(row => row[0])));
      rest.bldgMeta = bldgMeta;
    }
    const waterMeta = unpackTupleTable(r);
    if (waterMeta) {
      rest.waterCoordsB64 = bytesToB64(expandInt16Polys(r.bytes(), waterMeta.map(row => row[0])));
      rest.waterMeta = waterMeta;
    }
  }

  if (r.p !== r.a.length) throw new Error('Trailing bytes in city sector.');
  const out = { ...rest, strings, roadCoordsB64, roadMeta };
  if (hasIds) out.roadOsmIds = ids;
  const order = ['id', 'name', 'subtitle', 'cLat', 'cLon', 'bbox', 'strings', 'roadCoordsB64', 'roadMeta', 'roadOsmIds', 'bldgCoordsB64', 'bldgMeta', 'waterCoordsB64', 'waterMeta', 'pois'];
  const canonical = {};
  for (const key of order) if (key in out) canonical[key] = out[key];
  for (const key of Object.keys(out)) if (!(key in canonical)) canonical[key] = out[key];
  return canonical;
}
