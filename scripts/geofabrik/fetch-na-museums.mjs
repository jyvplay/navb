#!/usr/bin/env node
/**
 * Bounded OSM North America museum/art-gallery directory. This is an auditable snapshot of
 * mapped museum features with mapper-entered address tags, not a census and not a road graph.
 * Each tile must have an Overpass count sentinel matching the returned feature count. On failure
 * the current published pack is left untouched. The source JSON is retained for deterministic rebuild.
 *
 *   node scripts/geofabrik/fetch-na-museums.mjs [--retained]
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const root = 'data/civic';
fs.mkdirSync(`${root}/museum-tiles`, { recursive: true });
fs.mkdirSync('public/places', { recursive: true });
const tiles = [
  { id:'mx-caribbean', bbox:[14,-118.5,24,-65] },
  { id:'na-sw', bbox:[24,-125.5,38,-100] },
  { id:'na-tx-ok', bbox:[24,-100,38,-92] },
  { id:'na-se-west', bbox:[24,-92,38,-84] },
  { id:'na-se-east', bbox:[24,-84,38,-65] },
  { id:'na-nw', bbox:[38,-125.5,55,-100] },
  { id:'na-nc', bbox:[38,-100,55,-84] },
  { id:'na-ne-west', bbox:[38,-84,55,-75] },
  { id:'na-ne-east', bbox:[38,-75,55,-52] },
  { id:'ak-ca-north', bbox:[55,-172,72,-52] },
  { id:'hawaii', bbox:[18.8,-160.5,22.4,-154.5] },
];
const endpoints = ['https://maps.mail.ru/osm/tools/overpass/api/interpreter','https://overpass-api.de/api/interpreter'];
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const normalize = x => typeof x === 'string' ? x.replace(/[\r\n\t]+/g,' ').trim() : '';
const kindOf = t => {
  if (t.tourism === 'gallery') return 'art';
  const raw = `${t.museum || ''};${t['museum:type'] || ''};${t.subject || ''}`.toLowerCase();
  if (/\bart\b|art[_ -]?museum|gallery/.test(raw)) return 'art';
  if (/\bhistory\b|historical/.test(raw)) return 'history';
  if (/\bscience\b|technology|natural[_ -]?history/.test(raw)) return 'science';
  return 'museum';
};

let features = [];
let sourceReceipt;
const cachedOnly = process.argv.includes('--cached-only');
if (process.argv.includes('--retained')) {
  const src = zlib.gunzipSync(fs.readFileSync(`${root}/na-museums.source.json.gz`));
  sourceReceipt = JSON.parse(fs.readFileSync(`${root}/na-museums-receipt.json`,'utf8'));
  assert.equal(sha(src), sourceReceipt.sha256, 'retained museum snapshot SHA mismatch');
  features = JSON.parse(src.toString()).elements;
} else {
  const seen = new Map(); const tileReceipts = []; const missingTiles = []; let sourceDataAt = null;
  for (const tile of tiles) {
    const cachePath = `${root}/museum-tiles/${tile.id}.json.gz`;
    let cached = null;
    try { cached = JSON.parse(zlib.gunzipSync(fs.readFileSync(cachePath)).toString()); } catch { /* fetch below */ }
    if (!cached && cachedOnly) {
      missingTiles.push(tile.id);
      console.warn(`${tile.id}: not queried in cached-only mode; excluded from this explicitly partial pack`);
      continue;
    }
    if (!cached) {
      const q = `[out:json][timeout:45];(nwr["tourism"="museum"](${tile.bbox.join(',')});nwr["amenity"="museum"](${tile.bbox.join(',')});nwr["tourism"="gallery"](${tile.bbox.join(',')});nwr["museum"~"^(art|history|science)$",i](${tile.bbox.join(',')}););out center meta;out count;`;
      for (let attempt=0; attempt<3 && !cached; attempt++) {
        for (const endpoint of endpoints) {
          try {
            const response = await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded','Accept':'application/json','User-Agent':'WatchNavStudio/26 (bounded NA museum index)'},body:new URLSearchParams({data:q}),signal:AbortSignal.timeout(70000)});
            if (!response.ok || !response.body) throw Error(`HTTP ${response.status}`);
            const chunks=[]; let bytes=0;
            for await (const chunk of response.body) { bytes+=chunk.length; if(bytes>24*1048576) throw Error('tile response exceeds 24 MiB cap'); chunks.push(chunk); }
            const text=Buffer.concat(chunks).toString('utf8'); const doc=JSON.parse(text);
            if(doc.remark || !Array.isArray(doc.elements)) throw Error(doc.remark || 'incomplete response');
            const rows=doc.elements.filter(e=>['node','way','relation'].includes(e.type));
            const sentinel=doc.elements.find(e=>e.type==='count');
            assert.equal(rows.length,Number(sentinel?.tags?.total),`Overpass count mismatch: ${tile.id}`);
            cached=doc; fs.writeFileSync(cachePath,zlib.gzipSync(Buffer.from(text),{level:9}));
            if(doc.osm3s?.timestamp_osm_base) sourceDataAt=doc.osm3s.timestamp_osm_base;
            tileReceipts.push({tile:tile.id,bbox:tile.bbox,endpoint:new URL(endpoint).host,records:rows.length,bytes});
            console.log(`${tile.id}: ${rows.length} complete mapped museum/gallery features`);
            break;
          } catch (e) { console.warn(`${tile.id} ${new URL(endpoint).host} attempt ${attempt+1}: ${e.message}`); }
        }
        if(!cached) await new Promise(r=>setTimeout(r,2500));
      }
      if(!cached) {
        if (!process.argv.includes('--allow-partial')) throw Error(`Could not verify tile ${tile.id}; no new pack published.`);
        missingTiles.push(tile.id);
        console.warn(`${tile.id}: no verified response; excluded from the explicitly partial pack`);
        continue;
      }
      await new Promise(r=>setTimeout(r,900));
    } else {
      const rows=cached.elements.filter(e=>['node','way','relation'].includes(e.type));
      const sentinel=cached.elements.find(e=>e.type==='count');
      assert.equal(rows.length,Number(sentinel?.tags?.total),`cached count mismatch: ${tile.id}`);
      if(cached.osm3s?.timestamp_osm_base) sourceDataAt=cached.osm3s.timestamp_osm_base;
      tileReceipts.push({tile:tile.id,bbox:tile.bbox,endpoint:'cached-verified-tile',records:rows.length,bytes:fs.statSync(cachePath).size});
      console.log(`${tile.id}: ${rows.length} cached count-verified features`);
    }
    for(const f of cached.elements.filter(e=>['node','way','relation'].includes(e.type))) seen.set(`${f.type}/${f.id}`,f);
  }
  features=[...seen.values()];
  const coverage={retrievedTiles:tileReceipts.map(t=>t.tile),missingTiles,totalTiles:tiles.length,complete:missingTiles.length===0};
  const rawSource=Buffer.from(JSON.stringify({generatedAt:new Date().toISOString(),coverage,elements:features}));
  sourceReceipt={retrievedAt:new Date().toISOString(),sourceDataAt,sha256:sha(rawSource),bytes:rawSource.length,tiles:tileReceipts,coverage};
  fs.writeFileSync(`${root}/na-museums.source.json.gz`,zlib.gzipSync(rawSource,{level:9}));
  fs.writeFileSync(`${root}/na-museums-receipt.json`,JSON.stringify(sourceReceipt,null,2)+'\n');
}

