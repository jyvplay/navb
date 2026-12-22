import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mergeBuildingFootprints } from '../src/lib/mergeBuildingFootprints';
import { decodeFootprintRows, encodeFootprintRows } from '../src/reference/engine/buildingCodec';
import { buildingDisplayHeight, osmBuildingDimensions, parseLengthMetres } from '../src/reference/engine/buildingGeometry';
import type { FootprintRow } from '../src/lib/residentialFootprints';
import { visibleBuildingCells } from '../src/reference/engine/neighborhoodBuildings';

const ring = (x: number, y: number, side = 1000) => [y, x, y, x + side, y + side, x + side, y + side, x, y, x];
const osm: FootprintRow[] = [
  [10, { building: 'house' }, ring(100000, 200000)],
  [11, { building: 'apartments', height: '265' }, ring(103000, 200000)],
  [12, { building: 'office', 'building:levels': '12' }, ring(106000, 200000)],
  [13, { 'building:part': 'yes' }, ring(109000, 200000)],
];
const fema: FootprintRow[] = [
  [-1, { building: 'house', source: 'FEMA_ORNL', height: '9.87654' }, ring(100000, 200000)],
  [-2, { building: 'house', height: '30' }, ring(103000, 200000)],
  [-3, { building: 'house', height: '30' }, ring(106000, 200000)],
  [-4, { building: 'house', height: '30' }, ring(109000, 200000)],
  [-5, { building: 'house', height: '5' }, ring(115000, 200000)],
];
const before = JSON.stringify(osm);
const merged = mergeBuildingFootprints(osm, fema);
assert.equal(JSON.stringify(osm), before, 'source OSM is immutable');
assert.equal(merged.enriched, 1); assert.equal(merged.added, 1);
assert.equal(merged.rows[0][1].height, '9.87654');
assert.equal(merged.rows[0][1]['height:source'], 'FEMA_ORNL');
assert.equal(merged.rows[1][1].height, '265', 'mapped high-rise height is never rescaled or overwritten');
assert.equal(merged.rows[2][1].height, undefined, 'mapped levels take precedence');
assert.equal(merged.rows[3][1].height, undefined, 'parts do not inherit an ambiguous whole-building height');
assert.deepEqual(decodeFootprintRows(encodeFootprintRows(merged.rows)), merged.rows, 'IDs, exact source tags and integer geometry survive WNB1');
assert.equal(parseLengthMetres('100 ft'), 30.48);
assert.equal(osmBuildingDimensions({ building: 'apartments', height: '265' }).heightM, 265);
assert.equal(buildingDisplayHeight(265, 'height', true, 'apartments'), 265);
assert.equal(buildingDisplayHeight(0, 'unknown', true, 'house'), 4.5);
assert.ok(visibleBuildingCells(25.76, -80.19, 0, true, 6, true).length <= 6, 'Series 6 footprint fan stays bounded');
const renderer = fs.readFileSync('src/reference/engine/perspective3d.ts', 'utf8');
const pass = renderer.slice(renderer.indexOf('// 5. Mapped building footprints'), renderer.indexOf('const addBuilding =', renderer.indexOf('// 5. Mapped building footprints')));
assert.match(pass, /ctx\.rect\(0,\s*0,\s*w,\s*h\)/, 'both GPU and Canvas buildings can extend above the horizon');
assert.doesNotMatch(pass, /ctx\.rect\(0,\s*hy,\s*w,\s*h\s*-\s*hy\)/);
console.log('PASS height units, conservative source matching, exact WNB1 round-trip and full building viewport');
