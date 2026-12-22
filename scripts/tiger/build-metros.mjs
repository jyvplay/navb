#!/usr/bin/env node
/**
 * US Census TIGER/Line 2026 ROADS → compact gridded street chunks for the top-100 metro principal counties.
 *
 *   node scripts/tiger/build-metros.mjs --all      # dedicated data-build host; skips verified counties
 *   node scripts/tiger/build-metros.mjs 08031 36061 # specific FIPS codes
 *
 * Public domain, authoritative primary source (US Census Bureau). No native dependencies: the zip container,
 * the ESRI shapefile (.shp, PolyLine type 3) and the dBASE attribute table (.dbf) are parsed here.
 *
 * Output: public/tiger/<fips>.<sha12>.tgr.deflate + public/tiger/index.json
 * TGR1 binary (raw-deflated): "TGR1" | u32 headerLen | header JSON | body (8-byte aligned sections):
 *   Uint32 nameIdx[R]  Uint8 cls[R]  Uint32 partStart[R+1]  Int32 coordDelta[P*2] (lat,lon ×1e6; per-road first
 *   point absolute, then deltas)  Uint32 cellStart[C+1]  Uint32 cellRoad[]  (0.02° grid of road indices for viewport culling)
 * cls: 0 primary (S1100) 1 secondary (S1200) 2 local (S1400) 3 ramp (S1630) 4 service/alley/private (S1640/S1740/S1780)
 *      5 vehicular trail (S1500) 6 walkway/stairway/bike (S1710/S1720/S1730/S1820/S1830) 7 other
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { tgr1RawToTgr2Packed, packedToTgr1Raw } from '../lib/tgr-codec.mjs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT_DIR = path.join(ROOT, 'public/tiger');
const ZIP_LIMIT = 30 * 1024 * 1024;
const DECODED_ENTRY_LIMIT = 80 * 1024 * 1024;
const OUTPUT_LIMIT = 8 * 1024 * 1024;
const YEAR = 2026;
const CELL_DEG = 0.02;
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/tiger/metros.json'), 'utf8'));
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const MTFCC_CLASS = { S1100: 0, S1200: 1, S1400: 2, S1630: 3, S1640: 4, S1740: 4, S1780: 4, S1500: 5, S1710: 6, S1720: 6, S1730: 6, S1820: 6, S1830: 6 };

/** Minimal ZIP reader: central directory → entries → inflateRaw (method 8) or stored (method 0). */
function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip: EOCD not found');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip: bad central header');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const lh = localOff;
    const lNameLen = buf.readUInt16LE(lh + 26), lExtraLen = buf.readUInt16LE(lh + 28);
    const dataStart = lh + 30 + lNameLen + lExtraLen;
    const data = buf.subarray(dataStart, dataStart + csize);
    if (/\.(?:shp|dbf)$/.test(name)) {
      if (method !== 8 && method !== 0) throw new Error('unsupported TIGER ZIP encoding');
      if (buf.readUInt32LE(p + 24) > DECODED_ENTRY_LIMIT) throw new Error('TIGER ZIP entry exceeds worker budget');
      files.set(name, method === 8 ? zlib.inflateRawSync(data, {maxOutputLength: DECODED_ENTRY_LIMIT}) : Buffer.from(data));
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

/** dBASE III reader returning only the requested fields. */
function readDbf(buf, wanted) {
  const records = buf.readUInt32LE(4);
  const headerLen = buf.readUInt16LE(8);
  const recordLen = buf.readUInt16LE(10);
  const fields = [];
  let off = 1;
  for (let p = 32; p < headerLen - 1 && buf[p] !== 0x0d; p += 32) {
    const name = buf.toString('ascii', p, p + 11).replace(/\0.*$/, '');
    const len = buf[p + 16];
    fields.push({ name, off, len });
    off += len;
  }
  const picks = fields.filter((f) => wanted.includes(f.name));
  const out = new Array(records);
  for (let r = 0; r < records; r++) {
    const base = headerLen + r * recordLen;
    const row = {};
    for (const f of picks) row[f.name] = buf.toString('latin1', base + f.off, base + f.off + f.len).trim();
    out[r] = row;
  }
  return out;
}

/** Shapefile PolyLine reader → array of parts, each a flat [lon, lat, ...] array. */
function readShpPolylines(buf) {
  const shapes = [];
  let p = 100;
  while (p + 8 <= buf.length) {
    const lenWords = buf.readInt32BE(p + 4);
    const start = p + 8;
    const type = buf.readInt32LE(start);
    const parts = [];
    if (type === 3 || type === 13 || type === 23) {
      const numParts = buf.readInt32LE(start + 36);
      const numPoints = buf.readInt32LE(start + 40);
      const partsOff = start + 44;
      const ptsOff = partsOff + numParts * 4;
      for (let k = 0; k < numParts; k++) {
        const a = buf.readInt32LE(partsOff + k * 4);
        const b = k + 1 < numParts ? buf.readInt32LE(partsOff + (k + 1) * 4) : numPoints;
        const flat = new Float64Array((b - a) * 2);
        for (let i = a, j = 0; i < b; i++, j += 2) {
          flat[j] = buf.readDoubleLE(ptsOff + i * 16);
          flat[j + 1] = buf.readDoubleLE(ptsOff + i * 16 + 8);
        }
        parts.push(flat);
      }
    }
    shapes.push(parts);
    p = start + lenWords * 2;
  }
  return shapes;
}

async function fetchCounty(fips) {
  if (!/^\d{5}$/.test(fips)) throw new Error('invalid Census FIPS');
  // Prefer the latest pinned vintage; retain the true source year if a county only exists in an older release.
  let lastErr = null;
  for (const year of [YEAR, 2025, 2024]) {
    const url = `https://www2.census.gov/geo/tiger/TIGER${year}/ROADS/tl_${year}_${fips}_roads.zip`;
    const res = await fetch(url, { signal: AbortSignal.timeout(45_000) });
    if (!res.ok || !res.body) { lastErr = new Error(`HTTP ${res.status} ${url}`); continue; }
    if (Number(res.headers.get('content-length')) > ZIP_LIMIT) { await res.body.cancel(); throw new Error('County ZIP exceeds worker budget'); }
    const reader = res.body.getReader(), chunks = [];
    let size = 0;
    try {
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > ZIP_LIMIT) { await reader.cancel(); throw new Error('County ZIP exceeds worker budget'); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const buf = Buffer.concat(chunks, size);
    if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
      return { buf, year, url };
    }
    lastErr = new Error(`Non-ZIP response from ${url}`);
  }
  throw lastErr ?? new Error(`Could not fetch valid ZIP for ${fips}`);
}

function buildCounty(entry, zipBuf, tigerYear = YEAR) {
  const files = readZip(zipBuf);
  const shpName = [...files.keys()].find((n) => n.endsWith('.shp'));
  const dbfName = [...files.keys()].find((n) => n.endsWith('.dbf'));
  if (!shpName || !dbfName) throw new Error('zip lacks .shp/.dbf');
  const shapes = readShpPolylines(files.get(shpName));
  const attrs = readDbf(files.get(dbfName), ['FULLNAME', 'MTFCC', 'RTTYP']);
  if (shapes.length !== attrs.length) throw new Error(`shape/attr count mismatch ${shapes.length}/${attrs.length}`);

  const strings = [''];
  const stringIdx = new Map([['', 0]]);
  const intern = (s) => { let i = stringIdx.get(s); if (i === undefined) { i = strings.length; strings.push(s); stringIdx.set(s, i); } return i; };
  const nameIdx = [], cls = [], partStart = [0], deltas = [];
  const roadBoxes = [];
  const clsCounts = new Array(8).fill(0);
  let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180, points = 0;
  for (let i = 0; i < shapes.length; i++) {
    const a = attrs[i];
    const c = MTFCC_CLASS[a.MTFCC] ?? 7;
    for (const part of shapes[i]) {
      const n = part.length / 2;
      if (n < 2) continue;
      nameIdx.push(intern(a.FULLNAME || ''));
      cls.push(c);
      clsCounts[c]++;
      let bMinLat = 90, bMaxLat = -90, bMinLon = 180, bMaxLon = -180;
      let prevLat = 0, prevLon = 0;
      for (let j = 0; j < n; j++) {
        const lon = Math.round(part[j * 2] * 1e6), lat = Math.round(part[j * 2 + 1] * 1e6);
        if (j === 0) { deltas.push(lat, lon); } else { deltas.push(lat - prevLat, lon - prevLon); }
        prevLat = lat; prevLon = lon;
        const la = lat / 1e6, lo = lon / 1e6;
        if (la < bMinLat) bMinLat = la; if (la > bMaxLat) bMaxLat = la; if (lo < bMinLon) bMinLon = lo; if (lo > bMaxLon) bMaxLon = lo;
      }
      points += n;
      partStart.push(points);
      roadBoxes.push([bMinLat, bMinLon, bMaxLat, bMaxLon]);
      if (bMinLat < minLat) minLat = bMinLat; if (bMaxLat > maxLat) maxLat = bMaxLat; if (bMinLon < minLon) minLon = bMinLon; if (bMaxLon > maxLon) maxLon = bMaxLon;
    }
  }
  const R = nameIdx.length;
  const cols = Math.max(1, Math.ceil((maxLon - minLon) / CELL_DEG)), rows = Math.max(1, Math.ceil((maxLat - minLat) / CELL_DEG));
  const cellLists = Array.from({ length: cols * rows }, () => []);
  for (let r = 0; r < R; r++) {
    const [a, b, c, d] = roadBoxes[r];
    const x0 = Math.min(cols - 1, Math.floor((b - minLon) / CELL_DEG)), x1 = Math.min(cols - 1, Math.floor((d - minLon) / CELL_DEG));
    const y0 = Math.min(rows - 1, Math.floor((a - minLat) / CELL_DEG)), y1 = Math.min(rows - 1, Math.floor((c - minLat) / CELL_DEG));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) cellLists[y * cols + x].push(r);
  }
  const cellStart = [0], cellRoad = [];
  for (const list of cellLists) { for (const r of list) cellRoad.push(r); cellStart.push(cellRoad.length); }

  const header = {
    format: 'TGR1', version: 1, fips: entry.fips, county: entry.county, metro: entry.metro, rank: entry.rank,
    tigerYear, source: `https://www2.census.gov/geo/tiger/TIGER${tigerYear}/ROADS/tl_${tigerYear}_${entry.fips}_roads.zip`,
    roads: R, points, bbox: [minLat, minLon, maxLat, maxLon], cellDeg: CELL_DEG, cols, rows,
    classCounts: { primary: clsCounts[0], secondary: clsCounts[1], local: clsCounts[2], ramp: clsCounts[3], service: clsCounts[4], vehicularTrail: clsCounts[5], walkway: clsCounts[6], other: clsCounts[7] },
    strings,
  };
  const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const sections = [Uint32Array.from(nameIdx), Uint8Array.from(cls), Uint32Array.from(partStart), Int32Array.from(deltas), Uint32Array.from(cellStart), Uint32Array.from(cellRoad)];
  const parts = [];
  for (const arr of sections) { const b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength); parts.push(b, Buffer.alloc((8 - (b.length % 8)) % 8)); }
  const prefix = Buffer.alloc(8); prefix.write('TGR1', 0, 'ascii'); prefix.writeUInt32LE(headerBytes.length, 4);
  const raw = Buffer.concat([prefix, headerBytes, ...parts]);
  const packed = tgr1RawToTgr2Packed(raw).packed; // lossless TGR2, verified byte-exact against TGR1
  if (!Buffer.from(packedToTgr1Raw(packed)).equals(raw)) throw new Error('lossless round-trip failed');
  return { header, raw, packed, strings: strings.length };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const indexPath = path.join(OUT_DIR, 'index.json');
  const existing = fs.existsSync(indexPath) ? JSON.parse(fs.readFileSync(indexPath, 'utf8')) : { version: 1, source: meta.source, scope: meta.scope, counties: [] };
  // Keep the input manifest as a build catalog, but separately track only chunks
  // whose length AND hash match. Missing catalog rows are never reported as installed.
  const verifiedMap = new Map();
  const catalogOnly = new Map();
  for (const c of existing.counties || []) {
    const abs = path.join(ROOT, 'public', String(c.file || '').replace(/^\/+/, ''));
    let valid = false;
    if (fs.existsSync(abs)) {
      try { const bytes = fs.readFileSync(abs); valid = bytes.length === c.bytes && sha256(bytes) === c.sha256; } catch { valid = false; }
    }
    if (valid) verifiedMap.set(c.fips, c);
    else catalogOnly.set(c.fips, c);
  }
  const args = process.argv.slice(2);
  if (!args.length) throw new Error('Pass explicit five-digit metro county FIPS (or --all on a dedicated data-build host).');
  const metroFips = new Set(meta.metros.map((m) => m.fips));
  // --remaining: every catalogued US county equivalent whose verified chunk is absent (one county file each, never statewide).
  // --concurrency=N (1..6): parallel downloads in ONE process, so index checkpoints stay single-writer.
  const remaining = args.includes('--remaining');
  const limit = Number((args.find((a) => a.startsWith('--limit=')) || '').split('=')[1]) || Infinity;
  const CONCURRENCY = Math.max(1, Math.min(6, Number((args.find((a) => a.startsWith('--concurrency=')) || '').split('=')[1]) || 1));
  const catalogRow = (c) => ({ fips: c.fips, county: c.county, metro: c.metro || c.county, rank: typeof c.rank === 'number' ? c.rank : 9999 });
  const usCatalog = (existing.counties || []).filter((c) => /^\d{5}$/.test(String(c.fips)) && c.country !== 'CA' && c.country !== 'MX');
  // Any county in the Census catalog may be requested explicitly by FIPS (not only the metro list).
  const extras = usCatalog.filter((c) => args.includes(c.fips) && !metroFips.has(c.fips)).map(catalogRow);
  const targets = remaining
    ? usCatalog.filter((c) => !verifiedMap.has(c.fips)).map(catalogRow).slice(0, limit)
    : args.includes('--all') ? meta.metros : [...meta.metros.filter((m) => args.includes(m.fips)), ...extras];
  if (!targets.length) throw new Error('No matching county FIPS (nothing remaining).');
  const failures = [];
  let cursor = 0;
  const flushIndex = () => {
    // Keep catalog metadata, while checkpointing every completed chunk atomically.
    const merged = new Map([...catalogOnly].map(([key, value]) => [key, { ...value, installed: false }]));
    for (const [key, value] of verifiedMap) merged.set(key, { ...value, installed: true });
    const counties = [...merged.values()].sort((a, b) => (a.rank ?? 9999) - (b.rank ?? 9999));
    const tmp = `${indexPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...existing, counties }, null, 1) + '\n');
    fs.renameSync(tmp, indexPath);
  };
  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= targets.length) return;
      const entry = targets[idx];
      if (verifiedMap.has(entry.fips)) continue;
      const t0 = Date.now();
      try {
        const fetched = await fetchCounty(entry.fips);
        const built = buildCounty(entry, fetched.buf, fetched.year);
        if (built.packed.length > OUTPUT_LIMIT) throw new Error('TGR2 exceeds offline county delivery budget');
        const sha = crypto.createHash('sha256').update(built.packed).digest('hex');
        const file = `${entry.fips}.${sha.slice(0, 12)}.tgr.bin`;
        fs.writeFileSync(path.join(OUT_DIR, file), built.packed);
        verifiedMap.set(entry.fips, {
          ...catalogOnly.get(entry.fips), codec: 'TGR2', zopfli: false, availability: 'census-source', state: entry.fips === '11001' ? 'DC' : entry.county.split(', ').at(-1),
          fips: entry.fips, county: entry.county, metro: entry.metro, rank: entry.rank, file: `/tiger/${file}`,
          bytes: built.packed.length, rawBytes: built.raw.length, sha256: sha, roads: built.header.roads, points: built.header.points,
          bbox: built.header.bbox, classCounts: built.header.classCounts, tigerYear: fetched.year, zipBytes: fetched.buf.length, sourceZipSha256: sha256(fetched.buf), country: 'US',
        });
        flushIndex();
        console.log(`${entry.rank}. ${entry.county}: ${built.header.roads.toLocaleString()} road features · ${(built.packed.length / 1048576).toFixed(2)} MiB · ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      } catch (err) {
        failures.push({ fips: entry.fips, county: entry.county, error: String(err.message || err) });
        console.error(`${entry.rank}. ${entry.county}: FAILED ${err.message || err}`);
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  flushIndex();
  const counties = [...verifiedMap.values()];
  const total = counties.reduce((n, c) => n + c.bytes, 0);
  console.log(JSON.stringify({ built: counties.length, totalMiB: +(total / 1048576).toFixed(2), roads: counties.reduce((n, c) => n + c.roads, 0), failures }, null, 2));
  if (failures.length) process.exitCode = 1;
}

main().catch((err) => { console.error(err); process.exit(1); });
