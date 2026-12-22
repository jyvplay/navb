#!/usr/bin/env node
/**
 * fetch-sector-truth.mjs — replaces every class-defaulted lane value in the bundled sectors with what OpenStreetMap
 * actually records, per travel direction, and adds the real stop-sign / traffic-signal / give-way nodes.
 *
 * Per sector one Overpass request:  ways tagged lanes / turn:lanes(:forward|:backward) / lanes:forward|backward in
 * the sector bbox, reduced with `convert` to id + those tags (tiny payload); plus highway=traffic_signals|stop|give_way
 * nodes. Cached in .cache/overpass/<id>_truth.json. Ways without any lane tag get lanes = 0 (unknown) — honest.
 *   node scripts/fetch-sector-truth.mjs [--only=city_den,golden_i70] [--max=50] [--hd]
 */
import fs from 'node:fs'; import path from 'node:path';
import { readCityIndex, readCityStore, writeCityStore } from './lib/city-store.mjs';
import { laneSpec, controlKind } from './lib/lanes.mjs';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const CITY_FILE = path.join(ROOT, 'src/reference/data/geo/cityMainStreets.generated.ts');
const HD_FILE = path.join(ROOT, 'src/reference/data/geo/advosmSectors.generated.ts');
const CACHE = path.join(ROOT, '.cache/overpass'); fs.mkdirSync(CACHE, { recursive: true });
const args = Object.fromEntries(process.argv.slice(2).map(a => { const m = a.match(/^--([^=]+)=(.*)$/); return m ? [m[1], m[2]] : [a.replace(/^--/, ''), true]; }));
const ONLY = args.only ? new Set(String(args.only).split(',')) : null; const MAX = Number(args.max ?? 999);
/** --shard=k/n: this worker fetches sectors k, k+n, … into the cache only (no store write) — run n workers in parallel,
 *  one per public mirror, then `--apply-cached` once. --cache-only: fetch without writing the store. */
