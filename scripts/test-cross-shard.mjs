#!/usr/bin/env node
/**
 * Offline cross-state A→B through routeOfflineGeofabrik (same entry point the watch uses), with fetch() served from
 * public/. Pairs use only installed, SHA-256-verified shards. Acceptance: a GRAPH route (not Natural Earth / online),
 * road-following ≥ 95 %, distance within [1.0, 1.8] × great-circle.
 *   npx tsx scripts/test-cross-shard.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
globalThis.window = globalThis.window ?? globalThis;
globalThis.fetch = async (url) => {
  const rel = String(url).split('?')[0].replace(/^\/+/, '');
  const file = path.join('public', rel);
  if (!fs.existsSync(file)) return new Response('missing', { status: 404 });
  return new Response(fs.readFileSync(file), { status: 200 });
};
const { routeOfflineGeofabrik, haversineM } = await import('../src/reference/engine/geofabrikGraph.ts');
const cases = [
  ['Burlington VT → Manchester NH', { lat: 44.4759, lon: -73.2121 }, { lat: 42.9956, lon: -71.4548 }],
  ['Montpelier VT → Portland ME', { lat: 44.2601, lon: -72.5754 }, { lat: 43.6591, lon: -70.2568 }],
  ['Concord NH → Bangor ME', { lat: 43.2081, lon: -71.5376 }, { lat: 44.8016, lon: -68.7712 }],
  ['Washington DC (same shard) Capitol → Georgetown', { lat: 38.8899, lon: -77.0091 }, { lat: 38.9097, lon: -77.0654 }],
];
const lines = []; let pass = 0;
for (const [name, a, b] of cases) {
  const t0 = Date.now();
  let r = null, err = '';
  try { r = await routeOfflineGeofabrik(a, b, 'AUTO_FAST'); } catch (e) { err = String(e).slice(0, 160); }
  const gc = haversineM(a.lat, a.lon, b.lat, b.lon) / 1000;
  const ok = !!r && r.kind === 'GRAPH' && (r.diagnostics?.roadFollowPct ?? 0) >= 95 && r.totalDistanceKm >= gc && r.totalDistanceKm <= gc * 1.8;
  if (ok) pass++;
  const line = `${ok ? 'PASS' : 'FAIL'} ${name}: ${r ? `${r.totalDistanceKm.toFixed(1)} km (gc ${gc.toFixed(1)}), ${r.totalDurationMin.toFixed(0)} min, follow ${r.diagnostics?.roadFollowPct}%, ${r.diagnostics?.sourceLabel?.slice(0, 90)}` : `no route ${err}`} [${Date.now() - t0} ms]`;
  console.log(line); lines.push(line);
}
fs.writeFileSync('test-results/cross-shard.txt', lines.join('\n') + `\n${pass}/${cases.length} pass\n`);
process.exit(pass === cases.length ? 0 : 1);
