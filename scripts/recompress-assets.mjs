#!/usr/bin/env node
/** Session 9: byte-exact lossless recompression of shipped raw-DEFLATE assets with build-time Zopfli
 * (scripts/compact-zopfli.py keeps the smallest of original / zlib-9 / zopfli and asserts identical inflate).
 * Updates content-addressed names, SHA-256/bytes in every index/receipt. Clients keep the same decoder.
 *   node scripts/recompress-assets.mjs [cells|packs|scenes|geo|tiger|routing ...]   (default: all)
 * `routing` losslessly recompresses installed WNG graph / WNA address / WNP place packs
 * (raw DEFLATE-9 envelopes) with build-time Zopfli, updating size+SHA-256 in
 * public/routing/index.json. Decoded bytes are asserted identical; the watch decoder is unchanged. */
import fs from 'node:fs'; import crypto from 'node:crypto'; import zlib from 'node:zlib'; import { spawnSync } from 'node:child_process';
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const want = new Set(process.argv.slice(2).length ? process.argv.slice(2) : ['cells', 'packs', 'scenes', 'geo', 'tiger', 'routing']);
const routingIdsArg = process.argv.slice(2).find(arg => arg.startsWith('--routing-ids='));
const routingIds = routingIdsArg ? new Set(routingIdsArg.slice('--routing-ids='.length).split(',').filter(Boolean)) : null;
const report = fs.existsSync('docs/recompress-receipt.json') ? JSON.parse(fs.readFileSync('docs/recompress-receipt.json', 'utf8')) : {};
function zop(buf) {
  const r = spawnSync('python3', ['scripts/compact-zopfli.py'], { input: buf, maxBuffer: 512 << 20 });
  if (r.status) throw new Error(String(r.stderr));
  const out = Buffer.from(r.stdout);
  if (!zlib.inflateRawSync(out).equals(zlib.inflateRawSync(buf))) throw new Error('lossless assertion failed');
  return out;
}
function renamed(path, newSha) { return path.replace(/\.[0-9a-f]{12}\.(bin|deflate)$/, (_, ext) => `.${newSha.slice(0, 12)}.${ext}`); }
function rewriteFile(oldPath, buf) { // returns {path, bytes, sha256} after optional recompression
  const z = zop(buf); if (z.length >= buf.length) return null;
  const h = sha(z), np = renamed(oldPath, h);
  fs.writeFileSync('public' + np, z); if (np !== oldPath) fs.rmSync('public' + oldPath, { force: true });
  return { path: np, bytes: z.length, sha256: h };
}
function group(name, fn) { if (!want.has(name)) return; const t0 = Date.now(); const r = fn(); r.seconds = Math.round((Date.now() - t0) / 1000); report[name] = { ...r, at: new Date().toISOString() }; fs.writeFileSync('docs/recompress-receipt.json', JSON.stringify(report, null, 1)); console.log(name, JSON.stringify(r)); }
// generated TS modules holding a JSON array of {asset:{path,bytes,rawBytes,sha256}} / {roads,addresses}
function tsAssets(file, arrayName, totalsName, keys, indexFile) {
  const src = fs.readFileSync(file, 'utf8'), start = src.indexOf(`export const ${arrayName}`), eq = src.indexOf('= ', start) + 2, end = src.indexOf(`;\nexport const ${totalsName}`, eq);
  const arr = JSON.parse(src.slice(eq, end)); let before = 0, after = 0, changed = 0; const map = new Map();
  for (const item of arr) for (const k of keys) {
    const a = item[k]; if (!a?.path) continue; const p = 'public' + a.path; if (!fs.existsSync(p)) continue;
    const buf = fs.readFileSync(p); if (sha(buf) !== a.sha256) continue; before += buf.length;
    const r = rewriteFile(a.path, buf); if (!r) { after += buf.length; continue; }
    map.set(a.path, r.path); Object.assign(a, r); after += r.bytes; changed++;
  }
  const totalsMatch = src.slice(end).match(/export const \w+ = (\{[^\n]*\});/);
  let tail = src.slice(end);
  if (totalsMatch) { const t = JSON.parse(totalsMatch[1]); if ('bytes' in t) { t.bytes += after - before; tail = tail.replace(totalsMatch[1], JSON.stringify(t)); } }
  fs.writeFileSync(file, src.slice(0, eq) + JSON.stringify(arr, null, 2) + tail);
  const idx = JSON.parse(fs.readFileSync(indexFile, 'utf8')); idx.files = idx.files.map(f => map.get(f) || f); fs.writeFileSync(indexFile, JSON.stringify(idx, null, 2) + '\n');
  return { files: changed, before, after, savedPct: +(100 * (1 - after / Math.max(1, before))).toFixed(2) };
}
group('cells', () => {
  const f = 'public/structure-cells/index.json', idx = JSON.parse(fs.readFileSync(f, 'utf8')); let before = 0, after = 0, changed = 0;
  for (const c of idx.cells) { const buf = fs.readFileSync('public' + c.path); before += buf.length; const r = rewriteFile(c.path, buf); if (r) { Object.assign(c, r); changed++; after += r.bytes; } else after += buf.length; }
  fs.writeFileSync(f, JSON.stringify(idx, null, 2) + '\n'); return { files: changed, before, after, savedPct: +(100 * (1 - after / before)).toFixed(2) };
});
group('packs', () => tsAssets('src/reference/data/geo/roadPacks.generated.ts', 'ROAD_PACKS', 'ROAD_PACK_TOTALS', ['roads', 'addresses'], 'public/packs/index.json'));
group('scenes', () => tsAssets('src/reference/data/geo/scenePacks.generated.ts', 'SCENE_PACKS', 'SCENE_TOTALS', ['asset'], 'public/scenes/index.json'));
group('geo', () => {
  let before = 0, after = 0, literals = 0;
  for (const file of fs.readdirSync('src/reference/data/geo').filter(f => f.endsWith('.generated.ts'))) {
    const p = 'src/reference/data/geo/' + file; let src = fs.readFileSync(p, 'utf8'); const orig = src.length;
    src = src.replace(/(["'`])([A-Za-z0-9+/]{400,}={0,2})\1/g, (m, q, b64) => {
      let buf; try { buf = Buffer.from(b64, 'base64'); zlib.inflateRawSync(buf); } catch { return m; }
      const z = zop(buf); if (z.length >= buf.length) return m; literals++; return q + z.toString('base64') + q;
    });
    before += orig; after += src.length; if (src.length !== orig) fs.writeFileSync(p, src);
  }
  return { literals, moduleCharsBefore: before, moduleCharsAfter: after, savedPct: +(100 * (1 - after / before)).toFixed(2) };
});
group('tiger', () => {
  const f = 'public/tiger/index.json', idx = JSON.parse(fs.readFileSync(f, 'utf8')); let before = 0, after = 0, changed = 0;
  for (const c of idx.counties) {
    if (!c.installed || !c.file || !fs.existsSync('public' + c.file)) continue;
    const buf = fs.readFileSync('public' + c.file); if (sha(buf) !== c.sha256) continue; before += buf.length;
    const r = rewriteFile(c.file, buf); if (r) { c.file = r.path; c.bytes = r.bytes; c.sha256 = r.sha256; changed++; after += r.bytes; } else after += buf.length;
    fs.writeFileSync(f + '.tmp', JSON.stringify(idx)); fs.renameSync(f + '.tmp', f);
  }
  return { files: changed, before, after, savedPct: +(100 * (1 - after / Math.max(1, before))).toFixed(2) };
});
group('routing', () => {
  const f = 'public/routing/index.json', idx = JSON.parse(fs.readFileSync(f, 'utf8')); let before = 0, after = 0, changed = 0; const files = [];
  for (const r of idx.regions) {
    if (!r.installed || (routingIds && !routingIds.has(r.id))) continue;
    for (const [fileKey, bytesKey, shaKey] of [['file', 'bytes', 'sha256'], ['addrFile', 'addrBytes', 'addrSha256'], ['poiFile', 'poiBytes', 'poiSha256']]) {
      const name = r[fileKey]; if (!name || !r[shaKey] || !r[bytesKey]) continue;
      const disk = `public/routing/${name}`;
      if (!fs.existsSync(disk)) continue;
      const buf = fs.readFileSync(disk); if (sha(buf) !== r[shaKey]) continue; before += buf.length;
      const z = zop(buf);
      if (z.length >= buf.length) { after += buf.length; continue; }
      // Atomic replace: a crash mid-write can never leave a truncated graph keyed by a new digest.
      fs.writeFileSync(disk + '.tmp', z);
      fs.renameSync(disk + '.tmp', disk);
      r[bytesKey] = z.length; r[shaKey] = sha(z); changed++; after += z.length; files.push(name);
      fs.writeFileSync(f + '.tmp', JSON.stringify(idx)); fs.renameSync(f + '.tmp', f);
    }
  }
  return { files: changed, names: files, before, after, savedPct: +(100 * (1 - after / Math.max(1, before))).toFixed(2) };
});
console.log('RECOMPRESS_DONE');
