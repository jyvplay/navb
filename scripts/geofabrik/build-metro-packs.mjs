#!/usr/bin/env node
/**
 * Metro local packs: every road class, every mapped address and every place, for one city-sized rectangle.
 *
 *   node scripts/geofabrik/build-metro-packs.mjs [--worker=i/N] [--keep-pbf] [metro-id ...]
 *
 * Why this exists: the highway backbone carries numbered roads only, and a statewide street pack is far over the
 * watch memory budget. A metro pack is the missing "local" tier: unnumbered streets and mapped addresses around a
 * city centre, small enough to decode on a compact device, joined to the backbone by exact shared OSM way ids
 * (scripts/geofabrik/build-seam-table.ts). A city on this list is therefore routable street-to-street offline.
 *
 * Source: BBBike city extracts (OpenStreetMap, ODbL) at https://download.bbbike.org/osm/bbbike/<Name>/. They are
 * weekly clips of the same OSM data Geofabrik serves, so way ids are identical. The PBF is deleted after building.
 *
 * Per metro: download → (checksum when BBBike publishes one) → extract.mjs (all motor roads, addresses, places)
 * → build-bounded-region.mjs (whole ways that touch the rectangle; the rectangle is shrunk automatically until the
 * estimated compact-device graph budget is met) → place pack → index row patched (parentRegion = state/province).
 *
 * High schools, shopping malls and parks without a mapper-entered address receive the NEAREST mapped address point
 * within 75 m, stored in the pack's addr:full field and always prefixed "≈ " with the distance, so it is never
 * mistaken for a tagged address. Nothing is geocoded or interpolated; beyond 75 m the address stays empty.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withIndexLock } from '../lib/index-lock.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DATA = path.join(ROOT, 'data/geofabrik');
const INDEX = path.join(ROOT, 'public/routing/index.json');
const LOG = path.join(DATA, 'metro-log.jsonl');

// id, BBBike name, centre lat, lon, parent region id (scripts/geofabrik/regions.json), country, half-height°, half-width°
const M = (id, name, lat, lon, parent, country = 'US', hl = 0.12, hw = 0.16) => ({ id: `${id}-metro`, name, bbike: name.replace(/[ .]/g, ''), lat, lon, parent, country, hl, hw });
export const METROS = [
  M('albuquerque', 'Albuquerque', 35.0844, -106.6504, 'new-mexico'), M('austin', 'Austin', 30.2672, -97.7431, 'texas'),
  M('calgary', 'Calgary', 51.0447, -114.0719, 'alberta', 'CA'), M('chicago', 'Chicago', 41.8781, -87.6298, 'illinois'),
  M('dallas', 'Dallas', 32.7767, -96.797, 'texas'), M('denver', 'Denver', 39.7392, -104.9903, 'colorado'),
  M('fort-collins', 'FortCollins', 40.5853, -105.0844, 'colorado'), M('halifax', 'Halifax', 44.6488, -63.5752, 'nova-scotia', 'CA'),
  M('huntsville', 'Huntsville', 34.7304, -86.5861, 'alabama'), M('los-angeles', 'LosAngeles', 34.0522, -118.2437, 'california'),
  M('madison', 'Madison', 43.0731, -89.4012, 'wisconsin'), M('memphis', 'Memphis', 35.1495, -90.049, 'tennessee'),
  M('mexico-city', 'MexicoCity', 19.4326, -99.1332, 'mexico', 'MX'), M('miami', 'Miami', 25.7617, -80.1918, 'florida'),
  M('montreal', 'Montreal', 45.5019, -73.5674, 'quebec', 'CA'), M('new-orleans', 'NewOrleans', 29.9511, -90.0715, 'louisiana'),
  M('new-york', 'NewYork', 40.7128, -74.006, 'new-york'), M('orlando', 'Orlando', 28.5383, -81.3792, 'florida'),
  M('ottawa', 'Ottawa', 45.4215, -75.6972, 'ontario', 'CA'), M('philadelphia', 'Philadelphia', 39.9526, -75.1652, 'pennsylvania'),
  M('portland', 'Portland', 45.5152, -122.6784, 'oregon'), M('portland-me', 'PortlandME', 43.6591, -70.2568, 'maine'),
  M('providence', 'Providence', 41.824, -71.4128, 'rhode-island'), M('sacramento', 'Sacramento', 38.5816, -121.4944, 'california'),
  M('san-francisco', 'SanFrancisco', 37.7749, -122.4194, 'california'), M('san-jose', 'SanJose', 37.3382, -121.8863, 'california'),
  M('seattle', 'Seattle', 47.6062, -122.3321, 'washington'), M('toronto', 'Toronto', 43.6532, -79.3832, 'ontario', 'CA'),
  M('tucson', 'Tucson', 32.2226, -110.9747, 'arizona'), M('vancouver', 'Vancouver', 49.2827, -123.1207, 'british-columbia', 'CA'),
  M('victoria', 'Victoria', 48.4284, -123.3656, 'british-columbia', 'CA'), M('washington-dc', 'Washington DC', 38.9072, -77.0369, 'district-of-columbia'),
  M('waterloo', 'Waterloo', 43.4643, -80.5204, 'ontario', 'CA'), M('stockton', 'Stockton', 37.9577, -121.2908, 'california'),
  M('santa-barbara', 'SantaBarbara', 34.4208, -119.6982, 'california'), M('eugene', 'Eugene', 44.0521, -123.0868, 'oregon'),
];
METROS.find((m) => m.id === 'washington-dc-metro').bbike = 'WashingtonDC';

const args = process.argv.slice(2);
const keepPbf = args.includes('--keep-pbf');
const [wi, wn] = ((args.find((a) => a.startsWith('--worker=')) || '--worker=0/1').split('=')[1]).split('/').map(Number);
const wanted = args.filter((a) => !a.startsWith('--'));
const log = (e) => fs.appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), worker: `${wi}/${wn}`, ...e }) + '\n');
const sha256File = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const md5File = (f) => crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex');

async function download(url, dest) {
  let err;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(url, { redirect: 'follow' });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(dest + '.part'));
      fs.renameSync(dest + '.part', dest);
      return;
    } catch (e) { err = e; await new Promise((r) => setTimeout(r, 3000 * (attempt + 1))); }
  }
  throw new Error(`download failed ${url}: ${err}`);
}
async function publishedChecksum(m, file) {
  try {
    const res = await fetch(`https://download.bbbike.org/osm/bbbike/${m.bbike}/CHECKSUM.txt`);
    if (!res.ok) return { status: 'no published checksum file' };
    const lines = (await res.text()).split('\n').filter((l) => l.includes(`${m.bbike}.osm.pbf`) && !l.includes('.osm.pbf.'));
    const md5 = lines.map((l) => l.match(/\b[a-f0-9]{32}\b/i)?.[0]).find(Boolean);
    const s256 = lines.map((l) => l.match(/\b[a-f0-9]{64}\b/i)?.[0]).find(Boolean);
    if (s256) return sha256File(file) === s256.toLowerCase() ? { status: 'sha256 verified against BBBike CHECKSUM.txt' } : { status: 'MISMATCH', bad: true };
    if (md5) return md5File(file) === md5.toLowerCase() ? { status: 'md5 verified against BBBike CHECKSUM.txt' } : { status: 'MISMATCH', bad: true };
    return { status: 'CHECKSUM.txt had no entry for this file' };
  } catch { return { status: 'checksum fetch failed' }; }
}
async function* lines(file) {
  const rl = readline.createInterface({ input: fs.createReadStream(file).pipe(zlib.createGunzip()), crlfDelay: Infinity });
  for await (const l of rl) if (l) yield JSON.parse(l);
}
const mDist = (aLat, aLon, bLat, bLon) => Math.hypot((aLat - bLat) * 111320, (aLon - bLon) * 111320 * Math.cos(aLat * Math.PI / 180));

/** Place records inside the final rectangle, with nearest-address fill for high schools, malls and parks. */
async function writePlaces(m, srcDir, outDir, bounds) {
  const [s, w, n, e] = bounds;
  const grid = new Map();
  const key = (la, lo) => `${Math.floor(la * 1000)}:${Math.floor(lo * 1000)}`;
  for await (const a of lines(path.join(srcDir, 'addresses.jsonl.gz'))) {
    if (a.lat < s - 0.002 || a.lat > n + 0.002 || a.lon < w - 0.002 || a.lon > e + 0.002) continue;
    const k = key(a.lat, a.lon);
    (grid.get(k) ?? grid.set(k, []).get(k)).push(a);
  }
  const out = zlib.createGzip(); const done = pipeline(out, fs.createWriteStream(path.join(outDir, 'pois.jsonl.gz')));
  const derived = { high_school: 0, shopping_mall: 0, park: 0 }, total = { high_school: 0, shopping_mall: 0, park: 0 };
  let count = 0;
  for await (const p of lines(path.join(srcDir, 'pois.jsonl.gz'))) {
    if (p.lat < s || p.lat > n || p.lon < w || p.lon > e) continue;
    if (p.sub in total) {
      total[p.sub]++;
      if (!((p.hn && p.st) || p.full)) {
        const gi = Math.floor(p.lat * 1000), gj = Math.floor(p.lon * 1000);
        let best = null, bd = 75.0001;
        for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (const a of grid.get(`${gi + di}:${gj + dj}`) ?? []) {
          const d = mDist(p.lat, p.lon, a.lat, a.lon);
          if (d < bd) { bd = d; best = a; }
        }
        if (best) {
          p.full = `≈ ${best.number} ${best.street}${best.city ? `, ${best.city}` : ''}${best.postcode ? ` ${best.postcode}` : ''} (nearest mapped address, ${Math.round(bd)} m)`.replace(/[\r\n\t]+/g, ' ');
          derived[p.sub]++;
        }
      }
    }
    if (!out.write(JSON.stringify(p) + '\n')) await new Promise((r) => out.once('drain', r));
    count++;
  }
  out.end(); await done;
  return { count, derived, total };
}

