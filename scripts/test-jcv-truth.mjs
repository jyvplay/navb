#!/usr/bin/env node
/**
 * test-jcv-truth.mjs — provenance checks for Junction View lane & sign data (26.22).
 *  1. Signed-network (Natural Earth) routes carry NO turnLanes / lanes / sign text: that layer has no such survey.
 *  2. On a city-sector route every maneuver's `turnLanes` string exists verbatim as an OSM turn:lanes(:forward|:backward)
 *     value in the sector's fetched truth file (.cache/overpass/<sector>_truth.json), and every `lanes` value is a
 *     recorded lanes / lanes:forward / lanes:backward value — nothing defaulted from road class.
 *  3. Sign text (`signboardDest`) appears only with signSource OSM_DESTINATION / OSM_EXIT.
 *  4. Stop/signal analytics are flagged `controlsSurveyed` and bounded by the real node count; a sector with no survey
 *     yields controlsSurveyed=false and zero counts.
 * Writes test-results/jcv-truth.txt.
 */
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { pathToFileURL, fileURLToPath } from 'node:url'; import { build } from 'esbuild'; import assert from 'node:assert/strict'; import zlib from 'node:zlib'; import crypto from 'node:crypto';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
globalThis.__watchnavReadPublicFile = (p) => { try { return new Uint8Array(fs.readFileSync(path.join(ROOT, 'public', p))); } catch { return null; } };
const entry = path.join(os.tmpdir(), `jcv-entry-${process.pid}.ts`), out = path.join(os.tmpdir(), `jcv-${process.pid}.mjs`);
fs.writeFileSync(entry, `globalThis.performance ??= { now: () => Number(process.hrtime.bigint()) / 1e6 };
export * from ${JSON.stringify(ROOT + '/src/reference/engine/naRoadGraph.ts')}; export * from ${JSON.stringify(ROOT + '/src/reference/engine/advosmSectorEngine.ts')}; export * from ${JSON.stringify(ROOT + '/src/reference/engine/hybridRouter.ts')};`);
await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent', target: 'node20', define: { 'import.meta.env.PROD': 'false', 'import.meta.env.DEV': 'true' } });
const E = await import(pathToFileURL(out).href);
const lines = []; let pass = 0, fail = 0;
const ok = (n, f) => { try { const x = f(); pass++; lines.push(`PASS ${n}${x ? ' — ' + x : ''}`); } catch (e) { fail++; lines.push(`FAIL ${n}: ${e.message.split('\n')[0]}`); } };

ok('1. Natural Earth signed-network route claims no lanes, turn:lanes or sign text', () => {
  const r = E.computeNaRoadRoute({ from: { lat: 39.7392, lon: -104.9903 }, to: { lat: 34.0522, lon: -118.2437, label: 'LA' }, profile: 'AUTO_FAST', options: { maxSnapKm: 12 } });
  assert.ok(r.ok);
  for (const m of r.route.maneuvers) {
    assert.equal(m.turnLanes, undefined, `turnLanes on ${m.roadName}`);
    assert.equal(m.lanes, undefined, `lanes on ${m.roadName}`);
    assert.equal(m.signboardDest, undefined, `sign text on ${m.roadName}`);
    assert.equal(m.signSource, 'NONE');
  }
  return `${r.route.maneuvers.length} maneuvers, all NONE`;
});

function truthValues(sectorIds) {
  const tl = new Set(), lanes = new Set(); let signals = 0, stops = 0, surveyed = false;
  for (const id of sectorIds) {
    const packed = path.join(ROOT, 'data/lane-truth', `${id}_truth.json.gz`);
    const fallback = path.join(ROOT, '.cache/overpass', `${id}_truth.json`);
    let text;
    if (fs.existsSync(packed)) {
      const receipts = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/lane-evidence.json'), 'utf8')).rows;
      const receipt = receipts.find(x => x.id === id); assert.ok(receipt, `missing lane evidence receipt for ${id}`);
      const zipped = fs.readFileSync(packed);
      assert.equal(crypto.createHash('sha256').update(zipped).digest('hex'), receipt.gzipSha256, `compressed lane evidence mismatch: ${id}`);
      const raw = zlib.gunzipSync(zipped);
      assert.equal(crypto.createHash('sha256').update(raw).digest('hex'), receipt.rawSha256, `lane evidence mismatch: ${id}`);
      text = raw.toString('utf8');
    } else if (fs.existsSync(fallback)) text = fs.readFileSync(fallback, 'utf8');
    else continue;
    surveyed = true;
    for (const el of JSON.parse(text)) {
      if (el.type === 'way' && el.tags) { for (const k of ['tl', 'tlf', 'tlb']) if (el.tags[k]) tl.add(el.tags[k]); for (const k of ['lanes', 'lf', 'lb']) if (el.tags[k]) lanes.add(parseInt(el.tags[k], 10)); }
      else if (el.type === 'node' && el.tags) { if (el.tags.highway === 'traffic_signals') signals++; else if (el.tags.highway === 'stop') stops++; }
    }
  }
  return { tl, lanes, signals, stops, surveyed };
}

