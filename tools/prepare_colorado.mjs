// Build a small Golden + west Denver local graph, independently of the state highway graph.
// The source is a full MD5-checked Geofabrik PBF; every kept geometry retains original OSM IDs.
import fs from 'node:fs';import {spawnSync} from 'node:child_process';import {withIndexLock} from '../scripts/lib/index-lock.mjs';
const pbf='data/geofabrik/colorado.osm.pbf',id='golden-front-range-local';
if(!fs.existsSync(pbf))throw Error('First run node scripts/geofabrik/fetch.mjs colorado');
const clip='39.68,-105.29,39.82,-105.12';
const run=(script,args,env={})=>{const r=spawnSync(process.execPath,[script,...args],{stdio:'inherit',env:{...process.env,...env}});if(r.status!==0)throw Error(script+' failed');};
run('scripts/geofabrik/extract.mjs',[pbf,'data/geofabrik/'+id],{WATCHNAV_CLIP:clip});
run('scripts/geofabrik/build-graph.mjs',[id]);run('scripts/geofabrik/build-address-pack.mjs',[id]);run('scripts/geofabrik/build-poi-pack.mjs',[id]);
withIndexLock('public/routing/index.json',idx=>{const r=idx.regions.find(r=>r.id===id);if(!r)throw Error('Missing graph');Object.assign(r,{scope:'subregion',tier:'metro-local',parentRegion:'colorado',country:'US',regionName:'Golden foothills, Colorado',clipBounds:clip.split(',').map(Number),sourceUrl:'https://download.geofabrik.de/north-america/us/colorado.html',sourceNote:'Whole OSM ways touching the Golden-area clip. No claim of complete turn-law, access or address coverage.'})});
console.log('Golden local graph and mapped addresses ready.');
