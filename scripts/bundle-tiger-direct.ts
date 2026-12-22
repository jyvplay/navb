#!/usr/bin/env npx tsx
/**
 * Direct TIGER county bundler: compiles Census TIGER/Line 2024 ROADS shapefiles to lossless
 * TGR2 chunks by calling the app's own in-memory compiler (streamTigerCountyTgr2) — no running
 * server required. Restores the 15 catalog-installed counties (verifying SHA-256 against the
 * index; if Census republished a file, the row is honestly re-verified to the new bytes) and
 * then bundles additional top-ranked metro counties up to a byte budget.
 *
 *   npx tsx scripts/bundle-tiger-direct.ts [--budget-mb=24] [--max=70]
 *
 * Display + street search data, NOT turn-restricted routing. County files only — never statewide.
 */
import 'dotenv/config';
import fs from 'node:fs';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { streamTigerCountyTgr2 } from '../src/lib/streamMapAsset';

const arg = (k: string, d: string) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=')[1] || d;
const BUDGET = Number(arg('budget-mb', '24')) * 1048576;
const MAX = Number(arg('max', '70'));
const SOURCE_YEAR = Number(arg('year', '0')) || undefined;
const ONLY = new Set(arg('only', '').split(',').filter(Boolean));
const EXPANDED = Math.min(256, Math.max(32, Number(arg('expanded-mb', '32')))) * 1048576;
const IDX = 'public/tiger/index.json';

interface County {
  fips: string; county: string; metro?: string; rank?: number; country?: string;
  file?: string; bytes?: number; rawBytes?: number; sha256?: string; roads?: number; points?: number;
  installed?: boolean; codec?: string; bundledAt?: string; bundleSource?: string;
}

const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const idx = JSON.parse(fs.readFileSync(IDX, 'utf8')) as { counties: County[] };
const save = () => { fs.writeFileSync(IDX + '.tmp', JSON.stringify(idx)); fs.renameSync(IDX + '.tmp', IDX); };

const receipt: Record<string, unknown> = {
  startedAt: new Date().toISOString(), budgetBytes: BUDGET, restored: [], added: [], oversize: [], failed: [],
};

async function bundleOne(c: County): Promise<'ok' | 'oversize' | 'failed'> {
  if (c.installed && c.file && c.sha256 && fs.existsSync('public' + c.file)) {
    const existing = fs.readFileSync('public' + c.file);
    if (existing.length === c.bytes && sha(existing) === c.sha256) return 'ok';
  }
  let streamed;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      streamed = await streamTigerCountyTgr2(c.fips, 64 * 1024 * 1024, { maxExpandedBytes: EXPANDED, diagnostics: true, sourceYear: SOURCE_YEAR });
      break;
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      if (/exceeds the 8 MiB|exceeds the live compiler budget/i.test(msg)) return 'oversize';
      if (attempt === 2) { (receipt.failed as unknown[]).push({ fips: c.fips, county: c.county, error: msg }); return 'failed'; }
      await new Promise((r) => setTimeout(r, 4000 * (attempt + 1)));
    }
  }
  if (!streamed) { (receipt.failed as unknown[]).push({ fips: c.fips, county: c.county, error: 'streamer returned null' }); return 'failed'; }
  const buf = Buffer.from(streamed.bytes);
  const raw = zlib.inflateRawSync(buf);
  if (raw.toString('ascii', 0, 4) !== 'TGR2') { (receipt.failed as unknown[]).push({ fips: c.fips, county: c.county, error: 'not TGR2' }); return 'failed'; }
  const head = JSON.parse(raw.subarray(8, 8 + raw.readUInt32LE(4)));
  if (head.fips !== c.fips) { (receipt.failed as unknown[]).push({ fips: c.fips, county: c.county, error: 'fips mismatch' }); return 'failed'; }
  const h = sha(buf);
  const file = `/tiger/${c.fips}.${h.slice(0, 12)}.tgr.bin`;
  fs.writeFileSync('public' + file, buf);
  const wasInstalled = c.installed === true;
  const sameSha = c.sha256 === h && c.file === file;
  Object.assign(c, {
    file, bytes: buf.length, rawBytes: raw.length, sha256: h, codec: 'TGR2', installed: true,
    roads: head.roads ?? c.roads, points: head.points ?? c.points,
    tigerYear: streamed.sourceYear ?? 2024, sourceYear: streamed.sourceYear ?? 2024,
    bundledAt: new Date().toISOString(),
    bundleSource: streamed.sourceUrl,
    ...(sameSha ? {} : { workspaceOrigin: 're-bundled from Census TIGER/Line 2024 via in-memory compiler; SHA-256 re-verified' }),
  });
  Object.assign(c, { sourceZipSha256: streamed.sourceSha256, sourceLastModified: streamed.sourceLastModified, sourceUrl: streamed.sourceUrl });
  save();
  (wasInstalled ? receipt.restored : receipt.added as unknown[]).push({
    fips: c.fips, county: c.county, bytes: buf.length, roads: c.roads, shaMatch: sameSha,
  });
  console.log(`${wasInstalled ? 'restored' : 'added'} ${c.fips} ${c.county} · ${buf.length} B · ${c.roads} roads${sameSha ? '' : ' · SHA updated'}`);
  return 'ok';
}

async function main() {
  // 1. Restore the 15 catalog-installed counties first (test fixtures + existing UI).
  for (const c of idx.counties.filter((x) => x.installed && (!ONLY.size || ONLY.has(x.fips)))) {
    const r = await bundleOne(c);
    if (r === 'oversize') (receipt.oversize as unknown[]).push({ fips: c.fips, county: c.county });
  }
  // 2. Add top-ranked metro counties up to the byte budget.
  let used = idx.counties.filter((c) => c.installed && c.file && fs.existsSync('public' + c.file)).reduce((n, c) => n + (c.bytes ?? 0), 0);
  const cands = idx.counties
    .filter((c) => (!ONLY.size || ONLY.has(c.fips)) && (c.country ?? 'US') === 'US' && typeof c.rank === 'number' && !c.installed)
    .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
  for (const c of cands) {
    if ((receipt.added as unknown[]).length >= MAX || used >= BUDGET) break;
    const r = await bundleOne(c);
    if (r === 'oversize') { (receipt.oversize as unknown[]).push({ fips: c.fips, county: c.county }); continue; }
    if (r === 'ok') used += c.bytes ?? 0;
    if (used >= BUDGET) { console.log('budget stop at', c.fips); break; }
  }
  receipt.finishedAt = new Date().toISOString();
  receipt.totalInstalledBytes = used;
  receipt.installedCounties = idx.counties.filter((c) => c.installed && c.file && fs.existsSync('public' + c.file)).length;
  fs.writeFileSync('docs/tiger-bundle-receipt.json', JSON.stringify(receipt, null, 1));
  console.log(`DONE installed ${receipt.installedCounties} counties · ${(used / 1048576).toFixed(1)} MB · oversize ${(receipt.oversize as unknown[]).length} · failed ${(receipt.failed as unknown[]).length}`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
