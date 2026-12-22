#!/usr/bin/env node
/** Bounded, resumable source import. No guessed links or synthetic roads. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const option = (key, fallback) => process.argv.find(a => a.startsWith(`--${key}=`))?.split('=')[1] ?? fallback;
const budgetMinutes = Number(option('minutes', '40'));
if (!Number.isFinite(budgetMinutes) || budgetMinutes <= 0 || budgetMinutes > 240) throw Error('minutes must be 1..240');
const full = new Set(option('full', 'new-brunswick,prince-edward-island,connecticut,massachusetts,maryland,new-jersey,new-mexico,nebraska').split(','));
const order = option('regions', 'new-brunswick,new-mexico,mexico,arizona,connecticut,massachusetts,maryland,new-jersey,pennsylvania,virginia,new-york,nebraska,kansas,oklahoma,texas,south-dakota,north-dakota,saskatchewan,manitoba,montana,alberta,nova-scotia,prince-edward-island,ohio,indiana,illinois,iowa,kentucky,tennessee,north-carolina,south-carolina,georgia,florida,alabama,mississippi,louisiana,arkansas,missouri,wisconsin,michigan,minnesota,utah,idaho,nevada,california,oregon,washington,quebec,ontario,british-columbia,alaska,hawaii,newfoundland-and-labrador,yukon,northwest-territories,nunavut,puerto-rico').split(',').filter(Boolean);
const root = process.cwd(), dir = path.join(root, 'data/geofabrik');
const catalog = new Map(JSON.parse(fs.readFileSync('scripts/geofabrik/regions.json', 'utf8')).regions.map(r => [r.id, r]));
for (const id of order) if (!catalog.has(id)) throw Error(`Unknown region ${id}`);
const logFile = 'data/continental-expansion.jsonl', lock = 'data/.continental-expansion.lock';
fs.mkdirSync(dir, { recursive: true });
try { const pid = Number(fs.readFileSync(lock, 'utf8')); process.kill(pid, 0); throw Error(`Importer already running: ${pid}`); }
catch (e) { if (!['ENOENT', 'ESRCH'].includes(e.code)) throw e; }
fs.writeFileSync(lock, String(process.pid), { flag: 'w' });
const log = data => { const row = { at: new Date().toISOString(), ...data }; fs.appendFileSync(logFile, JSON.stringify(row) + '\n'); console.log(JSON.stringify(row)); };
const active = new Set(); let stopping = false;
const cleanup = () => { try { if (fs.readFileSync(lock, 'utf8') === String(process.pid)) fs.unlinkSync(lock); } catch {} };
process.on('exit', cleanup);
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { stopping = true; log({ status: 'stopping-after-current-region', signal: sig }); });
function run(script, args = [], timeoutMs = 25 * 60e3) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [script, ...args], { cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    active.add(child); let tail = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', b => { tail = (tail + b).slice(-3000); });
    const timeout = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    child.once('error', e => { clearTimeout(timeout); active.delete(child); resolve({ ok: false, tail: String(e) }); });
    child.once('exit', (code, signal) => { clearTimeout(timeout); active.delete(child); resolve({ ok: code === 0, code, signal, tail }); });
  });
}
function verified(id) {
  const row = JSON.parse(fs.readFileSync('public/routing/index.json', 'utf8')).regions.find(r => r.id === id);
  if (!row?.file || !row.sha256) return false;
  try { const b = fs.readFileSync(path.join('public/routing', row.file)); return b.length === row.bytes && crypto.createHash('sha256').update(b).digest('hex') === row.sha256; } catch { return false; }
}
const started = Date.now(), pending = new Map();
const queue = order.filter(id => !verified(id + '-hwy') || (full.has(id) && !verified(id)));
log({ status: 'started', budgetMinutes, queue, full: [...full], note: 'Original OSM way IDs and supported directed restrictions; not proof of complete legal road coverage.' });
for (let i = 0; i < queue.length && !stopping; i++) {
  if (Date.now() - started > budgetMinutes * 60000 || fs.existsSync('data/STOP_CONTINENTAL_IMPORT')) break;
  const st = fs.statfsSync(root);
  if (st.bavail * st.bsize < 3 * 1024 ** 3) { log({ status: 'disk-budget-stop' }); break; }
  for (let j = i; j < Math.min(i + 2, queue.length); j++) {
    const id = queue[j]; if (!pending.has(id)) pending.set(id, run('scripts/geofabrik/fetch.mjs', [id]));
  }
  const id = queue[i], t = Date.now();
  log({ region: id, status: 'processing', full: full.has(id) });
  const fetched = await pending.get(id); pending.delete(id);
  if (!fetched.ok) { log({ region: id, status: 'fetch-failed', ...fetched }); continue; }
  if (full.has(id) && !verified(id)) {
    const r = await run('scripts/geofabrik/pipeline.mjs', [id, '--keep-pbf', '--no-seed']);
    log({ region: id, status: verified(id) ? 'full-verified' : 'full-failed', tail: r.tail.slice(-600) });
  }
  if (!verified(id + '-hwy')) {
    const r = await run('scripts/geofabrik/backbone-pipeline.mjs', ['--prefetch=1', id]);
    log({ region: id, status: verified(id + '-hwy') ? 'backbone-verified' : 'backbone-failed', seconds: Math.round((Date.now() - t) / 1000), tail: r.tail.slice(-600) });
  }
  fs.rmSync(path.join(dir, id + '.osm.pbf'), { force: true });
}
await Promise.all(pending.values());
// Finished prefetches are left as MD5-verifiable inputs for the next run, never counted as installed maps.
log({ status: 'stopped', seconds: Math.round((Date.now() - started) / 1000), remaining: order.filter(id => !verified(id + '-hwy') || (full.has(id) && !verified(id))) });
