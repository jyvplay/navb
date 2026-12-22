#!/usr/bin/env node
/**
 * Dependency-free Node port of scripts/geofabrik/extract.py (pyosmium is not installable in every sandbox).
 *
 *   node scripts/geofabrik/extract.mjs data/geofabrik/<region>.osm.pbf data/geofabrik/<region>
 *
 * Produces the SAME artifacts and record shapes as extract.py so build-graph.mjs / seed-local-roads.ts are unchanged:
 *   ways.jsonl.gz, restrictions.jsonl.gz, addresses.jsonl.gz, milestones.json, openings.json, stats.json
 *
 * OSM PBF is decoded here directly (BlobHeader / Blob / PrimitiveBlock, DenseNodes, Ways, Relations) with a
 * hand-written protobuf varint reader. Two passes over the file keep RAM bounded for state-sized extracts:
 *   pass 1: collect the node ids referenced by kept motor-road ways (sorted Float64Array, no Map);
 *   pass 2: nodes → address/milestone/opening records + coordinates for the referenced ids (binary search into
 *           Int32 lat/lon arrays), then ways → ways.jsonl.gz, relations → restrictions.jsonl.gz.
 *
 * Nothing is invented: a way with any missing coordinate is dropped and counted (ways_dropped_missing_coords).
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

// Keep in sync with CLASS_TABLE in scripts/geofabrik/build-graph.mjs and MOTOR_CLASSES in extract.py.
const MOTOR_CLASSES = new Set([
  'motorway', 'trunk', 'primary', 'secondary', 'tertiary',
  'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link',
  'residential', 'unclassified', 'living_street',
]);
const BLOCKED_ACCESS = new Set(['private', 'no']);

/** WATCHNAV_BACKBONE=1 keeps only the numbered/major network (motorway..secondary, plus tertiary that carries a ref).
 * Original OSM way ids, names, refs, one-ways and simple turn restrictions stay intact, so a backbone shard can be
 * joined to a full local shard by exact way id. It is a hierarchy tier, never a claim of complete local streets. */
const BACKBONE = process.env.WATCHNAV_BACKBONE === '1';
const BACKBONE_CLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link']);
const POI_ONLY = process.env.WATCHNAV_POI_ONLY === '1';
/** WATCHNAV_CLIP="south,west,north,east" (degrees): keep a way when ANY vertex is inside, a place when its point is inside.
 *  Whole ways are kept (never cut), so two neighbouring clips carry identical copies of every way that crosses their
 *  shared edge — exactly what scripts/geofabrik/build-seam-table.ts joins on. */
