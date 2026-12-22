import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { inflateRawSync, deflateRawSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { readShardSync, toLegacyDoc, encodeShardContainer, listShardIdsSync } from '../src/lib/shardContainer';
import { BUILTIN_ADVOSM_SECTORS } from '../src/reference/data/geo/advosmSectors.generated';
import { encodeCitySectorBytes, decodeCitySectorBytes } from '../src/reference/engine/cityCodec';
import { decodeFootprintRows, encodeWnb1Raw } from '../src/reference/engine/buildingCodec';

const report: Record<string, number> = {
  // 1 means this build had the optional compressor; raw DEFLATE remains compatible
  // either way. A previous build may have used a different compressor.
  zopfliAvailable: spawnSync('python3', ['-c', 'import zopfli.zlib']).status === 0 ? 1 : 0,
  originalHdJson: 0,
  hdV5: 0,
  hdOptimized: 0,
  shardBefore: 0,
  shardAfter: 0,
  sceneJsonDeflateBytes: 0,
  sceneWnb1ZopfliBytes: 0,
};

function compact(buf: Buffer): Buffer {
  const result = spawnSync('python3', ['scripts/compact-zopfli.py'], { input: buf, maxBuffer: 8 * 1024 * 1024 });
  if (result.status) throw new Error(result.stderr.toString());
  assert.ok(inflateRawSync(buf).equals(inflateRawSync(result.stdout)));
  return result.stdout;
}

const strings: string[] = [];
for (const s of BUILTIN_ADVOSM_SECTORS) {
  const v5 = Buffer.from(encodeCitySectorBytes(s, 5));
  const z = compact(v5);
  assert.deepEqual(decodeCitySectorBytes(z), s);
  report.originalHdJson += Buffer.byteLength(JSON.stringify(s));
  report.hdV5 += v5.length;
  report.hdOptimized += z.length;
  strings.push(z.toString('base64'));
}

const f = 'src/reference/data/geo/advosmSectors.generated.ts';
const head = fs
  .readFileSync(f, 'utf8')
  .split('export const BUILTIN_ADVOSM_SECTORS:')[0]
  .replace(/^import \{decodeCitySector\}[^\n]+\n/m, '');
fs.writeFileSync(
  f,
  `import {decodeCitySector} from '../../engine/cityCodec';\n${head}export const BUILTIN_ADVOSM_SECTORS: EncodedAdvOsmSector[] = ${JSON.stringify(strings)}.map(decodeCitySector);\n`
);

const index: unknown[] = [];
for (const name of listShardIdsSync('data/neighborhoods')) {
  if (process.argv.includes('--new-only') && !fs.existsSync('data/neighborhoods/' + name + '.json')) { index.push(readShardSync('data/neighborhoods',name).meta); continue; }
  const filePath = 'data/neighborhoods/' + name + '.wnz';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const d = toLegacyDoc(readShardSync('data/neighborhoods', name)) as any;

  for (const [key, sz, sha] of [
    ['graph', 'bytes', 'sha256'],
    ['address', 'addrBytes', 'addrSha256'],
    ['scene', 'sceneBytes', 'sceneSha256'],
  ]) {
    if (!d[key]) continue;
    const prevPacked = Buffer.from(d[key], 'base64');
    if (key === 'scene') {
      const rows = decodeFootprintRows(prevPacked);
      const jsonDeflated = deflateRawSync(Buffer.from(JSON.stringify(rows)), { level: 9 });
      const wnbDeflated = deflateRawSync(Buffer.from(encodeWnb1Raw(rows)), { level: 9 });
      const z = compact(wnbDeflated);
      assert.deepStrictEqual(decodeFootprintRows(z), rows, `WNB1 lossless mismatch on ${name}`);
      report.sceneJsonDeflateBytes += jsonDeflated.length;
      report.sceneWnb1ZopfliBytes += z.length;
      report.shardBefore += jsonDeflated.length;
      report.shardAfter += z.length;
      d[key] = z.toString('base64');
      d.meta[sz] = z.length;
      d.meta[sha] = crypto.createHash('sha256').update(z).digest('hex');
    } else {
      const stdDeflated = deflateRawSync(inflateRawSync(prevPacked), { level: 9 });
      const z = compact(stdDeflated);
      report.shardBefore += stdDeflated.length;
      report.shardAfter += z.length;
      d[key] = z.toString('base64');
      d.meta[sz] = z.length;
      d.meta[sha] = crypto.createHash('sha256').update(z).digest('hex');
    }
  }
  fs.writeFileSync(filePath, encodeShardContainer(d));
  fs.rmSync('data/neighborhoods/' + name + '.json', { force: true });
  index.push(d.meta);
}

// Measure ALL shipped shards even when --new-only skipped re-encoding existing WNZ1.
// Otherwise a new-only run would wrongly attribute the new subset's compression ratio to the entire library.
report.shardBefore = report.shardAfter = report.sceneJsonDeflateBytes = report.sceneWnb1ZopfliBytes = 0;
for (const id of listShardIdsSync('data/neighborhoods')) {
  const d=readShardSync('data/neighborhoods',id);
  for (const [key,payload] of Object.entries(d.payloads)) {
    if (!payload) continue;
    if(key==='scene') {
      const rows=decodeFootprintRows(payload);
      const old=deflateRawSync(Buffer.from(JSON.stringify(rows)),{level:9}).length;
      report.shardBefore+=old; report.sceneJsonDeflateBytes+=old;
      report.shardAfter+=payload.length; report.sceneWnb1ZopfliBytes+=payload.length;
    } else {
      report.shardBefore+=deflateRawSync(inflateRawSync(payload),{level:9}).length;
      report.shardAfter+=payload.length;
    }
  }
}

fs.writeFileSync('public/neighborhoods.json', JSON.stringify(index));
const r = JSON.parse(fs.readFileSync('public/routing/index.json', 'utf8'));
r.regions = r.regions.filter((a: { scope?: string }) => a.scope !== 'neighborhood').concat(index);
fs.writeFileSync('public/routing/index.json', JSON.stringify(r, null, 2));
fs.writeFileSync('test-results/field-compression.json', JSON.stringify(report, null, 2));
console.log(report);
