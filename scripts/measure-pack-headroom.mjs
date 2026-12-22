#!/usr/bin/env node
/** Honest lossless headroom on the packs actually shipped: inflate each raw-deflate .bin and recompress with the best
 *  general-purpose codecs available in Node. Brotli/zstd are NOT decodable by DecompressionStream on every watch
 *  browser, so a saving here is a candidate, not a shipped feature. */
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
const dir = 'public/routing', kinds = { graph: /\.graph\.bin$/, addr: /\.addr\.bin$/, poi: /\.poi\.bin$/ };
const out = {};
for (const [kind, re] of Object.entries(kinds)) {
  let shipped = 0, brotli = 0, deflate9 = 0, n = 0;
  for (const f of fs.readdirSync(dir).filter((f) => re.test(f) && /-metro\./.test(f) || (kind !== 'graph' && re.test(f) && /colorado|vermont/.test(f)))) {
    const raw = fs.readFileSync(path.join(dir, f)); let plain;
    try { plain = zlib.inflateRawSync(raw); } catch { continue; }
    shipped += raw.length; deflate9 += zlib.deflateRawSync(plain, { level: 9, memLevel: 9 }).length;
    brotli += zlib.brotliCompressSync(plain, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_LGWIN]: 24, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: plain.length } }).length; n++;
  }
  out[kind] = { files: n, shippedBytes: shipped, deflate9Bytes: deflate9, brotli11Bytes: brotli, brotliSavingPct: shipped ? +(100 * (1 - brotli / shipped)).toFixed(1) : null };
}
fs.mkdirSync('test-results', { recursive: true });
fs.writeFileSync('test-results/pack-headroom.json', JSON.stringify({ at: new Date().toISOString(), scope: 'metro packs (+ Colorado/Vermont address and place packs)', out }, null, 2) + '\n');
console.log(JSON.stringify(out));
