/**
 * Synchronous decode helpers for the build-time packed geodata modules (scripts/pack-geo-modules.mjs).
 * Uses the same `fflate` raw-inflate the road/address/footprint codecs already ship; no new decoder.
 */
import { inflateSync, strFromU8 } from 'fflate';

export function b64ToU8(b64: string): Uint8Array {
  const s = atob(b64);
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
}
/** base64 → raw-DEFLATE → bytes */
export function inflateB64(b64: string): Uint8Array {
  return inflateSync(b64ToU8(b64));
}
/** base64 → raw-DEFLATE → untranspose byte planes → byte-delta prefix sum (exact inverse of deltaShuffleEncode). */
export function inflateB64DeltaShuffle(b64: string, stride: number): Uint8Array {
  const sh = inflateB64(b64);
  if (stride <= 1 || sh.length < stride) return sh;
  const out = new Uint8Array(sh.length);
  const count = Math.floor(sh.length / stride);
  let p = 0;
  for (let lane = 0; lane < stride; lane++) {
    for (let k = 0; k < count; k++) out[k * stride + lane] = sh[p++];
  }
  for (let i = count * stride; i < sh.length; i++) out[i] = sh[i];
  for (let i = stride; i < out.length; i++) out[i] = (out[i] + out[i - stride]) & 0xff;
  return out;
}
export function inflateB64Text(b64: string): string {
  return strFromU8(inflateB64(b64));
}
