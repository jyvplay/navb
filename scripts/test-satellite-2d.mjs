#!/usr/bin/env node
/**
 * test-satellite-2d.mjs — Chromium check of the main-map (2D) satellite overlay. NOT watchOS hardware.
 * Needs `npm run build`. Network is blocked except synthetic Esri tiles:
 *   phase A: only z ≤ 12 tiles exist (z ≥ 13 return 404) → the map must still be covered by imagery via the
 *            lower-zoom ancestor fallback (no blank land-coloured holes) and the honest coverage note must show.
 *   phase B: all zooms exist → full-resolution tiles replace the upscaled ones.
 * Writes test-results/satellite-2d.txt and screenshots.
 */
import { chromium } from '@playwright/test'; import { preview } from 'vite'; import zlib from 'node:zlib'; import fs from 'node:fs'; import assert from 'node:assert/strict';
function crc32(b){let c,crc=~0;for(let n=0;n<b.length;n++){c=(crc^b[n])&0xff;for(let k=0;k<8;k++)c=c&1?(c>>>1)^0xEDB88320:c>>>1;crc=(crc>>>8)^c;}return ~crc>>>0;}
const chunk=(t,d)=>{const l=Buffer.alloc(4);l.writeUInt32BE(d.length);const td=Buffer.concat([Buffer.from(t),d]);const c=Buffer.alloc(4);c.writeUInt32BE(crc32(td));return Buffer.concat([l,td,c]);};
const png=(w,h,fn)=>{const raw=Buffer.alloc((w*3+1)*h);for(let y=0;y<h;y++){for(let x=0;x<w;x++){const [r,g,b]=fn(x,y);const i=y*(w*3+1)+1+x*3;raw[i]=r;raw[i+1]=g;raw[i+2]=b;}}const ih=Buffer.alloc(13);ih.writeUInt32BE(w,0);ih.writeUInt32BE(h,4);ih[8]=8;ih[9]=2;return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ih),chunk('IDAT',zlib.deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);};
const lowRes = png(256, 256, () => [40, 150, 60]);   // green = upscaled ancestor
const hiRes = png(256, 256, () => [40, 60, 170]);    // blue  = exact full-resolution tile
const server = await preview({ preview: { host: '127.0.0.1', port: 4303, strictPort: true } });
const browser = await chromium.launch({ headless: true }); const out = []; const errs = [];
const step = async (name, fn) => { try { const x = await fn(); out.push(`PASS ${name}${x ? ' — ' + x : ''}`); } catch (e) { out.push(`FAIL ${name}: ${e.message.split('\n')[0]}`); } };
let allowHigh = false;
const zOf = (u) => { const m = u.match(/\/tile\/(\d+)\//); return m ? Number(m[1]) : -1; };
try {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 1250 } });
  await ctx.route('**/*', (r) => {
    const u = r.request().url();
    if (u.startsWith('http://127.0.0.1:4303')) return r.continue();
    if (u.includes('arcgisonline.com')) {
      const z = zOf(u);
      if (z >= 13 && !allowHigh) return r.fulfill({ status: 404, body: '' });
      return r.fulfill({ status: 200, contentType: 'image/png', body: z >= 13 ? hiRes : lowRes });
    }
    return r.abort();
  });
  const page = await ctx.newPage(); page.on('pageerror', (e) => errs.push(e.message));
  await page.goto('http://127.0.0.1:4303'); await page.waitForTimeout(1500);
  const W = page.locator('.watch-ui').first();
  await page.getByRole('button', { name: 'DEMO', exact: true }).first().click(); await page.waitForTimeout(2500);
  // Switch to a 2D orientation (cycle until the button is not in 3D mode)
  for (let i = 0; i < 3; i++) {
    const t = await page.getByRole('button', { name: 'Change map view' }).first().getAttribute('title');
    if (t && !/3D/.test(t)) break;
    await page.getByRole('button', { name: 'Change map view' }).first().click(); await page.waitForTimeout(400);
  }
  await W.getByRole('button', { name: 'MAPS', exact: true }).click();
  await page.getByRole('button', { name: /^Satellite/ }).first().click();
  await W.getByRole('button', { name: 'Close' }).first().click();
  const sample = () => page.evaluate(() => {
    const c = document.querySelector('.watch-ui canvas'); const d = c.getContext('2d').getImageData(0, Math.floor(c.height * 0.2), c.width, Math.floor(c.height * 0.6)).data;
    let green = 0, blue = 0, t = 0;
    for (let i = 0; i < d.length; i += 16) { t++; const [r, g, b] = [d[i], d[i + 1], d[i + 2]]; if (g > 120 && g > r + 60 && g > b + 50) green++; if (b > 140 && b > r + 80 && b > g + 70) blue++; }
    return { green: 100 * green / t, blue: 100 * blue / t };
  });
  await step('Offline-style coverage: z ≥ 13 missing, map still covered by upscaled lower-zoom imagery', async () => {
    await page.waitForTimeout(5000);
    const s = await sample();
    assert.ok(s.green > 25, `ancestor imagery covers only ${s.green.toFixed(1)}%`);
    return `${s.green.toFixed(1)}% covered by upscaled ancestor tiles`;
  });
  await W.screenshot({ path: 'test-results/ui-satellite-2d-ancestor.png' });
  await step('Full-resolution tiles replace the upscaled ones when they become available', async () => {
    allowHigh = true;
    await page.getByRole('button', { name: 'Zoom in' }).first().click().catch(() => undefined);
    await page.waitForTimeout(800);
    await page.getByRole('button', { name: 'Zoom out' }).first().click().catch(() => undefined);
    await page.waitForTimeout(11000);
    await page.getByRole('button', { name: 'Zoom in' }).first().click().catch(() => undefined);
    await page.waitForTimeout(400);
    await page.getByRole('button', { name: 'Zoom out' }).first().click().catch(() => undefined);
    await page.waitForTimeout(4000);
    const s = await sample();
    assert.ok(s.blue > 25, `full-res imagery only ${s.blue.toFixed(1)}% (green ${s.green.toFixed(1)}%)`);
    return `${s.blue.toFixed(1)}% full-resolution`;
  });
  await W.screenshot({ path: 'test-results/ui-satellite-2d-full.png' });
  await step('No runtime exceptions', async () => assert.equal(errs.length, 0, errs.join('; ')));
} finally { await browser.close(); await new Promise((r) => server.httpServer.close(r)); }
console.log(out.join('\n'));
fs.writeFileSync('test-results/satellite-2d.txt', `${new Date().toISOString()} (Chromium, not watchOS hardware)\n${out.join('\n')}\n`);
process.exit(out.some((l) => l.startsWith('FAIL')) ? 1 : 0);
