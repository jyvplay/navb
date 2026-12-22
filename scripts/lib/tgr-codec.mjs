/**
 * TGR2 — lossless re-encoding of TGR1 TIGER/metro street chunks.
 *
 * TGR1 (raw-deflated) stores every section as fixed-width Int32/Uint32 arrays padded to 8 bytes, which
 * deflate compresses poorly (~2.1:1). TGR2 stores the *same values* as LEB128 varints:
 *   - nameIdx[R]           varint
 *   - cls[R]               raw bytes
 *   - partStart[R+1]       first value + zigzag differences
 *   - lat/lon streams[P]   separate streams; the first point of each road is a zigzag delta against the
 *                          previous road's first point, every other point keeps its TGR1 delta (zigzag)
 *   - cellStart[C+1]       first value + zigzag differences
 *   - cellRoad[N]          zigzag delta against the previous entry of the same cell (reset per cell)
 *   - tail                 any trailing bytes after the known sections, verbatim
 * The JSON header is kept byte-for-byte. `tgr2RawToTgr1Raw` rebuilds the original TGR1 bytes exactly, which
 * the converter uses as a proof of zero loss before any file is replaced.
 *
 * Layout: "TGR2" | u32 headerLen | header JSON | varint R,P,C,N,endedPadded,tailLen,mode | sections...
 */
import zlib from 'node:zlib';

const td = new TextDecoder();

class Writer {
  constructor(size = 1 << 16) { this.buf = new Uint8Array(size); this.p = 0; }
  ensure(n) {
    if (this.p + n <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.p + n) cap *= 2;
    const next = new Uint8Array(cap); next.set(this.buf.subarray(0, this.p)); this.buf = next;
  }
  byte(v) { this.ensure(1); this.buf[this.p++] = v; }
  bytes(u8) { this.ensure(u8.length); this.buf.set(u8, this.p); this.p += u8.length; }
  u32(v) { this.ensure(4); new DataView(this.buf.buffer).setUint32(this.p, v >>> 0, true); this.p += 4; }
  varint(v) {
    if (!Number.isSafeInteger(v) || v < 0) throw new Error(`varint out of range: ${v}`);
    this.ensure(10);
    while (v >= 128) { this.buf[this.p++] = (v % 128) | 128; v = Math.floor(v / 128); }
    this.buf[this.p++] = v;
  }
  zz(v) { this.varint(v >= 0 ? v * 2 : -v * 2 - 1); }
  result() { return this.buf.slice(0, this.p); }
}

class Reader {
  constructor(u8, p = 0) { this.a = u8; this.p = p; }
  byte() { if (this.p >= this.a.length) throw new Error('Truncated TGR2'); return this.a[this.p++]; }
  varint() {
    let result = 0, mul = 1, b;
    do { b = this.byte(); result += (b & 127) * mul; mul *= 128; if (mul > 2 ** 56) throw new Error('varint overflow'); } while (b & 128);
    return result;
  }
  zz() { const n = this.varint(); return n % 2 === 0 ? n / 2 : -(n + 1) / 2; }
  bytes(n) { if (this.p + n > this.a.length) throw new Error('Truncated TGR2'); const out = this.a.slice(this.p, this.p + n); this.p += n; return out; }
}

const pad8 = (n) => (8 - (n % 8)) % 8;

/** Parse TGR1 raw (inflated) bytes into typed sections, mirroring tigerStreets.ts exactly. */
export function parseTgr1Raw(raw) {
  const u8 = new Uint8Array(raw); // plain copy: Node Buffer.slice() returns views, not copies
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const magic = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
  if (magic !== 'TGR1') throw new Error(`Not a TGR1 chunk (${magic})`);
  const headerLen = view.getUint32(4, true);
  const headerBytes = u8.slice(8, 8 + headerLen);
  const header = JSON.parse(td.decode(headerBytes));
  let p = 8 + headerLen;
  let padNonZero = false;
  const take = (Ctor, count, bytesPer) => {
    const bytes = count * bytesPer;
    if (p + bytes > u8.length) throw new Error('Truncated TGR1 section');
    const copy = u8.slice(p, p + bytes);
    const pad = pad8(bytes);
    for (let i = 0; i < pad; i++) if (u8[p + bytes + i] !== 0 && p + bytes + i < u8.length) padNonZero = true;
    p += bytes + pad;
    return new Ctor(copy.buffer, 0, count);
  };
  const R = header.roads, P = header.points, C = header.cols * header.rows;
  const nameIdx = take(Uint32Array, R, 4);
  const cls = take(Uint8Array, R, 1);
  const partStart = take(Uint32Array, R + 1, 4);
  const deltas = take(Int32Array, P * 2, 4);
  const cellStart = take(Uint32Array, C + 1, 4);
  const N = cellStart[C] ?? 0;
  const cellRoad = take(Uint32Array, N, 4);
  const consumed = Math.min(p, u8.length);
  // The final pad may be cut off at EOF; remember whether the file ended padded or not.
  const tail = u8.slice(consumed);
  const endedPadded = p <= u8.length ? 1 : 0;
  return { header, headerBytes, R, P, C, N, nameIdx, cls, partStart, deltas, cellStart, cellRoad, tail, endedPadded, padNonZero };
}

