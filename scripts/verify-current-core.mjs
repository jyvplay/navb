#!/usr/bin/env node
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
const scripts=['test-directed-road-policy.ts','test-streaming-addresses.ts','test-bin-persistence.ts','test-lane-cohesion.ts','test-route-integrity.ts','test-na-route-policies.ts','test-lab-nav-hud.ts','test-restored-navigation-modules.ts','test-start-tolerance.ts','test-glide-evidence.ts','test-hydroplaning.ts','test-radar-safety.ts','test-release-watch.ts'];
const results=[];
for(const name of scripts){const start=Date.now();const r=spawnSync(process.execPath,['--import','tsx','scripts/'+name],{encoding:'utf8',timeout:120000,maxBuffer:8*1048576});const out=(r.stdout||'')+(r.stderr||'');const item={script:name,passed:r.status===0,exit:r.status,seconds:+((Date.now()-start)/1000).toFixed(2),output:out.slice(-7000)};results.push(item);console.log(`${item.passed?'PASS':'FAIL'} ${name} (${item.seconds}s)`);if(!item.passed)console.log(out.slice(-1800));}
const result={testedAt:new Date().toISOString(),passed:results.every(r=>r.passed),suites:results.length,passedSuites:results.filter(r=>r.passed).length,results,note:'Named current software regression suites, not a device, road-safety, or all-feature certification.'};
fs.writeFileSync('test-results/current-core.json',JSON.stringify(result,null,2)+'\n');if(!result.passed)process.exitCode=1;
