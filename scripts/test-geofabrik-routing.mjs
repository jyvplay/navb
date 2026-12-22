#!/usr/bin/env node
/**
 * Geofabrik signed-road graph regression (Ohio shard). Exercises the REAL hosted bytes:
 *   1. public/routing/index.json SHA-256 matches public/routing/ohio.graph.bin
 *   2. the WNG decoder reproduces the manifest node/edge counts
 *   3. A* routes between Ohio city pairs are found, continuous, named and within a plausible detour ratio
 *      of the great-circle distance
 *   4. an endpoint in Lake Erie, far from any mapped Ohio road, returns a structured failure (never throws)
 * Writes test-results/geofabrik-routing.{txt,json}. Exit code 1 on any failed check.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import assert from 'node:assert/strict';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = path.join(os.tmpdir(), `geo-entry-${process.pid}.ts`);
const out = path.join(os.tmpdir(), `geo-${process.pid}.mjs`);
fs.writeFileSync(entry, `export * from ${JSON.stringify(path.join(ROOT, 'src/reference/engine/geofabrikGraph.ts'))};`);
await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent', target: 'node20' });
const G = await import(pathToFileURL(out).href);

const results = [];
const check = (name, fn) => {
  const t0 = performance.now();
  try {
    const detail = fn();
    results.push({ name, ok: true, ms: Math.round(performance.now() - t0), detail: detail ?? '' });
  } catch (err) {
    results.push({ name, ok: false, ms: Math.round(performance.now() - t0), detail: String(err && err.message ? err.message : err) });
  }
};

const index = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/routing/index.json'), 'utf8'));
const region = index.regions.find((r) => r.id === 'ohio' && r.installed);
const packed = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/routing', region.file)));
let graph = null;

check('manifest SHA-256 matches shipped shard', () => {
  const sha = crypto.createHash('sha256').update(packed).digest('hex');
  assert.equal(sha, region.sha256);
  assert.equal(packed.length, region.bytes);
  return `${(packed.length / 1048576).toFixed(2)} MiB · ${sha.slice(0, 12)}`;
});

check('decoder reproduces manifest node/edge counts', () => {
  graph = G.decodeSignedRoadGraph(packed);
  assert.equal(graph.nodes, region.nodes);
  assert.equal(graph.edges, region.edges);
  assert.ok(graph.adjArc.length >= graph.edges, 'traversal index covers every edge');
  return `${graph.nodes.toLocaleString()} nodes · ${graph.edges.toLocaleString()} edges · ${graph.adjArc.length.toLocaleString()} arcs`;
});

const CASES = [
  { name: 'Cleveland → Columbus (I-71 / US route network)', a: [41.4993, -81.6944], b: [39.9612, -82.9988], ratio: [1.0, 1.8], mustHave: /I[- ]?71|US|OH[- ]|SR|State/i },
  { name: 'Columbus → Cincinnati (I-71 corridor)', a: [39.9612, -82.9988], b: [39.1031, -84.5120], ratio: [1.0, 1.8], mustHave: /I[- ]?71|US|OH[- ]|SR|State/i },
  { name: 'Cleveland → Toledo (northern Ohio highway network)', a: [41.4993, -81.6944], b: [41.6528, -83.5379], ratio: [1.0, 2.0], mustHave: /I-|US|OH[- ]|SR|State/i },
  { name: 'Columbus → Youngstown (central / northeast Ohio)', a: [39.9612, -82.9988], b: [41.0998, -80.6495], ratio: [1.0, 2.0], mustHave: /I-|US|OH[- ]|SR|State/i },
];

const routeLog = [];
for (const c of CASES) {
  check(c.name, () => {
    const r = G.routeSignedNetwork(graph, { lat: c.a[0], lon: c.a[1] }, { lat: c.b[0], lon: c.b[1] }, 5000);
    assert.equal(r.ok, true, r.detail ?? r.reason);
    const gc = G.haversineM(c.a[0], c.a[1], c.b[0], c.b[1]) / 1000;
    const ratio = r.distanceKm / gc;
    assert.ok(ratio >= c.ratio[0] && ratio <= c.ratio[1], `route/haversine ratio ${ratio.toFixed(3)} outside ${c.ratio}`);
    assert.ok(r.points.length >= 2, 'polyline has points');
    assert.ok(r.snapFromM <= 5000 && r.snapToM <= 5000, 'snap within limit');
    const named = r.roadNames.join(' | ');
    assert.ok(c.mustHave.test(named), `expected a signed road in: ${named.slice(0, 160)}`);
    routeLog.push({ case: c.name, km: r.distanceKm, minutes: r.durationMin, ratio: +ratio.toFixed(3), snapFromM: r.snapFromM, snapToM: r.snapToM, expanded: r.nodesExpanded, computeMs: r.computeMs, roads: r.roadNames.slice(0, 8) });
    return `${r.distanceKm} km · ${r.durationMin} min · ratio ${ratio.toFixed(2)} · snap ${r.snapFromM}/${r.snapToM} m · ${r.computeMs} ms`;
  });
}

check('endpoint far from the signed network fails structurally', () => {
  // Lake Erie: this coordinate is outside the Ohio road network.
  const r = G.routeSignedNetwork(graph, { lat: 42.0, lon: -82.8 }, { lat: 39.9612, lon: -82.9988 }, 1500);
  assert.equal(r.ok, false);
  assert.ok(['SNAP_TOO_FAR', 'NO_PATH'].includes(r.reason), r.reason);
  return r.reason;
});

const pass = results.filter((r) => r.ok).length;
const lines = [
  `Geofabrik signed-road routing (Ohio shard) — ${pass}/${results.length} checks passed`,
  `Node ${process.version} · ${new Date().toISOString()}`,
  '',
  ...results.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  [${r.ms} ms]  ${r.detail}`),
  '',
  'Scope: signed network only (motorway..tertiary + links), node-based, turn restrictions not enforced.',
];
fs.mkdirSync(path.join(ROOT, 'test-results'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'test-results/geofabrik-routing.txt'), lines.join('\n') + '\n');
fs.writeFileSync(path.join(ROOT, 'test-results/geofabrik-routing.json'), JSON.stringify({ passed: pass, total: results.length, results, routes: routeLog }, null, 2) + '\n');
console.log(lines.join('\n'));
if (pass !== results.length) process.exit(1);
