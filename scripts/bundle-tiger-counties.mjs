#!/usr/bin/env node
/**
 * Bundle TIGER/Line 2024 county road chunks (TGR2) for major-metro counties, compiled by the app's own
 * bounded in-memory compiler (/tiger/<fips>.live.tgr.bin: official Census ZIP ≤ 8 MiB → lossless TGR2).
 * County files only — never statewide. Stops at a byte budget; oversize sources (HTTP 413) are recorded.
 *   node scripts/bundle-tiger-counties.mjs [--budget-mb=24] [--max=70] [--base=http://127.0.0.1:3000]
 * Display + street search data, NOT turn-restricted routing.
 */
import fs from 'node:fs'; import crypto from 'node:crypto'; import zlib from 'node:zlib';
const arg = (k, d) => (process.argv.find(a => a.startsWith(`--${k}=`)) || '').split('=')[1] || d;
const BUDGET = Number(arg('budget-mb', 24)) * 1048576, MAX = Number(arg('max', 70)), BASE = arg('base', 'http://127.0.0.1:3000');
const IDX = 'public/tiger/index.json', idx = JSON.parse(fs.readFileSync(IDX, 'utf8'));
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const ok = c => c.installed === true && c.file && fs.existsSync('public' + c.file) && sha(fs.readFileSync('public' + c.file)) === c.sha256;
let used = idx.counties.filter(ok).reduce((n, c) => n + c.bytes, 0);
const cands = idx.counties.filter(c => (c.country ?? 'US') === 'US' && typeof c.rank === 'number' && !ok(c)).sort((a, b) => a.rank - b.rank);
const receipt = { startedAt: new Date().toISOString(), budgetBytes: BUDGET, added: [], oversize: [], failed: [] };
let tried = 0;
for (const c of cands) {
  if (receipt.added.length >= MAX || used >= BUDGET) break;
  tried++;
  let res;
  for (let attempt = 0; attempt < 3; attempt++) {
    try { res = await fetch(`${BASE}/tiger/${c.fips}.live.tgr.bin`, { signal: AbortSignal.timeout(120000) }); } catch (e) { res = { status: 0, statusText: String(e) }; }
    if (res.status !== 429) break; await new Promise(r => setTimeout(r, 6000));
  }
  if (res.status === 413) { receipt.oversize.push({ fips: c.fips, county: c.county }); console.log('oversize', c.fips, c.county); continue; }
  if (res.status !== 200) { receipt.failed.push({ fips: c.fips, county: c.county, status: res.status }); console.log('failed', c.fips, res.status); continue; }
  const buf = Buffer.from(await res.arrayBuffer()), raw = zlib.inflateRawSync(buf);
  if (raw.toString('ascii', 0, 4) !== 'TGR2') { receipt.failed.push({ fips: c.fips, why: 'not TGR2' }); continue; }
  const head = JSON.parse(raw.subarray(8, 8 + raw.readUInt32LE(4)));
  if (head.fips !== c.fips) { receipt.failed.push({ fips: c.fips, why: 'fips mismatch' }); continue; }
  if (used + buf.length > BUDGET) { console.log('budget stop at', c.fips); break; }
  const h = sha(buf), file = `/tiger/${c.fips}.${h.slice(0, 12)}.tgr.bin`;
  fs.writeFileSync('public' + file, buf);
  Object.assign(c, { file, bytes: buf.length, rawBytes: raw.length, sha256: h, codec: 'TGR2', installed: true, roads: head.roads ?? c.roads, points: head.points ?? c.points,
    bundledAt: new Date().toISOString(), bundleSource: `https://www2.census.gov/geo/tiger/TIGER2024/ROADS/tl_2024_${c.fips}_roads.zip` });
  used += buf.length; receipt.added.push({ fips: c.fips, county: c.county, bytes: buf.length, roads: c.roads });
  fs.writeFileSync(IDX + '.tmp', JSON.stringify(idx)); fs.renameSync(IDX + '.tmp', IDX);
  console.log('added', c.fips, c.county, buf.length, 'B', c.roads, 'roads · total', (used / 1048576).toFixed(1), 'MB');
}
receipt.finishedAt = new Date().toISOString(); receipt.totalInstalledBytes = used; receipt.tried = tried;
receipt.installedCounties = idx.counties.filter(ok).length;
fs.writeFileSync('docs/tiger-bundle-receipt.json', JSON.stringify(receipt, null, 1));
console.log('DONE installed', receipt.installedCounties, 'counties', (used / 1048576).toFixed(1), 'MB; oversize', receipt.oversize.length, 'failed', receipt.failed.length);
