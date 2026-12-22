#!/usr/bin/env node
/**
 * Node port of build-residential-scenes.py (no pyosmium): real OSM building footprints → 3D scene packs.
 *
 *   node scripts/geofabrik/build-scenes.mjs <region> [--towns=12]
 *
 * Areas are chosen automatically: the most populous GeoNames places (bundled naPlaces gazetteer) inside the
 * region's Geofabrik extent, each a ~2 km box around the town centre (shrunk until the decoded pack ≤ 2.6 MB).
 * Output format is identical to the Python builder: public/scenes/<id>.<sha12>.deflate = raw-deflate JSON
 * {version:1, buildings:[{id, points[lat,lon…], bbox[w,s,e,n], isPart, heightM, minHeightM, heightSource, buildingType}]}
 * and a manifest row in src/reference/data/geo/residentialScenes.generated.json. Heights come only from OSM
 * `height` / `building:levels` / `est_height` tags; everything else is marked heightSource 'unknown'.
 */
import { readPlacesText } from '../lib/geo-unpack.mjs';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { blobs, readPrimitiveBlock } from './extract.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const region = process.argv[2];
const TOWNS = Number((process.argv.find((a) => a.startsWith('--towns=')) || '--towns=35').split('=')[1]);
if (!region || !/^[a-z-]+$/.test(region)) { console.error('Usage: node scripts/geofabrik/build-scenes.mjs <region>'); process.exit(2); }
const pbf = path.join(ROOT, 'data/geofabrik', `${region}.osm.pbf`);
if (!fs.existsSync(pbf)) { console.error(`${region}: PBF not present`); process.exit(1); }
const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/geofabrik/regions.json'), 'utf8')).regions.find((r) => r.id === region);
const [bw, bs, be, bn] = reg.bbox;
const placesText = readPlacesText(ROOT);
const towns = placesText.split('\n').map((l) => l.split('|')).filter((f) => f.length >= 6)
  .map(([name, admin1, cc, lat, lon, pop]) => ({ name, admin1, cc, lat: +lat, lon: +lon, pop: +pop }))
  .filter((t) => t.cc === 'US' && t.lat >= bs && t.lat <= bn && t.lon >= bw && t.lon <= be)
  .sort((a, b) => b.pop - a.pop);
// Drop towns whose centres sit within 3 km of a bigger selected town (avoid duplicate overlapping packs).
const picked = [];
for (const t of towns) {
  if (picked.length >= TOWNS) break;
  if (picked.some((p) => Math.abs(p.lat - t.lat) < 0.027 && Math.abs(p.lon - t.lon) < 0.035)) continue;
  picked.push(t);
}
const HALF_LAT = 0.009, HALF_LON = 0.012;
const slug = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const areas = picked.map((t) => ({ id: `${region}-${slug(t.name)}-osm`, town: t, bbox: [t.lon - HALF_LON, t.lat - HALF_LAT, t.lon + HALF_LON, t.lat + HALF_LAT] }));
if (!areas.length) { console.log(JSON.stringify({ region, packs: 0, reason: 'no gazetteer towns inside extent' })); process.exit(0); }
const inAny = (lat, lon) => areas.some((a) => lon >= a.bbox[0] - 0.003 && lon <= a.bbox[2] + 0.003 && lat >= a.bbox[1] - 0.003 && lat <= a.bbox[3] + 0.003);

