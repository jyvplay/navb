#!/usr/bin/env node
/**
 * build-na-roadnet.mjs — Continent-wide offline road network builder.
 *
 * Source: Natural Earth 10m "Roads – North America supplement" v4.1 (public domain):
 *   • every signed Interstate, US Highway, Canadian provincial/Trans-Canada highway,
 *     Mexican federal/state highway and US/Canadian state/provincial route, plus ferries; AND
 *   • all open drivable unnumbered secondary / other-paved / regional-local connector roads in
 *     the dataset (explicitly labelled "... road (unnumbered)" so they never claim a route shield).
 *   Only Closed, Under-Construction ("U/C") and pedestrian Trail features are excluded (99.96% of
 *   the dataset's road-km retained).
 *
 * Output: src/reference/data/geo/naRoadNetwork.generated.ts — lazily-decoded typed-array graph.
 * Follow immediately with `node scripts/pack-geo-modules.mjs` to pack columns with delta-shuffle + Zopfli.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const args = Object.fromEntries(process.argv.slice(2).map(a => { const m = a.match(/^--([^=]+)=(.*)$/); return m ? [m[1], m[2]] : [a.replace(/^--/, ''), true]; }));
const ZIP = args.zip || '/tmp/ne_na_roads.zip';
const SHP = args.shp || '/tmp/ne/ne_10m_roads_north_america.shp';
const DBF = SHP.replace(/\.shp$/, '.dbf');
const CITIES = args.cities || '/tmp/cities5000.txt';
const ADMIN1 = args.admin1 || '/tmp/admin1.txt';
const OUT_DIR = path.join(ROOT, 'src', 'reference', 'data', 'geo');

const SNAP_M = 45;            // endpoint / T-junction snap tolerance
const SIMPLIFY_DEG = 0.0007;  // ~75 m Douglas-Peucker tolerance for display geometry (source accuracy ~100 m)
const COORD_SCALE = 1e5;      // node coordinates
const GEOM_SCALE = 1e4;       // interior display vertices (11 m)

const R = 6371008.8;
const rad = d => d * Math.PI / 180;
function haversineM(lat1, lon1, lat2, lon2) {
  const dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}
function douglasPeucker(pts, tol) {
  const n = pts.length;
  if (n <= 2) return pts.map((_, i) => i);
  const keep = new Uint8Array(n); keep[0] = 1; keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    if (e - s < 2) continue;
    const ax = pts[s][0], ay = pts[s][1], bx = pts[e][0], by = pts[e][1];
    const cosLat = Math.cos(rad((ay + by) / 2));
    const dx = (bx - ax) * cosLat, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let best = -1, bestD = 0;
    for (let i = s + 1; i < e; i++) {
      const px = (pts[i][0] - ax) * cosLat, py = pts[i][1] - ay;
      let d;
      if (len2 === 0) d = Math.hypot(px, py);
      else {
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / len2));
        d = Math.hypot(px - t * dx, py - t * dy);
      }
      if (d > bestD) { bestD = d; best = i; }
    }
    if (bestD > tol && best > 0) { keep[best] = 1; stack.push([s, best], [best, e]); }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}

function readZipShpDbf(zipPath) {
  const buf = fs.readFileSync(zipPath);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip EOCD not found');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  let shpBuf = null, dbfBuf = null;
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (name.endsWith('.shp') || name.endsWith('.dbf')) {
      const lNameLen = buf.readUInt16LE(localOff + 26), lExtraLen = buf.readUInt16LE(localOff + 28);
      const data = buf.subarray(localOff + 30 + lNameLen + lExtraLen, localOff + 30 + lNameLen + lExtraLen + csize);
      const raw = method === 8 ? zlib.inflateRawSync(data) : Buffer.from(data);
      if (name.endsWith('.shp')) shpBuf = raw;
      else dbfBuf = raw;
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  if (!shpBuf || !dbfBuf) throw new Error('zip missing .shp/.dbf');
  return { shpBuf, dbfBuf };
}

function parseDbf(dbf, wanted) {
  const records = dbf.readUInt32LE(4), headerLen = dbf.readUInt16LE(8), recordLen = dbf.readUInt16LE(10);
  const fields = [];
  let off = 1;
  for (let q = 32; q < headerLen - 1 && dbf[q] !== 0x0d; q += 32) {
    const name = dbf.toString('ascii', q, q + 11).replace(/\0.*$/, '');
    const len = dbf[q + 16];
    if (wanted.includes(name)) fields.push({ name, off, len });
    off += len;
  }
  const out = new Array(records);
  for (let r = 0; r < records; r++) {
    const base = headerLen + r * recordLen;
    const row = {};
    for (const f of fields) row[f.name] = dbf.toString('latin1', base + f.off, base + f.off + f.len).trim();
    out[r] = row;
  }
  return out;
}

function parseShp(shp) {
  const shapes = [];
  let p = 100;
  while (p + 8 <= shp.length) {
    const lenWords = shp.readInt32BE(p + 4);
    const start = p + 8;
    const type = shp.readInt32LE(start);
    const parts = [];
    if (type === 3 || type === 13 || type === 23) {
      const numParts = shp.readInt32LE(start + 36);
      const numPoints = shp.readInt32LE(start + 40);
      const partsOff = start + 44;
      const ptsOff = partsOff + numParts * 4;
      for (let k = 0; k < numParts; k++) {
        const a = shp.readInt32LE(partsOff + k * 4);
        const b = k + 1 < numParts ? shp.readInt32LE(partsOff + (k + 1) * 4) : numPoints;
        const line = new Array(b - a);
        for (let i = a, j = 0; i < b; i++, j++) {
          line[j] = [shp.readDoubleLE(ptsOff + i * 16), shp.readDoubleLE(ptsOff + i * 16 + 8)];
        }
        parts.push(line);
      }
    }
    shapes.push(parts);
    p = start + lenWords * 2;
  }
  return shapes;
}

const US_ABBR = { Alabama: 'AL', Alaska: 'AK', Arizona: 'AZ', Arkansas: 'AR', California: 'CA', Colorado: 'CO', Connecticut: 'CT', Delaware: 'DE', 'District of Columbia': 'DC', Florida: 'FL', Georgia: 'GA', Hawaii: 'HI', Idaho: 'ID', Illinois: 'IL', Indiana: 'IN', Iowa: 'IA', Kansas: 'KS', Kentucky: 'KY', Louisiana: 'LA', Maine: 'ME', Maryland: 'MD', Massachusetts: 'MA', Michigan: 'MI', Minnesota: 'MN', Mississippi: 'MS', Missouri: 'MO', Montana: 'MT', Nebraska: 'NE', Nevada: 'NV', 'New Hampshire': 'NH', 'New Jersey': 'NJ', 'New Mexico': 'NM', 'New York': 'NY', 'North Carolina': 'NC', 'North Dakota': 'ND', Ohio: 'OH', Oklahoma: 'OK', Oregon: 'OR', Pennsylvania: 'PA', 'Rhode Island': 'RI', 'South Carolina': 'SC', 'South Dakota': 'SD', Tennessee: 'TN', Texas: 'TX', Utah: 'UT', Vermont: 'VT', Virginia: 'VA', Washington: 'WA', 'West Virginia': 'WV', Wisconsin: 'WI', Wyoming: 'WY', 'Puerto Rico': 'PR' };
const CA_ABBR = { Alberta: 'AB', 'British Columbia': 'BC', Manitoba: 'MB', 'New Brunswick': 'NB', 'Newfoundland and Labrador': 'NL', 'Nova Scotia': 'NS', 'Northwest Territories': 'NT', Nunavut: 'NU', Ontario: 'ON', 'Prince Edward Island': 'PE', Quebec: 'QC', Saskatchewan: 'SK', Yukon: 'YT' };
const TCH_PROVINCES = new Set(['BC', 'AB', 'SK', 'MB', 'NB', 'NS', 'PE', 'NL']);
const COUNTRY_CODE = { 'United States': 0, Canada: 1, Mexico: 2, Belize: 3 };

function unnumberedLabel(p) {
  const st = p.state || '';
  const ab = US_ABBR[st] || CA_ABBR[st] || st || (p.country === 'Mexico' ? 'MEX' : p.country === 'Canada' ? 'CA' : p.country === 'Belize' ? 'BZ' : 'NA');
  const kind = p.type === 'Secondary' ? 'secondary road' : p.type === 'Primary' ? 'primary road' : p.type === 'Unpaved' ? 'unpaved road' : p.type === 'Winter' ? 'winter road' : p.type === 'Tollway' ? 'toll road' : p.type === 'Freeway' ? 'expressway' : 'local paved road';
  return `${ab} ${kind} (unnumbered)`;
}

function roadName(p) {
  const num = p.number ? String(p.number).trim() : '';
  const cls = p.class;
  const st = p.state || '';
  if (p.type === 'Ferry') return { name: 'Ferry', signed: true };
  if (!num) return { name: unnumberedLabel(p), signed: false };
  if (p.country === 'United States') {
    const ab = US_ABBR[st] || '';
    if (cls === 'Interstate') return { name: `I-${num}`, signed: true };
    if (cls === 'Federal') return { name: `US-${num}`, signed: true };
    if (cls === 'State') return { name: ab ? `${ab}-${num}` : `SR-${num}`, signed: true };
    return { name: ab ? `${ab} ${num}` : num, signed: true };
  }
  if (p.country === 'Canada') {
    const ab = CA_ABBR[st] || '';
    const tch = num === '1' && TCH_PROVINCES.has(ab) ? ' (Trans-Canada)' : '';
    return { name: `${ab ? ab + ' ' : ''}Hwy ${num}${tch}`, signed: true };
  }
  if (p.country === 'Mexico') {
    if (cls === 'Federal') return { name: `MEX-${num}`, signed: true };
    return { name: st ? `${st} ${num}` : `MEX ${num}`, signed: true };
  }
  if (p.country === 'Belize') return { name: `Belize Hwy ${num}`, signed: true };
  return { name: unnumberedLabel(p), signed: false };
}
const TYPE_IDS = { Freeway: 0, Tollway: 1, Primary: 2, Secondary: 3, 'Other Paved': 4, Paved: 4, Unpaved: 5, Winter: 6, Ferry: 7, Trail: 8 };
const CLASS_IDS = { Interstate: 0, Federal: 1, State: 2, Other: 3 };

function loadFeatures() {
  const { shpBuf, dbfBuf } = fs.existsSync(ZIP)
    ? readZipShpDbf(ZIP)
    : { shpBuf: fs.readFileSync(SHP), dbfBuf: fs.readFileSync(DBF) };
  const attrs = parseDbf(dbfBuf, ['prefix', 'number', 'class', 'type', 'divided', 'country', 'state']);
  const shapes = parseShp(shpBuf);
  const feats = [];
  let unnumberedIncluded = 0, skippedStatus = 0, rawPts = 0, excludedKm = 0;
  for (let i = 0; i < shapes.length; i++) {
    const p = attrs[i];
    const lines = shapes[i];
    if (!lines.length) continue;
    if (p.class === 'U/C' || p.class === 'Closed' || p.type === 'Trail') {
      skippedStatus++;
      for (const line of lines) for (let j = 1; j < line.length; j++) excludedKm += haversineM(line[j - 1][1], line[j - 1][0], line[j][1], line[j][0]) / 1000;
      continue;
    }
    const rn = roadName(p);
    if (!rn.signed) unnumberedIncluded++;
    for (const line of lines) {
      if (line.length < 2) continue;
      rawPts += line.length;
      const clean = [line[0]];
      for (let j = 1; j < line.length; j++) if (line[j][0] !== clean[clean.length - 1][0] || line[j][1] !== clean[clean.length - 1][1]) clean.push(line[j]);
      if (clean.length < 2) continue;
      feats.push({ name: rn.name, signed: rn.signed, type: TYPE_IDS[p.type] ?? 4, cls: CLASS_IDS[p.class] ?? 3, country: COUNTRY_CODE[p.country] ?? 3, divided: p.divided === 'Divided', pts: clean });
    }
  }
  return { feats, unnumberedIncluded, skippedStatus, rawPts, excludedKm };
}

class UF {
  constructor(n) { this.p = new Int32Array(n); for (let i = 0; i < n; i++) this.p[i] = i; }
  find(x) { while (this.p[x] !== x) { this.p[x] = this.p[this.p[x]]; x = this.p[x]; } return x; }
  union(a, b) { a = this.find(a); b = this.find(b); if (a !== b) this.p[b] = a; }
}

function buildTopology(feats) {
  const nE = feats.length * 2;
  const eLat = new Float64Array(nE), eLon = new Float64Array(nE);
  for (let f = 0; f < feats.length; f++) {
    const a = feats[f].pts[0], b = feats[f].pts[feats[f].pts.length - 1];
    eLon[2 * f] = a[0]; eLat[2 * f] = a[1]; eLon[2 * f + 1] = b[0]; eLat[2 * f + 1] = b[1];
  }
  const CELL = 0.001;
  const key = (lat, lon) => `${Math.floor(lat / CELL)}:${Math.floor(lon / CELL)}`;
  const grid = new Map();
  for (let i = 0; i < nE; i++) { const k = key(eLat[i], eLon[i]); let arr = grid.get(k); if (!arr) grid.set(k, arr = []); arr.push(i); }
  const near = (lat, lon, out) => {
    out.length = 0;
    const cy = Math.floor(lat / CELL), cx = Math.floor(lon / CELL);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const arr = grid.get(`${cy + dy}:${cx + dx}`); if (!arr) continue;
      for (const i of arr) if (haversineM(lat, lon, eLat[i], eLon[i]) <= SNAP_M) out.push(i);
    }
    return out;
  };
  const uf = new UF(nE + feats.length * 4);
  const tmp = [];
  for (let i = 0; i < nE; i++) { near(eLat[i], eLon[i], tmp); for (const j of tmp) uf.union(i, j); }
  const splits = new Map();
  for (let f = 0; f < feats.length; f++) {
    const pts = feats[f].pts; if (pts.length < 3) continue;
    const own0 = uf.find(2 * f), own1 = uf.find(2 * f + 1);
    const bestByEndpoint = new Map();
    for (let v = 1; v < pts.length - 1; v++) {
      near(pts[v][1], pts[v][0], tmp); if (tmp.length === 0) continue;
      for (const ep of tmp) {
        const root = uf.find(ep);
        if (root === own0 || root === own1) continue;
        const d = haversineM(pts[v][1], pts[v][0], eLat[ep], eLon[ep]);
        const cur = bestByEndpoint.get(root);
        if (!cur || d < cur.d) bestByEndpoint.set(root, { v, d, ep });
      }
    }
    if (bestByEndpoint.size) { const m = new Map(); for (const [, b] of bestByEndpoint) if (!m.has(b.v)) m.set(b.v, b.ep); splits.set(f, m); }
  }
  const nodeIdOfRoot = new Map();
  const nodeLat = [], nodeLon = [], nodeCount = [];
  const nodeFor = (root, lat, lon) => {
    let id = nodeIdOfRoot.get(root);
    if (id === undefined) { id = nodeLat.length; nodeIdOfRoot.set(root, id); nodeLat.push(lat); nodeLon.push(lon); nodeCount.push(1); }
    else { nodeLat[id] += lat; nodeLon[id] += lon; nodeCount[id]++; }
    return id;
  };
  const edges = [];
  for (let f = 0; f < feats.length; f++) {
    const ft = feats[f]; const pts = ft.pts;
    const sp = splits.get(f);
    const cuts = sp ? [...sp.keys()].sort((a, b) => a - b) : [];
    let start = 0;
    const bounds = [...cuts, pts.length - 1];
    for (const cut of bounds) {
      if (cut <= start) continue;
      const seg = pts.slice(start, cut + 1);
      const rootA = start === 0 ? uf.find(2 * f) : uf.find(sp.get(start));
      const rootB = cut === pts.length - 1 ? uf.find(2 * f + 1) : uf.find(sp.get(cut));
      const a = nodeFor(rootA, seg[0][1], seg[0][0]);
      const b = nodeFor(rootB, seg[seg.length - 1][1], seg[seg.length - 1][0]);
      let len = 0; for (let i = 1; i < seg.length; i++) len += haversineM(seg[i - 1][1], seg[i - 1][0], seg[i][1], seg[i][0]);
      if (a === b && len < 30) { start = cut; continue; }
      const keep = douglasPeucker(seg, SIMPLIFY_DEG);
      const interior = [];
      for (let k = 1; k < keep.length - 1; k++) interior.push(seg[keep[k]]);
      edges.push({ a, b, name: ft.name, signed: ft.signed, type: ft.type, cls: ft.cls, country: ft.country, divided: ft.divided, lenM: Math.round(len), interior });
      start = cut;
    }
  }
  const nodes = nodeLat.map((s, i) => [s / nodeCount[i], nodeLon[i] / nodeCount[i]]);
  return { nodes, edges, splitCount: [...splits.values()].reduce((s, m) => s + m.size, 0) };
}

function bridgeGaps(nodes, edges) {
  const n = nodes.length;
  const deg = new Uint32Array(n), firstEdge = new Int32Array(n).fill(-1);
  const adj = Array.from({ length: n }, () => []);
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    deg[e.a]++; deg[e.b]++;
    if (firstEdge[e.a] < 0) firstEdge[e.a] = i;
    if (firstEdge[e.b] < 0) firstEdge[e.b] = i;
    adj[e.a].push([e.b, e.lenM]); adj[e.b].push([e.a, e.lenM]);
  }
  const CELL = 0.02;
  const grid = new Map();
  for (let i = 0; i < n; i++) { const k = `${Math.floor(nodes[i][0] / CELL)}:${Math.floor(nodes[i][1] / CELL)}`; let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(i); }
  const adjacent = (u, v) => adj[u].some(([w]) => w === v);
  const reachableWithin = (u, v, cutoff) => {
    const dist = new Map([[u, 0]]);
    const heap = [[0, u]];
    while (heap.length) {
      heap.sort((a, b) => a[0] - b[0]);
      const [d, x] = heap.shift();
      if (x === v) return true;
      if (d > (dist.get(x) ?? Infinity)) continue;
      for (const [y, w] of adj[x]) {
        const nd = d + w;
        if (nd > cutoff) continue;
        if (nd < (dist.get(y) ?? Infinity)) { dist.set(y, nd); heap.push([nd, y]); }
      }
    }
    return false;
  };
  const added = []; const used = new Set();
  const stats = { A: 0, C: 0, D: 0, F: 0 };
  const MAJOR = t => t <= 2;
  for (let u = 0; u < n; u++) {
    if (deg[u] !== 1) continue;
    const eu = edges[firstEdge[u]];
    const isFerryU = eu.type === 7;
    const maxM = isFerryU ? 15000 : MAJOR(eu.type) ? 5000 : 2500;
    const ring = Math.ceil(maxM / 1000 / (CELL * 111)) + 1;
    const cy = Math.floor(nodes[u][0] / CELL), cx = Math.floor(nodes[u][1] / CELL);
    const cands = [];
    for (let dy = -ring; dy <= ring; dy++) for (let dx = -ring; dx <= ring; dx++) {
      const arr = grid.get(`${cy + dy}:${cx + dx}`); if (!arr) continue;
      for (const v of arr) {
        if (v === u || deg[v] === 0) continue;
        const d = haversineM(nodes[u][0], nodes[u][1], nodes[v][0], nodes[v][1]);
        if (d <= maxM) cands.push([d, v]);
      }
    }
    cands.sort((a, b) => a[0] - b[0]);
    let best = null;
    for (const [d, v] of cands.slice(0, 6)) {
      if (adjacent(u, v)) continue;
      const ev = edges[firstEdge[v]];
      const vDead = deg[v] === 1;
      let rule = null;
      if (d <= 250) rule = 'A';
      else if (vDead && ev.country !== eu.country && d <= 5000) rule = 'C';
      else if ((isFerryU || ev.type === 7) && ((vDead && d <= 15000) || d <= 8000)) rule = 'D';
      else if (!reachableWithin(u, v, Math.max(6 * d, d + 2000))) rule = 'F';
      if (!rule) continue;
      best = { v, d, rule };
      break;
    }
    if (!best) continue;
    const key = u < best.v ? `${u}-${best.v}` : `${best.v}-${u}`;
    if (used.has(key)) continue;
    used.add(key);
    stats[best.rule]++;
    const bridge = { a: u, b: best.v, name: eu.name, signed: eu.signed, type: isFerryU || edges[firstEdge[best.v]].type === 7 ? 7 : Math.max(eu.type, 4), cls: eu.cls, country: eu.country, divided: false, lenM: Math.max(1, Math.round(best.d)), interior: [], bridged: true };
    added.push(bridge);
    adj[u].push([best.v, bridge.lenM]); adj[best.v].push([u, bridge.lenM]);
  }
  return { added, stats };
}

function components(nodes, edges) {
  const adj = Array.from({ length: nodes.length }, () => []);
  for (let i = 0; i < edges.length; i++) { adj[edges[i].a].push(edges[i].b); adj[edges[i].b].push(edges[i].a); }
  const comp = new Int32Array(nodes.length).fill(-1);
  let c = 0; const sizes = [];
  for (let s = 0; s < nodes.length; s++) {
    if (comp[s] !== -1) continue;
    const stack = [s]; comp[s] = c; let n = 0;
    while (stack.length) { const u = stack.pop(); n++; for (const v of adj[u]) if (comp[v] === -1) { comp[v] = c; stack.push(v); } }
    sizes.push(n); c++;
  }
  return { comp, sizes };
}

function zig(n) { return n >= 0 ? n * 2 : -n * 2 - 1; }
function writeVarint(bytes, v) { while (v >= 0x80) { bytes.push((v & 0x7f) | 0x80); v = Math.floor(v / 128); } bytes.push(v); }
function b64(buf) { return Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength).toString('base64'); }

function encode(nodes, edges, comp) {
  const nodeArr = new Int32Array(nodes.length * 2);
  for (let i = 0; i < nodes.length; i++) { nodeArr[2 * i] = Math.round(nodes[i][0] * COORD_SCALE); nodeArr[2 * i + 1] = Math.round(nodes[i][1] * COORD_SCALE); }
  const names = []; const nameIdx = new Map();
  if (nodes.length > 1048575 || edges.length > 1048575) throw new Error('node/edge count exceeds 20-bit spatial key budget');
  const eFrom = new Uint32Array(edges.length), eTo = new Uint32Array(edges.length), eName = new Uint16Array(edges.length), eFlags = new Uint8Array(edges.length), eLen = new Uint16Array(edges.length), eGeomN = new Uint16Array(edges.length);
  let lenClamped = 0;
  const geom = [];
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    let ni = nameIdx.get(e.name); if (ni === undefined) { ni = names.length; nameIdx.set(e.name, ni); names.push(e.name); }
    if (ni > 65535) throw new Error('distinct names exceed Uint16 range');
    eFrom[i] = e.a; eTo[i] = e.b; eName[i] = ni; const dam = Math.round(e.lenM / 10); if (dam > 65535) lenClamped++; eLen[i] = Math.min(65535, dam);
    eFlags[i] = (e.type & 0x0f) | ((e.cls & 0x03) << 4) | (e.divided ? 0x40 : 0) | (e.bridged ? 0x80 : 0);
    eGeomN[i] = Math.min(65535, e.interior.length);
    let pLat = Math.round(nodes[e.a][0] * GEOM_SCALE), pLon = Math.round(nodes[e.a][1] * GEOM_SCALE);
    for (let k = 0; k < eGeomN[i]; k++) {
      const la = Math.round(e.interior[k][1] * GEOM_SCALE), lo = Math.round(e.interior[k][0] * GEOM_SCALE);
      writeVarint(geom, zig(la - pLat)); writeVarint(geom, zig(lo - pLon)); pLat = la; pLon = lo;
    }
  }
  const eCountry = new Uint8Array(edges.length); for (let i = 0; i < edges.length; i++) eCountry[i] = edges[i].country;
  const geomArr = Uint8Array.from(geom);
  const compArr = new Uint32Array(comp.length); for (let i = 0; i < comp.length; i++) compArr[i] = comp[i];
  if (lenClamped) console.warn('edges with length clamped to 655 km:', lenClamped);
  return { nodeArr, eFrom, eTo, eName, eFlags, eCountry, eLen, eGeomN, geomArr, compArr, names };
}

async function main() {
  console.time('load'); const { feats, unnumberedIncluded, skippedStatus, rawPts, excludedKm } = loadFeatures(); console.timeEnd('load');
  console.log(`features kept ${feats.length} (unnumbered included ${unnumberedIncluded}), status/trail skipped ${skippedStatus}, raw vertices ${rawPts}`);
  console.time('topology'); const { nodes, edges, splitCount } = buildTopology(feats); console.timeEnd('topology');
  console.time('bridge'); const bridged = bridgeGaps(nodes, edges); console.timeEnd('bridge');
  for (const e of bridged.added) edges.push(e);
  console.log(`gap bridges added ${bridged.added.length} (A junction≤250m ${bridged.stats.A}, C border≤5km ${bridged.stats.C}, D ferry≤8/15km ${bridged.stats.D}, F missing-link(detour>6x) ${bridged.stats.F})`);
  const { comp, sizes } = components(nodes, edges);
  const order = sizes.map((s, i) => [s, i]).sort((a, b) => b[0] - a[0]);
  const mainComp = order[0][1];
  let totalKm = 0, mainKm = 0, signedKm = 0, unsignedKm = 0, signedEdges = 0, unsignedEdges = 0, pts = 0;
  for (const e of edges) {
    const km = e.lenM / 1000;
    totalKm += km;
    if (e.signed) { signedKm += km; signedEdges++; } else { unsignedKm += km; unsignedEdges++; }
    if (comp[e.a] === mainComp) mainKm += km;
    pts += e.interior.length + 2;
  }
  const datasetOpenSharePct = Number((100 * totalKm / (totalKm + excludedKm)).toFixed(2));
  console.log(`nodes ${nodes.length}, edges ${edges.length} (signed ${signedEdges}, unnumbered ${unsignedEdges}), T-splits ${splitCount}, simplified vertices ${pts}, total ${Math.round(totalKm)} km (${datasetOpenSharePct}% of NE dataset), components ${sizes.length}, main component ${(100 * mainKm / totalKm).toFixed(2)}% of km`);
  const enc = encode(nodes, edges, comp);
  const parts = { nodes: enc.nodeArr, from: enc.eFrom, to: enc.eTo, name: enc.eName, flags: enc.eFlags, country: enc.eCountry, len: enc.eLen, gn: enc.eGeomN, geom: enc.geomArr, comp: enc.compArr };
  let bytes = 0; for (const v of Object.values(parts)) bytes += v.byteLength;
  const typeKm = {};
  for (const e of edges) { const k = ['Freeway', 'Tollway', 'Primary', 'Secondary', 'OtherPaved', 'Unpaved', 'Winter', 'Ferry', 'Trail'][e.type]; typeKm[k] = (typeKm[k] || 0) + e.lenM / 1000; }
  const signedNames = enc.names.filter(n => !n.includes('(unnumbered)') && n !== 'Ferry').length;
  const meta = {
    source: 'Natural Earth 10m Roads – North America supplement v4.1 (public domain; signed routes + unnumbered secondary/local connectors)',
    builtAt: new Date().toISOString(),
    nodes: nodes.length, edges: edges.length, signedEdges, unnumberedEdges: unsignedEdges,
    names: enc.names.length, signedDesignations: signedNames, vertices: pts,
    totalKm: Math.round(totalKm), signedKm: Math.round(signedKm), unnumberedKm: Math.round(unsignedKm),
    datasetSharePct: datasetOpenSharePct,
    mainComponent: mainComp, mainComponentPct: Number((100 * mainKm / totalKm).toFixed(2)),
    components: sizes.length, bridges: bridged.stats, binaryBytes: bytes, snapM: SNAP_M, simplifyDeg: SIMPLIFY_DEG, coordScale: COORD_SCALE, geomScale: GEOM_SCALE, lenUnitM: 10, unnamedExcluded: 0, unnumberedIncluded,
    indexBits: 32,
    typeKm: Object.fromEntries(Object.entries(typeKm).map(([k, v]) => [k, Math.round(v)])),
  };
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const ts = `/* AUTO-GENERATED by scripts/build-na-roadnet.mjs — do not edit.
 * ${meta.source}
 * ${meta.nodes} nodes · ${meta.edges} edges (${meta.signedEdges} signed + ${meta.unnumberedEdges} unnumbered connectors) · ${meta.signedDesignations} signed designations · ${meta.totalKm} km (${meta.datasetSharePct}% of Natural Earth NA dataset) · ${meta.vertices} vertices
 * Main connected component carries ${meta.mainComponentPct}% of all road-km.
 * Binary payload ${(bytes / 1048576).toFixed(2)} MiB before packing. Decoded lazily on first use (see engine/naRoadGraph.ts). */
