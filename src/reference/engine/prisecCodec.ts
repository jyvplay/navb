import { inflateSync } from 'fflate';

/** PRZ2 is a lossless transport for an existing PRS1 graph, not a new geometry model.
 * Raw DEFLATE contains magic, canonical length, eight 3-bit modes, the unchanged PRS1
 * header (including padding), then independently coded slabs in their original order.
 * Modes: direct, byte planes, difference byte planes, zigzag, difference zigzag.
 * All differences wrap at the original integer width. No coordinate or name is rounded.
 */
const PRS1 = 0x31535250, PRZ2 = 0x325a5250;
export const MAX_PRS_RAW_BYTES = 12 * 1024 * 1024;
export const MAX_PRS_PACKED_BYTES = 4 * 1024 * 1024;
const MAX_TRANSPORT = MAX_PRS_RAW_BYTES + (MAX_PRS_RAW_BYTES >>> 2) + 12;
const td = new TextDecoder();
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

export function prsLayout(raw: Uint8Array, decodedBytes = raw.length, offset = 0) {
  const view = viewOf(raw);
  if (decodedBytes < 12 || decodedBytes > MAX_PRS_RAW_BYTES || raw.length < offset + 8 || view.getUint32(offset, true) !== PRS1) throw Error('Invalid PRS1 header');
  const end = 8 + view.getUint32(offset + 4, true);
  const prefix = Math.ceil(end / 4) * 4;
  if (prefix > decodedBytes || prefix + offset > raw.length || end > 1024 * 1024) throw Error('PRS1 header exceeds budget');
  const header = JSON.parse(td.decode(raw.subarray(offset + 8, offset + end))) as { state: string; tigerYear?: number; nodes: number; edges: number; strings: string[] };
  if (!/^[A-Z]{2}$/.test(header.state) || !Number.isSafeInteger(header.nodes) || header.nodes < 1 || !Number.isSafeInteger(header.edges) || header.edges < 1 || !Array.isArray(header.strings) || !header.strings.every(s => typeof s === 'string')) throw Error('Invalid PRS1 counts or names');
  const n = header.nodes, e = header.edges;
  const lengths = [n * 8, e * 4, e * 4, e * 4, Math.ceil(e / 4) * 4, e * 4, (e + 1) * 4];
  const geom = decodedBytes - prefix - lengths.reduce((a, b) => a + b, 0);
  if (geom < 0 || geom % 8) throw Error('Invalid PRS1 section lengths');
  lengths.push(geom);
  let next = prefix;
  const widths = [8, 4, 4, 4, 0, 4, 4, 8];
  const slabs = lengths.map((bytes, i) => { const start = next; next += bytes; return { start, bytes, stride: widths[i] }; });
  return { header, prefix, slabs };
}

/** Recreate the exact PRS1 image from an already-inflated transport, useful in build-time verification as well. */
export function unpackPrsTransport(inflated: Uint8Array): Uint8Array {
  if (inflated.length < 8 || inflated.length > MAX_TRANSPORT) throw Error('Invalid PRS transport size');
  const view = viewOf(inflated);
  if (view.getUint32(0, true) === PRS1) return inflated;
  if (view.getUint32(0, true) !== PRZ2 || inflated.length < 20) throw Error('Unknown PRS transport format');
  const bytes = view.getUint32(4, true), modes = view.getUint32(8, true);
  if (modes >>> 24) throw Error('Unknown PRZ2 modes');
  const { prefix, slabs } = prsLayout(inflated, bytes, 12);
  const raw = new Uint8Array(bytes), out = viewOf(raw);
  raw.set(inflated.subarray(12, 12 + prefix));
  let pos = 12 + prefix;
  for (const [i, { start, bytes: size, stride }] of slabs.entries()) {
    const mode = (modes >>> (i * 3)) & 7;
    if ((!stride && mode !== 0) || mode > 4) throw Error('Invalid PRZ2 slab mode');
    if (mode < 3) {
      if (pos + size > inflated.length) throw Error('Truncated PRZ2 slab');
      if (mode === 0) { raw.set(inflated.subarray(pos, pos + size), start); pos += size; }
      else for (let lane = 0; lane < stride; lane++) {
        let prior = 0;
        for (let p = start + lane; p < start + size; p += stride) {
          const byte = inflated[pos++];
          raw[p] = prior = (byte + (mode === 2 ? prior : 0)) & 255;
        }
      }
    } else for (let lane = 0; lane < stride; lane += 4) {
      let prior = 0;
      for (let p = start + lane; p < start + size; p += stride) {
        let v = 0, shift = 0;
        for (;;) {
          if (pos >= inflated.length) throw Error('Truncated PRZ2 integer');
          const byte = inflated[pos++];
          if (shift === 28 && byte > 15) throw Error('PRZ2 integer overflow');
          v += (byte & 127) * 2 ** shift;
          if (!(byte & 128)) break;
          shift += 7;
        }
        const delta = (v >>> 1) ^ -(v & 1);
        prior = (delta + (mode === 4 ? prior : 0)) | 0;
        out.setInt32(p, prior, true);
      }
    }
  }
  if (pos !== inflated.length) throw Error('Trailing PRZ2 bytes');
  return raw;
}

