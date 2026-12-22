/**
 * tigerStreets.ts — Real TGR1/TGR2 binary street chunk loader, spatial grid decoder & LRU cache.
 * TGR2 is a lossless varint re-encoding of TGR1 (~30% smaller); both decode to identical arrays.
 *
 * Loads /tiger/index.json (hosted and catalogued county/metro chunks, vintage by file)
 * and streams/inflates individual .tgr.deflate chunks on demand when the viewport intersects them.
 * Also loads /routing/index.json metadata so the CoverageMap & UI display all built Geofabrik routing shards.
 */
import { inflateSync } from 'fflate';
import { decodeTgr2Sections, isTgr2, type TgrSections } from './tgr2Codec';

export interface TigerCountyCatalog {
  availability?:string;liveFile?:string;state?:string;
  fips: string;
  county: string;
  metro: string;
  rank?: number;
  tigerYear?: number;
  file: string;
  bytes: number;
  rawBytes?: number;
  sha256?: string;
  roads: number;
  points: number;
  bbox: [number, number, number, number]; // [minLat, minLon, maxLat, maxLon]
  country?: string;
  source?: string;
  /** File is hosted in this build; this does not mean it has been saved offline. */
  installed?: boolean;
}

export interface GeofabrikRegionCatalog {
  /** Source jurisdiction labels for bounded OSM neighborhood catalogs. */
  country?: string;
  scope?: string; abbr?: string; state?: string; city?: string;
  id: string;
  file: string;
  bytes: number;
  rawBytes: number;
  sha256: string;
  nodes: number;
  edges: number;
  ways: number;
  addrFile?: string;
  addrBytes?: number;
  /** Verified inflated WNA1 bytes; enables bounded low-allocation exact lookup. */
  addrRawBytes?: number;
  addrSha256?: string;
  addrCount?: number;
  addrRangeFile?: string;
  addrRangeBytes?: number;
  addrRangeSha256?: string;
  addrRangeCount?: number;
  addrRangeSavingsPct?: number;
  bbox: [number, number, number, number]; // [minLat, minLon, maxLat, maxLon]
  /** 'backbone' = highway-class tier (motorway..secondary + ref'd tertiary); 'subregion' = bounded excerpt of a state. */
  tier?: string; parentRegion?: string;
  poiFile?: string; poiBytes?: number; poiSha256?: string; poiCount?: number;
  poiCategories?: { college: number; bar: number; worship: number; school?: number; mall?: number; park?: number; rvpark?: number; campsite?: number; autorepair?: number; pharmacy24?: number };
  milestones?: number;
  openings?: number;
  /** File is hosted in this build; browser offline storage is a separate state. */
  installed?: boolean;
}

export interface TigerCountyIndex extends TigerCountyCatalog {
  cellDeg: number;
  cols: number;
  rows: number;
  strings: string[];
  nameIdx: Uint32Array;
  cls: Uint8Array;
  partStart: Uint32Array;
  coords: Int32Array; // decoded absolute [lat1e6, lon1e6, ...]
  cellStart: Uint32Array;
  cellRoad: Uint32Array;
  stampArr: Uint32Array;
  stampVal: number;
  decodedBytes: number;
}

let catalog: TigerCountyCatalog[] = [];
let catalogLoaded = false;
let catalogLoading = false;

let geofabrikCatalog: GeofabrikRegionCatalog[] = [];
let geofabrikLoaded = false;
let geofabrikLoading = false;

let decodedCap = 2;
const decodedCache = new Map<string, TigerCountyIndex>();
const inFlight = new Set<string>();
const failed = new Map<string, number>();
const RETRY_DELAY_MS = 30_000;
const listeners = new Set<() => void>();

function notify(): void {
  for (const fn of listeners) {
    try { fn(); } catch { /* ignore listener errors */ }
  }
}

export function setTigerDecodedCap(value: number): void {
  decodedCap = Math.max(1, Math.min(12, Math.floor(Number.isFinite(value) ? value : 2)));
  while (decodedCache.size > decodedCap) {
    const oldest = decodedCache.keys().next().value;
    if (oldest) decodedCache.delete(oldest);
    else break;
  }
}

export function onTigerReady(callback: () => void): () => void {
  listeners.add(callback);
  ensureCatalogs();
  return () => listeners.delete(callback);
}