const parseLen = (v) => { if (!v) return null; const m = /^\s*(\d+(?:\.\d+)?)\s*(m|ft|')?\s*$/i.exec(v); if (!m) return null; const x = +m[1]; return /ft|'/i.test(m[2] || '') ? x * 0.3048 : x; };
function dimensions(t) {
  const kind = ((t.building && t.building !== 'no') ? t.building : (t['building:part'] || '')).trim().toLowerCase();
  const height = parseLen(t.height), est = parseLen(t.est_height);
  const lv = /^\d+(?:\.\d+)?$/.test(t['building:levels'] || '') ? +t['building:levels'] : 0;
  const levelEst = lv > 0 && lv <= 200 ? lv * 3 + (parseLen(t['roof:height']) || 0) : null;
  const recorded = height && height > 0 ? height : levelEst || est || 0;
  const minH = parseLen(t.min_height) || 0;
  if (minH > 0 && minH >= recorded) return { heightM: 0, minHeightM: 0, heightSource: 'unknown', buildingType: kind || null };
  const source = height && height > 0 ? 'height' : levelEst ? 'levels' : recorded > 0 ? 'estimate' : 'unknown';
  return { heightM: recorded, minHeightM: minH, heightSource: source, buildingType: kind || null };
}

const buf = fs.readFileSync(pbf);
const coords = new Map();
const items = new Map(areas.map((a) => [a.id, []]));
let skipped = 0;
for (const { type, data } of blobs(buf)) {
  if (type !== 'OSMData') continue;
  readPrimitiveBlock(data, {
    onNode: (id, lat, lon) => { if (inAny(lat, lon)) coords.set(id, [Math.round(lat * 1e7) / 1e7, Math.round(lon * 1e7) / 1e7]); },
    onWay: (id, tags, refs) => {
      if (!(tags.building || tags['building:part']) || tags.building === 'no' || tags['building:part'] === 'no') return;
      if (refs.length < 4 || refs[0] !== refs[refs.length - 1]) return;
      const points = []; let w = 180, s = 90, e = -180, n = -90;
      for (const r of refs) { const c = coords.get(r); if (!c) { skipped++; return; } points.push(c[0], c[1]); w = Math.min(w, c[1]); s = Math.min(s, c[0]); e = Math.max(e, c[1]); n = Math.max(n, c[0]); }
      const fp = { id, points, bbox: [w, s, e, n], isPart: Boolean(tags['building:part']), ...dimensions(tags) };
      for (const a of areas) if (w <= a.bbox[2] && e >= a.bbox[0] && s <= a.bbox[3] && n >= a.bbox[1]) items.get(a.id).push(fp);
    },
    onRelation: null,
  });
}
const sourceSha256 = crypto.createHash('sha256').update(buf).digest('hex');
const manifestPath = path.join(ROOT, 'src/reference/data/geo/residentialScenes.generated.json');
const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : [];
const byId = new Map(manifest.map((r) => [r.id, r]));
const out = [];
fs.mkdirSync(path.join(ROOT, 'public/scenes'), { recursive: true });
for (const a of areas) {
  let bbox = a.bbox; let list = items.get(a.id); let raw;
  for (let shrink = 0; shrink < 6; shrink++) {
    raw = Buffer.from(JSON.stringify({ version: 1, buildings: list }));
    if (raw.length <= 2_600_000) break;
    const cx = (bbox[0] + bbox[2]) / 2, cy = (bbox[1] + bbox[3]) / 2, hx = (bbox[2] - bbox[0]) * 0.375, hy = (bbox[3] - bbox[1]) * 0.375;
    bbox = [cx - hx, cy - hy, cx + hx, cy + hy];
    list = list.filter((b) => b.bbox[0] <= bbox[2] && b.bbox[2] >= bbox[0] && b.bbox[1] <= bbox[3] && b.bbox[3] >= bbox[1]);
  }
  if (!list.length || raw.length > 2_600_000) continue; // never publish an empty or oversized scene
  const packed = zlib.deflateRawSync(raw, { level: 9 });
  if (!zlib.inflateRawSync(packed).equals(raw)) throw new Error(`${a.id}: deflate round-trip failed`);
  const digest = crypto.createHash('sha256').update(packed).digest('hex');
  const rel = `/scenes/${a.id}.${digest.slice(0, 12)}.bin`;
  const old = byId.get(a.id);
  if (old && old.asset?.path !== rel) { try { fs.unlinkSync(path.join(ROOT, 'public', old.asset.path)); } catch { /* absent */ } }
  fs.writeFileSync(path.join(ROOT, 'public', rel.slice(1)), packed);
  byId.set(a.id, {
    id: a.id, bbox: bbox.map((v) => +v.toFixed(6)), buildings: list.length,
    recordedHeights: list.filter((b) => b.heightSource === 'height' || b.heightSource === 'levels').length,
    sourceUrl: `https://download.geofabrik.de/${reg.path}-latest.osm.pbf`, sourceSha256,
    asset: { path: rel, bytes: packed.length, rawBytes: raw.length, sha256: digest },
  });
  out.push({ id: a.id, town: a.town.name, buildings: list.length, kb: Math.round(packed.length / 1024) });
}
fs.writeFileSync(manifestPath, JSON.stringify([...byId.values()], null, 2) + '\n');
console.log(JSON.stringify({ region, packs: out.length, buildings: out.reduce((n, o) => n + o.buildings, 0), kib: out.reduce((n, o) => n + o.kb, 0), skippedOutsideCoords: skipped, sample: out.slice(0, 4) }));