export function inflatePrsPayload(packed: Uint8Array, transportBytes?: number): Uint8Array {
  if (packed.length < 1 || packed.length > MAX_PRS_PACKED_BYTES) throw Error('PRS compressed payload exceeds budget');
  if (transportBytes !== undefined && (!Number.isSafeInteger(transportBytes) || transportBytes < 1 || transportBytes > MAX_TRANSPORT)) throw Error('Invalid PRS transport length');
  // One extra byte detects streams that would otherwise be silently truncated by fflate's out buffer.
  const raw = inflateSync(packed, { out: new Uint8Array((transportBytes ?? MAX_TRANSPORT) + 1) });
  if (raw.length > MAX_TRANSPORT || (transportBytes !== undefined && raw.length !== transportBytes)) throw Error('PRS inflated payload length mismatch');
  return unpackPrsTransport(raw);
}

/** Build-time preconditioning. Exposed here to share the exact layout and round-trip checks, not invoked by the app. */
export function encodePrsTransport(raw: Uint8Array, score: (data: Uint8Array) => number): Uint8Array {
  const { prefix, slabs } = prsLayout(raw);
  const preamble = new Uint8Array(12), header = viewOf(preamble);
  header.setUint32(0, PRZ2, true);
  header.setUint32(4, raw.length, true);
  const parts = [preamble, raw.subarray(0, prefix)];
  let flags = 0;
  for (const [i, { start, bytes, stride }] of slabs.entries()) {
    const slab = raw.subarray(start, start + bytes);
    let best = slab, min = score(slab), chosen = 0;
    for (let mode = 1; stride && bytes && mode <= 4; mode++) {
      const coded = new Uint8Array(mode < 3 ? bytes : (bytes / 4) * 5);
      let j = 0;
      if (mode < 3) for (let lane = 0; lane < stride; lane++) {
        let prior = 0;
        for (let p = lane; p < bytes; p += stride) { const v = slab[p]; coded[j++] = v - (mode === 2 ? prior : 0); prior = v; }
      } else {
        const view = viewOf(slab);
        for (let lane = 0; lane < stride; lane += 4) {
          let prior = 0;
          for (let p = lane; p < bytes; p += stride) {
            const value = view.getInt32(p, true), delta = (value - (mode === 4 ? prior : 0)) | 0;
            prior = value;
            let v = ((delta << 1) ^ (delta >> 31)) >>> 0;
            while (v >= 128) { coded[j++] = (v & 127) | 128; v >>>= 7; }
            coded[j++] = v;
          }
        }
      }
      const candidate = coded.subarray(0, j), size = score(candidate);
      if (size < min) { best = candidate; min = size; chosen = mode; }
    }
    flags |= chosen << (i * 3);
    parts.push(best);
  }
  header.setUint32(8, flags, true);
  const result = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let pos = 0;
  for (const p of parts) { result.set(p, pos); pos += p.length; }
  return result;
}
