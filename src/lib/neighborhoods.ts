import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { decodeShardContainer, type LegacyShardDoc, type ShardKey } from './shardContainer';

/** Small, audited bootstrap excerpts only. Whole states must be hosted on an external mirror. */
const MAX_SHARD_BYTES = 350000;
const HASH_FIELD: Record<ShardKey, string> = { graph: 'sha256', address: 'addrSha256', scene: 'sceneSha256' };

/** Bounded per-process LRU of decoded containers (a shard is ≤350 KB; 12 entries caps resident memory ≈4 MB). */
const cache = new Map<string, { meta: Record<string, unknown>; payloads: Partial<Record<ShardKey, Buffer>> }>();
const CACHE_MAX = 12;

async function loadShard(id: string) {
  const hit = cache.get(id);
  if (hit) { cache.delete(id); cache.set(id, hit); return hit; }
  const dir = path.join(process.cwd(), 'data', 'neighborhoods');
  let entry: { meta: Record<string, unknown>; payloads: Partial<Record<ShardKey, Buffer>> } | null = null;
  try {
    const p = path.join(dir, id + '.wnz');
    if ((await fs.stat(p)).size > MAX_SHARD_BYTES) return null;
    const parts = decodeShardContainer(await fs.readFile(p));
    entry = { meta: parts.meta, payloads: parts.payloads };
  } catch {
    try {
      const p = path.join(dir, id + '.json');
      if ((await fs.stat(p)).size > MAX_SHARD_BYTES) return null;
      const doc = JSON.parse(await fs.readFile(p, 'utf8')) as LegacyShardDoc;
      const payloads: Partial<Record<ShardKey, Buffer>> = {};
      for (const k of ['graph', 'address', 'scene'] as const) if (typeof doc[k] === 'string') payloads[k] = Buffer.from(doc[k] as string, 'base64');
      entry = { meta: doc.meta, payloads };
    } catch { return null; }
  }
  cache.set(id, entry);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
  return entry;
}

export async function neighborhoodPart(name: string): Promise<Buffer | null> {
  const m = /^([a-z0-9-]+-center)\.(graph|addr|footprints)\.bin$/.exec(name); if (!m) return null;
  const shard = await loadShard(m[1]); if (!shard) return null;
  const key: ShardKey = m[2] === 'addr' ? 'address' : m[2] === 'footprints' ? 'scene' : 'graph';
  const buf = shard.payloads[key]; if (!buf) return null;
  return createHash('sha256').update(buf).digest('hex') === shard.meta[HASH_FIELD[key]] ? Buffer.from(buf) : null;
}