const CLIP = process.env.WATCHNAV_CLIP ? process.env.WATCHNAV_CLIP.split(',').map(Number) : null;
if (CLIP && (CLIP.length !== 4 || CLIP.some((v) => !Number.isFinite(v)))) throw new Error('WATCHNAV_CLIP must be south,west,north,east');
const inClip7 = (la7, lo7) => !CLIP || (la7 >= CLIP[0] * 1e7 && la7 <= CLIP[2] * 1e7 && lo7 >= CLIP[1] * 1e7 && lo7 <= CLIP[3] * 1e7);
/** OSM-tagged places only. Multipolygon relations are not resolved (undercounts campuses, malls and parks). */
const POI_CATEGORY = { university: 'college', college: 'college', bar: 'bar', pub: 'bar', nightclub: 'bar', place_of_worship: 'worship' };
function iscedLevels(v) {
  const out = new Set();
  if (!v) return out;
  for (const part of String(v).split(/[;,/ ]+/)) {
    const range = /^(\d)\s*-\s*(\d)$/.exec(part);
    if (range) { for (let n = Number(range[1]); n <= Number(range[2]); n++) out.add(n); continue; }
    if (/^\d$/.test(part)) out.add(Number(part));
  }
  return out;
}
function gradeRange(v) {
  if (!v) return null;
  const nums = String(v).match(/\d+/g)?.map(Number).filter(Number.isFinite) ?? [];
  return nums.length ? { min: Math.min(...nums), max: Math.max(...nums) } : null;
}
/** High/upper-secondary schools only: ISCED 3, or explicit grades 9-12 / a high-school tag or name. A lone ISCED 2 (middle school) is not enough. */
function isHighSchool(tags) {
  if (tags.amenity !== 'school') return false;
  const levels = iscedLevels(tags['isced:level']);
  if (levels.has(3)) return true;
  const grades = gradeRange(tags.grades);
  if (grades && grades.min >= 9 && grades.max >= 12) return true;
  const schoolWord = `${tags.school || ''}`.toLowerCase();
  if (/high[_ -]?school|secondary|senior/.test(schoolWord)) return true;
  const minAge = Number(tags.min_age), maxAge = Number(tags.max_age);
  if (Number.isFinite(minAge) && Number.isFinite(maxAge) && minAge >= 11 && maxAge >= 17 && maxAge <= 19) return true;
  return /\b(high school|senior high|secondary school)\b/i.test(tags.name || '') && !/\b(elementary|primary|middle school)\b/i.test(tags.name || '');
}
const POI_CATEGORY_EXTENDED = {
  fuel: 'fuel', charging_station: 'fuel',
  restaurant: 'food', fast_food: 'food', cafe: 'food', food_court: 'food',
  parking: 'parking',
  pharmacy: 'service', toilets: 'service', doctors: 'service', dentist: 'service',
  hospital: 'emergency', clinic: 'emergency',
};
const poiOf = (tags) => {
  if (isHighSchool(tags)) return { cat: 'school', sub: 'high_school' };
  if (tags.shop === 'mall' || tags.building === 'mall' || tags.amenity === 'mall') return { cat: 'mall', sub: 'shopping_mall' };
  if (tags.leisure === 'park' && (tags.name || '').trim()) return { cat: 'park', sub: 'park' };
  if (tags.tourism === 'caravan_site') return { cat: 'rvpark', sub: 'caravan_site' };
  if (tags.tourism === 'camp_site' || tags.tourism === 'camp_pitch') return { cat: 'campsite', sub: 'camp_site' };
  if (tags.shop === 'car_repair' || tags.craft === 'car_repair' || tags.amenity === 'vehicle_repair') return { cat: 'autorepair', sub: 'car_repair' };
  if (tags.tourism === 'viewpoint') return { cat: 'viewpoint', sub: 'viewpoint' };
  if (tags.highway === 'trailhead') return { cat: 'trailhead', sub: 'trailhead' };
  if (tags.tourism === 'attraction' || tags.tourism === 'museum') return { cat: 'landmark', sub: tags.tourism };
  // Explicit 24/7 tag only; a normal pharmacy is not promoted to 24h.
  if (tags.amenity === 'pharmacy' && /24\/7|24\/24|\b24\s?h\b/i.test(tags.opening_hours || '')) return { cat: 'pharmacy24', sub: 'pharmacy_24h' };
  if (tags.amenity === 'townhall') return { cat: 'cityhall', sub: 'townhall' };
  const sub = tags.amenity;
  const cat = sub ? (POI_CATEGORY[sub] || POI_CATEGORY_EXTENDED[sub]) : undefined;
  return cat ? { cat, sub } : null;
};
const tidy = (v) => (v || '').replace(/[\r\n\t]+/g, ' ').trim();
const poiRecord = (t, id, lat7, lon7, tags, poi) => ({
  t, id, cat: poi.cat, sub: poi.sub, name: tidy(tags.name), lat: lat7 / 1e7, lon: lon7 / 1e7,
  hn: tidy(tags['addr:housenumber']), st: tidy(tags['addr:street']), city: tidy(tags['addr:city']), pc: tidy(tags['addr:postcode']),
  full: tidy(tags['addr:full']), rel: tidy(tags.religion), den: tidy(tags.denomination), oh: tidy(tags.opening_hours),
});

