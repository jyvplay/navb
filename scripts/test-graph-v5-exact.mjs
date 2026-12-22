#!/usr/bin/env node
/** Proves WNG v5 is lossless: decodes a v4 shard and the v5 rebuild of the same extract and compares every array.
 *   npx tsx scripts/test-graph-v5-exact.mjs <v4-file> <v5-file> */
import fs from 'node:fs';
import { decodeSignedRoadGraph } from '../src/reference/engine/geofabrikGraph.ts';
const [a, b] = process.argv.slice(2);
const g4 = decodeSignedRoadGraph(new Uint8Array(fs.readFileSync(a)));
const g5 = decodeSignedRoadGraph(new Uint8Array(fs.readFileSync(b)));
const keys = ['lat', 'lon', 'from', 'to', 'distM', 'speedKph', 'flags', 'cls', 'nameIdx', 'refIdx', 'wayId', 'shapeStart', 'shapeLatDelta', 'shapeLonDelta', 'adjStart', 'adjArc'];
let bad = 0;
for (const k of keys) {
  const x = g4[k], y = g5[k];
  let same = x.length === y.length;
  for (let i = 0; same && i < x.length; i++) if (x[i] !== y[i]) same = false;
  if (!same) { bad++; console.log('MISMATCH', k, x.length, y.length); }
}
for (const k of ['via', 'from', 'to', 'kind']) {
  const x = g4.restrictions[k], y = g5.restrictions[k];
  if (x.length !== y.length || x.some((v, i) => v !== y[i])) { bad++; console.log('MISMATCH restrictions.' + k); }
}
if (JSON.stringify(g4.strings) !== JSON.stringify(g5.strings)) { bad++; console.log('MISMATCH strings'); }
const s4 = fs.statSync(a).size, s5 = fs.statSync(b).size;
console.log(`${bad === 0 ? 'PASS' : 'FAIL'} v${g4.version} → v${g5.version}: ${keys.length + 5} arrays compared, ${s4} → ${s5} bytes (${(100 - (100 * s5) / s4).toFixed(1)}% smaller)`);
process.exit(bad ? 1 : 0);
