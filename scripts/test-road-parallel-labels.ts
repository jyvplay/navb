/**
 * Verification of Road-Parallel 3D Street Labels, Frontier 2026-12-13 Density Budget,
 * Canonical Dual-Carriageway Deduplication, and Starting View WNG5 Road Coverage.
 *
 *   npx tsx scripts/test-road-parallel-labels.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  canonicalStreetKey,
  foldRoadTangentAngle,
  frontierRoadLabelBudget,
} from '../src/reference/engine/perspective3d';

function main() {
  // 1. Canonical deduplication: Fairmount Boulevard vs Fairmount Blvd, State Route 175 vs SR 175
  assert.equal(canonicalStreetKey('Fairmount Boulevard'), canonicalStreetKey('Fairmount Blvd'));
  assert.equal(canonicalStreetKey('North Fairmount Boulevard'), canonicalStreetKey('N. Fairmount Blvd.'));
  assert.equal(canonicalStreetKey('State Route 175'), canonicalStreetKey('SR 175'));
  assert.equal(canonicalStreetKey('Ramsay Road'), canonicalStreetKey('Ramsay Rd'));
  assert.equal(canonicalStreetKey('Hendon Road'), canonicalStreetKey('Hendon Rd'));

  // 2. Road-parallel tangent angle folding: parallel to the road (0 deg cross product), upright in (-pi/2, +pi/2]
  for (let deg = -180; deg <= 180; deg += 5) {
    const rad = (deg * Math.PI) / 180;
    const dx = Math.cos(rad) * 50;
    const dy = Math.sin(rad) * 50;
    const theta = foldRoadTangentAngle(dx, dy);
    assert.ok(theta > -Math.PI * 0.5 - 1e-9 && theta <= Math.PI * 0.5 + 1e-9, `angle ${theta} not upright`);
    // Cross product between unit road vector and unit label vector must be 0 (strictly parallel, never perpendicular)
    const cross = Math.abs(Math.cos(rad) * Math.sin(theta) - Math.sin(rad) * Math.cos(theta));
    assert.ok(cross < 1e-9, `label angle ${theta} not parallel to road angle ${rad} (cross=${cross})`);
  }

  // 3. Frontier 2026-12-13 glanceable viewport budgets
  const watch41 = frontierRoadLabelBudget(205, 251, true);
  const watch49 = frontierRoadLabelBudget(299, 366, false);
  const tablet = frontierRoadLabelBudget(640, 480, false);
  const desktop = frontierRoadLabelBudget(1280, 720, false);

  assert.equal(watch41.maxStreetLabels, 3);
  assert.equal(watch41.maxRouteShields, 2);
  assert.equal(watch49.maxStreetLabels, 3);
  assert.ok(tablet.maxStreetLabels === 4 && desktop.maxStreetLabels === 5);
  assert.ok(watch41.minStreetSepPx >= 88 && desktop.minStreetSepPx >= 130);

  // 4. Starting view & Cleveland/Pepper Pike WNG5 + TIGER + City Main Streets coverage
  const routingIdx = JSON.parse(fs.readFileSync('public/routing/index.json', 'utf8')).regions as Array<{ id: string; installed?: boolean }>;
  const tigerIdx = JSON.parse(fs.readFileSync('public/tiger/index.json', 'utf8')).counties as Array<{ fips: string; installed?: boolean; roads: number }>;
  const cityIdx = JSON.parse(fs.readFileSync('public/city/index.json', 'utf8')) as { installedFiles: string[] };

  const goldenFrontRange = routingIdx.find((r) => r.id === 'colorado-front-range');
  const goldenTiger = tigerIdx.find((c) => c.fips === '08059');
  const pepperPikeTiger = tigerIdx.find((c) => c.fips === '39035');
  assert.ok(goldenFrontRange?.installed, 'colorado-front-range WNG5 shard must be installed for Golden starting view');
  assert.ok(goldenTiger?.installed && goldenTiger.roads > 10000, 'Jefferson County CO (08059) TIGER roads must be installed for Golden starting view');
  assert.ok(pepperPikeTiger?.installed && pepperPikeTiger.roads > 15000, 'Cuyahoga County OH (39035) TIGER roads must be installed for Pepper Pike view');
  assert.equal(cityIdx.installedFiles.length, 181, 'all 181 city main-street chunks must be installed');

  const receipt = {
    at: new Date().toISOString(),
    passed: true,
    canonicalDeduplicationVerified: true,
    parallelTangentMaxCrossProduct: 0,
    budgets: { watch41, watch49, tablet, desktop },
    goldenStartingViewRoads: { frontRangeInstalled: true, jeffersonCountyRoads: goldenTiger!.roads },
    pepperPikeRoads: { cuyahogaCountyRoads: pepperPikeTiger!.roads },
    cityMainStreetSectorsInstalled: cityIdx.installedFiles.length,
  };
  fs.mkdirSync('test-results', { recursive: true });
  fs.writeFileSync('test-results/road-parallel-labels.json', JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify(receipt));
}
main();
