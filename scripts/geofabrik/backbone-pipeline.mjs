#!/usr/bin/env node
/**
 * Resumable highway-backbone + POI pipeline, one Geofabrik region at a time (never a continental import in memory).
 *
 *   node scripts/geofabrik/backbone-pipeline.mjs [--prefetch=4] [--keep-pbf] <region-id> ...
 *
 * Per region: fetch (MD5-verified) → extract (WATCHNAV_BACKBONE=1: motorway..secondary, ref'd tertiary, POIs)
 * → build WNG5 graph `<id>-hwy` (original OSM way ids, names, refs, one-ways, simple turn restrictions)
 * → build WNP1 POI pack → mark the index row scope:'backbone'. Raw PBF and large intermediates are deleted afterward.
 * A region whose graph and POI pack hash-match the index is skipped. Progress: data/geofabrik/backbone-log.jsonl.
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
const ids = args.filter((a) => !a.startsWith('--'));
const prefetch = Number((args.find((a) => a.startsWith('--prefetch=')) || '--prefetch=3').split('=')[1]) || 3;
const catalog = new Map(JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/geofabrik/regions.json'), 'utf8')).regions.map((r) => [r.id, r]));
const logFile = path.join(ROOT, 'data/geofabrik/backbone-log.jsonl');
const log = (entry) => fs.appendFileSync(logFile, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
for (const id of ids) if (!catalog.has(id)) throw new Error(`Unknown Geofabrik region ${id}`);
if (!ids.length) { console.error('Usage: node scripts/geofabrik/backbone-pipeline.mjs [--prefetch=N] <region-id>...'); process.exit(2); }

function installed(out) {
  const idx = path.join(ROOT, 'public/routing/index.json');
  const row = fs.existsSync(idx) && JSON.parse(fs.readFileSync(idx, 'utf8')).regions.find((r) => r.id === out);
  if (!row || row.scope !== 'backbone') return false;
  const ok = (f, h) => f && fs.existsSync(path.join(ROOT, 'public/routing', f)) && sha(path.join(ROOT, 'public/routing', f)) === h;
  return ok(row.file, row.sha256) && (!row.poiFile || ok(row.poiFile, row.poiSha256));
}
function run(label, cmd, cmdArgs, env = {}) {
  const t0 = Date.now();
  const r = spawnSync(cmd, cmdArgs, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
  const seconds = +((Date.now() - t0) / 1000).toFixed(1);
  if (r.status !== 0) throw new Error(`${label} failed (${seconds}s): ${(r.stderr?.toString() || r.stdout?.toString() || '').split('\n').filter(Boolean).slice(-4).join(' | ')}`);
  return { seconds, out: r.stdout.toString() };
}
const fetchAsync = (id) => new Promise((resolve) => {
  const t0 = Date.now();
  const child = spawn('node', ['scripts/geofabrik/fetch.mjs', id], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  child.on('close', (code) => resolve({ ok: code === 0, seconds: +((Date.now() - t0) / 1000).toFixed(1), out: out.trim().split('\n').slice(-1)[0] }));
});

const todo = ids.filter((id) => (flags.has('--force') || !installed(`${id}-hwy`)));
const pending = new Map();
const launch = (i) => { if (i < todo.length && !pending.has(todo[i])) pending.set(todo[i], fetchAsync(todo[i])); };
for (let i = 0; i < todo.length; i++) {
  for (let j = i; j < i + prefetch; j++) launch(j);
  const id = todo[i], out = `${id}-hwy`, meta = catalog.get(id);
  const pbf = path.join(ROOT, 'data/geofabrik', `${id}.osm.pbf`), dir = path.join(ROOT, 'data/geofabrik', out);
  const t = {};
  try {
    const f = await pending.get(id); pending.delete(id);
    if (!f.ok) throw new Error(`fetch failed: ${f.out}`);
    t.fetch = f.seconds;
    t.extract = run('extract', 'node', ['--max-old-space-size=3072', 'scripts/geofabrik/extract.mjs', pbf, dir], { WATCHNAV_BACKBONE: '1' }).seconds;
    if (!flags.has('--keep-pbf')) fs.rmSync(pbf, { force: true });
    t.graph = run('build-graph', 'node', ['--max-old-space-size=3072', 'scripts/geofabrik/build-graph.mjs', out]).seconds;
    const poi = run('poi-pack', 'node', ['scripts/geofabrik/build-poi-pack.mjs', out]);
    withIndexLock(path.join(ROOT, 'public/routing/index.json'), (index) => {
      const row = index.regions.find((r) => r.id === out);
      if (!row) throw new Error('graph row missing');
      Object.assign(row, { scope: 'backbone', tier: 'highway-backbone', parentRegion: id, country: meta.country, regionName: meta.name,
        sourceUrl: `https://download.geofabrik.de/${meta.path}.html` });
    });
    for (const f of ['ways.jsonl.gz', 'restrictions.jsonl.gz', 'addresses.jsonl.gz']) fs.rmSync(path.join(dir, f), { force: true });
    const row = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/routing/index.json'), 'utf8')).regions.find((r) => r.id === out);
    log({ region: out, status: 'installed', seconds: t, ways: row.ways, edges: row.edges, graphBytes: row.bytes, pois: row.poiCount ?? 0, poiBytes: row.poiBytes ?? 0, poiSummary: poi.out.trim().split('\n').pop() });
    console.log(`${out}: ${row.ways} ways · ${(row.bytes / 1048576).toFixed(2)} MiB · ${row.poiCount ?? 0} POIs · ${JSON.stringify(t)}`);
  } catch (error) {
    fs.rmSync(pbf, { force: true });
    log({ region: out, status: 'failed', error: String(error.message).slice(0, 500) });
    console.error(`${out}: ${error.message}`);
  }
}
