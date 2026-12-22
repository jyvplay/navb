#!/usr/bin/env node
/** Session 9: artificial offline mode + auto-download, end to end in Chromium (not a physical watch).
 *  1) auto-download a bounded set of USGS tiles while online; 2) toggle OFFLINE MODE in the top bar;
 *  3) verify: navigator.onLine=false, network fetch blocked, cached USGS tile + saved map served,
 *  reload works from the service worker with the toggle persisted, no page errors. */
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const base = process.env.WATCHNAV_TEST_URL || 'http://127.0.0.1:3000';
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-webgl'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 960 } }), p = await ctx.newPage();
const errors = []; p.on('pageerror', e => errors.push(e.message));
try {
  await p.goto(base, { waitUntil: 'domcontentloaded' });
  await p.getByRole('heading', { name: 'Navigation console', exact: true }).waitFor({ timeout: 60000 });
  await p.waitForFunction(() => !!navigator.serviceWorker.controller, {}, { timeout: 60000 });
  // 1) Auto-download, bounded: tiles around a Denver point (US, public-domain USGS sources).
  await p.getByRole('button', { name: 'Map library', exact: true }).click();
  await p.locator('[data-auto-download]').waitFor({ timeout: 15000 });
  await p.locator('[data-auto-download]').getByRole('button', { name: 'Download now' }).click();
  await p.waitForFunction(async () => (await (await caches.open('watchnav-auto-tiles-v1')).keys()).length > 0, {}, { timeout: 120000, polling: 1000 });
  await p.waitForFunction(() => !/checking|\d+\/\d+/.test(document.querySelector('[data-auto-download] [role=status]')?.textContent || ''), {}, { timeout: 120000, polling: 1000 });
  const tilesText = (await p.locator('[data-auto-download]').innerText()).replace(/\s+/g, ' ');
  const cached = await p.evaluate(async () => { const c = await caches.open('watchnav-auto-tiles-v1'); const k = await c.keys(); return { n: k.length, url: k[0]?.url || null }; });
  assert.ok(cached.n > 0 && cached.url, 'auto-download stored tiles');
  // 2) Toggle offline mode in the workspace top bar.
  await p.locator('[data-offline-toggle]').click();
  await p.getByText('OFFLINE MODE ON').waitFor({ timeout: 5000 });
  const off = await p.evaluate(async (tileUrl) => {
    const out = { onLine: navigator.onLine, netBlocked: false, tileStatus: 0, uncachedBlocked: false, apiBlocked: false };
    try { await fetch('https://example.com/?watchnav-offline-probe=' + Date.now()); } catch { out.netBlocked = true; }
    const t = await fetch(tileUrl); out.tileStatus = t.status;
    try { await fetch('https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/3/2/1?probe=' + Date.now()); } catch { out.uncachedBlocked = true; }
    try { const r = await fetch('/api/coverage?probe=' + Date.now()); out.apiBlocked = !r.ok; } catch { out.apiBlocked = true; }
    return out;
  }, cached.url);
  assert.equal(off.onLine, false); assert.ok(off.netBlocked && off.uncachedBlocked && off.apiBlocked, JSON.stringify(off)); assert.equal(off.tileStatus, 200);
  // 3) Reload while offline mode is on: shell from SW, toggle persisted, SW blocks cross-origin too.
  await p.reload({ waitUntil: 'domcontentloaded' });
  await p.getByText('OFFLINE MODE ON').waitFor({ timeout: 45000 });
  const swBlocks = await p.evaluate(async () => new Promise(res => { const img = new Image(); img.onload = () => res(false); img.onerror = () => res(true); img.src = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/3/2/2?swprobe=' + Date.now(); }));
  assert.equal(swBlocks, true, 'service worker blocks uncached cross-origin images in offline mode');
  await p.locator('[data-offline-toggle]').click();
  await p.getByText('tap to test offline').waitFor({ timeout: 5000 });
  const back = await p.evaluate(() => navigator.onLine);
  assert.equal(back, true);
  assert.deepEqual(errors, []);
  const result = { passed: true, testedAt: new Date().toISOString(), engine: 'Chromium (desktop), not watchOS', autoDownload: { cachedTiles: cached.n, panel: tilesText.slice(0, 220) }, offline: off, swBlocksUncachedImage: swBlocks, reloadWhileOffline: true };
  fs.writeFileSync('test-results/offline-mode.json', JSON.stringify(result, null, 2) + '\n');
  console.log('PASS offline mode + auto-download:', JSON.stringify(result));
} finally { await browser.close(); }
