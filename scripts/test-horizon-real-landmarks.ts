import assert from 'node:assert/strict';
import { landmarksNear } from '../src/reference/engine/ground3d';
import {
  findTop3HorizonPeaks2D,
  resetHorizonTrackingForTest,
} from '../src/reference/engine/horizonPeak';

const center = { lat: 39.755, lon: -105.22 };
const project = (lat: number, lon: number): [number, number] => [
  150 + (lon - center.lon) * 220,
  125 - (lat - center.lat) * 220,
];
const landmarks = (lat: number, lon: number, radiusKm: number) => landmarksNear(lat, lon, radiusKm);
const realPeaks = (dem: (lat: number, lon: number) => number | null) => findTop3HorizonPeaks2D(
  39.65, -105.8, 40.4, -104.8,
  center.lat, center.lon, 300, 250, project, dem, landmarks, 1_000,
);

resetHorizonTrackingForTest();
const recordedOnly = realPeaks(() => null);
assert.equal(recordedOnly.length, 3, 'three distinct recorded summit elevations should be visible without DEM coverage');
assert.equal(recordedOnly[0].name, 'Longs Peak');
assert.ok(recordedOnly.some((p) => p.name === 'Indian Mountain' && p.eleM === 2219), 'parse viewpoint POI label elevation');
assert.ok(recordedOnly.some((p) => p.name === 'South Table Mountain' && p.eleM === 1925), 'parse a second viewpoint label elevation');
assert.equal(new Set(recordedOnly.map((p) => p.name.toLowerCase())).size, 3, 'same summit from Natural Earth/GNIS must not occupy two ranks');

resetHorizonTrackingForTest();
const demFallback = realPeaks((lat, lon) => 900 + Math.round((lat - 35) * 80 + Math.abs(lon) * 0.1));
assert.equal(demFallback.length, 3, 'named summits with absent source elevation should use actual DEM samples');
assert.ok(demFallback.every((p) => p.eleM > 0 && Number.isFinite(p.eleM)));

console.log(`PASS real horizon landmarks: ${recordedOnly.map((p) => `${p.rank}:${p.name} ${p.eleM}m`).join(' · ')}; DEM fallback produced ${demFallback.length} ranked peaks.`);
