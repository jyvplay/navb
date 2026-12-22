#!/usr/bin/env node
/**
 * Lossless client-bundle compaction of the large bundled geodata modules.
 *
 * Uses Zopfli raw-DEFLATE plus optional reversible byte-plane delta-shuffle on multi-byte
 * typed-array columns (nodes, from, to, name, len, gn, comp). Decoded bytes are asserted
 * bit-identical to the pre-pack columns; `docs/geo-pack-receipt.json` records SHA-256 digests
 * and `scripts/test-geo-pack.mjs` re-verifies every module.
 *
 *   node scripts/pack-geo-modules.mjs [--repack]
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';

const DIR = 'src/reference/data/geo';
const RECEIPT = 'docs/geo-pack-receipt.json';
const MARK = 'packed by scripts/pack-geo-modules.mjs';
const REPACK = process.argv.includes('--repack');
const sha = (b) => createHash('sha256').update(b).digest('hex');
const receipt = fs.existsSync(RECEIPT) ? JSON.parse(fs.readFileSync(RECEIPT, 'utf8')) : {};

function deflate(buf) {
  let best = deflateRawSync(buf, { level: 9 });
  const r = spawnSync('python3', ['scripts/compact-zopfli.py'], { input: best, maxBuffer: 256 << 20 });
  if (r.status === 0 && r.stdout.length && r.stdout.length < best.length && inflateRawSync(r.stdout).equals(buf)) best = r.stdout;
  if (!inflateRawSync(best).equals(buf)) throw new Error('DEFLATE round-trip mismatch');
  return best;
}

function deltaShuffleEncode(raw, stride) {
  if (stride <= 1 || raw.length < stride) return Buffer.from(raw);
  const d = Buffer.allocUnsafe(raw.length);
  for (let i = 0; i < stride; i++) d[i] = raw[i];
  for (let i = stride; i < raw.length; i++) d[i] = (raw[i] - raw[i - stride]) & 0xff;
  const out = Buffer.allocUnsafe(raw.length);
  const count = Math.floor(raw.length / stride);
  let p = 0;
  for (let lane = 0; lane < stride; lane++) {
    for (let k = 0; k < count; k++) out[p++] = d[k * stride + lane];
  }
  for (let i = count * stride; i < raw.length; i++) out[p++] = d[i];
  return out;
}

function deltaShuffleDecode(sh, stride) {
  if (stride <= 1 || sh.length < stride) return Buffer.from(sh);
  const out = Buffer.allocUnsafe(sh.length);
  const count = Math.floor(sh.length / stride);
  let p = 0;
  for (let lane = 0; lane < stride; lane++) {
    for (let k = 0; k < count; k++) out[k * stride + lane] = sh[p++];
  }
  for (let i = count * stride; i < sh.length; i++) out[i] = sh[i];
  for (let i = stride; i < out.length; i++) out[i] = (out[i] + out[i - stride]) & 0xff;
  return out;
}

const b64 = (b) => Buffer.from(b).toString('base64');
const text = (s) => Buffer.from(s, 'utf8');
function parseJsString(literal) {
  const v = JSON.parse(literal);
  if (JSON.stringify(v) !== literal) throw new Error('string literal is not canonical JSON; refusing lossy repack');
  return v;
}
const HELPER = "import { inflateB64, inflateB64DeltaShuffle, inflateB64Text } from './packedPayload';";
function write(name, src, before, extra) {
  const after = Buffer.byteLength(src);
  fs.writeFileSync(`${DIR}/${name}.generated.ts`, src);
  receipt[name] = { ...extra, moduleBytesBefore: before, moduleBytesAfter: after, savedPct: +(100 * (1 - after / before)).toFixed(2) };
  console.log(`${name}: ${before} -> ${after} B (${receipt[name].savedPct}% smaller module source)`);
}

// 1) Natural Earth NA road network (typed-array columns with optional reversible byte-plane delta-shuffle)
{
  const name = 'naRoadNetwork', f = `${DIR}/${name}.generated.ts`, s = fs.readFileSync(f, 'utf8');
  const CANDIDATE_STRIDES = { nodes: [0, 8, 4], from: [0, 4], to: [0, 4], name: [0, 2], flags: [0], country: [0], len: [0, 2], gn: [0, 2], geom: [0], comp: [0, 4] };
  if (!s.includes(MARK)) {
    const cols = {}, strides = {}, meta = {};
    const block = s.match(/export const NA_ROADNET_B64 = \{([\s\S]*?)\n\};/);
    for (const m of block[1].matchAll(/^\s+(\w+): "([A-Za-z0-9+/=]*)",?$/gm)) {
      const col = m[1], raw = Buffer.from(m[2], 'base64');
      let bestPacked = null, bestStride = 0;
      for (const st of CANDIDATE_STRIDES[col] || [0]) {
        const pre = st > 1 ? deltaShuffleEncode(raw, st) : raw;
        const packed = deflate(pre);
        const check = st > 1 ? deltaShuffleDecode(inflateRawSync(packed), st) : inflateRawSync(packed);
        assert.ok(check.equals(raw), `lossless check failed on ${col} stride=${st}`);
        if (!bestPacked || packed.length < bestPacked.length) { bestPacked = packed; bestStride = st; }
      }
      cols[col] = b64(bestPacked);
      strides[col] = bestStride;
      meta[col] = { rawBytes: raw.length, rawSha256: sha(raw), stride: bestStride, packedBytes: bestPacked.length };
    }
    const head = s.slice(0, s.indexOf('export const NA_ROADNET_B64')).replace(/\* Binary payload[^\n]*\n/, '* Binary payload: delta-shuffled Zopfli raw-DEFLATE columns (see docs/geo-pack-receipt.json); decoded lazily on first use (engine/naRoadGraph.ts). */\n');
    const body = `${HELPER}\n/* ${MARK}; decoded bytes are identical to the pre-pack columns. */\nconst Z = ${JSON.stringify(cols)} as const;\nconst S: Record<keyof typeof Z, number> = ${JSON.stringify(strides)};\nexport type NaRoadnetColumn = keyof typeof Z;\nexport function naRoadnetColumn(name: NaRoadnetColumn): Uint8Array { return S[name] > 1 ? inflateB64DeltaShuffle(Z[name], S[name]) : inflateB64(Z[name]); }\n`;
    write(name, head + body, Buffer.byteLength(s), { columns: meta });
  }
}

