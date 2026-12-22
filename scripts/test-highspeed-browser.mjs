#!/usr/bin/env node
/** Session 9: compact watch view (410×502) at 1,000 mph demo in Chromium. Measures rAF frame rate and long tasks
 *  (>50 ms) over 10 s and saves a screenshot. Software rendering in headless Chromium: NOT watch GPU numbers. */
import { chromium } from '@playwright/test';
import fs from 'node:fs';
const base = process.env.WATCHNAV_TEST_URL || 'http://127.0.0.1:3000';
const b = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
const p = await (await b.newContext({ viewport: { width: 410, height: 502 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true })).newPage();
const errors = []; p.on('pageerror', e => errors.push(e.message));
await p.goto(base + '/?embed=true', { waitUntil: 'domcontentloaded' });
await p.waitForFunction(() => !!window.__watchnavControls, {}, { timeout: 60000 });
await p.getByRole('button', { name: /demo/i }).first().click();
await p.waitForTimeout(3000);
await p.evaluate(() => window.__watchnavControls.setSimSpeedMult(1000));
await p.waitForTimeout(6000); // reach speed; near-flat zone ramp completes
const m = await p.evaluate(() => new Promise(res => {
  const long = []; const po = new PerformanceObserver(l => { for (const e of l.getEntries()) long.push(Math.round(e.duration)); });
  try { po.observe({ type: 'longtask', buffered: false }); } catch {}
  let frames = 0, worst = 0, last = performance.now(); const t0 = last;
  const tick = (t) => { frames++; worst = Math.max(worst, t - last); last = t; if (t - t0 < 10000) requestAnimationFrame(tick); else { po.disconnect(); res({ fps: +(frames / ((t - t0) / 1000)).toFixed(1), worstFrameMs: Math.round(worst), longTasks: long.length, longTaskMsTotal: long.reduce((a, b) => a + b, 0), longTaskMax: Math.max(0, ...long) }); } };
  requestAnimationFrame(tick);
}));
const hud = (await p.locator('body').innerText()).match(/MPH\s*([\d,]+)/)?.[1] || null;
await p.screenshot({ path: 'test-results/highspeed-1000mph.png' });
const out = { measuredAt: new Date().toISOString(), viewport: '410x502 @2x', hudMph: hud, ...m, pageErrors: errors.slice(0, 5), note: 'Headless desktop Chromium (software rendering). Not representative of Apple Watch GPU timing.' };
fs.writeFileSync('test-results/highspeed-browser.json', JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify(out)); await b.close();
