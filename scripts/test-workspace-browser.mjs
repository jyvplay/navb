import { chromium, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const base=process.env.WATCHNAV_TEST_URL||'http://localhost:3000';
const profile=await fs.mkdtemp(path.join(os.tmpdir(),'watchnav-workspace-'));
const options={headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--use-angle=swiftshader','--enable-unsafe-swiftshader'],viewport:{width:1440,height:1000},deviceScaleFactor:1};
const checks=[],errors=[];
let context;
const pass=name=>{checks.push(name);console.log('PASS',name);};
try{
  context=await chromium.launchPersistentContext(profile,options);
  let page=context.pages()[0]||await context.newPage();
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base,{waitUntil:'domcontentloaded'});
  await expect(page.getByRole('heading',{name:'Navigation console',exact:true})).toBeVisible({timeout:40000});
  await page.waitForFunction(()=>Boolean(window.__watchnavControls?.routeInfo),{timeout:40000});
  await page.waitForTimeout(6000);
  await page.screenshot({path:'test-results/console-final.png',fullPage:true});
  await page.getByRole('button',{name:'Start simulation',exact:true}).click();
  await expect(page.getByRole('button',{name:'Pause simulation',exact:true})).toBeVisible();
  // JJ's Lab on-map HUD: icons-only dock by default (no text pills blocking the map).
  for (const chip of ['eco','corner','inside']) await expect(page.locator(`[data-lab-nav-hud] [data-lab-chip="${chip}"]`).first()).toBeVisible({timeout:15000});
  const dockText = await page.locator('[data-lab-nav-hud]').first().innerText();
  if (/ECO-GLIDE|CORNER ADVISORY|INSIDE-LINE POTENTIAL|HORIZON PEAK/i.test(dockText)) throw Error('Lab dock must default to icons-only, found text: '+dockText.slice(0,160));
  // Expand ECO icon -> detail card appears with full reading; collapse again.
  await page.locator('[data-lab-nav-hud] [data-lab-chip="eco"]').first().click();
  await expect(page.locator('[data-lab-nav-hud] [data-lab-detail]').first()).toBeVisible({timeout:8000});
  await page.locator('[data-lab-nav-hud] [data-lab-chip="eco"]').first().click();
  await expect(page.locator('[data-lab-nav-hud] [data-lab-detail]')).toHaveCount(0, {timeout:8000});
  // Expand INSIDE icon -> scope buttons work inside the detail card (not on the icon itself).
  await page.locator('[data-lab-nav-hud] [data-lab-chip="inside"]').first().click();
  const scopeBtn = page.locator('[data-lab-nav-hud] [data-lab-detail] button').filter({hasText:/Next|Rem|All/i}).first();
  await expect(scopeBtn).toBeVisible({timeout:8000});
  const scopeBefore = await scopeBtn.innerText();
  await scopeBtn.click();
  await page.waitForTimeout(400);
  checks.push('Lab icon dock icons-only + expandable detail verified (scope button: '+scopeBefore.trim().slice(0,40)+')');
  await page.keyboard.press('Escape').catch(()=>{});
  await page.locator('[data-lab-nav-hud] [data-lab-chip="inside"]').first().click().catch(()=>{});
  await page.getByRole('button',{name:'Pause simulation',exact:true}).click();
  pass('Simulation start and pause');
  await page.getByRole('button',{name:'360° orbit',exact:true}).click();
  await expect(page.getByRole('button',{name:'End orbit',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'End orbit',exact:true}).click();
  const satellite=page.getByRole('switch',{name:/Satellite imagery/});
  const before=await satellite.getAttribute('aria-checked');await satellite.click();await expect(satellite).toHaveAttribute('aria-checked',before==='true'?'false':'true');await satellite.click();
  pass('Destination orbit and satellite layer toggle');
  await page.getByRole('button',{name:'Plan route',exact:true}).click();
  await expect(page.getByRole('heading',{name:'A new way to get there.'})).toBeVisible();
  await page.getByRole('button',{name:'Calculate route',exact:true}).click();
  await expect(page.getByText('Route preview ready',{exact:true})).toBeVisible({timeout:100000});
  await page.getByLabel('Name this route').fill('Golden browser smoke test');
  await page.locator('.prepared-actions .quiet-btn').click();
  await expect(page.getByRole('button',{name:'Saved to your library',exact:true})).toBeVisible({timeout:15000});
  await page.getByRole('button',{name:'View route',exact:true}).click();
  await page.getByRole('button',{name:'Saved routes',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Golden browser smoke test',exact:true})).toBeVisible();
  pass('Desktop A-to-B planning and PostgreSQL endpoint save');
  await page.reload({waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Saved routes',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Golden browser smoke test',exact:true})).toBeVisible({timeout:30000});
  const own=await(await context.request.get(base+'/api/journeys')).json();
  const saved=own.journeys.find(j=>j.name==='Golden browser smoke test');
  if(!saved)throw Error('Saved endpoint row not returned to its owner.');
  const other=await chromium.launchPersistentContext(await fs.mkdtemp(path.join(os.tmpdir(),'watchnav-isolation-')),options);
  try{
    const response=await other.request.get(base+'/api/journeys');const outsider=await response.json();
    if(!response.ok()||outsider.journeys.some(j=>j.id===saved.id))throw Error('Workspace ownership isolation failed.');
    const deletion=await other.request.delete(base+'/api/journeys?id='+saved.id);
    if(deletion.status()!==404)throw Error('Cross-workspace deletion was not rejected.');
    const invalid=await other.request.post(base+'/api/journeys',{data:{...saved,origin:{lat:91,lon:0,label:'Invalid'}}});
    if(invalid.status()!==400)throw Error('Invalid endpoint was accepted.');
  }finally{await other.close();}
  pass('Saved endpoints survive reload; owner isolation and invalid input rejection');
  await page.getByRole('button',{name:'Delete Golden browser smoke test',exact:true}).click();
  await page.locator('.journey-row').filter({hasText:'Golden browser smoke test'}).getByRole('button',{name:'Delete',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Golden browser smoke test',exact:true})).toHaveCount(0);
  pass('Confirmed saved-route deletion');
  await page.getByRole('button',{name:'Navigation',exact:true}).click();
  await page.getByRole('button',{name:'Open on watch',exact:true}).click();
  await expect(page.getByLabel('Watch link')).toHaveValue(/embed=true/);
  await page.getByRole('button',{name:'Close dialog',exact:true}).click();
  pass('Watch connection link and disclosure');
  // Verify GPU raster-gl-refine.js never vertically flips tiles (asymmetric 4-quadrant test)
  const orient = await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 128; c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = '#ff0000'; g.fillRect(0, 0, 64, 64);     // TL = Red
    g.fillStyle = '#00ff00'; g.fillRect(64, 0, 64, 64);    // TR = Green
    g.fillStyle = '#0000ff'; g.fillRect(0, 64, 64, 64);    // BL = Blue
    g.fillStyle = '#ffff00'; g.fillRect(64, 64, 64, 64);   // BR = Yellow
    const bmp = await createImageBitmap(c);
    const out = await new Promise((resolve, reject) => {
      const w = new Worker('/raster-refine.worker.js');
      w.onerror = e => reject(new Error(e.message || 'worker error'));
      w.onmessage = ({ data }) => { w.terminate(); resolve(data); };
      w.postMessage({ bitmap: bmp, mode: 'aerial720' }, [bmp]);
    });
    if (!out || out.width !== 256 || out.height !== 256) return { ok: false, reason: 'bad output size' };
    const o = document.createElement('canvas'); o.width = 256; o.height = 256;
    const og = o.getContext('2d'); og.drawImage(out, 0, 0); out.close();
    const px = (x, y) => Array.from(og.getImageData(x, y, 1, 1).data);
    const tl = px(32, 32), tr = px(224, 32), bl = px(32, 224), br = px(224, 224);
    const ok = tl[0] > 200 && tl[1] < 40 && tl[2] < 40
      && tr[1] > 200 && tr[0] < 40 && tr[2] < 40
      && bl[2] > 200 && bl[0] < 40 && bl[1] < 40
      && br[0] > 200 && br[1] > 200 && br[2] < 40;
    return { ok, tl, tr, bl, br };
  });
  if (!orient.ok) throw Error('raster-gl-refine tile orientation inverted: ' + JSON.stringify(orient));
  pass('GPU/Worker tile orientation north-up verified (zero vertical flip)');
  await page.getByRole('button',{name:'System stats',exact:true}).click();
  const inventoryResponse = await context.request.get(base+'/api/coverage');
  const inventory = await inventoryResponse.json();
  if (!inventoryResponse.ok() || inventory.database.status !== 'ok' || !inventory.database.osmWays || !inventory.database.addresses) throw Error('Live corpus measurement unavailable');
  await expect(page.locator('.coverage-value').filter({hasText:'Road way rows'}).locator('b')).toHaveText(inventory.database.osmWays.toLocaleString('en-US'));
  await expect(page.locator('.coverage-value').filter({hasText:'Address nodes'}).locator('b')).toHaveText(inventory.database.addresses.toLocaleString('en-US'));
  pass(`Live database coverage diagnostics (${inventory.database.osmWays} ways, ${inventory.database.addresses} address nodes)`);
  await page.getByRole('button',{name:'Map library',exact:true}).click();
  await page.getByLabel('Search map library').fill('Golden');
  await expect(page.locator('.atlas-row').filter({hasText:'Golden'}).first()).toBeVisible({timeout:20000});
  const row=page.locator('.atlas-row').filter({hasText:'Golden'}).first();
  const saveButton=row.locator('button.area-save').filter({hasText:/Save/}).first();
  if(await saveButton.count()){
    await saveButton.click();
    await expect(row.locator('button.area-save.is-saved').first()).toBeVisible({timeout:30000});
    pass('Checksum-verified map save');
  }else throw Error('The Golden map save control is unavailable.');
  await page.getByRole('button',{name:'State index',exact:true}).click();
  await page.getByLabel('Search map library').fill('District of Columbia');
  const region = page.locator('.atlas-row').filter({hasText:'District Of Columbia'}).first();
  await region.getByRole('button',{name:'Save District Of Columbia',exact:true}).click({timeout:25000});
  await expect(region.locator('.area-save.is-saved')).toBeVisible({timeout:30000});
  pass('Verified Geofabrik region is downloadable rather than catalog-only');
  await page.getByLabel('Search map library').fill('Colorado Front Range');
  const frontRange=page.locator('.atlas-row').filter({hasText:'Colorado Front Range'}).first();
  await frontRange.getByRole('button',{name:'Save Colorado Front Range',exact:true}).click({timeout:25000});
  await expect(frontRange.locator('.area-save.is-saved')).toBeVisible({timeout:30000});
  pass('Front Range graph and address pack saved with a checksum receipt');
  await page.getByLabel('Search map library').fill('Colorado highways');
  const backbone=page.locator('.atlas-row').filter({hasText:'Colorado highways'}).first();
  await backbone.getByRole('button',{name:'Save Colorado highways',exact:true}).click({timeout:25000});
  await expect(backbone.locator('.area-save.is-saved')).toBeVisible({timeout:30000});
  pass('Colorado highway backbone and its college/bar/worship place pack saved with a checksum receipt');
  await page.evaluate(async()=>{await navigator.serviceWorker.ready;});
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller,{timeout:60000});
  await page.waitForTimeout(1500);
  const compact=await context.newPage();await compact.setViewportSize({width:205,height:251});
  await compact.goto(base+'/?embed=true',{waitUntil:'domcontentloaded'});
  await compact.waitForSelector('.watch-ui',{timeout:40000});
  await compact.waitForTimeout(2000);
  if(await compact.locator('.studio-header').count())throw Error('Compact view still contains desktop chrome.');
  await compact.screenshot({path:'test-results/watch-compact.png'});await compact.close();
  pass('205 × 251 bezel-free compact rendering');
  await context.close();context=null;
  context=await chromium.launchPersistentContext(profile,options);await context.setOffline(true);
  page=context.pages()[0]||await context.newPage();
  await page.goto(base,{waitUntil:'domcontentloaded',timeout:30000});
  await expect(page.getByRole('heading',{name:'Navigation console',exact:true})).toBeVisible({timeout:40000});
  await page.getByRole('button',{name:'Map library',exact:true}).click();
  await page.getByRole('button',{name:'Saved',exact:true}).click();
  await expect(page.locator('.area-save.is-saved').first()).toBeVisible({timeout:30000});
  pass('Offline browser process restart and saved-map receipt');
  const seeded = await page.evaluate(async () => {
    const areas = await fetch('/neighborhoods.json').then(r => r.json());
    const golden = areas.filter(x => x.id.startsWith('golden'));
    const urls = [...golden.flatMap(x => [`/routing/${x.file}?sha256=${x.sha256}`, `/scenes/${x.sceneFile}?sha256=${x.sceneSha256}`]), '/demo-tiles/golden-corridor.jpgs'];
    const responses = await Promise.all(urls.map(url => fetch(url)));
    return { areas: golden.length, verified: responses.filter(r => r.ok && r.headers.get('X-WatchNav-SHA256')?.length === 64).length, expected: urls.length };
  });
  if (seeded.areas !== 4 || seeded.verified !== seeded.expected) throw Error('Golden offline starter missing verified bytes: '+JSON.stringify(seeded));
  pass('Golden starter serves all four graph/footprint windows and corridor imagery offline');
  await page.getByRole('button',{name:'Navigation',exact:true}).click();
  await page.getByRole('button',{name:'Plan route',exact:true}).click();
  for (const [label, query] of [['STARTING POINT','38.89767, -77.03221'], ['DESTINATION','38.90739, -77.04248']]) {
    await page.getByLabel(label,{exact:true}).fill(query);
    await page.getByLabel(label,{exact:true}).press('Enter');
    await page.locator('.place-results button').first().click();
  }
  await page.getByRole('button',{name:'Calculate route',exact:true}).click();
  await expect(page.getByText('Route preview ready',{exact:true})).toBeVisible({timeout:45000});
  const computed = await page.evaluate(() => window.__watchnavControls?.routeInfo);
  if (!computed || computed.km < 0.5 || computed.km > 4) throw Error('Unexpected route calculated offline: '+JSON.stringify(computed));
  pass(`New directed D.C. route from saved Geofabrik bytes after network cut (${computed.km.toFixed(2)} km)`);
  await page.getByRole('button',{name:'View route',exact:true}).click();
  await page.getByRole('button',{name:'Plan route',exact:true}).click();
  for (const [label,query] of [['STARTING POINT','39.7557, -105.2207'],['DESTINATION','39.7392, -104.9903']]) {
    const input=page.getByLabel(label,{exact:true});
    await input.fill(query); await input.press('Enter');
    await page.locator('.place-results button').first().click();
  }
  await page.getByRole('button',{name:'Calculate route',exact:true}).click();
  await expect(page.getByText('Route preview ready',{exact:true})).toBeVisible({timeout:45000});
  const front=await page.evaluate(() => window.__watchnavControls?.routeInfo);
  if (!front || front.km < 20 || front.km > 30) throw Error('Unexpected offline Front Range route: '+JSON.stringify(front));
  pass(`New Golden–Denver route from saved Front Range graph after network cut (${front.km.toFixed(2)} km)`);
  const persisted=await page.evaluate(async()=>{
    const index=await (await fetch('/routing/index.json')).json();
    const row=index.regions.find(r=>r.id==='colorado-hwy');
    const out={};
    for(const [name,file,sha,bytes] of [['graph',row.file,row.sha256,row.bytes],['places',row.poiFile,row.poiSha256,row.poiBytes]]){
      const res=await fetch(`/routing/${file}?sha256=${sha}`);const buf=new Uint8Array(await res.arrayBuffer());
      const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buf)),b=>b.toString(16).padStart(2,'0')).join('');
      out[name]={ok:res.ok,bytes:buf.length===bytes,digest:digest===sha,stamped:res.headers.get('X-WatchNav-SHA256')?.length===64};
    }
    return out;
  });
  for(const [name,v] of Object.entries(persisted)) if(!v.ok||!v.bytes||!v.digest||!v.stamped) throw Error(`Offline ${name} persistence failed: `+JSON.stringify(v));
  pass('Backbone graph and place pack persisted: offline SHA-256 readback matches after a cold browser restart');
  if(errors.length)throw Error('Browser runtime errors: '+errors.join('; '));
  const result={testedAt:new Date().toISOString(),passed:true,offlineShell:true,checks,runtimeErrors:errors,scope:'Desktop Chromium and compact viewport simulation, not physical Apple Watch validation.'};
  await fs.writeFile('test-results/workspace-browser.json',JSON.stringify(result,null,2)+'\n');
}catch(e){
  if(context){const p=context.pages()[0];if(p)await p.screenshot({path:'test-results/browser-failure.png',fullPage:true}).catch(()=>{});}
  await fs.writeFile('test-results/workspace-browser.json',JSON.stringify({testedAt:new Date().toISOString(),passed:false,checks,error:String(e)},null,2)+'\n');
  console.error(e);process.exitCode=1;
}finally{if(context)await context.close();}
