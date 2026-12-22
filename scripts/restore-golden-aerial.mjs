#!/usr/bin/env node
/**
 * Restore ONLY the four indexed, bounded Golden, Colorado 3×3 aerial windows from The National Map
 * USGSImageryOnly cached tiles. No statewide pack, no Esri export, no changed JPEG pixels.
 *
 * Source: https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer
 * USGS/USDA NAIP (CONUS), public-domain where applicable; capture date/resolution vary. These are
 * z12/z14/z16 DISPLAY seeds, not 2026 ground truth, surveyed lanes, road maps or turn guidance.
 *
 * WNJ1: ASCII magic + nine [u32 BE jpeg length | exact original JPEG bytes] in row-major order.
 * Rebuild: node scripts/restore-golden-aerial.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const INDEX = 'public/demo-tiles/index.json';
const MODULE = 'src/reference/data/geo/demoImagery.ts';
const RECEIPT = 'docs/golden-aerial-receipt.json';
const source = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer';
const rows = JSON.parse(fs.readFileSync(INDEX, 'utf8'));
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const toLat = (y, z) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / (2 ** z)))) * 180) / Math.PI;
const receipt = { builtAt: new Date().toISOString(), source, area: 'Four exact 3×3 tile windows around Golden, CO only',
  policy: 'USGS / USDA NAIP CONUS cached imagery: public-domain; original JPEG bytes kept unchanged. Not a live survey.', windows: [], failed: [] };

for (const row of rows) {
  if (!/^(approach|destination|region|corridor)$/.test(row.id) || row.n !== 3 || ![12, 14, 16].includes(row.z)
      || !Number.isInteger(row.x0) || !Number.isInteger(row.y0)) throw Error('Unexpected bounded aerial catalog row');
  const target = path.join('public', row.url.replace(/^\//, ''));
  const bounds = { west: row.x0 / (2 ** row.z) * 360 - 180, south: toLat(row.y0 + row.n, row.z),
    east: (row.x0 + row.n) / (2 ** row.z) * 360 - 180, north: toLat(row.y0, row.z) };
  // Reject accidental non-Colorado or wide-area requests.
  if (bounds.west < -109 || bounds.east > -101 || bounds.south < 36.8 || bounds.north > 42.1) throw Error(`${row.id}: outside Colorado bounded budget`);
  const wasValid = fs.existsSync(target) && fs.statSync(target).size === row.bytes && sha(fs.readFileSync(target)) === row.sha256;
  if (wasValid) { receipt.windows.push({ id: row.id, path: row.url, bytes: row.bytes, sha256: row.sha256, bounds, reused: true }); continue; }
  const images = [], records = [];
  let failed = '';
  for (let dy = 0; dy < 3 && !failed; dy++) for (let dx = 0; dx < 3 && !failed; dx++) {
    const x = row.x0 + dx, y = row.y0 + dy, url = `${source}/tile/${row.z}/${y}/${x}`;
    try {
      const r = await fetch(url, { headers: { accept: 'image/jpeg', 'user-agent': 'WatchNav bounded CONUS source audit' }, signal: AbortSignal.timeout(15_000) });
      if (!r.ok || Number(r.headers.get('content-length')) > 100_000) throw Error(`HTTP ${r.status} / oversized`);
      const b = Buffer.from(await r.arrayBuffer());
      if (b.length < 1200 || b.length > 100_000 || b[0] !== 255 || b[1] !== 216 || b.at(-2) !== 255 || b.at(-1) !== 217) throw Error('not a bounded JPEG tile');
      images.push(b); records.push({ z: row.z, x, y, bytes: b.length, sha256: sha(b), sourceUrl: url });
    } catch (error) { failed = String(error); }
  }
  if (!failed && images.length === 9) {
    const parts = [Buffer.from('WNJ1')];
    for (const jpeg of images) { const len = Buffer.alloc(4); len.writeUInt32BE(jpeg.length); parts.push(len, jpeg); }
    const payload = Buffer.concat(parts);
    if (payload.length > 450_000) failed = `WNJ1 over 450 kB starter budget (${payload.length})`;
    else {
      let off = 4;
      for (const jpeg of images) {
        if (payload.readUInt32BE(off) !== jpeg.length || !payload.subarray(off + 4, off + 4 + jpeg.length).equals(jpeg)) throw Error('WNJ1 payload changed source JPEG bytes');
        off += 4 + jpeg.length;
      }
      if (off !== payload.length) throw Error('WNJ1 trailing bytes');
      fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, payload);
      Object.assign(row, { bytes: payload.length, sha256: sha(payload), installed: true, fetchedAt: new Date().toISOString(),
        bounds: [bounds.west, bounds.south, bounds.east, bounds.north], source: 'USGS The National Map / USDA NAIP (CONUS; year varies)' });
      receipt.windows.push({ id: row.id, path: row.url, bytes: row.bytes, sha256: row.sha256, bounds, tiles: records });
      console.log(`RESTORED ${row.id}: 9 unchanged JPEG tiles, ${payload.length} B · ${row.sha256.slice(0, 12)}`);
    }
  }
  if (failed) { row.installed = false; receipt.failed.push({ id: row.id, error: failed }); console.warn(`UNAVAILABLE ${row.id}: ${failed}`); }
}
fs.writeFileSync(INDEX, JSON.stringify(rows, null, 2) + '\n');
fs.writeFileSync(MODULE, `// USGS/USDA CONUS aerial JPEGs packed byte-for-byte in bounded, georeferenced WNJ1 windows.\n// Installed only when the exact payload exists on this server; source dates/resolution vary.\nexport const GOLDEN_ATLASES = ${JSON.stringify(rows, null, 2)};\n`);
fs.mkdirSync('docs', { recursive: true }); fs.writeFileSync(RECEIPT, JSON.stringify(receipt, null, 2) + '\n');
console.log(JSON.stringify({ installed: receipt.windows.length, missing: receipt.failed.length, bytes: receipt.windows.reduce((n, w) => n + w.bytes, 0) }));
