#!/usr/bin/env node
/**
 * Losslessly re-encodes every hosted TGR1 metro/county street chunk in public/tiger as TGR2.
 * For each file: verify SHA-256 against index.json → inflate → TGR2 encode → deflate → decode and rebuild
 * the TGR1 bytes → byte-compare with the original. Only then is the file replaced and index.json updated
 * (file name hash, bytes, sha256, rawBytes, codec, tgr1Bytes). Failures leave the original untouched.
 *
 *   node scripts/compress-tiger-tgr2.mjs            # convert all TGR1 files
 *   node scripts/compress-tiger-tgr2.mjs --dry-run  # measure only
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { tgr1RawToTgr2Packed, packedToTgr1Raw } from './lib/tgr-codec.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'public', 'tiger');
const INDEX = path.join(DIR, 'index.json');
const dry = process.argv.includes('--dry-run');
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

const index = JSON.parse(fs.readFileSync(INDEX, 'utf8'));
let before = 0, after = 0, converted = 0, already = 0, missing = 0;
const failures = [];
for (const c of index.counties) {
  if (!c.file) { missing++; continue; }
  const abs = path.join(ROOT, 'public', c.file.replace(/^\/+/, ''));
  if (!fs.existsSync(abs)) { missing++; continue; }
  const buf = fs.readFileSync(abs);
  if (c.sha256 && sha256(buf) !== c.sha256) { failures.push({ fips: c.fips, error: 'sha256 mismatch vs index; skipped' }); continue; }
  const raw = zlib.inflateRawSync(buf);
  const magic = raw.subarray(0, 4).toString('ascii');
  if (magic === 'TGR2') {
    // Built directly as TGR2 (scripts/tiger/build-metros.mjs): backfill ledger metadata by rebuilding TGR1.
    if (!c.tgr1Bytes && !dry) c.tgr1Bytes = zlib.deflateRawSync(packedToTgr1Raw(buf), { level: 9 }).length;
    if (!dry) c.codec = 'TGR2';
    already++; before += c.tgr1Bytes ?? buf.length; after += buf.length; continue;
  }
  try {
    const { packed, raw: raw2 } = tgr1RawToTgr2Packed(raw);
    before += buf.length; after += packed.length; converted++;
    if (dry) continue;
    const sha = sha256(packed);
    const file = `${c.fips}.${sha.slice(0, 12)}.tgr.bin`;
    fs.writeFileSync(path.join(DIR, file), packed);
    if (path.join(DIR, file) !== abs) fs.unlinkSync(abs);
    Object.assign(c, { file: `/tiger/${file}`, tgr1Bytes: buf.length, tgr1Sha256: c.sha256, bytes: packed.length, rawBytes: raw2.length, sha256: sha, codec: 'TGR2' });
  } catch (err) {
    failures.push({ fips: c.fips, error: String(err.message || err) });
  }
}
if (!dry) {
  index.codec = 'TGR2 (lossless varint re-encoding of TGR1; decoder accepts TGR1 and TGR2)';
  const tmp = `${INDEX}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(index, null, 1) + '\n');
  fs.renameSync(tmp, INDEX);
}
const mib = (n) => +(n / 1048576).toFixed(2);
console.log(JSON.stringify({ dry, converted, alreadyTgr2: already, missing, beforeMiB: mib(before), afterMiB: mib(after), savedPct: before ? +((1 - after / before) * 100).toFixed(1) : 0, failures }, null, 2));
