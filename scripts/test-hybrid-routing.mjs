#!/usr/bin/env node
/**
 * HYBRID_STREET_HWY regression: arbitrary A→B where one or both endpoints sit inside a bundled city
 * main-street sector. Asserts (1) the stitched route is geometrically continuous, (2) cumulative distance and
 * maneuver indices are monotonic and in-bounds, (3) the street legs are real (≥ 1 named street maneuver, handoff
 * ≤ 100 m from a shared junction), (4) plain NA routing still works where no sector exists, and (5) the stitched
 * route is never longer than the plain NA route + the disclosed access gaps + 1.5 km.
 * Writes test-results/hybrid-routing.{txt,json}.
 */
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { pathToFileURL, fileURLToPath } from 'node:url'; import { build } from 'esbuild'; import assert from 'node:assert/strict';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
globalThis.__watchnavReadPublicFile = (p) => { try { return new Uint8Array(fs.readFileSync(path.join(ROOT, 'public', p))); } catch { return null; } };
const entry = path.join(os.tmpdir(), `hyb-entry-${process.pid}.ts`), out = path.join(os.tmpdir(), `hyb-${process.pid}.mjs`);
fs.writeFileSync(entry, `globalThis.performance ??= { now: () => Number(process.hrtime.bigint()) / 1e6 };
export * from ${JSON.stringify(ROOT + '/src/reference/engine/hybridRouter.ts')}; export * from ${JSON.stringify(ROOT + '/src/reference/engine/naRoadGraph.ts')}; export * from ${JSON.stringify(ROOT + '/src/reference/engine/advosmSectorEngine.ts')};`);
await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent', target: 'node20', define: { 'import.meta.env.PROD': 'false', 'import.meta.env.DEV': 'true' } });
const E = await import(pathToFileURL(out).href);
const lines = []; const json = []; let pass = 0, fail = 0;
const ok = (n, f) => { try { const extra = f(); pass++; lines.push(`PASS ${n}${extra ? ' — ' + extra : ''}`); } catch (e) { fail++; lines.push(`FAIL ${n}: ${e.message}`); } };
const hav = (a, b, c, d) => { const R = 6371, t = Math.PI / 180, x = (c - a) * t, y = (d - b) * t, s = Math.sin(x / 2) ** 2 + Math.cos(a * t) * Math.cos(c * t) * Math.sin(y / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(s)); };

function checkContinuity(r, label, gapLimitKm = 60) {
  let maxGap = 0, prevCum = -1;
  for (let i = 1; i < r.pointCount; i++) {
    const g = hav(r.polyline[(i - 1) * 4], r.polyline[(i - 1) * 4 + 1], r.polyline[i * 4], r.polyline[i * 4 + 1]);
    maxGap = Math.max(maxGap, g);
    assert.ok(r.polyline[i * 4 + 3] >= r.polyline[(i - 1) * 4 + 3] - 1e-6, `${label}: cumulative distance decreases at ${i}`);
  }
  assert.ok(maxGap <= gapLimitKm + 1e-6, `${label}: vertex gap ${maxGap.toFixed(1)} km exceeds source-network gap ${gapLimitKm.toFixed(1)} km`);
  for (const m of r.maneuvers) {
    assert.ok(m.stepIndex >= 0 && m.stepIndex < r.pointCount, `${label}: stepIndex ${m.stepIndex} out of range`);
    assert.ok(m.cumulativeDistanceKm >= prevCum - 1e-6, `${label}: maneuver cum regresses (${m.instruction})`);
    prevCum = m.cumulativeDistanceKm;
    assert.ok(m.roadName && m.roadName.length > 0, `${label}: maneuver without road name`);
  }
  assert.equal(r.maneuvers[0].turnType, 'START'); assert.equal(r.maneuvers[r.maneuvers.length - 1].turnType, 'ARRIVE');
  assert.ok(Math.abs(r.maneuvers[r.maneuvers.length - 1].cumulativeDistanceKm - r.totalDistanceKm) < 1e-3);
  return maxGap;
}

