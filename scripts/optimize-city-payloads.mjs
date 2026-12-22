#!/usr/bin/env node
/** Bounded local city sectors ONLY. Never downloads/extracts a full pack.
 * Recompress raw DEFLATE with build-time Zopfli, assert byte equality after inflation,
 * update content-addressed assets/indexes/receipts together. Watch decoder is unchanged.
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { readCityIndex } from './lib/city-store.mjs';
const module = 'src/reference/data/geo/cityMainStreets.generated.ts';
const index = readCityIndex(module);
assert.ok(index?.length);
const sha = b => createHash('sha256').update(b).digest('hex');
const replacements = new Map(), rows = [];
let before = 0, after = 0;
for (const city of index) {
  const asset = city.asset;
  if (!asset?.path || !fs.existsSync('public' + asset.path)) continue;
  const original = fs.readFileSync('public' + asset.path);
  assert.ok(original.length <= 2 * 1048576, 'bounded city budget exceeded');
  assert.equal(sha(original), asset.sha256);
  const run = spawnSync('python3', ['scripts/compact-zopfli.py'], { input: original, maxBuffer: 4 * 1048576 });
  assert.equal(run.status, 0, run.stderr.toString());
  const packed = run.stdout.length < original.length ? run.stdout : original;
  const raw = inflateRawSync(original);
  assert.ok(inflateRawSync(packed).equals(raw), `${city.id}: decoded bytes changed`);
  const hash = sha(packed), name = `${city.id}.${hash.slice(0,12)}.bin`, url = '/city/' + name;
  fs.writeFileSync('public' + url, packed);
  assert.ok(fs.readFileSync('public' + url).equals(packed));
  replacements.set(asset.path, url);
  rows.push({ id: city.id, before: original.length, after: packed.length, sha256: hash, decodedSha256: sha(raw) });
  before += original.length; after += packed.length;
  if (asset.path !== url) fs.rmSync('public' + asset.path);
  Object.assign(asset, { path: url, bytes: packed.length, sha256: hash });
}
const src = fs.readFileSync(module, 'utf8');
fs.writeFileSync(module, src.replace(/(CITY_SECTOR_INDEX: CitySectorIndexEntry\[\] = )(\[[\s\S]*?\]);\s*\n/, (_m, prefix) => prefix + JSON.stringify(index) + ';\n'));
const publicIndexPath = 'public/city/index.json', publicIndex = JSON.parse(fs.readFileSync(publicIndexPath, 'utf8'));
for (const key of ['files', 'installedFiles']) if (Array.isArray(publicIndex[key])) publicIndex[key] = publicIndex[key].map(p => replacements.get(p) ?? p);
fs.writeFileSync(publicIndexPath, JSON.stringify(publicIndex, null, 2) + '\n');
const receiptPath = 'public/city/rebuild-sources.json', receipts = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
for (const row of rows) if (receipts[row.id]) Object.assign(receipts[row.id], { file: path.basename(index.find(c=>c.id===row.id).asset.path), sha256: row.sha256, compressedBytes: row.after, losslessDecodedSha256: row.decodedSha256 });
fs.writeFileSync(receiptPath, JSON.stringify(receipts, null, 2) + '\n');
const result = { measuredAt: new Date().toISOString(), sectors: rows.length, before, after, savedBytes: before-after,
  savedPct: +((1-after/before)*100).toFixed(3), guarantee: 'Every raw-DEFLATE decoded byte is identical; source geometry/attributes/lanes unchanged. Existing device saves are not evicted.', rows };
fs.writeFileSync('docs/city-compression-receipt.json', JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ sectors: rows.length, before, after, savedPct: result.savedPct }));
