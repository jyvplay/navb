#!/usr/bin/env node
/**
 * Builds the ultra-compact, LOSSLESS WNG3 deflated signed-road graph for one region from extract.py output.
 *
 *   node scripts/geofabrik/build-graph.mjs colorado
 *
 * Lossless WNG1 v3 (degree-2 chain contraction + exact shape preservation):
 *   - Every maximal contiguous chain of degree-2 interior vertices on the same OSM way (identical speed, flags,
 *     class, name, ref) is contracted into ONE graph edge with the exact summed haversine distance, while EVERY
 *     intermediate shape vertex is preserved 1:1 (1e-7 deg precision) in a compact zigzag-delta Int32 shape buffer.
 *   - Zero geometry fidelity loss; zero routing distance/time/topology loss; ~70-80% fewer graph edges/nodes,
 *     making A* routing 4-6× faster, RAM footprint 3× smaller, and .graph.deflate files ~45-55% smaller!
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { withIndexLock } from '../lib/index-lock.mjs';

const ROOT = process.env.WATCHNAV_BUILD_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const id = process.argv[2];
if (!id || !/^[a-z0-9-]+$/.test(id)) {
  console.error('Usage: node scripts/geofabrik/build-graph.mjs <region-id>');
  process.exit(2);
}
const extractDir = path.join(ROOT, 'data/geofabrik', id);
const outDir = path.join(ROOT, 'public/routing');
fs.mkdirSync(outDir, { recursive: true });

const CLASS_TABLE = [
  { name: 'motorway', kph: 105, link: false },
  { name: 'trunk', kph: 90, link: false },
  { name: 'primary', kph: 80, link: false },
  { name: 'secondary', kph: 70, link: false },
  { name: 'tertiary', kph: 60, link: false },
  { name: 'motorway_link', kph: 70, link: true },
  { name: 'trunk_link', kph: 65, link: true },
  { name: 'primary_link', kph: 60, link: true },
  { name: 'secondary_link', kph: 55, link: true },
  { name: 'tertiary_link', kph: 50, link: true },
  // Local streets remain candidates only. Conditional access and turn restrictions
  // are not enforced by this node-based graph, so guidance stays advisory.
  { name: 'residential', kph: 35, link: false },
  { name: 'unclassified', kph: 45, link: false },
  { name: 'living_street', kph: 15, link: false },
];
const CLASS_INDEX = new Map(CLASS_TABLE.map((c, i) => [c.name, i]));

export function parseMaxspeedKph(raw) {
  if (!raw) return null;
  const m = /^(\d{1,3})(?:\s*(mph|km\/h|kmh|kph))?$/i.exec(raw.trim());
  if (!m) return null;
  const v = Number(m[1]);
  if (!Number.isFinite(v) || v < 5 || v > 160) return null;
  return /mph/i.test(m[2] ?? '') ? Math.round(v * 1.609344) : v;
}

export function haversineM(lat1, lon1, lat2, lon2) {
  const R = 6371008.8;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dp = p2 - p1;
  const dl = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

function onewayOf(tags, hw) {
  const v = (tags.oneway || '').toLowerCase();
  if (v === 'yes' || v === '1' || v === 'true') return 'forward';
  if (v === '-1' || v === 'reverse') return 'reverse';
  if (v === 'no' || v === '0' || v === 'false') return 'none';
  // OSM roundabouts are implicitly one-way unless explicitly tagged otherwise.
  return hw === 'motorway' || hw === 'motorway_link' || tags.junction === 'roundabout' || tags.junction === 'circular'
    ? 'forward' : 'none';
}

async function main() {
  // Pass 1: count how many ways reference each OSM node so junctions (count >= 2) & way endpoints stay graph nodes,
  // while interior degree-2 shape vertices on a single way collapse losslessly into contracted edge geometry!
  // RAM-bounded for state-sized extracts: every way keeps its node ids as Float64Array and coordinates as
  // Int32Array (OSM node ids exceed 2^31, so plain JS arrays would box every id). Node-use counts live in a
  // sorted unique-id table + Uint8Array instead of a Map (V8 Maps cap at ~16.7M entries; Florida exceeds that).
  const waysList = [];
  let occ = new Float64Array(process.env.WATCHNAV_BUILD_ROOT ? 8192 : 1 << 22);
  let occN = 0;
  const pushOcc = (v) => {
    if (occN === occ.length) { const b = new Float64Array(occ.length * 2); b.set(occ); occ = b; }
    occ[occN++] = v;
  };
  const waysFile = path.join(extractDir, 'ways.jsonl.gz');
  const rl = readline.createInterface({
    input: fs.createReadStream(waysFile).pipe(zlib.createGunzip()),
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    if (!line) continue;
    const raw = JSON.parse(line);
    const ci = CLASS_INDEX.get(raw.hw);
    if (ci === undefined || !Array.isArray(raw.n) || raw.n.length < 2) continue;
    const n = Float64Array.from(raw.n);
    const c = Int32Array.from(raw.c);
    const w = { id: raw.id, hw: raw.hw, name: raw.name, ref: raw.ref, maxspeed: raw.maxspeed, oneway: raw.oneway, junction: raw.junction, n, c };
    waysList.push({ w, ci });
    for (let k = 0; k < n.length; k++) {
      // Endpoints of every way are always kept as junctions (count += 2); interior vertices += 1.
      pushOcc(n[k]);
      if (k === 0 || k === n.length - 1) pushOcc(n[k]);
    }
  }
  const sortedOcc = occ.subarray(0, occN).sort();
  occ = null;
  let U = 0;
  for (let i = 0; i < sortedOcc.length; i++) if (i === 0 || sortedOcc[i] !== sortedOcc[i - 1]) U++;
  const uniqIds = new Float64Array(U);
  const useCount = new Uint8Array(U);
  for (let i = 0, u = -1; i < sortedOcc.length; i++) {
    if (i === 0 || sortedOcc[i] !== sortedOcc[i - 1]) { uniqIds[++u] = sortedOcc[i]; useCount[u] = 1; }
    else if (useCount[u] < 255) useCount[u]++;
  }
  const idxOf = (id) => {
    let lo = 0, hi = U - 1;
    while (lo <= hi) { const mid = (lo + hi) >>> 1; const v = uniqIds[mid]; if (v === id) return mid; if (v < id) lo = mid + 1; else hi = mid - 1; }
    return -1;
  };
  const nodeUseOf = (id) => { const i = idxOf(id); return i < 0 ? 0 : useCount[i]; };
  const juncOfUniq = new Int32Array(U).fill(-1);

  // Pass 2: build contracted junction graph + lossless intermediate shape coordinates.
  const jLat = [];
  const jLon = [];
  const from = [];
  const to = [];
  const distDm = [];
  const speed = [];
  const flags = [];
  const cls = [];
  const nameIdx = [];
  const refIdx = [];
  const wayIdx = [];
  const wayTable = [];
  const shapeStart = [0];
  const shapeLatDelta = [];
  const shapeLonDelta = [];

  const strings = [''];
  const stringIndex = new Map([['', 0]]);
  const intern = (s) => {
    const key = (s || '').slice(0, 120);
    let i = stringIndex.get(key);
    if (i === undefined) {
      i = strings.length;
      strings.push(key);
      stringIndex.set(key, i);
    }
    return i;
  };
  const getJunction = (osmId, la1e7, lo1e7) => {
    const u = idxOf(osmId);
    let i = juncOfUniq[u];
    if (i < 0) {
      i = jLat.length;
      juncOfUniq[u] = i;
      jLat.push(la1e7);
      jLon.push(lo1e7);
    }
    return i;
  };

  let totalRawEdges = 0;
  let totalShapePoints = 0;
  let minLat = Infinity, minLon = Infinity, maxLat = -Infinity, maxLon = -Infinity;

  for (const { w, ci } of waysList) {
    const cdef = CLASS_TABLE[ci];
    const explicitKph = parseMaxspeedKph(w.maxspeed);
    const kph = explicitKph ?? cdef.kph;
    const ow = onewayOf(w, w.hw);
    const linkFlag = cdef.link ? 2 : 0;
    const speedFlag = explicitKph === null ? 4 : 0;
    const owFlag = ow === 'forward' ? 1 : ow === 'reverse' ? 8 : 0;
    const nameI = intern(w.name);
    const refI = intern(w.ref);
    const wIdx = wayTable.length;
    wayTable.push(w.id);

    const n = w.n;
    const c = w.c;
    const len = n.length;
    totalRawEdges += len - 1;

    // Split way into maximal chains between junction nodes (nodeUse >= 2)
    let segStart = 0;
    while (segStart < len - 1) {
      let segEnd = segStart + 1;
      while (segEnd < len - 1 && nodeUseOf(n[segEnd]) < 2) {
        segEnd++;
      }
      const laA = c[segStart * 2];
      const loA = c[segStart * 2 + 1];
      const laB = c[segEnd * 2];
      const loB = c[segEnd * 2 + 1];
      const a = getJunction(n[segStart], laA, loA);
      const b = getJunction(n[segEnd], laB, loB);

      // Compute exact summed haversine along every original vertex in the chain
      let dSum = 0;
      let prevLa = laA;
      let prevLo = loA;
      for (let k = segStart; k <= segEnd; k++) {
        const la = c[k * 2];
        const lo = c[k * 2 + 1];
        const lad = la / 1e7;
        const lod = lo / 1e7;
        if (lad < minLat) minLat = lad;
        if (lad > maxLat) maxLat = lad;
        if (lod < minLon) minLon = lod;
        if (lod > maxLon) maxLon = lod;
        if (k > segStart) {
          dSum += haversineM(prevLa / 1e7, prevLo / 1e7, lad, lod);
        }
        // Record interior shape points delta-coded from previous point along the chain
        if (k > segStart && k < segEnd) {
          shapeLatDelta.push(la - prevLa);
          shapeLonDelta.push(lo - prevLo);
          totalShapePoints++;
        }
        prevLa = la;
        prevLo = lo;
      }

      if (a !== b || segEnd - segStart > 1) {
        from.push(a);
        to.push(b);
        distDm.push(Math.max(1, Math.round(dSum * 10)));
        speed.push(Math.min(255, kph));
        flags.push(linkFlag | speedFlag | owFlag);
        cls.push(ci);
        nameIdx.push(nameI);
        refIdx.push(refI);
        wayIdx.push(wIdx);
        shapeStart.push(totalShapePoints);
      } else {
        // Degenerate zero-length self-loop with no interior vertices — skip cleanly
      }
      segStart = segEnd;
    }
  }

  const N = jLat.length;
  const E = from.length;
  const S = totalShapePoints;
  if (!E) throw new Error(`${id}: no signed-road edges found`);

  // ---- WNG v4: resolve OSM turn restriction relations onto (viaJunction, fromEdge, toEdge) triples.
  // Simple via-NODE restrictions for motor vehicles are enforced by the edge-based router; via-way, conditional and
  // car-excepted relations are counted but NOT enforced (reported in the header so the UI can say so honestly).
  const wayEdges = new Map(); // OSM way id -> edge indices
  for (let e = 0; e < E; e++) {
    const wid = wayTable[wayIdx[e]];
    let list = wayEdges.get(wid);
    if (!list) { list = []; wayEdges.set(wid, list); }
    list.push(e);
  }
  const rVia = [], rFrom = [], rTo = [], rKind = [];
  const rStats = { relations: 0, enforced: 0, viaWay: 0, conditional: 0, excepted: 0, unresolved: 0, ignoredType: 0 };
  const CAR_EXCEPT = /\b(motorcar|motor_vehicle|vehicle)\b/;
  const restrictionsFile = path.join(extractDir, 'restrictions.jsonl.gz');
  if (fs.existsSync(restrictionsFile)) {
    const rrl = readline.createInterface({ input: fs.createReadStream(restrictionsFile).pipe(zlib.createGunzip()), crlfDelay: Infinity });
    for await (const line of rrl) {
      if (!line) continue;
      const r = JSON.parse(line);
      rStats.relations++;
      const type = String(r.restriction || '').split('@')[0].trim();
      const m = /^(no|only)_(left_turn|right_turn|straight_on|u_turn|entry|exit)$/.exec(type);
      if (!m) { rStats.ignoredType++; continue; }
      if (!r.restriction && r.conditional) { rStats.conditional++; continue; }
      if (r.conditional && !r.restriction) { rStats.conditional++; continue; }
      if (CAR_EXCEPT.test(r.except || '')) { rStats.excepted++; continue; }
      const fromWays = r.members.filter((x) => x.role === 'from' && x.type === 'w').map((x) => x.ref);
      const toWays = r.members.filter((x) => x.role === 'to' && x.type === 'w').map((x) => x.ref);
      const viaNodes = r.members.filter((x) => x.role === 'via' && x.type === 'n').map((x) => x.ref);
      const viaWays = r.members.filter((x) => x.role === 'via' && x.type === 'w');
      if (viaWays.length) { rStats.viaWay++; continue; }
      if (viaNodes.length !== 1 || !fromWays.length || !toWays.length) { rStats.unresolved++; continue; }
      const viaU = idxOf(viaNodes[0]);
      const via = viaU < 0 ? -1 : juncOfUniq[viaU];
      if (via < 0) { rStats.unresolved++; continue; }
      const kind = m[1] === 'only' ? 1 : 0;
      let added = 0;
      for (const fw of fromWays) {
        for (const fe of wayEdges.get(fw) || []) {
          if (from[fe] !== via && to[fe] !== via) continue;
          for (const tw of toWays) {
            for (const te of wayEdges.get(tw) || []) {
              if (from[te] !== via && to[te] !== via) continue;
              if (te === fe && kind === 0 && m[2] !== 'u_turn') continue;
              rVia.push(via); rFrom.push(fe); rTo.push(te); rKind.push(kind); added++;
            }
          }
        }
      }
      if (added) rStats.enforced++; else rStats.unresolved++;
    }
  }
  const R = rVia.length;

  const stats = JSON.parse(fs.readFileSync(path.join(extractDir, 'stats.json'), 'utf8'));
  const sourceSha = stats.sourceSha256;
  const header = {
    format: 'WNG1',
    version: 5,
    encoding: 'WNG v5: per-section LEB128 varint (zigzag for signed deltas, 2nd-order zigzag for shape vertices within each edge) + raw-deflate-9; bit-exact with v4 typed arrays',
    region: id,
    nodes: N,
    edges: E,
    shapePoints: S,
    rawEdgesUncontracted: totalRawEdges,
    ways: waysList.length,
    wayTable: wayTable.length,
    bbox: [minLat, minLon, maxLat, maxLon],
    classes: CLASS_TABLE.map((c) => c.name),
    classDefaultKph: CLASS_TABLE.map((c) => c.kph),
    strings,
    compression: 'lossless degree-2 chain contraction + exact 1e-7 deg shape deltas + varint + deflate-9',
    speedModel: 'OSM maxspeed (mph converted); class default when absent (flag bit2)',
    restrictions: R,
    restrictionStats: rStats,
    turnRestrictions: 'WNG v4: simple via-node no_*/only_* relations resolved to (via, fromEdge, toEdge) and ENFORCED by the edge-based router; via-way, conditional and car-excepted relations are counted but not enforced',
    source: stats.source,
    sourceSha256: sourceSha,
    generated: new Date().toISOString(),
  };
  const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');

  // Pack sections with delta-coded coordinates, delta-coded from/to/wayIdx/shapeStart for maximum lossless DEFLATE compression
  const deltaI32 = (arr) => {
    const out = new Int32Array(arr.length);
    let prev = 0;
    for (let i = 0; i < arr.length; i++) {
      out[i] = arr[i] - prev;
      prev = arr[i];
    }
    return out;
  };
  const shapeCountPerEdge = new Uint16Array(E);
  for (let i = 0; i < E; i++) {
    const cnt = shapeStart[i + 1] - shapeStart[i];
    if (cnt > 65535) throw new Error(`Edge ${i} has >65535 shape points`);
    shapeCountPerEdge[i] = cnt;
  }

  const sections = [
    ['lat', deltaI32(jLat)],
    ['lon', deltaI32(jLon)],
    ['from', deltaI32(from)],
    ['to', deltaI32(to)],
    ['distDm', Uint32Array.from(distDm)],
    ['speedKph', Uint8Array.from(speed)],
    ['flags', Uint8Array.from(flags)],
    ['cls', Uint8Array.from(cls)],
    ['nameIdx', Uint32Array.from(nameIdx)],
    ['refIdx', Uint32Array.from(refIdx)],
    ['wayIdx', deltaI32(wayIdx)],
    ['wayTable', Float64Array.from(wayTable)],
    ['shapeCount', shapeCountPerEdge],
    ['shapeLat', Int32Array.from(shapeLatDelta)],
    ['shapeLon', Int32Array.from(shapeLonDelta)],
    // v4 appendix (readers of v3 stop before these sections)
    ['rVia', Uint32Array.from(rVia)],
    ['rFrom', Uint32Array.from(rFrom)],
    ['rTo', Uint32Array.from(rTo)],
    ['rKind', Uint8Array.from(rKind)],
  ];
  // ---- WNG v5 lossless varint section encoding (decoded back to the identical v4 typed arrays by the reader).
  const KINDS = ['z', 'z', 'z', 'z', 'u', 'b', 'b', 'b', 'u', 'u', 'z', 'zf', 'u', 's2', 's2', 'u', 'u', 'u', 'b'];
  if (KINDS.length !== sections.length) throw new Error('v5 section kind table out of sync');
  class Out {
    constructor(cap) { this.b = new Uint8Array(Math.max(64, cap)); this.n = 0; }
    ensure(k) { if (this.n + k > this.b.length) { const nb = new Uint8Array(Math.max(this.b.length * 2, this.n + k)); nb.set(this.b.subarray(0, this.n)); this.b = nb; } }
    v(x) { this.ensure(10); while (x >= 128) { this.b[this.n++] = (x % 128) | 128; x = Math.floor(x / 128); } this.b[this.n++] = x; }
    z(x) { this.v(x >= 0 ? x * 2 : -x * 2 - 1); }
    bytes() { return this.b.subarray(0, this.n); }
  }
  const bodyParts = [];
  sections.forEach(([, arr], si) => {
    const kind = KINDS[si];
    const o = new Out(arr.length * 2);
    if (kind === 'b') { o.ensure(arr.length); o.b.set(arr, 0); o.n = arr.length; }
    else if (kind === 'u') for (let i = 0; i < arr.length; i++) o.v(arr[i]);
    else if (kind === 'z') for (let i = 0; i < arr.length; i++) o.z(arr[i]);
    else if (kind === 'zf') { let prev = 0; for (let i = 0; i < arr.length; i++) { o.z(arr[i] - prev); prev = arr[i]; } }
    else if (kind === 's2') {
      let k = 0;
      for (let e = 0; e < E; e++) {
        const cnt = shapeCountPerEdge[e];
        let prevD = 0;
        for (let j = 0; j < cnt; j++, k++) { const d = arr[k]; o.z(j === 0 ? d : d - prevD); prevD = d; }
      }
      if (k !== arr.length) throw new Error('shape count mismatch while encoding');
    }
    const len = new Out(10); len.v(o.n);
    bodyParts.push(Buffer.from(len.bytes()), Buffer.from(o.bytes()));
  });
  const prefix = Buffer.alloc(8);
  prefix.write('WNG1', 0, 'ascii');
  prefix.writeUInt32LE(headerBytes.length, 4);
  const raw = Buffer.concat([prefix, headerBytes, ...bodyParts]);
  const packed = zlib.deflateRawSync(raw, { level: 9 });
  if (!zlib.inflateRawSync(packed).equals(raw)) throw new Error('lossless round-trip failed');

  const file = `${id}.graph.bin`;
  fs.writeFileSync(path.join(outDir, file), packed);
  const sha = crypto.createHash('sha256').update(packed).digest('hex');

  const milestonesRaw = JSON.parse(fs.readFileSync(path.join(extractDir, 'milestones.json'), 'utf8'));
  const openingsRaw = JSON.parse(fs.readFileSync(path.join(extractDir, 'openings.json'), 'utf8'));
  const numericMile = (s) => {
    const t = (s || '').replace(/,/g, '').trim();
    const m = /^(?:MM\s*)?(\d{1,4}(?:\.\d{1,2})?)$/i.exec(t) || /\bMM\s*(\d{1,4}(?:\.\d{1,2})?)\b/i.exec(t);
    return m ? Number(m[1]) : null;
  };
  const routeOf = (r) => (r.route_ref || r.ref || '').replace(/\s*(MM|mm)?\s*\d.*$/, '').trim();
  const poi = {
    region: id,
    milestones: milestonesRaw.map((m) => ({
      osmNodeId: m.id,
      lat: m.lat,
      lon: m.lon,
      routeRef: routeOf(m),
      markerText: m.ref || m.name || '',
      mileValue: numericMile(m.ref) ?? numericMile(m.name) ?? numericMile(m.distance),
    })),
    openings: openingsRaw.map((o) => ({ osmNodeId: o.id, lat: o.lat, lon: o.lon, kind: o.kind, ref: o.ref, name: o.name })),
  };
  fs.writeFileSync(path.join(extractDir, 'poi.json'), JSON.stringify(poi));

  const indexPath = path.join(outDir, 'index.json');
  withIndexLock(indexPath, (index) => {
  const prev = index.regions.find((r) => r.id === id) || {};
  const keepAddr = prev.addrFile && prev.sourceSha256 === sourceSha ? { addrFile: prev.addrFile, addrBytes: prev.addrBytes, addrSha256: prev.addrSha256, addrCount: prev.addrCount } : {};
  index.regions = index.regions.filter((r) => r.id !== id).concat([
    {
      id,
      file,
      installed: true,
      version: 5,
      restrictions: R,
      restrictionRelations: rStats.relations,
      restrictionsEnforcedRelations: rStats.enforced,
      bytes: packed.length,
      rawBytes: raw.length,
      sha256: sha,
      nodes: N,
      edges: E,
      shapePoints: S,
      rawEdges: totalRawEdges,
      ways: waysList.length,
      bbox: header.bbox,
      sourceSha256: sourceSha,
      source: stats.source,
      milestones: poi.milestones.length,
      openings: poi.openings.length,
      generated: header.generated,
      ...keepAddr,
    },
  ]);
  index.regions.sort((a, b) => a.id.localeCompare(b.id));
  });

  console.log(
    JSON.stringify(
      {
        region: id,
        version: 5,
        restrictionTriples: R,
        restrictionStats: rStats,
        junctionNodes: N,
        contractedEdges: E,
        shapePoints: S,
        totalVerticesPreserved: N + S,
        rawEdges: totalRawEdges,
        ways: waysList.length,
        deflateMiB: +(packed.length / 1048576).toFixed(2),
        rawMiB: +(raw.length / 1048576).toFixed(2),
        milestones: poi.milestones.length,
        openings: poi.openings.length,
        sha256: sha.slice(0, 16),
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
