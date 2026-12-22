import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';import fs from 'node:fs';
const base=process.env.TEST_BASE_URL||'http://127.0.0.1:3000';
const browser=await chromium.launch({args:['--no-sandbox','--disable-dev-shm-usage','--disable-webgl','--disable-gpu']});
try{
 const context=await browser.newContext({viewport:{width:205,height:251}});const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.addInitScript(()=>localStorage.setItem('watchnav.display-fps.v1','1'));
 await page.goto(base+'/wrist?wearable=1',{waitUntil:'domcontentloaded'});await page.locator('[data-wrist-hud]').waitFor({timeout:45000});
 await page.waitForFunction(()=>navigator.serviceWorker?.controller?.scriptURL.includes('entry=wrist'),null,{timeout:90000});
 const manifests=await page.evaluate(async()=>{const get=async entry=>(await fetch('/api/offline-shell?entry='+entry)).json();return {wrist:await get('wrist'),studio:await get('studio')};});assert.ok(manifests.wrist.routeScoped);assert.ok(manifests.wrist.files.length<manifests.studio.files.length);
 await context.setOffline(true);await page.goto(base+'/wrist?wearable=1',{waitUntil:'domcontentloaded'});await page.locator('[data-wrist-hud]').waitFor({timeout:45000});assert.equal(await page.locator('.studio-header').count(),0);
 await page.getByRole('button',{name:'Open watch tools',exact:true}).click();await page.getByRole('button',{name:'Display',exact:true}).click();await page.getByRole('button',{name:'5 fps',exact:true}).click();assert.equal(await page.evaluate(()=>localStorage.getItem('watchnav.display-fps.v1')),'5');
 const starter=await page.evaluate(async()=>{const r=await fetch('/demo-tiles/golden-approach.jpgs');const b=await r.arrayBuffer();return {ok:r.ok,bytes:b.byteLength,sha:[...new Uint8Array(await crypto.subtle.digest('SHA-256',b))].map(v=>v.toString(16).padStart(2,'0')).join('')};});
 const seed=JSON.parse(fs.readFileSync('public/demo-tiles/index.json')).find(v=>v.id==='approach');assert.ok(starter.ok);assert.equal(starter.sha,seed.sha256);assert.deepEqual(errors,[]);
 const report={testedAt:new Date().toISOString(),passed:true,device:'205 × 251 Chromium viewport; not a physical Apple Watch',wristStaticResources:manifests.wrist.files.length,studioStaticResources:manifests.studio.files.length,offlineStartup:true,offlineDisplaySettings:true,offlineAerialHashVerified:true,errors};fs.writeFileSync('test-results/wrist-cold-offline.json',JSON.stringify(report,null,2));console.log(report);
}finally{await browser.close();}