/* ------------------------------------------------------------------ protobuf primitives */
class Reader {
  constructor(buf, start = 0, end = buf.length) { this.buf = buf; this.pos = start; this.end = end; }
  eof() { return this.pos >= this.end; }
  /** Unsigned varint as a JS number (exact below 2^53; OSM ids and nano-degree deltas are far below that). */
  varint() {
    const b = this.buf; let p = this.pos; let value = 0; let mul = 1; let byte;
    do { byte = b[p++]; value += (byte & 0x7f) * mul; mul *= 128; } while (byte & 0x80);
    this.pos = p;
    return value;
  }
  bytes() { const len = this.varint(); const s = this.pos; this.pos += len; return this.buf.subarray(s, this.pos); }
  skip(wireType) {
    switch (wireType) {
      case 0: this.varint(); break;
      case 1: this.pos += 8; break;
      case 2: { const len = this.varint(); this.pos += len; break; }
      case 5: this.pos += 4; break;
      default: throw new Error(`pbf: unsupported wire type ${wireType}`);
    }
  }
}
/** Signed (zigzag) varint, exact for |n| < 2^53. */
Reader.prototype.svarint = function svarint() {
  const b = this.buf; let p = this.pos; let value = 0; let mul = 1; let byte;
  do { byte = b[p++]; value += (byte & 0x7f) * mul; mul *= 128; } while (byte & 0x80);
  this.pos = p;
  // zigzag: even → n/2, odd → -(n+1)/2 (exact for |n| < 2^53)
  return value % 2 === 1 ? -(value + 1) / 2 : value / 2;
};

function packedVarints(sub, signed, delta) {
  const r = new Reader(sub); const out = []; let acc = 0;
  while (!r.eof()) {
    const v = signed ? r.svarint() : r.varint();
    if (delta) { acc += v; out.push(acc); } else out.push(v);
  }
  return out;
}

/* ------------------------------------------------------------------ OSM PBF block iteration */
function* blobs(buf) {
  let p = 0;
  while (p + 4 <= buf.length) {
    const hlen = buf.readUInt32BE(p); p += 4;
    const hr = new Reader(buf, p, p + hlen); p += hlen;
    let type = ''; let datasize = 0;
    while (!hr.eof()) {
      const key = hr.varint(); const f = key >>> 3; const wt = key & 7;
      if (f === 1) type = hr.bytes().toString('latin1');
      else if (f === 3) datasize = hr.varint();
      else hr.skip(wt);
    }
    const br = new Reader(buf, p, p + datasize); p += datasize;
    let raw = null; let zdata = null;
    while (!br.eof()) {
      const key = br.varint(); const f = key >>> 3; const wt = key & 7;
      if (f === 1) raw = br.bytes();
      else if (f === 3) zdata = br.bytes();
      else br.skip(wt);
    }
    const data = raw ?? (zdata ? zlib.inflateSync(zdata) : null);
    if (!data) throw new Error('pbf: blob uses an unsupported compression (only raw/zlib are handled)');
    yield { type, data };
  }
}

function parseStringTable(sub) {
  const r = new Reader(sub); const table = [];
  while (!r.eof()) { const key = r.varint(); if ((key >>> 3) === 1) table.push(r.bytes().toString('utf8')); else r.skip(key & 7); }
  return table;
}

/** Decodes one PrimitiveBlock, invoking callbacks. Callbacks may be null to skip work cheaply. */
function readPrimitiveBlock(data, { onNode, onWay, onRelation }) {
  const r = new Reader(data);
  let strings = []; const groups = []; let granularity = 100; let latOffset = 0; let lonOffset = 0;
  while (!r.eof()) {
    const key = r.varint(); const f = key >>> 3; const wt = key & 7;
    if (f === 1) strings = parseStringTable(r.bytes());
    else if (f === 2) groups.push(r.bytes());
    else if (f === 17) granularity = r.varint();
    else if (f === 19) latOffset = r.varint();
    else if (f === 20) lonOffset = r.varint();
    else r.skip(wt);
  }
  const scale = granularity * 1e-9;
  for (const g of groups) {
    const gr = new Reader(g);
    while (!gr.eof()) {
      const key = gr.varint(); const f = key >>> 3; const wt = key & 7;
      if (f === 2 && onNode) readDense(gr.bytes(), strings, scale, latOffset, lonOffset, onNode);
      else if (f === 1 && onNode) readNode(gr.bytes(), strings, scale, latOffset, lonOffset, onNode);
      else if (f === 3 && onWay) readWay(gr.bytes(), strings, onWay);
      else if (f === 4 && onRelation) readRelation(gr.bytes(), strings, onRelation);
      else gr.skip(wt);
    }
  }
}

