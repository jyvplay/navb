/** End-to-end: offline highway-level route over REAL aerial tiles in the running app. Desktop Chromium (software GL).
 *  Mock GPS in Roanoke VA (I-81); the online router is pointed at a dead port so the continental graph supplies the route. */
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const base = process.env.WATCHNAV_TEST_URL || 'http://127.0.0.1:3000';
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const result = { passed: false, checkedAt: new Date().toISOString(), note: 'Real USGS/Esri tiles over the network, mocked geolocation, desktop Chromium. Not a watch.' };
try {
  const ctx = await browser.newContext({ viewport: { width: 410, height: 502 }, geolocation: { latitude: 37.271, longitude: -79.9414, accuracy: 20 }, permissions: ['geolocation'] });
  await ctx.addInitScript(() => { localStorage.setItem('advosm_routing_preferences_v3', JSON.stringify({ mode: 'ITINERARY', routerUrl: 'http://127.0.0.1:9', footRouterUrl: '', roadUrl: '' })); });
  const p = await ctx.newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(e.message));
  const tilesSeen = { esri: 0, usgs: 0 };
  p.on('response', (r) => { const u = r.url(); if (r.ok() && u.includes('World_Imagery') && u.includes('/tile/16/')) tilesSeen.esri++; if (r.ok() && u.includes('USGSImageryOnly') && u.includes('/tile/16/')) tilesSeen.usgs++; });
  await p.goto(base + '/?embed=true');
  await p.locator('[data-watch-viewport] .watch-ui').waitFor({ timeout: 40_000 });
  await p.getByRole('button', { name: 'Center on user' }).click();
  await p.getByRole('button', { name: 'Location controls' }).filter({ hasText: '±20m' }).waitFor({ timeout: 25_000 });
  await p.evaluate(() => { void window.__watchnavControls.routePlaces(null, { lat: 37.1299, lon: -80.409, label: 'Christiansburg, VA' }, 'AUTO_FAST'); });
  await p.waitForFunction(() => (window.__watchnavControls?.routeInfo?.label || '').includes('Christiansburg'), {}, { timeout: 90_000 });
  const info = await p.evaluate(() => window.__watchnavControls.routeInfo);
  result.route = { km: Math.round(info.km), turns: info.turns, note: 'Alignment only runs for highway-level (generalized) routes, so any aligned window proves the route was one.' };
  assert.ok(info.km > 30 && info.km < 90, `Roanoke → Christiansburg is ~50 km, got ${info.km}`);
  for (let i = 0; i < 90; i++) { const st = await p.evaluate(() => window.__watchnavAlign); if (st && st.windowsAligned >= 2) break; await p.waitForTimeout(1000); }
  const st = await p.evaluate(() => ({ ...window.__watchnavAlign }));
  result.alignStats = st; result.tilesSeen = tilesSeen;
  await p.waitForTimeout(2500);
  await p.screenshot({ path: 'test-results/session-route-align-browser.png' });
  assert.ok(st.windowsAligned >= 1, `at least one window aligned to real imagery on the compact profile: ${JSON.stringify(st)}`);
  assert.ok(st.alignedKm >= 1.4, `aligned km: ${st.alignedKm}`);
  assert.ok(st.maxAbsOffsetM > 3 && st.maxAbsOffsetM < 125, `offsets are bounded and non-trivial: ${st.maxAbsOffsetM}`);
  // The switch exists, is on, and turning it off persists.
  await p.getByRole('button', { name: 'MAPS', exact: true }).click();
  const sw = p.getByRole('switch', { name: 'Re-trace the route along the road in satellite imagery' });
  await sw.waitFor({ timeout: 10_000 });
  assert.equal(await sw.getAttribute('aria-checked'), 'true');
  await sw.click();
  assert.equal(await p.evaluate(() => localStorage.getItem('watchnav.route-align.v1')), '0');
  assert.deepEqual(errors, []);
  result.passed = true;
} finally {
  await fs.mkdir('test-results', { recursive: true });
  await fs.writeFile('test-results/route-align-browser.json', JSON.stringify(result, null, 1) + '\n');
  await browser.close();
}
console.log(JSON.stringify(result));
