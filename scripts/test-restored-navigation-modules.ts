import fs from 'node:fs';
import { streetSignStyle } from '../src/reference/engine/streetSignStyle';
import { createInfrastructureModel } from '../src/reference/engine/infrastructureModels';
import { normalizeVehicleEnvelope } from '../src/reference/engine/vehicleEnvelope';
import { conservativeCornerInputs, PUBLISHED_SKIDPAD_TESTS, publishedSkidpadTest, SKIDPAD_REVIEW_DATE } from '../src/reference/engine/skidpadEvidence';
import { computeDisplayReliefM, reliefAttenuation, makeGroundFrame, setGroundMotion } from '../src/reference/engine/groundFrame';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { decodePoiPack } from '../src/reference/engine/poiPack';
import { parseSeamTable, routeBestSegmented, seamChains } from '../src/reference/engine/seamRouter';
import type { SignedRoadGraph, SignedRoute } from '../src/reference/engine/geofabrikGraph';
import type { GeofabrikRegionCatalog } from '../src/reference/engine/tigerStreets';

function varint(value: number): number[] {
  assert.ok(Number.isSafeInteger(value) && value >= 0);
  const bytes: number[] = [];
  while (value >= 128) {
    bytes.push((value % 128) | 0x80);
    value = Math.floor(value / 128);
  }
  bytes.push(value);
  return bytes;
}

function zigzag(value: number): number {
  return value >= 0 ? value * 2 : -value * 2 - 1;
}

function buildPoiFixture(): Uint8Array {
  const latitude = Math.round(40.1234567 * 10_000_000);
  const longitude = Math.round(-73.9876543 * 10_000_000);
  const sections = [
    Uint8Array.from(varint(zigzag(2468))),
    Uint8Array.from(varint(5 * 2 + 1)), // place_of_worship, closed way
    Uint8Array.from(varint(zigzag(latitude))),
    Uint8Array.from(varint(zigzag(longitude))),
    Uint8Array.from(varint(1)),
    Uint8Array.from(varint(1)),
    Uint8Array.from(varint(1)),
    Uint8Array.from(varint(1)),
    Uint8Array.from(varint(0)),
    new TextEncoder().encode('Golden Meeting House'),
    new TextEncoder().encode('12'),
    new TextEncoder().encode('12 Main St'),
  ];
  const header = Buffer.from(JSON.stringify({
    format: 'WNP1', version: 1, region: 'golden-test', count: 1,
    subs: ['university','college','bar','pub','nightclub','place_of_worship'],
    streets: ['', 'Main St'], cities: ['', 'Golden'], postcodes: ['', '80401'],
    religions: ['', 'christian'], denominations: [''],
  }));
  const sectionBytes = sections.flatMap((section) => [...varint(section.length), ...section]);
  const raw = Buffer.alloc(8 + header.length + sectionBytes.length);
  raw.write('WNP1', 0, 'ascii');
  raw.writeUInt32LE(header.length, 4);
  header.copy(raw, 8);
  Buffer.from(sectionBytes).copy(raw, 8 + header.length);
  return new Uint8Array(deflateRawSync(raw));
}