// Re-tighten existing packed single-stream modules with Zopfli when --repack is passed
if (REPACK) {
  for (const mod of ['naNatural', 'naPlaces', 'nearbyPois', 'corridorElevations', 'basemap']) {
    const f = `${DIR}/${mod}.generated.ts`;
    if (!fs.existsSync(f) || !receipt[mod]) continue;
    const s = fs.readFileSync(f, 'utf8');
    const m = s.match(/const (Z|ZL) = "([A-Za-z0-9+/=]*)";/);
    if (!m) continue;
    const oldPacked = Buffer.from(m[2], 'base64');
    const raw = inflateRawSync(oldPacked);
    assert.equal(sha(raw), receipt[mod].rawSha256, `${mod} receipt pre-check`);
    const tighter = deflate(raw);
    assert.ok(inflateRawSync(tighter).equals(raw), `${mod} lossless check`);
    if (tighter.length < oldPacked.length) {
      const next = s.replace(`const ${m[1]} = "${m[2]}";`, `const ${m[1]} = "${b64(tighter)}";`);
      const before = receipt[mod].moduleBytesBefore || Buffer.byteLength(s);
      write(mod, next, before, { ...receipt[mod] });
    }
  }
}

// 2) Natural Earth / GNIS natural features (text)
{
  const name = 'naNatural', f = `${DIR}/${name}.generated.ts`, s = fs.readFileSync(f, 'utf8');
  if (!s.includes(MARK)) {
    const m = s.match(/export const NA_NATURAL_TEXT = ("(?:[^"\\]|\\.)*");/);
    const raw = text(parseJsString(m[1]));
    const head = s.slice(0, s.indexOf('export const NA_NATURAL_TEXT'));
    const body = `${HELPER}\n/* ${MARK}; raw-DEFLATE of the original UTF-8 text. */\nconst Z = ${JSON.stringify(b64(deflate(raw)))};\nexport function naNaturalText(): string { return inflateB64Text(Z); }\n`;
    write(name, head + body, s.length, { rawBytes: raw.length, rawSha256: sha(raw) });
  }
}
// 3) GeoNames populated places (text)
{
  const name = 'naPlaces', f = `${DIR}/${name}.generated.ts`, s = fs.readFileSync(f, 'utf8');
  if (!s.includes(MARK)) {
    const m = s.match(/export const NA_PLACES_TEXT = ("(?:[^"\\]|\\.)*");/);
    const raw = text(parseJsString(m[1]));
    const head = s.slice(0, s.indexOf('export const NA_PLACES_TEXT'));
    const body = `${HELPER}\n/* ${MARK}; raw-DEFLATE of the original UTF-8 text. */\nconst Z = ${JSON.stringify(b64(deflate(raw)))};\nexport function naPlacesText(): string { return inflateB64Text(Z); }\n`;
    write(name, head + body, s.length, { rawBytes: raw.length, rawSha256: sha(raw) });
  }
}
// 4) Bundled nearby POIs (JSON array)
{
  const name = 'nearbyPois', f = `${DIR}/${name}.generated.ts`, s = fs.readFileSync(f, 'utf8');
  if (!s.includes(MARK)) {
    const m = s.match(/export const BUNDLED_NEARBY_POIS: PackedNearbyPoi\[\] = (\[[\s\S]*\]);\s*$/);
    const rows = JSON.parse(m[1]);
    const raw = text(JSON.stringify(rows));
    const head = s.slice(0, s.indexOf('export const BUNDLED_NEARBY_POIS'));
    const body = `${HELPER}\n/* ${MARK}; raw-DEFLATE of JSON.stringify(rows). */\nconst Z = ${JSON.stringify(b64(deflate(raw)))};\nexport function bundledNearbyPois(): PackedNearbyPoi[] { return JSON.parse(inflateB64Text(Z)) as PackedNearbyPoi[]; }\n`;
    write(name, head + body, s.length, { rows: rows.length, rawBytes: raw.length, rawSha256: sha(raw) });
  }
}
// 5) Continental corridor elevations (JSON map)
{
  const name = 'corridorElevations', f = `${DIR}/${name}.generated.ts`, s = fs.readFileSync(f, 'utf8');
  if (!s.includes(MARK)) {
    const m = s.match(/export const CORRIDOR_ELEVATIONS: Record<number, \[number, string\]> = (\{[\s\S]*\});\s*$/);
    const obj = JSON.parse(m[1]);
    const raw = text(JSON.stringify(obj));
    const head = s.slice(0, s.indexOf('export const CORRIDOR_ELEVATIONS'));
    const body = `${HELPER}\n/* ${MARK}; raw-DEFLATE of JSON.stringify(CORRIDOR_ELEVATIONS). */\nconst Z = ${JSON.stringify(b64(deflate(raw)))};\nlet _cache: Record<number, [number, string]> | null = null;\nexport function corridorElevations(): Record<number, [number, string]> { return (_cache ??= JSON.parse(inflateB64Text(Z)) as Record<number, [number, string]>); }\nexport const CORRIDOR_ELEVATIONS: Record<number, [number, string]> = new Proxy({} as Record<number, [number, string]>, { get: (_, k) => corridorElevations()[k as unknown as number], has: (_, k) => k in corridorElevations(), ownKeys: () => Reflect.ownKeys(corridorElevations()), getOwnPropertyDescriptor: (_, k) => Reflect.getOwnPropertyDescriptor(corridorElevations(), k) });\n`;
    write(name, head + body, s.length, { entries: Object.keys(obj).length, rawBytes: raw.length, rawSha256: sha(raw) });
  }
}
// 6) Natural Earth global basemap layers & labels
{
  const name = 'basemap', f = `${DIR}/${name}.generated.ts`, s = fs.readFileSync(f, 'utf8');
  if (!s.includes(MARK)) {
    const layersMatch = s.match(/export const GEO_LAYERS: Record<'landLo'\|'landHi'\|'borders'\|'states'\|'lakes'\|'rivers'\|'parks', EncodedLayer> = (\{[\s\S]*?\});\n/);
    const layersObj = JSON.parse(layersMatch[1]);
    const rawLayers = text(JSON.stringify(layersObj));
    const head = s.slice(0, s.indexOf('export const GEO_LAYERS:'));
    const tail = s.slice(s.indexOf('\nexport const COUNTRY_LABELS:'));
    const body = `${HELPER}\n/* ${MARK}; raw-DEFLATE of GEO_LAYERS. */\nconst ZL = ${JSON.stringify(b64(deflate(rawLayers)))};\nlet _layers: Record<'landLo'|'landHi'|'borders'|'states'|'lakes'|'rivers'|'parks', EncodedLayer> | null = null;\nexport function geoLayers(): Record<'landLo'|'landHi'|'borders'|'states'|'lakes'|'rivers'|'parks', EncodedLayer> { return (_layers ??= JSON.parse(inflateB64Text(ZL)) as Record<'landLo'|'landHi'|'borders'|'states'|'lakes'|'rivers'|'parks', EncodedLayer>); }\nexport const GEO_LAYERS: Record<'landLo'|'landHi'|'borders'|'states'|'lakes'|'rivers'|'parks', EncodedLayer> = new Proxy({} as Record<'landLo'|'landHi'|'borders'|'states'|'lakes'|'rivers'|'parks', EncodedLayer>, { get: (_, k) => geoLayers()[k as keyof typeof _layers], ownKeys: () => Reflect.ownKeys(geoLayers()), getOwnPropertyDescriptor: (_, k) => Reflect.getOwnPropertyDescriptor(geoLayers(), k) });`;
    write(name, head + body + tail, s.length, { rawBytes: rawLayers.length, rawSha256: sha(rawLayers) });
  }
}
fs.writeFileSync(RECEIPT, JSON.stringify(receipt, null, 2) + '\n');
console.log('receipt ->', RECEIPT);