const type=['node','way','relation']; const strings=['']; const dict=new Map([['',0]]);
const intern=v=>{const s=normalize(v);if(!dict.has(s)){dict.set(s,strings.length);strings.push(s);}return dict.get(s);};
const rows=[], canonical=[], seenIds=new Set(), counts={art:0,history:0,science:0,museum:0}; let addressCount=0, numberStreet=0;
const extent=[90,180,-90,-180];
features.sort((a,b)=>type.indexOf(a.type)-type.indexOf(b.type)||a.id-b.id);
for(const f of features){
  if(!type.includes(f.type))continue;
  const t=f.tags||{}; if(t.tourism!=='museum'&&t.amenity!=='museum'&&t.tourism!=='gallery'&&!t.museum)continue;
  const pt=f.type==='node'?f:f.center;
  if(!pt||!Number.isFinite(pt.lat)||Math.abs(pt.lat)>90||!Number.isFinite(pt.lon)||Math.abs(pt.lon)>180)continue;
  const id=`${f.type}/${f.id}`; assert.ok(Number.isSafeInteger(f.id)&&f.id>0&&!seenIds.has(id)); seenIds.add(id);
  const kind=kindOf(t); counts[kind]++;
  const attrs=[normalize(t.name),normalize(t['addr:housenumber']),normalize(t['addr:street']),normalize(t['addr:city']),normalize(t['addr:postcode']),normalize(t['addr:full']),normalize(t.opening_hours),normalize(f.timestamp)];
  if(attrs[1]&&attrs[2])numberStreet++; if((attrs[1]&&attrs[2])||attrs[5])addressCount++;
  rows.push([type.indexOf(f.type),f.id,pt.lat,pt.lon,intern(kind),...attrs.map(intern)]);
  canonical.push([f.type,f.id,pt.lat,pt.lon,kind,...attrs]);
  extent[0]=Math.min(extent[0],pt.lat);extent[1]=Math.min(extent[1],pt.lon);extent[2]=Math.max(extent[2],pt.lat);extent[3]=Math.max(extent[3],pt.lon);
}
assert.ok(rows.length>0,'No verified museum features; existing pack not touched.');
const raw=Buffer.from(JSON.stringify({format:'WNC1',strings,rows}));
let packed=zlib.deflateRawSync(raw,{level:9}),before=packed.length;
const z=spawnSync('python3',['scripts/compact-zopfli.py'],{input:packed,maxBuffer:24*1048576,timeout:45000});
if(z.status===0&&z.stdout.length&&z.stdout.length<packed.length&&zlib.inflateRawSync(z.stdout).equals(raw))packed=z.stdout;
assert.deepEqual(zlib.inflateRawSync(packed),raw);
const round=JSON.parse(zlib.inflateRawSync(packed).toString());
assert.deepEqual(round.rows.map(r=>[type[r[0]],...r.slice(1,4),...r.slice(4).map(i=>round.strings[i])]),canonical);
const hash=sha(packed), webPath=`/places/na-museums.${hash.slice(0,12)}.bin`;
const final=`public${webPath}`; fs.writeFileSync(final,packed);
const indexPath='public/places/index.json',index=JSON.parse(fs.readFileSync(indexPath,'utf8'));
if(index.museums?.path&&index.museums.path!==webPath)fs.rmSync('public'+index.museums.path,{force:true});
const manifest={id:'na-museums',path:webPath,sha256:hash,bytes:packed.length,rawBytes:raw.length,records:rows.length,withTaggedAddress:addressCount,numberAndStreet:numberStreet,counts,source:'OpenStreetMap mapped tourism=museum / amenity=museum / tourism=gallery / museum=art|history|science (ODbL)',sourceSha256:sourceReceipt.sha256,retrievedAt:sourceReceipt.retrievedAt,sourceDataAt:sourceReceipt.sourceDataAt,bbox:extent,completenessPercent:null,note:'Deduplicated US+Canada+Mexico/Alaska/Hawaii museum/gallery features returned from complete bounded Overpass tiles. Address values are mapper-entered tags only. This is an OSM snapshot, not all real-world museums; missing addresses and classifications remain unknown.'};
manifest.coverage=sourceReceipt.coverage ?? {retrievedTiles:(sourceReceipt.tiles??[]).map(t=>t.tile),missingTiles:[],totalTiles:tiles.length,complete:(sourceReceipt.tiles??[]).length===tiles.length};
manifest.note += ` Tile coverage: ${manifest.coverage.retrievedTiles.length}/${manifest.coverage.totalTiles}; complete count-sentinel set: ${manifest.coverage.complete}. This bounded extract is not a completeness percentage.`;
index.museums=manifest;fs.writeFileSync(indexPath+'.tmp',JSON.stringify(index,null,2)+'\n');fs.renameSync(indexPath+'.tmp',indexPath);
fs.writeFileSync('docs/museums-receipt.json',JSON.stringify({...manifest,compression:{before,after:packed.length,saved:before-packed.length,roundTrip:'exact IDs, coordinates, categories and address fields'}},null,2)+'\n');
console.log(JSON.stringify(manifest,null,2));
