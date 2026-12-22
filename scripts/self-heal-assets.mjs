#!/usr/bin/env node
/**
 * Self-healing offline map restorer.
 *
 * Why: on this hosting platform, index JSON catalogs survive workspace restores, but large binary payloads
 * (.bin / .deflate / .png / .jpgs) have repeatedly gone missing between sessions (see docs/PERSISTENCE_VERIFIED.md
 * and scripts/rebuild-core-maps.mjs). Each catalog row stores the exact file name, byte length and SHA-256,
 * so missing payloads can be rebuilt from their authoritative public sources and re-verified.
 *
 * The step order runs cheapest and most valuable first. Every step is skipped when its payloads are present:
 *   1. Terrarium DEM seed tiles (AWS elevation-tiles-prod)            scripts/restore-terrain-seeds.mjs
 *   2. Golden USGS/USDA NAIP aerial windows (The National Map)       scripts/restore-golden-aerial.mjs
 *   3. Census TIGER PRISECROADS, all 52 US state/DC/PR files          scripts/tiger/build-prisec-graph.ts
 *   4. TIGER/Line metro county street files (catalogued counties)     scripts/bundle-tiger-direct.ts
 *   5. Directed Geofabrik OSM graphs for WATCHNAV_RESTORE_REGIONS     scripts/geofabrik/pipeline.mjs
 *   6. Optional city main-street sectors (Overpass, slow)             scripts/rebuild-hosted-mainstreets.mjs
 *   7. Reconcile installed flags by length + SHA-256                  scripts/reconcile-assets.mjs
 *   8. Re-seed PostgreSQL from verified files, then re-measure        scripts/rehydrate-db.ts, ledger-snapshot.mjs
 *
 *   node scripts/self-heal-assets.mjs            # run once (normally spawned by src/instrumentation.ts)
 *   node scripts/self-heal-assets.mjs --dry-run  # report what is missing, change nothing
 *
 * Environment (all optional):
 *   WATCHNAV_AUTO_RESTORE=0                 disable the automatic spawn from instrumentation
 *   WATCHNAV_RESTORE_REGIONS=a,b,c          Geofabrik region ids to keep installed (default: small core set + colorado)
 *   WATCHNAV_RESTORE_CITY_LIMIT=N           also rebuild up to N city main-street sectors (default 0: the server
 *                                           compiles missing city cells on demand through /api/map-asset)
 *
 * A single-instance lock (data/.self-heal.lock) prevents overlapping restores. Progress is appended to
 * data/self-heal-log.jsonl. Nothing here invents geometry: a step that fails leaves its rows installed:false.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const DRY = process.argv.includes('--dry-run');
const LOCK = path.join(ROOT, 'data/.self-heal.lock');
const LOG = path.join(ROOT, 'data/self-heal-log.jsonl');
const DEFAULT_REGIONS = 'district-of-columbia,delaware,rhode-island,vermont,new-hampshire,colorado';

fs.mkdirSync(path.dirname(LOG), { recursive: true });
const log = (entry) => {
  const row = { at: new Date().toISOString(), ...entry };
  if (!DRY) fs.appendFileSync(LOG, JSON.stringify(row) + '\n');
  console.log('[self-heal]', JSON.stringify(row));
};

function acquireLock() {
  try {
    const st = fs.statSync(LOCK);
    const pid = Number(fs.readFileSync(LOCK, 'utf8'));
    if (Date.now() - st.mtimeMs < 6 * 3600e3 && Number.isInteger(pid) && pid > 0) {
      try { process.kill(pid, 0); return false; } catch { /* stale lock: owner is gone */ }
    }
  } catch { /* no lock */ }
  fs.writeFileSync(LOCK, String(process.pid));
  process.on('exit', () => { try { if (fs.readFileSync(LOCK, 'utf8') === String(process.pid)) fs.unlinkSync(LOCK); } catch { /* already gone */ } });
  return true;
}

const readJson = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8')); } catch { return null; } };
const hosted = (publicPath) => Boolean(publicPath) && fs.existsSync(path.join(ROOT, 'public', String(publicPath).replace(/^\/+/, '')));
const scriptExists = (rel) => fs.existsSync(path.join(ROOT, rel));
const tsx = path.join(ROOT, 'node_modules/tsx/dist/cli.mjs');

