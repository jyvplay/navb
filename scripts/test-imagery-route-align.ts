/** Route-to-imagery alignment on synthetic scenes with known truth (pure functions, no browser, no network). */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { alignWindow, roadness, type RgbSampler } from '../src/reference/engine/imageryRouteAlign';

const LAT0 = 41.0, LON0 = -81.0, M = 111_320, COS = Math.cos(LAT0 * Math.PI / 180);
const toLat = (y: number) => LAT0 + y / M, toLon = (x: number) => LON0 + x / (M * COS);
const toX = (lon: number) => (lon - LON0) * M * COS, toY = (lat: number) => (lat - LAT0) * M;
const roadY = (x: number) => 90 * Math.sin(x / 700) + (x > 2000 && x < 3200 ? 60 * Math.sin((x - 2000) / 190) : 0);
const noise = (a: number, b: number) => (((Math.floor(a * 3.1) * 73856093) ^ (Math.floor(b * 3.1) * 19349663)) % 21) - 10;
function distToRoad(x: number, y: number): number { let best = 1e9; for (let xp = x - 70; xp <= x + 70; xp += 2) best = Math.min(best, Math.hypot(x - xp, y - roadY(xp))); return best; }
const grey = (x: number, y: number): [number, number, number] => [112 + noise(x, y), 114 + noise(y, x), 117 + noise(x + y, y)];
const field = (x: number, y: number): [number, number, number] => [78 + noise(x, y), 114 + noise(y, x), 54 + noise(x + y, x)];
function scene(opts: { halfWidth: number; withRoad: boolean; lot?: boolean; missing?: (x: number) => boolean }): RgbSampler {
  return (lat, lon, out) => {
    const x = toX(lon), y = toY(lat);
    if (opts.missing?.(x)) return false;
    let c = field(x, y);
    if (opts.withRoad && distToRoad(x, y) <= opts.halfWidth) c = grey(x, y);
    // distractor: a grey parking-lot-like blob 90 m north of the road around x≈1500, and a tan dirt field
    if (opts.lot && x > 1300 && x < 1700 && Math.abs(y - (roadY(x) + 90)) < 22) c = grey(x, y);
    if (opts.lot && x > 4200 && x < 4700 && Math.abs(y - (roadY(x) - 70)) < 30) c = [196, 168, 120];
    out[0] = c[0]; out[1] = c[1]; out[2] = c[2]; return true;
  };
}
// The generalized route: vertices every 400 m placed up to ±45 m from the road, joined by straight chords.
function generalized(): { poly: Float32Array; n: number } {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i <= 15; i++) { const x = i * 400; pts.push([x, roadY(x) + 45 * Math.sin(i * 1.7)]); }
  const poly = new Float32Array(pts.length * 4); let km = 0;
  pts.forEach(([x, y], i) => { if (i) km += Math.hypot(x - pts[i - 1][0], y - pts[i - 1][1]) / 1000; poly[i * 4] = toLat(y); poly[i * 4 + 1] = toLon(x); poly[i * 4 + 2] = 300; poly[i * 4 + 3] = km; });
  return { poly, n: pts.length };
}
const err = (lat: Float64Array, lon: Float64Array, shift = 0) => { const e: number[] = []; for (let j = 0; j < lat.length; j++) e.push(Math.abs(distToRoad(toX(lon[j]), toY(lat[j])) - shift)); e.sort((a, b) => a - b); return { median: e[e.length >> 1], p90: e[Math.floor(e.length * 0.9)], max: e[e.length - 1] }; };
const { poly, n } = generalized();
const total = poly[(n - 1) * 4 + 3];
const report: Record<string, unknown> = {};

// 0. roadness basics
assert.ok(roadness(112, 114, 117) > 0.95 && roadness(78, 114, 54) < 0.1 && roadness(196, 168, 120) < 0.2 && roadness(240, 240, 240) < 0.1 && roadness(10, 10, 10) === 0);

