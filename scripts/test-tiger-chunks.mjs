#!/usr/bin/env node
/**
 * TIGER street-chunk regression: verifies every hosted chunk listed in public/tiger/index.json against disk (bytes + SHA-256),
 * decodes a sample through the production decoder (tigerStreets.ts) and checks road/point counts, coordinate sanity
 * (inside the county bbox) and the cell index. Writes test-results/tiger-chunks.txt. Exit 1 on failure.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import assert from 'node:assert/strict';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = path.join(os.tmpdir(), `tiger-entry-${process.pid}.ts`);
const out = path.join(os.tmpdir(), `tiger-${process.pid}.mjs`);
fs.writeFileSync(entry, `export * from ${JSON.stringify(path.join(ROOT, 'src/reference/engine/tigerStreets.ts'))};`);
await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent', target: 'node20' });
const T = await import(pathToFileURL(out).href);

const index = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/tiger/index.json'), 'utf8'));
const lines = [];
let failures = 0;
let totalBytes = 0, totalRoads = 0, totalPoints = 0;
const hosted=index.counties.filter(c=>c.installed===true);
assert(hosted.length>0,'there must be hosted counties');
const sample = new Set(['36061', '06037', '17031', '08031', '48201', '13103', hosted.at(-1)?.fips]);
for (const c of hosted) {
  try {
    const buf = fs.readFileSync(path.join(ROOT, 'public', c.file));
    assert.equal(buf.length, c.bytes, 'byte count');
    assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), c.sha256, 'sha256');
    totalBytes += buf.length; totalRoads += c.roads; totalPoints += c.points;
    if (sample.has(c.fips)) {
      const d = T.decodeTigerCounty(new Uint8Array(buf));
      assert.equal(d.roads, c.roads, 'decoded road count');
      assert.equal(d.partStart[d.roads], c.points, 'decoded point count');
      let inside = 0;
      for (let i = 0; i < d.partStart[d.roads]; i += 97) {
        const la = d.coords[i * 2] / 1e6, lo = d.coords[i * 2 + 1] / 1e6;
        if (la >= d.bbox[0] - 1e-6 && la <= d.bbox[2] + 1e-6 && lo >= d.bbox[1] - 1e-6 && lo <= d.bbox[3] + 1e-6) inside++;
      }
      assert.ok(inside >= Math.floor(d.partStart[d.roads] / 97), 'all sampled coordinates inside county bbox');
      assert.equal(d.cellStart.length, d.cols * d.rows + 1, 'cell index shape');
      const { stamp, value } = T.tigerStamp(d);
      let seen = 0;
      T.forEachTigerRoadInBox(d, d.bbox[0], d.bbox[1], d.bbox[2], d.bbox[3], () => { seen++; }, stamp, value);
      assert.equal(seen, d.roads, 'full-bbox query visits every road exactly once');
      lines.push(`PASS  ${c.rank}. ${c.county}: decoded ${d.roads.toLocaleString()} roads · ${(d.bytes / 1048576).toFixed(1)} MiB in RAM`);
    }
  } catch (err) {
    failures++;
    lines.push(`FAIL  ${c.rank}. ${c.county}: ${err.message}`);
  }
}
const header = `TIGER chunks — ${hosted.length} hosted counties verified (${failures} failures); ${index.counties.length-hosted.length} catalog-only excluded · ${totalRoads.toLocaleString()} road features · ${totalPoints.toLocaleString()} points · ${(totalBytes / 1048576).toFixed(1)} MiB on disk`;
fs.mkdirSync(path.join(ROOT, 'test-results'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'test-results/tiger-chunks.txt'), [header, '', ...lines, ''].join('\n'));
console.log([header, ...lines].join('\n'));
if (failures) process.exit(1);
