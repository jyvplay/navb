#!/usr/bin/env -S node --import tsx
/** Refresh selected reference metros into hash-addressed, lossless city packs. OSM (ODbL); no class-defaulted lanes.
 * node --import tsx scripts/rebuild-city-packs.mjs city_den city_was
 * OVERPASS_URL can point to a maintained private instance. Public requests are small and sequential.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readCityIndex } from './lib/city-store.mjs';
import { encodeCity, decodeCity } from './lib/city-codec.mjs';
import { osmLaneEvidence, osmMotorDirection } from '../src/reference/engine/osmEvidence.ts';
import { controlKind } from './lib/lanes.mjs';

const modulePath = 'src/reference/data/geo/cityMainStreets.generated.ts';
const publicDir = 'public/city';
const cacheDir = '.cache/overpass';
const receiptsPath = `${publicDir}/rebuild-sources.json`;
const sourceName = '© OpenStreetMap contributors (ODbL) via Overpass; reference bounds, fresh build, not original payloads';
const defaultProviders = ['https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass-api.de/api/interpreter'];
const providers = process.env.OVERPASS_URL ? [process.env.OVERPASS_URL] : defaultProviders;
const catalog = readCityIndex(modulePath);
if (!catalog) throw new Error('Reference city catalog missing');
const ids = [...new Set(process.argv.slice(2))];
if (!ids.length || ids.some(id => !catalog.some(c => c.id === id))) throw new Error('Provide exact city IDs from the reference index.');
await fs.mkdir(cacheDir, { recursive: true });
await fs.mkdir(publicDir, { recursive: true });
const receipts = existsSync(receiptsPath) ? JSON.parse(await fs.readFile(receiptsPath, 'utf8')) : {};
const sha = buf => createHash('sha256').update(buf).digest('hex');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const classOrder = 'ABCDE12345';

async function readSource(entry) {
  const file = `${cacheDir}/${entry.id}_rebuild.json`;
  if (existsSync(file)) return JSON.parse(await fs.readFile(file, 'utf8'));
  const roads = `motorway|trunk|primary|secondary|tertiary${entry.id.endsWith('_loc') ? '|residential|unclassified|living_street' : ''}`;
  const box = entry.bbox.join(',');
  const q = `[out:json][timeout:35];way[highway~"^(${roads}|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$"](${box});out geom;node[highway~"^(traffic_signals|stop|give_way)$"](${box});out;`;
  const failures = [];
  for (const ep of providers) {
    try {
      const url = new URL(ep); url.searchParams.set('data', q);
      const r = await fetch(url, { signal: AbortSignal.timeout(45_000), headers: { Accept: 'application/json', 'User-Agent': 'AdvOSM-WatchNav/1.0 regional map build' } });
      if (!r.ok) throw Error(`HTTP ${r.status}`);
      const data = await r.json();
      if (data.remark || !Array.isArray(data.elements) || !data.elements.some(el => el.type === 'way')) throw Error('No complete road response');
      const record = { uri: ep, query: q, osmSnapshot: data.osm3s?.timestamp_osm_base ?? null, elements: data.elements };
      await fs.writeFile(file, JSON.stringify(record));
      return record;
    } catch (e) { failures.push(`${new URL(ep).hostname}: ${e.message}`); }
  }
  throw Error(failures.join('; '));
}

function compile(entry, data) {
  const [s, w, n, e] = entry.bbox;
  const cLat = +(0.5 * (n + s)).toFixed(5), cLon = +(0.5 * (w + e)).toFixed(5);
  const strings = [''], interned = new Map([['', 0]]);
  const intern = raw => {
    const value = String(raw ?? '').replace(/\0/g, '').trim();
    if (!interned.has(value)) { interned.set(value, strings.length); strings.push(value); }
    return interned.get(value);
  };
  const base64 = a => Buffer.from(Int16Array.from(a).buffer).toString('base64');
  const q = p => p && Number.isFinite(p.lat) && Number.isFinite(p.lon)
    ? [Math.round((p.lat - cLat) * 1e5), Math.round((p.lon - cLon) * 1e5)] : null;
  const coords = [], roadMeta = [], roadOsmIds = [], controls = [], truth = [];
  const pointsValid = p => p && Math.abs(p[0]) <= 32767 && Math.abs(p[1]) <= 32767;
  for (const record of data.elements.sort((a, b) => a.id - b.id)) {
    const t = record.tags ?? {};
    if (record.type === 'node') {
      const loc = q(record), kind = controlKind(t);
      if (kind && pointsValid(loc)) { controls.push(...loc, kind); truth.push({ type: 'node', id: record.id, lat: record.lat, lon: record.lon, tags: t }); }
      continue;
    }
    if (record.type !== 'way' || !Number.isSafeInteger(record.id) || !Array.isArray(record.geometry)) continue;
    if (/^(?:no|private)$/.test(t.motorcar ?? t.motor_vehicle ?? t.vehicle ?? t.access ?? '')) continue;
    const direction = osmMotorDirection(t);
    if (direction === null) continue;
    const pts = record.geometry.map(q);
    if (pts.length < 2 || !pts.every(pointsValid)) continue;
    const distinct = pts.filter(([y,x], i) => i === 0 || y !== pts[i - 1][0] || x !== pts[i - 1][1]);
    if (distinct.length < 2) continue;
    const fwd = osmLaneEvidence(t, 1, record.id), bwd = osmLaneEvidence(t, -1, record.id);
    const evidence = [fwd.turnLanes ?? '', bwd.turnLanes ?? '', fwd.lanes || '', bwd.lanes || '', fwd.lanesTotal ?? bwd.lanesTotal ?? ''];
    const hw = t.highway;
    const cls = /^(motorway|trunk)/.test(hw) ? 'A' : /^primary/.test(hw) ? 'B' : /^secondary/.test(hw) ? 'C' : /^tertiary/.test(hw) ? 'D' : 'E';
    const flags = (direction === 1 ? 1 : direction === -1 ? 2 : 0) | (t.bridge && t.bridge !== 'no' ? 4 : 0) | (hw.endsWith('_link') ? 8 : 0);
    const max = /^\s*(\d+(?:\.\d+)?)\s*(mph|km\/h|kph)?\s*$/i.exec(t.maxspeed ?? '');
    const speed = max ? Math.round(Number(max[1]) * (max[2]?.toLowerCase() === 'mph' ? 1.609344 : 1)) : 0;
    for (const xy of distinct) coords.push(...xy);
    roadMeta.push([distinct.length, classOrder.indexOf(cls), 0, intern(t.name), intern(t.ref), intern(t.destination), 0,
      fwd.lanes || 0, intern(evidence.some(Boolean) ? evidence.join('\u0001') : ''), flags, speed]);
    roadOsmIds.push(record.id);
    truth.push({ type: 'way', id: record.id, tags: { lanes: t.lanes, lf: t['lanes:forward'], lb: t['lanes:backward'], tl: t['turn:lanes'], tlf: t['turn:lanes:forward'], tlb: t['turn:lanes:backward'] } });
  }
  const city = { id: entry.id, name: entry.name, subtitle: 'OSM main streets · bounded planning detail', cLat, cLon,
    bbox: entry.bbox, strings, roadCoordsB64: base64(coords), roadMeta, roadOsmIds, bldgCoordsB64: '', bldgMeta: [],
    waterCoordsB64: '', waterMeta: [], pois: [], controlsB64: base64(controls), controlsSurveyed: true, sourceSnapshot: data.osmSnapshot };
  if (!city.roadMeta.length) throw new Error('Empty usable city pack');
  return { city, truth };
}

async function checkpoint() {
  // Keep missing reference rows so a later turn can recover them without guessing coverage.
  for (const row of catalog) row.installed = existsSync(`public${row.asset.path}`);
  const live = catalog.filter(r => r.installed);
  const totals = { sectors: catalog.length, installed: live.length, roads: live.reduce((n, r) => n + r.roads, 0),
    bytes: live.reduce((n, r) => n + r.asset.bytes, 0), rawJsonBytes: live.reduce((n, r) => n + (receipts[r.id]?.jsonBytes ?? 0), 0) };
  const original = await fs.readFile(modulePath, 'utf8');
  const header = original.split('export const CITY_SECTOR_INDEX:')[0].replace('roads: number; asset:', 'roads: number; installed?: boolean; asset:');
  const files = { [modulePath]: `${header}export const CITY_SECTOR_INDEX: CitySectorIndexEntry[] = ${JSON.stringify(catalog)};\nexport const CITY_STORE_TOTALS = ${JSON.stringify(totals)};\n`,
    [`${publicDir}/index.json`]: JSON.stringify({ version: 1, files: catalog.map(e => e.asset.path), installedFiles: live.map(e => e.asset.path) }, null, 2) + '\n',
    [receiptsPath]: JSON.stringify(receipts, null, 2) + '\n' };
  for (const [file, content] of Object.entries(files)) { await fs.writeFile(`${file}.tmp`, content); await fs.rename(`${file}.tmp`, file); }
}

let failed = 0;
for (const id of ids) {
  const entry = catalog.find(row => row.id === id);
  try {
    const data = await readSource(entry);
    const { city, truth } = compile(entry, data);
    const payload = encodeCity(city);
    const previousPath = entry.asset.path;
    assert.deepEqual(decodeCity(payload), city, 'byte-packed city must preserve every field');
    const bytes = Buffer.from(payload, 'base64'), digest = sha(bytes);
    const file = `${id}.${digest.slice(0, 12)}.bin`;
    await fs.writeFile(`${publicDir}/${file}`, bytes);
    await fs.writeFile(`${cacheDir}/${id}_truth.json`, JSON.stringify(truth));
    entry.roads = city.roadMeta.length;
    entry.asset = { path: `/city/${file}`, bytes: bytes.length, sha256: digest };
    receipts[id] = { source: sourceName, endpoint: data.uri, query: data.query, osmSnapshot: data.osmSnapshot,
      sha256: digest, file, roadFeatures: entry.roads, jsonBytes: Buffer.byteLength(JSON.stringify(city)), compressedBytes: bytes.length, v3Bytes: Buffer.byteLength(encodeCity(city, 3), 'base64') };
    await checkpoint();
    if (previousPath !== entry.asset.path && /^\/city\/[a-z0-9_.-]+\.(?:deflate|bin)$/.test(previousPath)) await fs.rm(`public${previousPath}`, { force: true });
    console.log(`${id}: ${entry.roads} ways, ${receipts[id].jsonBytes} JSON bytes → ${bytes.length} compressed`);
  } catch (error) { failed++; console.error(`${id}: ${error.message}`); }
  await sleep(1250);
}
if (failed) process.exitCode = 1;
