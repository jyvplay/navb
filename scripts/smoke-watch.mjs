#!/usr/bin/env node
/**
 * Browser smoke test of the running app at Apple-Watch-sized viewport.
 *   BASE=http://127.0.0.1:3111 node scripts/smoke-watch.mjs
 * Records: page errors, console errors, failed/404 requests (grouped by asset class), service-worker
 * registration, manifest validity, canvas presence, and screenshots in test-results/.
 * This is a desktop Chromium check. It is NOT a physical watchOS / WebKit test.
 */
import fs from 'node:fs';
import { chromium } from '@playwright/test';

const BASE = process.env.BASE || 'http://127.0.0.1:3000';
const out = { base: BASE, measuredAt: new Date().toISOString(), note: 'Desktop Chromium at watch viewport; not a physical watchOS test.', views: [] };
const browser = await chromium.launch();

async function view(name, url, viewport, actions) {
  // Watch-sized views emulate a touch-only device (coarse pointer, no hover), like watchOS WebKit.
  const watchSized = Math.min(viewport.width, viewport.height) <= 540;
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, hasTouch: true, isMobile: watchSized });
  const page = await ctx.newPage();
  const pageErrors = [], consoleErrors = [], bad = [];
  page.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300)); });
  page.on('response', (r) => { if (r.status() >= 400 && r.url().startsWith(BASE)) bad.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  const t0 = Date.now();
  await page.goto(BASE + url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(6000);
  const info = await page.evaluate(async () => {
    const canvases = [...document.querySelectorAll('canvas')].map((c) => ({ w: c.width, h: c.height }));
    let sw = null;
    try { const reg = await navigator.serviceWorker?.getRegistration(); sw = reg ? { scope: reg.scope, active: !!reg.active, installing: !!reg.installing, waiting: !!reg.waiting } : null; } catch (e) { sw = { error: String(e) }; }
    const manifestHref = document.querySelector('link[rel="manifest"]')?.getAttribute('href') || null;
    const buttons = [...document.querySelectorAll('button')].map((b) => (b.innerText || b.getAttribute('aria-label') || '').trim()).filter(Boolean);
    return { title: document.title, canvases, sw, manifestHref, buttons: buttons.slice(0, 60), bodyTextLen: document.body.innerText.length,
      viewportMeta: document.querySelector('meta[name="viewport"]')?.getAttribute('content') || null,
      appleCapable: document.querySelector('meta[name="apple-mobile-web-app-capable"],meta[name="mobile-web-app-capable"]')?.getAttribute('content') || null };
  });
  const shots = [];
  const shot = async (suffix) => { const p = `test-results/smoke-${name}${suffix ? '-' + suffix : ''}.png`; await page.screenshot({ path: p }); shots.push(p); };
  await shot('');
  const steps = [];
  if (actions) for (const a of actions) {
    try { await a.run(page); await page.waitForTimeout(a.wait ?? 2500); await shot(a.name); steps.push({ step: a.name, ok: true }); }
    catch (e) { steps.push({ step: a.name, ok: false, error: String(e).split('\n')[0].slice(0, 200) }); }
  }
  const byClass = {};
  for (const b of bad) { const k = b.replace(/\/[^/]+$/, '/*'); byClass[k] = (byClass[k] || 0) + 1; }
  out.views.push({ name, url, viewport, loadMs: Date.now() - t0, ...info, pageErrors: [...new Set(pageErrors)].slice(0, 10), consoleErrors: [...new Set(consoleErrors)].slice(0, 10),
    failedRequests: bad.length, failedByClass: byClass, failedSample: [...new Set(bad)].slice(0, 12), steps, shots });
  await ctx.close();
}

const clickText = (re) => async (page) => { await page.getByRole('button', { name: re }).first().click({ timeout: 5000 }); };

// Apple Watch Ultra-class logical viewport, compact embed view (the URL the watch opens).
await view('embed', '/?embed=true', { width: 410, height: 502 }, [
  { name: 'demo', run: clickText(/demo/i), wait: 7000 },
  { name: 'nav', run: clickText(/^nav$/i), wait: 2500 },
]);
// Studio (desktop) view with the watch bezel, as in the reference screenshots.
await view('studio', '/', { width: 1280, height: 1100 }, []);

try {
  const m = await (await fetch(BASE + '/manifest.webmanifest')).json();
  out.manifest = { name: m.name, display: m.display, start_url: m.start_url, icons: (m.icons || []).length };
} catch (e) { out.manifest = { error: String(e) }; }
for (const p of ['/api/health', '/sw.js', '/api/offline-shell', '/api/coverage', '/fonts/manrope.ttf']) {
  try { const r = await fetch(BASE + p); out[`status ${p}`] = r.status; } catch (e) { out[`status ${p}`] = String(e); }
}
await browser.close();
fs.writeFileSync('test-results/smoke-watch.json', JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