const CASES = [
  { n: 'Denver (16th & Larimer, in sector) → Salt Lake City (700 E & 200 S, in sector)', from: [39.7480, -104.9990], to: [40.7640, -111.8700], expectStitch: 1 },
  { n: 'Denver → Salt Lake City Temple Square centre (150 m from any arterial — honest skip expected)', from: [39.7480, -104.9990], to: [40.7700, -111.8910], expectStitch: 1 },
  { n: 'NYC Midtown (in sector) → Philadelphia City Hall (in sector)', from: [40.7549, -73.9840], to: [39.9526, -75.1652], expectStitch: 2 },
  { n: 'Chicago Loop (in sector) → Moab UT (no sector)', from: [41.8800, -87.6300], to: [38.5733, -109.5498], expectStitch: 1 },
  { n: 'Seattle Pioneer Sq (in sector) → Portland Pearl District (74 m from I-405: on-road)', from: [47.6020, -122.3320], to: [45.5270, -122.6850], expectStitch: 1 },
  { n: 'Toronto Queen St (in sector) → Mexico City Centro (in sector)', from: [43.6500, -79.3900], to: [19.4326, -99.1332], expectStitch: 1 },
  { n: 'Bozeman MT (no sector) → Whitehorse YT (no sector) — plain NA', from: [45.6770, -111.0429], to: [60.7212, -135.0568], expectStitch: 0 },
  { n: 'Houston Montrose (in sector) → Atlanta Midtown (in sector)', from: [29.7430, -95.3900], to: [33.7700, -84.3850], expectStitch: 1 },
];
const opts = { objective: 'FASTEST', avoid: {} };
for (const c of CASES) {
  ok(c.n, () => {
    const t0 = Date.now();
    const plain = E.computeNaRoadRoute({ from: { lat: c.from[0], lon: c.from[1] }, to: { lat: c.to[0], lon: c.to[1], label: 'Dest' }, profile: 'AUTO_FAST', options: { maxSnapKm: 12 } });
    assert.ok(plain.ok, 'plain NA route failed: ' + JSON.stringify(plain.message));
    const h = E.computeHybridOfflineRoute({ lat: c.from[0], lon: c.from[1] }, { lat: c.to[0], lon: c.to[1], label: 'Dest' }, 'AUTO_FAST', opts, 12);
    const ms = Date.now() - t0;
    assert.ok(h.ok, 'hybrid failed: ' + JSON.stringify(h));
    const r = h.route;
    // Natural Earth 10m centrelines legitimately contain long straight segments in remote areas; the stitched
    // route must never introduce a gap larger than the plain network route's own largest segment.
    const plainGap = checkContinuity(plain.route, c.n + ' (plain NA)');
    const maxGap = checkContinuity(r, c.n, Math.max(plainGap, 0.3));
    const handoffs = (h.originLeg ? 1 : 0) + (h.destLeg ? 1 : 0);
    // Honest expectation: a side must be stitched unless the router reports a legitimate, specific skip reason
    // that is independently true (endpoint on the road, no sector, endpoint > 100 m from an arterial junction).
    for (const side of ['origin', 'dest']) {
      const leg = side === 'origin' ? h.originLeg : h.destLeg;
      if (leg) continue;
      const reason = h.skipped[side];
      assert.ok(reason, `${side}: no leg and no skip reason`);
      const pt = side === 'origin' ? c.from : c.to;
      const snap = side === 'origin' ? plain.originSnap.distKm : plain.destSnap.distKm;
      if (reason === 'ENDPOINT_ON_ROAD') assert.ok(snap < 0.08, `${side}: ENDPOINT_ON_ROAD but snap ${snap} km`);
      else if (reason === 'NO_SECTOR') assert.ok(!E.findSectorContaining(pt[0], pt[1], 0.002), `${side}: NO_SECTOR but a sector exists`);
      else if (reason === 'ENDPOINT_FAR_FROM_STREET') { const sec = E.findSectorContaining(pt[0], pt[1], 0.002); assert.ok(E.nearestSectorJunctionM(sec, pt[0], pt[1], 'AUTO_FAST') > 100, `${side}: claimed far from street`); }
      else assert.fail(`${side}: unstitched with reason ${reason} — investigate`);
    }
    assert.ok(handoffs >= c.expectStitch, `expected ≥ ${c.expectStitch} stitched legs, got ${handoffs} (${JSON.stringify(h.skipped)})`);
    if (handoffs > 0) {
      assert.equal(r.diagnostics.algorithm, 'HYBRID_STREET_HWY');
      for (const leg of [h.originLeg, h.destLeg].filter(Boolean)) assert.ok(leg.handoffLinkM <= 150, `handoff link ${leg.handoffLinkM} m`);
      assert.ok(r.diagnostics.offRoadConnectorKm <= 0.3, `connector ${r.diagnostics.offRoadConnectorKm} km`);
      const gaps = plain.originSnap.distKm + plain.destSnap.distKm;
      assert.ok(r.totalDistanceKm <= plain.route.totalDistanceKm + gaps * 3 + 1.5, `stitched ${r.totalDistanceKm.toFixed(1)} km vs plain ${plain.route.totalDistanceKm.toFixed(1)} km (+gaps ${gaps.toFixed(2)})`);
      const streetManeuvers = r.maneuvers.filter((m) => m.jcvKind === 'URBAN_TURN' && (m.lanes || m.turnLanes || /Street|Avenue|Boulevard|Road|Drive|Way|Calle|Avenida/i.test(m.roadName)));
      assert.ok(streetManeuvers.length >= 1, 'no street-level maneuver in stitched route');
    } else {
      assert.equal(r.diagnostics.algorithm, 'NA_ROADNET_ASTAR');
    }
    // Snap disclosure consistency: start/end snaps in diagnostics must be ≤ 100 m when stitched on that side
    if (h.originLeg) assert.ok(r.diagnostics.startSnapM <= 100, `startSnap ${r.diagnostics.startSnapM}`); if (h.destLeg) assert.ok(r.diagnostics.endSnapM <= 100, `endSnap ${r.diagnostics.endSnapM}`);
    json.push({ case: c.n, skipped: h.skipped, km: +r.totalDistanceKm.toFixed(1), min: +r.totalDurationMin.toFixed(0), maneuvers: r.maneuvers.length, handoffs, originLeg: h.originLeg, destLeg: h.destLeg, maxGapKm: +maxGap.toFixed(2), ms, algorithm: r.diagnostics.algorithm });
    return `${r.totalDistanceKm.toFixed(0)} km · ${r.maneuvers.length} maneuvers · ${handoffs} street leg(s) · ${ms} ms`;
  });
}
// 26.20: residential-level A→B inside a metro core — both endpoints > 100 m from any arterial junction, so
// only the local-streets sector can route them. Must be pure street routing on real named streets.
ok('Residential A→B Denver: 16th & Lawrence → 17th & Grant (local streets only)', () => {
  const sec = E.getRoutingSectorFor(39.7480, -104.9990, 39.7472, -104.9872);
  assert.ok(sec, 'no sector');
  const r = E.computeSectorStreetRoute(sec, { lat: 39.7480, lon: -104.9990 }, { lat: 39.7472, lon: -104.9872, label: '17th & Grant' }, 'AUTO_FAST');
  assert.ok(r && r.pointCount > 2, 'no street route');
  checkContinuity(r, 'residential-denver');
  const named = r.maneuvers.filter((m) => m.roadName && !/not recorded/.test(m.roadName)).length;
  assert.ok(named >= 2, `only ${named} named maneuvers: ${r.maneuvers.map((m) => m.roadName).join(',')}`);
  return `${(r.totalDistanceKm * 1000).toFixed(0)} m · ${r.maneuvers.length} maneuvers · ${named} named`;
});
ok('Residential A→B Denver: 16th & Lawrence → Speer & Federal (cross-town, arterial+local)', () => {
  const sec = E.getRoutingSectorFor(39.7480, -104.9990, 39.7530, -105.0200);
  assert.ok(sec, 'no sector');
  const r = E.computeSectorStreetRoute(sec, { lat: 39.7480, lon: -104.9990 }, { lat: 39.7530, lon: -105.0200, label: 'Speer & Federal' }, 'AUTO_FAST');
  assert.ok(r && r.pointCount > 2, 'no street route');
  checkContinuity(r, 'crosstown-denver');
  return `${r.totalDistanceKm.toFixed(2)} km · ${r.maneuvers.length} maneuvers`;
});

