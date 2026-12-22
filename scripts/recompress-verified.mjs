#!/usr/bin/env node
/** Lossless build-only repack. New content-addressed files + atomic index publication; old files kept.
 * No silent hash repair, no acceptance of mismatched inputs. --ids=iowa-hwy,arkansas-hwy
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { withIndexLock } from './lib/index-lock.mjs';
const ids=new Set((process.argv.find(a=>a.startsWith('--ids='))||'--ids=iowa-hwy,arkansas-hwy').slice(6).split(','));
const file='public/routing/index.json',idx=JSON.parse(fs.readFileSync(file)),report={at:new Date().toISOString(),codec:'raw-DEFLATE (decoder unchanged)',files:[],before:0,after:0};
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
for(const row of idx.regions.filter(r=>ids.has(r.id)&&r.installed))for(const [fk,bk,hk,suffix] of [['file','bytes','sha256','graph'],['addrFile','addrBytes','addrSha256','addr'],['poiFile','poiBytes','poiSha256','poi']]){
 if(!row[fk])continue;
 const old=fs.readFileSync('public/routing/'+row[fk]);
 if(old.length!==row[bk]||sha(old)!==row[hk])throw Error('Source mismatch: '+row[fk]);
 const raw=zlib.inflateRawSync(old,{maxOutputLength:128*1048576});
 const run=spawnSync('python3',['scripts/compact-zopfli.py'],{input:old,timeout:45000,maxBuffer:128*1048576});
 const packed=run.status===0&&run.stdout.length<old.length?run.stdout:old;
 if(!zlib.inflateRawSync(packed).equals(raw))throw Error('Inflated bytes changed');
 const digest=sha(packed),name=`${row.id}-${digest.slice(0,12)}.${suffix}.bin`;
 if(packed.length<old.length){
  fs.writeFileSync('public/routing/'+name+'.part',packed);fs.renameSync('public/routing/'+name+'.part','public/routing/'+name);
  withIndexLock(file,current=>{const r=current.regions.find(r=>r.id===row.id);if(r[hk]!==row[hk])throw Error('Concurrent index update');r[fk]=name;r[bk]=packed.length;r[hk]=digest;});
 }
 report.before+=old.length;report.after+=packed.length;
 report.files.push({id:row.id,part:suffix,before:old.length,after:packed.length,decodedSha256:sha(raw),exact:true,zopfliCompleted:run.status===0});
}
report.savedBytes=report.before-report.after;report.savedPercent=report.before?100*report.savedBytes/report.before:0;
fs.writeFileSync('docs/current-compression-receipt.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report));
