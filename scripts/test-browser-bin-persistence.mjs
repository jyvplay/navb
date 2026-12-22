#!/usr/bin/env node
/** Real Chromium disk-backed Cache Storage; close/reopen browser and disable network. Not watchOS certification. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
const base=process.env.TEST_BASE_URL||'http://127.0.0.1:3000';
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'watchnav-retention-'));
const bundle=await build({entryPoints:['src/reference/engine/deviceLibrary.ts'],bundle:true,write:false,format:'iife',globalName:'DeviceLibrary',platform:'browser',target:'es2020'});
const code=bundle.outputFiles[0].text;
const catalog=JSON.parse(fs.readFileSync('public/routing/index.json','utf8'));
const row=catalog.regions.find(r=>r.id==='district-of-columbia'&&r.installed);
assert.ok(row&&fs.existsSync('public/routing/'+row.file),'DC graph required');
const part={url:`/routing/${row.file}?sha256=${row.sha256}`,bytes:row.bytes,sha:row.sha256};
const options={headless:true,args:['--no-sandbox'],viewport:{width:410,height:502}};
let context;
const result={testedAt:new Date().toISOString(),passed:false,environment:'Chromium persistent context; real disk-backed browser cache, not physical Apple Watch',file:row.file,bytes:row.bytes,sha256:row.sha256};
try {
  context=await chromium.launchPersistentContext(profile,options);
  let page=await context.newPage();
  await page.goto(base+'/wrist?wearable=1',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller,{},{timeout:90000});
  await page.addScriptTag({content:code});
  await page.evaluate(async part=>{
    await DeviceLibrary.saveMap({id:'retention-check',label:'District of Columbia',place:'US',kind:'State index',detail:'Real source graph',parts:[part]},new AbortController().signal,()=>{},undefined,false);
    const old=await caches.open('advosm-watchnav-shell-obsolete-test');await old.put('/obsolete',new Response('old'));
    await caches.delete('advosm-watchnav-shell-obsolete-test');
  },part);
  result.saved=await page.evaluate(()=>DeviceLibrary.verifySavedFiles());
  assert.deepEqual(result.saved,{files:1,bytes:row.bytes,failed:[]});
  await context.close();
  context=await chromium.launchPersistentContext(profile,options);
  await context.setOffline(true);
  page=await context.newPage();
  await page.goto(base+'/wrist?wearable=1',{waitUntil:'domcontentloaded',timeout:45000});
  await page.addScriptTag({content:code});
  result.afterBrowserRestart=await page.evaluate(async()=>({audit:await DeviceLibrary.verifySavedFiles(),receipts:(await DeviceLibrary.savedMaps()).length,controller:!!navigator.serviceWorker.controller,online:navigator.onLine}));
  assert.deepEqual(result.afterBrowserRestart.audit,{files:1,bytes:row.bytes,failed:[]});
  assert.equal(result.afterBrowserRestart.receipts,1);assert.equal(result.afterBrowserRestart.online,false);
  result.offlineGraphRead=await page.evaluate(async part=>{
    const r=await fetch(part.url);const b=await r.arrayBuffer();const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join('');return {status:r.status,bytes:b.byteLength,sha256:hash};
  },part);
  assert.equal(result.offlineGraphRead.sha256,row.sha256);assert.equal(result.offlineGraphRead.bytes,row.bytes);
  // A missing/corrupt body cannot pass the explicit audit even if a forged header still matches.
  await page.evaluate(async part=>{await(await caches.open('watchnav-explicit-maps-v1')).put(part.url,new Response(new Uint8Array([1,2,3]),{headers:{'X-WatchNav-SHA256':part.sha}}));},part);
  const corrupt=await page.evaluate(()=>DeviceLibrary.verifySavedFiles());assert.equal(corrupt.failed.length,1);
  assert.equal(await page.evaluate(async()=>(await DeviceLibrary.savedMaps()).length),0,'known corrupt receipt cannot appear Saved');
  result.corruptionDetected=true;result.passed=true;
} catch(e){result.error=String(e);process.exitCode=1;}
finally {if(context)await context.close();fs.rmSync(profile,{recursive:true,force:true});fs.mkdirSync('test-results',{recursive:true});fs.writeFileSync('test-results/current-browser-persistence.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result,null,2));}
