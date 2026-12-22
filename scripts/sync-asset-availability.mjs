#!/usr/bin/env node
/**
 * Update hosted-file flags without discarding catalog metadata. `installed` means
 * a file passed length + SHA-256 verification on the deployment host; it does
 * NOT mean the browser has cached it or that routing is complete/legal.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicRoot = path.join(root, 'public');
/**
 * Session 7 fix. Neighborhood excerpts are NOT files under public/routing: they live in
 * data/neighborhoods/<id>.wnz and are served hash-verified by /api/map-asset (src/lib/neighborhoods.ts).
 * The old loop looked only in public/routing and therefore flipped every verified excerpt to
 * installed=false, which hides it from the router, the address lookup and the DB seeder.
 * Returns true/false when the container can be checked, or null when the TS decoder is not loadable
 * (plain `node` without `--import tsx`) - in that case the existing flag is left untouched.
 */
let decodeShardContainer = null;
try { ({ decodeShardContainer } = await import('../src/lib/shardContainer.ts')); } catch { /* run with: node --import tsx */ }
function verifyNeighborhood(row) {
  if (!decodeShardContainer) return null;
  try {
    const file = path.join(root, 'data', 'neighborhoods', `${row.id}.wnz`);
    const legacy = path.join(root, 'data', 'neighborhoods', `${row.id}.json`);
    const graph = fs.existsSync(file) ? decodeShardContainer(fs.readFileSync(file)).payloads.graph : fs.existsSync(legacy) ? Buffer.from(JSON.parse(fs.readFileSync(legacy, 'utf8')).graph, 'base64') : null;
    if (!graph || graph.length !== row.bytes) return false;
    return crypto.createHash('sha256').update(graph).digest('hex') === String(row.sha256 || '').toLowerCase();
  } catch { return false; }
}
let excerptVerified = 0, excerptUnchecked = 0;
for (const [name, field] of [['routing', 'regions'], ['tiger', 'counties']]) {
  const indexPath = path.join(publicRoot, name, 'index.json');
  const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  let installed = 0, bytes = 0;
  for (const row of index[field] ?? []) {
    if (name === 'routing' && row.scope === 'neighborhood') {
      const ok = verifyNeighborhood(row);
      if (ok === null) excerptUnchecked++; else { row.installed = ok; if (ok) excerptVerified++; }
      if (row.installed) { installed++; bytes += row.bytes; }
      continue;
    }
    const relative = name === 'routing' ? `routing/${row.file}` : String(row.file || '').replace(/^\/+/, '');
    const file = path.resolve(publicRoot, relative);
    let valid = false;
    if (file.startsWith(publicRoot + path.sep) && fs.existsSync(file) && fs.statSync(file).size === row.bytes && /^[0-9a-f]{64}$/i.test(row.sha256 || '')) {
      const digest = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      valid = digest.toLowerCase() === row.sha256.toLowerCase();
    }
    row.installed = valid;
    if (valid) { installed++; bytes += row.bytes; }
  }
  const temp = `${indexPath}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(index, null, 2) + '\n');
  fs.renameSync(temp, indexPath);
  console.log(`${name}: ${installed}/${(index[field] ?? []).length} hosted and hash-verified, ${bytes} bytes`);
}
console.log(`neighborhood excerpts: ${excerptVerified} container-verified` + (excerptUnchecked ? `, ${excerptUnchecked} left unchanged (decoder unavailable; rerun with node --import tsx)` : ''));
