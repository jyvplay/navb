import { chromium } from '@playwright/test';
import sharp from 'sharp';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
const base=process.env.WATCHNAV_TEST_URL||'http://127.0.0.1:3000';
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-webgl']});
const result={passed:false,checkedAt:new Date().toISOString(),note:'Desktop Chromium software GL; magenta pixels measured in canvas, not Apple Watch.'};
try {
 const p=await browser.newPage({viewport:{width:410,height:502}});const errs=[];p.on('pageerror',e=>errs.push(e.message));
 await p.goto(base+'/?embed=true',{waitUntil:'domcontentloaded'});
 await p.waitForFunction(()=>!!window.__watchnavControls?.routeInfo,{}, {timeout:40000});
 await p.getByRole('button',{name:'DEMO',exact:true}).first().click();
 await p.waitForFunction(()=>window.__watchnavControls?.simActive === true,{}, {timeout:15000});
 await p.evaluate(()=>window.__watchnavControls.toggleWeatherAll());
 await p.waitForTimeout(200);
 await p.evaluate(()=>window.__watchnavControls.toggleWeatherAll());
 await p.evaluate(()=>window.__watchnavControls.scrubSimProgress(.37));
 await p.waitForTimeout(1200);
 await p.evaluate(()=>{if(!window.__watchnavControls.simPaused)window.__watchnavControls.toggleRouteSim();});
 await p.waitForTimeout(1800);
 const canvas=p.locator('.watch-ui canvas').first();await canvas.waitFor({timeout:20000});
 const image=await p.screenshot({timeout:30000}); const {data,info}=await sharp(image).ensureAlpha().raw().toBuffer({resolveWithObject:true});
 let magenta=0, white=0; for(let y=Math.floor(info.height*.28);y<info.height-40;y++)for(let x=25;x<info.width-40;x++){
  const i=(y*info.width+x)*4, r=data[i],g=data[i+1],b=data[i+2];
  if(r>175&&b>105&&g<135&&r>g*1.6&&b>g*1.3) magenta++;
  if(r>225&&g>225&&b>225) white++;
 }
 result.canvas={width:info.width,height:info.height,magenta,white};
 result.progress=await p.evaluate(()=>({progress:window.__watchnavControls.simProgressFrac,weather:window.__watchnavControls.weatherFxOn,routeKm:window.__watchnavControls.routeInfo?.km}));
 assert.ok(result.progress.progress>.25&&result.progress.progress<.5,`demo seeks to 37%: ${JSON.stringify(result.progress)}`);
 assert.ok(result.progress.weather,'radar switch is on');
 assert.ok(magenta>30,`route ribbon remains visible beneath radar: ${JSON.stringify(result.canvas)}`);
 assert.deepEqual(errs,[]); result.passed=true;
}finally{await fs.writeFile('test-results/route-visible-at-speed.json',JSON.stringify(result,null,2)+'\n');await browser.close()}
console.log(result);
