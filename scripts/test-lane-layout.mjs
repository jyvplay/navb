#!/usr/bin/env node
/**
 * Lane-layout classifier regression (aerialVisionParser.classifyLaneLayout). Pure function: no pixels, no network.
 * Encodes the product rules: 6 visual lanes in rural terrain = 2 through lanes per direction + one emergency/shoulder
 * lane per side; 6 visual lanes in a city main-street sector = 3 + 3 with no emergency shoulder.
 * Writes test-results/lane-layout.txt. Exit 1 on failure.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import assert from 'node:assert/strict';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// imageryCache/cityStore touch browser globals only lazily; stub the few names read at import time.
globalThis.window ??= { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
const entry = path.join(os.tmpdir(), `lane-entry-${process.pid}.ts`);
const out = path.join(os.tmpdir(), `lane-${process.pid}.mjs`);
fs.writeFileSync(entry, `export * from ${JSON.stringify(path.join(ROOT, 'src/reference/engine/aerialVisionParser.ts'))};`);
await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent', target: 'node20' });
const L = await import(pathToFileURL(out).href);

const cases = [
  { name: 'Rural 6 visual lanes: 2 per direction + emergency shoulder each side', input: { pavedWidthM: 12.2, interiorDividers: 1, urban: false }, expect: { driveLanesPerDirection: 2, shoulderEachSide: true, visualTotalLanes: 6, laneLayoutBasis: 'RURAL_SHOULDER_PATTERN' } },
  { name: 'Urban 6 visual lanes: 3 + 3, no emergency shoulder', input: { pavedWidthM: 10.5, interiorDividers: 2, urban: true }, expect: { driveLanesPerDirection: 3, shoulderEachSide: false, visualTotalLanes: 6, laneLayoutBasis: 'URBAN_NO_SHOULDER' } },
  { name: 'Rural narrow paved edge is a weaker prior, still shoulder', input: { pavedWidthM: 8.6, interiorDividers: 1, urban: false }, expect: { driveLanesPerDirection: 2, shoulderEachSide: true, visualTotalLanes: 6, laneLayoutBasis: 'RURAL_SHOULDER_PRIOR' } },
  { name: 'Rural 2-lane carriageway with no paved edge: no shoulder', input: { pavedWidthM: 7.2, interiorDividers: 1, urban: false }, expect: { driveLanesPerDirection: 2, shoulderEachSide: false, visualTotalLanes: 4, laneLayoutBasis: 'RURAL_SHOULDER_PATTERN' } },
  { name: 'Unknown context: width alone decides (WIDTH_ONLY)', input: { pavedWidthM: 12.2, interiorDividers: 1, urban: null }, expect: { driveLanesPerDirection: 2, shoulderEachSide: true, visualTotalLanes: 6, laneLayoutBasis: 'WIDTH_ONLY' } },
  { name: 'Rural 3 lanes each way with wide shoulders: 8 visual', input: { pavedWidthM: 18.5, interiorDividers: 2, urban: false }, expect: { driveLanesPerDirection: 3, shoulderEachSide: true, visualTotalLanes: 8, laneLayoutBasis: 'RURAL_SHOULDER_PATTERN' } },
  { name: 'Urban wide turn-out strip does not invent a shoulder below 3 m', input: { pavedWidthM: 12.0, interiorDividers: 2, urban: true }, expect: { driveLanesPerDirection: 3, shoulderEachSide: false, visualTotalLanes: 6, laneLayoutBasis: 'URBAN_NO_SHOULDER' } },
];

const rows = [];
let failed = 0;
for (const c of cases) {
  try {
    const raw = L.classifyLaneLayout(c.input);
    const got = { ...raw, laneLayoutBasis: raw.basis };
    for (const [k, v] of Object.entries(c.expect)) assert.equal(got[k], v, `${k}: expected ${v}, got ${got[k]}`);
    rows.push(`PASS  ${c.name}  -> ${got.driveLanesPerDirection}/dir · shoulders ${got.shoulderEachSide ? 'yes' : 'no'} · ${got.visualTotalLanes} visual · ${got.laneLayoutBasis}`);
  } catch (err) {
    failed++;
    rows.push(`FAIL  ${c.name}  -> ${err.message}`);
  }
}
const header = `Lane layout classifier — ${cases.length - failed}/${cases.length} checks passed`;
fs.mkdirSync(path.join(ROOT, 'test-results'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'test-results/lane-layout.txt'), [header, '', ...rows, '', 'Scope: divided-carriageway sampling only. Undivided two-way roads are not classified (see TASK_LEDGER).', ''].join('\n'));
console.log([header, ...rows].join('\n'));
if (failed) process.exit(1);
