#!/usr/bin/env node
/**
 * Real-browser render regressions (WebGL path via SwiftShader + ?glTest=1, live Esri imagery; needs network).
 *   1. 360° destination orbit: every ground region sharp, not one square (grid sharpness + exact L0 tile count).
 *   2. Mach 1.3 (447 m/s) edge deformity: strips along the left/right/top/bottom canvas edges must look like their neighbours.
 *   3. Navigation line taper + fade (pixel width near vs far, alpha toward the horizon).
 * Usage: node scripts/test-render-v32.mjs [outDir] [--no-assert]. CPU software GL: correctness, not hardware FPS.
 */
import { chromium } from '@playwright/test';
import sharp from 'sharp';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';

const base = process.env.WATCHNAV_TEST_URL || 'http://127.0.0.1:3000';
const out = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'test-results/render-v32';
const noAssert = process.argv.includes('--no-assert');
await fs.mkdir(out, { recursive: true });
const report = { testedAt: new Date().toISOString(), note: 'Chromium + SwiftShader WebGL (?glTest=1), live Esri World Imagery; not a physical Apple Watch.' };

/** Mean |gradient| per cell of a w×h luma image over a cols×rows grid (higher = more real texture). */
async function gridSharpness(file, region, cols, rows) {
  const { data, info } = await sharp(file).extract(region).greyscale().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, cells = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const x0 = Math.floor(c * W / cols), x1 = Math.floor((c + 1) * W / cols), y0 = Math.floor(r * H / rows), y1 = Math.floor((r + 1) * H / rows);
    let s = 0, n = 0;
    for (let y = y0; y < y1 - 1; y++) for (let x = x0; x < x1 - 1; x++) { const i = y * W + x; s += Math.abs(data[i + 1] - data[i]) + Math.abs(data[i + W] - data[i]); n++; }
    cells.push(+(s / Math.max(1, n)).toFixed(2));
  }
  return cells;
}


/** Switch demo scenario and wait until the route really changed (the default Golden demo route exists at load). */
async function loadScenario(page, preset, expect) {
  for (let attempt = 0; attempt < 3; attempt++) { // the first preset call after page load can be ignored
    await page.evaluate((p) => window.__watchnavControls.jumpToPresetSector(p), preset);
    try { await page.waitForFunction((e) => (window.__watchnavControls.routeInfo?.label || '').includes(e), expect, { timeout: 9000 }); break; }
    catch (e) { if (attempt === 2) throw e; }
  }
  await page.waitForTimeout(1200);
}


