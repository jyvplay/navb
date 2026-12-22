/**
 * US Census TIGER/Line 2026 PRISECROADS (primary + secondary roads, every state + DC + PR) → compact,
 * topologically noded routing chunks: public/prisec/<ST>.<sha12>.prs.bin + public/prisec/index.json.
 * Public domain source. Census lines are noded nationally, so identical endpoint coordinates join across
 * state files (interstate border crossings) without any synthetic link.
 *
 *   npx tsx scripts/tiger/build-prisec-graph.ts            # build (skips verified states) + audit
 *   npx tsx scripts/tiger/build-prisec-graph.ts CO WY      # bounded state batch
 *   npx tsx scripts/tiger/build-prisec-graph.ts --audit    # audit only
 *   npx tsx scripts/tiger/build-prisec-graph.ts --repack   # verified existing files, no downloads (PRS1 -> PRZ2)
 *
 * PRS1 (raw DEFLATE): "PRS1" | u32 headerLen | header JSON | Int32 nodeLatLon[N*2] (1e-6°) |
 *   Uint32 edgeA[E] | Uint32 edgeB[E] | Uint32 lenDm[E] | Uint8 cls[E] (pad 4) | Uint32 nameIdx[E] |
 *   Uint32 geomStart[E+1] | Int32 geomDelta[P*2] (interior points, Douglas–Peucker 20 m, delta 1e-6°)
 * cls (from RTTYP): 0 Interstate · 1 U.S. route · 2 State route · 3 County route · 4 Other/common-name road
 * Geometry is Census centreline: no lanes, ramps topology, one-way flags or turn restrictions. Not legal
 * turn-by-turn on its own; it proves which policy-constrained corridors connect.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { encodePrsTransport, inflatePrsPayload } from '../../src/reference/engine/prisecCodec';
import { decodePrsChunk, type PrsIndexEntry } from '../../src/reference/engine/prisecGraph';
import { readBounded } from '../../src/lib/boundedFetch';
import { naPlacesText } from '../../src/reference/data/geo/naPlaces.generated';

const OUT = 'public/prisec';
const YEAR = 2026;
const ZIP_LIMIT = 60 * 1048576;
const STATES: Record<string, string> = Object.fromEntries('01:AL 02:AK 04:AZ 05:AR 06:CA 08:CO 09:CT 10:DE 11:DC 12:FL 13:GA 15:HI 16:ID 17:IL 18:IN 19:IA 20:KS 21:KY 22:LA 23:ME 24:MD 25:MA 26:MI 27:MN 28:MS 29:MO 30:MT 31:NE 32:NV 33:NH 34:NJ 35:NM 36:NY 37:NC 38:ND 39:OH 40:OK 41:OR 42:PA 44:RI 45:SC 46:SD 47:TN 48:TX 49:UT 50:VT 51:VA 53:WA 54:WV 55:WI 56:WY 72:PR'.split(' ').map(x => x.split(':')));
const CLS: Record<string, number> = { I: 0, U: 1, S: 2, C: 3 };
export const PRS_CLASSES = ['Interstate', 'U.S. route', 'State route', 'County route', 'Other'];
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

function readZip(buf: Buffer): Map<string, Buffer> {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('zip EOCD');
  const count = buf.readUInt16LE(eocd + 10); let p = buf.readUInt32LE(eocd + 16); const files = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nl);
    const ds = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28), data = buf.subarray(ds, ds + csize);
    if (/\.(shp|dbf)$/.test(name)) files.set(name.slice(-3), method === 8 ? zlib.inflateRawSync(data) : Buffer.from(data));
    p += 46 + nl + el + cl;
  }
  return files;
}
function readDbf(buf: Buffer, wanted: string[]) {
  const n = buf.readUInt32LE(4), hl = buf.readUInt16LE(8), rl = buf.readUInt16LE(10); const f: Array<{ name: string; off: number; len: number }> = []; let off = 1;
  for (let p = 32; p < hl - 1 && buf[p] !== 0x0d; p += 32) { const len = buf[p + 16]; f.push({ name: buf.toString('ascii', p, p + 11).replace(/\0.*$/, ''), off, len }); off += len; }
  const picks = f.filter(x => wanted.includes(x.name));
  return Array.from({ length: n }, (_, r) => Object.fromEntries(picks.map(x => [x.name, buf.toString('latin1', hl + r * rl + x.off, hl + r * rl + x.off + x.len).trim()])) as Record<string, string>);
}
function readShp(buf: Buffer): Float64Array[][] {
  const shapes: Float64Array[][] = []; let p = 100;
  while (p + 8 <= buf.length) {
    const lw = buf.readInt32BE(p + 4), s = p + 8, type = buf.readInt32LE(s), parts: Float64Array[] = [];
    if (type === 3 || type === 13 || type === 23) {
      const np = buf.readInt32LE(s + 36), pts = buf.readInt32LE(s + 40), po = s + 44, ptOff = po + np * 4;
      for (let k = 0; k < np; k++) {
        const a = buf.readInt32LE(po + k * 4), b = k + 1 < np ? buf.readInt32LE(po + (k + 1) * 4) : pts, flat = new Float64Array((b - a) * 2);
        for (let i = a, j = 0; i < b; i++, j += 2) { flat[j] = buf.readDoubleLE(ptOff + i * 16); flat[j + 1] = buf.readDoubleLE(ptOff + i * 16 + 8); }
        parts.push(flat);
      }
    }
    shapes.push(parts); p = s + lw * 2;
  }
  return shapes;
}
const R = 6371008.8, D2R = Math.PI / 180;
function hav(la1: number, lo1: number, la2: number, lo2: number) { const a = Math.sin((la2 - la1) * D2R / 2) ** 2 + Math.cos(la1 * D2R) * Math.cos(la2 * D2R) * Math.sin((lo2 - lo1) * D2R / 2) ** 2; return 2 * R * Math.asin(Math.min(1, Math.sqrt(a))); }
function dp(pts: number[][], tolM: number): number[][] {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1; const st: Array<[number, number]> = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop()!; const cos = Math.cos(pts[a][0] * D2R); let best = -1, bi = -1;
    const ax = pts[a][1] * cos, ay = pts[a][0], bx = pts[b][1] * cos, by = pts[b][0], dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    for (let i = a + 1; i < b; i++) { const px = pts[i][1] * cos, py = pts[i][0]; let t = L ? ((px - ax) * dx + (py - ay) * dy) / L : 0; t = Math.max(0, Math.min(1, t)); const d = Math.hypot(px - ax - t * dx, py - ay - t * dy) * 111320; if (d > best) { best = d; bi = i; } }
    if (best > tolM) { keep[bi] = 1; st.push([a, bi], [bi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

async function fetchZip(fips: string): Promise<Buffer> {
  const url = `https://www2.census.gov/geo/tiger/TIGER${YEAR}/PRISECROADS/tl_${YEAR}_${fips}_prisecroads.zip`;
  for (let i = 0; i < 3; i++) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(60_000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return Buffer.from(await readBounded(r, ZIP_LIMIT)); }
    catch (e) { if (i === 2) throw e; await new Promise(r => setTimeout(r, 1500 * (i + 1))); }
  }
  throw new Error('unreachable');
}

function buildState(fips: string, st: string, zip: Buffer) {
  const f = readZip(zip), shapes = readShp(f.get('shp')!), attrs = readDbf(f.get('dbf')!, ['FULLNAME', 'RTTYP', 'MTFCC']);
  const nodeKey = new Map<string, number>(), nodes: number[] = [], strings = [''], sIdx = new Map([['', 0]]);
  const A: number[] = [], B: number[] = [], L: number[] = [], C: number[] = [], N: number[] = [], G: number[] = [0], GD: number[] = [];
  const node = (lat: number, lon: number) => { const la = Math.round(lat * 1e6), lo = Math.round(lon * 1e6), k = la + ',' + lo; let v = nodeKey.get(k); if (v === undefined) { v = nodes.length / 2; nodeKey.set(k, v); nodes.push(la, lo); } return v; };
  const cc = [0, 0, 0, 0, 0]; let km = 0;
  // TIGER features are aggregated per LINEARID, so intersections are interior vertices. Count every exact
  // Census vertex; split a feature wherever a vertex is shared with another feature (true topological junction).
  // Junction = vertex with ≥3 distinct neighbouring vertices, or any feature endpoint. Overlapping concurrent
  // route features share identical vertices with the same 2 neighbours and therefore are NOT split there.
  const nb1 = new Map<string, string>(), nb2 = new Map<string, string>(), junction = new Set<string>();
  const kOf = (part: Float64Array, j: number) => Math.round(part[j * 2 + 1] * 1e6) + ',' + Math.round(part[j * 2] * 1e6);
  const link = (k: string, m: string) => { const a1 = nb1.get(k); if (a1 === undefined) { nb1.set(k, m); return; } if (a1 === m) return; const a2 = nb2.get(k); if (a2 === undefined) { nb2.set(k, m); return; } if (a2 !== m) junction.add(k); };
  for (const parts of shapes) for (const part of parts) { const n = part.length / 2; if (n < 2) continue; junction.add(kOf(part, 0)); junction.add(kOf(part, n - 1)); for (let j = 1; j < n; j++) { const k = kOf(part, j - 1), m = kOf(part, j); if (k !== m) { link(k, m); link(m, k); } } }
  nb1.clear(); nb2.clear();
  const seenEdge = new Set<string>();
  const emit = (pts: number[][], cls: number, name: number) => {
    if (pts.length < 2) return; let len = 0; for (let j = 1; j < pts.length; j++) len += hav(pts[j - 1][0], pts[j - 1][1], pts[j][0], pts[j][1]);
    if (len < 0.5) return;
    const s = dp(pts, 20);
    const na = node(s[0][0], s[0][1]), nbn = node(s.at(-1)![0], s.at(-1)![1]);
    const ek = (na < nbn ? na + ':' + nbn : nbn + ':' + na) + ':' + cls + ':' + Math.round(len);
    if (seenEdge.has(ek)) return; seenEdge.add(ek);
    A.push(na); B.push(nbn); /* */ L.push(Math.round(len * 10)); C.push(cls); N.push(name);
    let pla = Math.round(s[0][0] * 1e6), plo = Math.round(s[0][1] * 1e6);
    for (let j = 1; j < s.length - 1; j++) { const la = Math.round(s[j][0] * 1e6), lo = Math.round(s[j][1] * 1e6); GD.push(la - pla, lo - plo); pla = la; plo = lo; }
    G.push(GD.length / 2); cc[cls]++; km += len / 1000;
  };
  for (let i = 0; i < shapes.length; i++) {
    const a = attrs[i]; const cls = CLS[a.RTTYP] ?? 4;
    let name = sIdx.get(a.FULLNAME); if (name === undefined) { name = strings.length; strings.push(a.FULLNAME); sIdx.set(a.FULLNAME, name); }
    for (const part of shapes[i]) {
      const n = part.length / 2; if (n < 2) continue;
      let cur: number[][] = [];
      for (let j = 0; j < n; j++) {
        const la = part[j * 2 + 1], lo = part[j * 2]; cur.push([la, lo]);
        if (j > 0 && j < n - 1 && junction.has(Math.round(la * 1e6) + ',' + Math.round(lo * 1e6))) { emit(cur, cls, name); cur = [[la, lo]]; }
      }
      emit(cur, cls, name);
    }
  }
  const header = { format: 'PRS1', state: st, fips, tigerYear: YEAR, source: `https://www2.census.gov/geo/tiger/TIGER${YEAR}/PRISECROADS/tl_${YEAR}_${fips}_prisecroads.zip`, nodes: nodes.length / 2, edges: A.length, km: Math.round(km), classCounts: Object.fromEntries(PRS_CLASSES.map((c, i) => [c, cc[i]])), strings };
  const hb = Buffer.from(JSON.stringify(header)), pre = Buffer.alloc(8); pre.write('PRS1'); pre.writeUInt32LE(hb.length, 4);
  const pad = (b: Buffer) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]);
  const raw = Buffer.concat([pad(Buffer.concat([pre, hb])), Buffer.from(Int32Array.from(nodes).buffer), Buffer.from(Uint32Array.from(A).buffer), Buffer.from(Uint32Array.from(B).buffer), Buffer.from(Uint32Array.from(L).buffer), pad(Buffer.from(Uint8Array.from(C))), Buffer.from(Uint32Array.from(N).buffer), Buffer.from(Uint32Array.from(G).buffer), Buffer.from(Int32Array.from(GD).buffer)]);
  const packed = zlib.deflateRawSync(raw, { level: 9 });
  if (!zlib.inflateRawSync(packed).equals(raw)) throw new Error('lossless round trip failed');
  return { header, packed, rawBytes: raw.length };
}

