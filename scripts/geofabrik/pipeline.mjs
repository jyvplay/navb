#!/usr/bin/env node
/**
 * Resumable end-to-end Geofabrik pipeline: fetch (MD5-verified) → extract (node PBF decoder) → build WNG3 graph
 * (SHA-256 indexed in public/routing/index.json) → seed PostgreSQL (osm_ways / addresses / highway_milestones).
 *
 *   node scripts/geofabrik/pipeline.mjs delaware vermont            # specific regions
 *   node scripts/geofabrik/pipeline.mjs --default-order              # the built-in small→large order
 *   node scripts/geofabrik/pipeline.mjs --default-order --no-seed    # skip PostgreSQL
 *
 * Regions are processed strictly sequentially to keep peak RAM bounded (one state-sized PBF in memory at a time).
 * A region whose graph is already installed (index.json installed:true, file present, SHA-256 match) is skipped
 * unless --force is given. Raw PBFs are deleted after a successful build (--keep-pbf retains them).
 * Progress is appended to data/geofabrik/pipeline-log.jsonl so a later turn can see exactly what finished.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withIndexLock } from '../lib/index-lock.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
let regions = args.filter((a) => !a.startsWith('--'));

/** Smallest extracts first so every minute of pipeline time yields an installed shard. Sizes: Geofabrik HEAD, Dec 2026. */
const DEFAULT_ORDER = [
  // All 26 states + DC east of the Mississippi first (small → large), then the rest of the US.
  'district-of-columbia', 'delaware', 'rhode-island', 'vermont', 'new-hampshire', 'west-virginia', 'maine',
  'mississippi', 'connecticut', 'massachusetts', 'maryland', 'new-jersey', 'south-carolina', 'kentucky', 'alabama',
  'indiana', 'tennessee', 'wisconsin', 'virginia', 'michigan', 'north-carolina', 'ohio', 'georgia', 'pennsylvania',
  'illinois', 'new-york', 'florida',
  'nebraska', 'south-dakota', 'north-dakota', 'wyoming', 'utah', 'arkansas', 'iowa', 'colorado', 'minnesota',
  'kansas', 'oklahoma', 'louisiana', 'missouri', 'montana', 'idaho', 'nevada', 'new-mexico', 'arizona', 'oregon',
  'washington', 'texas', 'california', 'alaska', 'hawaii',
];
if (flags.has('--default-order')) regions = DEFAULT_ORDER.concat(regions.filter((r) => !DEFAULT_ORDER.includes(r)));
if (regions.length === 0) {
  console.error('Usage: node scripts/geofabrik/pipeline.mjs <region...> | --default-order [--no-seed] [--force] [--keep-pbf]');
  process.exit(2);
}

const logFile = path.join(ROOT, 'data/geofabrik/pipeline-log.jsonl');
const log = (entry) => fs.appendFileSync(logFile, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function installed(id) {
  const indexPath = path.join(ROOT, 'public/routing/index.json');
  if (!fs.existsSync(indexPath)) return false;
  const row = JSON.parse(fs.readFileSync(indexPath, 'utf8')).regions.find((r) => r.id === id);
  if (!row || !row.installed) return false;
  const file = path.join(ROOT, 'public/routing', row.file);
  return fs.existsSync(file) && sha256(file) === row.sha256;
}

function run(label, cmd, cmdArgs, env = {}) {
  const started = Date.now();
  const res = spawnSync(cmd, cmdArgs, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env }, maxBuffer: 1 << 26 });
  const seconds = +((Date.now() - started) / 1000).toFixed(1);
  const tail = (res.stdout?.toString() ?? '').split('\n').filter(Boolean).slice(-3).join(' | ');
  if (res.status !== 0) {
    const err = (res.stderr?.toString() ?? '').split('\n').filter(Boolean).slice(-6).join(' | ');
    throw new Error(`${label} failed (${seconds}s): ${err || tail}`);
  }
  console.log(`  ${label}: ok in ${seconds}s ${tail ? '— ' + tail.slice(0, 160) : ''}`);
  return seconds;
}

