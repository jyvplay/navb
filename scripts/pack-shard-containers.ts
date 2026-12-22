/**
 * Lossless at-rest compaction of bounded neighborhood routing shards: data/neighborhoods/<id>.json → <id>.wnz.
 *   npx tsx scripts/pack-shard-containers.ts            (convert + verify, removes the JSON only after verification)
 *   npx tsx scripts/pack-shard-containers.ts --verify   (re-verify existing .wnz against recorded SHA-256 hashes)
 *
 * Gates (any failure aborts before a JSON file is deleted):
 *   1. toLegacyDoc(decode(encode(doc))) serialises to exactly the original JSON text (byte equality).
 *   2. Every payload's SHA-256 equals the hash recorded in meta (sha256 / addrSha256 / sceneSha256).
 * Writes docs/shard-container-receipt.json with per-shard and total byte counts.
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { encodeShardContainer, decodeShardContainer, toLegacyDoc, listShardIdsSync, type LegacyShardDoc, type ShardParts } from '../src/lib/shardContainer';

const DIR = 'data/neighborhoods';
const HASH_FIELD = { graph: 'sha256', address: 'addrSha256', scene: 'sceneSha256' } as const;
const verifyOnly = process.argv.includes('--verify');

function checkHashes(id: string, parts: ShardParts) {
  for (const [k, field] of Object.entries(HASH_FIELD)) {
    const buf = parts.payloads[k as keyof typeof HASH_FIELD];
    if (!buf) continue;
    const want = parts.meta[field];
    const got = crypto.createHash('sha256').update(buf).digest('hex');
    assert.equal(got, want, `${id}: ${k} SHA-256 mismatch`);
  }
}

const rows: { id: string; jsonBytes: number; wnzBytes: number }[] = [];
let jsonTotal = 0, wnzTotal = 0, verified = 0;
for (const id of listShardIdsSync(DIR)) {
  const jsonPath = `${DIR}/${id}.json`, wnzPath = `${DIR}/${id}.wnz`;
  if (verifyOnly || !fs.existsSync(jsonPath)) {
    const parts = decodeShardContainer(fs.readFileSync(wnzPath));
    checkHashes(id, parts);
    verified++;
    continue;
  }
  const text = fs.readFileSync(jsonPath, 'utf8');
  const doc = JSON.parse(text) as LegacyShardDoc;
  const wnz = encodeShardContainer(doc);
  const parts = decodeShardContainer(wnz);
  assert.equal(JSON.stringify(toLegacyDoc(parts)), text, `${id}: legacy JSON round-trip mismatch`);
  checkHashes(id, parts);
  fs.writeFileSync(wnzPath, wnz);
  assert.ok(fs.readFileSync(wnzPath).equals(wnz), `${id}: write verification failed`);
  fs.rmSync(jsonPath);
  rows.push({ id, jsonBytes: Buffer.byteLength(text), wnzBytes: wnz.length });
  jsonTotal += Buffer.byteLength(text); wnzTotal += wnz.length; verified++;
}

if (!verifyOnly && rows.length) {
  const receipt = {
    generatedAt: new Date().toISOString(),
    format: 'WNZ1 (raw payload bytes + raw-DEFLATE meta; payloads unchanged, SHA-256 verified)',
    shards: rows.length,
    jsonBytes: jsonTotal,
    wnzBytes: wnzTotal,
    savedBytes: jsonTotal - wnzTotal,
    savedPct: +((1 - wnzTotal / jsonTotal) * 100).toFixed(2),
    lossless: 'toLegacyDoc(decode(wnz)) === original JSON text for every shard',
    rows,
  };
  fs.writeFileSync('docs/shard-container-receipt.json', JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify({ shards: rows.length, jsonBytes: jsonTotal, wnzBytes: wnzTotal, savedPct: receipt.savedPct }));
}
console.log(JSON.stringify({ verified }));
