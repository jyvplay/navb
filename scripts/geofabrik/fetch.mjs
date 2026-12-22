#!/usr/bin/env node
/**
 * Geofabrik PBF fetcher with checksum verification.
 *
 *   node scripts/geofabrik/fetch.mjs colorado            # one region from regions.json
 *   node scripts/geofabrik/fetch.mjs --all               # every region listed in regions.json
 *
 * Source: https://download.geofabrik.de (ODbL © OpenStreetMap contributors). Each file is downloaded to
 * data/geofabrik/<id>.osm.pbf (git-ignored, NOT shipped to the browser), its MD5 is compared with Geofabrik's
 * published `.md5` sidecar, and an existing file is reused only when its MD5 still matches (no silent stale data).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT_DIR = path.join(ROOT, 'data/geofabrik');
const regions = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/geofabrik/regions.json'), 'utf8')).regions;
const base = 'https://download.geofabrik.de';
/** US states whose centroid/majority land mass is east of the Mississippi River, plus DC. */
const EAST_OF_MISSISSIPPI = new Set([
  'alabama', 'connecticut', 'delaware', 'district-of-columbia', 'florida', 'georgia',
  'illinois', 'indiana', 'kentucky', 'maine', 'maryland', 'massachusetts', 'michigan',
  'mississippi', 'new-hampshire', 'new-jersey', 'new-york', 'north-carolina', 'ohio',
  'pennsylvania', 'rhode-island', 'south-carolina', 'tennessee', 'vermont', 'virginia',
  'west-virginia', 'wisconsin',
]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchWithRetry(url, timeoutMs) {
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (response.ok) return response;
      lastError = new Error(`HTTP ${response.status}`);
      if (response.status < 500 && response.status !== 429) throw lastError;
    } catch (error) {
      lastError = error;
    }
    if (attempt < 3) await sleep(750 * (2 ** attempt));
  }
  throw lastError ?? new Error('Network request failed.');
}

async function md5Local(file) {
  const hash = crypto.createHash('md5');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function remoteMd5(url) {
  const res = await fetchWithRetry(`${url}.md5`, 60_000);
  return (await res.text()).trim().split(/\s+/)[0].toLowerCase();
}

async function fetchRegion(region) {
  const url = `${base}/${region.path}-latest.osm.pbf`;
  const dest = path.join(OUT_DIR, `${region.id}.osm.pbf`);
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const expected = await remoteMd5(url);
  if (fs.existsSync(dest) && (await md5Local(dest)) === expected) {
    console.log(`${region.id}: cached PBF matches published MD5 ${expected}`);
    return dest;
  }
  const tmp = `${dest}.part`;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      fs.rmSync(tmp, { force: true });
      console.log(`${region.id}: downloading ${url}${attempt ? ` (retry ${attempt}/3)` : ''}`);
      const res = await fetchWithRetry(url, 900_000);
      if (!res.body) throw new Error(`${region.id}: response has no body`);
      await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
      const actual = await md5Local(tmp);
      if (actual !== expected) throw new Error(`${region.id}: MD5 mismatch (expected ${expected}, got ${actual})`);
      fs.renameSync(tmp, dest);
      const bytes = fs.statSync(dest).size;
      console.log(`${region.id}: verified ${(bytes / 1048576).toFixed(1)} MiB, MD5 ${actual}`);
      return dest;
    } catch (error) {
      fs.rmSync(tmp, { force: true });
      if (attempt === 3) throw error;
      console.warn(`${region.id}: download attempt failed: ${error instanceof Error ? error.message : error}`);
      await sleep(1000 * (2 ** attempt));
    }
  }
  throw new Error(`${region.id}: download failed after retries`);
}

const args = process.argv.slice(2);
const byId = new Map(regions.map((region) => [region.id, region]));
if (args.includes('--list')) {
  for (const region of regions) console.log(`${region.id}\t${region.country}\t${region.name}${EAST_OF_MISSISSIPPI.has(region.id) ? '\teast-of-mississippi' : ''}`);
  process.exit(0);
}
const explicitIds = args.filter((arg) => !arg.startsWith('--'));
const unknownIds = explicitIds.filter((id) => !byId.has(id));
if (unknownIds.length) {
  console.error(`Unknown region id(s): ${unknownIds.join(', ')}`);
  process.exit(2);
}
const wantEast = args.includes('--east-of-mississippi');
const targets = args.includes('--all')
  ? regions
  : wantEast
    ? regions.filter((region) => EAST_OF_MISSISSIPPI.has(region.id) || explicitIds.includes(region.id))
    : regions.filter((region) => explicitIds.includes(region.id));
if (!targets.length) {
  console.error('Usage: node scripts/geofabrik/fetch.mjs --list | --east-of-mississippi --plan | <explicit-region-id> [...ids] | --plan <ids> | --all --confirm-all');
  process.exit(2);
}
if ((args.includes('--all') || (wantEast && !args.includes('--plan'))) && !args.includes('--confirm-all') && !args.includes('--plan')) {
  console.error(`Refusing an unbounded ${targets.length}-extract download. Use --plan --east-of-mississippi to inspect sizes, or explicitly pass --confirm-all.`);
  process.exit(2);
}
if (args.includes('--plan')) {
  let total = 0;
  for (const region of targets) {
    const url = `${base}/${region.path}-latest.osm.pbf`;
    const [md5Result, head] = await Promise.all([
      remoteMd5(url).catch((error) => `ERROR: ${error.message}`),
      fetch(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(45_000) }).catch((error) => ({ ok: false, headers: new Headers(), status: 0, error })),
    ]);
    const bytes = typeof head.headers?.get === 'function' ? Number(head.headers.get('content-length')) : 0;
    if (Number.isFinite(bytes)) total += bytes;
    console.log(JSON.stringify({ id: region.id, status: head.status, bytes: Number.isFinite(bytes) ? bytes : null,
      md5: typeof md5Result === 'string' ? md5Result : md5Result, url }));
  }
  console.log(JSON.stringify({ regions: targets.length, totalBytes: total, totalGiB: +(total / 1073741824).toFixed(2), downloaded: false }));
} else {
  for (const region of targets) await fetchRegion(region);
}