const PREFETCH = Number((args.find((a) => a.startsWith('--prefetch=')) || '--prefetch=3').split('=')[1]) || 3;
function fetchAsync(id) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn('node', ['scripts/geofabrik/fetch.mjs', id], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ ok: code === 0, seconds: +((Date.now() - started) / 1000).toFixed(1), out: out.trim().split('\n').slice(-2).join(' | ') }));
  });
}

const todo = regions.filter((id) => /^[a-z-]+$/.test(id) && (flags.has('--force') || !installed(id)));
for (const id of regions) if (!todo.includes(id)) console.log(`== ${id}: already installed (SHA-256 verified) — skipped`);
const pending = new Map();
const launch = (i) => { if (i < todo.length && !pending.has(todo[i])) pending.set(todo[i], fetchAsync(todo[i])); };
for (let i = 0; i < todo.length; i++) {
  for (let j = i; j < i + PREFETCH; j++) launch(j);
  const id = todo[i];
  console.log(`\n== ${id}`);
  const pbf = path.join(ROOT, 'data/geofabrik', `${id}.osm.pbf`);
  const out = path.join(ROOT, 'data/geofabrik', id);
  const t = {};
  try {
    const f = await pending.get(id);
    pending.delete(id);
    if (!f.ok) throw new Error(`fetch failed (${f.seconds}s): ${f.out}`);
    t.fetch = f.seconds;
    console.log(`  fetch: ok in ${f.seconds}s — ${f.out.slice(0, 160)}`);
    t.extract = run('extract', 'node', ['--max-old-space-size=3072', 'scripts/geofabrik/extract.mjs', pbf, out]);
    if (!flags.has('--no-scenes')) {
      try { t.scenes = run('scenes', 'node', ['--max-old-space-size=3072', 'scripts/geofabrik/build-scenes.mjs', id]); }
      catch (e) { console.error(`  scenes (non-fatal): ${String(e.message).slice(0, 200)}`); }
    }
    if (!flags.has('--keep-pbf') && fs.existsSync(pbf)) fs.unlinkSync(pbf); // free disk before the build
    t.build = run('build-graph', 'node', ['--max-old-space-size=3072', 'scripts/geofabrik/build-graph.mjs', id]);
    const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/geofabrik/regions.json'), 'utf8')).regions.find(r => r.id === id);
    if (!meta) throw new Error(`Unknown Geofabrik source ${id}`);
    withIndexLock(path.join(ROOT, 'public/routing/index.json'), index => {
      const row = index.regions.find(r => r.id === id);
      if (!row) throw new Error('Built graph is absent from routing index');
      Object.assign(row, {
        country: meta.country,
        scope: meta.country === 'US' ? 'state' : 'region',
        regionName: meta.name,
        sourceUrl: `https://download.geofabrik.de/${meta.path}.html`,
      });
    });
    if (!flags.has('--no-seed')) t.seed = run('seed', 'npx', ['tsx', 'scripts/seed-local-roads.ts', id]);
    if (!flags.has('--no-addr-pack')) t.addrPack = run('address-pack', 'node', ['scripts/geofabrik/build-address-pack.mjs', id]);
    const stats = JSON.parse(fs.readFileSync(path.join(out, 'stats.json'), 'utf8'));
    const row = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/routing/index.json'), 'utf8')).regions.find((r) => r.id === id);
    log({ region: id, status: 'installed', seconds: t, ways: stats.counts.ways_kept, addresses: stats.counts.address_nodes,
      restrictions: stats.counts.relations_restriction, graphBytes: row?.bytes, version: row?.version, sha256: row?.sha256 });
  } catch (err) {
    console.error(`  ${id}: ${err.message}`);
    log({ region: id, status: 'failed', error: String(err.message).slice(0, 400) });
  }
}