export function ensureCatalogs(): void {
  if (typeof window === 'undefined') return;
  if (!catalogLoaded && !catalogLoading) {
    catalogLoading = true;
    fetch('/tiger/index.json', { cache: 'default' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { counties?: TigerCountyCatalog[] } | null) => {
        if (data && Array.isArray(data.counties)) {
          catalog = data.counties;
          catalogLoaded = true;
          notify();
        }
      })
      .catch(() => undefined)
      .finally(() => { catalogLoading = false; });
  }
  if (!geofabrikLoaded && !geofabrikLoading) {
    geofabrikLoading = true;
    fetch('/routing/index.json', { cache: 'default' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { regions?: GeofabrikRegionCatalog[] } | null) => {
        if (data && Array.isArray(data.regions)) {
          geofabrikCatalog = data.regions;
          geofabrikLoaded = true;
          notify();
        }
      })
      .catch(() => undefined)
      .finally(() => { geofabrikLoading = false; });
  }
}

export function getTigerCatalog(): TigerCountyCatalog[] {
  ensureCatalogs();
  return catalog;
}

export function getGeofabrikCatalog(): GeofabrikRegionCatalog[] {
  ensureCatalogs();
  return geofabrikCatalog;
}

export function getTigerCacheBytes(): number {
  let bytes = 0;
  for (const c of decodedCache.values()) bytes += c.decodedBytes;
  return bytes;
}

export function getTigerStats(): { counties: number; roads: number; bytes: number; decodedCount: number; decodedBytes: number } {
  let roads = 0;
  let bytes = 0;
  let hosted = 0;
  for (const c of catalog) {
    if (c.installed === false) continue;
    hosted++;
    roads += c.roads;
    bytes += c.bytes;
  }
  return { counties: hosted, roads, bytes, decodedCount: decodedCache.size, decodedBytes: getTigerCacheBytes() };
}

export function decodeTigerCounty(packed: Uint8Array, entry?: TigerCountyCatalog): TigerCountyIndex {
  const raw = inflateSync(packed);
  if (isTgr2(raw)) return finishTigerDecode(decodeTgr2Sections(raw), entry);
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const magic = String.fromCharCode(raw[0], raw[1], raw[2], raw[3]);
  if (magic !== 'TGR1') throw new Error(`Invalid TGR1 chunk (${magic})`);
  const headerLen = view.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(raw.subarray(8, 8 + headerLen))) as {
    fips?: string; county?: string; metro?: string; rank?: number; tigerYear?: number;
    roads: number; points: number; bbox: [number, number, number, number];
    cellDeg: number; cols: number; rows: number; strings: string[];
  };
  let p = 8 + headerLen;
  const take = <T extends ArrayBufferView>(Ctor: new (b: ArrayBuffer) => T, count: number, bytesPer: number): T => {
    const bytes = count * bytesPer;
    const copy = raw.slice(p, p + bytes);
    p += bytes + ((8 - (bytes % 8)) % 8);
    return new Ctor(copy.buffer as ArrayBuffer);
  };
  const R = header.roads;
  const P = header.points;
  const C = header.cols * header.rows;
  const nameIdx = take(Uint32Array, R, 4);
  const cls = take(Uint8Array, R, 1);
  const partStart = take(Uint32Array, R + 1, 4);
  const deltas = take(Int32Array, P * 2, 4);
  const cellStart = take(Uint32Array, C + 1, 4);
  const cellRoadCount = cellStart[C] ?? 0;
  const cellRoad = take(Uint32Array, cellRoadCount, 4);
  return finishTigerDecode({ header, nameIdx, cls, partStart, deltas, cellStart, cellRoad }, entry);
}

