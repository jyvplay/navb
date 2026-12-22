import assert from 'node:assert/strict';
import { policyGraph, refClassMask, localStreetGraph, type SignedRoadGraph } from '../src/reference/engine/geofabrikGraph';
const refs=['I 95','US 1','ME 9','CR 12','','','I 70;US 6','FM 170','CTH A'];
const edges=refs.length,nodes=edges+1;
const g:SignedRoadGraph={region:'synthetic-policy-fixture',version:5,nodes,edges,shapePoints:0,bbox:[0,0,1,1],classes:['residential','motorway','primary'],strings:refs,
 lat:new Float64Array(nodes),lon:new Float64Array(nodes),from:Uint32Array.from(refs,(_,i)=>i),to:Uint32Array.from(refs,(_,i)=>i+1),distM:new Float64Array(edges).fill(100),speedKph:new Uint8Array(edges).fill(40),flags:new Uint8Array(edges).fill(1),cls:Uint8Array.from([1,0,0,0,2,1,1,0,0]),nameIdx:new Uint32Array(edges),refIdx:Uint32Array.from(refs,(_,i)=>i),wayId:Float64Array.from(refs,(_,i)=>i+1),adjStart:Uint32Array.from({length:nodes+1},(_,i)=>Math.min(edges,i)),adjArc:Uint32Array.from(refs,(_,i)=>i*2)};
const arcs=(p:Parameters<typeof policyGraph>[1],country:'US'|'CA'|'MX')=>Array.from(policyGraph(g,p,country).adjArc).map(a=>a>>1);
assert.equal(refClassMask('CR 12'),8,'county roads are not state routes');
assert.equal(refClassMask('CTH A'),8,'lettered county highways are retained');
assert.equal(refClassMask('I-70;US 6'),3,'multiplex keeps Interstate classification');
assert.equal(refClassMask('FM 170'),4,'Texas FM is state-maintained, not a county exemption');
assert.deepEqual(arcs('noInterstate','US'),[1,2,3,4,7,8],'explicit and unsigned freeway arcs excluded');
assert.deepEqual(arcs('noInterstateNoState','US'),[1,3,4,8],'federal, county and local allowed; state and Interstate excluded');
assert.deepEqual(arcs('stateOnly','US'),[2,7]);
for(const c of ['CA','MX'] as const)assert.deepEqual(arcs('noInterstate',c),[1,2,3,4,7,8],'motorway-equivalent avoidance outside US');
assert.deepEqual(Array.from(localStreetGraph(g).adjArc),[8],'unnumbered city arterial allowed; numbered and freeway roads excluded');
console.log('PASS 10 directed-policy checks: county exemptions, multiplexes, state-maintained FM routes, and conservative unsigned-freeway rejection. Synthetic classification fixtures, not a continental route-coverage claim.');
