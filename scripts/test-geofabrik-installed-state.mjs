#!/usr/bin/env node
/** SHA-verified state-shard smoke test. A state graph is not national coverage or a safety certification. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const index = JSON.parse(fs.readFileSync(path.join(root, 'public/routing/index.json'), 'utf8'));
const region = index.regions.find((row) => row.id === 'ohio' && row.installed);
assert.ok(region?.file && region.sha256, 'Ohio Geofabrik graph must be installed with a digest');
const packed = new Uint8Array(fs.readFileSync(path.join(root, 'public/routing', region.file)));
assert.equal(packed.byteLength, region.bytes);
assert.equal(crypto.createHash('sha256').update(packed).digest('hex'), region.sha256);

const entry = path.join(os.tmpdir(), `watchnav-ohio-route-${process.pid}.ts`);
const out = path.join(os.tmpdir(), `watchnav-ohio-route-${process.pid}.mjs`);
fs.writeFileSync(entry, `export * from ${JSON.stringify(path.join(root, 'src/reference/engine/geofabrikGraph.ts'))};`);
await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent', target: 'node20' });
const G = await import(pathToFileURL(out).href);
const graph = G.decodeSignedRoadGraph(packed);
assert.equal(graph.nodes, region.nodes);
assert.equal(graph.edges, region.edges);
const route = G.routeSignedNetwork(
  graph,
  { lat: 41.4993, lon: -81.6944 },
  { lat: 39.9612, lon: -82.9988 },
  5_000,
);
assert.equal(route.ok, true, route.message ?? route.reason);
assert.ok(route.points.length >= 2);
assert.ok(route.snapFromM <= 5_000 && route.snapToM <= 5_000);
assert.ok(route.roadNames.length > 0, 'state graph should return mapped road names');
assert.ok(route.distanceKm > 150 && route.distanceKm < 350, `unexpected Cleveland-Columbus distance ${route.distanceKm} km`);
console.log(`PASS Ohio state graph: SHA-256 verified · ${graph.nodes.toLocaleString()} nodes · ${graph.edges.toLocaleString()} edges · Cleveland→Columbus ${route.distanceKm.toFixed(1)} km · ${route.roadNames.slice(0, 5).join(' → ')}`);
console.log('Scope: generalized named highway-level geometry. Local entrances, current closures, and full legal turn guidance are not claimed.');
