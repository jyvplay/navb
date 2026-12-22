/** Actual installed data only. All fetches are intercepted to local files; no online router is available. */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { decodeSignedRoadGraph, routeOfflineGeofabrik, routeSignedEndpoints, snapToGraph, type GraphPolicy } from '../src/reference/engine/geofabrikGraph';
Object.defineProperty(globalThis,'window',{configurable:true,value:{innerWidth:410,addEventListener(){},removeEventListener(){}}});
let forbiddenNetworkRequests=0;
globalThis.fetch=(async (input:RequestInfo|URL)=>{
 const url=typeof input==='string'?input:input instanceof URL?input.href:input.url;
 if(/^https?:/.test(url)){forbiddenNetworkRequests++;throw Error('Online request prohibited by offline regression test');}
 const rel=url.split('?')[0].replace(/^\//,'');let bytes:Buffer|undefined;
 const file=path.join('public',rel);if(fs.existsSync(file))bytes=fs.readFileSync(file);
 else if(/^routing\//.test(rel)){
  const idx=JSON.parse(fs.readFileSync('public/routing/index.json','utf8'));const r=idx.regions.find((r:{file:string;scope?:string})=>r.file===path.basename(rel)&&r.scope==='neighborhood');
  if(r){const p=path.join('data/neighborhoods',r.id+'.json');if(fs.existsSync(p))bytes=Buffer.from(JSON.parse(fs.readFileSync(p,'utf8')).graph,'base64');}
 }
 return bytes?new Response(new Uint8Array(bytes)):new Response('Not installed',{status:404});
}) as typeof fetch;
const idx=JSON.parse(fs.readFileSync('public/routing/index.json','utf8'));
function mappedNode(region:string,lat:number,lon:number){
 const row=idx.regions.find((r:{id:string})=>r.id===region);assert.ok(row,'source '+region);
 const g=decodeSignedRoadGraph(fs.readFileSync('public/routing/'+row.file));const snap=snapToGraph(g,lat,lon);assert.ok(snap&&snap.distM<5000,'nearby imported road vertex');
 return {point:{lat:g.lat[snap.node],lon:g.lon[snap.node]},source:region,offsetFromNamedPlaceM:Math.round(snap.distM)};
}
const cases:Array<{name:string;a:[string,number,number];b:[string,number,number];policy?:GraphPolicy;localOnly?:boolean}>=[
 {name:'Denver → Albuquerque, represented road vertices',a:['colorado',39.7392,-104.9903],b:['new-mexico',35.0844,-106.6504]},
 {name:'Bangor ME → Saint John NB, represented road vertices',a:['maine-hwy',44.8016,-68.7712],b:['new-brunswick',45.2733,-66.0633]},
 {name:'Tucson AZ → Hermosillo MX, represented road vertices',a:['arizona-hwy',32.2226,-110.9747],b:['mexico-hwy',29.0729,-110.9559]},
 {name:'Golden → Denver, unnumbered local roads only',a:['colorado',39.7557,-105.2207],b:['colorado',39.7392,-104.9903],localOnly:true},
 {name:'Golden → Denver, no Interstate or state route',a:['colorado',39.7557,-105.2207],b:['colorado',39.7392,-104.9903],policy:'noInterstateNoState'},
];
async function main(){
const results:any[]=[];
for(const c of cases){
 const a=mappedNode(...c.a),b=mappedNode(...c.b),t=performance.now();
 try{
  const route=await routeOfflineGeofabrik(a.point,b.point,'AUTO_FAST',undefined,c.localOnly??false,c.policy??null);
  assert.ok(route, 'No supported graph route found; never fill a missing link.');
  assert.equal(route.kind,'GRAPH');assert.equal(route.diagnostics?.isOnlineFetched,false);
  assert.ok(route.pointCount>1&&route.totalDistanceKm>0);assert.ok((route.diagnostics?.startSnapM??Infinity)<=100&&(route.diagnostics?.endSnapM??Infinity)<=100);
  assert.ok(route.maneuvers.length>=2&&route.maneuvers.every(m=>!!m.roadName));
  results.push({name:c.name,passed:true,a,b,km:route.totalDistanceKm,maneuvers:route.maneuvers.length,guidance:route.diagnostics?.guidanceLevel,sourceShards:route.diagnostics?.sourceShards,policy:c.localOnly?'unnumbered-local':c.policy??'all',ms:Math.round(performance.now()-t),warnings:route.diagnostics?.warnings});
 }catch(e){results.push({name:c.name,passed:false,a,b,error:String(e),ms:Math.round(performance.now()-t)});}
 console.log(JSON.stringify(results.at(-1)));
}
const dc=decodeSignedRoadGraph(fs.readFileSync('public/routing/district-of-columbia.graph.bin'));
const rejected=routeSignedEndpoints(dc,{lat:38.8899,lon:-77.0091},{lat:38.9097,lon:-77.0654},100);
assert.ok(!rejected.ok&&rejected.reason==='SNAP_TOO_FAR','No fictitious driveway into Capitol grounds');
assert.equal(forbiddenNetworkRequests,0);
const report={testedAt:new Date().toISOString(),passed:results.every(r=>r.passed),runtimeWidth:410,forbiddenNetworkRequests,capitolOffRoadRejected:true,results,note:'Routing ran against local files only with compact transfer/RAM policies. Endpoints are explicitly selected imported road vertices near the named places, not proof of arbitrary-address coverage. Border-law, closures, hardware performance and global optimality remain unverified.'};
fs.writeFileSync('test-results/current-offline-network.json',JSON.stringify(report,null,2)+'\n');
if(!report.passed)process.exitCode=1;

}
void main().catch(e=>{console.error(e);process.exitCode=1;});
