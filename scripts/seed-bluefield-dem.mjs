#!/usr/bin/env node
/**
 * Reproducible bounded Bluefield/East River Mountain steep-DEM QA fixture.
 * Fetches only the handful of individual public Mapzen Terrarium tiles needed for
 * ~78 km parent terrain, 26 km mid-field, and <5 km tunnel approach. NEVER a state
 * PBF, full binary pack or continent extract. SHA-256 verified in terrain/index.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const latitude = 37.275, longitude = -81.143;
const root = path.resolve(process.cwd(), 'public');
const indexPath = path.join(root, 'terrain/index.json');
const idx = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
const known = new Map(idx.tiles.map((t) => [t.path, t]));

function tileAt(lat, lon, z) {
  const n = 2 ** z;
  const rad = lat * Math.PI / 180;
  return {
    x: Math.floor((lon + 180) / 360 * n),
    y: Math.floor((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2 * n),
  };
}

const targets = new Set();
for (const [z, distKm] of [[4, 80], [5, 80], [6, 80], [7, 80], [9, 28], [10, 8], [12, 4]]) {
  const dl = distKm / 111.32;
  const dc = dl / Math.cos(latitude * Math.PI / 180);
  const a = tileAt(latitude - dl, longitude - dc, z);
  const b = tileAt(latitude + dl, longitude + dc, z);
  for (let x = Math.min(a.x, b.x); x <= Math.max(a.x, b.x); x++) {
    for (let y = Math.min(a.y, b.y); y <= Math.max(a.y, b.y); y++) targets.add(`${z}/${x}/${y}`);
  }
}

let fetched = 0;
for (const key of [...targets].sort()) {
  const rel = `/terrain/${key}.png`;
  const dest = path.join(root, rel);
  if (fs.existsSync(dest) && known.has(rel)) {
    const b = fs.readFileSync(dest);
    if (b.length === known.get(rel).bytes && crypto.createHash('sha256').update(b).digest('hex') === known.get(rel).sha256) continue;
  }
  const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${key}.png`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(18_000) });
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!res.ok || bytes.byteLength < 200 || bytes.byteLength > 350_000 || bytes[0] !== 0x89 || bytes[1] !== 0x50) throw new Error(`Invalid source tile ${key} (${res.status})`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bytes);
    known.set(rel, { path: rel, bytes: bytes.byteLength, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), source: 'Mapzen Terrarium / AWS elevation-tiles-prod', scope: 'Bluefield East River Mountain bounded QA' });
    fetched++;
  } catch (err) {
    console.error(`Skipped ${rel}: ${err.message}`);
  }
}
idx.tiles = [...known.values()].filter(t=>fs.existsSync(path.join(root,t.path))).sort((a, b) => a.path.localeCompare(b.path));
fs.writeFileSync(indexPath, JSON.stringify(idx, null, 2) + '\n');
fs.writeFileSync('src/reference/data/geo/bundledTerrain.ts', `/** Verified individual Mapzen Terrarium DEM tiles. Never a statewide pack. */\nexport const BUNDLED_TERRAIN = new Set(${JSON.stringify(idx.tiles.map((t) => t.path.replace(/^\/terrain\//, '').replace(/\.png$/, '')))});\nexport const DEM_CACHE_TILE_LIMIT = 12;\n`);
console.log(JSON.stringify({ region: 'Bluefield WV / East River Mountain I-77', center: [latitude, longitude], wanted: targets.size, downloaded: fetched, verifiedOnDisk: idx.tiles.length, totalBytes: idx.tiles.reduce((n, t) => n + t.bytes, 0) }, null, 2));
