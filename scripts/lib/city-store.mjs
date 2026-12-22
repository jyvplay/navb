/**
 * Lazy city-sector store.
 *
 * Current on-disk layout (since the chunked release):
 *   src/reference/data/geo/cityMainStreets.generated.ts   small index: id/name/bbox/roads + { path, bytes, sha256 }
 *   public/city/<id>.<sha12>.deflate                       one lossless binary blob per city (scripts/lib/city-codec.mjs)
 *   public/city/index.json                                 { version: 1, files: [...] } for the service-worker precache
 *
 * `readCityStore` also understands the three previous formats (inline base64 table, inline JSON strings, legacy array)
 * so every expansion/compression script keeps working on an older checkout; `writeCityStore` always emits the chunked
 * layout. Content is lossless by construction and verified by `node scripts/split-city-sectors.mjs --check`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { encodeCity, decodeCity } from './city-codec.mjs';

export const CITY_PUBLIC_DIR = 'public/city';
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

export function cityChunkFromB64(b64) { return Buffer.from(b64, 'base64'); }
export function decodeCityChunk(buf) { return decodeCity(Buffer.from(buf).toString('base64')); }

/** Returns the parsed index from a chunked-format TS module or null for legacy formats. */
export function readCityIndex(file) {
  const src = fs.readFileSync(file, 'utf8');
  const m = src.match(/CITY_SECTOR_INDEX: CitySectorIndexEntry\[\] = (\[[\s\S]*?\]);\s*\n/);
  if (!m) return null;
  const index = JSON.parse(m[1]);
  return index.length && index[0].asset ? index : null;
}

function publicRoot(file) {
  // Walk up from the generated module to the repository root that owns `public/`.
  let dir = path.dirname(path.resolve(file));
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(dir, 'public'))) return dir;
    dir = path.dirname(dir);
  }
  return process.cwd();
}

export function readCityStore(file) {
  const src = fs.readFileSync(file, 'utf8');
  const index = readCityIndex(file);
  if (index) {
    const root = publicRoot(file);
    return index.map(entry => {
      const buf = fs.readFileSync(path.join(root, 'public', entry.asset.path));
      if (buf.length !== entry.asset.bytes || sha256(buf) !== entry.asset.sha256) throw new Error(`city chunk verification failed: ${entry.asset.path}`);
      const city = decodeCityChunk(buf);
      if (city.id !== entry.id || city.roadMeta.length !== entry.roads) throw new Error(`city chunk/index mismatch: ${entry.id}`);
      return city;
    });
  }
  const bin = src.match(/CITY_SECTOR_BIN: Record<string, string> = (\{[\s\S]*?\});\s*\n/);
  if (bin) { const obj = JSON.parse(bin[1]); return Object.values(obj).map(decodeCity); }
  const m = src.match(/CITY_SECTOR_JSON: Record<string, string> = (\{[\s\S]*\});\s*\n/);
  if (m) { const obj = JSON.parse(m[1]); return Object.values(obj).map(j => JSON.parse(j)); }
  const old = src.match(/CITY_MAIN_STREET_SECTORS[^=]*=\s*(\[[\s\S]*\]);?\s*$/); // legacy array format
  if (!old) throw new Error('unrecognised city store format');
  return JSON.parse(old[1]);
}

export function writeCityStore(file, list, banner) {
  const root = publicRoot(file);
  const outDir = path.join(root, CITY_PUBLIC_DIR);
  fs.mkdirSync(outDir, { recursive: true });
  const keep = new Set();
  const index = [];
  let bytes = 0, rawBytes = 0;
  for (const c of list) {
    if (!/^[a-z0-9_-]{1,60}$/.test(c.id)) throw new Error(`invalid city id ${c.id}`);
    const b64 = encodeCity(c);
    const buf = cityChunkFromB64(b64);
    const hash = sha256(buf);
    const name = `${c.id}.${hash.slice(0, 12)}.deflate`;
    fs.writeFileSync(path.join(outDir, name), buf);
    keep.add(name);
    bytes += buf.length;
    rawBytes += Buffer.byteLength(JSON.stringify(c));
    index.push({ id: c.id, name: c.name, bbox: c.bbox, roads: c.roadMeta.length, asset: { path: `/city/${name}`, bytes: buf.length, sha256: hash } });
  }
  for (const stale of fs.readdirSync(outDir)) if (stale.endsWith('.deflate') && !keep.has(stale)) fs.unlinkSync(path.join(outDir, stale));
  fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify({ version: 1, files: index.map(e => e.asset.path) }, null, 2) + '\n');
  const totals = { sectors: index.length, roads: index.reduce((n, e) => n + e.roads, 0), bytes, rawJsonBytes: rawBytes };
  fs.writeFileSync(file, `/* eslint-disable */
// AUTO-GENERATED — ${banner}
// Real OpenStreetMap (ODbL) named arterials. Each city is one lossless deflate+varint chunk under public/city/
// (scripts/lib/city-codec.mjs); chunks are fetched on demand, SHA-256 verified and decoded only while in view, so
// neither the JavaScript bundle nor RAM carries cities that are not being used (see src/reference/engine/cityStore.ts).
export interface CitySectorAsset { path: string; bytes: number; sha256: string }
export interface CitySectorIndexEntry { id: string; name: string; bbox: [number, number, number, number]; roads: number; asset: CitySectorAsset }
export const CITY_SECTOR_INDEX: CitySectorIndexEntry[] = ${JSON.stringify(index)};
export const CITY_STORE_TOTALS = ${JSON.stringify(totals)};
`);
  return { index, totals };
}
