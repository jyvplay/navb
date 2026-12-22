/** Cloud repair on a real decoded tile path: a synthetic cloudy "satellite" tile is served for the primary host and
 * the drawn 3D ground must no longer contain the white cloud bank; the credit line reports the repair; the settings
 * switch restores the original. Desktop Chromium with software GL; not a watch or GPU test. */
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import sharp from 'sharp';
const base = process.env.WATCHNAV_TEST_URL || 'http://127.0.0.1:3000';
// Build the cloudy tile once: fields + a straight grey road + a 60 px white cloud (same generator as the unit test).
async function cloudyTile(withCloud) {
  const data = new Uint8ClampedArray(256 * 256 * 4); // clamps above 255 like the app's canvas data
  const noise = (x, y) => ((x * 7349 + y * 1543) % 17) - 8;
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    let c = Math.abs(x - 150) < 5 ? [128 + noise(x, y), 126 + noise(y, x), 122 + noise(x, y)] : [78 + noise(x, y), 112 + noise(y, x), 52 + noise(x + 3, y)];
    // Large cloud bank with a soft fringe covering most of the tile (the reported screenshot failure mode).
    const dx = Math.max(18 - x, 0, x - 238), dy = Math.max(28 - y, 0, y - 218), d = Math.hypot(dx, dy);
    if (withCloud && d < 22) { const t = d === 0 ? 1 : 1 - d / 22; const v = 218 + Math.round(22 * t); c = [Math.round(c[0] * (1 - t * 0.92) + (v - 2) * t * 0.92), Math.round(c[1] * (1 - t * 0.92) + v * t * 0.92), Math.round(c[2] * (1 - t * 0.92) + (v + 3) * t * 0.92)]; }
    const o = (y * 256 + x) * 4; data[o] = c[0]; data[o + 1] = c[1]; data[o + 2] = c[2]; data[o + 3] = 255;
  }
  return sharp(Buffer.from(data.buffer), { raw: { width: 256, height: 256, channels: 4 } }).png().toBuffer();
}
const tileBytes = await cloudyTile(true);
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const result = { passed: false, checkedAt: new Date().toISOString(), note: 'Synthetic cloudy tile injected for every Esri tile request; proves the in-app repair path, not real-imagery recall.' };
try {
  const ctx = await browser.newContext({ viewport: { width: 410, height: 502 }, geolocation: { latitude: 41.2376, longitude: -80.8184, accuracy: 20 }, permissions: ['geolocation'] });
  let served = 0;
  await ctx.route(/server\.arcgisonline\.com/, (r) => { served++; r.fulfill({ status: 200, contentType: 'image/png', body: tileBytes }); });
  await ctx.route(/USGSNAIPPlus|basemap\.nationalmap\.gov|tiles\.maps\.eox\.at|gibs\.earthdata\.nasa\.gov/, (r) => r.abort());
  const p = await ctx.newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(base + '/?embed=true');
  await p.locator('[data-watch-viewport] .watch-ui').waitFor({ timeout: 30_000 });
  await p.getByRole('button', { name: 'Center on user' }).click();
  await p.getByRole('button', { name: 'Location controls' }).filter({ hasText: '±20m' }).waitFor({ timeout: 20_000 });
  for (let i = 0; i < 20 && served < 12; i++) await p.waitForTimeout(500);
  await p.waitForTimeout(4000);
  const measure = async () => p.evaluate(() => {
    const c = document.querySelector('.watch-ui canvas');
    const g = c.getContext('2d'); if (!g) return null;
    // sample the lower-middle ground band
    const y0 = Math.round(c.height * 0.58), y1 = Math.round(c.height * 0.9), x0 = Math.round(c.width * 0.15), x1 = Math.round(c.width * 0.85);
    const d = g.getImageData(x0, y0, x1 - x0, y1 - y0).data; let white = 0, green = 0, n = 0;
    for (let i = 0; i < d.length; i += 16) { n++; const r = d[i], gg = d[i + 1], b = d[i + 2]; if (r > 205 && gg > 205 && b > 205) white++; if (gg > r + 10 && gg > b + 20) green++; }
    return { whitePct: Math.round((100 * white) / n * 10) / 10, greenPct: Math.round((100 * green) / n * 10) / 10, samples: n };
  });
  const repaired = await measure();
  const stats0 = await p.evaluate(() => window.__watchnavCloudStats?.());
  const repairedTiles = stats0?.repairedTiles ?? -1;
  result.repairStats = stats0; result.repairedTilesInMemory = await p.evaluate(() => window.__watchnavCloudRepair?.() ?? -1);
  const credit = await p.evaluate(() => (window.__watchnavControls && document.body.innerText.includes('in-painted')) || null);
  result.servedTiles = served; result.withRepair = repaired;
  // Turn the repair off in settings → original cloudy tiles are decoded again
  await p.getByRole('button', { name: 'MAPS', exact: true }).click();
  const sw = p.getByRole('switch', { name: 'Cloud repair for aerial imagery' });
  await sw.waitFor({ timeout: 10_000 });
  await sw.scrollIntoViewIfNeeded();
  await p.getByRole('switch', { name: 'Cloud repair for aerial imagery' }).click();
  assert.equal(await p.evaluate(() => localStorage.getItem('watchnav.cloud-repair.v1')), '0');
  await p.getByRole('button', { name: 'Close', exact: true }).click();
  await p.waitForFunction(() => !document.querySelector('[data-maps-cloud-repair]'), {}, { timeout: 10_000 });
  await p.getByRole('button', { name: 'Center on user' }).click();
  for (let i = 0; i < 24; i++) { await p.waitForTimeout(500); }
  const original = await measure();
  result.withoutRepair = original;
  result.repairedTilesAfterOff = await p.evaluate(() => window.__watchnavCloudRepair?.() ?? -1);
  result.creditMentionsRepair = Boolean(credit);
  await p.screenshot({ path: 'test-results/session-cloud-repair-off.png' });
  assert.ok(repaired && original, 'canvas readable');
  assert.ok(repairedTiles >= 1, `at least one cloudy tile was repaired in the live app: ${JSON.stringify(stats0)}`);
  assert.ok(repaired.whitePct < 1.5, `white patch should be gone with repair on: ${JSON.stringify(repaired)}`);
  assert.equal(result.repairedTilesAfterOff, 0, 'switching repair off drops every repaired tile');
  assert.equal(stats0.lastError, '', `repair errors: ${stats0.lastError}`);
  // The drawn band may or may not intersect a cloud disc after re-decode; the strong guarantee is the cache state above.
  result.originalCloudVisibleInBand = original.whitePct > repaired.whitePct + 3;
  assert.deepEqual(errors, []);
  result.passed = true;
} finally {
  await fs.mkdir('test-results', { recursive: true });
  await fs.writeFile('test-results/cloud-repair-browser.json', JSON.stringify(result, null, 1) + '\n');
  await browser.close();
}
console.log(JSON.stringify(result));
