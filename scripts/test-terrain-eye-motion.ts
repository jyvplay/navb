import assert from 'node:assert/strict';
import {
  advanceTerrainEye,
  MAX_TERRAIN_EYE_RATE_MPS,
  terrainEyeRateLimitMps,
} from '../src/reference/engine/terrainPreferences';

// A normal DEM update must not make the rendered scene move by metres in one frame.
const stillStep = advanceTerrainEye(150, 250, 0.1)! - 150;
assert.ok(stillStep > 0 && stillStep <= 0.2 + 1e-9, `stationary datum step was ${stillStep} m`);

// Large disagreement is not proof of a camera teleport. Only the explicit snap flag may jump.
const outlierStep = advanceTerrainEye(150, 500, 0.1)! - 150;
assert.ok(outlierStep > 0 && outlierStep <= 0.2 + 1e-9, `DEM outlier snapped by ${outlierStep} m`);
assert.equal(advanceTerrainEye(150, 500, 0.1, true), 500, 'explicit reposition should still snap');
assert.equal(advanceTerrainEye(150, null, 0.1), 150, 'missing DEM must hold the prior datum');

// Rate is time-based, not frame-count-based, and hard-bounded during Mach-class motion.
assert.equal(terrainEyeRateLimitMps(0), 2);
assert.equal(terrainEyeRateLimitMps(60), 5);
assert.equal(terrainEyeRateLimitMps(447), MAX_TERRAIN_EYE_RATE_MPS);
let eye = 150;
const frameDt = 1 / 60;
let maxObservedStep = 0;
for (let frame = 0; frame < 600; frame++) {
  const target = frame % 2 === 0 ? 250 : 150; // worst-case alternating tile/DEM target
  const next = advanceTerrainEye(eye, target, frameDt, false, 447)!;
  const step = Math.abs(next - eye);
  maxObservedStep = Math.max(maxObservedStep, step);
  assert.ok(step <= MAX_TERRAIN_EYE_RATE_MPS * frameDt + 1e-9, `Mach frame exceeded datum rate: ${step} m`);
  eye = next;
}
assert.ok(maxObservedStep < 0.401, `60 Hz frame delta unexpectedly large: ${maxObservedStep} m`);

console.log(`PASS terrain eye motion: explicit-only snaps; still <0.2 m/100 ms; Mach updates <=${MAX_TERRAIN_EYE_RATE_MPS} m/s.`);
