import fs from 'node:fs';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { decodeSignedRoadGraph, routeSignedEndpoints } from '../src/reference/engine/geofabrikGraph';
import { edgeSearchBlocks } from '../src/reference/engine/edgeSearchBlocks';
const fixture = JSON.parse(fs.readFileSync('test-fixtures/routing-index-baseline.json','utf8'));
const bytes = fs.readFileSync('public/routing/district-of-columbia.graph.bin');
const hash = (v:Buffer|string) => crypto.createHash('sha256').update(v).digest('hex');
assert.equal(hash(bytes), fixture.graphSha256, 'Baseline is bound to this exact source graph');
const g=decodeSignedRoadGraph(bytes), begin=performance.now();
for(const item of fixture.rows){
 const r=routeSignedEndpoints(g,item.a,item.b,45);
 assert.equal(r.ok,item.ok);
 assert.equal(hash(JSON.stringify(r.ok?[r.points,r.arcSequence,r.distanceKm,r.snapFromM,r.snapToM]:r.reason)),item.digest);
}
const index=edgeSearchBlocks(g)!;
assert.ok(index.bounds.byteLength<=128*1024);assert.equal(edgeSearchBlocks(g),index);
const report={at:new Date().toISOString(),cases:fixture.rows.length,passed:true,bytes:index.bounds.byteLength,ms:Math.round(performance.now()-begin),note:'Same routes and failures as the original linear endpoint scan, not a field survey.'};
fs.writeFileSync('test-results/edge-index.json',JSON.stringify(report,null,2));console.log(report);
