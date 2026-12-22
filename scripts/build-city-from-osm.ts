#!/usr/bin/env -S node --import tsx
/**
 * Builds verified City Main Street chunks (`public/city/<id>.<sha12>.bin`) directly from
 * locally verified OSM WNG graphs (39 neighborhood shards + installed Geofabrik state/backbone graphs).
 * Zero Overpass requests and zero invented roads: preserves real OSM way IDs, names, refs, classes,
 * one-way flags and speeds, verified with round-trip `decodeCitySectorBytes`.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { readShardSync, toLegacyDoc, listShardIdsSync } from '../src/lib/shardContainer.ts';
import { decodeSignedRoadGraph, type SignedRoadGraph } from '../src/reference/engine/geofabrikGraph.ts';
import { encodeCitySectorBytes, decodeCitySectorBytes } from '../src/reference/engine/cityCodec.ts';
import type { EncodedAdvOsmSector } from '../src/reference/data/geo/advosmSectors.generated.ts';

const MODULE_PATH = 'src/reference/data/geo/cityMainStreets.generated.ts';
const OUT_DIR = 'public/city';
const SCALE = 100000;
const CLS_ORDER = 'ABCDE12345';
const sha = (b: Uint8Array) => crypto.createHash('sha256').update(b).digest('hex');

const moduleSrc = fs.readFileSync(MODULE_PATH, 'utf8');
const idxMatch = moduleSrc.match(/export const CITY_SECTOR_INDEX: CitySectorIndexEntry\[\] = (\[[\s\S]*?\]);/);
if (!idxMatch) throw new Error('CITY_SECTOR_INDEX missing');
const catalog = JSON.parse(idxMatch[1]) as Array<{
  id: string; name: string; bbox: [number, number, number, number]; roads: number; installed?: boolean;
  asset: { path: string; bytes: number; sha256: string };
}>;

const overlaps = (a: number[], b: number[]) => !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3]);

interface SourceEntry {
  id: string;
  tier: number; // 0 = neighborhood/full state, 1 = highway backbone
  bbox: [number, number, number, number];
  load: () => SignedRoadGraph;
}

const sources: SourceEntry[] = [];
for (const name of listShardIdsSync('data/neighborhoods')) {
  const doc = toLegacyDoc(readShardSync('data/neighborhoods', name));
  if (!doc.graph || !doc.meta?.bounds) continue;
  const [w, s, e, n] = doc.meta.bounds as [number, number, number, number];
  sources.push({
    id: `nbh:${name}`,
    tier: 0,
    bbox: [s, w, n, e],
    load: () => decodeSignedRoadGraph(Buffer.from(doc.graph!, 'base64')),
  });
}

const routingIdx = JSON.parse(fs.readFileSync('public/routing/index.json', 'utf8')) as {
  regions: Array<{ id: string; scope?: string; file?: string; bytes?: number; sha256?: string; bbox?: [number, number, number, number]; installed?: boolean }>;
};
for (const r of routingIdx.regions) {
  if (!r.installed || !r.file || !r.bbox) continue;
  const full = path.join('public/routing', r.file);
  if (!fs.existsSync(full)) continue;
  sources.push({
    id: `geo:${r.id}`,
    tier: r.scope === 'backbone' ? 1 : 0,
    bbox: r.bbox,
    load: () => {
      const bytes=fs.readFileSync(full);
      if(bytes.length!==r.bytes||sha(bytes)!==r.sha256)throw Error('Unverified source '+r.id);
      return decodeSignedRoadGraph(bytes);
    },
  });
}

// Cache decoded graphs lazily (one or a few at a time)
const decodedCache = new Map<string, SignedRoadGraph>();
function getGraph(s: SourceEntry): SignedRoadGraph {
  let g = decodedCache.get(s.id);
  if (!g) {
    if (decodedCache.size >= 1) decodedCache.delete(decodedCache.keys().next().value!);
    g = s.load();
    decodedCache.set(s.id, g);
  }
  return g;
}

function mapCls(hw: string): string {
  if (/^(motorway|trunk)/.test(hw)) return 'A';
  if (/^primary/.test(hw)) return 'B';
  if (/^secondary/.test(hw)) return 'C';
  if (/^tertiary/.test(hw)) return 'D';
  return 'E';
}

function extractEdgeCoords(g: SignedRoadGraph, e: number): Array<[number, number]> {
  const u = g.from[e], v = g.to[e];
  const pts: Array<[number, number]> = [[g.lat[u], g.lon[u]]];
  if (g.shapeStart && g.shapeLatDelta && g.shapeLonDelta) {
    const s0 = g.shapeStart[e], s1 = g.shapeStart[e + 1];
    let la = Math.round(g.lat[u] * 1e7), lo = Math.round(g.lon[u] * 1e7);
    for (let k = s0; k < s1; k++) {
      la += g.shapeLatDelta[k];
      lo += g.shapeLonDelta[k];
      pts.push([la / 1e7, lo / 1e7]);
    }
  }
  pts.push([g.lat[v], g.lon[v]]);
  return pts;
}

fs.mkdirSync(OUT_DIR, { recursive: true });
let built = 0, skipped = 0;
const receipts: Array<Record<string, unknown>> = [];
try { const old=JSON.parse(fs.readFileSync('docs/city-source-windows.json','utf8'));if(Array.isArray(old.receipts))receipts.push(...old.receipts); } catch {}

for (const city of catalog) {
  // Preserve richer, hash-verified Overpass sectors (including lane/control evidence).
  try { const b=fs.readFileSync(path.join('public',city.asset.path));if(b.length===city.asset.bytes&&sha(b)===city.asset.sha256){city.installed=true;skipped++;continue;} } catch {}
  const matching = sources.filter(s => overlaps(city.bbox, s.bbox)).sort((a, b) => a.tier - b.tier);
  if (!matching.length) { skipped++; continue; }

  const [sLat, wLon, nLat, eLon] = city.bbox;
  const cLat = Number(((sLat + nLat) * 0.5).toFixed(5));
  const cLon = Number(((wLon + eLon) * 0.5).toFixed(5));
  const q = (lat: number, lon: number): [number, number] => [
    Math.max(-32767, Math.min(32767, Math.round((lat - cLat) * SCALE))),
    Math.max(-32767, Math.min(32767, Math.round((lon - cLon) * SCALE))),
  ];

  const strings = [''];
  const interned = new Map<string, number>([['', 0]]);
  const intern = (raw: string | undefined) => {
    const v = raw || '';
    if(v.includes('\0')) throw Error('NUL inside source string is unsupported; do not silently alter a name.');
    let idx = interned.get(v);
    if (idx === undefined) { idx = strings.length; strings.push(v); interned.set(v, idx); }
    return idx;
  };

  const seenEdges = new Set<string>();
  const coords: number[] = [];
  const roadMeta: EncodedAdvOsmSector['roadMeta'] = [];
  const roadOsmIds: number[] = [];

  for (const src of matching) {
    // If a tier-0 neighborhood/state already produced >=120 roads, skip tier-1 highway-only backbones
    if (src.tier === 1 && roadMeta.length >= 120) continue;
    const g = getGraph(src);
    for (let e = 0; e < g.edges; e++) {
      const u = g.from[e], v = g.to[e];
      const uLa = g.lat[u], uLo = g.lon[u], vLa = g.lat[v], vLo = g.lon[v];
      // Quick bbox rejection on edge endpoints + tolerance
      if (Math.max(uLa, vLa) < sLat - 0.02 || Math.min(uLa, vLa) > nLat + 0.02 || Math.max(uLo, vLo) < wLon - 0.02 || Math.min(uLo, vLo) > eLon + 0.02) continue;
      const pts = extractEdgeCoords(g, e);
      if (!pts.some(([la, lo]) => la >= sLat && la <= nLat && lo >= wLon && lo <= eLon)) continue;

      const wid = Math.round(g.wayId[e]);
      const dedupKey = `${wid}:${Math.round(uLa * 1e5)},${Math.round(uLo * 1e5)}:${Math.round(vLa * 1e5)},${Math.round(vLo * 1e5)}`;
      if (seenEdges.has(dedupKey)) continue;
      seenEdges.add(dedupKey);

      // Never remove middle vertices and connect the remaining pieces across an out-of-range gap.
      if (pts.some(([la,lo])=>Math.abs(la-cLat)>0.32||Math.abs(lo-cLon)>0.32)) continue;
      const qPts: Array<[number, number]> = [];
      for (const [la, lo] of pts) {
        if (Math.abs(la - cLat) > 0.32 || Math.abs(lo - cLon) > 0.32) continue;
        const qp = q(la, lo);
        const prev = qPts[qPts.length - 1];
        if (!prev || prev[0] !== qp[0] || prev[1] !== qp[1]) qPts.push(qp);
      }
      if (qPts.length < 2) continue;

      const hw = g.classes[g.cls[e]] || 'unclassified';
      const cls = mapCls(hw);
      const clsIdx = CLS_ORDER.indexOf(cls);
      const flags = g.flags[e] ?? 0;
      const roadFlags = (flags & 1 ? 1 : flags & 8 ? 2 : 0) | (flags & 2 ? 4 : 0) | (hw.endsWith('_link') ? 8 : 0);
      const name = g.strings[g.nameIdx[e]] || '';
      const ref = g.strings[g.refIdx[e]] || '';
      const speedKmh = g.speedKph[e] || 0;

      for (const [y, x] of qPts) coords.push(y, x);
      roadMeta.push([qPts.length, clsIdx, 0, intern(name), intern(ref), 0, 0, 0, 0, roadFlags, speedKmh]);
      roadOsmIds.push(wid > 0 ? wid : 0);
      if (roadMeta.length >= 2800) break;
    }
    if (roadMeta.length >= 2800) break;
  }

  if (roadMeta.length < 10) { skipped++; continue; }

  const sector: EncodedAdvOsmSector = {
    id: city.id,
    name: city.name,
    subtitle: 'Bounded OSM display excerpt · up to 2,800 source edges · 1e-5 degree display grid · no lane survey',
    controlsSurveyed: false,
    cLat,
    cLon,
    bbox: city.bbox,
    strings,
    roadCoordsB64: Buffer.from(Int16Array.from(coords).buffer).toString('base64'),
    roadMeta,
    roadOsmIds,
    bldgCoordsB64: '',
    bldgMeta: [],
    waterCoordsB64: '',
    waterMeta: [],
    pois: [],
  };

  const packed = encodeCitySectorBytes(sector, 'auto');
  const round = decodeCitySectorBytes(packed);
  assert.deepEqual(round.roadMeta, roadMeta);
  assert.deepEqual(round.roadOsmIds, roadOsmIds);
  assert.deepEqual(round.strings, strings);
  assert.equal(round.roadCoordsB64, sector.roadCoordsB64);

  const hash = sha(packed);
  const relPath = `/city/${city.id}.${hash.slice(0, 12)}.bin`;
  // Remove any stale bin for this city id
  for (const f of fs.readdirSync(OUT_DIR)) {
    if (f.startsWith(`${city.id}.`) && f.endsWith('.bin') && `/city/${f}` !== relPath) {
      fs.rmSync(path.join(OUT_DIR, f), { force: true });
    }
  }
  fs.writeFileSync(path.join('public', relPath), packed);
  city.roads = roadMeta.length;
  city.installed = true;
  city.asset = { path: relPath, bytes: packed.length, sha256: hash };
  const oldReceipt=receipts.findIndex(r=>r.id===city.id);if(oldReceipt>=0)receipts.splice(oldReceipt,1);
  receipts.push({id:city.id,sourceGraphs:matching.map(s=>s.id),sourceEdges:roadMeta.length,limitReached:roadMeta.length>=2800,sha256:hash,bytes:packed.length,displayPrecisionDegrees:1e-5,lanesSurveyed:false});
  built++;
}

for (const city of catalog) {
  city.installed = fs.existsSync(path.join('public', city.asset.path)) &&
    fs.statSync(path.join('public', city.asset.path)).size === city.asset.bytes && sha(fs.readFileSync(path.join('public',city.asset.path)))===city.asset.sha256;
}

const installedCities = catalog.filter(c => c.installed);
const totals = {
  sectors: catalog.length,
  installed: installedCities.length,
  roads: installedCities.reduce((n, c) => n + c.roads, 0),
  bytes: installedCities.reduce((n, c) => n + c.asset.bytes, 0),
  rawJsonBytes: null,
  note: 'Actual size/hash-verified local files only; source catalogs are not installed payloads.',
};

const nextModule = moduleSrc
  .replace(idxMatch[0], `export const CITY_SECTOR_INDEX: CitySectorIndexEntry[] = ${JSON.stringify(catalog)};`)
  .replace(/export const CITY_STORE_TOTALS = [^\n]+;/, `export const CITY_STORE_TOTALS = ${JSON.stringify(totals)};`);
fs.writeFileSync(MODULE_PATH, nextModule);

fs.writeFileSync(path.join(OUT_DIR, 'index.json'), JSON.stringify({
  version: 1,
  sectors: catalog,
  files: catalog.map(c => c.asset.path),
  installedFiles: installedCities.map(c => c.asset.path),
}, null, 2) + '\n');

fs.writeFileSync('docs/city-source-windows.json',JSON.stringify({measuredAt:new Date().toISOString(),note:'Derived display-only excerpts. Quantization is explicit and does not alter the full directed routing payloads. Existing richer city/lane data is preserved.',receipts},null,2)+'\n');
console.log(JSON.stringify({ built, skipped, installedCities: installedCities.length, totalRoads: totals.roads, totalBytes: totals.bytes }));
