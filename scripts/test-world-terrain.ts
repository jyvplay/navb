import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildWorldTerrainMesh, resetWorldTerrainCache, renderedGroundReliefAt } from '../src/reference/engine/worldTerrainMesh';
import { makeGroundFrame } from '../src/reference/engine/groundFrame';
import { createCam3d } from '../src/reference/engine/perspective3d';
import { terrainRenderRangeM } from '../src/reference/engine/terrainHorizon';

// Deliberately synthetic mountain fixture for deterministic geometry/cache tests ONLY.
// Production samples real Terrarium DEM, never this function.
const mountains = (_z: number, u: number, v: number) => 700 + 450 * Math.sin(u * 83000) * Math.cos(v * 91000);
const cam = createCam3d(410, 502, { lat: 37.275, lon: -81.143, headingDeg: 0, speedMps: 30, turnRateDegPerSec: 0, zoomScale: 1 });
const frame = makeGroundFrame(750, 1.5), far = terrainRenderRangeM(cam.camHeightM);
resetWorldTerrainCache();
const first = buildWorldTerrainMesh(cam, frame, false, far, mountains, 500);
const firstMisses = first.sampleMisses;
assert.ok(first.vertCount <= 65535 && first.indexCount > 0);
const original = first.vertices.slice(0, first.vertCount * 3);
for (let i = 0; i < first.indexCount; i++) assert.ok(first.indices[i] < first.vertCount, 'index outside vertex buffer');
assert.ok(Array.from(original).every(Number.isFinite), 'non-finite clipmap geometry');
const same = buildWorldTerrainMesh(cam, frame, false, far, mountains, 500);
assert.equal(same.sampleMisses, 0, 'stationary frame must not resample DEM');
assert.deepEqual(same.vertices.slice(0, same.vertCount * 3), original);
const warmMs = same.buildMs;
// Route/building grounding equals the exact rendered triangle at its centroid.
let grounded=0;
for(let k=0;k<same.indexCount;k+=Math.max(3,Math.floor(same.indexCount/90/3)*3)) {
  const a=same.indices[k]*3,b=same.indices[k+1]*3,c=same.indices[k+2]*3;
  const east=(same.vertices[a]+same.vertices[b]+same.vertices[c])/3,north=(same.vertices[a+1]+same.vertices[b+1]+same.vertices[c+1])/3;
  const expected=(same.vertices[a+2]+same.vertices[b+2]+same.vertices[c+2])/3;
  const h=renderedGroundReliefAt(cam.lat,cam.lon,frame,east,north);
  if(h!==null&&h!==undefined){assert.ok(Math.abs(h-expected)<0.02,`overlay differs from terrain by ${h-expected} m`);grounded++;}
}
assert.ok(grounded>20);

// A one-metre translation preserves the geographic lattice. Local north shifts exactly
// one metre; it must not select a new peak or make a camera-relative terrain wave.
const nextCam = { ...cam, lat: cam.lat + 1 / 111320, mercatorY: undefined };
const moved = buildWorldTerrainMesh(nextCam, frame, false, far, mountains, 500);
assert.equal(moved.sampleMisses, 0, 'one metre motion within lattice cell should reuse all height samples');
let checked = 0;
for (let i = 0; i < moved.vertCount; i++) {
  const p = i * 3;
  const du = Math.abs(moved.vertices[p] - original[p]);
  const dn = moved.vertices[p + 1] - original[p + 1];
  if (Math.abs(original[p + 1]) < 12000) { assert.ok(du < 0.02); assert.ok(Math.abs(dn + 1) < 0.02, `world lattice moved by ${dn} m`); checked++; }
}
assert.ok(checked > 1000);
// Every fine-grid outer corner is an exact coarse-grid vertex, including displayed height.
// Compare shared world-space positions across each adjacent 65x65 grid.
const cols = 65, n = cols * cols;
let seams = 0;
for (let level = 0; level < moved.levels - 1; level++) {
  const coarse = new Map<string, number>();
  const key = (x: number, y: number) => `${Math.round(x * 10)},${Math.round(y * 10)}`;
  for (let i = (level + 1) * n; i < (level + 2) * n; i++) coarse.set(key(moved.vertices[i*3], moved.vertices[i*3+1]), moved.vertices[i*3+2]);
  for (let y=0;y<cols;y++) for(let x=0;x<cols;x++) {
    if(x!==0&&x!==64&&y!==0&&y!==64)continue;
    const i=level*n+y*cols+x, k=key(moved.vertices[i*3],moved.vertices[i*3+1]);
    if(coarse.has(k)){assert.ok(Math.abs(moved.vertices[i*3+2]-coarse.get(k)!)<0.02,'coarse/fine edge crack');seams++;}
  }
}
assert.ok(seams > 100);
const invalidated = buildWorldTerrainMesh(nextCam, frame, false, far, mountains, 501);
assert.ok(invalidated.sampleMisses > 0, 'new DEM revision must refresh cached heights');
resetWorldTerrainCache();
const absent = buildWorldTerrainMesh(cam, frame, false, far, () => null, 502);
assert.equal(absent.indexCount, 0, 'missing DEM must not generate invented mountains');
const report = { passed: true, measuredAt: new Date().toISOString(), fixture: 'synthetic mountain geometry test, not map coverage',
  firstMisses, warmMs, groundedTriangles:grounded, warmMisses: 0, fixedLatticeVertices: checked, seamVertices: seams, vertices: same.vertCount,
  note: 'CPU Node measurement, not hardware GPU FPS or a physical watch test' };
fs.mkdirSync('test-results',{recursive:true});
fs.writeFileSync('test-results/world-terrain.json',JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report));
