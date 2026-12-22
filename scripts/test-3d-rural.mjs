#!/usr/bin/env node
/**
 * test-3d-rural.mjs — Chromium regression for the "empty rural 3D view" and satellite coverage. NOT watchOS hardware.
 * Needs `npm run build`. Plans a rural I-40 route (eastern North Carolina → Wilmington) FULLY OFFLINE, runs DEMO
 * in 3D and asserts on the measured per-frame stats the renderer publishes (window.__advosm3d):
 *   A. offline, no tiles: built-in signed roads + far-field landmarks are drawn (never an empty ground)
 *   B. online, synthetic USGS Topo tiles: rural ground automatically gets a topo drape covering ≥ 90 % of rows
 *   C. satellite on, synthetic Esri tiles: drape covers ≥ 90 % of the visible ground rows (old drape: ~0.92 tile)
 * Writes test-results/3d-rural.txt + screenshots.
 */
import { chromium } from '@playwright/test'; import { preview } from 'vite'; import zlib from 'node:zlib'; import fs from 'node:fs'; import assert from 'node:assert/strict';
function crc32(b){let c,crc=~0;for(let n=0;n<b.length;n++){c=(crc^b[n])&0xff;for(let k=0;k<8;k++)c=c&1?(c>>>1)^0xEDB88320:c>>>1;crc=(crc>>>8)^c;}return ~crc>>>0;}
const chunk=(t,d)=>{const l=Buffer.alloc(4);l.writeUInt32BE(d.length);const td=Buffer.concat([Buffer.from(t),d]);const c=Buffer.alloc(4);c.writeUInt32BE(crc32(td));return Buffer.concat([l,td,c]);};
const png=(w,h,fn)=>{const raw=Buffer.alloc((w*3+1)*h);for(let y=0;y<h;y++){for(let x=0;x<w;x++){const [r,g,b]=fn(x,y);const i=y*(w*3+1)+1+x*3;raw[i]=r;raw[i+1]=g;raw[i+2]=b;}}const ih=Buffer.alloc(13);ih.writeUInt32BE(w,0);ih.writeUInt32BE(h,4);ih[8]=8;ih[9]=2;return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ih),chunk('IDAT',zlib.deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);};
const sat = png(256, 256, (x, y) => (((x >> 5) + (y >> 5)) & 1) ? [60, 110, 50] : [90, 140, 70]);
const topo = png(256, 256, (x, y) => (x % 32 === 0 || y % 32 === 0) ? [160, 100, 60] : [225, 215, 190]);
const server = await preview({ preview: { host: '127.0.0.1', port: 4304, strictPort: true } });
const browser = await chromium.launch({ headless: true }); const out = []; const errs = [];
const step = async (name, fn) => { try { const x = await fn(); out.push(`PASS ${name}${x ? ' — ' + x : ''}`); } catch (e) { out.push(`FAIL ${name}: ${e.message.split('\n')[0]}`); } };
const stats = (page) => page.evaluate(() => ({ ...(window.__advosm3d || {}), lodRows: [...((window.__advosm3d || {}).lodRows || [])] }));
try {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 1250 } });
  await ctx.route('**/*', (r) => {
    const u = r.request().url();
    if (u.startsWith('http://127.0.0.1:4304')) return r.continue();
    if (u.includes('arcgisonline.com')) return r.fulfill({ status: 200, contentType: 'image/png', body: sat });
    if (u.includes('nationalmap.gov')) return r.fulfill({ status: 200, contentType: 'image/png', body: topo });
    return r.abort();
  });
  const page = await ctx.newPage(); page.on('pageerror', (e) => errs.push(e.message));
  await page.goto('http://127.0.0.1:4304'); await page.waitForTimeout(1500);
  const W = page.locator('.watch-ui').first();
  await ctx.setOffline(true);
  await step('Offline A→B on the built-in network: rural NC (I-40 corridor) → Wilmington', async () => {
    await W.getByRole('button', { name: 'NAV', exact: true }).click();
    await page.getByPlaceholder(/My Position \(live\)/).fill('35.02, -78.20');
    await page.getByPlaceholder(/Any city, town, street, park/).fill('34.2257, -77.9447');
    await page.getByRole('button', { name: 'DOWNLOAD & PREPARE ROUTE', exact: true }).click();
    await page.getByText(/Saved offline: full geometry/).first().waitFor({ timeout: 20000 });
    await W.getByRole('button', { name: 'Close' }).first().click();
    await page.waitForTimeout(400);
  });
  await page.getByRole('button', { name: 'DEMO', exact: true }).first().click();
  await page.waitForTimeout(800);
  for (let i = 0; i < 3; i++) {
    const t = await page.getByRole('button', { name: 'Change map view' }).first().getAttribute('title');
    if (t && /3D/.test(t)) break;
    await page.getByRole('button', { name: 'Change map view' }).first().click(); await page.waitForTimeout(500);
  }
  await page.waitForTimeout(4500);
  await step('A. Offline rural 3D is never empty: signed roads + landmarks drawn with no tiles', async () => {
    const s = await stats(page);
    assert.ok(s.naRoads > 0, `naRoads ${s.naRoads}`);
    assert.ok(s.landmarks >= 1, `landmarks ${s.landmarks}`);
    return `${s.naRoads} NA road lines, ${s.landmarks} landmark labels, frame ${s.frameMs} ms`;
  });
  await W.screenshot({ path: 'test-results/ui-3d-rural-offline.png' });
  await ctx.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await step('B. Rural ground automatically gets a full topo drape when tiles are reachable', async () => {
    await page.waitForTimeout(7000);
    const s = await stats(page);
    const cov = s.imageryRows ? s.imageryRowsPainted / s.imageryRows : 0;
    assert.ok(cov >= 0.9, `topo coverage ${(cov * 100).toFixed(1)}% (${s.imageryRowsPainted}/${s.imageryRows}), tiles ${s.exactTiles}/${s.upscaledTiles}/${s.missingTiles}`);
    return `${(cov * 100).toFixed(1)}% of ground rows, LOD rows ${s.lodRows.join('/')}, drape ${s.drapeMs} ms`;
  });
  await W.screenshot({ path: 'test-results/ui-3d-rural-topo.png' });
  await step('C. Satellite covers the whole visible ground in 3D demo (not a near band)', async () => {
    await W.getByRole('button', { name: 'MAPS', exact: true }).click();
    await page.getByRole('button', { name: /^Satellite/ }).first().click();
    await W.getByRole('button', { name: 'Close' }).first().click();
    await page.waitForTimeout(7000);
    const s = await stats(page);
    const cov = s.imageryRows ? s.imageryRowsPainted / s.imageryRows : 0;
    assert.ok(cov >= 0.9, `satellite coverage ${(cov * 100).toFixed(1)}%`);
    assert.ok(s.exactTiles > 0, 'no exact tiles');
    return `${(cov * 100).toFixed(1)}% of ground rows, LOD rows ${s.lodRows.join('/')}, exact/up/missing ${s.exactTiles}/${s.upscaledTiles}/${s.missingTiles}, drape ${s.drapeMs} ms, frame ${s.frameMs} ms`;
  });
  await W.screenshot({ path: 'test-results/ui-3d-rural-satellite.png' });
  await step('D. 8× demo with 150 ms simulated tile latency: imagery stays at its intended detail level', async () => {
    // Re-route satellite tiles through a delayed handler to emulate a CDN, then run the demo at 8× for 12 s.
    await ctx.unroute('**/*');
    await ctx.route('**/*', async (r) => {
      const u = r.request().url();
      if (u.startsWith('http://127.0.0.1:4304')) return r.continue();
      if (u.includes('arcgisonline.com')) { await new Promise((res) => setTimeout(res, 150)); return r.fulfill({ status: 200, contentType: 'image/png', body: sat }); }
      if (u.includes('nationalmap.gov')) return r.fulfill({ status: 200, contentType: 'image/png', body: topo });
      return r.abort();
    });
    await page.getByRole('button', { name: 'DEMO', exact: true }).first().click(); // stop sim
    await W.getByRole('button', { name: 'NAV', exact: true }).click();
    const sheet = page.locator('.watch-sheet').first();
    await sheet.getByRole('button', { name: 'DEMO', exact: true }).click();
    await sheet.getByRole('button', { name: '8×', exact: true }).click();
    await W.getByRole('button', { name: 'Close' }).first().click();
    await page.getByRole('button', { name: 'DEMO', exact: true }).first().click(); // start sim at 8×
    await page.waitForTimeout(4000);
    const rows = [];
    for (let i = 0; i < 16; i++) { await page.waitForTimeout(500); const s = await stats(page); rows.push({ cov: s.imageryRows ? s.imageryRowsPainted / s.imageryRows : 0, intended: s.imageryRows ? (s.rowsIntendedExact ?? 0) / s.imageryRows : 0, l0: (s.levelComplete || [])[0] ? 1 : 0 }); }
    const med = (a) => { const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };
    const covMed = med(rows.map((r) => r.cov)), intMed = med(rows.map((r) => r.intended)), l0 = rows.reduce((n, r) => n + r.l0, 0) / rows.length;
    assert.ok(covMed >= 0.98, `coverage median ${(covMed * 100).toFixed(1)}%`);
    assert.ok(intMed >= 0.9, `intended-level exact median ${(intMed * 100).toFixed(1)}%`);
    return `coverage ${(covMed * 100).toFixed(0)}% · intended-level exact ${(intMed * 100).toFixed(0)}% · near composite complete ${(l0 * 100).toFixed(0)}% of samples`;
  });
  await step('No runtime exceptions', async () => assert.equal(errs.length, 0, errs.join('; ')));
} finally { await browser.close(); await new Promise((r) => server.httpServer.close(r)); }
console.log(out.join('\n'));
fs.writeFileSync('test-results/3d-rural.txt', `${new Date().toISOString()} (Chromium, not watchOS hardware)\n${out.join('\n')}\n`);
process.exit(out.some((l) => l.startsWith('FAIL')) ? 1 : 0);