function readDense(sub, strings, scale, latOff, lonOff, onNode) {
  const r = new Reader(sub); let ids = [], lats = [], lons = [], kv = [];
  while (!r.eof()) {
    const key = r.varint(); const f = key >>> 3; const wt = key & 7;
    if (f === 1) ids = packedVarints(r.bytes(), true, true);
    else if (f === 8) lats = packedVarints(r.bytes(), true, true);
    else if (f === 9) lons = packedVarints(r.bytes(), true, true);
    else if (f === 10) kv = packedVarints(r.bytes(), false, false);
    else r.skip(wt);
  }
  let k = 0; const hasTags = kv.length > 0;
  for (let i = 0; i < ids.length; i++) {
    let tags = null;
    if (hasTags) {
      while (k < kv.length && kv[k] !== 0) {
        if (!tags) tags = {};
        tags[strings[kv[k]]] = strings[kv[k + 1]]; k += 2;
      }
      k++; // the 0 delimiter
    }
    onNode(ids[i], latOff * 1e-9 + lats[i] * scale, lonOff * 1e-9 + lons[i] * scale, tags);
  }
}

function readNode(sub, strings, scale, latOff, lonOff, onNode) {
  const r = new Reader(sub); let id = 0, lat = 0, lon = 0, keys = [], vals = [];
  while (!r.eof()) {
    const key = r.varint(); const f = key >>> 3; const wt = key & 7;
    if (f === 1) id = r.svarint();
    else if (f === 2) keys = packedVarints(r.bytes(), false, false);
    else if (f === 3) vals = packedVarints(r.bytes(), false, false);
    else if (f === 8) lat = r.svarint();
    else if (f === 9) lon = r.svarint();
    else r.skip(wt);
  }
  let tags = null;
  for (let i = 0; i < keys.length; i++) { if (!tags) tags = {}; tags[strings[keys[i]]] = strings[vals[i]]; }
  onNode(id, latOff * 1e-9 + lat * scale, lonOff * 1e-9 + lon * scale, tags);
}

function readWay(sub, strings, onWay) {
  const r = new Reader(sub); let id = 0, keys = [], vals = [], refs = [];
  while (!r.eof()) {
    const key = r.varint(); const f = key >>> 3; const wt = key & 7;
    if (f === 1) id = r.varint();
    else if (f === 2) keys = packedVarints(r.bytes(), false, false);
    else if (f === 3) vals = packedVarints(r.bytes(), false, false);
    else if (f === 8) refs = packedVarints(r.bytes(), true, true);
    else r.skip(wt);
  }
  const tags = {};
  for (let i = 0; i < keys.length; i++) tags[strings[keys[i]]] = strings[vals[i]];
  onWay(id, tags, refs);
}

