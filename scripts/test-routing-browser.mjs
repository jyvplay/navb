import { chromium, expect } from '@playwright/test';
import { preview } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';

const host = await preview({ preview: { host: '127.0.0.1', port: 4178, strictPort: true } });
const browser = await chromium.launch({ headless: true });
const base = 'http://127.0.0.1:4178';
const errors = [];
const checks = [];
await mkdir('test-results', { recursive: true });
function fixture(url) {
  const encoded = new URL(url).pathname.split('/').at(-1).split(';').map(p => p.split(',').map(Number));
  const [a, b] = encoded;
  const coords = Array.from({ length: 1201 }, (_, i) => [a[0] + (b[0] - a[0]) * i / 1200, a[1] + (b[1] - a[1]) * i / 1200 + Math.sin(i / 1200 * Math.PI) * 0.0002]);
  const r = Math.PI / 180;
  let meters = 0;
  for (let i = 1; i < coords.length; i++) {
    const p = coords[i - 1], q = coords[i];
    const h = Math.sin((q[1] - p[1]) * r / 2) ** 2 + Math.cos(p[1] * r) * Math.cos(q[1] * r) * Math.sin((q[0] - p[0]) * r / 2) ** 2;
    meters += 12742017.6 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }
  return { code: 'Ok', waypoints: [{ distance: 0, location: a }, { distance: 0, location: b }], routes: [{ distance: meters, duration: meters / 15, legs: [{ steps: [
    { name: 'Synthetic browser test road', distance: meters, duration: meters / 15, mode: 'driving', geometry: { coordinates: coords }, maneuver: { type: 'depart', location: a } },
    { distance: 0, duration: 0, geometry: { coordinates: [b] }, maneuver: { type: 'arrive', location: b } },
  ] }] }] };
}
try {
  const context = await browser.newContext({ viewport: { width: 324, height: 394 } });
  let release;
  await context.route('**/*', async intercepted => {
    const url = intercepted.request().url();
    if (url.startsWith(base)) return intercepted.continue();
    if (url.includes('/route/v1/')) {
      await new Promise(resolve => { release = resolve; });
      try { await intercepted.fulfill({ json: fixture(url) }); } catch { /* cancellation may close the request */ }
      return;
    }
    return intercepted.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base);
  await page.evaluate(() => navigator.serviceWorker.ready);
  const primary = page.locator('[data-watch-dock] button');
  await expect(primary).toHaveCount(3);
  for (const button of await primary.all()) {
    const size = await button.boundingBox();
    if (!size || size.height < 44 || size.width < 64) throw new Error('Primary watch control is too small for reliable touch.');
  }
  if (await page.getByRole('button', { name: '2D', exact: true }).count()) throw new Error('Duplicate 2D dock button is still visible.');
  await expect(page.getByRole('button', { name: 'DEMO', exact: true })).toBeVisible();
  await expect(page.locator('[data-watch-hud]')).toHaveCount(0);
  // Start Demo drive and verify 3D canvas + HUD below canvas have zero overlap
  await page.getByRole('button', { name: 'DEMO', exact: true }).click();
  await expect(page.locator('[data-watch-hud]')).toBeVisible();
  const canvasBox = await page.locator('canvas').first().boundingBox();
  const hudBox = await page.locator('[data-watch-dock]').first().boundingBox();
  if (!canvasBox || !hudBox || hudBox.y < canvasBox.y + canvasBox.height - 1) {
    throw new Error('Bottom HUD overlaps 3D map canvas.');
  }
  await page.screenshot({ path: 'test-results/3d-watch-layout.png', fullPage: true });
  await page.getByRole('button', { name: 'DEMO', exact: true }).click();
  checks.push('Production DEMO mode active; large NAV/TREK/MAPS targets; no duplicate 2D; 3D view unobstructed by HUD');
  await page.getByRole('button', { name: 'NAV', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Route preparation' })).toBeVisible();
  await page.getByRole('combobox', { name: 'Offline preparation' }).selectOption('ITINERARY');
  await page.getByPlaceholder(/My Position \(live\)/).fill('40, -105');
  await page.getByPlaceholder(/Any city, town, street, park/).fill('40, -104.99');
  await page.getByRole('button', { name: 'DOWNLOAD & PREPARE ROUTE', exact: true }).click();
  await expect(page.getByText('Downloading the complete road path and turn instructions...', { exact: true })).toBeVisible();
  {
    await expect(page.getByText(/Saved offline: full geometry/)).toHaveCount(0);
    const count = await page.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('advosm_routing_v3', 1);
      request.onsuccess = () => { const db = request.result; const get = db.transaction('metadata').objectStore('metadata').getAll(); get.onsuccess = () => { resolve(get.result.filter(r => r.kind === 'route').length); db.close(); }; get.onerror = reject; };
      request.onerror = reject;
    }));
    if (count !== 0) throw new Error('An unprepared route was persisted prematurely.');
    checks.push('No route or offline-ready state while road download is pending');
  }
  release();
  await expect(page.getByText(/Saved offline: full geometry/)).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('Full road path and turns saved. Surrounding roads are not included.', { exact: true })).toBeVisible();
  checks.push('Full route activates only after download, validation, and storage');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  if (overflow) throw new Error('Watch layout overflows horizontally.');
  await page.screenshot({ path: 'test-results/routing-watch.png', fullPage: true });
  checks.push('324 x 394 watch layout stays within viewport');

  await page.getByPlaceholder(/Any city, town, street, park/).fill('40, -104.98');
  await page.getByRole('button', { name: 'DOWNLOAD & PREPARE ROUTE', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Cancel preparation', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel preparation', exact: true }).click();
  release();
  await expect(page.getByText('Preparation cancelled. No new route activated.', { exact: true })).toBeVisible();
  await expect(page.getByText(/Saved offline: full geometry/)).toHaveCount(0);
  checks.push('Cancellation prevents late network results activating a route');

  await context.setOffline(true);
  await page.reload();
  await page.getByRole('button', { name: 'NAV', exact: true }).click();
  await page.getByPlaceholder(/My Position \(live\)/).fill('40, -105');
  await page.getByPlaceholder(/Any city, town, street, park/).fill('40, -104.99');
  await page.getByRole('button', { name: 'DOWNLOAD & PREPARE ROUTE', exact: true }).click();
  await expect(page.getByText(/Saved offline: full geometry/)).toBeVisible({ timeout: 15000 });
  checks.push('Production service-worker shell reopens offline; exact saved route is restored');
  // 26.21: a point > 150 km from any signed road (Alaska North Slope) must still fail honestly offline …
  await page.getByPlaceholder(/My Position \(live\)/).fill('69, -155');
  await page.getByPlaceholder(/Any city, town, street, park/).fill('64.8378, -147.7164');
  await page.getByRole('button', { name: 'DOWNLOAD & PREPARE ROUTE', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: /coverage is missing|Hidden hub jumps are disabled|No signed road within/ })).toBeVisible({ timeout: 15000 });
  await expect(page.getByText(/Saved offline: full geometry/)).toHaveCount(0);
  checks.push('Offline A-to-B beyond the built-in network shows a coverage error, never a driving line');
  // … while an arbitrary rural A-to-B inside North America now routes fully offline on the built-in network.
  await page.getByPlaceholder(/My Position \(live\)/).fill('40, -105');
  await page.getByPlaceholder(/Any city, town, street, park/).fill('48, -110');
  await page.getByRole('button', { name: 'DOWNLOAD & PREPARE ROUTE', exact: true }).click();
  await expect(page.getByText(/Saved offline: full geometry/)).toBeVisible({ timeout: 20000 });
  checks.push('Offline rural A-to-B (Denver area → north-central Montana) routes on the built-in signed network');
  await page.getByText('Services & saved routing data', { exact: true }).click();
  await page.getByRole('button', { name: /Open saved route to/ }).first().click();
  await expect(page.getByText(/Saved offline: full geometry/)).toBeVisible({ timeout: 15000 });
  checks.push('Saved itinerary can be reopened offline from the data inventory');

  const desktop = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await desktop.route('**/*', request => request.request().url().startsWith(base) ? request.continue() : request.abort());
  const guide = await desktop.newPage();
  guide.on('pageerror', error => errors.push(error.message));
  await guide.goto(base);
  await guide.getByRole('button', { name: 'Guide', exact: true }).click();
  await guide.getByRole('button', { name: /Next/ }).click();
  await expect(guide.getByText('1. Apple Watch: platform reality', { exact: true })).toBeVisible();
  await expect(guide.getByText(/no Safari icon/)).toBeVisible();
  checks.push('Guide explicitly corrects unsupported Apple Watch installation claims');
  if (errors.length) throw new Error(`Browser runtime errors: ${errors.join('; ')}`);
  checks.push('No browser runtime exceptions');
  console.log(checks.map(check => `PASS ${check}`).join('\n'));
} finally {
  await writeFile('test-results/browser-routing.json', JSON.stringify({ checkedAt: new Date().toISOString(), scope: 'Chromium functional tests with synthetic route responses, not watchOS hardware verification', checks, errors }, null, 2));
  await browser.close();
  await new Promise(resolve => host.httpServer.close(resolve));
}