/** Encode parsed TGR1 sections into TGR2 raw bytes (not yet deflated). */
export function encodeTgr2Raw(s, mode = 0) {
  if (s.padNonZero) throw new Error('TGR1 padding contains data; refusing lossy conversion');
  const w = new Writer(Math.max(1 << 16, s.P * 6));
  w.bytes(new Uint8Array([84, 71, 82, 50])); // TGR2
  w.u32(s.headerBytes.length);
  w.bytes(s.headerBytes);
  w.varint(s.R); w.varint(s.P); w.varint(s.C); w.varint(s.N); w.varint(s.endedPadded); w.varint(s.tail.length); w.varint(mode);
  for (let r = 0; r < s.R; r++) w.varint(s.nameIdx[r]);
  w.bytes(s.cls);
  w.varint(s.partStart[0]);
  for (let r = 1; r <= s.R; r++) w.zz(s.partStart[r] - s.partStart[r - 1]);
  const isStart = new Uint8Array(s.P);
  for (let r = 0; r < s.R; r++) if (s.partStart[r] < s.P) isStart[s.partStart[r]] = 1;
  // mode bit0: second-order prediction along a road; bit1: road start predicted from the previous point's
  // absolute position (usually the previous road's end) instead of the previous road's start.
  for (const axis of [0, 1]) {
    let prevStart = 0, lastAbs = 0, prevDelta = 0, inRoad = 0;
    for (let i = 0; i < s.P; i++) {
      const v = s.deltas[i * 2 + axis];
      if (isStart[i]) {
        w.zz(v - ((mode & 2) ? lastAbs : prevStart));
        prevStart = v; lastAbs = v; inRoad = 0;
      } else {
        w.zz((mode & 1) && inRoad >= 1 ? v - prevDelta : v);
        prevDelta = v; lastAbs += v; inRoad++;
      }
    }
  }
  w.varint(s.cellStart[0]);
  for (let c = 1; c <= s.C; c++) w.zz(s.cellStart[c] - s.cellStart[c - 1]);
  const boundary = new Uint8Array(s.N + 1);
  for (let c = 0; c <= s.C; c++) if (s.cellStart[c] <= s.N) boundary[s.cellStart[c]] = 1;
  let prev = 0;
  for (let i = 0; i < s.N; i++) { if (boundary[i]) prev = 0; const v = s.cellRoad[i]; w.zz(v - prev); prev = v; }
  w.bytes(s.tail);
  return w.result();
}

/** Decode TGR2 raw bytes back into the TGR1 section representation. */
export function decodeTgr2Raw(raw) {
  const u8 = new Uint8Array(raw); // plain copy: Node Buffer.slice() returns views, not copies
  const magic = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
  if (magic !== 'TGR2') throw new Error(`Not a TGR2 chunk (${magic})`);
  const headerLen = new DataView(u8.buffer, u8.byteOffset, u8.byteLength).getUint32(4, true);
  const headerBytes = u8.slice(8, 8 + headerLen);
  const header = JSON.parse(td.decode(headerBytes));
  const rd = new Reader(u8, 8 + headerLen);
  const R = rd.varint(), P = rd.varint(), C = rd.varint(), N = rd.varint(), endedPadded = rd.varint(), tailLen = rd.varint(), mode = rd.varint();
  const nameIdx = new Uint32Array(R);
  for (let r = 0; r < R; r++) nameIdx[r] = rd.varint();
  const cls = rd.bytes(R);
  const partStart = new Uint32Array(R + 1);
  partStart[0] = rd.varint();
  for (let r = 1; r <= R; r++) partStart[r] = partStart[r - 1] + rd.zz();
  const isStart = new Uint8Array(P);
  for (let r = 0; r < R; r++) if (partStart[r] < P) isStart[partStart[r]] = 1;
  const deltas = new Int32Array(P * 2);
  for (const axis of [0, 1]) {
    let prevStart = 0, lastAbs = 0, prevDelta = 0, inRoad = 0;
    for (let i = 0; i < P; i++) {
      const r = rd.zz();
      if (isStart[i]) {
        const abs = r + ((mode & 2) ? lastAbs : prevStart);
        deltas[i * 2 + axis] = abs; prevStart = abs; lastAbs = abs; inRoad = 0;
      } else {
        const d = (mode & 1) && inRoad >= 1 ? r + prevDelta : r;
        deltas[i * 2 + axis] = d; prevDelta = d; lastAbs += d; inRoad++;
      }
    }
  }
  const cellStart = new Uint32Array(C + 1);
  cellStart[0] = rd.varint();
  for (let c = 1; c <= C; c++) cellStart[c] = cellStart[c - 1] + rd.zz();
  const boundary = new Uint8Array(N + 1);
  for (let c = 0; c <= C; c++) if (cellStart[c] <= N) boundary[cellStart[c]] = 1;
  const cellRoad = new Uint32Array(N);
  let prev = 0;
  for (let i = 0; i < N; i++) { if (boundary[i]) prev = 0; prev += rd.zz(); cellRoad[i] = prev; }
  const tail = rd.bytes(tailLen);
  return { header, headerBytes, R, P, C, N, nameIdx, cls, partStart, deltas, cellStart, cellRoad, tail, endedPadded, mode };
}

