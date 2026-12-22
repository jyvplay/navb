#!/usr/bin/env node
/**
 * Split an over-sized highway-backbone graph into watch-sized parts.
 *
 *   node scripts/geofabrik/backbone-split.mjs texas california mexico
 *
 * The compact runtime refuses any graph file over 8 MiB or whose estimated decoded size passes 24 MiB, so a single
 * Texas, California or Mexico file can never be used on a watch-sized screen. Each part is extracted from the same
 * Geofabrik PBF with WATCHNAV_CLIP (whole ways that touch the rectangle), so neighbouring parts carry identical copies
 * of every crossing way: the seam table joins them with no synthetic link. The unsplit graph is removed afterwards.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withIndexLock } from '../lib/index-lock.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DATA = path.join(ROOT, 'data/geofabrik'), INDEX = path.join(ROOT, 'public/routing/index.json');
// [part suffix, south, west, north, east]
const PARTS = {
  texas: [['west', 25.7, -106.8, 36.6, -102.0], ['central', 25.7, -102.0, 36.6, -97.2], ['east', 25.7, -97.2, 36.6, -93.4]],
  california: [['1', 32.4, -124.6, 34.4, -114.0], ['2', 34.4, -124.6, 36.6, -114.0], ['3', 36.6, -124.6, 38.6, -114.0], ['4', 38.6, -124.6, 42.1, -114.0]],
  mexico: [['west', 14.3, -118.6, 33.0, -103.5], ['central', 14.3, -103.5, 33.0, -99.3], ['east', 14.3, -99.3, 33.0, -86.4]],
};
const catalog = new Map(JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/geofabrik/regions.json'), 'utf8')).regions.map((r) => [r.id, r]));
const log = (e) => fs.appendFileSync(path.join(DATA, 'backbone-log.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...e }) + '\n');
const run = (label, args, env = {}) => {
  const r = spawnSync(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`${label} failed: ${(r.stderr || r.stdout).split('\n').filter(Boolean).slice(-3).join(' | ')}`);
  return r.stdout;
};
const est = (r) => r.rawBytes * 2 + r.nodes * 28 + r.edges * 110;

for (const id of process.argv.slice(2)) {
  const parts = PARTS[id], meta = catalog.get(id);
  if (!parts || !meta) { console.error(`no split plan for ${id}`); continue; }
  const pbf = path.join(DATA, `${id}.osm.pbf`);
  try {
    run('fetch', ['scripts/geofabrik/fetch.mjs', id]);
    const built = [];
    for (const [suffix, s, w, n, e] of parts) {
      const out = `${id}-${suffix}-hwy`, dir = path.join(DATA, out);
      run('extract', ['--max-old-space-size=3072', 'scripts/geofabrik/extract.mjs', pbf, dir], { WATCHNAV_BACKBONE: '1', WATCHNAV_CLIP: [s, w, n, e].join(',') });
      run('build-graph', ['--max-old-space-size=3072', 'scripts/geofabrik/build-graph.mjs', out]);
      run('poi-pack', ['scripts/geofabrik/build-poi-pack.mjs', out]);
      withIndexLock(INDEX, (index) => {
        const row = index.regions.find((r) => r.id === out);
        if (!row) throw new Error('graph row missing');
        Object.assign(row, { scope: 'backbone', tier: 'highway-backbone', parentRegion: id, country: meta.country, regionName: `${meta.name} — ${suffix} part`,
          sourceUrl: `https://download.geofabrik.de/${meta.path}.html`, clip: [s, w, n, e] });
        built.push({ id: out, bytes: row.bytes, est: est(row) });
      });
      for (const f of ['ways.jsonl.gz', 'restrictions.jsonl.gz', 'addresses.jsonl.gz']) fs.rmSync(path.join(dir, f), { force: true });
    }
    const bad = built.filter((b) => b.bytes > 8 * 1048576 || b.est > 24 * 1048576);
    if (bad.length) throw new Error(`parts still over the compact budget: ${bad.map((b) => `${b.id} ${(b.bytes / 1048576).toFixed(1)} MiB / est ${(b.est / 1048576).toFixed(0)} MiB`).join(', ')}`);
    withIndexLock(INDEX, (index) => {
      const old = index.regions.find((r) => r.id === `${id}-hwy`);
      index.regions = index.regions.filter((r) => r.id !== `${id}-hwy`);
      for (const f of [old?.file, old?.poiFile]) if (f) fs.rmSync(path.join(path.dirname(INDEX), f), { force: true });
    });
    fs.rmSync(path.join(DATA, `${id}-hwy`), { recursive: true, force: true });
    log({ region: id, status: 'split', parts: built });
    console.log(`${id}: split into ${built.map((b) => `${b.id} ${(b.bytes / 1048576).toFixed(1)} MiB (est ${(b.est / 1048576).toFixed(0)})`).join(', ')}`);
  } catch (err) {
    log({ region: id, status: 'split-failed', error: String(err.message).slice(0, 500) });
    console.error(`${id}: ${err.message}`);
  } finally { fs.rmSync(pbf, { force: true }); fs.rmSync(`${pbf}.part`, { force: true }); }
}