function repackExisting(indexPath: string, index: { states: PrsIndexEntry[]; totals: { bytes: number }; note?: string }) {
  const before = index.states.reduce((n, row) => n + row.bytes, 0);
  const receipts: Array<{ state: string; before: number; after: number; decodedSha256: string }> = [];
  const discard: string[] = [];
  const rows = index.states.map(row => {
    if (row.installed !== true) return row;
    if (row.file !== `/prisec/${row.state}.${row.sha256.slice(0, 12)}.prs.bin` || !/^[A-Z]{2}$/.test(row.state)) throw Error('Invalid state filename');
    const file = path.join('public', row.file);
    const old = fs.readFileSync(file);
    if (old.length !== row.bytes || sha(old) !== row.sha256) throw Error(`Source checksum failed: ${row.state}`);
    if (row.transportBytes !== undefined) return row; // Never drop a previously recorded save key.
    const raw = Buffer.from(inflatePrsPayload(old, row.rawBytes));
    const newRaw = encodePrsTransport(raw, b => zlib.deflateRawSync(b, { level: 9 }).length);
    let packed = zlib.deflateRawSync(newRaw, { level: 9 });
    const smaller = spawnSync('python3', ['scripts/compact-zopfli.py'], { input: packed, maxBuffer: 8 * 1024 * 1024 });
    if (smaller.status === 0 && smaller.stdout.length > 0 && smaller.stdout.length < packed.length) packed = smaller.stdout;
    if (!raw.equals(inflatePrsPayload(packed, newRaw.length))) throw Error(`Lossless round trip failed: ${row.state}`);
    if (packed.length >= old.length) return row;
    const hash = sha(packed), next = `/prisec/${row.state}.${hash.slice(0, 12)}.prs.bin`;
    fs.writeFileSync(path.join('public', next), packed);
    receipts.push({ state: row.state, before: old.length, after: packed.length, decodedSha256: sha(raw) });
    discard.push(file);
    return { ...row, file: next, bytes: packed.length, sha256: hash, transportBytes: newRaw.length,
      previous: { file: row.file, bytes: row.bytes, sha256: row.sha256 } };
  });
  if (receipts.length) {
    const after = rows.reduce((n, row) => n + row.bytes, 0);
    const next = { ...index, states: rows, totals: { ...index.totals, bytes: after },
      note: 'Census primary+secondary centrelines; planning only. PRZ2 restores exact PRS1 bytes. Previous paths identify compatible saved copies, not hosted files.' };
    fs.writeFileSync(`${indexPath}.tmp`, JSON.stringify(next, null, 1) + '\n');
    fs.renameSync(`${indexPath}.tmp`, indexPath);
    for (const file of discard) fs.rmSync(file);
    const report = { at: new Date().toISOString(), files: receipts.length, before, after, saved: before - after, receipts };
    fs.writeFileSync('docs/prisec-compression-receipt.json', JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({ files: report.files, before, after, saved: report.saved }));
  } else console.log('No state files were rewritten.');
}