/** Rebuild the exact original TGR1 raw bytes from decoded sections (zero-loss proof). */
export function sectionsToTgr1Raw(s) {
  const parts = [];
  const prefix = new Uint8Array(8);
  prefix.set([84, 71, 82, 49]);
  new DataView(prefix.buffer).setUint32(4, s.headerBytes.length, true);
  parts.push(prefix, s.headerBytes);
  const sections = [
    new Uint8Array(s.nameIdx.buffer, s.nameIdx.byteOffset, s.nameIdx.byteLength),
    new Uint8Array(s.cls.buffer, s.cls.byteOffset, s.cls.byteLength),
    new Uint8Array(s.partStart.buffer, s.partStart.byteOffset, s.partStart.byteLength),
    new Uint8Array(s.deltas.buffer, s.deltas.byteOffset, s.deltas.byteLength),
    new Uint8Array(s.cellStart.buffer, s.cellStart.byteOffset, s.cellStart.byteLength),
    new Uint8Array(s.cellRoad.buffer, s.cellRoad.byteOffset, s.cellRoad.byteLength),
  ];
  sections.forEach((sec, i) => {
    parts.push(sec);
    const pad = pad8(sec.length);
    if (pad && (i < sections.length - 1 || s.endedPadded)) parts.push(new Uint8Array(pad));
  });
  if (s.tail.length) parts.push(s.tail);
  const total = parts.reduce((n, a) => n + a.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const a of parts) { out.set(a, o); o += a.length; }
  return out;
}

export const deflateTgr = (raw) => zlib.deflateRawSync(raw, { level: 9, memLevel: 9 });

/** TGR1 raw bytes → verified TGR2 packed bytes. Throws unless the round trip reproduces TGR1 byte-for-byte. */
export function tgr1RawToTgr2Packed(tgr1Raw) {
  const raw1 = tgr1Raw instanceof Uint8Array ? tgr1Raw : new Uint8Array(tgr1Raw);
  const sections = parseTgr1Raw(raw1);
  let raw2 = null, packed = null;
  for (const mode of [0, 1, 2, 3]) { // adaptive: keep the smallest verified encoding for this chunk
    const r = encodeTgr2Raw(sections, mode);
    const p = deflateTgr(r);
    if (!packed || p.length < packed.length) { raw2 = r; packed = p; }
  }
  const back = sectionsToTgr1Raw(decodeTgr2Raw(zlib.inflateRawSync(packed)));
  if (back.length !== raw1.length || Buffer.compare(Buffer.from(back), Buffer.from(raw1)) !== 0) {
    throw new Error('TGR2 round trip did not reproduce the TGR1 bytes exactly');
  }
  return { packed, raw: raw2 };
}

/** Packed (raw-deflated) TGR1 or TGR2 → TGR1 raw bytes. */
export function packedToTgr1Raw(packed) {
  const raw = new Uint8Array(zlib.inflateRawSync(packed));
  const magic = String.fromCharCode(raw[0], raw[1], raw[2], raw[3]);
  if (magic === 'TGR1') return raw;
  if (magic === 'TGR2') return sectionsToTgr1Raw(decodeTgr2Raw(raw));
  throw new Error(`Unknown TGR magic ${magic}`);
}