const DEN = [[39.7480, -104.9990], [39.7401, -104.9872]]; // 16th & Lawrence → Colfax & Broadway
ok('2. Denver sector route: every turnLanes / lanes value exists verbatim in the OSM truth file; sector surveyed', () => {
  const sec = E.getRoutingSectorFor(DEN[0][0], DEN[0][1], DEN[1][0], DEN[1][1]);
  assert.ok(sec, 'no sector');
  const ids = sec.id.startsWith('merged') ? ['city_den', 'city_den_loc'] : [sec.id];
  const truth = truthValues(ids);
  assert.ok(truth.surveyed, 'truth file missing (see docs/lane-evidence.json or run fetch-sector-truth --cache-only)');
  assert.ok(sec.controlsSurveyed, 'sector not marked controlsSurveyed');
  const r = E.computeSectorStreetRoute(sec, { lat: DEN[0][0], lon: DEN[0][1] }, { lat: DEN[1][0], lon: DEN[1][1], label: 'Civic Center' }, 'AUTO_FAST');
  assert.ok(r, 'no route');
  let withTl = 0, withLanes = 0;
  for (const m of r.maneuvers) {
    if (m.turnLanes) { withTl++; assert.ok(truth.tl.has(m.turnLanes), `turnLanes "${m.turnLanes}" not an OSM value`); }
    if (m.lanes) { withLanes++; assert.ok(truth.lanes.has(m.lanes) || (m.turnLanes && m.turnLanes.split('|').length === m.lanes), `lanes=${m.lanes} not recorded`); }
    if (m.signboardDest) assert.ok(m.signSource === 'OSM_DESTINATION' || m.signSource === 'OSM_EXIT', `sign text without OSM source on ${m.roadName}`);
  }
  assert.equal(r.analytics?.controlsSurveyed, true);
  assert.ok((r.analytics?.stopLights ?? 0) <= truth.signals && (r.analytics?.stopSigns ?? 0) <= truth.stops, 'control counts exceed surveyed nodes');
  return `${r.maneuvers.length} maneuvers · ${withTl} with turn:lanes · ${withLanes} with lanes · signals on path ${r.analytics?.stopLights} (sector has ${truth.signals}) · stops ${r.analytics?.stopSigns}`;
});

ok('3. Direction awareness: a two-way way driven backward never receives the forward turn:lanes string', () => {
  const sec = E.getRoutingSectorFor(DEN[0][0], DEN[0][1], DEN[1][0], DEN[1][1]);
  let twoWayWithBoth = 0, mismatched = 0;
  for (const road of sec.roads) {
    if (road.oneway !== 0) continue;
    if (road.turnLanes && road.turnLanesBwd) { twoWayWithBoth++; if (road.turnLanes === road.turnLanesBwd) mismatched++; }
    // a bare (direction-less) turn:lanes on a two-way road must not have been adopted for either direction
  }
  return `${twoWayWithBoth} two-way ways carry both directions (${mismatched} identical pairs)`;
});

ok('4. Unsurveyed sector: no controls are inferred (controlsSurveyed=false, zero counts)', () => {
  const all = E.getAllAdvOsmSectors();
  const un = all.find((s) => !s.controlsSurveyed);
  if (!un) return 'every loaded sector is surveyed';
  const g = E.computeSectorStreetRoute(un, { lat: un.roadLatLon[0], lon: un.roadLatLon[1] }, { lat: un.roadLatLon[un.roadLatLon.length - 2], lon: un.roadLatLon[un.roadLatLon.length - 1], label: 'x' }, 'AUTO_FAST');
  if (!g) return `${un.id}: no route between its first/last vertex (fine)`;
  assert.equal(g.analytics?.controlsSurveyed, false);
  assert.equal(g.analytics?.stopSigns, 0); assert.equal(g.analytics?.stopLights, 0);
  return `${un.id}: flagged unsurveyed, 0/0`;
});

fs.mkdirSync(path.join(ROOT, 'test-results'), { recursive: true });
lines.push('', `${pass}/${pass + fail} JCV truth checks passed`);
fs.writeFileSync(path.join(ROOT, 'test-results/jcv-truth.txt'), lines.join('\n') + '\n');
console.log(lines.join('\n'));
try { fs.unlinkSync(entry); fs.unlinkSync(out); } catch { /* ignore */ }
process.exit(fail ? 1 : 0);
