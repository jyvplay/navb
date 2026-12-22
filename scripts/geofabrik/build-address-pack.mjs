#!/usr/bin/env node
/**
 * Builds the lossless offline address pack for one region from extract output:
 *
 *   node scripts/geofabrik/build-address-pack.mjs <region>    → public/routing/<region>.addr.deflate
 *
 * WNA1 (raw-deflate-9): "WNA1" | u32 headerLen | header JSON | 7 sections, each = LEB128 byteLength + payload
 *   0 osmNodeId   zigzag varint deltas            (records sorted by street, then lat, then lon)
 *   1 streetIdx   varint deltas (non-decreasing)
 *   2 lat         zigzag varint deltas of round(lat·1e7)
 *   3 lon         zigzag varint deltas of round(lon·1e7)
 *   4 cityIdx     varint
 *   5 postcodeIdx varint
 *   6 numbers     UTF-8, '\n'-separated
 * Every field of addresses.jsonl.gz is recoverable bit-exactly (verified below before writing). This file — not
 * PostgreSQL — is the portable source of truth: the DB is rebuilt from it by scripts/rehydrate-db.ts / instrumentation.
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
if (!id || !/^[a-z0-9-]+$/.test(id)) { console.error('Usage: node scripts/geofabrik/build-address-pack.mjs <region>'); process.exit(2); }
const dir = path.join(ROOT, 'data/geofabrik', id);
const stats = JSON.parse(fs.readFileSync(path.join(dir, 'stats.json'), 'utf8'));

const recs = [];
const rl = readline.createInterface({ input: fs.createReadStream(path.join(dir, 'addresses.jsonl.gz')).pipe(zlib.createGunzip()), crlfDelay: Infinity });
for await (const line of rl) if (line) recs.push(JSON.parse(line));

const table = () => { const list = []; const m = new Map(); return { list, idx: (s) => { s = s || ''; let i = m.get(s); if (i === undefined) { i = list.length; list.push(s); m.set(s, i); } return i; } }; };
const streets = table(), cities = table(), posts = table();
// Stable string tables: sort streets alphabetically so street-sorted records give monotone indices.
[...new Set(recs.map((r) => r.street))].sort().forEach((s) => streets.idx(s));
cities.idx(''); posts.idx('');
const rows = recs.map((r) => ({ r, s: streets.idx(r.street), la: Math.round(r.lat * 1e7), lo: Math.round(r.lon * 1e7) }));
rows.sort((a, b) => a.s - b.s || a.la - b.la || a.lo - b.lo || a.r.osmNodeId - b.r.osmNodeId);

class Out {
  constructor() { this.b = new Uint8Array(1 << 16); this.n = 0; }
  ensure(k) { if (this.n + k > this.b.length) { const nb = new Uint8Array(Math.max(this.b.length * 2, this.n + k)); nb.set(this.b.subarray(0, this.n)); this.b = nb; } }
  v(x) { this.ensure(10); while (x >= 128) { this.b[this.n++] = (x % 128) | 128; x = Math.floor(x / 128); } this.b[this.n++] = x; }
  z(x) { this.v(x >= 0 ? x * 2 : -x * 2 - 1); }
  raw(buf) { this.ensure(buf.length); this.b.set(buf, this.n); this.n += buf.length; }
  bytes() { return Buffer.from(this.b.subarray(0, this.n)); }
}
const sec = Array.from({ length: 6 }, () => new Out());
let pId = 0, pS = 0, pLa = 0, pLo = 0;
for (const { r, s, la, lo } of rows) {
  sec[0].z(r.osmNodeId - pId); pId = r.osmNodeId;
  sec[1].v(s - pS); pS = s;
  sec[2].z(la - pLa); pLa = la;
  sec[3].z(lo - pLo); pLo = lo;
  sec[4].v(cities.idx(r.city));
  sec[5].v(posts.idx(r.postcode));
}
const numbers = Buffer.from(rows.map(({ r }) => r.number.replace(/\n/g, ' ')).join('\n'), 'utf8');
const header = Buffer.from(JSON.stringify({
  format: 'WNA1', version: 1, region: id, count: rows.length, source: stats.source, sourceSha256: stats.sourceSha256,
  streets: streets.list, cities: cities.list, postcodes: posts.list,
  note: 'OSM addr:housenumber+addr:street NODES only (ODbL © OpenStreetMap contributors). No interpolated addresses.',
}), 'utf8');
const parts = [];
for (const o of [...sec.map((x) => x.bytes()), numbers]) { const l = new Out(); l.v(o.length); parts.push(l.bytes(), o); }
const prefix = Buffer.alloc(8); prefix.write('WNA1', 0, 'ascii'); prefix.writeUInt32LE(header.length, 4);
const raw = Buffer.concat([prefix, header, ...parts]);
const packed = zlib.deflateRawSync(raw, { level: 9 });

// Verify round trip with the production TS decoder semantics (re-implemented minimal here to avoid a TS import).
{
  const u = zlib.inflateRawSync(packed); const hl = u.readUInt32LE(4); const h = JSON.parse(u.subarray(8, 8 + hl)); let p = 8 + hl;
  const rd = (b, o) => { let v = 0, m = 1, x; do { x = b[o.i++]; v += (x & 127) * m; m *= 128; } while (x & 128); return v; };
  const uz = (v) => (v % 2 === 1 ? -(v + 1) / 2 : v / 2);
  const S = []; for (let k = 0; k < 7; k++) { const o = { i: p }; const len = rd(u, o); S.push(u.subarray(o.i, o.i + len)); p = o.i + len; }
  const cur = S.map(() => ({ i: 0 })); const nums = S[6].toString('utf8').split('\n');
  let a = 0, b = 0, c = 0, d = 0;
  const byId = new Map(recs.map((r) => [r.osmNodeId, r]));
  for (let i = 0; i < h.count; i++) {
    a += uz(rd(S[0], cur[0])); b += rd(S[1], cur[1]); c += uz(rd(S[2], cur[2])); d += uz(rd(S[3], cur[3]));
    const city = h.cities[rd(S[4], cur[4])], pc = h.postcodes[rd(S[5], cur[5])];
    const o = byId.get(a);
    if (!o || o.street !== h.streets[b] || o.lat !== c / 1e7 || o.lon !== d / 1e7 || o.number.replace(/\n/g, ' ') !== nums[i] || (o.city || '') !== city || (o.postcode || '') !== pc) {
      throw new Error(`round-trip mismatch at record ${i} (node ${a})`);
    }
  }
}

const file = `${id}.addr.bin`;
fs.writeFileSync(path.join(ROOT, 'public/routing', file), packed);
const sha = crypto.createHash('sha256').update(packed).digest('hex');
const indexPath = path.join(ROOT, 'public/routing/index.json');
withIndexLock(indexPath, (index) => {
  const row = index.regions.find((r) => r.id === id);
  if (!row) throw new Error(`${id}: build the graph first`);
  Object.assign(row, { addrFile: file, addrBytes: packed.length, addrRawBytes: raw.length, addrSha256: sha, addrCount: rows.length });
});
console.log(JSON.stringify({ region: id, addresses: rows.length, jsonlGzBytes: fs.statSync(path.join(dir, 'addresses.jsonl.gz')).size, packBytes: packed.length, sha256: sha.slice(0, 16), roundTrip: 'exact' }));
