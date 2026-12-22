#!/usr/bin/env node
/** LIVE check (needs network): USGS 3DEP dense profile on US, Canada and Mexico routes → Eco Cruise cues. */
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { pathToFileURL, fileURLToPath } from 'node:url'; import { build } from 'esbuild';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = path.join(os.tmpdir(), `live-entry-${process.pid}.ts`), out = path.join(os.tmpdir(), `live-${process.pid}.mjs`);
fs.writeFileSync(entry, `export * from ${JSON.stringify(ROOT + '/src/reference/engine/naRoadGraph.ts')}; export * from ${JSON.stringify(ROOT + '/src/reference/engine/naPlaces.ts')}; export * from ${JSON.stringify(ROOT + '/src/reference/engine/elevationProfile.ts')}; export * from ${JSON.stringify(ROOT + '/src/reference/engine/cruiseSupport.ts')};`);
await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent', target: 'node20', define: { 'import.meta.env.BASE_URL': '"/"' } });
const E = await import(pathToFileURL(out).href);
const idx = E.getNaPlaceIndex();
const find = (n, a) => { let b = -1; for (let i = 0; i < idx.names.length; i++) if (idx.lower[i].startsWith(n.toLowerCase()) && idx.adm[i].startsWith(a) && (b < 0 || idx.pop[i] > idx.pop[b])) b = i; return b; };
const cases = [[['Denver', 'CO'], ['Salt Lake', 'UT']], [['Vancouver', 'BC'], ['Calgary', 'AB']], [['Puebla', 'Pue'], ['Veracruz', 'Ver']], [['New York', 'NY'], ['Pittsburgh', 'PA']]];
const lines = []; let bad = 0;
for (const [a, b] of cases) {
  const A = find(...a), B = find(...b);
  const r = E.computeNaRoadRoute({ from: { lat: idx.lat[A], lon: idx.lon[A] }, to: { lat: idx.lat[B], lon: idx.lon[B], label: idx.names[B] }, profile: 'AUTO_FAST' });
  if (!r.ok) { lines.push(`FAIL route ${a[0]}→${b[0]}: ${r.message}`); bad++; continue; }
  const t0 = Date.now(); const rt = await E.enrichRouteElevation(r.route, { onlineAllowed: true });
  const d = rt.diagnostics; const t = rt.terrain;
  const cues = []; for (let km = 0; km < rt.totalDistanceKm; km += rt.totalDistanceKm / 40) { const c = E.computeCruiseSupport(rt, km, 28, true, 'imperial'); cues.push(c.phase); }
  const peaks = cues.filter(c => /PEAK/.test(c)).length, valleys = cues.filter(c => /VALLEY/.test(c)).length;
  const ok = d.elevationSource === 'USGS_3DEP_30M' && d.elevationComplete && t && t.eles.length > 10 && (d.elevationResolutionM ?? 1e9) <= 500 && rt.totalAscentM > 0;
  if (!ok) bad++;
  lines.push(`${ok ? 'PASS' : 'FAIL'} ${idx.names[A]}→${idx.names[B]} ${(rt.totalDistanceKm * 0.621).toFixed(0)} mi: source=${d.elevationSource} res=${d.elevationResolutionM} m samples=${t?.eles.length} ascent=${rt.totalAscentM} m descent=${rt.totalDescentM} m peakPhases=${peaks}/40 valleyPhases=${valleys}/40 (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
}
console.log(lines.join('\n')); fs.writeFileSync(path.join(ROOT, 'test-results/live-3dep-cruise.txt'), `${new Date().toISOString()}\n${lines.join('\n')}\n`); process.exit(bad ? 1 : 0);