const MEMBER_TYPES = ['n', 'w', 'r'];
function readRelation(sub, strings, onRelation) {
  const r = new Reader(sub); let id = 0, keys = [], vals = [], roles = [], memids = [], types = [];
  while (!r.eof()) {
    const key = r.varint(); const f = key >>> 3; const wt = key & 7;
    if (f === 1) id = r.varint();
    else if (f === 2) keys = packedVarints(r.bytes(), false, false);
    else if (f === 3) vals = packedVarints(r.bytes(), false, false);
    else if (f === 8) roles = packedVarints(r.bytes(), false, false);
    else if (f === 9) memids = packedVarints(r.bytes(), true, true);
    else if (f === 10) types = packedVarints(r.bytes(), false, false);
    else r.skip(wt);
  }
  const tags = {};
  for (let i = 0; i < keys.length; i++) tags[strings[keys[i]]] = strings[vals[i]];
  const members = memids.map((ref, i) => ({ type: MEMBER_TYPES[types[i]] ?? 'n', ref, role: strings[roles[i]] ?? '' }));
  onRelation(id, tags, members);
}

/* ------------------------------------------------------------------ extraction */
class GrowF64 {
  constructor(cap = 1 << 20) { this.a = new Float64Array(cap); this.n = 0; }
  push(v) { if (this.n === this.a.length) { const b = new Float64Array(this.a.length * 2); b.set(this.a); this.a = b; } this.a[this.n++] = v; }
  finish() { const out = this.a.subarray(0, this.n).slice(); out.sort(); return out; }
}
function dedupeSorted(a) {
  if (a.length === 0) return a; let w = 1;
  for (let i = 1; i < a.length; i++) if (a[i] !== a[w - 1]) a[w++] = a[i];
  return a.subarray(0, w);
}
function bsearch(sorted, v) {
  let lo = 0, hi = sorted.length - 1;
  while (lo <= hi) { const mid = (lo + hi) >>> 1; const x = sorted[mid]; if (x === v) return mid; if (x < v) lo = mid + 1; else hi = mid - 1; }
  return -1;
}

function keepWay(tags) {
  const hw = tags.highway;
  if (POI_ONLY || !hw || !MOTOR_CLASSES.has(hw) || tags.area === 'yes') return false;
  if (BACKBONE && (!BACKBONE_CLASSES.has(hw) || ((hw === 'tertiary' || hw === 'tertiary_link') && !tags.ref))) return false;
  for (const t of ['access', 'vehicle', 'motor_vehicle', 'motorcar']) if (BLOCKED_ACCESS.has(tags[t])) return false;
  return true;
}

const sha256File = (file) => {
  const h = crypto.createHash('sha256'); const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(1 << 20);
  let n; while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  fs.closeSync(fd); return h.digest('hex');
};

class GzipLines {
  constructor(file) { this.gz = zlib.createGzip({ level: 6 }); this.out = fs.createWriteStream(file); this.gz.pipe(this.out); this.pending = 0; }
  write(obj) { return this.gz.write(JSON.stringify(obj) + '\n'); }
  async drainIfNeeded() { if (this.gz.writableNeedDrain) await new Promise((res) => this.gz.once('drain', res)); }
  close() { return new Promise((res, rej) => { this.out.on('finish', res); this.out.on('error', rej); this.gz.end(); }); }
}

