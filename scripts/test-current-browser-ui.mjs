#!/usr/bin/env node
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
const base=process.env.TEST_BASE_URL||'http://127.0.0.1:3000';
const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
const context=await browser.newContext({viewport:{width:1360,height:940},locale:'en-US'});
const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
const result={testedAt:new Date().toISOString(),passed:false,checks:0,errors};
try {
 await page.goto(base,{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>!!navigator.serviceWorker.controller,{},{timeout:90000});result.checks++;
 await page.getByRole('button',{name:'Map library',exact:true}).click();
 const lib=page.getByRole('region',{name:'Offline map library'});
 await expect(lib).toBeVisible({timeout:30000});
 await lib.locator('.atlas-tabs').getByRole('button',{name:'Watch cells',exact:true}).click();
 await lib.getByRole('textbox',{name:'Search map library',exact:true}).fill('mexico');
 await expect(lib.locator('.atlas-row').first()).toBeVisible();
 assert.ok(await lib.locator('.atlas-row').count()>0);result.checks++;
 await lib.locator('.atlas-row').first().getByRole('button',{name:/^Select /}).click();
 await lib.getByRole('button',{name:'Save selected cells',exact:true}).click();
 await expect(lib.locator('.atlas-message')).toContainText('saved and verified',{timeout:45000});result.checks++;
 await lib.locator('.atlas-tabs').getByRole('button',{name:'Addresses',exact:true}).click();
 await lib.getByRole('textbox',{name:'Search map library',exact:true}).fill('new brunswick');
 await expect(lib.locator('.atlas-row').first()).toContainText('exact OSM tagged address nodes');
 await lib.locator('.atlas-row').first().getByRole('button',{name:/^Save /}).click();
 await expect(lib.locator('.atlas-message')).toContainText('verified',{timeout:45000});result.checks++;
 await lib.locator('.atlas-tabs').getByRole('button',{name:'Saved',exact:true}).click();
 await lib.getByRole('textbox',{name:'Search map library',exact:true}).fill('');
 await lib.getByRole('button',{name:'Verify saved files',exact:true}).click();
 await expect(lib.locator('.atlas-message')).toContainText('0 missing or corrupt',{timeout:45000});result.checks++;
 const response=await context.request.get(base+'/network-status.json');const network=await response.json();
 await lib.locator('[data-network-status]>summary').click();
 await expect(lib.locator('[data-network-status]')).toContainText(network.counts.countyFiles.toLocaleString('en-US').replace(/,/g,''));
 await page.screenshot({path:'test-results/current-map-library.png',fullPage:false});
 await page.getByRole('button',{name:'System stats',exact:true}).click();
 const statsNetwork=page.locator('[data-network-status]:visible').last();
 await expect(statsNetwork).toBeVisible();
 if(!await statsNetwork.evaluate(el=>el.open))await statsNetwork.locator(':scope > summary').click();
 await expect(statsNetwork).toContainText(network.database.roadWayIds.toLocaleString('en-US'));
 await page.screenshot({path:'test-results/current-system-stats.png'});
 result.checks++;result.network=network.counts;result.database=network.database;
 assert.deepEqual(errors,[]);result.passed=true;
} catch(e){result.error=String(e);process.exitCode=1;await page.screenshot({path:'test-results/current-ui-error.png'}).catch(()=>{});}
finally {await browser.close();fs.writeFileSync('test-results/current-browser-ui.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result,null,2));}