function step(name, missing, script, args = [], timeoutMin = 30, viaTsx = false) {
  if (!missing) { log({ step: name, status: 'present' }); return true; }
  if (!scriptExists(script)) { log({ step: name, status: 'skipped', reason: `missing ${script}` }); return false; }
  if (DRY) { log({ step: name, status: 'would-run', missing }); return true; }
  const t0 = Date.now();
  const cmd = process.execPath;
  const argv = viaTsx ? [tsx, script, ...args] : [script, ...args];
  const r = spawnSync(cmd, argv, {
    cwd: ROOT,
    stdio: 'inherit',
    timeout: timeoutMin * 60e3,
    env: { ...process.env, WATCHNAV_SKIP_DB_SEED: '1' },
  });
  const ok = r.status === 0;
  log({ step: name, status: ok ? 'ok' : 'failed', exit: r.status, signal: r.signal ?? null, missing, seconds: Math.round((Date.now() - t0) / 1000) });
  return ok;
}

if (!DRY && !acquireLock()) {
  console.log('[self-heal] another restore is already running; exiting');
  process.exit(0);
}

const started = Date.now();
let changed = false;

const terrain = readJson('public/terrain/index.json');
const terrainMissing = (terrain?.tiles ?? []).filter((t) => !hosted(t.path)).length;
if (step('terrain-dem-seeds', terrainMissing, 'scripts/restore-terrain-seeds.mjs', [], 10) && terrainMissing) changed = true;

const demo = readJson('public/demo-tiles/index.json');
const aerialMissing = (Array.isArray(demo) ? demo : []).filter((t) => !hosted(t.url)).length;
if (step('golden-aerial', aerialMissing, 'scripts/restore-golden-aerial.mjs', [], 10) && aerialMissing) changed = true;

const prisec = readJson('public/prisec/index.json');
const prisecMissing = (prisec?.states ?? []).filter((s) => !hosted(s.file)).length;
if (step('census-prisec-52', prisecMissing, 'scripts/tiger/build-prisec-graph.ts', [], 40, true) && prisecMissing) changed = true;

const tiger = readJson('public/tiger/index.json');
// Only rows this deployment verified as hosted (installed:true after reconcile) whose payload has since vanished.
// Historical referenceInstalled flags describe the national upstream audit, not this host, and are ignored here.
const tigerMissing = (tiger?.counties ?? []).filter((c) => c.installed === true && c.file && !hosted(c.file)).length;
if (step('tiger-metro-counties', tigerMissing, 'scripts/bundle-tiger-direct.ts', ['--budget-mb=220', '--max=260'], 90, true) && tigerMissing) changed = true;

const routing = readJson('public/routing/index.json');
const wanted = (process.env.WATCHNAV_RESTORE_REGIONS ?? DEFAULT_REGIONS).split(',').map((s) => s.trim()).filter(Boolean);
const regionMissing = wanted.filter((id) => {
  const row = routing?.regions?.find((r) => r.id === id);
  return !row || !row.file || !hosted(`/routing/${row.file}`);
});
if (step('geofabrik-directed-graphs', regionMissing.length, 'scripts/geofabrik/pipeline.mjs', [...regionMissing, '--no-seed'], 180) && regionMissing.length) changed = true;

const cityLimit = Math.max(0, Number(process.env.WATCHNAV_RESTORE_CITY_LIMIT ?? 0) || 0);
if (cityLimit > 0) {
  if (step('city-main-streets', cityLimit, 'scripts/rebuild-hosted-mainstreets.mjs', [String(cityLimit)], 120, true)) changed = true;
}

if (changed && !DRY) {
  step('reconcile-installed-flags', 1, 'scripts/reconcile-assets.mjs', [], 15);
  step('rehydrate-postgresql', 1, 'scripts/rehydrate-db.ts', [], 90, true);
  step('coverage-snapshot', 1, 'scripts/ledger-snapshot.mjs', [], 20);
}

log({ step: 'done', changed, dryRun: DRY, seconds: Math.round((Date.now() - started) / 1000) });
