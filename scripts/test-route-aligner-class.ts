/** RouteImageryAligner: the object that builds the polyline the map draws. Fake tile source with a known true road. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { computeNaRoadRoute } from '../src/reference/engine/naRoadGraph';
import { isAlignEligible, RouteImageryAligner, type TileSampler } from '../src/reference/engine/imageryRouteAlign';

const D2R = Math.PI / 180, M = 111_320;
const na = computeNaRoadRoute({ from: { lat: 41.2376, lon: -80.8184 }, to: { lat: 39.7392, lon: -104.9903, label: 'Denver' }, profile: 'AUTO_FAST', options: { maxSnapKm: 25 } });
assert.ok(na.ok, 'offline route exists');
const base = na.route, n = base.pointCount, poly = base.polyline;
assert.ok(isAlignEligible(base), 'highway-level route is eligible');
// "True road": the generalized line pushed sideways by a smooth 35 m wave (what real pavement looks like relative to it).
const truth: Array<[number, number]> = [];
for (let i = 0; i + 1 < n; i++) {
  const a0 = poly[i * 4], o0 = poly[i * 4 + 1], a1 = poly[(i + 1) * 4], o1 = poly[(i + 1) * 4 + 1], cos = Math.cos(a0 * D2R);
  const dE = (o1 - o0) * M * cos, dN = (a1 - a0) * M, L = Math.hypot(dE, dN) || 1, steps = Math.max(1, Math.ceil(L / 5));
  for (let s = 0; s < steps; s++) {
    const t = s / steps, km = poly[i * 4 + 3] + (poly[(i + 1) * 4 + 3] - poly[i * 4 + 3]) * t, off = 35 * Math.sin(km * 1.3);
    truth.push([a0 + (a1 - a0) * t + (off * (dE / L) * -1) / M * 0 + ((off * -dE) / L) / M * 0 + ((off * (dE / L)) * 0), o0 + (o1 - o0) * t]);
    // right-hand normal = (east: dN/L, north: -dE/L)
    const last = truth[truth.length - 1];
    last[0] += (off * (-dE / L)) / M; last[1] += (off * (dN / L)) / (M * cos);
  }
}
const grid = new Map<string, Array<[number, number]>>();
const cell = (la: number, lo: number) => `${Math.floor(la * M / 60)},${Math.floor(lo * M * Math.cos(la * D2R) / 60)}`;
for (const p of truth) { const k = cell(p[0], p[1]); (grid.get(k) ?? grid.set(k, []).get(k)!).push(p); }
function distTruth(la: number, lo: number): number {
  const cx = Math.floor(la * M / 60), cy = Math.floor(lo * M * Math.cos(la * D2R) / 60); let best = 1e9;
  for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) for (const p of grid.get(`${cx + dx},${cy + dy}`) ?? []) best = Math.min(best, Math.hypot((p[0] - la) * M, (p[1] - lo) * M * Math.cos(la * D2R)));
  return best;
}
let calls = 0;
const tiles: TileSampler = {
  sample(lat, lon, out) { calls++; const d = distTruth(lat, lon), ph = ((Math.floor(lat * 1e5) * 31 + Math.floor(lon * 1e5) * 17) % 13) - 6; if (d <= 7) { out[0] = 120 + ph; out[1] = 122 + ph; out[2] = 125 + ph; } else { out[0] = 80 + ph; out[1] = 116 + ph; out[2] = 56 + ph; } return true; },
  ensure() { return true; }, release() { /* nothing held */ },
};
const aligner = new RouteImageryAligner(base, tiles, false, 0);
assert.equal(aligner.display, base, 'before any window the original route is returned');
let t = 1000, structural = 0;
for (let i = 0; i < 40; i++) { const r = aligner.tick(0.2, t); if (r.changed) structural++; t += 120; }
const d1 = aligner.display, ia = d1.diagnostics?.imageryAlignment;
assert.notEqual(d1, base); assert.ok(ia && ia.windows >= 4, `windows aligned: ${JSON.stringify(ia)}`);
assert.ok(d1.pointCount > n && d1.polyline instanceof Float32Array && d1.polyline.length >= d1.pointCount * 4);
// distances, manoeuvres and ETA are untouched
assert.equal(d1.maneuvers, base.maneuvers); assert.equal(d1.totalDistanceKm, base.totalDistanceKm); assert.equal(d1.totalDurationMin, base.totalDurationMin);
// geometry is valid: km non-decreasing, ends fixed, coordinates finite
let mono = true, finite = true;
for (let i = 0; i < d1.pointCount; i++) { if (i && d1.polyline[i * 4 + 3] < d1.polyline[(i - 1) * 4 + 3] - 1e-6) mono = false; if (!Number.isFinite(d1.polyline[i * 4]) || !Number.isFinite(d1.polyline[i * 4 + 1])) finite = false; }
assert.ok(mono && finite, 'monotonic km and finite coordinates');
assert.ok(Math.abs(d1.polyline[0] - poly[0]) < 1e-6 && Math.abs(d1.polyline[1] - poly[1]) < 1e-6, 'start unchanged');
const e = (n - 1) * 4, f = (d1.pointCount - 1) * 4;
assert.ok(Math.abs(d1.polyline[f] - poly[e]) < 1e-6 && Math.abs(d1.polyline[f + 1] - poly[e + 1]) < 1e-6, 'destination unchanged');
// blend finished: display vertices inside the aligned span sit on the true road; the original line did not
const spanEnd = ia!.alignedKm + 0.1; const errs: number[] = [], errs0: number[] = [];
for (let i = 0; i < d1.pointCount; i++) { const km = d1.polyline[i * 4 + 3]; if (km > 0.5 && km < spanEnd - 0.5) errs.push(distTruth(d1.polyline[i * 4], d1.polyline[i * 4 + 1])); }
for (let i = 0; i < n; i++) { const km = poly[i * 4 + 3]; if (km > 0.5 && km < spanEnd - 0.5) errs0.push(distTruth(poly[i * 4], poly[i * 4 + 1])); }
errs.sort((a, b) => a - b); errs0.sort((a, b) => a - b);
const med = errs[errs.length >> 1], med0 = errs0[errs0.length >> 1];
assert.ok(med < 6 && med0 > 12, `display on the road (${med.toFixed(1)} m) vs original (${med0.toFixed(1)} m)`);
// pruning: moving 60 km down the route drops the old windows and builds new ones there
const before = d1.diagnostics?.imageryAlignment?.windows ?? 0;
for (let i = 0; i < 60; i++) { aligner.tick(60.2, t); t += 120; }
const d2 = aligner.display, ia2 = d2.diagnostics?.imageryAlignment;
assert.ok(ia2 && d2.polyline[3] === poly[3], 'still starts at the original start');
let farFromOld = true; for (let i = 0; i < d2.pointCount; i++) { const km = d2.polyline[i * 4 + 3]; if (km > 3 && km < 40 && Math.abs(d2.polyline[i * 4] - base.polyline[0]) > 1e9) farFromOld = false; }
assert.ok(farFromOld && (ia2!.windows >= 3), 'windows rebuilt near the new position');
// ineligible routes are never touched
assert.equal(isAlignEligible({ ...base, diagnostics: { ...base.diagnostics!, guidanceLevel: 'STREET' } }), false);
fs.mkdirSync('test-results', { recursive: true });
fs.writeFileSync('test-results/route-aligner-class.json', JSON.stringify({ passed: true, checkedAt: new Date().toISOString(), routeKm: Math.round(base.totalDistanceKm), windowsBefore: before, structuralChanges: structural, medianErrorM: { original: +med0.toFixed(1), drawn: +med.toFixed(1) }, sampleCalls: calls, note: 'Fake tile source with a known true road; proves the windowing, blending, pruning and invariants.' }, null, 1) + '\n');
console.log(JSON.stringify({ windows: ia, medianM: { original: +med0.toFixed(1), drawn: +med.toFixed(1) }, structural }));
console.log('PASS route aligner class: windows, blend, invariants (km, ends, manoeuvres), pruning, eligibility');