// --------------------------------- national audit -------------------------------------------------
type Policy = { id: string; label: string; allow: (c: number) => boolean };
const POLICIES: Policy[] = [
  { id: 'all', label: 'All primary/secondary roads', allow: () => true },
  { id: 'noInterstate', label: 'No Interstates (U.S./state/county/other)', allow: c => c !== 0 },
  { id: 'stateOnly', label: 'State routes only', allow: c => c === 2 },
  { id: 'noInterstateNoState', label: 'No Interstate and no state route (U.S./county/other only)', allow: c => c === 1 || c === 3 || c === 4 },
  { id: 'localOnly', label: 'County/other roads only (no numbered Interstate/U.S./state)', allow: c => c === 3 || c === 4 },
];

function audit() {
  const idx = JSON.parse(fs.readFileSync(path.join(OUT, 'index.json'), 'utf8'));
  const key = new Map<string, number>(); const lat: number[] = [], lon: number[] = []; const EA: number[] = [], EB: number[] = [], EL: number[] = [], EC: number[] = [];
  const installed = (idx.states as PrsIndexEntry[]).filter(s => s.installed && s.bytes > 0 && /^[a-f0-9]{64}$/.test(s.sha256) && s.file === `/prisec/${s.state}.${s.sha256.slice(0, 12)}.prs.bin` && fs.existsSync(path.join('public', s.file)) && sha(fs.readFileSync(path.join('public', s.file))) === s.sha256);
  for (const s of installed) {
    const c = decodePrsChunk(fs.readFileSync(path.join('public', s.file)), s.transportBytes ?? s.rawBytes); const map = new Uint32Array(c.nodes.length / 2);
    for (let i = 0; i < map.length; i++) { const k = c.nodes[i * 2] + ',' + c.nodes[i * 2 + 1]; let v = key.get(k); if (v === undefined) { v = lat.length; key.set(k, v); lat.push(c.nodes[i * 2] / 1e6); lon.push(c.nodes[i * 2 + 1] / 1e6); } map[i] = v; }
    for (let e = 0; e < c.a.length; e++) { EA.push(map[c.a[e]]); EB.push(map[c.b[e]]); EL.push(c.lenDm[e]); EC.push(c.cls[e]); }
  }
  const NN = lat.length;
  const places = new Map<string, { name: string; st: string; lat: number; lon: number; pop: number }>();
  for (const line of naPlacesText().trim().split('\n')) { const [name, admin, cc, la, lo, pop] = line.split('|'); if (cc !== 'US' || !admin) continue; const p = { name, st: admin, lat: +la, lon: +lo, pop: +pop || 0 }; const cur = places.get(admin); if (!cur || p.pop > cur.pop) places.set(admin, p); }
  const result: Record<string, unknown> = {};
  for (const pol of POLICIES) {
    const parent = new Int32Array(NN).map((_, i) => i); const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    const used = new Uint8Array(NN); let km = 0;
    for (let e = 0; e < EA.length; e++) if (pol.allow(EC[e])) { used[EA[e]] = used[EB[e]] = 1; km += EL[e] / 10000; const ra = find(EA[e]), rb = find(EB[e]); if (ra !== rb) parent[ra] = rb; }
    const size = new Map<number, number>(); let usedN = 0; for (let i = 0; i < NN; i++) if (used[i]) { usedN++; const r = find(i); size.set(r, (size.get(r) ?? 0) + 1); }
    let bigRoot = -1, big = 0; for (const [r, n] of size) if (n > big) { big = n; bigRoot = r; }
    // Snap each state's most populous place to the nearest allowed node (≤ 15 km) and test membership in the largest piece.
    const snaps: Record<string, string> = {}; let inMain = 0, tried = 0;
    for (const [st, p] of places) {
      if (st === 'HI' || st === 'AK' || st === 'PR') continue; tried++;
      let best = Infinity, bi = -1; for (let i = 0; i < NN; i++) { if (!used[i] || Math.abs(lat[i] - p.lat) > 0.2 || Math.abs(lon[i] - p.lon) > 0.3) continue; const d = hav(p.lat, p.lon, lat[i], lon[i]); if (d < best) { best = d; bi = i; } }
      const ok = bi >= 0 && best <= 15000 && find(bi) === bigRoot; if (ok) inMain++; snaps[st] = ok ? 'connected' : bi < 0 || best > 15000 ? 'no allowed road within 15 km' : 'isolated piece';
    }
    result[pol.id] = { label: pol.label, roadKm: Math.round(km), nodes: usedN, pieces: size.size, largestPiecePct: +(100 * big / Math.max(1, usedN)).toFixed(1), lower48HubPlacesConnected: inMain, lower48Tried: tried, perState: snaps };
  }
  const report = { generatedAt: new Date().toISOString(), source: `US Census TIGER/Line PRISECROADS (public domain; installed vintages: ${[...new Set(installed.map(s => s.tigerYear))].join(', ')})`, states: installed.length, catalogStates: idx.states.length, installedStateIds: installed.map(s => s.state), nationalNodes: NN, nationalEdges: EA.length,
    method: 'Union–find connectivity on the Census national topology (identical endpoint coordinates join across state files). A place counts as connected only when its nearest allowed road node (≤15 km) lies in the largest piece for that policy.',
    limits: 'Census centrelines lack one-way, ramp and turn-restriction data; connectivity is necessary but not sufficient for legal turn-by-turn. Canada and Mexico are not in TIGER and stay on the Natural Earth signed graph.', policies: result };
  fs.writeFileSync(path.join(OUT, 'connectivity.json'), JSON.stringify(report, null, 1) + '\n');
  fs.mkdirSync('test-results', { recursive: true }); fs.writeFileSync('test-results/prisec-connectivity.json', JSON.stringify(report, null, 1) + '\n');
  for (const [k, v] of Object.entries(result)) { const r = v as { roadKm: number; pieces: number; largestPiecePct: number; lower48HubPlacesConnected: number; lower48Tried: number }; console.log(`${k.padEnd(20)} km=${r.roadKm} pieces=${r.pieces} largest=${r.largestPiecePct}% places ${r.lower48HubPlacesConnected}/${r.lower48Tried}`); }
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const ip = path.join(OUT, 'index.json');
  const idx = fs.existsSync(ip) ? JSON.parse(fs.readFileSync(ip, 'utf8')) : { version: 1, states: [] as Array<Record<string, unknown>> };
  if (process.argv.includes('--repack')) repackExisting(ip, idx);
  else if (!process.argv.includes('--audit')) {
    const have = new Map<string, Record<string, unknown>>((idx.states as Array<Record<string, unknown>>).filter(s => {
      const file = String(s.file ?? '');
      if (!/^\/prisec\/[A-Z]{2}\.[a-f0-9]{12}\.prs\.bin$/.test(file)) return false;
      const full = path.join('public', file);
      return fs.existsSync(full) && fs.statSync(full).isFile() && fs.statSync(full).size === s.bytes && sha(fs.readFileSync(full)) === s.sha256;
    }).map(s => [String(s.fips), s]));
    const selected = process.argv.slice(2).filter(a => !a.startsWith('--')).map(a => a.toUpperCase());
    if (selected.some(st => !Object.values(STATES).includes(st))) throw new Error('Unknown Census state abbreviation');
    const todo = Object.entries(STATES).filter(([f, st]) => !have.has(f) && (!selected.length || selected.includes(st)));
    let cur = 0, failed = 0;
    await Promise.all(Array.from({ length: 3 }, async () => {
      while (cur < todo.length) {
        const [fips, st] = todo[cur++];
        try {
          const z = await fetchZip(fips); const b = buildState(fips, st, z); const h = sha(b.packed), file = `/prisec/${st}.${h.slice(0, 12)}.prs.bin`;
          fs.writeFileSync(path.join('public', file), b.packed);
          const dec = decodePrsChunk(b.packed, b.rawBytes);
          let minLat = Infinity, minLon = Infinity, maxLat = -Infinity, maxLon = -Infinity;
          for (let k = 0; k < dec.nodes.length; k += 2) {
            const la = dec.nodes[k] / 1e6, lo = dec.nodes[k + 1] / 1e6;
            if (la < minLat) minLat = la; if (la > maxLat) maxLat = la;
            if (lo < minLon) minLon = lo; if (lo > maxLon) maxLon = lo;
          }
          const bbox: [number, number, number, number] = [
            Math.round(minLat * 1e5) / 1e5, Math.round(minLon * 1e5) / 1e5,
            Math.round(maxLat * 1e5) / 1e5, Math.round(maxLon * 1e5) / 1e5,
          ];
          have.set(fips, { fips, state: st, file, bytes: b.packed.length, rawBytes: b.rawBytes, sha256: h, zipBytes: z.length, sourceZipSha256: sha(z), nodes: b.header.nodes, edges: b.header.edges, km: b.header.km, bbox, classCounts: b.header.classCounts, tigerYear: YEAR });
          console.log(`${st}: ${b.header.edges} edges · ${b.header.km} km · ${(b.packed.length / 1048576).toFixed(2)} MiB`);
        } catch (e) { failed++; console.log(`${st}: FAILED ${(e as Error).message}`); }
      }
    }));
    // Preserve the complete 52-source catalog; only actual size/hash-verified files are installed.
    const installedRows = [...have.values()].map(row => ({ ...row, installed: true }));
    const existingByState = new Map<string, Record<string, unknown>>((idx.states as Array<Record<string, unknown>>).map(row => [String(row.state), row]));
    idx.states = Object.entries(STATES).map(([fips, state]) => have.get(fips)
      ? { ...have.get(fips), installed: true }
      : { ...existingByState.get(state), fips, state, file: '', sha256: '', bytes: 0, rawBytes: 0, nodes: 0, edges: 0, km: 0, installed: false, note: 'Catalog only: not built in this deployment.' })
      .sort((a, b) => String(a.state).localeCompare(String(b.state)));
    idx.catalogStates = idx.states.length;
    idx.totals = { states: installedRows.length, edges: installedRows.reduce((n: number, s: Record<string, unknown>) => n + Number(s.edges), 0), km: installedRows.reduce((n: number, s: Record<string, unknown>) => n + Number(s.km), 0), bytes: installedRows.reduce((n: number, s: Record<string, unknown>) => n + Number(s.bytes), 0) };
    idx.note = 'Census primary+secondary centrelines; planning only. Installed means a local file exists and SHA-256 matches; no one-way/turn verification.';
    fs.writeFileSync(ip + '.tmp', JSON.stringify(idx, null, 1) + '\n');
    fs.renameSync(ip + '.tmp', ip);
    console.log(JSON.stringify(idx.totals));
    if (failed) process.exitCode = 1;
  }
  audit();
}
if (process.argv[1]?.includes('build-prisec-graph')) void main().catch(e => { console.error(e); process.exitCode = 1; });
