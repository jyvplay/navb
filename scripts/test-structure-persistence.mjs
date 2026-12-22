#!/usr/bin/env node
/** End-to-end: save a real bounded structure cell via the UI, restart Chromium,
 * disconnect the origin, and verify exact SHA-256 readback through the service
 * worker and the Saved tab. Not a physical Apple Watch or WebKit test. */
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
const upstream = process.env.WATCHNAV_TEST_URL || 'http://127.0.0.1:3000';
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'watchnav-structure-restart-'));
let network = true;
const gate = http.createServer((req, res) => {
  if (!network) { res.writeHead(503); res.end('Disconnected'); return; }
  const r = http.request(new URL(req.url, upstream), { method: req.method, headers: { ...req.headers, host: new URL(upstream).host } }, s => { res.writeHead(s.statusCode, s.headers); s.pipe(res); });
  r.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); }); req.pipe(r);
});
await new Promise(r => gate.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + gate.address().port;
let context; const errors = [];
async function launch(offline = false) {
  context = await chromium.launchPersistentContext(profile, { headless: true, viewport: { width: 1280, height: 960 }, offline, args: ['--no-sandbox', '--disable-webgl'] });
  const page = await context.newPage(); page.on('pageerror', e => errors.push(e.message)); return page;
}
try {
  let page = await launch();
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: 'Navigation console', exact: true }).waitFor({ timeout: 45000 });
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, {}, { timeout: 45000 });
  // Toronto is NOT explicitly saved. Its small shell seed should still work offline.
  const starter = await page.evaluate(async () => {
    const r = await fetch('/api/footprints?grid=10&cell=10061,13365');
    const b = await r.arrayBuffer();
    return {status:r.status, sha:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)), v=>v.toString(16).padStart(2,'0')).join(''), source:r.headers.get('X-Source')};
  });
  assert.equal(starter.status, 200); assert.match(starter.source || '', /Bundled snapshot/);
  await page.getByRole('button', { name: 'Map library', exact: true }).click();
  await page.getByRole('button', { name: 'Structures', exact: true }).click();
  await page.getByRole('spinbutton', { name: 'Structure latitude' }).fill('25.7617');
  await page.getByRole('spinbutton', { name: 'Structure longitude' }).fill('-80.1918');
  await page.getByRole('button', { name: 'Find 3D cell', exact: true }).click();
  await page.getByRole('button', { name: 'Save 3D 25.7617, -80.1918', exact: true }).click();
  await page.getByRole('status').filter({ hasText: /3D 25\.7617, -80\.1918 saved/ }).waitFor({ timeout: 75000 });
  const before = await page.evaluate(async () => {
    const c = await caches.open('watchnav-explicit-maps-v1'), r = await c.match('/api/footprints?grid=10&cell=9980,11576');
    if (!r) throw Error('structure cell not saved');
    const b = await r.arrayBuffer(), sha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), v => v.toString(16).padStart(2, '0')).join('');
    return { bytes: [...new Uint8Array(b)], sha, header: r.headers.get('X-WatchNav-SHA256'), source: r.headers.get('X-Source'), limited: r.headers.get('X-Result-Limited'), count: Number(r.headers.get('X-Feature-Count')) };
  });
  assert.equal(before.sha, before.header); assert.ok(before.count > 0, 'Miami test source returned no footprints');
  assert.equal(inflateRawSync(Buffer.from(before.bytes)).subarray(0, 4).toString(), 'WNB1');
  const hash = createHash('sha256').update(Buffer.from(before.bytes)).digest('hex'); assert.equal(hash, before.sha);
  await context.close(); context = undefined; network = false;
  page = await launch(true);
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: 'Navigation console', exact: true }).waitFor({ timeout: 45000 });
  await page.getByRole('button', { name: 'Map library', exact: true }).click();
  await page.getByRole('button', { name: 'Saved', exact: true }).first().click();
  await page.getByRole('button', { name: '3D 25.7617, -80.1918 One 0.01° building cell' }).waitFor({ timeout: 15000 });
  const after = await page.evaluate(async () => {
    const r = await fetch('/api/footprints?grid=10&cell=9980,11576');
    const b = await r.arrayBuffer();
    return { status: r.status, sha: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), v => v.toString(16).padStart(2, '0')).join(''), source: r.headers.get('X-Source'), limited: r.headers.get('X-Result-Limited') };
  });
  assert.equal(after.status, 200); assert.equal(after.sha, before.sha); assert.equal(after.source, before.source);
  const starterAfter = await page.evaluate(async () => {
    const r = await fetch('/api/footprints?grid=10&cell=10061,13365'); const b = await r.arrayBuffer();
    return {status:r.status, sha:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)), v=>v.toString(16).padStart(2,'0')).join(''), source:r.headers.get('X-Source')};
  });
  assert.equal(starterAfter.status,200); assert.equal(starterAfter.sha,starter.sha); assert.match(starterAfter.source || '', /Bundled snapshot/);
  assert.deepEqual(errors, []);
  const result = { passed: true, testedAt: new Date().toISOString(), engine: 'Chromium persistent profile; offline, origin disconnected', physicalWatchTested: false,
    city: 'Miami', cell: '9980,11576', bytes: before.bytes.length, sha256: before.sha, footprints: before.count, source: before.source, limited: before.limited, offlineReadback: after.status, automaticStarter: {city:'Toronto',sha256:starter.sha,offlineReadback:starterAfter.status} };
  await fs.writeFile('test-results/structure-restart.json', JSON.stringify(result, null, 2) + '\n');
  console.log('PASS saved structure cell survived cold restart and is byte-identical offline:', JSON.stringify(result));
} finally {
  if (context) await context.close(); gate.closeAllConnections(); await new Promise(r => gate.close(r)); await fs.rm(profile, { recursive: true, force: true });
}
