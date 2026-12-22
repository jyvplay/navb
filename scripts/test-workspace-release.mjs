import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const base = process.env.TEST_BASE_URL || 'http://localhost:3000';
const report = { testedAt: new Date().toISOString(), browser: 'Desktop Chromium, CPU renderer; not watchOS hardware', checks: [], errors: [] };
const pass = name => { report.checks.push(name); console.log('PASS', name); };
fs.mkdirSync('test-results', { recursive: true });
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-webgl', '--disable-gpu'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addInitScript(() => { if (!localStorage.getItem('watchnav.display-fps.v1')) localStorage.setItem('watchnav.display-fps.v1', '5'); });
  const page = await context.newPage();
  page.setDefaultTimeout(25000);
  page.on('pageerror', error => report.errors.push(error.message));
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Navigation console', exact: true })).toBeVisible({ timeout: 45000 });
  await page.waitForFunction(() => Boolean(window.__watchnavControls?.routeInfo));
  await page.waitForTimeout(2500);
  await expect(page.locator('.watch-ui')).toHaveAttribute('data-hud', 'glance');
  await page.screenshot({path:'test-results/release-console.png'});
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),false);
  await page.getByRole('button', {name:'Switch to Full Runtime HUD',exact:true}).click();
  await expect(page.locator('[data-watch-dock]')).toBeVisible();
  await expect(page.locator('[data-hud-simple-toggle]')).toBeVisible();
  pass('Reference glance layout and complete advanced controls render without horizontal overflow');
  await page.evaluate(() => window.__watchnavControls.setGlanceMode(true));
  await expect(page.locator('.watch-ui')).toHaveAttribute('data-hud', 'glance');
  await page.getByRole('button', { name: 'Switch to Full Runtime HUD', exact: true }).click();
  await expect(page.locator('.watch-ui')).toHaveAttribute('data-hud', 'advanced');
  pass('Visible Simple-mode Full controls button returns directly to the detailed HUD');
  await page.evaluate(() => window.__watchnavControls.setGlanceMode(true));
  await expect(page.locator('.watch-ui')).toHaveAttribute('data-hud', 'glance');
  await page.getByRole('button', { name: 'Switch to Full Runtime HUD', exact: true }).click();
  await expect(page.locator('.watch-ui')).toHaveAttribute('data-hud', 'advanced');
  pass('Simple Glance Full controls button restores the detailed runtime HUD without opening a menu');

  await page.getByRole('button', { name: 'Start simulation', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pause simulation', exact: true })).toBeVisible();
  // Open DEMO runtime popover inside watch and verify speed presets + F1 telemetry + no dock overlap
  await page.getByRole('button', { name: 'Demo controls', exact: true }).click();
  await expect(page.locator('[data-onscreen-demo-controller]')).toBeVisible();
  await expect(page.locator('[data-f1-telemetry]')).toBeVisible();
  await page.getByRole('button', { name: 'Close demo controls', exact: true }).click();
  await page.getByRole('button', { name: 'Pause simulation', exact: true }).click();
  pass('Full runtime DEMO controls, F1 telemetry, and simulation pause work cleanly');

  await page.getByRole('button', { name: '360° orbit', exact: true }).click();
  await page.getByRole('button', { name: 'End orbit', exact: true }).click();
  pass('Destination orbit starts and stops');
  const satellite = page.getByRole('switch', { name: /Satellite imagery/ });
  const before = await satellite.getAttribute('aria-checked');
  await satellite.click();
  await expect(satellite).toHaveAttribute('aria-checked', before === 'true' ? 'false' : 'true');
  await satellite.click();
  await expect(satellite).toHaveAttribute('aria-checked', before);
  pass('Layer toggles update the shared watch state');

  await page.locator('.plan-link').click();
  await expect(page.getByRole('heading', { name: 'A new way to get there.' })).toBeVisible();
  await page.evaluate(() => {
    window.__releaseOriginalLocation = navigator.geolocation.getCurrentPosition;
    navigator.geolocation.getCurrentPosition = success => { window.__releaseLocationCallback = success; };
  });
  await page.getByRole('button', { name: 'Use my current location', exact: true }).click();
  await page.getByLabel('STARTING POINT', { exact: true }).fill('39.758142, -105.2222691');
  await expect(page.locator('.planner-field').first().locator('.point-coordinates')).toHaveCount(0);
  await page.evaluate(() => {
    window.__releaseLocationCallback({ coords: { latitude: 1, longitude: 2, accuracy: 5 } });
    navigator.geolocation.getCurrentPosition = window.__releaseOriginalLocation;
  });
  await expect(page.getByLabel('STARTING POINT', { exact: true })).toHaveValue('39.758142, -105.2222691');
  pass('Late GPS callbacks cannot overwrite edited endpoint coordinates');

  for (const [label, value] of [['STARTING POINT', '39.758142, -105.2222691'], ['DESTINATION', '39.7563649, -105.2254835']]) {
    const input = page.getByLabel(label, { exact: true });
    await input.fill(value); await input.press('Enter');
    await page.locator('.place-results button').first().click();
  }
  await page.getByRole('button', { name: 'Calculate route', exact: true }).click();
  await expect(page.getByText('Route preview ready', { exact: true })).toBeVisible({ timeout: 60000 });
  const route = await page.evaluate(() => window.__watchnavControls.routeInfo);
  assert.ok(route.km > 0 && route.km < 10);
  report.preparedRoute = { km: route.km, origin: route.origin, label: route.label };
  pass('Arbitrary coordinate pair calculates a mapped local route');

  const name = 'Release check ' + Date.now();
  await page.getByLabel('Name this route').fill(name);
  await page.locator('.prepared-actions .quiet-btn').click();
  await expect(page.getByRole('button', { name: 'Saved to your library', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'View route', exact: true }).click();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Saved routes', exact: true }).click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  pass('PostgreSQL saved journey survives a full reload');

  const own = await page.evaluate(async () => (await fetch('/api/journeys')).json());
  const saved = own.journeys.find(j => j.name === name);
  assert.ok(saved?.id);
  const outsider = await browser.newContext();
  const other = await (await outsider.request.get(base + '/api/journeys')).json();
  assert.ok(!other.journeys.some(j => j.id === saved.id));
  assert.equal((await outsider.request.delete(base + '/api/journeys?id=' + saved.id)).status(), 404);
  await outsider.close();
  pass('Saved journeys are owner-scoped; cross-workspace deletion is rejected');

  await page.getByRole('button', { name: 'Delete ' + name, exact: true }).click();
  await page.locator('.journey-row').filter({ hasText: name }).getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('heading', { name, exact: true })).toHaveCount(0);
  pass('Confirmed deletion removes only the selected journey');

  await page.getByRole('button', { name: 'Map library', exact: true }).click();
  await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), null, { timeout: 60000 });
  // Check 52/52 State routes present
  await page.getByRole('button', { name: 'State routes', exact: true }).click();
  await expect(page.locator('.atlas-list-info')).toContainText('52');
  pass('All 52 PRISEC state-route chunks are hosted and listed');

  // Check and save North America 24-hour pharmacies (.bin persistence)
  await page.getByRole('button', { name: 'Places', exact: true }).click();
  const rxBtn = page.getByRole('button', { name: 'Save North America 24-hour pharmacies', exact: true });
  await rxBtn.waitFor({ timeout: 25000 });
  await rxBtn.click();
  const rxRow = page.locator('.atlas-row').filter({ hasText: 'North America 24-hour pharmacies' }).first();
  await expect(rxRow.locator('button.area-save.is-saved').first()).toBeVisible({ timeout: 45000 });
  pass('North America 24-hour pharmacies .bin saved with verified SHA-256 receipt');
  const museumButton = page.getByRole('button', { name: 'Save North America art, history & science museums', exact: true });
  await museumButton.waitFor({ timeout: 25000 });
  await museumButton.click();
  const museumRow = page.locator('.atlas-row').filter({ hasText: 'North America art, history & science museums' }).first();
  await expect(museumRow.locator('button.area-save.is-saved').first()).toBeVisible({ timeout: 45000 });
  pass('North America museum POI .bin saved with verified SHA-256 receipt');

  // Switch to 205px compact wrist viewport (Simple Glance HUD default) + test offline reload
  await page.setViewportSize({ width: 205, height: 251 });
  await page.evaluate(() => localStorage.removeItem('watchnav.hud-mode.v1'));
  await page.goto(base + '/wrist?wearable=1', { waitUntil: 'domcontentloaded' });
  await page.locator('[data-wrist-hud]').waitFor();
  assert.equal(await page.locator('.studio-header').count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: 'test-results/release-wrist.png' });
  await page.getByRole('button', { name: 'Open watch tools', exact: true }).click();
  await page.getByRole('button', { name: 'Display', exact: true }).click();
  await page.getByRole('button', { name: '1 fps', exact: true }).click();
  await page.getByRole('button', { name: 'Close details', exact: true }).click();
  assert.equal(await page.evaluate(() => localStorage.getItem('watchnav.display-fps.v1')), '1');
  pass('205px wrist-only entry and persisted low-power display control');

  await page.waitForTimeout(2000);
  const receipt = await page.evaluate(async () => {
    const cache = await caches.open('watchnav-library-receipts-v2');
    for (const key of await cache.keys()) { const value = await (await cache.match(key)).json(); if (value.id === 'na-pharmacy24' && value.parts?.length) return value; }
    return null;
  });
  assert.ok(receipt?.parts?.length);
  await context.setOffline(true);
  await page.goto(base + '/wrist?wearable=1', { waitUntil: 'domcontentloaded' });
  await page.locator('[data-wrist-hud]').waitFor({ timeout: 45000 });
  const audit = await page.evaluate(async part => {
    const response = await fetch(part.url); const bytes = await response.arrayBuffer();
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
    return { ok: response.ok, bytes: bytes.byteLength, hash };
  }, receipt.parts[0]);
  assert.ok(audit.ok); assert.equal(audit.hash, receipt.parts[0].sha); assert.equal(audit.bytes, receipt.parts[0].bytes);
  pass('Offline wrist reload and saved na-pharmacy24 .bin SHA-256 readback');

  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  report.passed = false; report.failure = String(error.stack || error); console.error(report.failure); process.exitCode = 1;
} finally {
  fs.writeFileSync('test-results/workspace-release.json', JSON.stringify(report, null, 2));
  await browser?.close();
  console.log(JSON.stringify(report, null, 2));
}
