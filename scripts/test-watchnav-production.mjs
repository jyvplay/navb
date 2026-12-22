import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { chromium } from '@playwright/test';

const url = new URL(process.env.APP_URL || 'http://localhost:3000');
const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 308, height: 376 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  await page.clock.install({time:Date.now()});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await context.route('**/*', request => new URL(request.request().url()).origin === url.origin ? request.continue() : request.abort());
  const deployment = await context.request.get(new URL('/api/coverage', url).href);
  assert(deployment.ok(), 'coverage endpoint must be loaded after seeding the schema');
  const coverage = await deployment.json();
  assert.equal(coverage.postgres.detailedWays, coverage.bundled.uniqueWays);
  assert.equal(coverage.postgres.addressPoints, coverage.bundled.uniqueAddresses);
  assert.equal(coverage.completeNorthAmericaCoverage, false);

  await page.goto(url.href);
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 30_000 });
  const assets = await page.evaluate(async () => (await Promise.all((await caches.keys()).filter(k => k.startsWith('advosm-watchnav')).map(async k => (await (await caches.open(k)).keys()).map(r => new URL(r.url).pathname)))).flat());
  assert(assets.includes('/') && assets.some(x => x.startsWith('/_next/static/') && x.endsWith('.js')));
  assert.equal(assets.filter(a => a.startsWith('/packs/') && a.endsWith('.deflate')).length, coverage.bundled.packs * 2);
  assert.equal(assets.filter(a => a.startsWith('/scenes/') && a.endsWith('.deflate')).length, coverage.buildingScenes.packs);
  for (const file of ['11/400/785', '11/602/769', '11/603/769']) assert(assets.includes(`/terrain/${file}.png`));
  await context.setOffline(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('[data-watch-viewport=compact] canvas').first().waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'NAV', exact: true }).click();
  await page.getByRole('button', { name: 'ROUTE', exact: true }).click();
  await page.getByPlaceholder('My Position (live)', { exact: false }).fill('39.7464427,-105.2218672');
  await page.getByPlaceholder('Any city, town, street', { exact: false }).fill('39.7423381,-105.1955313');
  await page.getByRole('button', { name: 'DOWNLOAD & PREPARE ROUTE', exact: true }).click();
  await page.getByText('Mapped road path and turns saved.', { exact: false }).first().waitFor({ state: 'visible', timeout: 18_000 });
  const stored = await page.evaluate(() => new Promise((resolve, reject) => {
    const opening = indexedDB.open('advosm_routing_v3', 1);
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const db = opening.result;
      const query = db.transaction('records').objectStore('records').index('kind').getAll('route');
      query.onerror = () => { db.close(); reject(query.error); };
      query.onsuccess = () => { db.close(); resolve(query.result.map(r => ({ algorithm: r.data.diagnostics?.algorithm, terrain: r.data.terrain?.source, samples: r.data.terrain?.eles.length }))); };
    };
  }));
  assert(stored.some(r => r.algorithm === 'OSM_TILE_ASTAR' && r.terrain === 'TERRARIUM_DEM' && r.samples >= 10), 'offline route must save real terrain samples');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByText('Route Overview', { exact: true }).waitFor({ state: 'visible' });
  assert.equal(await page.getByRole('button', { name: /START NAV/ }).count(), 1);

  await page.getByRole('button', { name: 'NAV', exact: true }).click();
  await page.getByRole('button', { name: 'DEMO', exact: true }).last().click();
  await page.getByRole('button', { name: /Golden · Recorded OSM lanes/ }).click();
  await page.getByRole('button', { name: 'JCV', exact: true }).waitFor({ state: 'visible', timeout: 15_000 });
  const jcv = page.locator('[data-jcv]');
  if (!(await jcv.isVisible())) await page.getByRole('button', { name: 'JCV', exact: true }).click();
  await jcv.waitFor({ state: 'visible' });
  await jcv.getByText('OSM LANE MARKINGS', { exact: true }).waitFor({ state: 'visible', timeout: 10_000 });
  await page.clock.pauseAt(await page.evaluate(()=>Date.now()+2000));
  for(let i=0;i<40 && !(await jcv.getByText('OSM LANE MARKINGS',{exact:true}).isVisible());i++) await page.clock.runFor(250);
  await jcv.getByText('OSM LANE MARKINGS',{exact:true}).waitFor({state:'visible'});
  await jcv.getByRole('button', { name: 'Lane guidance information' }).click();
  assert(await jcv.getByRole('link', { name: /OpenStreetMap way/ }).count() > 0);
  await jcv.getByRole('button', { name: 'Lane guidance information' }).click();
  assert.equal(await jcv.locator('[data-jcv-picture]').count(), 0, 'lane-first panel must not load imagery until requested');
  await jcv.getByRole('button', { name: 'Toggle aerial junction map', exact: true }).click();
  await jcv.locator('[data-jcv-picture] canvas').waitFor({ state: 'visible' });
  await jcv.getByRole('button', { name: 'Close junction view', exact: true }).click();

  await page.clock.resume();
  // Verify honest mapped Roundabout + Blown-Up RealView in Cary, NC
  await page.getByRole('button', { name: 'NAV', exact: true }).click();
  await page.getByRole('button', { name: 'DEMO', exact: true }).last().click();
  await page.getByRole('button', { name: /Cary, NC · Mapped Roundabout/ }).click();
  await page.getByRole('button', { name: 'JCV', exact: true }).waitFor({ state: 'visible', timeout: 15_000 });
  if (!(await jcv.isVisible())) await page.getByRole('button', { name: 'JCV', exact: true }).click();
  await jcv.waitFor({ state: 'visible' });
  await jcv.getByText(/EXIT 3|Take exit 3/i).first().waitFor({ state: 'visible', timeout: 10_000 });
  await jcv.getByText('ROUTE PREVIEW', { exact: true }).first().waitFor({ state: 'visible', timeout: 10_000 });
  assert.equal(await jcv.locator('[data-jcv-maneuver-cards]').count(), 1, 'a real maneuver preview replaces missing lane evidence');
  await page.clock.pauseAt(await page.evaluate(()=>Date.now()+2000));
  assert.equal(await jcv.getByText('LANE MARKINGS NOT VERIFIED', {exact:true}).count(),0);
  assert(!/use (right|left) lane/i.test(await jcv.innerText()));
  await jcv.getByRole('button',{name:'Lane guidance information'}).click();
  await jcv.getByRole('region',{name:'Lane guidance details'}).waitFor({state:'visible'});
  await page.screenshot({path:'test-results/jcv-info-v6.png'});
  await jcv.getByRole('button',{name:'Lane guidance information'}).click();
  await page.screenshot({path:'test-results/jcv-route-v6.png'});
  await jcv.getByRole('button', { name: 'Expand junction view', exact: true }).click();
  await jcv.locator('[data-jcv-picture] canvas').waitFor({ state: 'visible' });
  await jcv.getByRole('button', { name: 'Close junction view', exact: true }).click();

  await page.clock.resume();
  // Verify upgraded non-generative AI upscaler worker on both satellite & topo modes (zero overshoot)
  const edge = await page.evaluate(() => new Promise((resolve, reject) => {
    const worker = new Worker('/raster-refine.worker.js');
    const timeout = setTimeout(() => { worker.terminate(); reject(new Error('Offline raster worker timeout')); }, 5000);
    const source = new OffscreenCanvas(128, 128);
    const x = source.getContext('2d');
    x.fillStyle = 'rgb(30,30,30)'; x.fillRect(0, 0, 64, 128);
    x.fillStyle = 'rgb(220,220,220)'; x.fillRect(64, 0, 64, 128);
    worker.onerror = event => { clearTimeout(timeout); worker.terminate(); reject(new Error(event.message || 'Raster worker error')); };
    worker.onmessage = ({ data }) => {
      clearTimeout(timeout); worker.terminate();
      if (!data) { reject(new Error('Missing worker output')); return; }
      const target = new OffscreenCanvas(data.width, data.height);
      const ctx = target.getContext('2d'); ctx.drawImage(data, 0, 0); data.close();
      const pixels = ctx.getImageData(0, 128, 256, 1).data;
      let min = 255, max = 0;
      for (let i = 0; i < pixels.length; i += 4) { min = Math.min(min, pixels[i]); max = Math.max(max, pixels[i]); }
      resolve({ width: target.width, height: target.height, min, max, left: pixels[127 * 4], right: pixels[128 * 4] });
    };
    const image = source.transferToImageBitmap(); worker.postMessage({ bitmap: image, mode: 'topo' }, [image]);
  }));
  assert(edge.width === 256 && edge.height === 256 && edge.min === 30 && edge.max === 220 && edge.left < 75 && edge.right > 175, 'worker sharpens a measured edge without exceeding source pixel range');
  const translucent = await page.evaluate(() => new Promise((resolve,reject) => {
    const worker=new Worker('/raster-refine.worker.js');
    const timer=setTimeout(()=>{worker.terminate();reject(new Error('transparent tile worker timeout'));},5000);
    const c=new OffscreenCanvas(128,128),ctx=c.getContext('2d');
    ctx.fillStyle='rgba(30,190,100,0.5)';ctx.fillRect(64,0,64,128);
    worker.onerror=e=>{clearTimeout(timer);worker.terminate();reject(new Error(e.message));};
    worker.onmessage=({data})=>{
      clearTimeout(timer);worker.terminate();
      const canvas=new OffscreenCanvas(256,256),x=canvas.getContext('2d');x.drawImage(data,0,0);data.close();
      const a=x.getImageData(0,0,1,1).data,b=x.getImageData(250,128,1,1).data;
      resolve([a[3],b[3],b[1]]);
    };
    const bitmap=c.transferToImageBitmap();worker.postMessage({bitmap,mode:'map'},[bitmap]);
  }));
  assert.equal(translucent[0],0);assert(translucent[1]>=126&&translucent[1]<=129);assert(translucent[2]>185);

  // Verify 2D Satellite view over Alden Village Court, Cary NC renders unified source building footprints (not truncated OTA boxes)
  await page.getByRole('button', { name: 'MAPS', exact: true }).click();
  await page.getByLabel('Terrain relief multiplier').selectOption('1.25');
  assert.equal(await page.evaluate(() => localStorage.getItem('watchnav.terrain-relief.v1')), '1.25');
  await page.getByRole('button', { name: 'Satellite', exact: true }).click();
  await page.getByRole('button', { name: 'Topo', exact: true }).click();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'NAV', exact: true }).click();
  await page.getByRole('button', { name: 'DEMO', exact: true }).last().click();
  await page.getByRole('button', { name: /Davis Drive · Source footprints/ }).click();
  await page.waitForTimeout(400);
  const satTopo3d = await page.evaluate(() => window.__advosm3d);
  assert(satTopo3d && satTopo3d.unifiedSatTopo === true && satTopo3d.extrudedBuildings > 0,
    'Satellite+Topo 3D must run unified single-pass composite with true-to-footprint 3D extruded building models');
  assert.equal(await page.getByRole('button', { name: /Load Local Streets/i }).count(), 0,
    'Local streets must load natively without a manual HUD button');

  // In-place simulator controls: leave and reopen the sheet with the camera and navigation still held.
  await page.getByRole('button', { name: 'NAV', exact: true }).click();
  const navSheet = page.locator('.watch-sheet').filter({hasText:'AUTO NAV'});
  await navSheet.getByRole('button', {name:'DEMO',exact:true}).click();
  const controls = page.locator('[data-demo-controls]');
  await controls.getByRole('button',{name:/PAUSE|RESUME/}).waitFor({state:'visible'});
  if (await controls.getByRole('button',{name:/PAUSE/}).count()) await controls.getByRole('button',{name:/PAUSE/}).click();
  const seek = controls.getByLabel('Demo progress');
  await seek.fill('60');
  await controls.getByText('PAUSED — view held',{exact:true}).waitFor({state:'visible'});
  await controls.getByRole('button',{name:'8×',exact:true}).click();
  assert.equal(await controls.getByRole('button',{name:'8×',exact:true}).getAttribute('aria-pressed'),'true');
  const initial = Number(await controls.locator('[data-demo-odometer]').getAttribute('data-demo-odometer'));
  assert(initial > .55 && initial < .65);
  await page.clock.runFor(650);
  const held = await page.evaluate(()=>[window.__advosm3d.cameraLat,window.__advosm3d.cameraLon,window.__advosm3d.cameraHeading,window.__advosm3d.cameraHorizonY]);
  await page.clock.runFor(950);
  assert.deepEqual(await page.evaluate(()=>[window.__advosm3d.cameraLat,window.__advosm3d.cameraLon,window.__advosm3d.cameraHeading,window.__advosm3d.cameraHorizonY]),held,'paused camera must not move as tiles arrive');
  assert.equal(Number(await controls.locator('[data-demo-odometer]').getAttribute('data-demo-odometer')),initial);
  await controls.getByRole('button',{name:'Rewind demo 15 seconds'}).click();
  const rewound=Number(await controls.locator('[data-demo-odometer]').getAttribute('data-demo-odometer'));
  assert(rewound<initial);
  await controls.getByRole('button',{name:/RESUME/}).click();
  await page.clock.runFor(350);
  assert(Number(await controls.locator('[data-demo-odometer]').getAttribute('data-demo-odometer'))>rewound);
  await controls.getByRole('button',{name:/PAUSE/}).click();
  await controls.getByRole('button',{name:/Golden · Recorded OSM lanes/}).click();
  await page.getByRole('button',{name:'Pause demo',exact:true}).waitFor();
  await page.getByRole('button',{name:'Pause demo',exact:true}).click();
  await page.getByRole('button',{name:'NAV',exact:true}).click();
  await navSheet.getByRole('button',{name:'DEMO',exact:true}).click();
  await controls.getByRole('button',{name:'Food',exact:true}).click();
  await controls.getByText(/local places · offline/).waitFor();
  assert((await controls.locator('[data-nearby-search] li').count())>0);
  await controls.getByRole('button',{name:'Show nearby markers'}).click();
  assert.equal(await controls.count(),0);

  await page.getByRole('button',{name:'MAPS',exact:true}).click();
  await page.getByRole('button',{name:"JJ's Lab",exact:true}).click();
  const insideLane=page.locator('[data-inside-lane]');
  await insideLane.waitFor({state:'visible'});
  assert.match(await insideLane.innerText(), /Inside-lane 3D potential \(total\):\s*[1-9][\d.]*/);
  await page.getByRole('button',{name:'Close',exact:true}).click();

  // Execute the real route-badge helper in the browser and check all painted pixels stay in its metrics.
  const badgeModule=ts.transpileModule(await readFile('src/reference/engine/roadSignSymbols.ts','utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS}}).outputText;
  const badges=await page.evaluate(code=>{
    const exports={};new Function('exports',code)(exports);
    const out=[];
    for(const size of [8,11,17,23])for(const baseline of ['top','middle','bottom','alphabetic']){
      const c=document.createElement('canvas');c.width=220;c.height=100;const ctx=c.getContext('2d');ctx.font=`800 ${size}px system-ui`;ctx.textBaseline=baseline;
      const metrics=exports.routeRefLayout(ctx,'NC-55');exports.drawRouteRef(ctx,'NC-55',110,50,metrics.width);
      const pixels=ctx.getImageData(0,0,220,100).data;let minY=100,maxY=0,minX=220,maxX=0,ink=0;
      for(let y=0;y<100;y++)for(let x=0;x<220;x++){const i=(y*220+x)*4;if(pixels[i+3]>80){minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);}if(pixels[i+3]>200&&pixels[i]<45&&pixels[i+1]<45&&pixels[i+2]<45)ink++;}
      out.push({size,baseline,metrics,minY,maxY,minX,maxX,ink,restored:ctx.textBaseline===baseline});
    }
    return out;
  },badgeModule);
  assert(badges.every(b=>b.ink>8&&b.restored&&b.minX>=110-b.metrics.width/2-2&&b.maxX<=110+b.metrics.width/2+2&&b.minY>=50-b.metrics.height/2-2&&b.maxY<=50+b.metrics.height/2+2),'NC-55 badge must contain its glyphs at every text size and restore canvas text state');

  assert.deepEqual(errors, [], 'browser should not encounter runtime/hydration errors');
  await context.close();
  console.log('PASS: seeded coverage, offline reopen, Golden route, evidence-based JCV + Cary roundabout RealView, DEM profile, transparent upscaler, relief, frozen demo/rewind and offline Search around');
} finally { await browser.close(); }
