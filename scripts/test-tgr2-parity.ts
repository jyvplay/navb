/** Proves the browser TGR2 decoder returns arrays identical to the original TGR1 decode for every county. */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { decodeTigerCounty } from '../src/reference/engine/tigerStreets';
const ORIG = process.env.TGR1_DIR ?? '/tmp/ref/public/tiger';
const idx = JSON.parse(readFileSync('public/tiger/index.json', 'utf8')) as { counties: Array<{ fips: string; file?: string; tgr1Sha256?: string; codec?: string }> };
const origFiles = existsSync(ORIG) ? readdirSync(ORIG) : [];
let ok = 0, fail = 0, skipped = 0;
const keys = ['nameIdx', 'cls', 'partStart', 'coords', 'cellStart', 'cellRoad'] as const;
for (const c of idx.counties) {
  if (c.codec !== 'TGR2' || !c.file) { skipped++; continue; }
  const orig = origFiles.find((f) => f.startsWith(`${c.fips}.`) && f.endsWith('.tgr.bin'));
  if (!orig) { skipped++; continue; }
  const a = decodeTigerCounty(new Uint8Array(readFileSync(`${ORIG}/${orig}`)));
  const b = decodeTigerCounty(new Uint8Array(readFileSync(`public${c.file}`)));
  let same = a.roads === b.roads && a.points === b.points && JSON.stringify(a.strings) === JSON.stringify(b.strings) && JSON.stringify(a.bbox) === JSON.stringify(b.bbox) && a.cols === b.cols && a.rows === b.rows;
  for (const k of keys) {
    const x = a[k] as ArrayLike<number>, y = b[k] as ArrayLike<number>;
    if (x.length !== y.length) { same = false; break; }
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) { same = false; break; }
  }
  if (same) ok++; else { fail++; console.error('MISMATCH', c.fips); }
}
console.log(JSON.stringify({ identical: ok, mismatched: fail, skipped }));
if (fail) process.exit(1);
