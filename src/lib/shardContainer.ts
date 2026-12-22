/**
 * WNZ1 — lossless at-rest container for bounded neighborhood routing shards.
 *
 * Legacy layout (data/neighborhoods/<id>.json): `{meta, graph, address, scene}` where the three payloads are
 * already Zopfli-optimised raw-DEFLATE binaries stored as base64 strings (≈33 % base64 overhead + JSON quoting).
 *
 * WNZ1 layout (data/neighborhoods/<id>.wnz), all integers little-endian:
 *   0  'WNZ1' magic (4 B)
 *   4  u32 deflated-meta length M
 *   8  M bytes raw-DEFLATE(UTF-8 JSON of `meta`)
 *   …  u8 section count N, then N × { u8 key-id, u32 length L, L payload bytes (exact, unmodified) }
 *
 * The payload bytes are byte-identical to the legacy base64-decoded payloads, so their SHA-256 hashes recorded in
 * `meta` still verify and the watch never sees a different file. Nothing about the graph, addresses or footprints is
 * re-encoded, quantised or dropped — this only removes text overhead. `toLegacyDoc()` reproduces the original JSON
 * object exactly (verified by scripts/pack-shard-containers.ts).
 */
import fs from 'node:fs';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

export type ShardKey = 'graph' | 'address' | 'scene';
export const SHARD_KEYS: readonly ShardKey[] = ['graph', 'address', 'scene'] as const;
export type ShardMeta = Record<string, unknown> & { id?: string };
export interface ShardParts { meta: ShardMeta; payloads: Partial<Record<ShardKey, Buffer>>; keyOrder: string[]; literals?: Record<string, unknown> }
export interface LegacyShardDoc { meta: ShardMeta; graph?: string; address?: string; scene?: string; [k: string]: unknown }

const MAGIC = Buffer.from('WNZ1', 'ascii');
const KEY_ID: Record<ShardKey, number> = { graph: 1, address: 2, scene: 3 };
const ID_KEY: Record<number, ShardKey> = { 1: 'graph', 2: 'address', 3: 'scene' };

export function isWnz(buf: Uint8Array): boolean {
  return buf.length >= 9 && buf[0] === 0x57 && buf[1] === 0x4e && buf[2] === 0x5a && buf[3] === 0x31;
}

/** Converts a legacy JSON shard into WNZ1 bytes. Throws on unknown top-level keys rather than silently dropping them. */
export function encodeShardContainer(doc: LegacyShardDoc): Buffer {
  const keys = Object.keys(doc);
  for (const k of keys) if (k !== 'meta' && !(SHARD_KEYS as readonly string[]).includes(k)) throw new Error(`WNZ1: unsupported shard key "${k}"`);
  // Persist the original key order inside meta-side metadata so toLegacyDoc() is an exact inverse.
  // Non-binary payload values (e.g. `address: null` for a shard without tagged addresses) are kept verbatim.
  const literals: Record<string, unknown> = {};
  for (const k of keys) if (k !== 'meta' && typeof doc[k] !== 'string') literals[k] = doc[k];
  const metaJson = Buffer.from(JSON.stringify({ m: doc.meta, o: keys, x: literals }), 'utf8');
  const metaZ = deflateRawSync(metaJson, { level: 9 });
  const sections: Buffer[] = [];
  let count = 0;
  for (const k of keys) {
    if (k === 'meta' || k in literals) continue;
    const v = doc[k as ShardKey] as string;
    const bytes = Buffer.from(v, 'base64');
    if (bytes.toString('base64') !== v) throw new Error(`WNZ1: payload "${k}" is not canonical base64`);
    const head = Buffer.alloc(5);
    head.writeUInt8(KEY_ID[k as ShardKey], 0);
    head.writeUInt32LE(bytes.length, 1);
    sections.push(head, bytes);
    count++;
  }
  const len = Buffer.alloc(4);
  len.writeUInt32LE(metaZ.length, 0);
  return Buffer.concat([MAGIC, len, metaZ, Buffer.from([count]), ...sections]);
}

export function decodeShardContainer(buf: Buffer): ShardParts {
  if (!isWnz(buf)) throw new Error('WNZ1: bad magic');
  let o = 4;
  const metaLen = buf.readUInt32LE(o); o += 4;
  if (o + metaLen > buf.length) throw new Error('WNZ1: truncated meta');
  const parsed = JSON.parse(inflateRawSync(buf.subarray(o, o + metaLen)).toString('utf8')) as { m: ShardMeta; o: string[]; x?: Record<string, unknown> };
  o += metaLen;
  const n = buf.readUInt8(o); o += 1;
  const payloads: Partial<Record<ShardKey, Buffer>> = {};
  for (let i = 0; i < n; i++) {
    const key = ID_KEY[buf.readUInt8(o)]; const l = buf.readUInt32LE(o + 1); o += 5;
    if (!key || o + l > buf.length) throw new Error('WNZ1: corrupt section table');
    payloads[key] = buf.subarray(o, o + l); o += l;
  }
  if (o !== buf.length) throw new Error('WNZ1: trailing bytes');
  return { meta: parsed.m, payloads, keyOrder: parsed.o, literals: parsed.x ?? {} };
}

/** Exact inverse of encodeShardContainer: reproduces the legacy JSON document (same key order, same base64). */
export function toLegacyDoc(parts: ShardParts): LegacyShardDoc {
  const out: LegacyShardDoc = { meta: parts.meta };
  const ordered: Record<string, unknown> = {};
  for (const k of parts.keyOrder) ordered[k] = k === 'meta' ? parts.meta : parts.literals && k in parts.literals ? parts.literals[k] : parts.payloads[k as ShardKey]?.toString('base64');
  return (parts.keyOrder.length ? ordered : out) as LegacyShardDoc;
}

/** Reads a shard by id from a directory, preferring WNZ1 and falling back to legacy JSON. Synchronous (scripts). */
export function readShardSync(dir: string, id: string): ShardParts {
  const wnz = `${dir}/${id}.wnz`;
  if (fs.existsSync(wnz)) return decodeShardContainer(fs.readFileSync(wnz));
  const doc = JSON.parse(fs.readFileSync(`${dir}/${id}.json`, 'utf8')) as LegacyShardDoc;
  const payloads: Partial<Record<ShardKey, Buffer>> = {};
  for (const k of SHARD_KEYS) if (typeof doc[k] === 'string') payloads[k] = Buffer.from(doc[k] as string, 'base64');
  const literals: Record<string, unknown> = {};
  for (const k of Object.keys(doc)) if (k !== 'meta' && typeof doc[k] !== 'string') literals[k] = doc[k];
  return { meta: doc.meta, payloads, keyOrder: Object.keys(doc), literals };
}

/** Lists shard ids present in a directory (either container format), de-duplicated and sorted. */
export function listShardIdsSync(dir: string): string[] {
  const ids = new Set<string>();
  for (const f of fs.readdirSync(dir)) { const m = /^(.+)\.(wnz|json)$/.exec(f); if (m) ids.add(m[1]); }
  return [...ids].sort();
}
