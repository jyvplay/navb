#!/usr/bin/env node
/** Publish small, offline-cacheable evidence. No client imports of the continental data corpus. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const digest = b => crypto.createHash('sha256').update(b).digest('hex');
async function verified(rel,bytes,sha) {
  if(!rel || !Number.isSafeInteger(bytes) || !/^[a-f0-9]{64}$/i.test(sha??'')) return false;
  const file=path.join('public',rel.replace(/^\//,''));
  try {if(fs.statSync(file).size!==bytes)return false;const h=crypto.createHash('sha256');for await(const c of fs.createReadStream(file))h.update(c);return h.digest('hex')===sha;}catch{return false;}
}
const index=read('public/routing/index.json'), source=read('scripts/geofabrik/regions.json').regions;
const sourceById=new Map(source.map(r=>[r.id,r]));
const neighborhoods=read('public/neighborhoods.json').filter(n=>{try{const b=Buffer.from(read('data/neighborhoods/'+n.id+'.json').graph,'base64');return b.length===n.bytes&&digest(b)===n.sha256;}catch{return false;}}), neighborhoodIds=new Set(neighborhoods.map(r=>r.id));
const coverage=read('public/coverage.json');
const regions=[];
for(const r of index.regions) {
  if(r.scope==='neighborhood'||r.scope==='poi-index'||!await verified('/routing/'+r.file,r.bytes,r.sha256)) continue;
  const parent=r.parentRegion||r.id.replace(/-hwy$/,''), meta=sourceById.get(parent);
  const addressOk=await verified('/routing/'+r.addrFile,r.addrBytes,r.addrSha256);
  regions.push({id:r.id,parent,label:r.regionName||meta?.name||parent.split('-').map(w=>w[0].toUpperCase()+w.slice(1)).join(' '),country:r.country||meta?.country||'unknown',scope:r.scope||'state',graphFile:r.file,graphSha256:r.sha256,graphBytes:r.bytes,ways:r.ways??0,addresses:addressOk?r.addrCount??0:0,addressBytes:addressOk?r.addrBytes:0,builtAt:r.generated||null,transferFitsCompact:r.bytes<=8*1048576});
}
const seams=read('public/routing/seams.json'), valid=new Map(regions.map(r=>[r.id,r.graphSha256]));
for(const n of neighborhoods) if(seams.shards?.[n.id]===n.sha256)valid.set(n.id,n.sha256);
const adjacency=new Map([...valid.keys()].map(id=>[id,new Set()]));let joins=0, staleJoins=0;
for(const p of seams.pairs||[]) {
  if(!valid.has(p.a)||!valid.has(p.b)||seams.shards[p.a]!==valid.get(p.a)||seams.shards[p.b]!==valid.get(p.b)){staleJoins++;continue;}
  adjacency.get(p.a).add(p.b);adjacency.get(p.b).add(p.a);joins++;
}
const seen=new Set(),groups=[];
for(const id of adjacency.keys())if(!seen.has(id)) {const ids=[id];seen.add(id);for(let i=0;i<ids.length;i++)for(const n of adjacency.get(ids[i]))if(!seen.has(n)){seen.add(n);ids.push(n);}groups.push(ids.sort());}
groups.sort((a,b)=>b.length-a.length);
const counties=read('public/tiger/index.json');let countyFiles=0,countyRoadFeatures=0;
for(const c of counties.counties)if(/^\d{5}$/.test(c.fips)&&await verified(c.file,c.bytes,c.sha256)){countyFiles++;countyRoadFeatures+=c.roads||0;}
const states=read('public/prisec/index.json');let stateFiles=0;
for(const s of states.states)if(await verified(s.file,s.bytes,s.sha256))stateFiles++;
let compression=null;try{compression=read('docs/lossless-compression.json');}catch{}
const countries=['US','CA','MX'].map(code=>{const rows=regions.filter(r=>r.country===code);return {code,availableSources:new Set(rows.filter(r=>sourceById.has(r.parent)).map(r=>r.parent)).size,catalogSources:source.filter(r=>r.country===code).length,fullRegions:rows.filter(r=>r.scope!=='backbone'&&r.scope!=='subregion').length,backbones:rows.filter(r=>r.scope==='backbone').length};});
const data={schemaVersion:1,measuredAt:new Date().toISOString(),databaseMeasuredAt:coverage.measuredAt,catalogSha256:digest(fs.readFileSync('public/routing/index.json')),database:{roadWayIds:coverage.postgres?.osmWays??null,taggedAddressNodes:coverage.postgres?.addresses??null},counts:{regionalGraphs:regions.length,neighborhoods:neighborhoodIds.size,directedShards:valid.size,countyFiles,countyCatalog:counties.directoryCount??3233,countyRoadFeatures,censusStateFiles:stateFiles,censusStateCatalog:52,cityWindows:coverage.catalogs?.city?.present??0,connectedGroups:groups.length,exactJoins:joins,staleJoins,largestGroup:groups[0]?.length??0},countries,regions:regions.sort((a,b)=>a.country.localeCompare(b.country)||a.label.localeCompare(b.label)||a.scope.localeCompare(b.scope)),groups,compression:compression?{measuredAt:compression.measuredAt,...compression.totals,exact:compression.files.every(f=>f.exact)}:null,world:{roadCountCompletenessPct:null,addressCompletenessPct:null,reason:'No unit-consistent census of all physical North America roads or addresses. OSM way IDs, Census features and physical roads are different units; overlapping layers must not be added.',addressReferenceRatioPct:coverage.realWorldPercentages?.addressPctOfNorthAmerica??null,addressReferenceNote:'Ratio to an approximate mixed US/Canada/Mexico delivery-point/dwelling reference; NOT an address completeness percentage.'},routing:{allNorthAmerica:false,arbitraryAddressToAddress:false,localOnlyContinent:false,reason:'Directed travel is available only on connected installed data, under represented restrictions and device budgets. Census state/county layers are display/search/planning, not legal turn-by-turn. Exact seam joins are necessary but do not certify every end-to-end route, border crossing, access rule or closure.'}};
fs.writeFileSync('public/network-status.json.tmp',JSON.stringify(data,null,2)+'\n');fs.renameSync('public/network-status.json.tmp','public/network-status.json');
console.log(JSON.stringify({measuredAt:data.measuredAt,...data.counts,countries:data.countries,db:data.database}));
