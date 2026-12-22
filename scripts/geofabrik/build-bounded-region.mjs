#!/usr/bin/env node
/** Build one watch-sized WNG5/WNA1 region from a checksum-recorded Geofabrik extraction.
 * Run on a data worker, before deployment. Example (after extracting Colorado):
 * node scripts/geofabrik/build-bounded-region.mjs colorado colorado-front-range 39.61 -105.31 40.075 -104.84 US
 * Whole original ways intersecting a padded rectangle are kept, never synthetic edges.
 * A bounded graph is not a claim of complete access rules or coverage beyond the inner bounds.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { withIndexLock } from '../lib/index-lock.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const [parent, id, south, west, north, east, country] = process.argv.slice(2);
const bounds = [south, west, north, east].map(Number);
const [loLat, loLon, hiLat, hiLon] = bounds;
if (!/^[a-z0-9-]{2,80}$/.test(parent ?? '') || !/^[a-z0-9-]{2,80}$/.test(id ?? '') || parent === id ||
    !['US', 'CA', 'MX'].includes(country) || bounds.some(x => !Number.isFinite(x)) ||
    loLat < -85 || hiLat > 85 || loLon < -180 || hiLon > 180 || loLat >= hiLat || loLon >= hiLon ||
    hiLat - loLat > 1 || hiLon - loLon > 1) {
  throw new Error('Expected parent id south west north east country (maximum 1° per side).');
}
const source = path.join(root, 'data/geofabrik', parent);
const stats = JSON.parse(fs.readFileSync(path.join(source, 'stats.json'), 'utf8'));
if (!/^[a-f0-9]{64}$/.test(stats.sourceSha256 ?? '')) throw new Error('Parent Geofabrik source has no SHA-256 receipt');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watchnav-bounded-'));
const subset = path.join(dir, 'data/geofabrik', id);
fs.mkdirSync(subset, { recursive: true });
const pad = 0.015; // Small overlap to retain boundary junction/approach topology; not an access promise.
const clip = [Math.round((loLat-pad)*1e7), Math.round((loLon-pad)*1e7), Math.round((hiLat+pad)*1e7), Math.round((hiLon+pad)*1e7)];
const inBounds = p => p.lat >= loLat && p.lat <= hiLat && p.lon >= loLon && p.lon <= hiLon;
const ids = new Set();

// Liang–Barsky intersection in fixed-point geographic coordinates. Retain whole OSM ways, not clipped geometry.
function intersects(ax, ay, bx, by) {
  let first = 0, last = 1;
  for (const [a, b, min, max] of [[ax, bx, clip[0], clip[2]], [ay, by, clip[1], clip[3]]]) {
    const delta = b - a;
    if (delta === 0) { if (a < min || a > max) return false; continue; }
    const l = (min - a) / delta, h = (max - a) / delta;
    first = Math.max(first, Math.min(l, h));
    last = Math.min(last, Math.max(l, h));
    if (first > last) return false;
  }
  return true;
}
async function filter(file, keep) {
  const input = fs.createReadStream(path.join(source, file));
  const gunzip = zlib.createGunzip();
  const inputDone = pipeline(input, gunzip);
  inputDone.catch(() => {}); // The loop also closes on stream failure; await the original error below.
  const lines = createInterface({ input: gunzip, crlfDelay: Infinity });
  let count = 0;
  await pipeline(async function* () {
    for await (const line of lines) {
      if (line && keep(JSON.parse(line))) { count++; yield line + '\n'; }
    }
    await inputDone;
  }, zlib.createGzip(), fs.createWriteStream(path.join(subset, file)));
  return count;
}

try {
  const ways = await filter('ways.jsonl.gz', w => {
    for (let k = 2; k < w.c.length; k += 2) {
      if (intersects(w.c[k-2], w.c[k-1], w.c[k], w.c[k+1])) { ids.add(w.id); return true; }
    }
    return false;
  });
  if (!ways) throw new Error('No ways in the requested bounds');
  const restrictions = await filter('restrictions.jsonl.gz', r => r.members.some(m => m.role === 'from' && m.type === 'w' && ids.has(m.ref)));
  const addresses = await filter('addresses.jsonl.gz', inBounds);
  for (const file of ['milestones.json', 'openings.json']) {
    const entries = JSON.parse(fs.readFileSync(path.join(source, file), 'utf8'));
    fs.writeFileSync(path.join(subset, file), JSON.stringify(entries.filter(inBounds)));
  }
  fs.writeFileSync(path.join(subset, 'stats.json'), JSON.stringify({
    source: stats.source, sourceSha256: stats.sourceSha256, parentRegion: parent, bounds, country,
    counts: { ways_kept: ways, address_nodes: addresses, relations_restriction: restrictions },
  }, null, 2) + '\n');
  for (const tool of ['build-graph.mjs', 'build-address-pack.mjs']) {
    const result = spawnSync(process.execPath, [path.join(root, 'scripts/geofabrik', tool), id], {
      env:{ ...process.env, WATCHNAV_BUILD_ROOT:dir }, stdio:'inherit',
    });
    if (result.status !== 0) throw new Error(`Builder failed: ${tool}`, { cause: result.error });
  }
  const output = path.join(dir, 'public/routing');
  const row = JSON.parse(fs.readFileSync(path.join(output, 'index.json'), 'utf8')).regions.find(r => r.id === id);
  const peakEstimate = row.rawBytes*2 + row.nodes*28 + row.edges*110;
  if (peakEstimate > 24*1048576 || row.bytes > 8*1048576 || row.addrBytes > 8*1048576) {
    throw new Error(`Estimated compact routing budget exceeded (${Math.ceil(peakEstimate/1048576)} MiB); split the bounds.`);
  }
  const index = path.join(root, 'public/routing/index.json');
  const upstream = JSON.parse(fs.readFileSync(path.join(root, 'scripts/geofabrik/regions.json'), 'utf8')).regions.find(r => r.id === parent);
  withIndexLock(index, current => {
    for (const file of [row.file, row.addrFile]) {
      const target = path.join(path.dirname(index), file);
      fs.copyFileSync(path.join(output, file), target + '.part');
      fs.renameSync(target + '.part', target);
    }
    current.regions = current.regions.filter(r => r.id !== id).concat({ ...row, country, parentRegion: parent,
      scope: 'subregion', graphBbox: row.bbox, bbox: bounds, peakEstimate,
      sourceUrl: upstream ? `https://download.geofabrik.de/${upstream.path}.html` : undefined,
    }).sort((a,b) => a.id.localeCompare(b.id));
  });
  console.log(JSON.stringify({ id, parent, bounds, ways, addresses, restrictions, peakEstimate, bytes:row.bytes,
    sha256:row.sha256, addrSha256:row.addrSha256, sourceSha256:stats.sourceSha256 }, null, 2));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