async function build(m) {
  const t0 = Date.now(), src = `${m.id.replace(/-metro$/, '')}-src`, srcDir = path.join(DATA, src), pbf = path.join(DATA, `${src}.osm.pbf`);
  const t = {};
  try {
    fs.mkdirSync(DATA, { recursive: true });
    const url = `https://download.bbbike.org/osm/bbbike/${m.bbike}/${m.bbike}.osm.pbf`;
    await download(url, pbf); t.fetch = +((Date.now() - t0) / 1000).toFixed(1);
    const sum = await publishedChecksum(m, pbf);
    if (sum.bad) throw new Error('published checksum mismatch');
    const x0 = Date.now();
    const ex = spawnSync(process.execPath, ['--max-old-space-size=2560', 'scripts/geofabrik/extract.mjs', pbf, srcDir], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 });
    if (ex.status !== 0) throw new Error(`extract failed: ${(ex.stderr || ex.stdout).split('\n').filter(Boolean).slice(-3).join(' | ')}`);
    t.extract = +((Date.now() - x0) / 1000).toFixed(1);
    const sourceSha = sha256File(pbf);
    const st = JSON.parse(fs.readFileSync(path.join(srcDir, 'stats.json'), 'utf8'));
    st.sourceSha256 = sourceSha; st.source = `${m.bbike}.osm.pbf`; fs.writeFileSync(path.join(srcDir, 'stats.json'), JSON.stringify(st, null, 2));
    if (!keepPbf) fs.rmSync(pbf, { force: true });

    let bounds = null, lastErr = '';
    for (const scale of [1, 0.8, 0.64, 0.5, 0.4, 0.3]) {
      const b = [m.lat - m.hl * scale, m.lon - m.hw * scale, m.lat + m.hl * scale, m.lon + m.hw * scale].map((v) => +v.toFixed(4));
      const r = spawnSync(process.execPath, ['--max-old-space-size=2560', 'scripts/geofabrik/build-bounded-region.mjs', src, m.id, ...b.map(String), m.country], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 });
      if (r.status === 0) { bounds = b; t.scale = scale; break; }
      const full = `${r.stderr || ''}\n${r.stdout || ''}`;
      lastErr = full.split('\n').filter((l) => /Error|exceeded|No ways|Expected/.test(l)).slice(0, 2).join(' | ') || full.split('\n').filter(Boolean).slice(-2).join(' | ');
      if (!/budget exceeded|No ways in/.test(full)) break;
    }
    if (!bounds) throw new Error(`bounded build failed: ${lastErr}`);

    const outDir = path.join(DATA, m.id); fs.mkdirSync(outDir, { recursive: true });
    const places = await writePlaces(m, srcDir, outDir, bounds);
    fs.writeFileSync(path.join(outDir, 'stats.json'), JSON.stringify({ source: `${m.bbike}.osm.pbf`, sourceSha256: sourceSha, mode: 'full' }, null, 2));
    const poi = spawnSync(process.execPath, ['scripts/geofabrik/build-poi-pack.mjs', m.id], { cwd: ROOT, encoding: 'utf8' });
    if (poi.status !== 0) throw new Error(`poi pack failed: ${(poi.stderr || poi.stdout).split('\n').filter(Boolean).slice(-2).join(' | ')}`);

    withIndexLock(INDEX, (index) => {
      const row = index.regions.find((r) => r.id === m.id);
      if (!row) throw new Error('metro row missing after build');
      Object.assign(row, {
        parentRegion: m.parent, scope: 'subregion', tier: 'metro-local', metro: m.name, centre: [m.lat, m.lon],
        source: `bbbike:${m.bbike}.osm.pbf`, sourceUrl: `https://download.bbbike.org/osm/bbbike/${m.bbike}/`, sourceSha256: sourceSha,
        sourceChecksum: sum.status, placesDerivedAddresses: places.derived, placesTotalInBounds: places.total,
      });
    });
    t.total = +((Date.now() - t0) / 1000).toFixed(1);
    log({ metro: m.id, status: 'installed', seconds: t, bounds, places });
    console.log(`${m.id}: installed ${JSON.stringify(bounds)} · ${sum.status} · ${JSON.stringify(t)}`);
  } catch (err) {
    log({ metro: m.id, status: 'failed', error: String(err.message || err).slice(0, 400), seconds: t });
    console.error(`${m.id}: FAILED ${String(err.message || err).slice(0, 300)}`);
  } finally {
    fs.rmSync(pbf, { force: true }); fs.rmSync(pbf + '.part', { force: true });
    fs.rmSync(srcDir, { recursive: true, force: true }); fs.rmSync(path.join(DATA, m.id), { recursive: true, force: true });
  }
}

const installed = () => { try { return new Set(JSON.parse(fs.readFileSync(INDEX, 'utf8')).regions.filter((r) => r.installed && r.tier === 'metro-local').map((r) => r.id)); } catch { return new Set(); } };
const list = METROS.filter((m) => !wanted.length || wanted.includes(m.id) || wanted.includes(m.id.replace(/-metro$/, ''))).filter((_, i) => i % wn === wi);
const have = installed();
for (const m of list) { if (have.has(m.id) && !args.includes('--force')) { console.log(`${m.id}: already installed`); continue; } await build(m); }
