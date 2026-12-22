import assert from 'node:assert/strict';
import {
  findTop3HorizonPeaks3D,
  formatTop3PeaksSummary,
  resetHorizonTrackingForTest,
} from '../src/reference/engine/horizonPeak';

/** Deterministic 447 m/s horizon-rank regression (not a watch/GPU test). */
const peaks = [
  { name: 'Test Peak A', cat: 'peak', lat: 39.900, lon: -105.100, ele: 3200, pop: 0, imp: 5 },
  { name: 'Test Peak B', cat: 'peak', lat: 39.850, lon: -105.150, ele: 2850, pop: 0, imp: 4 },
  { name: 'Test Peak C', cat: 'peak', lat: 39.950, lon: -105.050, ele: 2600, pop: 0, imp: 3 },
  // A real, higher tagged point enters as a possible rank-3 replacement.
  { name: 'Test Peak D', cat: 'peak', lat: 40.050, lon: -105.200, ele: 2800, pop: 0, imp: 4 },
];
const landmarks = (lat: number) => (lat > 39.702 ? peaks : peaks.slice(0, 3)) as never;
const mockDem = () => null;

function projectFrom(cameraLat: number, cameraLon: number, lat: number, lon: number): [number, number, number] | null {
  const east = (lon - cameraLon) * 111_320 * Math.cos(cameraLat * Math.PI / 180);
  const north = (lat - cameraLat) * 111_320;
  const depth = north; // northbound view, so peaks behind the camera are not projected.
  if (depth < 120) return null;
  const bearing = Math.atan2(east, north) * 180 / Math.PI;
  const x = 150 + bearing * 2;
  const y = 142 + Math.min(24, Math.hypot(east, north) / 3_000);
  return [x, y, depth];
}

resetHorizonTrackingForTest();
const speedMps = 447; // about 1,000 mph, representative Mach-class demo motion.
const dtMs = 50;
let initialIds = '';
let changesBeforeConfirmation = 0;
let promotions = 0;
let pendingArrowSeen = false;
let maxPixelStep = 0;
let previousXY = new Map<string, [number, number]>();
let stableSummary = '';
let lastIds = '';

for (let frame = 0; frame <= 100; frame++) {
  const now = frame * dtMs;
  const seconds = now / 1000;
  const camLat = 39.700 + speedMps * seconds / 111_320;
  const camLon = -105.200;
  const visible = findTop3HorizonPeaks3D(
    camLat,
    camLon,
    0,
    300,
    400,
    120,
    (lat, lon) => projectFrom(camLat, camLon, lat, lon),
    mockDem,
    landmarks,
    now,
  );
  const ids = visible.map((peak) => peak.id).join('|');
  const summary = formatTop3PeaksSummary(visible, 'imperial');
  if (frame === 0) {
    initialIds = ids;
    stableSummary = summary;
  }
  if (now < 2_000 && ids !== initialIds) changesBeforeConfirmation++;
  if (now >= 2_100 && ids !== lastIds && ids !== initialIds) promotions++;
  if (summary !== stableSummary && now < 2_000) changesBeforeConfirmation++;
  if (visible.some((peak) => peak.nextRank === 3 && peak.nextName === 'Test Peak D')) pendingArrowSeen = true;

  for (const peak of visible) {
    const old = previousXY.get(peak.id);
    if (old) maxPixelStep = Math.max(maxPixelStep, Math.hypot(peak.sx - old[0], peak.sy - old[1]));
    previousXY.set(peak.id, [peak.sx, peak.sy]);
  }
  lastIds = ids;
}

assert.equal(changesBeforeConfirmation, 0, 'rank/name must stay stable until the challenger survives the 2 s gate');
assert.ok(pendingArrowSeen, 'pending higher peak must get a rank-coloured forewarning target');
assert.equal(promotions, 1, `expected one confirmed rank promotion, observed ${promotions}`);
assert.ok(lastIds.includes('peak:40.05000:-105.20000:test peak d'), 'the confirmed higher peak should own rank 3');
assert.ok(maxPixelStep < 15, `screen projection jumped ${maxPixelStep.toFixed(1)} px between 50 ms frames`);

console.log(`PASS horizon stability: 447 m/s single-direction travel; no pre-confirmation swaps; one 2 s confirmed promotion; forewarning arrow; max ${maxPixelStep.toFixed(2)} px / 50 ms.`);
