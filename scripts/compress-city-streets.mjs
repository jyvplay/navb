#!/usr/bin/env node
/**
 * Rewrites src/reference/data/geo/cityMainStreets.generated.ts from the verbose per-city JSON-string format into the
 * lossless binary+deflate format (scripts/lib/city-codec.mjs). Every city is decoded again and deep-compared to
 * the original object before the file is written — zero feature loss by construction.
 *   node scripts/compress-city-streets.mjs            # compress in place
 *   node scripts/compress-city-streets.mjs --check    # verify only
 */
import fs from 'node:fs';
import { readCityStore, writeCityStore } from './lib/city-store.mjs';
import { encodeCity, decodeCity } from './lib/city-codec.mjs';
import { isDeepStrictEqual } from 'node:util';
const file = new URL('../src/reference/data/geo/cityMainStreets.generated.ts', import.meta.url).pathname;
const before = fs.statSync(file).size;
const list = readCityStore(file);
let rawBytes = 0, packedBytes = 0, roads = 0;
for (const c of list) {
  const b64 = encodeCity(c); const back = decodeCity(b64);
  if (!isDeepStrictEqual(back, c)) { console.error('ROUND-TRIP MISMATCH', c.id); process.exit(1); }
  rawBytes += JSON.stringify(c).length; packedBytes += b64.length; roads += c.roadMeta.length;
}
console.log(`cities ${list.length} · roads ${roads} · json ${(rawBytes/1048576).toFixed(2)} MiB → packed b64 ${(packedBytes/1048576).toFixed(2)} MiB (${(100-100*packedBytes/rawBytes).toFixed(1)}% smaller) · round-trip exact`);
if (process.argv.includes('--check')) process.exit(0);
writeCityStore(file, list, 'build-city-streets.mjs + expand-city-streets.mjs + expand-metros.mjs → compress-city-streets.mjs (lossless binary+deflate, verified round-trip)');
console.log(`file ${(before/1048576).toFixed(2)} MiB → ${(fs.statSync(file).size/1048576).toFixed(2)} MiB`);
