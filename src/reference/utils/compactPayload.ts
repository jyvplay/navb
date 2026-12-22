/**
 * compactPayload.ts — shared lossless base64/deflate payload decoder.
 *
 * The bundled .generated.ts route/map tables are stored as deflate-compressed
 * base64 inside the module (the same shape as the city chunks under `/city/`).
 * This helper decodes each payload back into the exact original bytes — no data
 * is dropped, no fields are omitted, and the decoded bytes are identical to the
 * uncompressed originals (verified by scripts/test-generated-payloads.mjs).
 *
 * Runtime environments:
 *  - Browser: WebKit/Chromium — atob/btoa + fflate inflateSync.
 *  - Node scripts/tests: Buffer fallback + fflate inflateSync.
 *  - No browser-only APIs; Buffer is guarded (Node-only path).
 */
import { inflateSync, deflateSync } from 'fflate';

export function decodePayload(b64: string, compressed = true): Uint8Array {
  const bin = typeof atob === 'function' ? atob(b64) : Buffer.from(b64, 'base64').toString('binary');
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  if (!compressed) return out;
  return inflateSync(out);
}

export function decodePayloadText(b64: string, compressed = true): string {
  return new TextDecoder().decode(decodePayload(b64, compressed));
}

export function loadJsonPayload<T>(b64: string, compressed = true): T {
  return JSON.parse(decodePayloadText(b64, compressed)) as T;
}

/** Encode raw bytes as deflate + base64 (used by scripts/recompress-generated-payloads.mjs). */
export function encodePayload(bytes: Uint8Array | ArrayBuffer): string {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return bytesToBase64(deflateSync(data));
}

/** Encode a JSON object as deflate + base64 (single payload). */
export function encodeJsonPayload<T>(value: T): string {
  return encodePayload(new TextEncoder().encode(JSON.stringify(value)));
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    let text = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      text += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    }
    return btoa(text);
  }
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}
