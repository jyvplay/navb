#!/usr/bin/env node
/**
 * Restore/refresh every core offline map binary from authoritative sources, then
 * re-verify and republish the coverage snapshot the app reads offline.
 *
 *   node scripts/rebuild-core-maps.mjs              # core set (resumable; skips SHA-verified files)
 *   node scripts/rebuild-core-maps.mjs --tiger-all  # also every cataloged TIGER county (~280 MB)
 *
 * Why: binary .deflate assets have not survived workspace restores between
 * sessions on this platform, while index JSON catalogs did. Indexes keep the
 * expected SHA-256 of every file, so rebuilt bytes are checked against them.
 * Sources: Geofabrik OSM PBF (ODbL, MD5-verified) and US Census TIGER/Line 2024 (public domain).
 */
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

const CORE_REGIONS = ['district-of-columbia', 'delaware', 'rhode-island', 'vermont', 'new-hampshire'];
const args = new Set(process.argv.slice(2));
const run = (label, cmd, cmdArgs) => {
  console.log(`\n== ${label}`);
  const r = spawnSync(cmd, cmdArgs, { stdio: 'inherit' });
  if (r.status !== 0) console.error(`${label}: exited ${r.status} (continuing; rerun to resume)`);
};

// 1. Routable Geofabrik shards + address packs (pipeline skips SHA-verified installs).
run('geofabrik core regions', 'node', ['scripts/geofabrik/pipeline.mjs', ...CORE_REGIONS, '--no-seed', '--prefetch=1']);

// 2. TIGER metro county linework: every county < 600 KB by default, or all with --tiger-all.
const tiger = JSON.parse(fs.readFileSync('public/tiger/index.json', 'utf8'));
const fips = (tiger.counties ?? [])
  .filter((c) => args.has('--tiger-all') || c.bytes < 600_000)
  .filter((c) => !fs.existsSync(`public${c.file}`))
  .map((c) => c.fips);
if (fips.length) run(`tiger counties (${fips.length})`, 'node', ['scripts/tiger/build-metros.mjs', ...fips]);

// 3. Re-verify hashes, flip installed flags, publish public/coverage.json.
run('verify + availability flags', 'node', ['scripts/sync-asset-availability.mjs']);
run('coverage snapshot', 'node', ['scripts/ledger-snapshot.mjs']);
