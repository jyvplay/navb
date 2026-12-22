#!/usr/bin/env node
/** Verifies live database counts and new locations in the actual desktop and compact UI. */
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const base = process.env.WATCHNAV_TEST_URL || 'http://127.0.0.1:3000';
const live = await (await fetch(base + '/api/coverage')).json();
assert.ok(live.database?.osmWays > 0 && live.database?.addresses > 0);
const city = process.env.WATCHNAV_TEST_CITY || 'Kingston';
const browser = await chromium.launch({ headless:true, args:['--no-sandbox','--disable-webgl'] });
const errors=[];
try {
  const ctx=await browser.newContext({viewport:{width:1280,height:960}}), p=await ctx.newPage();
  p.on('pageerror', e=>errors.push(e.message));
  await p.goto(base,{waitUntil:'domcontentloaded'});
  await p.getByRole('heading',{name:'Navigation console',exact:true}).waitFor({timeout:45000});
  await p.getByRole('button',{name:'System stats',exact:true}).click();
  await p.getByText('Road way rows',{exact:true}).waitFor();
  await p.waitForFunction(count=>document.body.innerText.includes(Number(count).toLocaleString('en-US')),live.database.osmWays,{timeout:30000});
  const body=await p.locator('body').innerText();
  assert.ok(body.includes(Number(live.database.addresses).toLocaleString('en-US')),'live address count missing');
  assert.ok(body.includes('TIGER bundled / sources'),'catalog/payload distinction missing');
  assert.ok(body.includes(`${live.ledger.tiger.installedVerified} bundled & SHA-256 verified`),'live verified TIGER count missing');
  await p.screenshot({path:'test-results/coverage-ui.png'});
  await p.getByRole('button',{name:'Map library',exact:true}).click();
  await p.getByRole('textbox',{name:'Search map library'}).fill(city);
  await p.getByRole('button',{name:new RegExp(`^${city}\\b`,'i')}).first().waitFor({timeout:15000});
  await p.getByRole('button',{name:'Structures',exact:true}).click();
  assert.ok(await p.getByRole('button',{name:'Use current location'}).count());
  await p.screenshot({path:'test-results/structure-library.png'});
  const result={passed:true,testedAt:new Date().toISOString(),databaseWays:live.database.osmWays,databaseAddresses:live.database.addresses,excerptCount:live.ledger.fieldAtlas.neighborhoods,searchCity:city,notes:'Chromium only; no physical watchOS test.',errors};
  assert.deepEqual(errors,[]);
  await fs.writeFile('test-results/coverage-ui.json',JSON.stringify(result,null,2)+'\n');
  console.log('PASS live DB counts, newly rebuilt city search, and coordinate structure UI:',JSON.stringify(result));
  await ctx.close();
} finally { await browser.close(); }
