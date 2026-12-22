/** OSM corridor codec and centreline snapping: pure functions, synthetic roads with known truth. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { decodeCorridor, encodeCorridor, CorridorSet, type CorridorPiece } from '../src/reference/engine/osmCorridor';
import { snapWindowToCorridors } from '../src/reference/engine/imageryRouteAlign';

const LAT0 = 37.25, LON0 = -80.2, M = 111_320, COS = Math.cos(LAT0 * Math.PI / 180);
const toLat = (y: number) => LAT0 + y / M, toLon = (x: number) => LON0 + x / (M * COS);
const roadY = (x: number) => 90 * Math.sin(x / 700);
const report: Record<string, unknown> = {};

// 1. Codec: lossless at 1e-6°, byte-identical re-encode, and compact
{
  const n = 4000, lat = new Float64Array(n), lon = new Float64Array(n);
  for (let i = 0; i < n; i++) { lat[i] = Math.round((37.1 + i * 0.00003 + Math.sin(i / 90) * 0.001) * 1e6) / 1e6; lon[i] = Math.round((-80.4 + i * 0.00004 + Math.cos(i / 70) * 0.0012) * 1e6) / 1e6; }
  const bytes = encodeCorridor(lat, lon);
  const back = decodeCorridor(bytes);
  for (let i = 0; i < n; i++) { assert.equal(back[i * 2], lat[i]); assert.equal(back[i * 2 + 1], lon[i]); }
  assert.deepEqual(encodeCorridor(back.filter((_, k) => k % 2 === 0), back.filter((_, k) => k % 2 === 1)), bytes, 'byte-identical re-encode');
  report.codec = { points: n, bytes: bytes.length, bytesPerPoint: +(bytes.length / n).toFixed(2) };
  assert.ok(bytes.length / n < 4, 'under 4 bytes per point');
}

// 2. Snapping: a generalized line 30 m off a curvy road (road on the right) is pulled onto the road
const truthPts = (offsetY: number, x0 = 0, x1 = 3000, step = 3) => {
  const lat: number[] = [], lon: number[] = [];
  for (let x = x0; x <= x1; x += step) { lat.push(toLat(roadY(x) + offsetY)); lon.push(toLon(x)); }
  return { lat, lon };
};
function sampleFrame(lat: number[], lon: number[]) {
  const J = lat.length, tE = new Float64Array(J), tN = new Float64Array(J), nE = new Float64Array(J), nN = new Float64Array(J);
  for (let j = 0; j < J; j++) {
    const a = Math.max(0, j - 2), b = Math.min(J - 1, j + 2), cos = Math.cos(lat[j] * Math.PI / 180);
    const dE = (lon[b] - lon[a]) * M * cos, dN = (lat[b] - lat[a]) * M, L = Math.hypot(dE, dN) || 1;
    tE[j] = dE / L; tN[j] = dN / L; nE[j] = tN[j]; nN[j] = -tE[j];
  }
  return { tE, tN, nE, nN };
}
function distToPts(la: number, lo: number, pts: { lat: number[]; lon: number[] }) {
  let best = 1e9; for (let i = 0; i < pts.lat.length; i++) best = Math.min(best, Math.hypot((pts.lat[i] - la) * M, (pts.lon[i] - lo) * M * Math.cos(la * Math.PI / 180))); return best;
}
{
  const road = truthPts(0);
  const gen = truthPts(30); // generalized line 30 m north of the road → road is on the RIGHT (south) of travel
  const f = sampleFrame(gen.lat, gen.lon);
  const piece: CorridorPiece = { id: 'truth', lat: Float64Array.from(road.lat), lon: Float64Array.from(road.lon), bbox: [Math.min(...road.lat), Math.min(...road.lon), Math.max(...road.lat), Math.max(...road.lon)] };
  const set = new CorridorSet([piece]);
  const s = set.snap(gen.lat, gen.lon, f.tE, f.tN, f.nE, f.nN, 40);
  const errs: number[] = [], sides: number[] = [];
  for (let j = 0; j < gen.lat.length; j++) if (s.found[j]) { errs.push(distToPts(s.lat[j], s.lon[j], road)); sides.push(s.side[j]); }
  errs.sort((a, b) => a - b); sides.sort((a, b) => a - b);
  const med = errs[errs.length >> 1], p90 = errs[Math.floor(errs.length * 0.9)];
  report.roadRight = { coverage: s.found.reduce((a, b) => a + b, 0) / gen.lat.length, medianErrM: +med.toFixed(2), p90ErrM: +p90.toFixed(2), medianSideM: +sides[sides.length >> 1].toFixed(1) };
  assert.ok(med < 1.5 && p90 < 3, `snapped onto the centreline: ${JSON.stringify(report.roadRight)}`);
  assert.ok(Math.abs(sides[sides.length >> 1] - 30) < 2, 'side reports the true 30 m offset (positive = right)');
}
// 3. Road on the LEFT of the line (generalized line 30 m south of the road)
{
  const road = truthPts(0), gen = truthPts(-30);
  const f = sampleFrame(gen.lat, gen.lon);
  const set = new CorridorSet([{ id: 'left', lat: Float64Array.from(road.lat), lon: Float64Array.from(road.lon), bbox: [0, 0, 0, 0] }]);
  const s = set.snap(gen.lat, gen.lon, f.tE, f.tN, f.nE, f.nN, 40);
  const errs: number[] = []; for (let j = 0; j < gen.lat.length; j++) if (s.found[j]) errs.push(distToPts(s.lat[j], s.lon[j], road));
  errs.sort((a, b) => a - b);
  report.roadLeft = { medianErrM: +errs[errs.length >> 1].toFixed(2) };
  assert.ok(errs[errs.length >> 1] < 1.5, 'single road on the left still followed');
}
// 4. Divided highway: two carriageways 12 m either side of the centre; the line runs down the median.
//    The right-hand (southbound-of-travel) carriageway must be chosen, side ≈ +12.
{
  const south = truthPts(-12), north = truthPts(12), centre = truthPts(0);
  const f = sampleFrame(centre.lat, centre.lon);
  const set = new CorridorSet([
    { id: 'R', lat: Float64Array.from(south.lat), lon: Float64Array.from(south.lon), bbox: [0, 0, 0, 0] },
    { id: 'L', lat: Float64Array.from(north.lat), lon: Float64Array.from(north.lon), bbox: [0, 0, 0, 0] },
  ]);
  const s = set.snap(centre.lat, centre.lon, f.tE, f.tN, f.nE, f.nN, 40);
  const sides: number[] = []; const errR: number[] = [];
  for (let j = 0; j < centre.lat.length; j++) if (s.found[j]) { sides.push(s.side[j]); errR.push(distToPts(s.lat[j], s.lon[j], south)); }
  sides.sort((a, b) => a - b); errR.sort((a, b) => a - b);
  report.dividedRight = { medianSideM: +sides[sides.length >> 1].toFixed(1), medianErrToRightCarriagewayM: +errR[errR.length >> 1].toFixed(2) };
  assert.ok(Math.abs(sides[sides.length >> 1] - 12) < 2 && errR[errR.length >> 1] < 1.5, `right-hand carriageway chosen: ${JSON.stringify(report.dividedRight)}`);
}
// 5. Coverage rule: half a window covered → rejected (not guessed); fully covered → accepted and bounded
{
  const gen = truthPts(30, 0, 3000, 10);
  const pts = (x0: number, x1: number) => truthPts(0, x0, x1, 3);
  const half = new CorridorSet([{ id: 'half', ...pts(0, 1200), lat: Float64Array.from(pts(0, 1200).lat), lon: Float64Array.from(pts(0, 1200).lon), bbox: [0, 0, 0, 0] }]);
  const full = new CorridorSet([{ id: 'full', lat: Float64Array.from(pts(0, 3000).lat), lon: Float64Array.from(pts(0, 3000).lon), bbox: [0, 0, 0, 0] }]);
  // build a generalized polyline (Float32Array lat,lon,ele,km) from gen
  const poly = new Float32Array(gen.lat.length * 4); let km = 0;
  gen.lat.forEach((la, i) => { if (i) km += Math.hypot((la - gen.lat[i - 1]) * M, (gen.lon[i] - gen.lon[i - 1]) * M * Math.cos(la * Math.PI / 180)) / 1000; poly[i * 4] = la; poly[i * 4 + 1] = gen.lon[i]; poly[i * 4 + 2] = 300; poly[i * 4 + 3] = km; });
  const total = km;
  const rHalf = snapWindowToCorridors(poly, gen.lat.length, 0.1, Math.min(total, 2.6), half);
  const rFull = snapWindowToCorridors(poly, gen.lat.length, 0.1, Math.min(total, 2.6), full);
  assert.equal(rHalf.ok, false); assert.equal(rHalf.reason, 'NO_CORRIDOR');
  assert.ok(rFull.ok && rFull.maxAbsOffsetM < 40, `full coverage accepted, bounded offsets (${rFull.maxAbsOffsetM.toFixed(1)} m)`);
  report.coverageRule = { halfCovered: rHalf.reason, fullCoveredMaxOffsetM: +rFull.maxAbsOffsetM.toFixed(1) };
}
fs.mkdirSync('test-results', { recursive: true });
fs.writeFileSync('test-results/osm-corridor-synthetic.json', JSON.stringify({ passed: true, checkedAt: new Date().toISOString(), note: 'Synthetic centrelines with known truth; proves codec losslessness and snapping rules, not real-road accuracy (see osm-corridor-held-out.json).', ...report }, null, 1) + '\n');
console.log(JSON.stringify(report));
console.log('PASS OSM corridor: lossless codec, centreline snapping (both sides), right carriageway on divided roads, coverage rule');
