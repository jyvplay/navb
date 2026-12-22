#!/usr/bin/env node
/** Reproducible, bounded US OSM townhall extract. Never a municipal completeness claim.
 * --retained converts the last raw snapshot without a new network call.
 * Atomic content-addressed WNC1 publication keeps relation IDs and addr:full intact.
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
const dir = 'data/civic'; fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync('public/places', { recursive: true });
const query = '[out:json][timeout:90];area["ISO3166-1"="US"]["admin_level"="2"]->.us;nwr["amenity"="townhall"](area.us)->.h;.h out center meta;.h out count;';
const endpoints = ['https://overpass.private.coffee/api/interpreter','https://overpass-api.de/api/interpreter','https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
let doc, receipt, sourceBytes;
if (process.argv.includes('--retained')) {
  sourceBytes = zlib.gunzipSync(fs.readFileSync(`${dir}/us-townhalls.source.json.gz`));
  doc = JSON.parse(sourceBytes); receipt = JSON.parse(fs.readFileSync(`${dir}/source-receipt.json`));
  assert.equal(sha(sourceBytes), receipt.sha256);
} else {
  for (const endpoint of endpoints) {
    try {
      const r = await fetch(endpoint, { method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded','User-Agent':'WatchNavStudio/26 (bounded US townhall inventory)'}, body:new URLSearchParams({data:query}), signal:AbortSignal.timeout(110000) });
      if (!r.ok || !r.body) throw Error(`HTTP ${r.status}`);
      const chunks=[];let size=0;
      for await (const c of r.body) { size+=c.length; if(size>24*1048576) throw Error('Source exceeds 24 MiB cap'); chunks.push(c); }
      sourceBytes=Buffer.concat(chunks);doc=JSON.parse(sourceBytes);
      if (doc.remark || !Array.isArray(doc.elements)) throw Error(doc.remark || 'Incomplete response');
      const count=doc.elements.find(e=>e.type==='count');
      assert.equal(doc.elements.filter(e=>['node','way','relation'].includes(e.type)).length,Number(count?.tags?.total),'Count sentinel required; partial responses rejected');
      receipt={endpoint,query,retrievedAt:new Date().toISOString(),sourceDataAt:doc.osm3s?.timestamp_osm_base??null,sha256:sha(sourceBytes),bytes:size};
      fs.writeFileSync(`${dir}/us-townhalls.source.json.gz`,zlib.gzipSync(sourceBytes,{level:9}));
      fs.writeFileSync(`${dir}/source-receipt.json`,JSON.stringify(receipt,null,2));
      break;
    } catch(e){console.error(String(e.message));doc=null;}
  }
  if(!doc)throw Error('No complete US townhall source returned; existing publication untouched');
}
const types=['node','way','relation'],strings=[''],dictionary=new Map([['',0]]),rows=[],canonical=[],identities=new Set();
const intern=s=>{s=typeof s==='string'?s:'';if(!dictionary.has(s)){dictionary.set(s,strings.length);strings.push(s);}return dictionary.get(s);};
let numberAndStreet=0,tagged=0;
const bbox=[90,180,-90,-180];
for(const e of doc.elements){
 if(!types.includes(e.type))continue;
 const pt=e.type==='node'?e:e.center,t=e.tags;
 assert.ok(t?.amenity==='townhall'&&pt&&Number.isFinite(pt.lat)&&Math.abs(pt.lat)<=90&&Number.isFinite(pt.lon)&&Math.abs(pt.lon)<=180,'Missing point/center');
 assert.ok(Number.isSafeInteger(e.id)&&e.id>0);const key=`${e.type}/${e.id}`;assert.ok(!identities.has(key));identities.add(key);
 const attrs=[t.name,t['addr:housenumber'],t['addr:street'],t['addr:city'],t['addr:postcode'],t['addr:full'],t.opening_hours,e.timestamp].map(s=>typeof s==='string'?s:'');
 if(attrs[1]&&attrs[2])numberAndStreet++;if(attrs[1]&&attrs[2]||attrs[5])tagged++;
 rows.push([types.indexOf(e.type),e.id,pt.lat,pt.lon,...attrs.map(intern)]);canonical.push([e.type,e.id,pt.lat,pt.lon,...attrs]);
 bbox[0]=Math.min(bbox[0],pt.lat);bbox[1]=Math.min(bbox[1],pt.lon);bbox[2]=Math.max(bbox[2],pt.lat);bbox[3]=Math.max(bbox[3],pt.lon);
}
assert.ok(rows.length>0);
const raw=Buffer.from(JSON.stringify({format:'WNC1',strings,rows}));
let packed=zlib.deflateRawSync(raw,{level:9});const before=packed.length;
const z=spawnSync('python3',['scripts/compact-zopfli.py'],{input:packed,maxBuffer:32*1048576,timeout:45000});
if(z.status===0&&z.stdout.length<packed.length&&zlib.inflateRawSync(z.stdout).equals(raw))packed=z.stdout;
assert.deepEqual(zlib.inflateRawSync(packed),raw);
const round=JSON.parse(zlib.inflateRawSync(packed));assert.deepEqual(round.rows.map(r=>[types[r[0]],...r.slice(1,4),...r.slice(4).map(i=>round.strings[i])]),canonical);
const hash=sha(packed),path=`/places/us-cityhalls.${hash.slice(0,12)}.bin`;
const manifest={id:'us-cityhalls',path,sha256:hash,bytes:packed.length,rawBytes:raw.length,records:rows.length,withTaggedAddress:tagged,numberAndStreet,source:'OpenStreetMap amenity=townhall in US administrative area (ODbL)',sourceSha256:receipt.sha256,retrievedAt:receipt.retrievedAt,sourceDataAt:receipt.sourceDataAt,bbox,completenessPercent:null,note:'Mapped administrative/community halls, not a verified census of every US city hall. Missing address tags remain unknown. Area centers are not verified entrances. No continental address or road coverage is implied.'};
fs.writeFileSync('public'+path,packed);fs.writeFileSync('public/places/index.json.tmp',JSON.stringify({...JSON.parse(fs.readFileSync('public/places/index.json','utf8')),version:1,cityhalls:manifest},null,2));fs.renameSync('public/places/index.json.tmp','public/places/index.json');
// Remove the former POI-only entry from the road graph catalogue. It could never be routed.
const ri='public/routing/index.json',routing=JSON.parse(fs.readFileSync(ri));routing.regions=routing.regions.filter(r=>r.id!=='us-cityhalls');fs.writeFileSync(ri+'.tmp',JSON.stringify(routing));fs.renameSync(ri+'.tmp',ri);
fs.writeFileSync('docs/civic-receipt.json',JSON.stringify({...manifest,types:Object.fromEntries(types.map((t,i)=>[t,rows.filter(r=>r[0]===i).length])),compression:{before,after:packed.length,saved:before-packed.length,decodedSha256:sha(raw),roundTrip:'exact fields, types, identities and coordinates'}},null,2));
console.log(JSON.stringify(manifest));
