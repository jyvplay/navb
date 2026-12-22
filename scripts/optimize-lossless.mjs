#!/usr/bin/env node
/** Exact payload recompression. The existing fflate decoder is unchanged; no coordinate or address quantization. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { inflateSync } from 'fflate';
import { withIndexLock } from './lib/index-lock.mjs';
const arg = (k,d) => process.argv.find(x => x.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const timeBudget = Number(arg('minutes','8')) * 60000;
const maxMiB = Number(arg('max-mib','24'));
const zopfliMax = Number(arg('zopfli-max-mib','0.6')) * 1048576;
const file = 'public/routing/index.json', started = Date.now();
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
const plan=[];
for(const r of JSON.parse(fs.readFileSync(file,'utf8')).regions) {
  if(r.scope==='neighborhood') continue;
  for(const [f,h,b] of [['addrFile','addrSha256','addrBytes'],['file','sha256','bytes'],['poiFile','poiSha256','poiBytes']]) {
    if(r[f] && r[b] <= maxMiB*1048576 && fs.existsSync('public/routing/'+r[f])) plan.push({id:r.id,file:r[f],f,h,b,sha:r[h],bytes:r[b]});
  }
}
plan.sort((a,b)=>Number(!a.file.includes('.addr.'))-Number(!b.file.includes('.addr.'))||a.bytes-b.bytes);
const receipt={measuredAt:new Date().toISOString(), method:'Smallest of existing, zlib-9 default/filtered/RLE at memory levels 8/9, and bounded Zopfli. Exact raw bytes verified by both zlib and production fflate. No changes to address records, coordinates, names, topology or restrictions.', files:[], totals:{before:0,after:0,saved:0,savedPct:0,files:0}};
const previousPath='docs/lossless-compression.json';
try { const prior=JSON.parse(fs.readFileSync(previousPath,'utf8'));receipt.files=prior.files.filter(f=>fs.existsSync(path.join('public/routing',f.file)) && hash(fs.readFileSync(path.join('public/routing',f.file)))===f.sha256); } catch {}
const publish=()=>{receipt.measuredAt=new Date().toISOString();receipt.totals=receipt.files.reduce((a,r)=>({before:a.before+r.before,after:a.after+r.after,saved:a.saved+r.before-r.after,files:a.files+1,savedPct:0}),{before:0,after:0,saved:0,files:0,savedPct:0});receipt.totals.savedPct=receipt.totals.before?+(100*receipt.totals.saved/receipt.totals.before).toFixed(3):0;fs.writeFileSync(previousPath+'.tmp',JSON.stringify(receipt,null,2)+'\n');fs.renameSync(previousPath+'.tmp',previousPath);};
for(const p of plan) {
  if(Date.now()-started>timeBudget)break;
  const name=path.join('public/routing',p.file),original=fs.readFileSync(name);
  if(original.length!==p.bytes||hash(original)!==p.sha)continue;
  const raw=zlib.inflateRawSync(original,{maxOutputLength:192*1048576}), rawSha=hash(raw);
  let best=original, codec='existing';
  for(const memLevel of [8,9])for(const strategy of [zlib.constants.Z_DEFAULT_STRATEGY,zlib.constants.Z_FILTERED,zlib.constants.Z_RLE]){
    const candidate=zlib.deflateRawSync(raw,{level:9,memLevel,strategy});
    if(candidate.length<best.length){best=candidate;codec=`zlib-9/m${memLevel}/s${strategy}`;}
  }
  if(original.length<=zopfliMax && Date.now()-started<timeBudget-45000){
    const r=spawnSync('python3',['scripts/compact-zopfli.py'],{input:best,timeout:45000,maxBuffer:192*1048576,env:{...process.env,WATCHNAV_ZOPFLI_ITERATIONS:'8'}});
    if(r.status===0&&r.stdout.length<best.length){best=r.stdout;codec='zopfli-8';}
  }
  const t=performance.now();const decoded=inflateSync(best);const decodeMs=+(performance.now()-t).toFixed(2);
  if(!Buffer.from(decoded).equals(raw)||!zlib.inflateRawSync(best).equals(raw))throw Error('Lossless check failed: '+p.file);
  const sha=hash(best);
  withIndexLock(file, index=>{
    const row=index.regions.find(r=>r.id===p.id);
    if(!row||row[p.h]!==p.sha)throw Error('Catalog changed while optimizing '+p.id);
    if(p.f==='addrFile') row.addrRawBytes=raw.length;
    if(best.length<original.length){
      fs.writeFileSync(name+'.tmp',best);fs.renameSync(name+'.tmp',name);
      row[p.h]=sha;row[p.b]=best.length;
      (row.losslessOptimization??={})[p.f]={rawSha256:rawSha,rawBytes:raw.length,previousSha256:p.sha,previousBytes:original.length,codec,verifiedAt:new Date().toISOString()};
    }
  });
  const prior=receipt.files.find(f=>f.file===p.file&&f.rawSha256===rawSha);
  receipt.files=receipt.files.filter(f=>f.file!==p.file);
  receipt.files.push({region:p.id,file:p.file,before:prior?.before??original.length,after:best.length,rawBytes:raw.length,rawSha256:rawSha,sha256:sha,previousSha256:prior?.previousSha256??p.sha,codec,exact:true,decodeMs,kind:p.file.includes('.addr.')?'exact-addresses':p.file.includes('.graph.')?'directed-graph':'places'});
  publish();console.log(p.file,original.length,'->',best.length,'saved',original.length-best.length,'bytes; exact');
}
publish();console.log(JSON.stringify(receipt.totals));
