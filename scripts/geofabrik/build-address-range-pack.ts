#!/usr/bin/env -S node --import tsx
/**
 * Builds the shrunk WNR1 Street-Range Address Book (`public/routing/<region>.addr-range.bin`)
 * from verified `data/geofabrik/<id>/addresses.jsonl.gz` (or existing `WNA1` `.addr.bin`).
 * Collapses contiguous same-parity house numbers on the same (street, city, postcode)
 * along nearby block geometry into compact range records, verified with Zopfli.
 *
 *   npx tsx scripts/geofabrik/build-address-range-pack.mjs --all
 *   npx tsx scripts/geofabrik/build-address-range-pack.mjs vermont delaware
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { decodeAddressPack } from '../../src/reference/engine/addressPack';
import { decodeAddressRangePack, lookupInAddressRangePack } from '../../src/reference/engine/addressRangePack';

const ROOT = process.cwd();
const INDEX_PATH = path.join(ROOT, 'public/routing/index.json');
const index = JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8')) as {
  regions: Array<Record<string, unknown>>;
};
const sha = (b: Uint8Array) => crypto.createHash('sha256').update(b).digest('hex');

const args = process.argv.slice(2);
const targets = args.includes('--all')
  ? index.regions.filter(r => r.installed && r.addrFile && fs.existsSync(path.join(ROOT, 'public/routing', String(r.addrFile)))).map(r => String(r.id))
  : args.filter(a => !a.startsWith('--'));

function distM(la1: number, lo1: number, la2: number, lo2: number) {
  const cos = Math.cos(((la1 + la2) * 0.5 * Math.PI) / 180);
  return Math.hypot(la2 - la1, (lo2 - lo1) * cos) * 111320;
}

class Out {
  b = new Uint8Array(1 << 15);
  n = 0;
  ensure(k: number) {
    if (this.n + k > this.b.length) {
      const nb = new Uint8Array(Math.max(this.b.length * 2, this.n + k));
      nb.set(this.b.subarray(0, this.n));
      this.b = nb;
    }
  }
  v(x: number) {
    this.ensure(10);
    while (x >= 128) { this.b[this.n++] = (x % 128) | 128; x = Math.floor(x / 128); }
    this.b[this.n++] = x;
  }
  z(x: number) { this.v(x >= 0 ? x * 2 : -x * 2 - 1); }
  u8(x: number) { this.ensure(1); this.b[this.n++] = x & 0xff; }
  bytes() { return Buffer.from(this.b.subarray(0, this.n)); }
}

async function main() {
let totalBefore = 0, totalAfter = 0, builtCount = 0;

for (const id of targets) {
  const row = index.regions.find(r => r.id === id);
  if (!row) continue;

  const addrBinPath = row.addrFile ? path.join(ROOT, 'public/routing', String(row.addrFile)) : '';
  const gzPath = path.join(ROOT, 'data/geofabrik', id, 'addresses.jsonl.gz');
  const recs: Array<{ number: string; street: string; city: string; postcode: string; lat: number; lon: number }> = [];

  if (fs.existsSync(addrBinPath)) {
    const pack = decodeAddressPack(fs.readFileSync(addrBinPath));
    for (let i = 0; i < pack.count; i++) {
      recs.push({
        number: pack.numbers[i],
        street: pack.streets[pack.streetIdx[i]],
        city: pack.cities[pack.cityIdx[i]],
        postcode: pack.postcodes[pack.postcodeIdx[i]],
        lat: pack.lat[i],
        lon: pack.lon[i],
      });
    }
  } else if (fs.existsSync(gzPath)) {
    const rl = readline.createInterface({ input: fs.createReadStream(gzPath).pipe(zlib.createGunzip()), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line) continue;
      const r = JSON.parse(line);
      recs.push({ number: r.number || '', street: r.street || '', city: r.city || '', postcode: r.postcode || '', lat: r.lat, lon: r.lon });
    }
  } else {
    continue;
  }

  if (!recs.length) continue;

  const table = () => {
    const list: string[] = [];
    const m = new Map<string, number>();
    return {
      list,
      idx: (s: string) => {
        const clean = (s || '').trim();
        let i = m.get(clean);
        if (i === undefined) { i = list.length; list.push(clean); m.set(clean, i); }
        return i;
      },
    };
  };
  const streets = table(), cities = table(), posts = table();
  [...new Set(recs.map(r => (r.street || '').trim()))].sort().forEach(s => streets.idx(s));
  cities.idx('');
  posts.idx('');

  interface ParsedRec {
    s: number; c: number; p: number;
    pureNum: number; isPure: boolean; parity: number;
    numStr: string; lat: number; lon: number;
  }

  const parsed: ParsedRec[] = recs.map(r => {
    const numStr = r.number.replace(/\n/g, ' ').trim();
    const isPure = /^\d+$/.test(numStr) && Number(numStr) <= 2_000_000;
    const pureNum = isPure ? Number(numStr) : 0;
    const parity = isPure ? ((pureNum & 1) ? 1 : 2) : 0;
    return {
      s: streets.idx(r.street),
      c: cities.idx(r.city),
      p: posts.idx(r.postcode),
      pureNum,
      isPure,
      parity,
      numStr,
      lat: r.lat,
      lon: r.lon,
    };
  });

  parsed.sort((a, b) =>
    a.s - b.s || a.c - b.c || a.p - b.p ||
    Number(b.isPure) - Number(a.isPure) ||
    a.parity - b.parity || a.pureNum - b.pureNum || a.numStr.localeCompare(b.numStr)
  );

  interface RangeRec {
    s: number; c: number; p: number;
    startNum: number; endNum: number; parity: number;
    startLat: number; startLon: number; endLat: number; endLon: number;
    count: number; exact: string;
  }

  const ranges: RangeRec[] = [];
  for (const r of parsed) {
    const last = ranges[ranges.length - 1];
    if (
      r.isPure && last && !last.exact &&
      last.s === r.s && last.c === r.c && last.p === r.p && last.parity === r.parity &&
      r.pureNum >= last.endNum && r.pureNum - last.endNum <= 24 &&
      distM(last.endLat, last.endLon, r.lat, r.lon) <= 350
    ) {
      last.endNum = r.pureNum;
      last.endLat = r.lat;
      last.endLon = r.lon;
      last.count++;
    } else {
      ranges.push({
        s: r.s, c: r.c, p: r.p,
        startNum: r.isPure ? r.pureNum : 0,
        endNum: r.isPure ? r.pureNum : 0,
        parity: r.isPure ? r.parity : 0,
        startLat: r.lat, startLon: r.lon,
        endLat: r.lat, endLon: r.lon,
        count: 1,
        exact: r.isPure ? '' : r.numStr,
      });
    }
  }

  const sec = Array.from({ length: 11 }, () => new Out());
  let pS = 0, pLa = 0, pLo = 0;
  for (const rg of ranges) {
    const sLa = Math.round(rg.startLat * 1e6), sLo = Math.round(rg.startLon * 1e6);
    const eLa = Math.round(rg.endLat * 1e6), eLo = Math.round(rg.endLon * 1e6);
    sec[0].v(rg.s - pS); pS = rg.s;
    sec[1].v(rg.c);
    sec[2].v(rg.p);
    sec[3].z(rg.startNum);
    sec[4].v(rg.endNum - rg.startNum);
    sec[5].u8(rg.parity);
    sec[6].z(sLa - pLa); pLa = sLa;
    sec[7].z(sLo - pLo); pLo = sLo;
    sec[8].z(eLa - sLa);
    sec[9].z(eLo - sLo);
    sec[10].v(rg.count);
  }
  const exactBuf = Buffer.from(ranges.map(rg => rg.exact).join('\n'), 'utf8');
  const header = Buffer.from(JSON.stringify({
    format: 'WNR1',
    version: 1,
    region: id,
    rangeCount: ranges.length,
    sourceAddresses: recs.length,
    streets: streets.list,
    cities: cities.list,
    postcodes: posts.list,
  }), 'utf8');

  const parts: Buffer[] = [];
  for (const o of [...sec.map(x => x.bytes()), exactBuf]) {
    const l = new Out();
    l.v(o.length);
    parts.push(l.bytes(), o);
  }
  const prefix = Buffer.alloc(8);
  prefix.write('WNR1', 0, 'ascii');
  prefix.writeUInt32LE(header.length, 4);
  const raw = Buffer.concat([prefix, header, ...parts]);
  let packed = zlib.deflateRawSync(raw, { level: 9 });
  const z = spawnSync('python3', ['scripts/compact-zopfli.py'], { input: packed, maxBuffer: 32 * 1048576, timeout: 45_000 });
  if (z.status === 0 && z.stdout.length > 0 && z.stdout.length < packed.length && zlib.inflateRawSync(z.stdout).equals(raw)) {
    packed = z.stdout;
  }

  // Round-trip verification against sampled records
  const dec = decodeAddressRangePack(packed);
  assert.equal(dec.rangeCount, ranges.length);
  assert.equal(dec.sourceAddresses, recs.length);
  const stride = Math.max(1, Math.floor(recs.length / 250));
  for (let i = 0; i < recs.length; i += stride) {
    const rec = recs[i];
    const targetStreet = rec.street.trim().toLowerCase();
    const hits = lookupInAddressRangePack(dec, rec.number, st => st.toLowerCase() === targetStreet, 16);
    assert.ok(hits.length > 0, `${id}: missing address ${rec.number} ${rec.street}`);
  }

  const file = `${id}.addr-range.bin`;
  fs.writeFileSync(path.join(ROOT, 'public/routing', file), packed);
  const hash = sha(packed);
  const oldBytes = Number(row.addrBytes || (fs.existsSync(addrBinPath) ? fs.statSync(addrBinPath).size : 0));
  const savedPct = oldBytes > 0 ? +((1 - packed.length / oldBytes) * 100).toFixed(1) : 0;

  row.addrRangeFile = file;
  row.addrRangeBytes = packed.length;
  row.addrRangeSha256 = hash;
  row.addrRangeCount = ranges.length;
  row.addrRangeSavingsPct = savedPct;

  totalBefore += oldBytes;
  totalAfter += packed.length;
  builtCount++;
  console.log(JSON.stringify({
    region: id,
    addresses: recs.length,
    ranges: ranges.length,
    wna1Bytes: oldBytes,
    wnr1Bytes: packed.length,
    shrankPct: savedPct,
  }));
}

fs.writeFileSync(`${INDEX_PATH}.tmp`, JSON.stringify(index, null, 2) + '\n');
fs.renameSync(`${INDEX_PATH}.tmp`, INDEX_PATH);
fs.writeFileSync(path.join(ROOT, 'docs/address-shrink-receipt.json'), JSON.stringify({
  at: new Date().toISOString(),
  regions: builtCount,
  wna1TotalBytes: totalBefore,
  wnr1TotalBytes: totalAfter,
  savedBytes: totalBefore - totalAfter,
  savedPct: totalBefore > 0 ? +((1 - totalAfter / totalBefore) * 100).toFixed(1) : 0,
}, null, 2) + '\n');
console.log(JSON.stringify({ regions: builtCount, wna1TotalBytes: totalBefore, wnr1TotalBytes: totalAfter, savedPct: totalBefore > 0 ? +((1 - totalAfter / totalBefore) * 100).toFixed(1) : 0 }));
}
void main().catch(e => { console.error(e); process.exitCode = 1; });
