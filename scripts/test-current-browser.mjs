import { chromium, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const base = process.env.WATCHNAV_TEST_URL || 'http://localhost:3000';
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'watchnav-current-'));
const options = { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'], viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 };
const checks = [], errors = [];
let context;
const pass = name => { checks.push(name); console.log('PASS', name); };
const screenshotDir = 'test-results';
await fs.mkdir(screenshotDir, { recursive: true });
try {
  context = await chromium.launchPersistentContext(profile, options);
  let page = context.pages()[0] || await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Navigation console', exact: true })).toBeVisible({ timeout: 45000 });
  await page.waitForFunction(() => Boolean(window.__watchnavControls?.routeInfo), { timeout: 45000 });
  await page.waitForTimeout(4000);
  await page.screenshot({ path: path.join(screenshotDir, 'current-console.png'), fullPage: true });
  pass('Desktop navigation console boots without a JavaScript exception');

  const health = await context.request.get(base + '/api/health');
  if (!health.ok() || !(await health.json()).ok) throw Error('Database health failed');
  const inventoryResponse = await context.request.get(base + '/api/coverage');
  const inventory = await inventoryResponse.json();
  if (!inventoryResponse.ok() || inventory.database.status !== 'ok' || inventory.database.osmWays < 1 || inventory.database.addresses < 1) throw Error('Measured database inventory unavailable');
  const regional = inventory.files.geofabrikRegionsInstalled;
  for (const id of ['delaware', 'district-of-columbia', 'rhode-island']) if (!regional.includes(id)) throw Error('Missing measured region ' + id);
  pass(`Live inventory: ${inventory.database.osmWays} distinct way rows / ${inventory.database.addresses} tagged address nodes`);

  await page.evaluate(() => localStorage.setItem('watchnav.vehicle-sprite.v1', 'porsche-911-992'));
  const desktopPage = page;
  page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await desktopPage.close();
  await page.goto(base + '/?embed=true', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.__watchnavControls?.routeInfo), { timeout: 45000 });
  await page.waitForFunction(() => { const b = document.querySelector('button[aria-label="DEMO"]'); return b && !b.disabled && document.querySelector('[data-watch-viewport]'); }, { timeout: 45000 });
  await page.locator('button[aria-label="Change map view"]').dispatchEvent('click');
  await page.waitForTimeout(1500);
  await page.evaluate(() => document.querySelector('button[aria-label="DEMO"]').click());
  const panel = page.locator('[data-onscreen-demo-controller]');
  await page.waitForFunction(() => Boolean(document.querySelector('button[aria-label="Demo controls"]')), { timeout: 30000 });
  await page.evaluate(() => document.querySelector('button[aria-label="Demo controls"]').click());
  await expect(panel).toBeVisible({ timeout: 10000 });
  const speedButtons = await panel.locator('[data-demo-speed]').allTextContents();
  const index = speedButtons.findIndex(text => text.trim() === 'Max');
  if (index < 1 || speedButtons[index - 1].trim() !== '85' || speedButtons[index + 1].trim() !== 'M1') throw Error('Max is not between 85 and M1');
  await panel.locator('[data-demo-speed="max"]').dispatchEvent('click');
  // A sourced default starts Max. An unconfigured restored vehicle instead opens setup.
  if (await page.locator('[data-vehicle-envelope]').isVisible()) {
    await page.getByLabel('Vehicle maximum simulation speed in mph').fill('100');
    await page.getByRole('button', { name: 'Save vehicle model', exact: true }).dispatchEvent('click');
    await page.getByRole('button', { name: /Close.*(?:System|Power|maps|settings)/i }).first().dispatchEvent('click');
  } else {
    await expect(panel.locator('[data-demo-speed="max"]')).toHaveAttribute('aria-pressed', 'true');
  }
  pass('Max control appears between 85 and M1 and uses the vehicle model, never a live-driving control');
  await page.evaluate(() => { window.__watchnavControls.setSimSpeedMult(0); document.querySelector('button[aria-label="Pause demo"]')?.click(); });
  await panel.getByRole('button', { name: 'Close demo controls' }).dispatchEvent('click').catch(() => {});

  const cornerButton = page.locator('[data-lab-chip="corner"]').first();
  await expect(cornerButton).toBeVisible({ timeout: 20000 });
  await cornerButton.dispatchEvent('click');
  const help = page.locator('[data-corner-explanation]');
  await expect(help).toBeVisible();
  await help.locator('summary').dispatchEvent('click');
  await expect(help).toContainText('550 m');
  await expect(help).toContainText('not a road-design rule');
  await page.locator('[data-corner-vehicle-settings]').dispatchEvent('click');
  await expect(page.locator('[data-vehicle-envelope]')).toBeVisible({ timeout: 10000 });
  await page.getByLabel('Vehicle maximum simulation speed in mph').fill('120');
  await page.getByLabel('Corner model lateral g').fill('0.16');
  await page.getByRole('button', { name: 'Save vehicle model', exact: true }).dispatchEvent('click');
  await expect(page.locator('[data-vehicle-envelope] [role="status"]')).toContainText('Saved on this device');
  pass('Corner formula, radius explanation and vehicle-setup shortcut are interactive; settings save locally');
  await page.screenshot({ path: path.join(screenshotDir, 'current-vehicle-setup.png'), fullPage: true });

  // Real browser disk-cache proof of the production cache/receipt format. The separate
  // test-bin-persistence.ts exercises production saveMap; here we verify a browser disk restart.
  // Close Chromium, block all network, relaunch the same profile and read graph/receipt back.
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), { timeout: 60000 });
  const receipt = await page.evaluate(async () => {
    const catalogue = await (await fetch('/neighborhoods.json')).json();
    const row = catalogue.find(entry => entry.id === 'golden-center');
    if (!row) throw Error('Golden fixture missing');
    const url = `/routing/${row.file}?sha256=${row.sha256}`;
    const response = await fetch(url);
    if (!response.ok) throw Error('Neighborhood binary unavailable');
    const body = await response.arrayBuffer();
    const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', body))].map(v => v.toString(16).padStart(2, '0')).join('');
    if (sha !== row.sha256 || body.byteLength !== row.bytes) throw Error('Graph digest mismatch');
    const cache = await caches.open('watchnav-explicit-maps-v1');
    await cache.put(url, new Response(body, { headers: { 'X-WatchNav-SHA256': sha } }));
    const receipt = { id: 'current-browser-golden', label: 'Golden checksum fixture', savedAt: new Date().toISOString(), bytes: body.byteLength, parts: [{ url, sha, bytes: body.byteLength }] };
    await (await caches.open('watchnav-library-receipts-v2')).put('/__watchnav/saved/current-browser-golden', Response.json(receipt));
    return receipt;
  });
  await context.close();
  context = await chromium.launchPersistentContext(profile, options);
  await context.setOffline(true);
  page = context.pages()[0] || await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(2500);
  const retained = await page.evaluate(async expected => {
    const docs = await caches.open('watchnav-library-receipts-v2');
    const saved = await docs.match('/__watchnav/saved/current-browser-golden');
    if (!saved) return false;
    const actual = await saved.json();
    const response = await (await caches.open('watchnav-explicit-maps-v1')).match(expected.parts[0].url);
    if (!response) return false;
    const bytes = await response.arrayBuffer();
    const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(v => v.toString(16).padStart(2, '0')).join('');
    return actual.id === expected.id && sha === expected.parts[0].sha && bytes.byteLength === expected.parts[0].bytes;
  }, receipt);
  if (!retained) throw Error('Graph and receipt did not survive offline browser restart');
  pass('Real Golden graph bytes and receipt survive a Chromium close/restart with all network disabled');
  await page.setViewportSize({ width: 205, height: 251 });
  await page.goto(base + '/?embed=true', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: path.join(screenshotDir, 'current-compact-offline.png') });
  pass('205 × 251 compact offline shell renders; not a physical watch test');
  if (errors.length) throw Error('Browser exceptions: ' + [...new Set(errors)].join(' | '));
  await fs.writeFile(path.join(screenshotDir, 'current-browser.json'), JSON.stringify({ passed: true, testedAt: new Date().toISOString(), checks, errors, offlineGraphRestart: true, physicalWatchTested: false, interactionMethod: 'DOM click events; native pointer stability not validated' }, null, 2) + '\n');
} catch (error) {
  await fs.writeFile(path.join(screenshotDir, 'current-browser.json'), JSON.stringify({ passed: false, testedAt: new Date().toISOString(), checks, errors, failure: String(error), physicalWatchTested: false, interactionMethod: 'DOM click events; native pointer stability not validated' }, null, 2) + '\n');
  throw error;
} finally {
  if (context) await context.close();
  await fs.rm(profile, { recursive: true, force: true });
}
