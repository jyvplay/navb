/**
 * Regression for "GPS is working but navigation is refused" plus offline highway-level start.
 * Mocked browser geolocation (desktop Chromium), so this proves the app logic, not a physical GPS receiver.
 *  A. Fix with ±163 m accuracy at the planned origin, device then stationary for 26 s → Start must begin guidance.
 *  B. Same fix far from the planned route (Warren, OH vs the Golden, CO demo) → the route is replanned from the
 *     measured position and can be started; no "no measured location" refusal; the message is not cut off.
 *  C. Network cut: an offline Ohio → Denver route is planned on the built-in highway graph, labelled highway-level,
 *     and guidance starts.
 */
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { BUILTIN_DEMO_SCENARIOS } from '../src/reference/engine/advosmSectorEngine.ts';

const base = process.env.WATCHNAV_TEST_URL || 'http://127.0.0.1:3000';
const demo = BUILTIN_DEMO_SCENARIOS[0];
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-webgl'] });
const result = { passed: false, checkedAt: new Date().toISOString(), note: 'Mocked geolocation in desktop Chromium. Not a physical GPS receiver, watch or drive test.' };
const ctl = (p, f) => p.evaluate(f);
const open = async (geo) => {
  const ctx = await browser.newContext({ viewport: { width: 410, height: 502 }, geolocation: geo, permissions: ['geolocation'] });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(base + '/?embed=true', { waitUntil: 'domcontentloaded' });
  await p.locator('[data-watch-viewport] .watch-ui').waitFor({ timeout: 45_000 });
  await p.waitForFunction(() => !!window.__watchnavControls?.routeInfo, {}, { timeout: 30_000 });
  await p.getByRole('button', { name: 'Center on user' }).click(); // user gesture that requests location
  await p.getByRole('button', { name: 'Location controls' }).filter({ hasText: '±163m' }).waitFor({ timeout: 20_000 });
  return { ctx, p, errors };
};
const toasts = [];
const watchToasts = (p) => p.exposeFunction('__toast', (t) => toasts.push(t)).then(() => p.evaluate(() => {
  new MutationObserver(() => { const t = document.querySelector('[data-watch-toast]'); if (t) window.__toast(t.textContent || ''); }).observe(document.body, { childList: true, subtree: true, characterData: true });
}));
try {
  // A. at the planned origin, coarse accuracy, stationary long enough to exceed the old 20 s rule
  {
    const { ctx, p, errors } = await open({ latitude: demo.from.lat, longitude: demo.from.lon, accuracy: 163 });
    await watchToasts(p);
    await p.waitForTimeout(26_000);
    const chip = await p.getByRole('button', { name: 'Location controls' }).innerText();
    await p.getByRole('button', { name: /Downtown Golden/ }).first().click();
    await p.waitForFunction(() => window.__watchnavControls?.navActive === true, {}, { timeout: 10_000 });
    assert.equal(await ctl(p, () => window.__watchnavControls.simActive), false, 'real navigation, not the demo simulation');
    assert.ok(!toasts.some((t) => /No measured current location|more than 5 minutes old/.test(t)), `refused: ${toasts.join(' | ')}`);
    assert.ok(toasts.some((t) => /GPS accuracy is ±163 m/.test(t)), 'coarse accuracy is disclosed');
    assert.deepEqual(errors, []);
    result.atOrigin = { chipAfter26s: chip, navActive: true, accuracyDisclosed: true };
    await ctx.close();
  }
  // B. far from the planned route
  toasts.length = 0;
  let far;
  {
    far = await open({ latitude: 41.2376, longitude: -80.8184, accuracy: 163 });
    const { p } = far;
    await watchToasts(p);
    await p.getByRole('button', { name: /Downtown Golden/ }).first().click();
    await p.locator('[data-watch-toast]').filter({ hasText: 'Replanning from your GPS position' }).waitFor({ timeout: 8_000 });
    const box = await p.locator('[data-watch-toast]').boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 410, `message is cut off: ${JSON.stringify(box)}`);
    await p.waitForFunction(() => (window.__watchnavControls?.routeInfo?.km ?? 0) > 1500, {}, { timeout: 60_000 });
    const info = await ctl(p, () => window.__watchnavControls.routeInfo);
    const label = await p.getByText(/Route Overview|Highway-level Route|Offline Street Route/).first().innerText();
    await p.getByRole('button', { name: /START NAV/ }).click();
    await p.waitForFunction(() => window.__watchnavControls?.navActive === true, {}, { timeout: 10_000 });
    assert.ok(!toasts.some((t) => /No measured current location/.test(t)), `refused: ${toasts.join(' | ')}`);
    result.farFromRoute = { replannedKm: Math.round(info.km), overview: label, navActive: true };
  }
  // C. offline: highway-level route on the built-in graph, started with guidance
  {
    const { ctx, p, errors } = far;
    await ctl(p, () => window.__watchnavControls.toggleRouteSim === undefined);
    await ctx.setOffline(true);
    await p.waitForFunction(() => navigator.onLine === false);
    await ctl(p, () => { void window.__watchnavControls.routePlaces(null, { lat: 39.7392, lon: -104.9903, label: 'Denver, CO' }, 'AUTO_FAST'); });
    await p.getByText('Highway-level Route').waitFor({ timeout: 60_000 });
    await p.locator('[data-highway-level-note]').waitFor();
    const info = await ctl(p, () => window.__watchnavControls.routeInfo);
    assert.ok(info.km > 1500 && info.km < 3200, `Ohio → Denver should be ~2,100 km, got ${info.km}`);
    await p.getByRole('button', { name: /START NAV/ }).click();
    await p.waitForFunction(() => window.__watchnavControls?.navActive === true, {}, { timeout: 10_000 });
    await p.waitForTimeout(1500);
    await p.screenshot({ path: 'test-results/session-offline-highway.png' });
    assert.deepEqual(errors, []);
    result.offlineHighway = { route: 'Warren, OH → Denver, CO', km: Math.round(info.km), turns: info.turns, label: 'Highway-level Route', navActive: true };
    await ctx.close();
  }
  result.passed = true;
} finally {
  result.toastsSeen = [...new Set(toasts)].slice(0, 8);
  await fs.mkdir('test-results', { recursive: true });
  await fs.writeFile('test-results/gps-start.json', JSON.stringify(result, null, 1) + '\n');
  await browser.close();
}
console.log(JSON.stringify(result));
