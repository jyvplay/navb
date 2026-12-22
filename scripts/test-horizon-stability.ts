import assert from 'node:assert/strict';
import { findTop3HorizonPeaks3D, formatTop3PeaksSummary, resetHorizonTrackingForTest, type VisibleHorizonPeak } from '../src/reference/engine/horizonPeak';
import type { Landmark } from '../src/reference/engine/ground3d';

resetHorizonTrackingForTest();
const mountains: Landmark[] = [
  { name:'North Summit', cat:'peak', lat:40.05, lon:-105.10, ele:3500, pop:0, imp:5 },
  { name:'West Summit', cat:'peak', lat:40.02, lon:-105.18, ele:3220, pop:0, imp:4 },
  { name:'East Summit', cat:'peak', lat:40.01, lon:-105.02, ele:2990, pop:0, imp:3 },
  { name:'Lower Ridge', cat:'peak', lat:40.03, lon:-105.06, ele:2500, pop:0, imp:2 },
];
let frame=0;
const ids:string[]=[], positions:VisibleHorizonPeak[][]=[];
for(let i=0;i<180;i++){
  // Continuous one-way northbound movement at ~Mach 1.3: 447 m/s, 15 frames/s.
  const lat=39.82+i*(447/15/111320);
  const heading=i%2===0?0.8:-0.8; // deliberate small sensor/compass wobble
  const peaks=findTop3HorizonPeaks3D(lat,-105.10,heading,410,502,170,(pl,po)=>{
    const x=205+(po+105.10)*500;
    const y=350-(pl-lat)*450;
    const depth=Math.hypot((pl-lat)*111320,(po+105.10)*85000);
    return [x,y,Math.max(130,depth)];
  },()=>null,()=>mountains);
  positions.push(peaks);
  ids.push(peaks.map(p=>p.id).join('|'));
  frame++;
}
assert.ok(positions.every(p=>p.length===3), 'three independently mapped summits should remain visible');
assert.ok(ids.every(id=>id===ids[0]), `peak identity/rank swapped while travelling straight: ${new Set(ids).size} identities`);
assert.ok(positions.slice(4).some(p=>p.some(v=>v.nextSx!==undefined&&v.nextSy!==undefined)), 'screen-motion forecast arrows should appear after measured movement');
assert.match(formatTop3PeaksSummary(positions.at(-1)!, 'imperial'), /▲1 North Summit/);
// Camera position changes while all surveyed world coordinates and elevations stay fixed.
for(const row of positions.slice(-1)[0]){
  assert.equal(mountains.find(m=>m.name===row.name)?.lat,row.lat);
  assert.equal(mountains.find(m=>m.name===row.name)?.lon,row.lon);
}
console.log(`PASS horizon stability: ${frame} one-way 447m/s frames; stable rank IDs; transparent outlined movement forecast; fixed surveyed coordinates.`);
resetHorizonTrackingForTest();
