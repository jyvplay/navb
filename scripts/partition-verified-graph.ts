/**
 * Build watch-sized WNG5 cells directly from a verified parent WNG5 .bin, without another PBF download.
 * Whole OSM ways overlap cells; restriction-target closure retains every constraint for each incoming edge.
 * Exact production-decoder round trips check every retained field, vertex and restriction. Original parent stays.
 * node --import tsx scripts/partition-verified-graph.ts mexico-hwy [other-parent-id...]
 * This partitions the represented source network, not the real world. Border overlaps cost extra disk bytes.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { decodeSignedRoadGraph, type SignedRoadGraph } from '../src/reference/engine/geofabrikGraph';
import { withIndexLock } from './lib/index-lock.mjs';
const INDEX='public/routing/index.json', OUT='public/routing';
const sha=(b:Uint8Array)=>crypto.createHash('sha256').update(b).digest('hex');
const readIndex=()=>JSON.parse(fs.readFileSync(INDEX,'utf8'));
const ids=process.argv.slice(2).filter(a=>!a.startsWith('--'));
if(!ids.length)throw Error('Supply a verified graph id.');
class Writer {
 b=Buffer.alloc(65536);n=0;
 v(x:number){if(!Number.isSafeInteger(x)||x<0)throw Error('Unsafe varint');if(this.n+10>this.b.length){const b=Buffer.alloc(this.b.length*2);this.b.copy(b,0,0,this.n);this.b=b;}while(x>=128){this.b[this.n++]=(x%128)|128;x=Math.floor(x/128);}this.b[this.n++]=x;}
 z(x:number){this.v(x>=0?x*2:-x*2-1);}
 bytes(){return this.b.subarray(0,this.n);}
}
type Box=[number,number,number,number];
type Way={edges:number[];box:Box};
const meets=(a:Box,b:Box)=>a[0]<=b[2]+.025&&a[2]>=b[0]-.025&&a[1]<=b[3]+.025&&a[3]>=b[1]-.025;
const report:{measuredAt:string;parents:unknown[]}={measuredAt:new Date().toISOString(),parents:[]};
try { report.parents=JSON.parse(fs.readFileSync('docs/watch-graph-partitions.json','utf8')).parents??[]; }catch{}
for(const id of ids){
 if(!/^[a-z0-9-]+$/.test(id))throw Error('Invalid source id.');
 const parent=readIndex().regions.find((r:{id:string})=>r.id===id);
 if(!parent?.file)throw Error('Unknown source '+id);
 const packed=fs.readFileSync(path.join(OUT,parent.file));
 if(packed.length!==parent.bytes||sha(packed)!==parent.sha256)throw Error('Parent digest mismatch');
 const parentRawSha=sha(inflateRawSync(packed)),g=decodeSignedRoadGraph(packed);
 if(g.version<5)throw Error('Partitioner requires a restriction-bearing WNG5 source.');
 const ways=new Map<number,Way>();
 for(let e=0;e<g.edges;e++){
  const wid=g.wayId[e];if(!(wid>0))throw Error('Source edge without original way identity.');
  let w=ways.get(wid);if(!w){w={edges:[],box:[Infinity,Infinity,-Infinity,-Infinity]};ways.set(wid,w);}w.edges.push(e);
  const add=(la:number,lo:number)=>{w!.box[0]=Math.min(w!.box[0],la);w!.box[1]=Math.min(w!.box[1],lo);w!.box[2]=Math.max(w!.box[2],la);w!.box[3]=Math.max(w!.box[3],lo);};
  let la=Math.round(g.lat[g.from[e]]*1e7),lo=Math.round(g.lon[g.from[e]]*1e7);add(la/1e7,lo/1e7);
  for(let k=g.shapeStart![e];k<g.shapeStart![e+1];k++){la+=g.shapeLatDelta![k];lo+=g.shapeLonDelta![k];add(la/1e7,lo/1e7);}
  add(g.lat[g.to[e]],g.lon[g.to[e]]);
 }
 const bins=new Map<string,{box:Box;ids:Set<number>}>();
 for(const [wid,w]of ways)for(let y=Math.floor((w.box[0]-.025+90)/2);y<=Math.floor((w.box[2]+.025+90)/2);y++)for(let x=Math.floor((w.box[1]-.025+180)/2);x<=Math.floor((w.box[3]+.025+180)/2);x++){
  const key=`${y}-${x}`;let cell=bins.get(key);if(!cell){cell={box:[y*2-90,x*2-180,y*2-88,x*2-178],ids:new Set()};bins.set(key,cell);}cell.ids.add(wid);
 }
 const covered=new Uint8Array(g.edges), rows:any[]=[], skipped:unknown[]=[];
 const encode=(seed:Set<number>,partId:string)=>{
  const closed=new Set(seed),queue=[...seed];
  for(let i=0;i<queue.length;i++)for(const e of ways.get(queue[i])!.edges)for(const ri of g.restrictions?.byFromEdge.get(e)??[]){const w=g.wayId[g.restrictions!.to[ri]];if(!closed.has(w)){closed.add(w);queue.push(w);}}
  const edgeIds=[...closed].flatMap(w=>ways.get(w)!.edges).sort((a,b)=>a-b),edgeMap=new Map(edgeIds.map((e,i)=>[e,i]));
  const nodeIds=[...new Set(edgeIds.flatMap(e=>[g.from[e],g.to[e]]))].sort((a,b)=>a-b),nodeMap=new Map(nodeIds.map((n,i)=>[n,i]));
  const wayIds=[...closed].sort((a,b)=>a-b),wayMap=new Map(wayIds.map((w,i)=>[w,i]));
  const strings:string[]=[],strMap=new Map<string,number>();
  const intern=(s:string)=>{let n=strMap.get(s);if(n===undefined){n=strings.length;strings.push(s);strMap.set(s,n);}return n;};
  intern('');const names=edgeIds.map(e=>intern(g.strings[g.nameIdx[e]])),refs=edgeIds.map(e=>intern(g.strings[g.refIdx[e]]));
  const counts=edgeIds.map(e=>g.shapeStart![e+1]-g.shapeStart![e]);
  const rIds:number[]=[];for(let r=0;r<(g.restrictions?.count??0);r++)if(edgeMap.has(g.restrictions!.from[r])){
   if(!edgeMap.has(g.restrictions!.to[r])||!nodeMap.has(g.restrictions!.via[r]))throw Error('Restriction closure incomplete');rIds.push(r);
  }
  const sections:Buffer[]=[];
  const col=(values:Iterable<number>,kind:'u'|'z'|'d'|'b')=>{
   if(kind==='b'){sections.push(Buffer.from([...values]));return;}
   const w=new Writer();let last=0;for(const value of values){if(kind==='u')w.v(value);else if(kind==='d'){w.z(value-last);last=value;}else w.z(value);}sections.push(Buffer.from(w.bytes()));
  };
  col(nodeIds.map(n=>Math.round(g.lat[n]*1e7)),'d');col(nodeIds.map(n=>Math.round(g.lon[n]*1e7)),'d');
  col(edgeIds.map(e=>nodeMap.get(g.from[e])!),'d');col(edgeIds.map(e=>nodeMap.get(g.to[e])!),'d');
  col(edgeIds.map(e=>Math.round(g.distM[e]*10)),'u');col(edgeIds.map(e=>g.speedKph[e]),'b');col(edgeIds.map(e=>g.flags[e]),'b');col(edgeIds.map(e=>g.cls[e]),'b');
  col(names,'u');col(refs,'u');col(edgeIds.map(e=>wayMap.get(g.wayId[e])!),'d');col(wayIds,'d');col(counts,'u');
  for(const axis of [g.shapeLatDelta!,g.shapeLonDelta!]){const w=new Writer();for(const e of edgeIds){let last=0;for(let k=g.shapeStart![e];k<g.shapeStart![e+1];k++){w.z(axis[k]-last);last=axis[k];}}sections.push(Buffer.from(w.bytes()));}
  col(rIds.map(r=>nodeMap.get(g.restrictions!.via[r])!),'u');col(rIds.map(r=>edgeMap.get(g.restrictions!.from[r])!),'u');col(rIds.map(r=>edgeMap.get(g.restrictions!.to[r])!),'u');col(rIds.map(r=>g.restrictions!.kind[r]),'b');
  const bbox:Box=[Infinity,Infinity,-Infinity,-Infinity];for(const w of closed){const b=ways.get(w)!.box;bbox[0]=Math.min(bbox[0],b[0]);bbox[1]=Math.min(bbox[1],b[1]);bbox[2]=Math.max(bbox[2],b[2]);bbox[3]=Math.max(bbox[3],b[3]);}
  const header={region:partId,version:5,nodes:nodeIds.length,edges:edgeIds.length,shapePoints:counts.reduce((a,b)=>a+b,0),bbox,classes:g.classes,strings,wayTable:wayIds.length,restrictions:rIds.length,parentRawSha256:parentRawSha};
  const h=Buffer.from(JSON.stringify(header)),prefix=Buffer.alloc(8);prefix.write('WNG1');prefix.writeUInt32LE(h.length,4);
  const raw=Buffer.concat([prefix,h,...sections.flatMap(s=>{const w=new Writer();w.v(s.length);return[Buffer.from(w.bytes()),s];})]);
  const bytes=deflateRawSync(raw,{level:9,memLevel:9}),workingBytes=raw.length*2+nodeIds.length*28+edgeIds.length*110+(edgeIds.length<512?0:Math.min(131072,Math.ceil(edgeIds.length/128)*32));
  return {header,raw,bytes,workingBytes,edgeIds,nodeIds,rIds,closed};
 };
 const build=(key:string,seed:Set<number>,box:Box,depth=0)=>{
  if(!seed.size)return;
  const partId=`${id}-cell-${key}`,p=encode(seed,partId);
  if(p.bytes.length>8*1048576||p.workingBytes>22*1048576){
   if(depth>=5){skipped.push({id:partId,reason:'Whole-way/restriction closure exceeds compact budget',bytes:p.bytes.length,workingBytes:p.workingBytes});return;}
   const my=(box[0]+box[2])/2,mx=(box[1]+box[3])/2;
   const boxes:Box[]=[[box[0],box[1],my,mx],[box[0],mx,my,box[3]],[my,box[1],box[2],mx],[my,mx,box[2],box[3]]];
   boxes.forEach((b,i)=>build(`${key}-${i}`,new Set([...seed].filter(w=>meets(ways.get(w)!.box,b))),b,depth+1));return;
  }
  const back=decodeSignedRoadGraph(p.bytes);
  if(back.edges!==p.edgeIds.length||back.nodes!==p.nodeIds.length)throw Error('Graph size round trip failed');
  for(let n=0;n<back.nodes;n++){const source=p.nodeIds[n];if(back.lat[n]!==g.lat[source]||back.lon[n]!==g.lon[source])throw Error('Node geometry changed');}
  for(let e=0;e<back.edges;e++){
   const source=p.edgeIds[e];
   if(p.nodeIds[back.from[e]]!==g.from[source]||p.nodeIds[back.to[e]]!==g.to[source]||back.wayId[e]!==g.wayId[source]||back.distM[e]!==g.distM[source]||back.speedKph[e]!==g.speedKph[source]||back.flags[e]!==g.flags[source]||back.classes[back.cls[e]]!==g.classes[g.cls[source]]||back.strings[back.nameIdx[e]]!==g.strings[g.nameIdx[source]]||back.strings[back.refIdx[e]]!==g.strings[g.refIdx[source]])throw Error('Directed edge field changed');
   const a=back.shapeStart![e],b=g.shapeStart![source],count=back.shapeStart![e+1]-a;if(count!==g.shapeStart![source+1]-b)throw Error('Shape count changed');
   for(let k=0;k<count;k++)if(back.shapeLatDelta![a+k]!==g.shapeLatDelta![b+k]||back.shapeLonDelta![a+k]!==g.shapeLonDelta![b+k])throw Error('Interior geometry changed');
   covered[source]=1;
  }
  if(back.restrictions!.count!==p.rIds.length)throw Error('Restriction count changed');
  for(let r=0;r<p.rIds.length;r++){const old=p.rIds[r];if(p.nodeIds[back.restrictions!.via[r]]!==g.restrictions!.via[old]||p.edgeIds[back.restrictions!.from[r]]!==g.restrictions!.from[old]||p.edgeIds[back.restrictions!.to[r]]!==g.restrictions!.to[old]||back.restrictions!.kind[r]!==g.restrictions!.kind[old])throw Error('Restriction changed');}
  const file=partId+'.graph.bin',hash=sha(p.bytes);fs.writeFileSync(path.join(OUT,file+'.tmp'),p.bytes);fs.renameSync(path.join(OUT,file+'.tmp'),path.join(OUT,file));
  rows.push({id:partId,file,installed:true,version:5,scope:'subregion',tier:'watch-cell',parentRegion:parent.parentRegion||id.replace(/-hwy$/,''),country:parent.country,regionName:`${parent.regionName||parent.parentRegion||id} · cell ${key}`,bbox:p.header.bbox,clipBounds:box,bytes:p.bytes.length,rawBytes:p.raw.length,sha256:hash,nodes:p.header.nodes,edges:p.header.edges,shapePoints:p.header.shapePoints,ways:p.closed.size,restrictions:p.rIds.length,source:parent.source,sourceSha256:parent.sourceSha256,sourceUrl:parent.sourceUrl,generated:new Date().toISOString(),peakEstimate:p.workingBytes,partitionOf:id,partitionParentRawSha256:parentRawSha,sourceNote:'Exact represented graph fields; whole-way overlap and restriction-target closure. Not additional roads or proof of current legal access.'});
 };
 for(const [key,bin]of bins)build(key,bin.ids,bin.box);
 withIndexLock(INDEX,(index:{regions:any[]})=>{const live=index.regions.find(r=>r.id===id);if(live?.sha256!==parent.sha256)throw Error('Parent changed during partitioning');index.regions=index.regions.filter(r=>r.partitionOf!==id);index.regions.push(...rows);});
 const uniqueEdges=covered.reduce((a,b)=>a+b,0);
 const outcome={id,testedAt:new Date().toISOString(),parentSha256:parent.sha256,parentRawSha256:parentRawSha,parentEdges:g.edges,parentWayIds:ways.size,cells:rows.length,representedEdges:uniqueEdges,edgeCoveragePct:100*uniqueEdges/g.edges,exactFields:true,restrictionTargetClosure:true,maxTransferBytes:Math.max(0,...rows.map(r=>r.bytes)),maxWorkingEstimateBytes:Math.max(0,...rows.map(r=>r.peakEstimate)),totalCellBytes:rows.reduce((a,r)=>a+r.bytes,0),parentRetained:true,skipped,note:'100% means only the edges already represented in this parent graph. Overlaps deliberately add storage. Working bytes are a runtime model, not measured Apple Watch heap.'};
 report.parents=report.parents.filter((p:any)=>p.id!==id);report.parents.push(outcome);report.measuredAt=new Date().toISOString();fs.writeFileSync('docs/watch-graph-partitions.json',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(outcome));
 if(uniqueEdges!==g.edges)process.exitCode=1;
}
