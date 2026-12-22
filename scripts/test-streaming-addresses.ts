import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { decodeAddressPack, searchExactAddressBytes } from '../src/reference/engine/addressPack';
const catalog=JSON.parse(fs.readFileSync('public/routing/index.json','utf8')).regions as Array<{id:string;scope?:string;addrFile?:string;addrCount?:number;addrBytes?:number;addrSha256?:string}>;
let cases=0,rows=0,maxAvoided=0;const packs=[];
for(const row of catalog.filter(r=>r.scope!=='neighborhood'&&r.addrFile&&fs.existsSync('public/routing/'+r.addrFile))){
 const bytes=fs.readFileSync('public/routing/'+row.addrFile);assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),row.addrSha256);
 const full=decodeAddressPack(bytes);rows+=full.count;
 const ids=[0,Math.floor(full.count/4),Math.floor(full.count/2),Math.max(0,full.count-1)].filter(i=>i<full.count);
 for(const i of ids){
  const street=full.streets[full.streetIdx[i]],number=full.numbers[i],id=full.osmNodeId[i];
  const t=performance.now();const r=searchExactAddressBytes(bytes,{number,streetMatches:s=>s===street,accept:h=>h.osmNodeId===id,expectedRegion:row.id,expectedCount:row.addrCount});
  assert.equal(r.hits.length,1);
  assert.deepEqual(r.hits[0],{osmNodeId:id,number,street,city:full.cities[full.cityIdx[i]],postcode:full.postcodes[full.postcodeIdx[i]],lat:full.lat[i],lon:full.lon[i]});
  maxAvoided=Math.max(maxAvoided,r.avoidedTypedArrayBytes);cases++;
  if(i===ids[ids.length-1])packs.push({region:row.id,addresses:full.count,rawBytes:r.rawBytes,avoidedTypedArrayBytes:r.avoidedTypedArrayBytes,lastRecordLookupMs:+(performance.now()-t).toFixed(2)});
 }
 assert.deepEqual(searchExactAddressBytes(bytes,{number:'__nonexistent_house_number__',streetMatches:()=>true}).hits,[]);cases++;
 assert.throws(()=>searchExactAddressBytes(bytes,{number:'1',streetMatches:()=>true,expectedRegion:'wrong-source'}));cases++;
}
assert.ok(cases>=12,'real source packs required');
const report={testedAt:new Date().toISOString(),passed:true,cases,sourceRows:rows,maxAvoidedTypedArrayBytes:maxAvoided,packs,note:'Exact WNA1 reader equivalence for first, quartile, middle and last records; missing numbers never interpolated. 36 bytes/address of typed column allocation avoided, plus unsplit number strings. One payload is still inflated. Server timing is not watch timing.'};
fs.writeFileSync('test-results/current-streaming-addresses.json',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({passed:true,cases,sourceRows:rows,maxAvoidedTypedArrayBytes:maxAvoided}));
