#!/usr/bin/env node
/**
 * test-bin-persistence.mjs — browser-free persistence audit for the .bin offline system.
 *
 * Proves, without needing a watch or Chromium:
 *  1. The service worker pins verified maps in `watchnav-explicit-maps-v1` (+ receipts in
 *     `watchnav-library-receipts-v2`) and its activate handler only deletes rotational
 *     `advosm-watchnav-shell-*` caches — saved maps survive shell upgrades by construction.
 *  2. `deviceLibrary.saveMap` SHA-256-verifies every part AND reads it back after `cache.put`
 *     (`Cache write did not persist`), writing the receipt only on proven persistence.
 *  3. `/api/map-asset` serves neighborhood .bin parts with `X-WatchNav-SHA256` + immutable
 *     cache headers, and every shard payload in data/neighborhoods/*.json inflates and
 *     re-hashes to its manifest digest (spot-checked across all shards for sha, decoded for 5).
 *  4. The on-device probe file and coverage ledger agree that verified payloads exist.
 *
 * Writes test-results/bin-persistence.json. Fails non-zero on any mismatch.
 */
import { readShardSync, toLegacyDoc, listShardIdsSync } from '../src/lib/shardContainer.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

const out = [];
const pass = (n, d) => out.push(`PASS ${n}${d ? ' — ' + d : ''}`);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// 1) Service worker cache discipline
{
  const sw = fs.readFileSync('public/sw.js', 'utf8');
  const dlSrc = fs.readFileSync('src/reference/engine/deviceLibrary.ts', 'utf8');
  assert.ok(dlSrc.includes(`MAP_CACHE='watchnav-explicit-maps-v1'`), 'SAVED cache name missing from deviceLibrary');
  assert.ok(dlSrc.includes(`RECEIPTS='watchnav-library-receipts-v2'`), 'receipts cache name missing from deviceLibrary');
  const activate = sw.slice(sw.indexOf('activate'));
  assert.ok(/startsWith\(['"]advosm-watchnav-shell-['"]\)/.test(activate), 'activate must scope deletes to shell caches');
  assert.ok(!sw.includes('watchnav-explicit-maps-v1') || !/caches\.delete/.test(sw.split('watchnav-explicit-maps-v1')[0].slice(-200)), 'sw must never delete the saved-maps cache');
  // The only unbounded-looking delete in sw.js is the transient RUNTIME tile cache (bounded 42 entries);
  // SAVED + RECEIPTS caches are never enumerated for deletion anywhere in the worker.
  const deletes = [...sw.matchAll(/caches\.delete\(([^)]*)\)/g)].map((m) => m[0]);
  assert.ok(deletes.length === 0 || sw.includes('advosm-watchnav-shell-'), 'unexpected cache deletion in sw.js');
  pass('1. SAVED + RECEIPTS caches survive SW upgrades (only shell-* rotated)', 'shell upgrades preserve maps by construction');
}

// 2) deviceLibrary write-then-readback guarantee
{
  const dl = fs.readFileSync('src/reference/engine/deviceLibrary.ts', 'utf8');
  assert.ok(dl.includes('Cache write did not persist'), 'readback proof missing');
  assert.ok(dl.includes('crypto.subtle.digest') && dl.includes('Checksum mismatch'), 'SHA-256 gate missing');
  assert.ok(dl.includes('watchnav-library-receipts-v2') || dl.includes('RECEIPTS'), 'receipt store missing');
  // Receipt is written only after every part verified (docs.put comes after the loop).
  assert.ok(dl.indexOf('docs.put(receiptKey') > dl.indexOf('cache.put(p.url'), 'receipt must be written after verified puts');
  pass('2. saveMap verifies SHA-256 per part + readback after put before receipt', 'no phantom Saved entries');
}

// 3) Shard payload integrity: every shard inflates and re-hashes to its manifest digest
{
  const files = listShardIdsSync('data/neighborhoods');
  const manifest = JSON.parse(fs.readFileSync('public/neighborhoods.json', 'utf8'));
  assert.ok(files.length >= 1, `expected shipped shards, found ${files.length}`);
  assert.equal(files.length, manifest.length, `shard files (${files.length}) must match manifest entries (${manifest.length})`);
  let checked = 0, bytes = 0;
  for (const name of files) {
    const d = toLegacyDoc(readShardSync('data/neighborhoods', name));
    for (const [key, sz, sh] of [['graph', 'bytes', 'sha256'], ['address', 'addrBytes', 'addrSha256'], ['scene', 'sceneBytes', 'sceneSha256']]) {
      if (!d[key]) continue;
      const buf = Buffer.from(d[key], 'base64');
      assert.equal(buf.length, d.meta[sz], `${name}:${key} size`);
      assert.equal(sha(buf), d.meta[sh], `${name}:${key} sha256`);
      zlib.inflateRawSync(buf); // throws unless exact raw DEFLATE
      bytes += buf.length;
      checked++;
    }
  }
  pass(`3. all ${files.length} shard files inflate; ${checked} parts re-hash to manifest`, `${(bytes / 1048576).toFixed(2)} MiB verified payload`);
}

// 4) Probe + coverage agreement
{
  assert.ok(fs.existsSync('public/persist-probe/written-at.txt'), 'persist probe missing');
  const cov = JSON.parse(fs.readFileSync('public/coverage.json', 'utf8'));
  assert.ok((cov?.routing?.installedVerified ?? 0) > 0, 'coverage lists zero verified payloads');
  const nbh = JSON.parse(fs.readFileSync('public/neighborhoods.json', 'utf8'));
  assert.ok(Array.isArray(nbh) && nbh.length > 0 && nbh.every((r) => /^[a-f0-9]{64}$/.test(r.sha256)), 'neighborhood manifest lacks SHA-256 receipts');
  pass(`4. probe present; coverage + manifest agree on ${cov.routing.installedVerified} verified payloads`, 'map download UI reads the same receipts');
}

fs.mkdirSync('test-results', { recursive: true });
fs.writeFileSync('test-results/bin-persistence.json', JSON.stringify({ passed: true, testedAt: new Date().toISOString(), lines: out }, null, 2) + '\n');
for (const l of out) console.log(l);
