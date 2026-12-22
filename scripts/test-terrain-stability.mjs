#!/usr/bin/env node
// Terrain stability: the eye datum must converge in well under a second at
// highway speed so the foreground does not visibly roll as DEM tiles arrive.
import assert from 'node:assert/strict';
import { advanceTerrainEye } from '../src/reference/engine/terrainPreferences.ts';
import { reliefAttenuation, RELIEF_NEAR_FLAT_M, RELIEF_BLEND_END_M } from '../src/reference/engine/groundFrame.ts';

let d = 600;
// 25 m tile reveal at 34 m/s (76 mph): old 3 m/s slew took ~8 s.
for (let i = 0; i < 30; i++) d = advanceTerrainEye(d, 625, 1 / 30, false, 34);
assert.ok(Math.abs(d - 625) < 0.5, `datum must converge in <1 s at highway speed, got ${d}`);

// Walking speed still converges quickly (14 m/s floor).
d = 600;
for (let i = 0; i < 30; i++) d = advanceTerrainEye(d, 608, 1 / 30, false, 1.4);
assert.ok(Math.abs(d - 608) < 0.5, `datum must converge in <1 s walking, got ${d}`);

// Teleport / source switch snaps immediately.
assert.equal(advanceTerrainEye(100, 2000, 1 / 60, false, 34), 2000);
assert.equal(advanceTerrainEye(null, 500, 1 / 60, false, 0), 500);
assert.equal(advanceTerrainEye(500, null, 1 / 60, false, 0), 500);

// Foreground blend contract unchanged: flat near the camera, full relief far.
assert.equal(reliefAttenuation(RELIEF_NEAR_FLAT_M - 50), 0);
assert.equal(reliefAttenuation(RELIEF_BLEND_END_M + 500), 1);
const mid = reliefAttenuation((RELIEF_NEAR_FLAT_M + RELIEF_BLEND_END_M) / 2);
assert.ok(mid > 0.4 && mid < 0.6, `smoothstep midpoint ~0.5, got ${mid}`);

console.log('PASS terrain stability: fast datum convergence, snap on jumps, blend contract intact');
