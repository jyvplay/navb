#!/usr/bin/env node
/**
 * Adds high schools, shopping malls, named parks, RV parks, campsites and auto-repair shops to already-built backbone POI packs without rebuilding graphs.
 *
 *   node scripts/geofabrik/refresh-poi-categories.mjs [--prefetch=3] [--force] [--keep-pbf] <region-id>...
 *   node scripts/geofabrik/refresh-poi-categories.mjs --all-installed
 *
 * For each region: fetch the Geofabrik PBF (MD5-checked), run a POI-only extraction, replace pois.jsonl.gz with the
 * fresh full POI set (old classes + new classes from the same snapshot), record the POI source SHA-256 separately
 * from the older graph source, then rebuild the WNP1 pack. The graph file is not touched. Regions whose pack already
 * has school/mall/park categories are skipped unless --force. Progress: data/geofabrik/poi-refresh-log.jsonl.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const prefetch = Math.max(1, Math.min(4, Number((args.find((a) => a.startsWith('--prefetch=')) || '--prefetch=3').split('=')[1]) || 3));
const catalog = new Map(JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/geofabrik/regions.json'), 'utf8')).regions.map((r) => [r.id, r]));
const indexPath = path.join(ROOT, 'public/routing/index.json');
const readIndex = () => JSON.parse(fs.readFileSync(indexPath, 'utf8'));
let ids = args.filter((a) => !a.startsWith('--'));
if (flags.has('--all-installed')) ids = readIndex().regions.filter((r) => r.scope === 'backbone' && r.installed).map((r) => r.parentRegion).filter(Boolean);
ids = [...new Set(ids)];
for (const id of ids) if (!catalog.has(id)) throw new Error(`Unknown Geofabrik region ${id}`);
if (!ids.length) { console.error('Usage: node scripts/geofabrik/refresh-poi-categories.mjs --all-installed | <region-id>...'); process.exit(2); }
const logFile = path.join(ROOT, 'data/geofabrik/poi-refresh-log.jsonl');
const log = (entry) => fs.appendFileSync(logFile, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
const hasNewCategories = (row) => row?.poiCategories && 'school' in row.poiCategories && 'mall' in row.poiCategories && 'park' in row.poiCategories && 'rvpark' in row.poiCategories && 'campsite' in row.poiCategories && 'autorepair' in row.poiCategories && 'pharmacy24' in row.poiCategories && 'fuel' in row.poiCategories && 'food' in row.poiCategories;

function run(label, cmd, cmdArgs, env = {}) {
  const t0 = Date.now();
  const r = spawnSync(cmd, cmdArgs, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
  const seconds = +((Date.now() - t0) / 1000).toFixed(1);
  if (r.status !== 0) throw new Error(`${label} failed (${seconds}s): ${(r.stderr?.toString() || r.stdout?.toString() || '').split('\n').filter(Boolean).slice(-5).join(' | ')}`);
  return { seconds, out: r.stdout.toString() };
}
const fetchAsync = (id) => new Promise((resolve) => {
  const t0 = Date.now();
  const child = spawn('node', ['scripts/geofabrik/fetch.mjs', id], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  child.on('close', (code) => resolve({ ok: code === 0, seconds: +((Date.now() - t0) / 1000).toFixed(1), out: out.trim().split('\n').slice(-2).join(' | ') }));
});

const pending = new Map();
const launch = (i) => { if (i < ids.length && !pending.has(ids[i])) pending.set(ids[i], fetchAsync(ids[i])); };
let done = 0;
for (let i = 0; i < ids.length; i++) {
  for (let j = i; j < i + prefetch; j++) launch(j);
  const id = ids[i], out = `${id}-hwy`;
  const pbf = path.join(ROOT, 'data/geofabrik', `${id}.osm.pbf`);
  const dir = path.join(ROOT, 'data/geofabrik', out);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'watchnav-poi-'));
  const t = {};
  try {
    const rowNow = readIndex().regions.find((r) => r.id === out);
    if (!rowNow?.installed || !rowNow.poiFile) throw new Error('no installed backbone POI pack to refresh');
    if (!flags.has('--force') && hasNewCategories(rowNow)) { console.log(`${out}: skipped (school/mall/park/RV/camp/repair already present)`); continue; }
    if (!fs.existsSync(path.join(dir, 'pois.jsonl.gz')) || !fs.existsSync(path.join(dir, 'stats.json'))) throw new Error('retained POI extract missing; rebuild the backbone first');
    const f = await pending.get(id); pending.delete(id);
    if (!f.ok) throw new Error(`fetch failed: ${f.out}`);
    t.fetch = f.seconds;
    const tmpOut = path.join(tmpRoot, out);
    t.extract = run('poi-extract', 'node', ['--max-old-space-size=3072', 'scripts/geofabrik/extract.mjs', pbf, tmpOut], { WATCHNAV_POI_ONLY: '1' }).seconds;
    const tmpStats = JSON.parse(fs.readFileSync(path.join(tmpOut, 'stats.json'), 'utf8'));
    const tmpPois = path.join(tmpOut, 'pois.jsonl.gz');
    if (!fs.existsSync(tmpPois) || fs.statSync(tmpPois).size < 20) throw new Error('POI-only extract produced no records');
    fs.copyFileSync(tmpPois, path.join(dir, 'pois.jsonl.gz.tmp'));
    fs.renameSync(path.join(dir, 'pois.jsonl.gz.tmp'), path.join(dir, 'pois.jsonl.gz'));
    const statsPath = path.join(dir, 'stats.json');
    const stats = JSON.parse(fs.readFileSync(statsPath, 'utf8'));
    Object.assign(stats, { poiSource: tmpStats.source, poiSourceSha256: tmpStats.sourceSha256, poiExtractedAt: new Date().toISOString(), poiCounts: tmpStats.counts });
    fs.writeFileSync(statsPath, JSON.stringify(stats, null, 2) + '\n');
    const built = run('poi-pack', 'node', ['scripts/geofabrik/build-poi-pack.mjs', out]);
    const row = readIndex().regions.find((r) => r.id === out);
    if (!hasNewCategories(row)) throw new Error('rebuilt pack lacks school/mall/park/RV/camp/repair categories');
    t.build = built.seconds; done++;
    log({ region: out, status: 'refreshed', seconds: t, pois: row.poiCount, categories: row.poiCategories, poiSourceSha256: row.poiSha256 });
    console.log(`${out}: ${row.poiCount} POIs ${JSON.stringify(row.poiCategories)} · ${JSON.stringify(t)}`);
  } catch (error) {
    log({ region: out, status: 'failed', error: String(error.message).slice(0, 500) });
    console.error(`${out}: ${error.message}`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    if (!flags.has('--keep-pbf')) fs.rmSync(pbf, { force: true });
  }
}
console.log(JSON.stringify({ refreshed: done, requested: ids.length }));
