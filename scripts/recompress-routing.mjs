#!/usr/bin/env node
/**
 * Byte-exact lossless recompression of hosted routing/address/POI assets (raw DEFLATE streams).
 *   node scripts/recompress-routing.mjs [--max-mib=4]
 * scripts/compact-zopfli.py keeps the smallest of original / zlib-9 / Zopfli. Every candidate must inflate to the
 * identical bytes (asserted here and in Python), so the client decoders (fflate inflate) are unchanged. The index
 * row's bytes and SHA-256 are updated under the shared lock; nothing is renamed, nothing is lossy.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withIndexLock } from './lib/index-lock.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(ROOT, 'public/routing'), indexPath = path.join(dir, 'index.json');
const limit = Number((process.argv.find((a) => a.startsWith('--max-mib=')) || '--max-mib=4').split('=')[1]) * 1048576;
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const plan = [];
for (const row of JSON.parse(fs.readFileSync(indexPath, 'utf8')).regions) {
  if (row.scope === 'neighborhood') continue;
  for (const [file, hashKey, bytesKey] of [['file', 'sha256', 'bytes'], ['addrFile', 'addrSha256', 'addrBytes'], ['poiFile', 'poiSha256', 'poiBytes']]) {
    if (row[file] && row[bytesKey] <= limit) plan.push({ id: row.id, file: row[file], hashKey, bytesKey, sha: row[hashKey], bytes: row[bytesKey] });
  }
}
plan.sort((a, b) => a.bytes - b.bytes);
const receipt = { at: new Date().toISOString(), method: 'zopfli (20 iterations) or zlib-9 or original, whichever is smallest; inflated bytes asserted identical', files: [] };
let before = 0, after = 0;
for (const item of plan) {
  const file = path.join(dir, item.file);
  if (!fs.existsSync(file)) continue;
  const old = fs.readFileSync(file);
  if (old.length !== item.bytes || sha(old) !== item.sha) continue; // never touch an unverified file
  const r = spawnSync('python3', ['scripts/compact-zopfli.py'], { cwd: ROOT, input: old, maxBuffer: 256 << 20 });
  if (r.status !== 0) { console.error(item.file, String(r.stderr).slice(0, 200)); continue; }
  const smaller = Buffer.from(r.stdout);
  if (smaller.length >= old.length || !zlib.inflateRawSync(smaller).equals(zlib.inflateRawSync(old))) { before += old.length; after += old.length; continue; }
  const digest = sha(smaller);
  fs.writeFileSync(`${file}.tmp`, smaller); fs.renameSync(`${file}.tmp`, file);
  withIndexLock(indexPath, (index) => {
    const row = index.regions.find((x) => x.id === item.id);
    if (!row || row[item.hashKey] !== item.sha) throw new Error(`${item.id}: index changed during recompression`);
    row[item.hashKey] = digest; row[item.bytesKey] = smaller.length;
    (row.recompressed ??= {})[item.file] = { before: old.length, after: smaller.length, previousSha256: item.sha };
  });
  before += old.length; after += smaller.length;
  receipt.files.push({ file: item.file, before: old.length, after: smaller.length, savedPct: +(100 - (100 * smaller.length) / old.length).toFixed(2), sha256: digest, previousSha256: item.sha });
}
receipt.totals = { files: receipt.files.length, considered: plan.length, before, after, savedPct: before ? +(100 - (100 * after) / before).toFixed(2) : 0 };
fs.writeFileSync(path.join(ROOT, 'docs/routing-recompress-receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
console.log(JSON.stringify(receipt.totals));
