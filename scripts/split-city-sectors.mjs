#!/usr/bin/env node
/**
 * Splits the City Main Streets store out of the JavaScript bundle into lazily fetched binary chunks.
 *
 *   node scripts/split-city-sectors.mjs            # migrate (idempotent) and verify
 *   node scripts/split-city-sectors.mjs --check    # verify the chunked store against the index only
 *
 * Zero feature loss by construction: every city is decoded from the previous store, written as a chunk, read back
 * through the production reader (hash + length verified) and deep-compared field by field. The script aborts before
 * replacing anything if a single sector differs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { readCityStore, readCityIndex, writeCityStore, CITY_PUBLIC_DIR } from './lib/city-store.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'src/reference/data/geo/cityMainStreets.generated.ts');
const check = process.argv.includes('--check');
const MiB = (n) => (n / 1048576).toFixed(2);

const before = fs.statSync(FILE).size;
const alreadyChunked = Boolean(readCityIndex(FILE));
const original = readCityStore(FILE);
if (!original.length) throw new Error('empty city store');

if (check) {
  if (!alreadyChunked) { console.error('store is not chunked yet; run without --check'); process.exit(1); }
  const index = readCityIndex(FILE);
  const files = JSON.parse(fs.readFileSync(path.join(ROOT, CITY_PUBLIC_DIR, 'index.json'), 'utf8'));
  if (files.version !== 1 || !isDeepStrictEqual(files.files, index.map(e => e.asset.path))) { console.error('public/city/index.json does not match the TS index'); process.exit(1); }
  const bytes = index.reduce((n, e) => n + e.asset.bytes, 0);
  const roads = index.reduce((n, e) => n + e.roads, 0);
  console.log(`chunked city store OK · ${index.length} sectors · ${roads} ways · ${MiB(bytes)} MiB binary (hash-verified) · TS index ${(before / 1024).toFixed(1)} KiB`);
  process.exit(0);
}

// Stage into a temp copy of the module so a failed verification leaves the original intact.
const staged = `${FILE}.staged`;
fs.copyFileSync(FILE, staged);
const { index, totals } = writeCityStore(staged, original, 'build-city-streets.mjs + expand-city-streets.mjs + expand-metros.mjs → split-city-sectors.mjs (lossless binary chunks, verified round-trip)');
const back = readCityStore(staged);
if (back.length !== original.length) { console.error('sector count changed'); process.exit(1); }
for (let i = 0; i < original.length; i++) {
  if (!isDeepStrictEqual(back[i], original[i])) { console.error('ROUND-TRIP MISMATCH', original[i].id); fs.unlinkSync(staged); process.exit(1); }
}
fs.renameSync(staged, FILE);
const after = fs.statSync(FILE).size;
console.log(`cities ${index.length} · roads ${totals.roads} · json ${MiB(totals.rawJsonBytes)} MiB → binary chunks ${MiB(totals.bytes)} MiB (${(100 - 100 * totals.bytes / totals.rawJsonBytes).toFixed(1)}% smaller) · round-trip exact`);
console.log(`bundle module ${MiB(before)} MiB → ${(after / 1024).toFixed(1)} KiB (${alreadyChunked ? 'rewritten' : 'moved out of the JS bundle'})`);