/** Shared tail of TGR1/TGR2 decoding: identical in-place delta expansion and index construction. */
function finishTigerDecode(sections: TgrSections, entry?: TigerCountyCatalog): TigerCountyIndex {
  const { header, nameIdx, cls, partStart, deltas, cellStart, cellRoad } = sections;
  const R = header.roads;
  const P = header.points;

  // Delta-decode coordinates in place into absolute lat1e6, lon1e6
  for (let r = 0; r < R; r++) {
    const a = partStart[r];
    const b = partStart[r + 1];
    let la = deltas[a * 2];
    let lo = deltas[a * 2 + 1];
    for (let i = a + 1; i < b; i++) {
      la += deltas[i * 2];
      lo += deltas[i * 2 + 1];
      deltas[i * 2] = la;
      deltas[i * 2 + 1] = lo;
    }
  }

  const decodedBytes =
    nameIdx.byteLength + cls.byteLength + partStart.byteLength + deltas.byteLength + cellStart.byteLength + cellRoad.byteLength + R * 4;

  return {
    fips: entry?.fips ?? header.fips ?? '',
    county: entry?.county ?? header.county ?? '',
    metro: entry?.metro ?? header.metro ?? '',
    rank: entry?.rank ?? header.rank,
    tigerYear: header.tigerYear ?? entry?.tigerYear,
    file: entry?.file ?? '',
    bytes: decodedBytes,
    roads: R,
    points: P,
    country: entry?.country,
    source: entry?.source,
    bbox: header.bbox,
    cellDeg: header.cellDeg,
    cols: header.cols,
    rows: header.rows,
    strings: header.strings,
    nameIdx,
    cls,
    partStart,
    coords: deltas,
    cellStart,
    cellRoad,
    stampArr: new Uint32Array(R),
    stampVal: 0,
    decodedBytes,
  };
}
export const decodeTgr1 = decodeTigerCounty;

export function tigerCountiesIntersecting(south: number, west: number, north: number, east: number): TigerCountyCatalog[] {
  ensureCatalogs();
  if (!catalog.length) return [];
  const hits: TigerCountyCatalog[] = [];
  for (const c of catalog) {
    const [bS, bW, bN, bE] = c.bbox;
    if ((c.installed === false && c.availability!=='census-source') || bN < south || bS > north || bE < west || bW > east) continue;
    hits.push(c);
  }
  return hits;
}

