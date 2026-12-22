#!/usr/bin/env node
/**
 * Refresh POI packs for installed FULL regional shards (not backbone) with the current
 * extractor taxonomy (including RV parks, campsites, auto repair).
 *
 * For each region: fetch Geofabrik PBF (MD5-checked) -> POI-only extract to temp dir ->
 * replace data/geofabrik/<id>/pois.jsonl.gz, record poiSource separately from the graph
 * source -> rebuild public/routing/<id>.poi.bin. Graph and address packs untouched.
 * DB reseeds automatically: the import receipt key includes the POI SHA, so the next
 * ensureDatabase() run replaces that region's poi_places rows.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ids = process.argv.slice(2).filter((a) => /^[a-z0-9-]+$/.test(a));
if (!ids.length) { console.error('Usage: node scripts/geofabrik/refresh-full-poi.mjs <region-id>...'); process.exit(2); }

function run(label, cmd, cmdArgs, env = {}) {
  const r = spawnSync(cmd, cmdArgs, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`${label} failed: ${(r.stderr?.toString() || r.stdout?.toString() || '').split('\n').filter(Boolean).slice(-4).join(' | ')}`);
}

for (const id of ids) {
  console.log(`== ${id}`);
  const pbf = path.join(ROOT, 'data/geofabrik', `${id}.osm.pbf`);
  const dir = path.join(ROOT, 'data/geofabrik', id);
  if (!fs.existsSync(path.join(dir, 'stats.json'))) throw new Error(`${id}: no retained extract directory`);
  run('fetch', 'node', ['scripts/geofabrik/fetch.mjs', id]);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'watchnav-poi-'));
  try {
    const tmpOut = path.join(tmpRoot, id);
    run('poi-extract', 'node', ['--max-old-space-size=3072', 'scripts/geofabrik/extract.mjs', pbf, tmpOut], { WATCHNAV_POI_ONLY: '1' });
    const tmpStats = JSON.parse(fs.readFileSync(path.join(tmpOut, 'stats.json'), 'utf8'));
    const tmpPois = path.join(tmpOut, 'pois.jsonl.gz');
    if (!fs.existsSync(tmpPois) || fs.statSync(tmpPois).size < 20) throw new Error('POI-only extract produced no records');
    fs.copyFileSync(tmpPois, path.join(dir, 'pois.jsonl.gz.tmp'));
    fs.renameSync(path.join(dir, 'pois.jsonl.gz.tmp'), path.join(dir, 'pois.jsonl.gz'));
    const statsPath = path.join(dir, 'stats.json');
    const stats = JSON.parse(fs.readFileSync(statsPath, 'utf8'));
    Object.assign(stats, { poiSource: tmpStats.source, poiSourceSha256: tmpStats.sourceSha256, poiExtractedAt: new Date().toISOString(), poiCounts: tmpStats.counts });
    fs.writeFileSync(statsPath, JSON.stringify(stats, null, 2) + '\n');
    run('poi-pack', 'node', ['scripts/geofabrik/build-poi-pack.mjs', id]);
    const row = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/routing/index.json'), 'utf8')).regions.find((r) => r.id === id);
    for (const k of ['rvpark', 'campsite', 'autorepair']) {
      if (!row?.poiCategories || !(k in row.poiCategories)) throw new Error(`rebuilt pack lacks ${k} category`);
    }
    console.log(`${id}: ${row.poiCount} POIs ${JSON.stringify(row.poiCategories)}`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(pbf, { force: true });
  }
}
