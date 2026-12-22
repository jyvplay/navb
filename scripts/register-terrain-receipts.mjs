#!/usr/bin/env node
/** Add SHA-256 receipts for already-present indexed Terrarium PNG tiles. Does not fetch data. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
const file = 'public/terrain/index.json', index = JSON.parse(fs.readFileSync(file, 'utf8'));
const existing = new Set((index.tiles ?? []).map(t => t.path));
let added = 0;
for (const rel of index.files ?? []) {
  if (!/^\/terrain\/\d+\/\d+\/\d+\.png$/.test(rel) || existing.has(rel)) continue;
  const name = path.join('public', rel);
  if (!fs.existsSync(name)) continue;
  const bytes = fs.readFileSync(name);
  if (bytes.length > 2_000_000 || !bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw Error(`Not a bounded PNG: ${rel}`);
  (index.tiles ??= []).push({ path: rel, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), source: 'Mapzen Terrarium / AWS elevation-tiles-prod', scope: 'reference demo corridor tile; receipt calculated from local bytes' });
  existing.add(rel); added++;
}
fs.writeFileSync(file, JSON.stringify(index, null, 2) + '\n');
console.log(`Registered ${added} local tile hashes; ${index.tiles?.length ?? 0} receipts total.`);
