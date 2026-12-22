import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import sharp from 'sharp';
import { chromium } from '@playwright/test';

const url = process.env.WATCHNAV_TEST_URL || 'http://127.0.0.1:3000';
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'] });
const frameTime = new Date(Date.now() - 4 * 60_000).toISOString();
const dry = await sharp({create:{width:256,height:256,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).png().toBuffer();
const echo = await sharp({create:{width:256,height:256,channels:4,background:{r:0,g:147,b:0,alpha:1}}}).png().toBuffer();
const errors = [];
const cors = { 'Access-Control-Allow-Origin':'*' };
const report = { testedAt: new Date().toISOString(), fixture: 'SwiftShader and intercepted weather inputs; not a physical watch, live forecast, or performance benchmark' };

async function setup({ viewport, gl = false, rainyRadar = false, localRain = 0 }) {
  const context = await browser.newContext({viewport,deviceScaleFactor:1.5,serviceWorkers:'block'});
  let tileHits=0;
  await context.route('**/*', async r => {
    const u = new URL(r.request().url());
    if (u.pathname === '/api/route-weather' && !gl) {
      const p = r.request().postDataJSON();
      return r.fulfill({json:{ fetchedAt: Date.now(), checkpoints: p.map((v,i)=>({...v,risk:i?'High':'Low',past72hMm:i?25:0,past6hMm:i?15:0,recentRainIndexMm:i?9:0,arrivalHourMm:i?16:0,airTempC:17,storm:i?'Model thunderstorm':null,alert:null})), modelStatus:'available',officialStatus:'unavailable',sourceLabel:'Deterministic browser test fixture' }});
    }
    if (u.origin === new URL(url).origin) return r.continue();
    if (u.pathname.endsWith('lcref.json')) return r.fulfill({json:{meta:{product:'lcref',end_valid:frameTime}},headers:cors});
    if (u.pathname.includes('mrms::lcref-')) {tileHits++;return r.fulfill({body:rainyRadar?echo:dry,contentType:'image/png',headers:cors});}
    if (u.hostname === 'api.open-meteo.com' && u.searchParams.has('current')) return r.fulfill({json:{current:{time:Math.floor(Date.now()/1000)-300, weather_code: localRain ? 65 : 0, precipitation:localRain,temperature_2m:15,cloud_cover:0,wind_speed_10m:0,is_day:1,interval:900}},headers:cors});
    return r.abort();
  });
  await context.addInitScript(() => {
    const originals = { getContext:HTMLCanvasElement.prototype.getContext, drawImage:CanvasRenderingContext2D.prototype.drawImage, stroke:CanvasRenderingContext2D.prototype.stroke };
    const webgl = new WeakSet();
    window._watchQA = {passCount:0, buildingPasses:0, badDestination:0, fx:0};
    for (const klass of [window.WebGLRenderingContext,window.WebGL2RenderingContext]) {
      if (!klass) continue;
      const clear=klass.prototype.clear;
      klass.prototype.clear=function(mask) {
        if(mask===this.COLOR_BUFFER_BIT && webgl.has(this.canvas)) window._watchQA.buildingPasses++;
        return clear.call(this,mask);
      };
    }
    HTMLCanvasElement.prototype.getContext = function(type,...args) {
      const ctx = originals.getContext.call(this,type,...args);
      if (ctx && (type === 'webgl' || type === 'webgl2')) webgl.add(this);
      return ctx;
    };
    CanvasRenderingContext2D.prototype.drawImage = function(source,...args) {
      if (webgl.has(source) && this.canvas.closest('.watch-ui')) {
        window._watchQA.passCount++;
        const transform = this.getTransform();
        if (args.length !== 8 || Math.abs(transform.a * args[6] - this.canvas.width) > 1.5 || Math.abs(transform.d * args[7] - this.canvas.height) > 1.5) window._watchQA.badDestination++;
      }
      return originals.drawImage.call(this,source,...args);
    };
    CanvasRenderingContext2D.prototype.stroke = function(...args) {
      if (String(this.strokeStyle).startsWith('rgba(193, 218, 236,') || String(this.strokeStyle).startsWith('rgba(193, 218, 237,')) window._watchQA.fx++;
      return originals.stroke.apply(this,args);
    };
  });
  const page = await context.newPage();
  page.on('pageerror',e=>errors.push(String(e)));
  await page.goto(url + (gl ? '/?embed=true&glTest=1' : '/'),{waitUntil:'domcontentloaded'});
  await page.locator('.watch-ui canvas').first().waitFor({timeout:25_000});
  return {context,page,tileHits:()=>tileHits};
}

try {
  const render = await setup({ viewport:{width:410,height:502},gl:true });
  await render.page.waitForFunction(()=>window._watchQA.passCount>=5 && window._watchQA.buildingPasses>=3,{},{timeout:25_000});
  await render.page.waitForTimeout(1750);
  const checked=await render.page.evaluate(()=>({...window._watchQA}));
  assert.equal(checked.badDestination,0,'fractional DPR terrain/building blits must target the same rectangle');
  assert.equal(checked.fx,0);
  report.webgl = checked;
  await render.page.screenshot({path:'test-results/render-weather-compact.png'});
  await render.context.close();

  const weather = await setup({viewport:{width:1440,height:960},rainyRadar:true,localRain:0});
  const page=weather.page;
  const toggle=page.locator('[data-weather-toggle]');
  if ((await toggle.getAttribute('aria-pressed'))!=='true') await toggle.click();
  await page.waitForFunction(()=>window.__watchnavControls?.weatherSeverityLevel === 2,{},{timeout:25_000});
  assert(weather.tileHits() > 0,'the actual map fetched timestamped MRMS tiles');
  assert.equal(await page.evaluate(()=>window._watchQA.fx),0,'a radar echo with a dry local model shows no rain particles');
  const details = page.locator('[data-weather-ahead]');
  await details.locator('summary').first().click();
  await details.getByRole('button',{name:'Check route weather'}).click();
  await details.locator('[data-weather-horizon="200"]').waitFor({timeout:20_000});
  assert.equal(await details.locator('[data-weather-horizon]').count(),5);
  assert.match(await details.locator('[data-route-storm]').innerText(),/Model thunderstorm/);
  assert.match(await details.locator('[data-route-storm]').innerText(), /\d+(?:\.\d+)? mi · ~\d+ min/);
  assert.match(await details.locator('[data-route-water]').innerText(),/water depth is unknown/);
  await details.getByText('Vehicle & wet-weather check',{exact:true}).click();
  await details.getByLabel('Exact vehicle model and trim').fill('2020 example SUV AWD');
  await details.getByLabel('All occupants (lb)').fill('650');
  await details.getByLabel('Cargo / added load (lb)').fill('400');
  await details.getByLabel('Placard load limit (lb)').fill('1000');
  assert.match(await details.innerText(),/exceeds your entered placard limit/);
  assert.match(await details.innerText(),/does not look up manufacturer specifications or certify a safe speed/);
  await page.screenshot({path:'test-results/route-weather-console.png'});
  report.weather = { fetchedRadarTiles: weather.tileHits(), routeHorizons:5, dryModelParticles:0, loadWarning:true };
  await weather.context.close();
  assert.deepEqual(errors,[]);
  report.passed=true;
  await fs.writeFile('test-results/render-weather-redteam.json',JSON.stringify(report,null,2)+'\n');
  console.log('PASS paired fractional-DPR GL blits; timestamped radar + dry model; five route horizons and local vehicle warning');
} finally { await browser.close(); }