async function main(): Promise<void> {
const pack = decodePoiPack(buildPoiFixture());
assert.equal(pack.region, 'golden-test');
assert.equal(pack.count, 1);
assert.equal(pack.osmId[0], 2468);
assert.equal(pack.isWay[0], 1);
assert.equal(pack.subs[pack.sub[0]], 'place_of_worship');
assert.ok(Math.abs(pack.lat[0] - 40.1234567) < 1e-7);
assert.ok(Math.abs(pack.lon[0] + 73.9876543) < 1e-7);
assert.equal(pack.names[0], 'Golden Meeting House');
assert.equal(pack.houseNumbers[0], '12');
assert.equal(pack.streets[pack.street[0]], 'Main St');
assert.equal(pack.cities[pack.city[0]], 'Golden');
assert.equal(pack.postcodes[pack.postcode[0]], '80401');
assert.equal(pack.religions[pack.religion[0]], 'christian');
assert.throws(() => decodePoiPack(new Uint8Array([1, 2, 3, 4])), Error);

const sha = (letter: string) => letter.repeat(64);
const seamJson = {
  version: 1,
  shards: { a: sha('a'), b: sha('b'), c: sha('c') },
  pairs: [
    { a: 'a', b: 'b', x: [101, 0, 50_000, 16] },
    { a: 'b', b: 'c', x: [202, 500_000, 500_000, 16] },
  ],
};
const seams = parseSeamTable(seamJson);
assert.ok(seams);
const rows: Pick<GeofabrikRegionCatalog, 'id' | 'sha256' | 'bbox'>[] = [
  { id: 'a', sha256: sha('a'), bbox: [-1, -1, 0.1, 0.1] },
  { id: 'b', sha256: sha('b'), bbox: [-0.1, 0, 0.52, 0.52] },
  { id: 'c', sha256: sha('c'), bbox: [0.4, 0.4, 0.7, 0.7] },
];
const origin = { lat: 0, lon: -0.05 };
const destination = { lat: 0.55, lon: 0.5 };
const chains = seamChains(seams, rows, origin, destination);
assert.deepEqual(chains[0], ['a', 'b', 'c']);
assert.deepEqual(seamChains(seams, rows, destination, origin), []);

const routeLeg = (graph: SignedRoadGraph, from: { lat: number; lon: number }, to: { lat: number; lon: number }): SignedRoute => {
  const wayIds = graph.region === 'a' ? [101] : graph.region === 'b' ? [101, 202] : [202];
  const distanceKm = Math.hypot(to.lat - from.lat, to.lon - from.lon) * 111;
  return {
    ok: true, distanceKm, durationMin: distanceKm / 40, points: [{ ...from }, { ...to }],
    wayIds, roadNames: ['Fixture road'], snapFromM: 0, snapToM: 0, nodesExpanded: 1, computeMs: 1,
    turnRestrictionsEnforced: true,
  };
};
const planned = await routeBestSegmented(seams, chains, origin, destination, {
  candidates: 2,
  routeLeg,
  load: async (id) => ({ region: id } as SignedRoadGraph),
});
assert.ok(planned);
assert.deepEqual(planned.chain, ['a', 'b', 'c']);
assert.equal(planned.route.joinedRegions?.length, 3);
assert.equal(planned.route.turnRestrictionsEnforced, true);
assert.ok(planned.route.points.length >= 4);
assert.equal(normalizeVehicleEnvelope(null, 'porsche-911-992').topMph, null, 'generic multi-year sprite is not the tested 2020 Carrera');
assert.equal(normalizeVehicleEnvelope(null, 'unknown-trim').topMph, null);
assert.equal(normalizeVehicleEnvelope({ lateralG: 8, topMph: -5 }, 'unknown').lateralG, 0.18);
assert.equal(normalizeVehicleEnvelope(null, 'ford-f150').lateralG, 0.15);
assert.equal(normalizeVehicleEnvelope({ skidpadTestId: 'cd-2020-911-carrera-pdk' }, 'ford-f150').skidpadTestId, null, 'wrong car cannot inherit another trim test');
assert.equal(SKIDPAD_REVIEW_DATE, '2026-12-14');
assert.equal(PUBLISHED_SKIDPAD_TESTS.length, 6);
assert.equal(publishedSkidpadTest('porsche-911-992', 'cd-2020-911-carrera-pdk')?.measuredG, 1.08);
const unknownModel = conservativeCornerInputs('ford-f150', normalizeVehicleEnvelope(null, 'ford-f150'));
assert.equal(unknownModel.matchedTest, null);
assert.equal(unknownModel.effectiveG, 0.15);
assert.equal(unknownModel.demoTopMph, null);
const confirmedRaptor = conservativeCornerInputs('ford-f150', normalizeVehicleEnvelope({ skidpadTestId: 'cd-2024-f150-raptor-r', lateralG: 0.18 }, 'ford-f150'));
assert.equal(confirmedRaptor.matchedTest?.measuredG, 0.69);
assert.equal(confirmedRaptor.measuredCapG, 0.138);
assert.equal(confirmedRaptor.effectiveG, 0.138);
assert.equal(confirmedRaptor.demoTopMph, 114);
const confirmedCarrera = conservativeCornerInputs('porsche-911-992', normalizeVehicleEnvelope({ skidpadTestId: 'cd-2020-911-carrera-pdk', lateralG: 0.18 }, 'porsche-911-992'));
assert.equal(confirmedCarrera.matchedTest?.measuredG, 1.08);
assert.equal(confirmedCarrera.effectiveG, 0.18, 'published dry peak never raises conservative comfort input');
assert.equal(confirmedCarrera.demoTopMph, 182);
const standard = streetSignStyle(39.75, -105.22, 'Washington Avenue', '2026-12-14');
assert.equal(standard.locallyVerified, false);
assert.equal(standard.foreground, '#ffffff');
const evidence = [{ street: 'Fixture Road', bbox: [0, 0, 1, 1] as const, color: 'blue' as const, sourceUrl: 'https://example.test/evidence', observedOn: '2026-01-01', validThrough: '2026-12-31' }];
assert.equal(streetSignStyle(0.5, 0.5, 'Fixture Road', '2026-06-01', evidence).locallyVerified, true);
assert.equal(streetSignStyle(0.5, 0.5, 'Fixture Road', '2027-01-01', evidence).locallyVerified, false);
for (const distance of [0, 20, 40, 100, 240, 1000]) assert.equal(reliefAttenuation(distance), 1);
for (const speed of [0, 30, 343, 447]) assert.equal(setGroundMotion(speed, 1000), 0);
assert.equal(computeDisplayReliefM(makeGroundFrame(1000, 1), 0, 1010), 10);
const renderer = fs.readFileSync('src/reference/engine/perspective3d.ts', 'utf8');
assert.ok(!renderer.includes('sampleBridgeCorridorElevation('), 'ordinary roads must not inherit synthetic valley bridge lift');
assert.ok(fs.readFileSync('src/reference/engine/ground3dWebGL.ts', 'utf8').includes('float att = 1.0;'), 'CPU and GPU must both avoid a flattening bubble');
for (const kind of ['overpass', 'toll-station'] as const) {
  const model = createInfrastructureModel(kind, 39.75, -105.22);
  assert.match(model.name, /Illustration/);
  assert.ok(model.faces.length / 3 < 200);
  assert.ok(model.vertices.every(Number.isFinite));
  assert.ok(model.faces.every(i => Number.isInteger(i) && i >= 0 && i < model.vertices.length / 3));
}
console.log('PASS WNP1 decode, directed seam routing, vehicle settings, dated sign evidence, no-bubble terrain and low-poly infrastructure.');
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
