/**
 * Street-level US connectivity audit on the hosted Census TIGER/Line county files.
 *
 * Exact shared-vertex topology: TIGER is noded nationally, so features sharing an identical 1e-6° vertex are
 * joined, within a county file and across county files. Streamed in 0.5° tiles with an open-addressing vertex
 * table and per-policy union–find, so all ~18M features fit in ~1.1 GB RAM. One county file is decoded at a time
 * (small LRU); no statewide or national pack is ever built. Every county file is SHA-256 checked before use.
 *
 *   NODE_OPTIONS=--max-old-space-size=2600 npx tsx scripts/tiger/audit-us-street-network.ts
 * Writes public/tiger/national-audit.json (Stats + Map library) and test-results/tiger-national-audit.json.
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import { decodeTigerCounty, type TigerCountyIndex } from '../../src/reference/engine/tigerStreets';
import { TIGER_POLICIES, TIGER_POLICY_LABELS, tigerPolicyMask, tigerRouteType } from '../../src/reference/engine/tigerPolicy';
import { naPlacesText } from '../../src/reference/data/geo/naPlaces.generated';
import { NORTH_AMERICA_ROAD_KM } from '../../src/db/roadInventory';

type Row = { fips: string; county: string; file: string; bytes: number; sha256: string; roads: number; points: number; bbox: [number, number, number, number]; installed?: boolean; country?: string; tigerYear?:number };
const US_PUBLIC_ROAD_KM = 6_760_000; // FHWA HM-20 reference used by the ledger denominators
const started = Date.now();
const index = JSON.parse(fs.readFileSync('public/tiger/index.json', 'utf8')) as { counties: Row[] };
const catalog = index.counties.filter((c) => /^\d{5}$/.test(c.fips) && (c.country ?? 'US') === 'US');
const rows = catalog.filter((c) => c.installed && c.file && Array.isArray(c.bbox)).sort((a, b) => a.fips.localeCompare(b.fips));
const missing = catalog.filter((c) => !c.installed).map((c) => ({ fips: c.fips, county: c.county }));
const P = TIGER_POLICIES.length;
const base = new Int32Array(rows.length + 1);
for (let i = 0; i < rows.length; i++) base[i + 1] = base[i] + rows[i].roads;
const F = base[rows.length];
const parent = Array.from({ length: P }, () => { const a = new Int32Array(F); for (let i = 0; i < F; i++) a[i] = i; return a; });
const mask = new Uint8Array(F), prepared = new Uint8Array(rows.length);
const classKm = new Float64Array(8), routeKm: Record<string, number> = {}, rawPolicyKm = new Float64Array(P), uniqueTotal = new Float64Array(P);
// Distinct-geometry length per feature and policy. TIGER ROADS repeats identical geometry for concurrent routes and
// county-boundary roads, so record lengths over-count; each distinct segment's length goes to the first allowed feature.
const uniqueKm = Array.from({ length: P }, () => new Float32Array(F));
let vertices = 0, hashed = 0, decodes = 0;
const find = (a: Int32Array, x: number) => { while (a[x] !== x) { a[x] = a[a[x]]; x = a[x]; } return x; };
const union = (a: Int32Array, x: number, y: number) => { x = find(a, x); y = find(a, y); if (x !== y) { if (x < y) a[y] = x; else a[x] = y; } };

// ---- places: most populous place per lower-48 state + DC, plus coast-to-coast / border-to-border pairs
type Place = { label: string; st: string; lat: number; lon: number; best: Float64Array; feat: Int32Array; hub: boolean };
const places: Place[] = [];
const addPlace = (label: string, st: string, lat: number, lon: number, hub: boolean): Place => {
  let p = places.find((q) => q.label === label);
  if (!p) places.push((p = { label, st, lat, lon, best: new Float64Array(P).fill(Infinity), feat: new Int32Array(P).fill(-1), hub }));
  else if (hub) p.hub = true;
  return p;
};
const hubs = new Map<string, { name: string; lat: number; lon: number; pop: number }>();
for (const line of naPlacesText().trim().split('\n')) {
  const [name, admin, cc, la, lo, pop] = line.split('|');
  if (cc !== 'US' || !admin) continue;
  const p = { name, lat: +la, lon: +lo, pop: +pop || 0 }, cur = hubs.get(admin);
  if (!cur || p.pop > cur.pop) hubs.set(admin, p);
}
for (const [st, p] of hubs) if (!['AK', 'HI', 'PR'].includes(st)) addPlace(`${p.name}, ${st}`, st, p.lat, p.lon, true);
const PAIRS: Array<[string, number, number, string, number, number]> = [
  ['Seattle, WA', 47.6062, -122.3321, 'Miami, FL', 25.7743, -80.1937],
  ['San Diego, CA', 32.7157, -117.1611, 'Bangor, ME', 44.8012, -68.7778],
  ['Bismarck, ND', 46.8083, -100.7837, 'Brownsville, TX', 25.9017, -97.4975],
  ['Los Angeles, CA', 34.0522, -118.2437, 'New York, NY', 40.7128, -74.006],
  ['Denver, CO', 39.7392, -104.9903, 'Atlanta, GA', 33.749, -84.388],
  ['Chicago, IL', 41.8781, -87.6298, 'Houston, TX', 29.7604, -95.3698],
];
const pairPlaces = PAIRS.map(([a, la, lo, b, lb, lob]) => [addPlace(a, a.slice(-2), la, lo, false), addPlace(b, b.slice(-2), lb, lob, false)] as const);

// ---- per-county preparation (once): policy masks, exact lengths, class totals, place snapping
const D2R = Math.PI / 180, M_PER_UDEG = 0.11132;
function prepare(i: number, d: TigerCountyIndex) {
  const b = base[i], c = d.coords;
  vertices += d.points;
  const near = places.filter((p) => p.lat >= d.bbox[0] - 0.15 && p.lat <= d.bbox[2] + 0.15 && p.lon >= d.bbox[1] - 0.15 && p.lon <= d.bbox[3] + 0.15);
  for (let r = 0; r < d.roads; r++) {
    const name = d.strings[d.nameIdx[r]] ?? '', cl = d.cls[r], m = tigerPolicyMask(cl, name);
    const a0 = d.partStart[r], a1 = d.partStart[r + 1];
    let len = 0;
    for (let k = a0 + 1; k < a1; k++) {
      const la1 = c[(k - 1) * 2], lo1 = c[(k - 1) * 2 + 1], la2 = c[k * 2], lo2 = c[k * 2 + 1];
      const dy = (la2 - la1) * M_PER_UDEG, dx = (lo2 - lo1) * M_PER_UDEG * Math.cos((la1 + la2) * 0.5e-6 * D2R);
      len += Math.sqrt(dx * dx + dy * dy);
    }
    mask[b + r] = m; classKm[cl] += len / 1000;
    if (!m) continue;
    for (let q = 0; q < P; q++) if ((m >> q) & 1) rawPolicyKm[q] += len / 1000;
    const t = tigerRouteType(name);
    routeKm[t] = (routeKm[t] ?? 0) + len / 1000;
    for (const p of near) {
      const cosP = Math.cos(p.lat * D2R), plat = p.lat * 1e6, plon = p.lon * 1e6;
      for (let k = a0; k < a1; k++) {
        const dy = (c[k * 2] - plat) * M_PER_UDEG, dx = (c[k * 2 + 1] - plon) * M_PER_UDEG * cosP, d2 = dx * dx + dy * dy;
        for (let q = 0; q < P; q++) if ((m >> q) & 1 && d2 < p.best[q]) { p.best[q] = d2; p.feat[q] = b + r; }
      }
    }
  }
}

// ---- small decoded-county LRU; every file hash-checked on first use
const lru = new Map<number, TigerCountyIndex>();
let lruBytes = 0;
const LRU_CAP = 380 * 1048576;
function county(i: number): TigerCountyIndex {
  const hit = lru.get(i);
  if (hit) { lru.delete(i); lru.set(i, hit); return hit; }
  const row = rows[i], packed = fs.readFileSync('public' + row.file);
  if (!prepared[i]) {
    if (packed.length !== row.bytes || crypto.createHash('sha256').update(packed).digest('hex') !== row.sha256) throw new Error(`hash mismatch ${row.fips}`);
    hashed++;
  }
  const d = decodeTigerCounty(new Uint8Array(packed.buffer, packed.byteOffset, packed.byteLength));
  decodes++;
  if (d.roads !== row.roads) throw new Error(`feature count mismatch ${row.fips}`);
  if (!prepared[i]) { prepare(i, d); prepared[i] = 1; }
  lru.set(i, d); lruBytes += d.decodedBytes;
  while (lruBytes > LRU_CAP && lru.size > 1) { const [k, v] = lru.entries().next().value!; lru.delete(k); lruBytes -= v.decodedBytes; }
  return d;
}

// ---- 0.5° tiles (Morton order for decode locality); open-addressing vertex table reused per tile
const T = 500_000, COLS = 4096;
const tiles = new Map<number, number[]>();
rows.forEach((row, i) => {
  const [s, w, n, e] = row.bbox;
  const r0 = Math.floor((Math.round(s * 1e6) - 2 + 90e6) / T), r1 = Math.floor((Math.round(n * 1e6) + 2 + 90e6) / T);
  const c0 = Math.floor((Math.round(w * 1e6) - 2 + 180e6) / T), c1 = Math.floor((Math.round(e * 1e6) + 2 + 180e6) / T);
  for (let r = r0; r <= r1; r++) for (let q = c0; q <= c1; q++) { const k = r * COLS + q; let list = tiles.get(k); if (!list) tiles.set(k, (list = [])); list.push(i); }
});
const morton = (k: number) => { const r = Math.floor(k / COLS), q = k % COLS; let z = 0; for (let b = 0; b < 12; b++) z += (((r >> b) & 1) * 2 + ((q >> b) & 1)) * 4 ** b; return z; };
const order = [...tiles.keys()].sort((a, b) => morton(a) - morton(b));
const EMPTY = 0x7fffffff, CAP = 1 << 22, HMASK = CAP - 1, SEG_CAP = 1 << 22, SMASK = SEG_CAP - 1;
const klat = new Int32Array(CAP).fill(EMPTY), klon = new Int32Array(CAP), first = new Int32Array(CAP * P), touched = new Int32Array(CAP);
const sa1 = new Int32Array(SEG_CAP).fill(EMPTY), so1 = new Int32Array(SEG_CAP), sa2 = new Int32Array(SEG_CAP), so2 = new Int32Array(SEG_CAP), smask = new Uint8Array(SEG_CAP), segTouched = new Int32Array(SEG_CAP);
let nTouched = 0, nSeg = 0, maxTileVertices = 0, done = 0;
for (const k of order) {
  const r = Math.floor(k / COLS), q = k % COLS;
  const latLo = r * T - 90e6, latHi = latLo + T, lonLo = q * T - 180e6, lonHi = lonLo + T;
  for (const i of tiles.get(k)!) {
    const d = county(i), b = base[i], c = d.coords;
    for (let f = 0; f < d.roads; f++) {
      const m = mask[b + f];
      if (!m) continue;
      const g = b + f;
      for (let v = d.partStart[f], end = d.partStart[f + 1]; v < end; v++) {
        const la = c[v * 2], lo = c[v * 2 + 1];
        if (v > d.partStart[f]) {
          // Each undirected segment is owned by the tile of its lexicographically smaller endpoint, counted once.
          const pa = c[v * 2 - 2], po = c[v * 2 - 1];
          if (pa !== la || po !== lo) {
            const prevFirst = pa < la || (pa === la && po < lo);
            const oa = prevFirst ? pa : la, oo = prevFirst ? po : lo, ta = prevFirst ? la : pa, to = prevFirst ? lo : po;
            if (oa >= latLo && oa < latHi && oo >= lonLo && oo < lonHi) {
              let h = (Math.imul(oa, 0x9e3779b1) ^ Math.imul(oo, 0x85ebca77) ^ Math.imul(ta, 0x27d4eb2f) ^ Math.imul(to, 0x165667b1)) >>> 0;
              h = (h ^ (h >>> 16)) & SMASK;
              while (sa1[h] !== EMPTY && (sa1[h] !== oa || so1[h] !== oo || sa2[h] !== ta || so2[h] !== to)) h = (h + 1) & SMASK;
              if (sa1[h] === EMPTY) {
                if (nSeg >= SEG_CAP * 0.75) throw new Error(`tile ${r},${q} exceeds the segment table`);
                sa1[h] = oa; so1[h] = oo; sa2[h] = ta; so2[h] = to; smask[h] = 0; segTouched[nSeg++] = h;
              }
              const fresh = m & ~smask[h];
              if (fresh) {
                smask[h] |= fresh;
                const dy = (la - pa) * M_PER_UDEG, dx = (lo - po) * M_PER_UDEG * Math.cos((la + pa) * 0.5e-6 * D2R), len = Math.sqrt(dx * dx + dy * dy) / 1000;
                for (let p = 0; p < P; p++) if ((fresh >> p) & 1) { uniqueKm[p][g] += len; uniqueTotal[p] += len; }
              }
            }
          }
        }
        if (la < latLo || la >= latHi || lo < lonLo || lo >= lonHi) continue;
        let h = (Math.imul(la, 0x9e3779b1) ^ Math.imul(lo, 0x85ebca77)) >>> 0;
        h = (h ^ (h >>> 16)) & HMASK;
        while (klat[h] !== EMPTY && (klat[h] !== la || klon[h] !== lo)) h = (h + 1) & HMASK;
        const s = h * P;
        if (klat[h] === EMPTY) {
          if (nTouched >= CAP * 0.75) throw new Error(`tile ${r},${q} exceeds the vertex table`);
          klat[h] = la; klon[h] = lo; touched[nTouched++] = h;
          first[s] = first[s + 1] = first[s + 2] = first[s + 3] = -1;
        }
        for (let p = 0; p < P; p++) {
          if (!((m >> p) & 1)) continue;
          const fp = first[s + p];
          if (fp < 0) first[s + p] = g; else if (fp !== g) union(parent[p], fp, g);
        }
      }
    }
  }
  if (nTouched > maxTileVertices) maxTileVertices = nTouched;
  for (let t = 0; t < nTouched; t++) klat[touched[t]] = EMPTY;
  for (let t = 0; t < nSeg; t++) sa1[segTouched[t]] = EMPTY;
  nTouched = 0; nSeg = 0;
  if (++done % 400 === 0) console.log(`tiles ${done}/${order.length} · decodes ${decodes} · ${((Date.now() - started) / 1000).toFixed(0)} s`);
}
for (let i = 0; i < rows.length; i++) if (!prepared[i]) county(i); // counties with no allowed geometry still count

// ---- per-policy components, hubs and coast-to-coast pairs
const compKm = new Float32Array(F), policies: Record<string, unknown> = {};
const R15 = 15000 ** 2;
for (let p = 0; p < P; p++) {
  const a = parent[p];
  compKm.fill(0);
  const allowedKm = uniqueTotal[p], u = uniqueKm[p];
  let allowedFeatures = 0, components = 0;
  for (let f = 0; f < F; f++) { if (!((mask[f] >> p) & 1)) continue; allowedFeatures++; const r = find(a, f); compKm[r] += u[f]; if (r === f) components++; }
  let main = -1, mainKm = 0, secondKm = 0;
  for (let f = 0; f < F; f++) { const v = compKm[f]; if (v > mainKm) { secondKm = mainKm; mainKm = v; main = f; } else if (v > secondKm) secondKm = v; }
  const hubRows = places.filter((x) => x.hub).map((x) => {
    const snapped = x.feat[p] >= 0 && x.best[p] <= R15, connected = snapped && find(a, x.feat[p]) === main;
    return { place: x.label, state: x.st, snapM: snapped ? Math.round(Math.sqrt(x.best[p])) : null, connected, reason: !snapped ? 'no allowed road within 15 km' : connected ? null : 'separate network piece' };
  });
  const pairs = pairPlaces.map(([A, B]) => ({ from: A.label, to: B.label, connected: A.feat[p] >= 0 && B.feat[p] >= 0 && A.best[p] <= R15 && B.best[p] <= R15 && find(a, A.feat[p]) === find(a, B.feat[p]) }));
  policies[TIGER_POLICIES[p]] = {
    label: TIGER_POLICY_LABELS[TIGER_POLICIES[p]], allowedFeatures, allowedKm: Math.round(allowedKm), rawRecordKm: Math.round(rawPolicyKm[p]), components,
    largestComponentKm: Math.round(mainKm), largestComponentPct: +((100 * mainKm) / Math.max(1, allowedKm)).toFixed(2), secondComponentKm: Math.round(secondKm),
    lower48HubsConnected: hubRows.filter((h) => h.connected).length, lower48Hubs: hubRows.length,
    hubsNotConnected: hubRows.filter((h) => !h.connected), pairs,
  };
}
const rawCarKm = classKm[0] + classKm[1] + classKm[2] + classKm[3], carKm = uniqueTotal[0];
const round = (v: number) => Math.round(v);
const report = {
  generatedAt: new Date().toISOString(),
  source: `US Census Bureau TIGER/Line ROADS (${[...new Set(rows.map(r=>r.tigerYear ?? 'undated'))].join(', ')}) — hosted county files, SHA-256 verified`,
  counties: { hosted: rows.length, catalog: catalog.length, missing, hashVerified: hashed, bytes: rows.reduce((n, r) => n + r.bytes, 0) },
  features: F, vertices,
  rawRecordClassKm: { primary: round(classKm[0]), secondary: round(classKm[1]), local: round(classKm[2]), ramp: round(classKm[3]), servicePrivate: round(classKm[4]), vehicularTrail: round(classKm[5]), walkway: round(classKm[6]), other: round(classKm[7]) },
  carRoadKm: round(carKm),
  rawRecordCarKm: round(rawCarKm),
  routeTypeKm: Object.fromEntries(Object.entries(routeKm).map(([k, v]) => [k, round(v)])),
  references: { usPublicRoadKm: US_PUBLIC_ROAD_KM, northAmericaRoadKm: NORTH_AMERICA_ROAD_KM },
  coverage: {
    countyFilesPct: +((100 * rows.length) / catalog.length).toFixed(2),
    usShareOfNaRoadReferencePct: +((100 * US_PUBLIC_ROAD_KM) / NORTH_AMERICA_ROAD_KM).toFixed(1),
    canadaMexicoStreetLayer: 'not hosted (bounded OSM excerpts and the generalized continental overview only)',
    note: 'TIGER car-class linework exceeds the FHWA public-road inventory (both carriageways of divided roads, ramps, non-inventory local roads), so a length ratio is not a completeness percentage; county-file coverage is.',
  },
  ratios: { carRoadKmPctOfUsReference: +((100 * carKm) / US_PUBLIC_ROAD_KM).toFixed(2), carRoadKmPctOfNaReference: +((100 * carKm) / NORTH_AMERICA_ROAD_KM).toFixed(2) },
  policies, tileDeg: 0.5, maxTileVertices, decodes, seconds: Math.round((Date.now() - started) / 1000),
  method: 'Features sharing an identical 1e-6° vertex are joined (within and across county files); union–find per policy. Lengths count each distinct undirected segment once (TIGER repeats geometry for concurrent routes and county-boundary roads; raw record lengths are reported separately). A hub is connected when its nearest allowed vertex (≤15 km) lies in the largest piece.',
  limits: [
    'TIGER/Line has no one-way, turn-restriction, access-condition or grade-separation attributes; a shared vertex can be a grade-separated crossing, so connectivity can be overstated there. Path existence is not a legal, current or turn-by-turn itinerary.',
    'Route designation comes from the primary FULLNAME (RTTYP is not stored in TGR); concurrent routes held only as alternate names can be missed. Ambiguous numbered highways count as state routes.',
    'Service drives/frontage (S1640), private roads (S1740) and parking-lot roads (S1780) share one TGR class and are excluded from every car policy. Ferries are not in TIGER ROADS.',
    'Canada and Mexico are not in TIGER: their street-level connectivity is not measured here.',
    'Ratios compare TIGER line length with FHWA/national reference lengths; they are not completeness measurements.',
  ],
};
fs.writeFileSync('public/tiger/national-audit.json', JSON.stringify(report, null, 1) + '\n');
fs.mkdirSync('test-results', { recursive: true });
fs.writeFileSync('test-results/tiger-national-audit.json', JSON.stringify(report, null, 1) + '\n');
console.log(JSON.stringify({ counties: report.counties.hosted, features: F, vertices, carRoadKm: report.carRoadKm, ratios: report.ratios, seconds: report.seconds,
  policies: Object.fromEntries(Object.entries(policies).map(([k, v]) => { const x = v as { largestComponentPct: number; lower48HubsConnected: number; lower48Hubs: number; pairs: Array<{ connected: boolean }> }; return [k, `${x.largestComponentPct}% largest · hubs ${x.lower48HubsConnected}/${x.lower48Hubs} · pairs ${x.pairs.filter((y) => y.connected).length}/${x.pairs.length}`]; })) }, null, 1));