async function main() {
  const [src, outDir] = process.argv.slice(2);
  if (!src || !outDir) { console.error('Usage: node scripts/geofabrik/extract.mjs <region.osm.pbf> <out-dir>'); process.exit(2); }
  fs.mkdirSync(outDir, { recursive: true });
  const started = Date.now();
  const buf = fs.readFileSync(src);
  const counts = { ways_seen: 0, ways_kept: 0, ways_dropped_missing_coords: 0, relations_restriction: 0, milestones: 0, openings: 0, address_nodes: 0, nodes_seen: 0, poi_nodes: 0, poi_ways: 0, poi_ways_missing_coords: 0 };
  const keptWays = new Set();

  // Pass 1: referenced node ids of kept ways.
  const needed = new GrowF64();
  for (const { type, data } of blobs(buf)) {
    if (type !== 'OSMData') continue;
    readPrimitiveBlock(data, {
      onNode: null,
      onWay: (id, tags, refs) => { if ((refs.length >= 2 && keepWay(tags)) || (refs.length >= 3 && poiOf(tags))) for (const ref of refs) needed.push(ref); },
      onRelation: null,
    });
  }
  const ids = dedupeSorted(needed.finish());
  const lat7 = new Int32Array(ids.length); const lon7 = new Int32Array(ids.length); const have = new Uint8Array(ids.length);
  console.error(`pass 1: ${ids.length.toLocaleString()} referenced road nodes (${((Date.now() - started) / 1000).toFixed(1)} s)`);

  // Pass 2: nodes (coords + POI/address records), ways (geometry), relations (restrictions).
  const waysFh = new GzipLines(path.join(outDir, 'ways.jsonl.gz'));
  const restFh = new GzipLines(path.join(outDir, 'restrictions.jsonl.gz'));
  const addrFh = new GzipLines(path.join(outDir, 'addresses.jsonl.gz'));
  const poiFh = new GzipLines(path.join(outDir, 'pois.jsonl.gz'));
  const milestones = []; const openings = [];
  const round7 = (v) => Math.round(v * 1e7) / 1e7;
  const onNode = (id, lat, lon, tags) => {
    counts.nodes_seen++;
    const idx = bsearch(ids, id);
    if (idx >= 0) { lat7[idx] = Math.round(lat * 1e7); lon7[idx] = Math.round(lon * 1e7); have[idx] = 1; }
    if (!tags) return;
    const poiHit = poiOf(tags);
    if (poiHit && inClip7(Math.round(lat * 1e7), Math.round(lon * 1e7))) { poiFh.write(poiRecord('n', id, Math.round(lat * 1e7), Math.round(lon * 1e7), tags, poiHit)); counts.poi_nodes++; }
    // Road geometry needs complete cross-boundary ways; point books do not.
    // Retain referenced node coordinates above, but never import an entire state's
    // addresses or milestones into a bounded metro package.
    if (!inClip7(Math.round(lat * 1e7), Math.round(lon * 1e7))) return;
    const number = (tags['addr:housenumber'] || '').trim(); const street = (tags['addr:street'] || '').trim();
    if (number && street && !BACKBONE && !POI_ONLY) {
      addrFh.write({ osmNodeId: id, lat: round7(lat), lon: round7(lon), number, street, city: tags['addr:city'] || '', postcode: tags['addr:postcode'] || '' });
      counts.address_nodes++;
    }
    if (POI_ONLY) return;
    const hw = tags.highway; const em = tags.emergency;
    if (hw === 'milestone') {
      milestones.push({ id, lat: round7(lat), lon: round7(lon), ref: tags.ref || '', name: tags.name || '', distance: tags.distance || '', route_ref: tags.route_ref || '' });
      counts.milestones++;
    } else if (em === 'turnaround' || em === 'emergency_bay' || hw === 'emergency_bay') {
      openings.push({ id, lat: round7(lat), lon: round7(lon), kind: em === 'turnaround' ? 'EMERGENCY_TURNAROUND' : 'EMERGENCY_BAY', ref: tags.ref || '', name: tags.name || '' });
      counts.openings++;
    }
  };
  const onWay = (id, tags, refs) => {
    counts.ways_seen++;
    const poiHit = refs.length >= 3 ? poiOf(tags) : null;
    if (poiHit) {
      // Closed areas use the polygon centroid (shoelace); open outlines use the vertex mean. No coordinate may be missing.
      const closed = refs.length > 3 && refs[0] === refs[refs.length - 1];
      const last = closed ? refs.length - 1 : refs.length;
      let sumLat = 0, sumLon = 0, ok = true;
      const xs = [], ys = [];
      for (let i = 0; i < last; i++) { const idx = bsearch(ids, refs[i]); if (idx < 0 || !have[idx]) { ok = false; break; } xs.push(lon7[idx]); ys.push(lat7[idx]); sumLat += lat7[idx]; sumLon += lon7[idx]; }
      let cLat = ok ? sumLat / last : 0, cLon = ok ? sumLon / last : 0;
      if (ok && closed) {
        let twiceArea = 0, cx = 0, cy = 0;
        for (let i = 0; i < last; i++) { const j = (i + 1) % last, cross = xs[i] * ys[j] - xs[j] * ys[i]; twiceArea += cross; cx += (xs[i] + xs[j]) * cross; cy += (ys[i] + ys[j]) * cross; }
        if (twiceArea) { cLon = cx / (3 * twiceArea); cLat = cy / (3 * twiceArea); }
      }
      if (ok) { if (inClip7(Math.round(cLat), Math.round(cLon))) { poiFh.write(poiRecord('w', id, Math.round(cLat), Math.round(cLon), tags, poiHit)); counts.poi_ways++; } } else counts.poi_ways_missing_coords++;
    }
    if (POI_ONLY) return;
    if (!keepWay(tags)) return;
    const c = new Array(refs.length * 2);
    for (let i = 0; i < refs.length; i++) {
      const idx = bsearch(ids, refs[i]);
      if (idx < 0 || !have[idx]) { counts.ways_dropped_missing_coords++; return; }
      c[i * 2] = lat7[idx]; c[i * 2 + 1] = lon7[idx];
    }
    if (refs.length < 2) return;
    if (CLIP) { let any = false; for (let i = 0; i < refs.length; i++) if (inClip7(c[i * 2], c[i * 2 + 1])) { any = true; break; } if (!any) return; }
    waysFh.write({
      id, hw: tags.highway, name: tags.name || '', ref: tags.ref || '', maxspeed: tags.maxspeed || '', oneway: tags.oneway || '',
      lanes: tags.lanes || '', junction: tags.junction || '', bridge: tags.bridge || '', tunnel: tags.tunnel || '', layer: tags.layer || '',
      turn_lanes: tags['turn:lanes'] || '', surface: tags.surface || '', access: tags.access || '', motor_vehicle: tags.motor_vehicle || '',
      n: refs, c,
    });
    counts.ways_kept++; if (BACKBONE) keptWays.add(id);
  };
  const onRelation = (id, tags, members) => {
    if (POI_ONLY || tags.type !== 'restriction') return;
    if (BACKBONE && !members.some((m) => m.role === 'from' && m.type === 'w' && keptWays.has(m.ref))) return;
    restFh.write({ id, restriction: tags.restriction || '', conditional: tags['restriction:conditional'] || '', except: tags.except || '', members });
    counts.relations_restriction++;
  };
  for (const { type, data } of blobs(buf)) {
    if (type !== 'OSMData') continue;
    readPrimitiveBlock(data, { onNode, onWay, onRelation });
    await waysFh.drainIfNeeded(); await addrFh.drainIfNeeded(); await restFh.drainIfNeeded(); await poiFh.drainIfNeeded();
  }
  await Promise.all([waysFh.close(), restFh.close(), addrFh.close(), poiFh.close()]);
  fs.writeFileSync(path.join(outDir, 'milestones.json'), JSON.stringify(milestones));
  fs.writeFileSync(path.join(outDir, 'openings.json'), JSON.stringify(openings));
  const fileNames = ['ways.jsonl.gz', 'restrictions.jsonl.gz', 'addresses.jsonl.gz', 'pois.jsonl.gz', 'milestones.json', 'openings.json'];
  const stats = {
    source: path.basename(src),
    sourceSha256: sha256File(src),
    mode: POI_ONLY ? 'poi-only' : BACKBONE ? 'backbone' : 'full',
    extractSeconds: +((Date.now() - started) / 1000).toFixed(1),
    extractor: 'scripts/geofabrik/extract.mjs (node, pbf decoded in-process)',
    counts,
    files: Object.fromEntries(fileNames.map((n) => [n, sha256File(path.join(outDir, n))])),
  };
  fs.writeFileSync(path.join(outDir, 'stats.json'), JSON.stringify(stats, null, 2));
  console.log(JSON.stringify(counts, null, 2));
  console.log(`extract finished in ${stats.extractSeconds} s`);
}

export { blobs, readPrimitiveBlock, poiOf, isHighSchool, iscedLevels };
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
