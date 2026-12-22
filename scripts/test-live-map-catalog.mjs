#!/usr/bin/env node
/** Every published count is compared to the same kind of file—not all graphs called states. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const hosted=new Set(read('public/hosted-assets.json').paths);
const routing=read('public/routing/index.json'),tiger=read('public/tiger/index.json'),coverage=read('public/coverage.json'),master=read('public/master-map.json');
function verify(file,bytes,hash){const p=path.join('public',file.replace(/^\//,''));if(!fs.existsSync(p))return false;const b=fs.readFileSync(p);return b.length===bytes&&crypto.createHash('sha256').update(b).digest('hex')===hash;}
const graphs=routing.regions.filter(r=>r.scope!=='neighborhood'&&r.installed===true);
for(const r of graphs){assert.ok(verify('/routing/'+r.file,r.bytes,r.sha256),r.id);assert.ok(hosted.has('/routing/'+r.file),`Missing hosted graph ${r.id}`);}
const fullUs=graphs.filter(r=>r.scope==='state'&&r.country==='US');
const backs=graphs.filter(r=>r.scope==='backbone');
const local=graphs.filter(r=>r.scope==='subregion');
const counties=tiger.counties.filter(r=>r.installed===true&&/^\d{5}$/.test(r.fips));
for(const r of counties){assert.ok(verify(r.file,r.bytes,r.sha256),r.fips);assert.ok(hosted.has(r.file),r.fips);}
assert.equal(coverage.geofabrikSummary.installedStatePacks,fullUs.length);
assert.equal(coverage.backbone.regions,backs.length);
assert.equal(coverage.geofabrikSummary.verifiedSubregions.length,local.length);
assert.equal(coverage.tiger.installedVerified,counties.length);
assert.equal(master.totals.geofabrikGraphs,graphs.length);
assert.equal(master.totals.tigerChunks,counties.length);
assert.equal(master.tiers[0].partitions,routing.regions.filter(r=>r.installed).length);
const civic=read('public/places/index.json').cityhalls;
assert.ok(verify(civic.path,civic.bytes,civic.sha256));assert.ok(hosted.has(civic.path));
assert.equal(coverage.civic.records,civic.records);assert.equal(coverage.civic.bytes,civic.bytes);
assert.equal(routing.regions.some(r=>r.id===civic.id),false,'POI index must not count as a road graph');
const ui=fs.readFileSync('src/reference/components/FieldLibrary.tsx','utf8');
assert.ok(ui.includes('civicManifest')&&ui.includes("'Places'"));
assert.ok(ui.includes('s.installed && available.has(`/routing/${s.file}`)'));
assert.ok(ui.includes('currentReceipt')&&ui.includes('window.confirm'));
console.log(`PASS catalog: ${graphs.length} disk graphs (${fullUs.length} full US regions, ${backs.length} backbones, ${local.length} bounded cells), ${counties.length} counties, ${civic.records} civic POIs; UI/master/inventory agree.`);
