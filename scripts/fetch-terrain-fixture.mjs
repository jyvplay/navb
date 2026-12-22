#!/usr/bin/env node
/** Real Terrarium (Mapzen/AWS Open Data) pyramid around Golden, CO for the terrain regression tests.
 *   node scripts/fetch-terrain-fixture.mjs
 * Writes test-fixtures/terrain-golden/<z>/<x>/<y>.png + index.json (SHA-256 per tile). Not shipped to the browser.
 * Radii per zoom are chosen so every clipmap level of a 76 km render range has real ancestors to sample. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const centre = { lat: 39.7557, lon: -105.2207 }, out = 'test-fixtures/terrain-golden';
const radiusKm = { 5: 3000, 6: 1500, 7: 800, 8: 420, 9: 220, 10: 110, 11: 48, 12: 24 };
const tiles = [];
for (const [zs, km] of Object.entries(radiusKm)) {
  const z = +zs, n = 2 ** z, tile = (lat, lon) => { const x = ((lon + 180) / 360) * n, r = lat * Math.PI / 180, y = (1 - Math.asinh(Math.tan(r)) / Math.PI) / 2 * n; return [Math.floor(x), Math.floor(y)]; };
  const dLat = km / 111.32, dLon = km / (111.32 * Math.cos(centre.lat * Math.PI / 180));
  const [x0, y1] = tile(centre.lat - dLat, centre.lon - dLon), [x1, y0] = tile(centre.lat + dLat, centre.lon + dLon);
  for (let x = Math.max(0, x0); x <= Math.min(n - 1, x1); x++) for (let y = Math.max(0, y0); y <= Math.min(n - 1, y1); y++) tiles.push([z, x, y]);
}
const rows = [];
let next = 0;
async function worker() {
  while (next < tiles.length) {
    const [z, x, y] = tiles[next++], file = path.join(out, `${z}/${x}/${y}.png`);
    let bytes = fs.existsSync(file) ? fs.readFileSync(file) : null;
    for (let a = 0; !bytes && a < 4; a++) {
      try { const r = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`); if (r.ok) bytes = Buffer.from(await r.arrayBuffer()); } catch {}
      if (!bytes) await new Promise((r) => setTimeout(r, 800 * (a + 1)));
    }
    if (!bytes) { console.error(`missing ${z}/${x}/${y}`); continue; }
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes);
    rows.push({ z, x, y, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
  }
}
await Promise.all(Array.from({ length: 8 }, worker));
rows.sort((a, b) => a.z - b.z || a.x - b.x || a.y - b.y);
fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify({ source: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/ (Mapzen Terrain Tiles, AWS Open Data)', centre, radiusKm, tiles: rows }, null, 1));
console.log(JSON.stringify({ tiles: rows.length, bytes: rows.reduce((s, r) => s + r.bytes, 0), perZoom: Object.fromEntries(Object.keys(radiusKm).map((z) => [z, rows.filter((r) => r.z === +z).length])) }));
