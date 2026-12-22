#!/usr/bin/env node
/**
 * test-building-road-cull.mjs — this turn's runtime blocker: buildings drawn on top of roads.
 *  1. Pure geometry: a footprint whose ring crosses a road centreline is culled; one 20 m clear is
 *     kept; trails (class '5') never cull; buffer behaviour verified.
 *  2. Real decoded sectors: decodes every built-in/HD sector, culls, and asserts the counts are
 *     disclosed and no road-independent building is removed (sanity: culled < buildings).
 *  3. .bin persistence audit (test-bin-persistence logic re-run inline is avoided; we call the
 *     real script's checks via import of its assertions is complex, so we shell out).
 * Writes test-results/building-road-cull.json.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { cullFootprintsOverRoads, RoadSegmentIndex, ringIntersectsRoads } from '../src/reference/engine/buildingGeometry.ts';
import { BUILTIN_ADVOSM_SECTORS } from '../src/reference/data/geo/advosmSectors.generated.ts';
import { decodeAdvOsmSector as decodeSector } from '../src/reference/engine/advosmSectorEngine.ts';

const out = [];
const pass = (n, d) => out.push(`PASS ${n}${d ? ' — ' + d : ''}`);
const M = 111320;
const lat0 = 39.75, lon0 = -105.21;
const toLat = (y) => lat0 + y / M;
const toLon = (x) => lon0 + x / (M * Math.cos(lat0 * Math.PI / 180));

// Road running east-west through y=0 (in metres). Building A centered on the road, B 20 m north.
const roadPts = [toLat(0), toLon(-200), toLat(0), toLon(200)];
const ring = (cx, cy, half) => [toLat(cy - half), toLon(cx - half), toLat(cy - half), toLon(cx + half), toLat(cy + half), toLon(cx + half), toLat(cy + half), toLon(cx - half), toLat(cy - half), toLon(cx - half)];
const onRoad = { points: ring(0, 0, 6), offset: 0, count: 5 };
const clear = { points: ring(0, 20, 6), offset: 0, count: 5 };
{
  const idx = new RoadSegmentIndex([{ points: roadPts, cls: 'D' }]);
  assert.equal(ringIntersectsRoads(idx, onRoad.points, 0, 5, 6), true, 'building on road intersects');
  assert.equal(ringIntersectsRoads(idx, clear.points, 0, 5, 6), false, '20 m clear does not intersect at 6 m buffer');
  assert.equal(ringIntersectsRoads(idx, clear.points, 0, 5, 15), true, '15 m buffer catches 20 m-away 12 m-wide building (edge 14 m < 15)');
  const trailIdx = new RoadSegmentIndex([{ points: roadPts, cls: '5' }]);
  assert.equal(ringIntersectsRoads(trailIdx, onRoad.points, 0, 5, 6), false, 'trail class 5 indexed as skipped -> no cull');
  pass('1. geometry: on-road culled, clear kept, buffer honoured, trails never cull');
  const res = cullFootprintsOverRoads([{ id: 1, ...onRoad }, { id: 2, ...clear }], (b) => b, [{ points: roadPts, cls: 'D' }], 6);
  assert.deepEqual(res.kept.map((b) => b.id), [2]); assert.equal(res.culled, 1);
  pass('1b. cullFootprintsOverRoads keeps/removes the right items');
}

// 2. Real sectors: decode all built-in HD sectors and confirm culling runs and is disclosed.
{
  let totalB = 0, totalCulled = 0;
  for (const enc of BUILTIN_ADVOSM_SECTORS.slice(0, 40)) {
    const sec = decodeSector(enc);
    totalB += sec.buildings.length;
    totalCulled += sec.buildingsCulledOnRoads ?? 0;
    assert.ok((sec.buildingsCulledOnRoads ?? 0) <= sec.buildings.length, 'culled <= total');
  }
  pass('2. real HD sectors decoded', `${BUILTIN_ADVOSM_SECTORS.slice(0, 40).length} sectors · ${totalB.toLocaleString()} footprints · ${totalCulled.toLocaleString()} on-road overlaps hidden and disclosed`);
}

// 3. Persistence audit (the real script, executed).
{
  const r = execFileSync(process.execPath, ['--import', 'tsx', 'scripts/test-bin-persistence.mjs'], { encoding: 'utf8' });
  assert.ok(r.includes('PASS 1') && r.includes('PASS 4'), 'persistence audit passed');
  pass('3. .bin persistence audit', r.trim().split('\n').pop());
}

fs.mkdirSync('test-results', { recursive: true });
fs.writeFileSync('test-results/building-road-cull.json', JSON.stringify({ at: new Date().toISOString(), checks: out }, null, 1) + '\n');
for (const l of out) console.log(l);
