#!/usr/bin/env node
/**
 * Bounded, complete-response OSM 24-hour pharmacy extract across North America (US + Canada + Mexico).
 * Queries non-overlapping bounding boxes with `out center meta; out count;` so partial/truncated
 * responses are rejected, preserves exact node/way/relation identities, coordinates, opening_hours,
 * edit timestamps and mapper-entered addresses (never geocoded or invented), and compresses to WNC1
 * with Zopfli + exact round-trip verification.
 *
 *   node scripts/geofabrik/fetch-na-pharmacy24.mjs [--retained]
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const dir = 'data/civic';
fs.mkdirSync(dir, { recursive: true });
fs.mkdirSync('public/places', { recursive: true });

// Non-overlapping North America tiles (bounded so Overpass completes fast without truncation)
const TILES = [
  { id: 'mx-caribbean', bbox: [14.0, -118.5, 24.0, -65.0] },
  { id: 'na-sw', bbox: [24.0, -125.5, 38.0, -100.0] },
  { id: 'na-tx-ok', bbox: [24.0, -100.0, 38.0, -92.0] },
  { id: 'na-se-west', bbox: [24.0, -92.0, 38.0, -84.0] },
  { id: 'na-se-east', bbox: [24.0, -84.0, 38.0, -65.0] },
  { id: 'na-nw', bbox: [38.0, -125.5, 55.0, -100.0] },
  { id: 'na-nc', bbox: [38.0, -100.0, 55.0, -84.0] },
  { id: 'na-ne-west', bbox: [38.0, -84.0, 55.0, -75.0] },
  { id: 'na-ne-east', bbox: [38.0, -75.0, 55.0, -52.0] },
  { id: 'ak-ca-north', bbox: [55.0, -172.0, 72.0, -52.0] },
  { id: 'hawaii', bbox: [18.8, -160.5, 22.4, -154.5] },
];
const ENDPOINTS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
];
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

let elements = [];
let receipt;
let sourceBytes;

if (process.argv.includes('--retained')) {
  sourceBytes = zlib.gunzipSync(fs.readFileSync(`${dir}/na-pharmacy24.source.json.gz`));
  const doc = JSON.parse(sourceBytes.toString('utf8'));
  receipt = JSON.parse(fs.readFileSync(`${dir}/na-pharmacy24-receipt.json`, 'utf8'));
  assert.equal(sha(sourceBytes), receipt.sha256);
  elements = doc.elements;
} else {
  const tileReceipts = [];
  const seenRaw = new Map();
  let latestOsmBase = null;
  const tileCacheDir = `${dir}/pharmacy24-tiles`;
  fs.mkdirSync(tileCacheDir, { recursive: true });
  for (const tile of TILES) {
    const cachePath = `${tileCacheDir}/${tile.id}.json.gz`;
    if (fs.existsSync(cachePath)) {
      const cached = JSON.parse(zlib.gunzipSync(fs.readFileSync(cachePath)).toString('utf8'));
      if (Array.isArray(cached.elements)) {
        const countEl = cached.elements.find(e => e.type === 'count');
        const features = cached.elements.filter(e => ['node', 'way', 'relation'].includes(e.type));
        if (features.length === Number(countEl?.tags?.total)) {
          if (cached.osm3s?.timestamp_osm_base) latestOsmBase = cached.osm3s.timestamp_osm_base;
          for (const el of features) seenRaw.set(`${el.type}/${el.id}`, el);
          tileReceipts.push({ tile: tile.id, bbox: tile.bbox, endpoint: 'cached-verified-tile', count: features.length, bytes: fs.statSync(cachePath).size });
          console.log(`${tile.id}: ${features.length} 24h pharmacies (cached verified tile)`);
          continue;
        }
      }
    }
    if (process.argv.includes('--cached-only')) continue; // Missing source tiles stay explicitly absent.
    const query = `[out:json][timeout:45];nwr["amenity"="pharmacy"]["opening_hours"~"24/7|00:00-24:00|24h",i](${tile.bbox.join(',')});out center meta;out count;`;
    let tileDoc = null;
    for (let attempt = 0; attempt < 3 && !tileDoc; attempt++) {
      for (const endpoint of ENDPOINTS) {
        try {
          const res = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              'Accept': 'application/json',
              'User-Agent': 'WatchNavStudio/26 (bounded NA 24h pharmacy index)',
            },
            body: new URLSearchParams({ data: query }),
            signal: AbortSignal.timeout(70_000),
          });
          if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
          const chunks = [];
          let size = 0;
          for await (const chunk of res.body) {
            size += chunk.length;
            if (size > 16 * 1048576) throw new Error('Source exceeds 16 MiB cap');
            chunks.push(chunk);
          }
          const rawText = Buffer.concat(chunks).toString('utf8');
          const parsed = JSON.parse(rawText);
          if (parsed.remark || !Array.isArray(parsed.elements)) throw new Error(parsed.remark || 'Incomplete response');
          const countEl = parsed.elements.find(e => e.type === 'count');
          const features = parsed.elements.filter(e => ['node', 'way', 'relation'].includes(e.type));
          assert.equal(features.length, Number(countEl?.tags?.total), `Count sentinel mismatch on ${tile.id}`);
          tileDoc = parsed;
          fs.writeFileSync(cachePath, zlib.gzipSync(Buffer.from(rawText, 'utf8'), { level: 9 }));
          if (parsed.osm3s?.timestamp_osm_base) latestOsmBase = parsed.osm3s.timestamp_osm_base;
          for (const el of features) seenRaw.set(`${el.type}/${el.id}`, el);
          tileReceipts.push({ tile: tile.id, bbox: tile.bbox, endpoint, count: features.length, bytes: size });
          console.log(`${tile.id}: ${features.length} 24h pharmacies verified via ${new URL(endpoint).host}`);
          break;
        } catch (err) {
          console.warn(`${tile.id} (${endpoint}, try ${attempt + 1}): ${String(err.message)}`);
        }
      }
      if (!tileDoc) await new Promise(r => setTimeout(r, 2500));
    }
    if (!tileDoc) throw new Error(`Failed to fetch complete 24h pharmacy tile ${tile.id}; existing publication untouched.`);
    await new Promise(r => setTimeout(r, 1200));
  }
  elements = [...seenRaw.values()];
  sourceBytes = Buffer.from(JSON.stringify({ generatedAt: new Date().toISOString(), tiles: tileReceipts, elements }), 'utf8');
  receipt = {
    retrievedAt: new Date().toISOString(),
    sourceDataAt: latestOsmBase,
    sha256: sha(sourceBytes),
    bytes: sourceBytes.length,
    tiles: tileReceipts,
    coverage: { totalTiles: TILES.length, retrievedTiles: tileReceipts.map(t => t.tile), missingTiles: TILES.filter(t => !tileReceipts.some(v => v.tile === t.id)).map(t => t.id), complete: tileReceipts.length === TILES.length },
  };
  fs.writeFileSync(`${dir}/na-pharmacy24.source.json.gz`, zlib.gzipSync(sourceBytes, { level: 9 }));
  fs.writeFileSync(`${dir}/na-pharmacy24-receipt.json`, JSON.stringify(receipt, null, 2) + '\n');
}

const types = ['node', 'way', 'relation'];
const strings = [''];
const dict = new Map([['', 0]]);
const intern = s => {
  s = typeof s === 'string' ? s.replace(/[\r\n\t]+/g, ' ').trim() : '';
  if (!dict.has(s)) { dict.set(s, strings.length); strings.push(s); }
  return dict.get(s);
};
const rows = [];
const canonical = [];
const identities = new Set();
let numberAndStreet = 0;
let tagged = 0;
const bbox = [90, 180, -90, -180];

elements.sort((a, b) => types.indexOf(a.type) - types.indexOf(b.type) || a.id - b.id);
for (const e of elements) {
  if (!types.includes(e.type)) continue;
  const pt = e.type === 'node' ? e : e.center;
  const t = e.tags || {};
  assert.ok(t.amenity === 'pharmacy' && pt && Number.isFinite(pt.lat) && Math.abs(pt.lat) <= 90 && Number.isFinite(pt.lon) && Math.abs(pt.lon) <= 180, 'Invalid pharmacy feature');
  assert.ok(Number.isSafeInteger(e.id) && e.id > 0);
  const key = `${e.type}/${e.id}`;
  assert.ok(!identities.has(key));
  identities.add(key);
  const attrs = [t.name, t['addr:housenumber'], t['addr:street'], t['addr:city'], t['addr:postcode'], t['addr:full'], t.opening_hours, e.timestamp]
    .map(s => (typeof s === 'string' ? s.replace(/[\r\n\t]+/g, ' ').trim() : ''));
  if (attrs[1] && attrs[2]) numberAndStreet++;
  if ((attrs[1] && attrs[2]) || attrs[5]) tagged++;
  rows.push([types.indexOf(e.type), e.id, pt.lat, pt.lon, ...attrs.map(intern)]);
  canonical.push([e.type, e.id, pt.lat, pt.lon, ...attrs]);
  bbox[0] = Math.min(bbox[0], pt.lat);
  bbox[1] = Math.min(bbox[1], pt.lon);
  bbox[2] = Math.max(bbox[2], pt.lat);
  bbox[3] = Math.max(bbox[3], pt.lon);
}

assert.ok(rows.length > 0);
const raw = Buffer.from(JSON.stringify({ format: 'WNC1', strings, rows }));
let packed = zlib.deflateRawSync(raw, { level: 9 });
const before = packed.length;
const z = spawnSync('python3', ['scripts/compact-zopfli.py'], { input: packed, maxBuffer: 16 * 1048576, timeout: 45_000 });
if (z.status === 0 && z.stdout.length > 0 && z.stdout.length < packed.length && zlib.inflateRawSync(z.stdout).equals(raw)) packed = z.stdout;
assert.deepEqual(zlib.inflateRawSync(packed), raw);
const round = JSON.parse(zlib.inflateRawSync(packed).toString('utf8'));
assert.deepEqual(round.rows.map(r => [types[r[0]], ...r.slice(1, 4), ...r.slice(4).map(i => round.strings[i])]), canonical);

const hash = sha(packed);
const filePath = `/places/na-pharmacy24.${hash.slice(0, 12)}.bin`;
for (const existing of fs.readdirSync('public/places')) {
  if (existing.startsWith('na-pharmacy24.') && existing.endsWith('.bin') && `/places/${existing}` !== filePath) {
    fs.unlinkSync(`public/places/${existing}`);
  }
}
fs.writeFileSync('public' + filePath, packed);

const manifest = {
  id: 'na-pharmacy24',
  path: filePath,
  sha256: hash,
  bytes: packed.length,
  rawBytes: raw.length,
  records: rows.length,
  withTaggedAddress: tagged,
  numberAndStreet,
  source: 'OpenStreetMap amenity=pharmacy with explicit 24/7 / 00:00-24:00 / 24h opening_hours across North America tiles (ODbL)',
  sourceSha256: receipt.sha256,
  retrievedAt: receipt.retrievedAt,
  sourceDataAt: receipt.sourceDataAt,
  bbox,
  completenessPercent: null,
  coverage: receipt.coverage,
  note: `Verified ${receipt.tiles.length}/${TILES.length} bounded source tiles. Other areas are not represented. Hours are mapped, not live opening status. ` + 'Dedicated compact 24-hour pharmacy directory. Only OSM features explicitly tagged 24/7, 00:00-24:00, or 24h are included, with mapper-entered addresses preserved verbatim (missing addresses stay blank). Real-world pharmacy completeness is unknown.',
};

const indexPath = 'public/places/index.json';
const currentIndex = fs.existsSync(indexPath) ? JSON.parse(fs.readFileSync(indexPath, 'utf8')) : { version: 1 };
currentIndex.pharmacy24 = manifest;
fs.writeFileSync(`${indexPath}.tmp`, JSON.stringify(currentIndex, null, 2) + '\n');
fs.renameSync(`${indexPath}.tmp`, indexPath);

fs.writeFileSync('docs/pharmacy24-receipt.json', JSON.stringify({
  ...manifest,
  types: Object.fromEntries(types.map((t, i) => [t, rows.filter(r => r[0] === i).length])),
  compression: { before, after: packed.length, saved: before - packed.length, decodedSha256: sha(raw), roundTrip: 'exact fields, types, identities and coordinates' },
}, null, 2) + '\n');
console.log(JSON.stringify(manifest, null, 2));
