import type { RoadBBox } from './roadNetwork';
export interface PackCandidate { id: string; bbox: RoadBBox; bytes: number }
const intersects = (a:RoadBBox,b:RoadBBox) => a[0]<=b[2]&&a[2]>=b[0]&&a[1]<=b[3]&&a[3]>=b[1];
/** Metadata only. Spatial adjacency selects what to load, NEVER creates a road connection.
 * The OSM-node router must still find a legal continuous path in each proposed group. */
export function boundedPackCorridors<T extends PackCandidate>(candidates:T[], from:{lat:number;lon:number}, to:{lat:number;lon:number}, limit=4*1024*1024):T[][] {
  const near = (p:typeof from, b:RoadBBox) => {
    const dy=Math.max(b[1]-p.lat,0,p.lat-b[3])*111320;
    const dx=Math.max(b[0]-p.lon,0,p.lon-b[2])*111320*Math.cos(p.lat*Math.PI/180);
    return Math.hypot(dx,dy)<=101;
  };
  const out:T[][]=[], seen=new Set<string>();
  const add=(group:T[])=>{
    const key=group.map(p=>p.id).sort().join('|');
    if (group.length && group.length<=48 && group.reduce((n,p)=>n+p.bytes,0)<=limit && !seen.has(key)) {seen.add(key);out.push([...group]);}
  };
  const available=candidates.filter(p=>p.bytes>0&&p.bytes<=limit);
  const seeds=available.filter(p=>near(from,p.bbox)).sort((a,b)=>a.bytes-b.bytes);
  for(const seed of seeds)if(near(to,seed.bbox))add([seed]);
  for(const seed of seeds){
    const queue:[number,T[]][]=[[seed.bytes,[seed]]], best=new Map<string,number>([[seed.id,seed.bytes]]);
    let selected:T[]|undefined;
    while(queue.length){
      queue.sort((a,b)=>a[0]-b[0]);const [cost,chain]=queue.shift()!;const tail=chain.at(-1)!;
      if(cost!==best.get(tail.id))continue;
      if(near(to,tail.bbox)){selected=chain;break;}
      for(const candidate of available)if(intersects(tail.bbox,candidate.bbox)&&!chain.includes(candidate)){
        const next=cost+candidate.bytes;
        if(next>limit||next>=(best.get(candidate.id)??Infinity))continue;
        best.set(candidate.id,next);queue.push([next,[...chain,candidate]]);
      }
    }
    if(!selected)continue;
    add(selected);
    // Expand sideways only after trying the smallest connecting corridor, for real mapped detours.
    const center=[(from.lon+to.lon)/2,(from.lat+to.lat)/2];
    const remaining=available.filter(c=>!selected!.includes(c)).sort((a,b)=>{
      const d=(p:T)=>Math.hypot((p.bbox[0]+p.bbox[2])/2-center[0],(p.bbox[1]+p.bbox[3])/2-center[1]);return d(a)-d(b);
    });
    let changed=true;
    while(changed && out.length<10){changed=false;
      for(const candidate of remaining){
        if(selected.includes(candidate)||!selected.some(p=>intersects(p.bbox,candidate.bbox)))continue;
        if(selected.reduce((n,p)=>n+p.bytes,candidate.bytes)>limit)continue;
        selected.push(candidate);add(selected);changed=true;
      }
    }
    if(out.length>=10)break;
  }
  return out.slice(0,10);
}
