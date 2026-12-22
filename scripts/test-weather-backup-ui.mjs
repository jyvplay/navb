/** Browser checks: one-tap weather toggle (watch rail + desktop card), severity legend, stats rows, new library
 * locations, tiny-watch layout with the extra rail button, and the open backup imagery actually loading when the
 * primary aerial hosts are unreachable. Desktop Chromium only; not a watchOS test. */
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const base = process.env.WATCHNAV_TEST_URL || 'http://127.0.0.1:3000';
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const result = { passed: false, checkedAt: new Date().toISOString(), note: 'Desktop Chromium (software GL). Not a physical watch or GPU frame-time test.' };
const errors = [];
try {
  // 1. Desktop: toggle from the watch rail and from the layer card
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(base, { waitUntil: 'domcontentloaded' });
  await p.getByRole('heading', { name: 'Navigation console', exact: true }).waitFor({ timeout: 45_000 });
  const rail = p.locator('.watch-device [data-weather-toggle]');
  await rail.waitFor({ timeout: 20_000 });
  const card = p.getByRole('switch', { name: /Weather radar & effects/ });
  assert.equal(await rail.getAttribute('aria-pressed'), 'true', 'weather effect starts on (AUTO)');
  assert.equal(await card.getAttribute('aria-checked'), 'true');
  await p.locator('.wx-legend span').first().waitFor();
  assert.equal(await p.locator('.wx-legend span').count(), 5, 'five severity bands in the legend');
  await rail.click();
  await p.waitForFunction(() => document.querySelector('.watch-device [data-weather-toggle]')?.getAttribute('aria-pressed') === 'false');
  assert.equal(await card.getAttribute('aria-checked'), 'false', 'desktop card follows the watch toggle');
  assert.equal(await p.evaluate(() => localStorage.getItem('watchnav.weather-visual-mode.v1')), 'OFF');
  assert.equal(await p.locator('.wx-legend').count(), 0, 'legend hidden when weather is off');
  await card.click();
  await p.waitForFunction(() => document.querySelector('.watch-device [data-weather-toggle]')?.getAttribute('aria-pressed') === 'true');
  assert.notEqual(await p.evaluate(() => localStorage.getItem('watchnav.weather-visual-mode.v1')), 'OFF');
  await p.waitForTimeout(2500);
  await p.screenshot({ path: 'test-results/session-weather-desktop.png' });
  result.weatherToggle = 'rail and card stay in sync; OFF persists';
  // 2. Stats page + library show the new data
  await p.getByRole('button', { name: 'System stats', exact: true }).click();
  const stats = p.locator('.coverage-view .coverage-table');
  await stats.getByText('Continental highway graph (built in)').waitFor({ timeout: 30_000 });
  const text = await stats.innerText();
  assert.match(text, /offline routes verified to \d+\/96 jurisdictions/);
  assert.match(text, /Sentinel-2 cloudless 2016/);
  assert.match(text, /USGS NAIP Plus/);
  assert.match(text, /Marine Atlantic ferry/);
  assert.match(text, /Highway-level on the continental graph/);
  const tiles = await p.locator('.coverage-value b').allInnerTexts();
  result.statsTiles = tiles;
  await p.screenshot({ path: 'test-results/session-stats.png' });
  await p.getByRole('button', { name: 'Map library', exact: true }).click();
  await p.getByRole('textbox', { name: 'Search map library' }).fill('Pittsburgh');
  await p.getByRole('button', { name: 'Save Pittsburgh', exact: true }).waitFor({ timeout: 20_000 });
  await p.getByRole('button', { name: 'Counties', exact: true }).click();
  await p.getByRole('textbox', { name: 'Search map library' }).fill('Trumbull County');
  await p.getByRole('button', { name: 'Save Trumbull County, OH', exact: true }).waitFor({ timeout: 20_000 });
  result.library = 'new excerpt (Pittsburgh) and newly bundled county (Trumbull, OH) are listed';
  await ctx.close();
  // 3. Tiny watch: eight rail buttons still above the dock, status chips do not overlap
  const tiny = await browser.newContext({ viewport: { width: 195, height: 242 }, hasTouch: true, isMobile: true });
  const q = await tiny.newPage();
  q.on('pageerror', (e) => errors.push(e.message));
  await q.goto(base + '/?embed=true');
  await q.locator('[data-watch-map-rail] [data-weather-toggle]').waitFor({ timeout: 30_000 });
  const box = await q.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); return { left: r('[data-watch-hud-left]').right, right: r('[data-watch-hud-right]').left, rail: r('[data-watch-map-rail]').bottom, map: r('.watch-ui>div:first-child').bottom, buttons: document.querySelectorAll('[data-watch-map-rail]>button').length, overflow: document.documentElement.scrollWidth > innerWidth }; });
  assert.ok(box.left <= box.right, `status chips overlap ${JSON.stringify(box)}`);
  assert.ok(box.rail <= box.map + 0.5, `rail exceeds the map ${JSON.stringify(box)}`);
  assert.equal(box.overflow, false);
  await q.locator('[data-weather-toggle]').tap();
  assert.equal(await q.locator('[data-weather-toggle]').getAttribute('aria-pressed'), 'false');
  await q.screenshot({ path: 'test-results/session-tiny.png' });
  result.tiny = box;
  await tiny.close();
  // 4. Dual-load: primary aerial hosts unreachable → open backups are fetched and decoded
  const out = await browser.newContext({ viewport: { width: 410, height: 502 } });
  await out.route(/server\.arcgisonline\.com|basemap\.nationalmap\.gov|\/demo-tiles\//, (r) => r.abort());
  const b = await out.newPage();
  b.on('pageerror', (e) => errors.push(e.message));
  const got = { eox: 0, gibs: 0, eoxOk: 0, gibsOk: 0, naipPlusOk: 0, landsatOk: 0 };
  b.on('response', (r) => { const u = r.url(); if (u.includes('tiles.maps.eox.at')) { got.eox++; if (r.ok()) got.eoxOk++; } if (u.includes('gibs.earthdata.nasa.gov')) { got.gibs++; if (r.ok()) { got.gibsOk++; if (u.includes('Landsat_WELD')) got.landsatOk++; } } if (u.includes('USGSNAIPPlus') && r.ok()) got.naipPlusOk++; });
  await b.goto(base + '/?embed=true');
  await b.locator('[data-watch-viewport] .watch-ui').waitFor({ timeout: 30_000 });
  await b.getByRole('button', { name: 'DEMO', exact: true }).click();
  for (let i = 0; i < 24 && got.eoxOk + got.gibsOk < 2; i++) await b.waitForTimeout(1000);
  await b.waitForTimeout(2500);
  await b.screenshot({ path: 'test-results/session-backup-imagery.png' });
  result.backupImagery = got;
  assert.ok(got.eoxOk + got.gibsOk >= 2, `open backup imagery should load when primaries are blocked: ${JSON.stringify(got)}`);
  await out.close();
  // 5. High-resolution US backup: real position in Warren, OH, primary host blocked, zoomed in → NAIP Plus tiles
  const us = await browser.newContext({ viewport: { width: 410, height: 502 }, geolocation: { latitude: 41.2376, longitude: -80.8184, accuracy: 20 }, permissions: ['geolocation'] });
  await us.route(/server\.arcgisonline\.com/, (r) => r.abort());
  const n = await us.newPage();
  n.on('pageerror', (e) => errors.push(e.message));
  const naip = { requested: 0, ok: 0, blank: 0, bytes: [] };
  n.on('response', async (r) => { if (!r.url().includes('USGSNAIPPlus')) return; naip.requested++; if (!r.ok()) return; try { const b = (await r.body()).length; if (b > 2500) { naip.ok++; naip.bytes.push(b); } else naip.blank++; } catch { /* aborted */ } });
  await n.goto(base + '/?embed=true');
  await n.locator('[data-watch-viewport] .watch-ui').waitFor({ timeout: 30_000 });
  await n.getByRole('button', { name: 'Center on user' }).click();
  await n.getByRole('button', { name: 'Location controls' }).filter({ hasText: '±20m' }).waitFor({ timeout: 20_000 });
  for (let i = 0; i < 3; i++) await n.getByRole('button', { name: 'Zoom in' }).click();
  for (let i = 0; i < 40 && naip.ok < 2; i++) await n.waitForTimeout(1000);
  await n.waitForTimeout(3000);
  await n.screenshot({ path: 'test-results/session-naip-plus.png' });
  result.backupStats = await n.evaluate(() => window.__watchnavImageryStats ?? null);
  result.naipPlus = { requested: naip.requested, ok: naip.ok, blank: naip.blank, medianBytes: naip.bytes.sort((x, y) => x - y)[naip.bytes.length >> 1] ?? null };
  assert.ok(naip.ok >= 2, `NAIP Plus backup should load in the US when the primary is blocked: ${JSON.stringify(result.naipPlus)}`);
  await us.close();
  assert.deepEqual(errors, []);
  result.passed = true;
} finally {
  await fs.mkdir('test-results', { recursive: true });
  await fs.writeFile('test-results/session-weather-backup-ui.json', JSON.stringify(result, null, 1) + '\n');
  await browser.close();
}
console.log(JSON.stringify(result));
