#!/usr/bin/env node
/**
 * Lossless WNP1 pack of OSM-tagged colleges/universities, bars/pubs/nightclubs, places of worship, high schools, shopping malls, named parks, RV parks, campsites and auto-repair shops.
 *
 *   node scripts/geofabrik/build-poi-pack.mjs <extract-dir-id>      → public/routing/<id>.poi.bin
 *
 * Input is data/geofabrik/<id>/pois.jsonl.gz from extract.mjs (nodes + closed ways; relations are NOT resolved).
 * Records: osm type/id, subtype, name, lat/lon at 1e-7°, and the address tags the mapper actually entered
 * (addr:housenumber/street/city/postcode/full). Nothing is geocoded, interpolated or inferred.
 * Layout: "WNP1" | u32 headerLen | header JSON | 12 sections (LEB128 length + payload), raw DEFLATE-9.
 *   0 id Δ zigzag · 1 sub*2+isWay · 2 lat Δ · 3 lon Δ · 4 street · 5 city · 6 postcode · 7 religion · 8 denomination (varints)
 *   9 names · 10 house numbers · 11 addr:full  (UTF-8, '\n' separated; tidy() removed all line breaks at extraction)
 * Records are ordered by (category, lat, lon, id). The round trip is verified before the file is written.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { withIndexLock } from '../lib/index-lock.mjs';

const ROOT = process.env.WATCHNAV_BUILD_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const id = process.argv[2];
if (!id || !/^[a-z0-9-]+$/.test(id)) { console.error('Usage: node scripts/geofabrik/build-poi-pack.mjs <extract-dir-id>'); process.exit(2); }
const dir = path.join(ROOT, 'data/geofabrik', id);
const stats = JSON.parse(fs.readFileSync(path.join(dir, 'stats.json'), 'utf8'));
const SUBS = ['university', 'college', 'bar', 'pub', 'nightclub', 'place_of_worship', 'high_school', 'shopping_mall', 'park', 'caravan_site', 'camp_site', 'car_repair', 'fuel', 'charging_station', 'restaurant', 'fast_food', 'cafe', 'food_court', 'parking', 'pharmacy', 'pharmacy_24h', 'toilets', 'doctors', 'dentist', 'hospital', 'clinic', 'viewpoint', 'trailhead', 'attraction', 'museum', 'townhall'];
const CATS = ['college', 'bar', 'worship', 'school', 'mall', 'park', 'rvpark', 'campsite', 'autorepair', 'fuel', 'food', 'parking', 'service', 'pharmacy24', 'emergency', 'viewpoint', 'trailhead', 'landmark', 'cityhall'];
const CAT_OF = { university: 'college', college: 'college', bar: 'bar', pub: 'bar', nightclub: 'bar', place_of_worship: 'worship', high_school: 'school', shopping_mall: 'mall', park: 'park', caravan_site: 'rvpark', camp_site: 'campsite', car_repair: 'autorepair',
  fuel: 'fuel', charging_station: 'fuel', restaurant: 'food', fast_food: 'food', cafe: 'food', food_court: 'food', parking: 'parking',
  pharmacy: 'service', pharmacy_24h: 'pharmacy24', toilets: 'service', doctors: 'service', dentist: 'service', hospital: 'emergency', clinic: 'emergency',
  viewpoint: 'viewpoint', trailhead: 'trailhead', attraction: 'landmark', museum: 'landmark', townhall: 'cityhall' };

const seen = new Map();
const rl = readline.createInterface({ input: fs.createReadStream(path.join(dir, 'pois.jsonl.gz')).pipe(zlib.createGunzip()), crlfDelay: Infinity });
for await (const line of rl) {
  if (!line) continue;
  const r = JSON.parse(line);
  if (!SUBS.includes(r.sub) || CAT_OF[r.sub] !== r.cat) throw new Error(`unexpected POI subtype ${r.sub}`);
  seen.set(`${r.t}${r.id}`, { ...r, la: Math.round(r.lat * 1e7), lo: Math.round(r.lon * 1e7) });
}
const recs = [...seen.values()].sort((a, b) => CATS.indexOf(a.cat) - CATS.indexOf(b.cat) || a.la - b.la || a.lo - b.lo || a.id - b.id);
const summary = Object.fromEntries(CATS.map((c) => [c, 0]));
let withAddress = 0, named = 0;
for (const r of recs) { summary[r.cat]++; if ((r.hn && r.st) || r.full) withAddress++; if (r.name) named++; }

const table = () => { const list = ['']; const map = new Map([['', 0]]); return { list, idx: (s) => { s ||= ''; let i = map.get(s); if (i === undefined) { i = list.length; list.push(s); map.set(s, i); } return i; } }; };
const streets = table(), cities = table(), posts = table(), religions = table(), denominations = table();
class Out {
  constructor() { this.b = new Uint8Array(1 << 14); this.n = 0; }
  ensure(k) { if (this.n + k > this.b.length) { const nb = new Uint8Array(Math.max(this.b.length * 2, this.n + k)); nb.set(this.b.subarray(0, this.n)); this.b = nb; } }
  v(x) { this.ensure(10); while (x >= 128) { this.b[this.n++] = (x % 128) | 128; x = Math.floor(x / 128); } this.b[this.n++] = x; }
  z(x) { this.v(x >= 0 ? x * 2 : -x * 2 - 1); }
  bytes() { return Buffer.from(this.b.subarray(0, this.n)); }
}
const sec = Array.from({ length: 9 }, () => new Out());
let pId = 0, pLa = 0, pLo = 0;
for (const r of recs) {
  sec[0].z(r.id - pId); pId = r.id;
  sec[1].v(SUBS.indexOf(r.sub) * 2 + (r.t === 'w' ? 1 : 0));
  sec[2].z(r.la - pLa); pLa = r.la;
  sec[3].z(r.lo - pLo); pLo = r.lo;
  sec[4].v(streets.idx(r.st)); sec[5].v(cities.idx(r.city)); sec[6].v(posts.idx(r.pc));
  sec[7].v(religions.idx(r.rel)); sec[8].v(denominations.idx(r.den));
}
const text = (key) => Buffer.from(recs.map((r) => r[key]).join('\n'), 'utf8');
const header = Buffer.from(JSON.stringify({
  format: 'WNP1', version: 1, region: id, count: recs.length, source: stats.poiSource ?? stats.source, sourceSha256: stats.poiSourceSha256 ?? stats.sourceSha256, mode: stats.mode ?? 'full',
  subs: SUBS, streets: streets.list, cities: cities.list, postcodes: posts.list, religions: religions.list, denominations: denominations.list,
  note: 'OSM-tagged nodes and closed ways only (ODbL © OpenStreetMap contributors). Addresses are tags entered by mappers; none are inferred. Relations (multipolygon campuses, malls and parks) are not resolved. Area coordinates are polygon centroids.',
}), 'utf8');
const parts = [];
for (const o of [...sec.map((x) => x.bytes()), text('name'), text('hn'), text('full')]) { const l = new Out(); l.v(o.length); parts.push(l.bytes(), o); }
const prefix = Buffer.alloc(8); prefix.write('WNP1', 0, 'ascii'); prefix.writeUInt32LE(header.length, 4);
const packed = zlib.deflateRawSync(Buffer.concat([prefix, header, ...parts]), { level: 9 });

{ // Independent re-decode of the compressed bytes; any mismatch aborts before the file exists.
  const u = zlib.inflateRawSync(packed); const hl = u.readUInt32LE(4); const h = JSON.parse(u.subarray(8, 8 + hl)); let p = 8 + hl;
  const rd = (b, o) => { let v = 0, m = 1, x; do { x = b[o.i++]; v += (x & 127) * m; m *= 128; } while (x & 128); return v; };
  const uz = (v) => (v % 2 === 1 ? -(v + 1) / 2 : v / 2);
  const S = []; for (let k = 0; k < 12; k++) { const o = { i: p }; const len = rd(u, o); S.push(u.subarray(o.i, o.i + len)); p = o.i + len; }
  const cur = S.map(() => ({ i: 0 })); const names = S[9].toString('utf8').split('\n'), hns = S[10].toString('utf8').split('\n'), fulls = S[11].toString('utf8').split('\n');
  let a = 0, la = 0, lo = 0;
  for (let i = 0; i < h.count; i++) {
    a += uz(rd(S[0], cur[0])); const st = rd(S[1], cur[1]); la += uz(rd(S[2], cur[2])); lo += uz(rd(S[3], cur[3]));
    const o = recs[i];
    if (o.id !== a || o.sub !== h.subs[st >> 1] || (o.t === 'w') !== Boolean(st & 1) || o.la !== la || o.lo !== lo ||
        o.st !== h.streets[rd(S[4], cur[4])] || o.city !== h.cities[rd(S[5], cur[5])] || o.pc !== h.postcodes[rd(S[6], cur[6])] ||
        o.rel !== h.religions[rd(S[7], cur[7])] || o.den !== h.denominations[rd(S[8], cur[8])] ||
        o.name !== names[i] || o.hn !== hns[i] || o.full !== fulls[i]) throw new Error(`POI round-trip mismatch at record ${i}`);
  }
  if (h.count !== recs.length) throw new Error('POI count mismatch');
}

const result = { region: id, pois: recs.length, ...summary, named, withTaggedAddress: withAddress, jsonlGzBytes: fs.statSync(path.join(dir, 'pois.jsonl.gz')).size, packBytes: packed.length };
if (!recs.length) { console.log(JSON.stringify({ ...result, note: 'no POIs; no file written' })); process.exit(0); }
const file = `${id}.poi.bin`;
fs.writeFileSync(path.join(ROOT, 'public/routing', file), packed);
const sha = crypto.createHash('sha256').update(packed).digest('hex');
withIndexLock(path.join(ROOT, 'public/routing/index.json'), (index) => {
  const row = index.regions.find((r) => r.id === id);
  if (!row) throw new Error(`${id}: build the graph first`);
  Object.assign(row, { poiFile: file, poiBytes: packed.length, poiSha256: sha, poiCount: recs.length, poiCategories: summary, poiNamed: named, poiTaggedAddress: withAddress });
});
console.log(JSON.stringify({ ...result, sha256: sha.slice(0, 16), roundTrip: 'exact' }));