export function tigerCountySync(entry: TigerCountyCatalog): TigerCountyIndex | null {
  const hit = decodedCache.get(entry.fips);
  if (hit) {
    // Refresh LRU order
    decodedCache.delete(entry.fips);
    decodedCache.set(entry.fips, hit);
    return hit;
  }
  if ((entry.installed !== false || entry.liveFile) && inFlight.size < 4 && !inFlight.has(entry.fips) && Date.now() >= (failed.get(entry.fips) ?? 0) && typeof window !== 'undefined') {
    inFlight.add(entry.fips);
    // Session 9: a verified bundled county file beats a live Census compile (works without Census access).
    const bundled = entry.installed === true && !!entry.file && !!entry.sha256;
    const qs = bundled || (!entry.liveFile && entry.sha256) ? `?sha256=${entry.sha256}` : '';
    const file = bundled ? entry.file : entry.liveFile || entry.file;
    (async () => {
      let res = await fetch(`${file}${qs}`, { cache: 'force-cache' });
      if (res.status === 404) {
        res = await fetch(`/api/map-asset${file}${qs}`, { cache: 'default', credentials: 'same-origin' });
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const isLive = res.headers.get('X-WatchNav-Stream-Live') === '1';
      const headerSha = res.headers.get('X-WatchNav-SHA256');
      const buf = await res.arrayBuffer();
      if (!globalThis.crypto?.subtle) throw new Error('WebCrypto unavailable.');
      const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', buf));
      const hex = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
      if (isLive) {
        if (!headerSha || hex.toLowerCase() !== headerSha.toLowerCase()) throw new Error('Streamed TIGER chunk checksum mismatch.');
      } else {
        if (buf.byteLength !== entry.bytes || !entry.sha256) throw new Error('Unverifiable TIGER chunk.');
        if (hex.toLowerCase() !== entry.sha256.toLowerCase()) throw new Error('TIGER chunk checksum mismatch.');
      }
      const decoded = decodeTgr1(new Uint8Array(buf), entry);
      if (!isLive && (decoded.roads !== entry.roads || decoded.points !== entry.points)) {
        throw new Error('TIGER chunk metadata mismatch.');
      }
      if (decoded.roads <= 0) throw new Error('Empty TIGER chunk.');
      failed.delete(entry.fips);
        decodedCache.set(entry.fips, decoded);
        while (decodedCache.size > decodedCap) {
          const oldest = decodedCache.keys().next().value;
          if (oldest && oldest !== entry.fips) decodedCache.delete(oldest);
          else break;
        }
        notify();
      })()
      .catch(() => {
        failed.set(entry.fips, Date.now() + RETRY_DELAY_MS);
      })
      .finally(() => {
        inFlight.delete(entry.fips);
      });
  }
  return null;
}

export function tigerStamp(county: TigerCountyIndex): { stamp: Uint32Array; value: number } {
  county.stampVal++;
  if (county.stampVal >= 0xfffffffe) {
    county.stampArr.fill(0);
    county.stampVal = 1;
  }
  return { stamp: county.stampArr, value: county.stampVal };
}

export function forEachTigerRoadInBox(
  county: TigerCountyIndex,
  south: number,
  west: number,
  north: number,
  east: number,
  callback: (roadIndex: number) => void,
  stamp?: Uint32Array,
  value?: number,
): void {
  const [minLat, minLon] = county.bbox;
  const cd = county.cellDeg;
  const x0 = Math.max(0, Math.min(county.cols - 1, Math.floor((west - minLon) / cd)));
  const x1 = Math.max(0, Math.min(county.cols - 1, Math.floor((east - minLon) / cd)));
  const y0 = Math.max(0, Math.min(county.rows - 1, Math.floor((south - minLat) / cd)));
  const y1 = Math.max(0, Math.min(county.rows - 1, Math.floor((north - minLat) / cd)));
  const sArr = stamp ?? county.stampArr;
  const sVal = value ?? ++county.stampVal;
  for (let y = y0; y <= y1; y++) {
    const rowOff = y * county.cols;
    for (let x = x0; x <= x1; x++) {
      const ci = rowOff + x;
      const a = county.cellStart[ci];
      const b = county.cellStart[ci + 1];
      for (let i = a; i < b; i++) {
        const r = county.cellRoad[i];
        if (sArr[r] === sVal) continue;
        sArr[r] = sVal;
        callback(r);
      }
    }
  }
}

/**
 * Offline street-name lookup across resident and explicitly saved TGR2 Census counties.
 * Returns named street midpoints (never fabricated house numbers).
 */
export async function searchSavedTigerStreets(
  rawQuery: string,
  limit = 8
): Promise<Array<{ id: string; name: string; county: string; lat: number; lon: number }>> {
  const q = rawQuery.trim().toLowerCase();
  if (q.length < 3) return [];
  const results: Array<{ id: string; name: string; county: string; lat: number; lon: number }> = [];
  const seen = new Set<string>();

  const scanCounty = (idx: TigerCountyIndex) => {
    for (let r = 0; r < idx.roads && results.length < limit; r++) {
      const name = idx.strings[idx.nameIdx[r]];
      if (!name || !name.toLowerCase().includes(q)) continue;
      const dedupeKey = `${idx.fips}:${name.toLowerCase()}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      const p0 = idx.partStart[r];
      const p1 = idx.partStart[r + 1];
      if (p1 <= p0) continue;
      const mid = (p0 + p1) >>> 1;
      const lat = idx.coords[mid * 2] / 1e6;
      const lon = idx.coords[mid * 2 + 1] / 1e6;
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      results.push({ id: `tiger-${idx.fips}-${r}`, name, county: idx.county || idx.fips, lat, lon });
    }
  };

  for (const idx of decodedCache.values()) {
    scanCounty(idx);
    if (results.length >= limit) return results;
  }

  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open('watchnav-explicit-maps-v1');
      const keys = await cache.keys();
      for (const req of keys) {
        if (results.length >= limit) break;
        const u = new URL(req.url);
        if (!u.pathname.startsWith('/tiger/')) continue;
        const fipsMatch = /^\/tiger\/(\d{5})\./.exec(u.pathname);
        if (fipsMatch && decodedCache.has(fipsMatch[1])) continue;
        const res = await cache.match(req);
        if (!res) continue;
        const buf = new Uint8Array(await res.arrayBuffer());
        const entry = fipsMatch ? catalog.find((c) => c.fips === fipsMatch[1]) : undefined;
        const idx = decodeTigerCounty(buf, entry);
        scanCounty(idx);
      }
    } catch {
      // best-effort offline scan
    }
  }

  return results;
}
