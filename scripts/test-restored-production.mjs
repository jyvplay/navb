#!/usr/bin/env node
/** Browser smoke test for the rebuilt workspace. Chromium is NOT watchOS hardware. */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const base = new URL(process.env.APP_URL || 'http://127.0.0.1:3000/');
const all = [];
const step = async (name, check) => {
  await check(); all.push(`PASS ${name}`); console.log(all.at(-1));
};
const browser = await chromium.launch({ headless: true });
try {
  const ctx = await browser.newContext({ viewport: { width: 308, height: 376 }, deviceScaleFactor: 1 });
  await ctx.route('**/*', r => new URL(r.request().url()).origin === base.origin ? r.continue() : r.abort());
  const get = path => ctx.request.get(new URL(path, base).href);
  const page = await ctx.newPage();
  page.setDefaultTimeout(16_000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  let dc;
  await step('health, verified corpus totals, and live PostgreSQL address search', async () => {
    assert.equal((await (await get('/api/health')).json()).ok, true);
    const coverage = await (await get('/api/coverage')).json();
    assert.equal(coverage.completeNorthAmericaCoverage, false);
    assert.ok(coverage.geofabrikRouting.regionsInstalled >= 10);
    assert.equal(coverage.offlineMetros.usCounties, 234);
    assert.ok(coverage.postgres.addressPoints > 100_000);
    const address = await (await get('/api/addresses?number=555&street=Pennsylvania%20Avenue%20Northwest&city=Washington&region=district-of-columbia')).json();
    assert.equal(address.interpolated, false);
    assert.ok(address.items.some(p => p.id === 12768950203 && Math.abs(p.lat - 38.8928626) < 0.00001));
    assert.equal((await get('/api/route?fromLat=55')).status(), 400);
    const idx = await (await get('/routing/index.json')).json();
    dc = idx.regions.find(r => r.id === 'district-of-columbia');
    assert.ok(dc?.installed && dc.addrFile);
  });
  await step('watch link fills the compact viewport and registers offline shell', async () => {
    await page.goto(new URL('/?embed=true', base).href, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 35_000 });
    const frame = page.locator('[data-watch-viewport="compact"]');
    await frame.locator('canvas').first().waitFor({ state: 'visible' });
    const rect = await frame.boundingBox();
    assert.equal(Math.round(rect.width), 308);
    assert.equal(Math.round(rect.height), 376);
    assert.equal(await frame.getByRole('button', { name: 'TREK', exact: true }).count(), 1);
  });
  const openMaps = async () => {
    await page.getByRole('button', { name: 'MAPS', exact: true }).first().click();
    await page.getByRole('button', { name: 'DOWNLOAD', exact: true }).click();
  };
  await step('compact and expanded JCV agree for the same recorded approach', async () => {
    const demo = await ctx.newPage();
    try {
      demo.setDefaultTimeout(15_000);
      await demo.clock.install();
      await demo.goto(new URL('/?embed=true', base).href, { waitUntil: 'domcontentloaded' });
      await demo.locator('[data-watch-viewport="compact"] canvas').first().waitFor({ state: 'visible' });
      await demo.clock.pauseAt(await demo.evaluate(() => Date.now() + 10_000));
      const click = (name, last = false) => {
        const match = demo.getByRole('button', { name, exact: typeof name === 'string' });
        return (last ? match.last() : match.first()).click({ force: true });
      };
      await click('NAV'); await click('DEMO', true); await click(/Golden · Recorded OSM lanes/);
      const panel = demo.locator('[data-jcv]');
      const markings = panel.getByText('OSM LANE MARKINGS', { exact: true });
      for (let i = 0; i < 70 && !(await markings.count()); i++) {
        await demo.clock.runFor(250);
        if (await demo.getByRole('button', { name: 'JCV', exact: true }).count() && !(await panel.count())) await click('JCV');
      }
      const evidence = async () => ({ approach: await panel.getAttribute('data-jcv-approach'),
        arrows: await panel.locator('[data-jcv-lanes] ol li').allTextContents(), matched: await panel.locator('[data-jcv-lane-active=true]').allTextContents() });
      const first = await evidence(), size = await panel.getAttribute('data-jcv-size');
      assert.ok(first.approach && first.arrows.length > 0);
      await panel.getByRole('button', { name: /^(Expand|Shrink) junction view$/ }).click({ force: true });
      await demo.clock.runFor(40);
      assert.notEqual(await panel.getAttribute('data-jcv-size'), size);
      assert.deepEqual(first, await evidence());
    } finally { await demo.close(); }
  });
  await step('save verified D.C. graph and address files through the Maps UI', async () => {
    await openMaps();
    const panel = page.locator('[data-saved-maps-panel]');
    await panel.getByRole('textbox', { name: 'Find a map to save' }).fill('district of columbia');
    await panel.getByRole('button', { name: 'SAVE', exact: true }).click();
    await panel.getByRole('button', { name: 'SAVED · REMOVE', exact: true }).waitFor({ timeout: 25_000 });
    await page.getByRole('button', { name: 'Close', exact: true }).first().click();
  });
  await step('offline reload serves real DEM plus verified road and address bytes', async () => {
    await ctx.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('[data-watch-viewport="compact"] canvas').first().waitFor({ state: 'visible' });
    const map = await page.evaluate(async input => {
      const checks = await Promise.all(input.map(async ([url, digest]) => {
        const r = await fetch(url);
        const b = await r.arrayBuffer();
        return { ok: r.ok, bytes: b.byteLength, digest: r.headers.get('X-WatchNav-SHA256'), expected: digest, first: new Uint8Array(b)[0] };
      }));
      return checks;
    }, [[`/routing/${dc.file}?sha256=${dc.sha256}`, dc.sha256], [`/routing/${dc.addrFile}?sha256=${dc.addrSha256}`, dc.addrSha256], ['/terrain/11/425/777.png', null]]);
    assert.ok(map.every(m => m.ok && m.bytes > 1000 && m.digest === m.expected));
    assert.equal(map[0].bytes, dc.bytes);
    assert.equal(map[1].bytes, dc.addrBytes);
    assert.equal(map[2].first, 137);
  });
  await step('offline Auto and Trek panels remain interactive with no exceptions', async () => {
    await page.getByRole('button', { name: 'NAV', exact: true }).click();
    await page.getByRole('button', { name: 'ROUTE', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Close', exact: true }).first().click();
    await page.getByRole('button', { name: 'TREK', exact: true }).click();
    await page.getByRole('button', { name: 'Close', exact: true }).first().waitFor();
    assert.deepEqual(errors, []);
  });
} finally {
  await browser.close();
  await mkdir('test-results', { recursive: true });
  await writeFile('test-results/restored-production.txt', `${new Date().toISOString()} · Chromium, not watchOS hardware\n${all.join('\n')}\n`);
}
