import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { FramePacer } from '../src/reference/engine/framePacing';
import { lateralGAtSpeed } from '../src/reference/engine/watchTelemetryLab';
import { decodeCivicPack } from '../src/reference/engine/civicPlaces';
import { get3dRefreshHz } from '../src/reference/engine/powerGovernor';

assert.equal(lateralGAtSpeed(0, 50), 0);
assert.equal(lateralGAtSpeed(null, 50), null);
assert.equal(lateralGAtSpeed(10, null), null);
assert.equal(lateralGAtSpeed(10, 0), null);
assert.equal(lateralGAtSpeed(-1, 50), null);
assert.equal(lateralGAtSpeed(NaN, 50), null);
assert.ok(Math.abs(lateralGAtSpeed(17 * .44704, 15)! - (17*.44704)**2/(15*9.80665)) < 1e-12);
const cadence=[];
for (const cap of [60,30,15,5,1] as const) {
  assert.equal(get3dRefreshHz('BALANCED',true,cap),cap);
  const pacer = new FramePacer(); let frames=0;
  for(let n=0;n<600;n++)if(pacer.ready(n*1000/60,cap))frames++;
  assert.ok(Math.abs(frames-cap*10)<=1,`${cap} FPS became ${frames/10}`);
  cadence.push({requested:cap,measured:frames/10});
}
assert.equal(get3dRefreshHz('ULTRATRAC',false,60),1);
const manifest=JSON.parse(fs.readFileSync('public/places/index.json','utf8')).cityhalls;
const bytes=fs.readFileSync('public'+manifest.path);
assert.equal(createHash('sha256').update(bytes).digest('hex'),manifest.sha256);
const rows=decodeCivicPack(new Uint8Array(bytes),manifest.rawBytes);
const original=JSON.parse(gunzipSync(fs.readFileSync('data/civic/us-townhalls.source.json.gz')).toString());
const features=original.elements.filter((e:{type:string})=>['node','way','relation'].includes(e.type));
assert.equal(rows.length,features.length);
for(let i=0;i<rows.length;i++){
 const r=rows[i],o=features[i],t=o.tags,pt=o.type==='node'?o:o.center;
 assert.equal(r.type,o.type);assert.equal(r.id,o.id);assert.equal(r.lat,pt.lat);assert.equal(r.lon,pt.lon);
 for(const [field,tag] of [['name','name'],['number','addr:housenumber'],['street','addr:street'],['city','addr:city'],['postcode','addr:postcode'],['full','addr:full'],['hours','opening_hours']] as const)assert.equal(r[field],t[tag]||'');
 assert.equal(r.editedAt,o.timestamp||'');
}
assert.equal(new Set(rows.map(p=>`${p.type}/${p.id}`)).size,rows.length);
assert.equal(rows.filter(r=>r.number&&r.street||r.full).length,manifest.withTaggedAddress);
assert.equal(manifest.completenessPercent,null);
assert.equal(JSON.parse(fs.readFileSync('public/routing/index.json','utf8')).regions.some((r:{id:string})=>r.id==='us-cityhalls'),false);
fs.mkdirSync('test-results',{recursive:true});
const result={testedAt:new Date().toISOString(),cornerMath:'zero, unknown and computed g pass',cadence,civic:{records:rows.length,relations:rows.filter(r=>r.type==='relation').length,fields:'exact',realWorldCompleteness:null}};
fs.writeFileSync('test-results/watch-glance-unit.json',JSON.stringify(result,null,2));
console.log(JSON.stringify(result));