const SHARD = args.shard ? String(args.shard).split('/').map(Number) : null;
const CACHE_ONLY = Boolean(args['cache-only'] || SHARD); const APPLY_CACHED = Boolean(args['apply-cached']);
const ALL_ENDPOINTS = ['https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass-api.de/api/interpreter'];
const ENDPOINTS = SHARD ? [...ALL_ENDPOINTS.slice(SHARD[0] % ALL_ENDPOINTS.length), ...ALL_ENDPOINTS.slice(0, SHARD[0] % ALL_ENDPOINTS.length)] : ALL_ENDPOINTS;
const SCALE = 100000; const sleep = ms => new Promise(r => setTimeout(r, ms));
async function overpass(q, label) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const ep = ENDPOINTS[attempt % ENDPOINTS.length];
    try {
      const res = await fetch(ep, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': 'AdvOSMWatchNav/26.22 (lane+signal truth pass; contact via repo)' }, body: `data=${encodeURIComponent(q)}`, signal: AbortSignal.timeout(90000) });
      if (res.ok) { const j = await res.json(); if (Array.isArray(j.elements)) return j.elements; }
      else if (res.status === 429 || res.status === 504 || res.status === 406) await sleep(12000 * (attempt + 1));
    } catch { await sleep(4000 * (attempt + 1)); }
  }
  console.log(`  ${label}: all endpoints failed`); return null;
}
async function fetchTruth(sec) {
  const f = path.join(CACHE, `${sec.id}_truth.json`);
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  const [s, w, n, e] = sec.bbox; const bb = `${(s - 0.002).toFixed(4)},${(w - 0.002).toFixed(4)},${(n + 0.002).toFixed(4)},${(e + 0.002).toFixed(4)}`;
  const q = `[out:json][timeout:80];(way["highway"]["lanes"](${bb});way["highway"]["turn:lanes"](${bb});way["highway"]["turn:lanes:forward"](${bb});way["highway"]["turn:lanes:backward"](${bb});way["highway"]["lanes:forward"](${bb});way["highway"]["lanes:backward"](${bb}););convert way ::id=id(),hw=t["highway"],lanes=t["lanes"],lf=t["lanes:forward"],lb=t["lanes:backward"],tl=t["turn:lanes"],tlf=t["turn:lanes:forward"],tlb=t["turn:lanes:backward"],ow=t["oneway"],jr=t["junction"];out;node["highway"~"^(traffic_signals|stop|give_way)$"](${bb});out;`;
  const els = await overpass(q, sec.id);
  if (els) fs.writeFileSync(f, JSON.stringify(els));
  return els;
}
function apply(sec, els) {
  const byId = new Map(); const controls = [];
  for (const el of els) {
    if (el.type === 'way' && el.tags) byId.set(el.id, el.tags);
    else if (el.type === 'node' && el.tags && el.lat !== undefined) { const k = controlKind(el.tags); if (k) controls.push([el.lat, el.lon, k]); }
  }
  const pool = sec.strings; const pmap = new Map(pool.map((s, i) => [s, i]));
  const intern = s => { const c = (s || '').slice(0, 120); const e = pmap.get(c); if (e !== undefined) return e; pool.push(c); pmap.set(c, pool.length - 1); return pool.length - 1; };
  let withLanes = 0, withTurn = 0;
  sec.roadMeta.forEach((m, i) => {
    const id = sec.roadOsmIds?.[i]; const t = id !== undefined ? byId.get(id) : undefined;
    const flags = m[9];
    const tags = t ? { highway: t.hw, lanes: t.lanes, 'lanes:forward': t.lf, 'lanes:backward': t.lb, 'turn:lanes': t.tl, 'turn:lanes:forward': t.tlf, 'turn:lanes:backward': t.tlb, oneway: t.ow || ((flags & 1) ? 'yes' : (flags & 2) ? '-1' : undefined), junction: t.jr } : { oneway: (flags & 1) ? 'yes' : (flags & 2) ? '-1' : undefined };
    const prev = sec.strings[m[8]] || '';
    if (!t && !id && prev && !prev.includes('\u0001')) {
      // Legacy sector without OSM way ids: keep its real forward turn:lanes string; lanes = its lane count.
      const n = prev.split('|').length; m[7] = n; m[8] = intern([prev, '', String(n), '', ''].join('\u0001'));
      withLanes++; withTurn++; return;
    }
    const ls = laneSpec(tags);
    m[7] = ls.lanesF; m[8] = intern(ls.spec);
    if (ls.lanesF || ls.lanesB || ls.total) withLanes++; if (ls.tlF || ls.tlB) withTurn++;
  });
  const q = v => Math.max(-32767, Math.min(32767, Math.round(v * SCALE)));
  const arr = []; for (const [la, lo, k] of controls) { const y = q(la - sec.cLat), x = q(lo - sec.cLon); if (Math.abs(y) < 32767 && Math.abs(x) < 32767) arr.push(y, x, k); }
  sec.controlsB64 = Buffer.from(new Int16Array(arr).buffer).toString('base64'); sec.controlsSurveyed = true;
  return { withLanes, withTurn, controls: arr.length / 3, roads: sec.roadMeta.length };
}
let done = 0; const stats = [];
if (!args.hd) {
  // Cache-only mode needs only IDs and bboxes. Loading every catalogue payload
  // fails when the uninstalled 164 city binaries are absent.
  const list = CACHE_ONLY ? readCityIndex(CITY_FILE) : readCityStore(CITY_FILE);
  if (!list) throw new Error('City catalog unavailable');
  let idx = -1;
  for (const sec of list) {
    idx++;
    if (SHARD && idx % SHARD[1] !== SHARD[0]) continue;
    const cached = fs.existsSync(path.join(CACHE, `${sec.id}_truth.json`));
    if (APPLY_CACHED) { if (!cached) continue; } else if (sec.controlsSurveyed && !CACHE_ONLY) continue;
    if (CACHE_ONLY && cached) continue;
    if ((ONLY && !ONLY.has(sec.id)) || done >= MAX) continue;
    process.stdout.write(`${sec.id}… `);
    const t0 = Date.now();
    const els = await fetchTruth(sec); if (!els) { console.log('SKIP'); continue; }
    if (CACHE_ONLY) { console.log(`cached (${((Date.now() - t0) / 1000).toFixed(1)} s)`); done++; await sleep(600); continue; }
    const st = apply(sec, els); stats.push({ id: sec.id, ...st }); done++;
    console.log(`lanes ${st.withLanes}/${st.roads} · turn:lanes ${st.withTurn} · controls ${st.controls}`);
    if (!APPLY_CACHED) { writeCityStore(CITY_FILE, list, 'build-city-streets.mjs + expand-* + fetch-sector-truth.mjs (real lanes per direction, real stop/signal nodes)'); await sleep(1200); }
  }
  if (APPLY_CACHED) writeCityStore(CITY_FILE, list, 'build-city-streets.mjs + expand-* + fetch-sector-truth.mjs (real lanes per direction, real stop/signal nodes)');
} else {
  const src = fs.readFileSync(HD_FILE, 'utf8');
  const m = src.match(/export const BUILTIN_ADVOSM_SECTORS: EncodedAdvOsmSector\[\] = (\[[\s\S]*?\]);\n/);
  const list = JSON.parse(m[1]);
  for (const sec of list) {
    if (sec.controlsSurveyed || (ONLY && !ONLY.has(sec.id)) || done >= MAX) continue;
    process.stdout.write(`${sec.id}… `);
    const els = await fetchTruth(sec); if (!els) { console.log('SKIP'); continue; }
    const st = apply(sec, els); stats.push({ id: sec.id, ...st }); done++;
    console.log(`lanes ${st.withLanes}/${st.roads} · turn:lanes ${st.withTurn} · controls ${st.controls}`);
    await sleep(1200);
  }
  fs.writeFileSync(HD_FILE, src.replace(m[0], `export const BUILTIN_ADVOSM_SECTORS: EncodedAdvOsmSector[] = ${JSON.stringify(list)};\n`));
}
fs.mkdirSync(path.join(ROOT, 'test-results'), { recursive: true });
const prev = fs.existsSync(path.join(ROOT, 'test-results/sector-truth.json')) ? JSON.parse(fs.readFileSync(path.join(ROOT, 'test-results/sector-truth.json'), 'utf8')) : [];
fs.writeFileSync(path.join(ROOT, 'test-results/sector-truth.json'), JSON.stringify([...prev.filter(p => !stats.some(s => s.id === p.id)), ...stats], null, 1));
console.log(`DONE ${done} sectors`);