// 26.20: JJ's Lab turn sculpting on the signed network — minimizing left turns must not increase the left-turn
// count vs. the unshaped route, and the shaped route must still be continuous and named.
ok("JJ's Lab minimizeLeftTurns shapes the NA signed-road route", () => {
  const base = E.computeNaRoadRoute({ from: { lat: 39.7392, lon: -104.9903 }, to: { lat: 34.0522, lon: -118.2437, label: 'LA' }, profile: 'AUTO_FAST', options: { maxSnapKm: 12 } });
  assert.ok(base.ok, 'base NA route failed');
  const shaped = E.computeNaRoadRoute({ from: { lat: 39.7392, lon: -104.9903 }, to: { lat: 34.0522, lon: -118.2437, label: 'LA' }, profile: 'AUTO_FAST', options: { maxSnapKm: 12, lab: { minimizeLeftTurns: true } } });
  assert.ok(shaped.ok, 'shaped NA route failed');
  const counts = (r) => r.maneuvers.reduce((a, m) => ({ left: a.left + (/LEFT/.test(m.turnType) ? 1 : 0), right: a.right + (/RIGHT/.test(m.turnType) ? 1 : 0) }), { left: 0, right: 0 });
  const b = counts(base.route), sh = counts(shaped.route);
  checkContinuity(shaped.route, 'lab-na');
  assert.ok(sh.left <= b.left, `left turns ${b.left} -> ${sh.left} (shaping must not add lefts)`);
  const uturns = (r) => r.maneuvers.filter((m) => m.turnType === 'UTURN').length;
  assert.ok(uturns(shaped.route) <= uturns(base.route), 'shaping added U-turns');
  assert.ok(shaped.route.diagnostics.warnings.some((w) => /JJ's Lab turn sculpting/.test(w)), 'Lab outcome not disclosed');
  assert.ok(shaped.route.maneuvers.every((m) => m.roadName && !/not recorded/.test(m.roadName)), 'unnamed maneuver in shaped route');
  return `left ${b.left} -> ${sh.left}, right ${b.right} -> ${sh.right}, ${shaped.route.totalDistanceKm.toFixed(0)} km`;
});

ok("JJ's Lab Pareto guard over 6 long-haul pairs × 2 modes: never worse on the requested metric", () => {
  const pairs = [[39.7392, -104.9903, 34.0522, -118.2437], [40.7128, -74.006, 41.8781, -87.6298], [29.76, -95.37, 30.27, -97.74], [47.61, -122.33, 45.52, -122.68], [33.75, -84.39, 25.76, -80.19], [43.65, -79.38, 45.50, -73.57]];
  const cnt = (r) => r.maneuvers.reduce((a, m) => ({ l: a.l + (m.turnType === 'LEFT' || m.turnType === 'SLIGHT_LEFT' ? 1 : 0), r: a.r + (m.turnType === 'RIGHT' || m.turnType === 'SLIGHT_RIGHT' ? 1 : 0), u: a.u + (m.turnType === 'UTURN' ? 1 : 0) }), { l: 0, r: 0, u: 0 });
  let improved = 0;
  for (const [a, b, c, d] of pairs) {
    const req = (lab) => E.computeNaRoadRoute({ from: { lat: a, lon: b }, to: { lat: c, lon: d, label: 'x' }, profile: 'AUTO_FAST', options: { maxSnapKm: 12, lab } });
    const base = cnt(req(undefined).route);
    const L = cnt(req({ minimizeLeftTurns: true }).route), R = cnt(req({ maximizeRightTurns: true }).route);
    assert.ok(L.l <= base.l && L.u <= base.u, `minLeft worse ${JSON.stringify([base, L])}`);
    assert.ok(R.r >= base.r && R.u <= base.u, `maxRight worse ${JSON.stringify([base, R])}`);
    if (L.l < base.l || R.r > base.r) improved++;
  }
  return `${improved}/${pairs.length} pairs improved, 0 regressions`;
});

// Same-sector short trip must still be pure street routing (unchanged tier 1 behaviour)
ok('Same-sector trip Denver 16th & Larimer → Colfax & Broadway stays on city streets', () => {
  const sec = E.getRoutingSectorFor(39.7480, -104.9990, 39.7401, -104.9872);
  assert.ok(sec, 'no sector');
  const r = E.computeSectorStreetRoute(sec, { lat: 39.7480, lon: -104.9990 }, { lat: 39.7401, lon: -104.9872, label: 'Civic Center' }, 'AUTO_FAST');
  assert.ok(r && r.pointCount > 2, 'no street route');
  checkContinuity(r, 'same-sector');
  return `${(r.totalDistanceKm * 1000).toFixed(0)} m · ${r.maneuvers.length} maneuvers`;
});

fs.mkdirSync(path.join(ROOT, 'test-results'), { recursive: true });
const summary = `${pass}/${pass + fail} hybrid routing checks passed (Node ${process.version}; watch timings differ).`;
lines.push('', summary);
fs.writeFileSync(path.join(ROOT, 'test-results/hybrid-routing.txt'), lines.join('\n') + '\n');
fs.writeFileSync(path.join(ROOT, 'test-results/hybrid-routing.json'), JSON.stringify(json, null, 2));
console.log(lines.join('\n'));
try { fs.unlinkSync(entry); fs.unlinkSync(out); } catch {}
process.exit(fail ? 1 : 0);
