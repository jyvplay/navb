import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const upstream = process.env.WATCHNAV_TEST_URL || 'http://127.0.0.1:3000';
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'watchnav-restart-'));
let network = true;

const gate = http.createServer((req, res) => {
  if (!network) {
    res.writeHead(503);
    res.end('Disconnected test origin');
    return;
  }
  const r = http.request(
    new URL(req.url, upstream),
    { method: req.method, headers: { ...req.headers, host: new URL(upstream).host } },
    (s) => {
      res.writeHead(s.statusCode, s.headers);
      s.pipe(res);
    }
  );
  r.on('error', () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  req.pipe(r);
});
await new Promise((r) => gate.listen(0, '127.0.0.1', r));
const url = 'http://127.0.0.1:' + gate.address().port;

let context;
const errors = [];
const launch = async (offline = false) => {
  context = await chromium.launchPersistentContext(profile, {
    headless: true,
    viewport: { width: 1440, height: 960 },
    deviceScaleFactor: 1,
    offline,
    args: ['--no-sandbox', '--disable-webgl'],
  });
  const p = await context.newPage();
  p.on('pageerror', (e) => {
    errors.push(String(e.message));
    console.error('Browser exception:', e.message);
  });
  return p;
};

try {
  let p = await launch();
  await p.goto(url, { waitUntil: 'domcontentloaded' });
  await p.getByRole('heading', { name: 'Navigation console', exact: true }).waitFor({ timeout: 45_000 });
  await p.waitForFunction(() => !!navigator.serviceWorker.controller, {}, { timeout: 45_000 });
  await p.waitForTimeout(1600);

  // Verify enlarged Studio watch display (> 400 px wide on 1440x960) & pixel readout
  const watchBox = await p.locator('.watch-device').boundingBox();
  assert.ok(watchBox && watchBox.width >= 390 && watchBox.height >= 470, `Studio watch visual too small: ${JSON.stringify(watchBox)}`);
  await p.screenshot({ path: 'test-results/console-desktop.png' });
  console.log(`PASS Studio UI watch display enlarged cleanly (${Math.round(watchBox.width)}x${Math.round(watchBox.height)} px)`);

  // Verify switching to Classic UI and back to Studio UI
  await p.locator('[data-switch-classic-ui]').click();
  await p.locator('[data-classic-workspace]').waitFor({ timeout: 10_000 });
  await p.screenshot({ path: 'test-results/classic-workspace.png' });
  await p.locator('[data-switch-studio-ui-top]').click();
  await p.getByRole('heading', { name: 'Navigation console', exact: true }).waitFor({ timeout: 10_000 });
  console.log('PASS Classic UI <-> Studio UI switcher verified');

  // Verify true 360° destination orbit & ground flag
  await p.getByRole('button', { name: '360° orbit', exact: true }).click();
  await p.locator('[data-orbit-caption]').waitFor();
  await p.locator('canvas[data-orbit-eye]').waitFor();
  const e1 = await p.locator('canvas[data-orbit-eye]').getAttribute('data-orbit-eye');
  await p.waitForFunction(eye => document.querySelector('canvas[data-orbit-eye]')?.getAttribute('data-orbit-eye') !== eye, e1, { timeout: 20000 });
  const e2 = await p.locator('canvas[data-orbit-eye]').getAttribute('data-orbit-eye');
  assert.notEqual(e1, e2);
  assert.match(await p.locator('[data-orbit-caption]').innerText(), /Golden/);
  await p.locator('[data-orbit-caption]').click();
  console.log('PASS orbit moves camera around labelled target and dismisses');

  // Verify .bin map download & SHA-256 persistence (Savannah WNG5+WNA1+WNB1 + Effingham County TGR2)
  await p.getByRole('button', { name: 'Map library', exact: true }).click();
  await p.getByRole('textbox', { name: 'Search map library' }).fill('Savannah');
  await p.getByRole('button', { name: 'Save Savannah', exact: true }).click();
  await p.getByRole('status').filter({ hasText: 'Savannah saved' }).waitFor({ timeout: 45_000 });

  await p.getByRole('button', { name: 'Counties', exact: true }).click();
  await p.getByRole('textbox', { name: 'Search map library' }).fill('Effingham County, GA');
  await p.getByRole('button', { name: 'Save Effingham County, GA', exact: true }).click();
  await p.getByRole('status').filter({ hasText: 'Effingham County, GA saved' }).waitFor({ timeout: 50_000 });

  await p.getByRole('button', { name: 'Main streets', exact: true }).click();
  await p.getByRole('textbox', { name: 'Search map library' }).fill('Golden Main Streets');
  await p.getByRole('button', { name: 'Save Golden Main Streets, CO', exact: true }).click();
  await p.getByRole('status').filter({ hasText: 'Golden Main Streets, CO saved' }).waitFor({ timeout: 25_000 });

  // Save an excerpt separately and then a corridor sharing it. The existing six
  // graph/address/scene cache keys must be reused, not duplicated by the group.
  await p.getByRole('button', { name: 'Routing', exact: true }).click();
  await p.getByRole('textbox', { name: 'Search map library' }).fill('Texarkana / Texas grid');
  await p.getByRole('button', { name: 'Save Texarkana / Texas grid', exact: true }).click();
  await p.getByRole('status').filter({ hasText: 'Texarkana / Texas grid saved' }).waitFor();
  await p.getByRole('button', { name: 'Local corridors', exact: true }).click();
  await p.getByRole('textbox', { name: 'Search map library' }).fill('Texarkana');
  await p.getByRole('button', { name: 'Save Texarkana local streets', exact: true }).click();
  await p.getByRole('status').filter({ hasText: 'Texarkana local streets saved' }).waitFor();

  // Use the new multi-state UI, independent of route/graph RAM budgets.
  await p.getByRole('button', { name: 'State routes', exact: true }).click();
  await p.getByRole('textbox', { name: 'Search map library' }).fill('OH state routes');
  await p.getByRole('button', { name: 'Select OH state routes', exact: true }).click();
  await p.getByRole('textbox', { name: 'Search map library' }).fill('IN state routes');
  await p.getByRole('button', { name: 'Select IN state routes', exact: true }).click();
  await p.getByRole('button', { name: 'Save selected states', exact: true }).click();
  await p.getByRole('status').filter({ hasText: '2 state graphs saved and verified' }).waitFor({ timeout: 40_000 });

  const saved = await p.evaluate(async () => {
    const c = await caches.open('watchnav-explicit-maps-v1');
    const parts = [];
    for (const k of await c.keys()) {
      const r = await c.match(k);
      const body = await r.arrayBuffer();
      const actual = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', body)), (n) => n.toString(16).padStart(2, '0')).join('');
      if (actual !== r.headers.get('X-WatchNav-SHA256')) throw new Error('Checksum mismatch');
      parts.push([new URL(k.url).pathname, body.byteLength, actual]);
    }
    return parts;
  });
  assert.equal(saved.length, 13, 'baseline five + six corridor parts (shared) + two state files');
  console.log('PASS verified 13 unique files from excerpts, corridor, county, city and state downloads');

  // Full process shutdown + offline restart with origin disconnected
  await context.close();
  context = null;
  network = false;
  p = await launch(true);
  await p.goto(url, { waitUntil: 'domcontentloaded' });
  await p.getByRole('heading', { name: 'Navigation console', exact: true }).waitFor();
  await p.getByRole('button', { name: 'Map library', exact: true }).click();
  await p.getByRole('button', { name: 'Saved', exact: true }).first().click();
  await p.getByRole('button', { name: 'Savannah Georgia', exact: true }).click();
  await p.getByRole('button', { name: 'Preview local route', exact: true }).click();
  await p.locator('.small-tag.live').waitFor({ timeout: 25_000 });
  console.log('PASS cold restart offline + on-device Savannah route');

  const afterRestart = await p.evaluate(async parts => {
    const read = [];
    const cache = await caches.open('watchnav-explicit-maps-v1');
    for (const [pathname, count, hash] of parts) {
      // Resolve the exact immutable key from the cache; live-source keys have no query.
      const keys = await cache.keys();
      const key = keys.find(k => new URL(k.url).pathname === pathname);
      if (!key) throw Error('Missing saved part: ' + pathname);
      const r = await fetch(key.url);
      if (!r.ok) throw Error('Saved graph unavailable: ' + pathname);
      const bytes = await r.arrayBuffer();
      const actual = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2,'0')).join('');
      if (bytes.byteLength !== count || actual !== hash) throw Error('Corrupt saved part: ' + pathname);
      read.push(pathname);
    }
    return read;
  }, saved);
  assert.equal(afterRestart.length, 13);
  assert.equal(afterRestart.filter(s => s.startsWith('/prisec/')).length, 2);
  console.log('PASS rehashed every saved file after restart through app fetch; both compressed state files served offline');

  const city = saved.find(([url]) => url.startsWith('/city/'));
  assert.ok(city);
  const cityReadback = await p.evaluate(async ([file, sha]) => {
    const r=await fetch(`${file}?sha256=${sha}`);
    if(!r.ok) return '';
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await r.arrayBuffer())), x=>x.toString(16).padStart(2,'0')).join('');
  },[city[0],city[2]]);
  assert.equal(cityReadback,city[2]);
  console.log('PASS Golden main-street payload read after cold offline restart');

  const county = await p.evaluate(async () => {
    const index = await fetch('/tiger/index.json').then(r => r.json());
    const expected = index.counties.find(x => x.fips === '13103');
    const r = await fetch(expected.installed ? `${expected.file}?sha256=${expected.sha256}` : expected.liveFile);
    if (!r.ok) throw Error(`Saved county unavailable after restart: ${r.status}`);
    return Array.from(new Uint8Array(await r.arrayBuffer()));
  });
  const { inflateRawSync } = await import('node:zlib');
  const raw = inflateRawSync(Buffer.from(county));
  assert.equal(raw.toString('ascii', 0, 4), 'TGR2');
  const header = JSON.parse(raw.subarray(8, 8 + raw.readUInt32LE(4)));
  assert.equal(header.fips, '13103');
  assert.equal(header.roads, 2786);
  console.log('PASS saved TGR2 county decoded after offline process restart');

  // Remove the overlapping standalone receipt and rerun the corridor with the origin
  // disconnected. Shared files must still be reachable by the corridor receipt.
  await p.getByRole('button', { name: 'Map library', exact: true }).click();
  await p.getByRole('button', { name: 'Saved', exact: true }).first().click();
  await p.getByRole('textbox', { name: 'Search map library' }).fill('Texarkana');
  await p.getByTitle('Remove Texarkana / Texas grid', { exact: true }).click();
  await p.getByRole('status').filter({hasText: 'Texarkana / Texas grid removed'}).waitFor();
  await p.getByRole('button', { name: 'Texarkana local streets Texas → Arkansas', exact: true }).click();
  await p.getByRole('button', { name: 'Preview saved corridor', exact: true }).click();
  await p.getByRole('heading', { name: /Laurel Street.*Arkansas/ }).waitFor({ timeout: 25_000 });
  console.log('PASS actual local-only Texas → Arkansas route recomputed after disconnected restart and shared-file deletion test');

  await p.getByRole('button', { name: 'Pause simulation', exact: true }).click();
  await p.setViewportSize({ width: 195, height: 240 });
  await p.goto(url + '/?embed=true', { waitUntil: 'domcontentloaded' });
  await p.locator('[data-watch-viewport] .watch-ui').waitFor();
  assert.equal(await p.locator('.studio-header:visible').count(), 0);
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  console.log('PASS compact watch viewport offline');
  assert.deepEqual(errors, []);

  await fs.writeFile(
    'test-results/offline-restart.json',
    JSON.stringify(
      {
        passed: true,
        testedAt: new Date().toISOString(),
        engine: 'Chromium persistent profile; network blocked on relaunch',
        physicalWatchTested: false,
        tiger: { fips: header.fips, roads: header.roads, points: header.points },
        parts: saved,
        route: 'savannah-center',
        statePartsRehashed: 2,
        offlineCorridor: 'texarkana-local',
        sharedFileRetained: true,
        jsErrors: errors,
      },
      null,
      2
    )
  );
} finally {
  if (context) await context.close();
  gate.closeAllConnections();
  await new Promise((r) => gate.close(r));
  await fs.rm(profile, { recursive: true, force: true });
}