// 1. Curvy road, two-lane width (10 m), with a grey look-alike 90 m away and a tan field: aligned path follows the road.
{
  const k0 = 0.2, k1 = 2.7;
  const res = alignWindow(poly, n, k0, k1, scene({ halfWidth: 5, withRoad: true, lot: true }), { roadWidthM: 9, rightShiftM: 0 });
  assert.ok(res.ok, `window accepted (${res.reason})`);
  const before = err(res.origLat, res.origLon), after = err(res.lat, res.lon);
  report.twoLane = { before, after, coverage: +res.coverage.toFixed(2), gain: +res.gain.toFixed(2), maxOffsetM: Math.round(res.maxAbsOffsetM) };
  assert.ok(before.median > 18, `the generalized line is visibly off the road (${before.median.toFixed(1)} m)`);
  assert.ok(after.median < 4.5 && after.p90 < 9 && after.max < 16, `aligned path on the road: ${JSON.stringify(after)}`);
}
// 2. Divided freeway: two 11 m carriageways 14 m apart (centres ±12.5 m). The line runs down the median; the matcher
//    must land on the RIGHT-hand carriageway (heading east → south side) without being told the offset.
{
  const slope = (x: number) => (roadY(x + 1) - roadY(x - 1)) / 2;
  const signedRight = (x: number, y: number) => (roadY(x) - y) * Math.cos(Math.atan(slope(x))); // metres to the right of the centreline
  const freeway: RgbSampler = (lat, lon, out) => { const x = toX(lon), y = toY(lat), d = signedRight(x, y); let c = field(x, y); if (Math.abs(Math.abs(d) - 12.5) <= 5.5) c = grey(x, y); out[0] = c[0]; out[1] = c[1]; out[2] = c[2]; return true; };
  const res = alignWindow(poly, n, 3.4, 5.9, freeway, { roadWidthM: 24, rightShiftM: 0, dual: { cw: 11, gaps: [3, 8, 14, 20, 28, 40] } });
  assert.ok(res.ok, `freeway window accepted (${res.reason})`);
  const e: number[] = []; let left = 0;
  for (let j = 0; j < res.lat.length; j++) { const d = signedRight(toX(res.lon[j]), toY(res.lat[j])); e.push(Math.abs(d - 12.5)); if (d < 0) left++; }
  e.sort((a, b) => a - b);
  report.freeway = { medianErrToRightCarriagewayM: +e[e.length >> 1].toFixed(2), p90M: +e[Math.floor(e.length * 0.9)].toFixed(2), samplesOnLeftCarriageway: left };
  assert.ok(e[e.length >> 1] < 3 && e[Math.floor(e.length * 0.9)] < 7 && left === 0, `right-hand carriageway found: ${JSON.stringify(report.freeway)}`);
}
// 3. No road in the picture (plain farmland): rejected, geometry untouched.
{
  const res = alignWindow(poly, n, 0.2, 2.7, scene({ halfWidth: 5, withRoad: false }), { roadWidthM: 9, rightShiftM: 0 });
  assert.equal(res.ok, false); assert.equal(res.reason, 'NO_EVIDENCE'); assert.equal(res.lat.length, 0);
  report.noRoad = res.reason;
}
// 4. Imagery missing for a third of the window: reported as NO_IMAGERY (retry later), never guessed.
{
  const res = alignWindow(poly, n, 0.2, 2.7, scene({ halfWidth: 5, withRoad: true, missing: (x) => x > 900 && x < 2000 }), { roadWidthM: 9, rightShiftM: 0 });
  assert.equal(res.ok, false); assert.equal(res.reason, 'NO_IMAGERY');
  report.missingTiles = res.reason;
}
// 5. Two consecutive windows join without a step when the second is seeded with the first's last offset.
{
  const s = scene({ halfWidth: 5, withRoad: true });
  const a = alignWindow(poly, n, 0.2, 2.2, s, { roadWidthM: 9, rightShiftM: 0 });
  assert.ok(a.ok);
  const b = alignWindow(poly, n, 2.2, 4.2, s, { roadWidthM: 10, rightShiftM: 0, startPoint: { lat: a.lat[a.lat.length - 1], lon: a.lon[a.lon.length - 1] } });
  assert.ok(b.ok);
  const step = Math.abs(a.offsetM[a.offsetM.length - 1] - b.offsetM[0]);
  const gap = Math.hypot((toX(a.lon[a.lon.length - 1]) - toX(b.lon[0])), (toY(a.lat[a.lat.length - 1]) - toY(b.lat[0])));
  report.chain = { offsetStepM: +step.toFixed(2), seamGapM: +gap.toFixed(2) };
  assert.ok(step < 5 && gap < 22, `windows join: step ${step.toFixed(1)} m, gap ${gap.toFixed(1)} m`);
}
// 6. Partial evidence (road disappears under "trees" for 150 m): the gap is bridged, not jumped.
{
  const base = scene({ halfWidth: 5, withRoad: true });
  const trees: RgbSampler = (lat, lon, out) => { const x = toX(lon); if (!base(lat, lon, out)) return false; if (x > 1000 && x < 1150) { out[0] = 70; out[1] = 105; out[2] = 50; } return true; };
  const res = alignWindow(poly, n, 0.2, 2.7, trees, { roadWidthM: 9, rightShiftM: 0 });
  assert.ok(res.ok, `window with a short gap accepted (${res.reason})`);
  const after = err(res.lat, res.lon);
  report.gap = after;
  assert.ok(after.median < 6 && after.p90 < 14, `gap bridged: ${JSON.stringify(after)}`);
}
fs.mkdirSync('test-results', { recursive: true });
fs.writeFileSync('test-results/imagery-route-align-synthetic.json', JSON.stringify({ passed: true, checkedAt: new Date().toISOString(), routeKm: +total.toFixed(2), note: 'Synthetic raster with known road; proves the algorithm and its rejection rules, not performance on real imagery (see imagery-route-align-real.json).', ...report }, null, 1) + '\n');
console.log(JSON.stringify(report));
console.log('PASS imagery route alignment (synthetic): follows curves, ignores look-alikes, rejects no-road / missing imagery, joins windows, bridges short gaps');
