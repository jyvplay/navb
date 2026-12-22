#!/usr/bin/env node
// Focused lossless city-sector codec regression, independent of unavailable city binaries.
import { strict as assert } from 'node:assert';
import { encodeCity, decodeCity } from './lib/city-codec.mjs';
import { decodeCitySectorBytes } from '../src/reference/engine/cityCodec.ts';

const fixture = {
  id: 'codec_precision', name: 'OSM city sector', subtitle: 'high precision IDs',
  cLat: 38.889, cLon: -77.035, bbox: [38.88, -77.05, 38.9, -77.01],
  strings: ['', 'Maryland Avenue', 'asphalt', 'name|turn:lanes'],
  roadCoordsB64: Buffer.from(new Int16Array([0, 0, 124, 80, 124, 80, 400, 81]).buffer).toString('base64'),
  roadMeta: [[2, 1, 0, 1, 0, 0, 0, 3, 0, 0, 40], [2, 1, 0, 1, 0, 0, 0, 2, 3, 1, 30]],
  roadOsmIds: [1234567890123, Number.MAX_SAFE_INTEGER - 1],
  bldgCoordsB64: Buffer.from([1, 2, 3, 4]).toString('base64'),
  bldgMeta: [[4, 12, 0]], bldgOsmIds: [12345678901],
  bldgHeightSources: ['height'], waterCoordsB64: '', waterMeta: [], pois: [['fuel', 'Stop', '', 38.89, -77.03]],
  controls: [[38.89, -77.03, 2]], controlsSurveyed: true,
};
const packed = encodeCity(fixture);
assert.deepEqual(decodeCity(packed), fixture, 'Node decoder must preserve every sector field');
assert.deepEqual(decodeCitySectorBytes(Buffer.from(packed, 'base64')), fixture, 'browser decoder must preserve every sector field');
const reverseIds = { ...fixture, roadOsmIds: [Number.MAX_SAFE_INTEGER - 1, 1234567890123] };
const packedReverse = encodeCity(reverseIds);
assert.deepEqual(decodeCitySectorBytes(Buffer.from(packedReverse, 'base64')), reverseIds, 'negative ID deltas must not truncate');
assert.throws(() => encodeCity({ ...fixture, roadOsmIds: [Number.MAX_SAFE_INTEGER + 1] }), /way ID/);
for (const version of [3, 4]) {
  const packed = encodeCity(reverseIds, version);
  assert.deepEqual(decodeCity(packed), reverseIds);
  assert.deepEqual(decodeCitySectorBytes(Buffer.from(packed, 'base64')), reverseIds);
}
assert.throws(() => encodeCity({ ...fixture, roadCoordsB64: '' }, 4), /Coordinate count/);
console.log('PASS city v3 and v4: exact coordinates, full safe-integer OSM IDs, fields, and negative deltas');
