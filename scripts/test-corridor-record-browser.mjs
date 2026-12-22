/** An ONLINE route (OSRM over OpenStreetMap) must leave its OSM centreline on the device, and the stats page must show it.
 *  Desktop Chromium with the real public road service. */
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const base = process.env.WATCHNAV_TEST_URL || 'http://127.0.0.1:3000';
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const result = { passed: false, checkedAt: new Date().toISOString() };
try {
  const ctx = await browser.newContext({ viewport: { width: 410, height: 502 }, geolocation: { latitude: 37.271, longitude: -79.9414, accuracy: 20 }, permissions: ['geolocation'] });
  const p = await ctx.newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(base + '/?embed=true');
  await p.locator('[data-watch-viewport] .watch-ui').waitFor({ timeout: 40_000 });
  await p.getByRole('button', { name: 'Center on user' }).click();
  await p.getByRole('button', { name: 'Location controls' }).filter({ hasText: '±20m' }).waitFor({ timeout: 25_000 });
  const before = await p.evaluate(async () => { try { const c = await caches.open('watchnav-osm-corridors-v1'); const r = await c.match('/__watchnav/corridor/index.json'); return r ? (await r.json()).length : 0; } catch { return 0; } });
  await p.evaluate(() => { void window.__watchnavControls.routePlaces(null, { lat: 37.1299, lon: -80.409, label: 'Christiansburg, VA' }, 'AUTO_FAST'); });
  await p.waitForFunction(() => (window.__watchnavControls?.routeInfo?.label || '').includes('Christiansburg'), {}, { timeout: 120_000 });
  const info = await p.evaluate(() => window.__watchnavControls.routeInfo);
  const after = await p.evaluate(async () => { const c = await caches.open('watchnav-osm-corridors-v1'); const r = await c.match('/__watchnav/corridor/index.json'); const rows = r ? await r.json() : []; return { rows: rows.length, last: rows[rows.length - 1] ?? null }; });
  result.route = { km: Math.round(info.km), source: 'online road service' };
  result.stored = { before, after: after.rows, last: after.last && { source: after.last.source, points: after.last.points, bytes: after.last.bytes, fetchedAt: after.last.fetchedAt } };
  assert.ok(after.rows > before && after.last?.source === 'OSRM_LIVE_OSM', `an online route stored its centreline: ${JSON.stringify(result.stored)}`);
  assert.ok(after.last.points > 50 && after.last.bytes < after.last.points * 4, 'stored path is compact');
  // the offline stats page shows it
  await p.getByRole('button', { name: 'MAPS', exact: true }).click();
  await p.getByRole('button', { name: 'Close', exact: true }).click().catch(() => {});
  await p.goto(base + '/?embed=false&preview=1');
  await p.getByRole('button', { name: 'System stats', exact: true }).click();
  await p.getByText('On-device OSM centrelines').waitFor({ timeout: 30_000 });
  await p.waitForFunction(() => /stored road paths|Not available/.test(document.body.innerText), {}, { timeout: 20_000 });
  const row = await p.locator('.coverage-line', { hasText: 'On-device OSM centrelines' }).innerText();
  result.statsRow = row.slice(0, 220);
  assert.match(row, /stored road paths/);
  assert.deepEqual(errors, []);
  result.passed = true;
} finally {
  await fs.mkdir('test-results', { recursive: true });
  await fs.writeFile('test-results/corridor-record-browser.json', JSON.stringify(result, null, 1) + '\n');
  await browser.close();
}
console.log(JSON.stringify(result));