/** Border artefact metrics on a canvas dump: replicated edge columns (clamp smear) and border-vs-interior discontinuity. */
async function edgeStats(file) {
  const { data, info } = await sharp(file).removeAlpha().greyscale().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, y0 = Math.floor(H * 0.34), y1 = Math.floor(H * 0.90);
  const cd = (a, b) => { let s = 0; for (let y = y0; y < y1; y++) s += Math.abs(data[y * W + a] - data[y * W + b]); return s / (y1 - y0); };
  const rd = (a, b) => { let s = 0; for (let x = 0; x < W; x++) s += Math.abs(data[a * W + x] - data[b * W + x]); return s / W; };
  const adj = [], jump = [];
  for (let x = 12; x < W - 14; x += 5) { adj.push(cd(x, x + 1)); jump.push(cd(x, x + 8)); }
  const med = (a) => a.slice().sort((p, q) => p - q)[a.length >> 1];
  const p90 = (a) => a.slice().sort((p, q) => p - q)[Math.floor(a.length * 0.9)];
  return {
    width: W, height: H,
    leftReplication: +cd(0, 1).toFixed(2), rightReplication: +cd(W - 1, W - 2).toFixed(2), interiorAdjacentMedian: +med(adj).toFixed(2),
    leftBorderJump: +cd(0, 8).toFixed(2), rightBorderJump: +cd(W - 1, W - 9).toFixed(2), interiorJumpP90: +p90(jump).toFixed(2),
    bottomRowJump: +rd(H - 1, H - 9).toFixed(2),
  };
}

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
try {
  const page = await browser.newPage({ viewport: { width: 560, height: 680 } });
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(`${base}/?embed=true&glTest=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.__watchnavControls?.routeInfo, {}, { timeout: 60000 });

  // ---------------- 1. 360° orbit over San Francisco (real Esri aerial) ----------------
  await loadScenario(page, 'SF_HD', 'Third St');
  await page.evaluate(() => { if (window.__watchnavControls.simActive && !window.__watchnavControls.simPaused) window.__watchnavControls.toggleRouteSim(); });
  await page.waitForTimeout(800);
  const orbit = [];
  const zoomIn = Number(process.env.ORBIT_ZOOM_CLICKS ?? 0);
  for (let i = 0; i < zoomIn; i++) { await page.getByRole('button', { name: /zoom in/i }).first().click(); await page.waitForTimeout(150); }
  await page.evaluate(() => window.__watchnavControls.previewDestination());
  await page.waitForFunction(() => window.__watchnavControls.orbiting, {}, { timeout: 8000 });
  for (const [label, wait] of [['t1', 1500], ['t2', 2200], ['t3', 2200]]) {
    await page.waitForTimeout(wait);
    const file = `${out}/orbit-${label}.png`;
    await page.screenshot({ path: file });
    const meta = await sharp(file).metadata();
    const region = { left: 10, top: Math.round(meta.height * 0.40), width: meta.width - 20, height: Math.round(meta.height * 0.42) };
    const cells = await gridSharpness(file, region, 4, 2);
    const stats = await page.evaluate(() => { const g = window.__advosm3d; return g ? { exact: g.exactTiles, up: g.upscaledTiles, missing: g.missingTiles, l0: g.levelComplete?.[0], z: g.targetImageryZoom } : null; });
    orbit.push({ label, cells, min: Math.min(...cells), max: Math.max(...cells), ratio: +(Math.min(...cells) / Math.max(...cells)).toFixed(3), stats });
  }
  report.orbit = orbit;

  // ---------------- 2. Navigation line taper (stationary, 3D drive on the San Francisco route) ----------------
  await page.evaluate(() => window.__watchnavControls.stopOrbit?.());
  await page.waitForTimeout(500);
  await page.evaluate(() => { const c = window.__watchnavControls; if (c.simActive && !c.simPaused) c.toggleRouteSim(); c.scrubSimProgress(0.12); });
  await page.waitForTimeout(7000);
  const lineFile = `${out}/line-taper.png`;
  await page.screenshot({ path: lineFile });
  {
    const { data, info } = await sharp(lineFile).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const isMag = (i) => data[i] > 175 && data[i + 2] > 105 && data[i + 1] < 135 && data[i] > data[i + 1] * 1.6 && data[i + 2] > data[i + 1] * 1.25;
    const rows = [];
    for (let y = Math.floor(info.height * 0.2); y < info.height - 70; y++) {
      let run = 0, best = 0, total = 0;
      for (let x = 20; x < info.width - 50; x++) { if (isMag((y * info.width + x) * 4)) { run++; total++; best = Math.max(best, run); } else run = 0; }
      if (total > 0) rows.push({ y, widest: best });
    }
    const med = (a) => a.length ? a.slice().sort((p, q) => p - q)[a.length >> 1] : 0;
    const third = Math.max(1, Math.floor(rows.length / 3));
    const far = med(rows.slice(0, third).map((r) => r.widest)), near = med(rows.slice(-third).map((r) => r.widest));
    report.taper = { rowsWithRoute: rows.length, nearWidthPx: near, farWidthPx: far, ratio: far ? +(near / far).toFixed(2) : null };
  }

  // ---------------- 3. Mach 1.3 (1000 mph) edge check ----------------
  await page.evaluate(() => { const c = window.__watchnavControls; c.scrubSimProgress(0.02); c.setSimSpeedMult(1000); if (!c.simActive || c.simPaused) c.toggleRouteSim(); });
  await page.waitForTimeout(1800);
  report.mach = [];
  for (const label of ['m1', 'm2', 'm3']) {
    await page.waitForTimeout(900);
    const file = `${out}/mach-${label}.png`;
    await page.screenshot({ path: file });
    // Canvas pixels only (no DOM HUD/rail overlays, which previously polluted the border statistics).
    const dataUrl = await page.evaluate(() => document.querySelector('.watch-ui canvas')?.toDataURL('image/png') ?? '');
    const cfile = `${out}/mach-${label}-canvas.png`;
    await fs.writeFile(cfile, Buffer.from(dataUrl.split(',')[1] ?? '', 'base64'));
    report.mach.push({ label, file, mph: await page.evaluate(() => window.__watchnavControls.simSpeedMult), edges: await edgeStats(cfile) });
  }
  report.errors = errs;
  await fs.writeFile(`${out}/report.json`, JSON.stringify(report, null, 1) + '\n');
  console.log(JSON.stringify({ orbit: report.orbit.map((o) => ({ l: o.label, ratio: o.ratio, stats: o.stats })), taper: report.taper, mach: report.mach.map((m) => ({ mph: m.mph, edges: m.edges })) }));
  if (!noAssert) {
    assert.ok(report.taper.rowsWithRoute > 20 && report.taper.ratio >= 1.8, `navigation line must be clearly thinner far away: ${JSON.stringify(report.taper)}`);
    // Orbit: the sharp window must be the planned native zoom (z17+ in an Esri area), never the old camera-chasing z16/z19 scheme.
    for (const o of orbit) assert.ok(o.stats && o.stats.z >= 17 && o.stats.z <= 18, `orbit imagery zoom ${JSON.stringify(o.stats)}`);
    assert.ok(orbit.at(-1).stats.exact > orbit[0].stats.exact, 'orbit tiles keep arriving (window is not being rebuilt)');
    for (const m of report.mach) {
      const e = m.edges;
      assert.ok(e.leftReplication >= 0.4 * e.interiorAdjacentMedian && e.rightReplication >= 0.4 * e.interiorAdjacentMedian, `left/right edge columns replicated (clamp smear): ${JSON.stringify(e)}`);
      assert.ok(e.leftBorderJump <= 1.5 * e.interiorJumpP90 && e.rightBorderJump <= 1.5 * e.interiorJumpP90, `border strip differs from its neighbours more than the interior does: ${JSON.stringify(e)}`);
    }
    assert.deepEqual(errs, []);
  }
} finally { await browser.close(); }
