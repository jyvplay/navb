/**
 * TGR2 decoder — lossless varint re-encoding of TGR1 TIGER/metro street chunks (see scripts/lib/tgr-codec.mjs).
 * Produces exactly the TGR1 section arrays (coordinates still in TGR1 "first point absolute, then deltas"
 * form) so the existing grid/LRU logic in tigerStreets.ts is unchanged.
 */
export interface TgrSections {
  header: {
    fips?: string; county?: string; metro?: string; rank?: number; tigerYear?: number;
    roads: number; points: number; bbox: [number, number, number, number];
    cellDeg: number; cols: number; rows: number; strings: string[];
  };
  nameIdx: Uint32Array;
  cls: Uint8Array;
  partStart: Uint32Array;
  deltas: Int32Array;
  cellStart: Uint32Array;
  cellRoad: Uint32Array;
}

const td = new TextDecoder();

export function isTgr2(raw: Uint8Array): boolean {
  return raw.length > 8 && raw[0] === 84 && raw[1] === 71 && raw[2] === 82 && raw[3] === 50;
}

export function decodeTgr2Sections(raw: Uint8Array): TgrSections {
  if (!isTgr2(raw)) throw new Error('Invalid TGR2 chunk');
  const headerLen = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getUint32(4, true);
  const header = JSON.parse(td.decode(raw.subarray(8, 8 + headerLen))) as TgrSections['header'];
  let p = 8 + headerLen;
  const end = raw.length;
  const varint = (): number => {
    let result = 0, mul = 1, b: number;
    do {
      if (p >= end) throw new Error('Truncated TGR2 chunk');
      b = raw[p++];
      result += (b & 127) * mul;
      mul *= 128;
      if (mul > 2 ** 56) throw new Error('TGR2 varint overflow');
    } while (b & 128);
    return result;
  };
  const zz = (): number => { const n = varint(); return n % 2 === 0 ? n / 2 : -(n + 1) / 2; };

  const R = varint(), P = varint(), C = varint(), N = varint();
  varint(); // endedPadded (only needed to rebuild TGR1 bytes)
  const tailLen = varint();
  const mode = varint();
  if (R !== header.roads || P !== header.points || C !== header.cols * header.rows) throw new Error('TGR2 header/section mismatch');

  const nameIdx = new Uint32Array(R);
  for (let r = 0; r < R; r++) nameIdx[r] = varint();
  if (p + R > end) throw new Error('Truncated TGR2 chunk');
  const cls = raw.slice(p, p + R);
  p += R;
  const partStart = new Uint32Array(R + 1);
  partStart[0] = varint();
  for (let r = 1; r <= R; r++) partStart[r] = partStart[r - 1] + zz();
  const isStart = new Uint8Array(P);
  for (let r = 0; r < R; r++) if (partStart[r] < P) isStart[partStart[r]] = 1;
  const deltas = new Int32Array(P * 2);
  for (let axis = 0; axis < 2; axis++) {
    let prevStart = 0, lastAbs = 0, prevDelta = 0, inRoad = 0;
    for (let i = 0; i < P; i++) {
      const v = zz();
      if (isStart[i]) {
        const abs = v + ((mode & 2) ? lastAbs : prevStart);
        deltas[i * 2 + axis] = abs; prevStart = abs; lastAbs = abs; inRoad = 0;
      } else {
        const d = (mode & 1) && inRoad >= 1 ? v + prevDelta : v;
        deltas[i * 2 + axis] = d; prevDelta = d; lastAbs += d; inRoad++;
      }
    }
  }
  const cellStart = new Uint32Array(C + 1);
  cellStart[0] = varint();
  for (let c = 1; c <= C; c++) cellStart[c] = cellStart[c - 1] + zz();
  const boundary = new Uint8Array(N + 1);
  for (let c = 0; c <= C; c++) if (cellStart[c] <= N) boundary[cellStart[c]] = 1;
  const cellRoad = new Uint32Array(N);
  let prev = 0;
  for (let i = 0; i < N; i++) { if (boundary[i]) prev = 0; prev += zz(); cellRoad[i] = prev; }
  if (p + tailLen > end) throw new Error('Truncated TGR2 chunk');
  return { header, nameIdx, cls, partStart, deltas, cellStart, cellRoad };
}
