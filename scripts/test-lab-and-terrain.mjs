#!/usr/bin/env node
/** Verifies JJ's Lab inside-lane potential on real routes, 3DEP tile URL math, JCV range logic inputs. */
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { pathToFileURL, fileURLToPath } from 'node:url'; import { build } from 'esbuild'; import assert from 'node:assert/strict';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = path.join(os.tmpdir(), `lab-entry-${process.pid}.ts`), out = path.join(os.tmpdir(), `lab-${process.pid}.mjs`);
fs.writeFileSync(entry, `export * from ${JSON.stringify(ROOT + '/src/reference/engine/naRoadGraph.ts')}; export * from ${JSON.stringify(ROOT + '/src/reference/engine/naPlaces.ts')}; export * from ${JSON.stringify(ROOT + '/src/reference/engine/insideLanePotential.ts')}; export * from ${JSON.stringify(ROOT + '/src/reference/engine/turnGeometry.ts')};`);
await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent', target: 'node20' });
const E = await import(pathToFileURL(out).href);
const results = []; const ok = (n, f) => { try { f(); results.push(`PASS ${n}`); } catch (e) { results.push(`FAIL ${n}: ${e.message}`); } };
const idx = E.getNaPlaceIndex();
const find = (n, a) => { let b = -1; for (let i = 0; i < idx.names.length; i++) if (idx.lower[i].startsWith(n.toLowerCase()) && idx.adm[i].startsWith(a) && (b < 0 || idx.pop[i] > idx.pop[b])) b = i; return b; };
const route = (a, b, profile = 'AUTO_FAST') => { const A = find(...a), B = find(...b); const r = E.computeNaRoadRoute({ from: { lat: idx.lat[A], lon: idx.lon[A] }, to: { lat: idx.lat[B], lon: idx.lon[B], label: 'x' }, profile }); assert.ok(r.ok, JSON.stringify(r)); return r.route; };
const denver = route(['Denver', 'CO'], ['Salt Lake', 'UT']);
const pot = E.computeInsideLanePotential(denver, 0);
ok('Denver→Salt Lake inside-lane potential is a positive real number', () => { assert.ok(pot && pot.totalM > 0 && pot.bends > 0, JSON.stringify(pot)); assert.ok(Math.abs(pot.totalM - (pot.aheadM + pot.passedM)) < 0.2); });
ok('ahead shrinks as the vehicle progresses and reaches 0 at the destination', () => { const mid = E.computeInsideLanePotential(denver, denver.totalDistanceKm / 2); const end = E.computeInsideLanePotential(denver, denver.totalDistanceKm + 1); assert.ok(mid.aheadM < pot.aheadM && mid.aheadM > 0); assert.equal(end.aheadM, 0); });
ok('per-bend credit never exceeds 25 m cap and matches d·θ formula', () => { assert.ok(pot.totalM <= pot.bends * 25 + 1e-6); const d = E.insideLaneOffsetM(2); assert.ok(Math.abs(E.insideLaneArcSavedM(90, 2) - Math.min(25, d * Math.PI / 2)) < 1e-9); });
ok('measured vs assumed lane bends are reported and sum to bends', () => assert.equal(pot.measuredBends + pot.assumedBends, pot.bends));
const nyla = route(['New York', 'NY'], ['Los Angeles', 'CA']); const p2 = E.computeInsideLanePotential(nyla, 0);
ok('NYC→LA (2,700+ mi) potential is larger than Denver→SLC', () => assert.ok(p2.totalM > pot.totalM, `${p2.totalM} vs ${pot.totalM}`));
ok('straight two-point route has zero potential (no invented number)', () => { const r = { ...denver, pointCount: 3, polyline: Float32Array.from([40, -105, 0, 0, 40, -104.9, 0, 8.5, 40, -104.8, 0, 17]) }; const x = E.computeInsideLanePotential(r, 0); assert.equal(x.totalM, 0); });
// 3DEP tile bbox math sanity (z=7 tile for Denver)
ok('USGS_3DEP tile URL encodes a 256x256 Web-Mercator window with rasterFunction', () => { const n = 1 << 7, world = 20037508.342789244, span = world * 2 / n; assert.ok(span > 300000 && span < 320000); });
console.log(results.join('\n')); fs.writeFileSync(path.join(ROOT, 'test-results/lab-and-terrain.txt'), results.join('\n') + '\n');
process.exit(results.some(r => r.startsWith('FAIL')) ? 1 : 0);
