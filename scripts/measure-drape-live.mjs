#!/usr/bin/env node
/**
 * measure-drape-live.mjs — HONEST live measurement of the satellite drape against the REAL Esri World Imagery CDN
 * (not synthetic tiles). Chromium headless, not watchOS hardware. Uses real network; may fail on outages.
 *
 * Plans a rural route fully offline (I-40 corridor, NC → Wilmington), switches the 3D view to SATELLITE, runs DEMO at
 * the requested multiplier (default 8×) and samples the renderer's measured frame stats (window.__advosm3d) every
 * 500 ms for `--seconds` (default 40). Reports:
 *   coverage   = rows painted / rows visible            (any real imagery, any level)
 *   fine-exact = rows painted at their intended level (z16 near, z14 mid, z12 far) with every slot an exact tile
 *   drape/frame ms, tiles exact/upscaled/missing, network queue depth
 * Writes test-results/drape-live.{txt,json}. Pass criterion (for the ledger, not a hard CI gate): coverage ≥ 98 %
 * median and fine-exact ≥ 85 % median after the first 6 s warm-up.
 *   node scripts/measure-drape-live.mjs [--speed=8] [--seconds=40] [--series6]
 */
import { chromium } from '@playwright/test'; import { preview } from 'vite'; import fs from 'node:fs';
const args = Object.fromEntries(process.argv.slice(2).map(a => { const m = a.match(/^--([^=]+)=(.*)$/); return m ? [m[1], m[2]] : [a.replace(/^--/, ''), true]; }));
const SPEED = Number(args.speed ?? 8), SECONDS = Number(args.seconds ?? 40), SERIES6 = Boolean(args.series6);
const server = await preview({ preview: { host: '127.0.0.1', port: 4306, strictPort: true } });
const browser = await chromium.launch({ headless: true });
const samples = []; let tileReq = 0, tileOk = 0, tileBytes = 0; const latencies = [];
try {
  const ctx = await browser.newContext({ viewport: SERIES6 ? { width: 900, height: 1100 } : { width: 1100, height: 1250 } });
  const inflight = new Map();
  ctx.on('request', (r) => { if (r.url().includes('arcgisonline.com')) { tileReq++; inflight.set(r.url(), performance.now()); } });
  ctx.on('response', async (r) => { if (r.url().includes('arcgisonline.com')) { const t0 = inflight.get(r.url()); if (t0) latencies.push(performance.now() - t0); if (r.ok()) { tileOk++; try { tileBytes += (await r.body()).length; } catch { /* ignore */ } } } });
  await ctx.route('**/*', (r) => {
    const u = r.request().url();
    if (u.startsWith('http://127.0.0.1:4306') || u.includes('arcgisonline.com')) return r.continue();
    return r.abort(); // everything else offline: the route must come from the built-in network
  });
  const page = await ctx.newPage();
  await page.goto('http://127.0.0.1:4306'); await page.waitForTimeout(1500);
  if (SERIES6) { const b = page.getByRole('button', { name: /Series 6 \(44mm\)/ }); if (await b.count()) await b.first().click(); }
  const W = page.locator('.watch-ui').first();
  await W.getByRole('button', { name: 'NAV', exact: true }).click();
  await page.getByPlaceholder(/My Position \(live\)/).fill('35.02, -78.20');
  await page.getByPlaceholder(/Any city, town, street, park/).fill('34.2257, -77.9447');
  await page.getByRole('button', { name: 'DOWNLOAD & PREPARE ROUTE', exact: true }).click();
  await page.getByText(/Saved offline: full geometry/).first().waitFor({ timeout: 25000 });
  const sheet = page.locator('.watch-sheet').first();
  await sheet.getByRole('button', { name: 'DEMO', exact: true }).click(); // sheet tab
  await sheet.getByRole('button', { name: `${SPEED}×`, exact: true }).click();
  await W.getByRole('button', { name: 'Close' }).first().click();
  await page.waitForTimeout(300);
  await W.getByRole('button', { name: 'MAPS', exact: true }).click();
  await page.getByRole('button', { name: /^Satellite/ }).first().click();
  await W.getByRole('button', { name: 'Close' }).first().click();
  await page.getByRole('button', { name: 'DEMO', exact: true }).first().click(); // HUD chip → start sim
  await page.waitForTimeout(600);
  for (let i = 0; i < 3; i++) {
    const t = await page.getByRole('button', { name: 'Change map view' }).first().getAttribute('title');
    if (t && /3D/.test(t)) break;
    await page.getByRole('button', { name: 'Change map view' }).first().click(); await page.waitForTimeout(400);
  }
  const t0 = Date.now();
  while (Date.now() - t0 < SECONDS * 1000) {
    await page.waitForTimeout(500);
    const s = await page.evaluate(() => ({ ...(window.__advosm3d || {}), lodRows: [...((window.__advosm3d || {}).lodRows || [])], t: Date.now() }));
    const speed = await page.locator('.watch-ui').first().evaluate(() => { const m = document.body.innerText.match(/MPH\s*(\d+)/); return m ? Number(m[1]) : null; }).catch(() => null);
    samples.push({ t: (Date.now() - t0) / 1000, cov: s.imageryRows ? s.imageryRowsPainted / s.imageryRows : 0, fine: s.imageryRows ? (s.rowsIntendedExact ?? 0) / s.imageryRows : 0, l0: (s.levelComplete || [])[0] ? 1 : 0, l1: (s.levelComplete || [])[1] ? 1 : 0, drapeMs: s.drapeMs, frameMs: s.frameMs, exact: s.exactTiles, up: s.upscaledTiles, missing: s.missingTiles, fills: s.fills, speedMph: speed });
  }
  await W.screenshot({ path: 'test-results/drape-live.png' });
} finally { await browser.close(); await new Promise((r) => server.httpServer.close(r)); }
const after = samples.filter((s) => s.t >= 6);
const med = (a) => { const b = [...a].sort((x, y) => x - y); return b.length ? b[b.length >> 1] : 0; };
const min = (a) => (a.length ? Math.min(...a) : 0);
const lat = [...latencies].sort((a, b) => a - b);
const summary = {
  mode: `${SPEED}× demo, ${SECONDS}s, ${SERIES6 ? 'Series 6 (44mm) low-RAM profile' : 'Ultra profile'}, real Esri CDN, Chromium headless (not watchOS)`,
  samples: samples.length,
  coverageMedianPct: +(100 * med(after.map((s) => s.cov))).toFixed(1),
  coverageMinPct: +(100 * min(after.map((s) => s.cov))).toFixed(1),
  fineExactMedianPct: +(100 * med(after.map((s) => s.fine))).toFixed(1),
  fineExactMinPct: +(100 * min(after.map((s) => s.fine))).toFixed(1),
  drapeMsMedian: med(after.map((s) => s.drapeMs ?? 0)),
  frameMsMedian: med(after.map((s) => s.frameMs ?? 0)),
  fillsMedian: med(after.map((s) => s.fills ?? 0)),
  l0CompletePct: +(100 * after.reduce((n, s) => n + s.l0, 0) / Math.max(1, after.length)).toFixed(1),
  l1CompletePct: +(100 * after.reduce((n, s) => n + s.l1, 0) / Math.max(1, after.length)).toFixed(1),
  tilesRequested: tileReq, tilesOk: tileOk, tileMB: +(tileBytes / 1048576).toFixed(2),
  tileLatencyMsP50: lat.length ? Math.round(lat[lat.length >> 1]) : null, tileLatencyMsP90: lat.length ? Math.round(lat[Math.floor(lat.length * 0.9)]) : null,
  pass: med(after.map((s) => s.cov)) >= 0.98 && med(after.map((s) => s.fine)) >= 0.85,
};
const lines = [`${new Date().toISOString()} ${summary.mode}`, JSON.stringify(summary, null, 2), '', 't(s) cov% intended% L0 L1 drape frame exact/up/missing fills mph', ...samples.map((s) => `${s.t.toFixed(1)} ${(100 * s.cov).toFixed(0)} ${(100 * s.fine).toFixed(0)} ${s.l0} ${s.l1} ${s.drapeMs} ${s.frameMs} ${s.exact}/${s.up}/${s.missing} ${s.fills} ${s.speedMph ?? '-'}`)];
fs.writeFileSync('test-results/drape-live.txt', lines.join('\n') + '\n');
fs.writeFileSync('test-results/drape-live.json', JSON.stringify({ summary, samples }, null, 2));
console.log(lines.slice(0, 2).join('\n'));
console.log(summary.pass ? 'PASS drape keeps up (measured)' : 'FAIL drape does not keep up (measured)');
process.exit(summary.pass ? 0 : 1);