export const NA_ROADNET_META = ${JSON.stringify(meta)} as const;
export const NA_ROADNET_NAMES: string[] = ${JSON.stringify(enc.names)};
export const NA_ROADNET_B64 = {
  nodes: ${JSON.stringify(b64(enc.nodeArr))},
  from: ${JSON.stringify(b64(enc.eFrom))},
  to: ${JSON.stringify(b64(enc.eTo))},
  name: ${JSON.stringify(b64(enc.eName))},
  flags: ${JSON.stringify(b64(enc.eFlags))},
  country: ${JSON.stringify(b64(enc.eCountry))},
  len: ${JSON.stringify(b64(enc.eLen))},
  gn: ${JSON.stringify(b64(enc.eGeomN))},
  geom: ${JSON.stringify(b64(enc.geomArr))},
  comp: ${JSON.stringify(b64(enc.compArr))},
};
`;
  fs.writeFileSync(path.join(OUT_DIR, 'naRoadNetwork.generated.ts'), ts);
  console.log(`wrote naRoadNetwork.generated.ts (${(ts.length / 1048576).toFixed(2)} MiB raw TS before pack-geo-modules)`);
  fs.mkdirSync(path.join(ROOT, 'test-results'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'test-results', 'na-roadnet-build.json'), JSON.stringify(meta, null, 2));
}
main().catch(e => { console.error(e); process.exit(1); });
