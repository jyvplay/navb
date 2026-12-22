/**
 * cityStore.ts — lazy, verified loader for the City Main Streets sector chunks.
 *
 * Until this release the 180 compressed city sectors (8.22 MiB of base64) lived inside one JavaScript module, so every
 * cold boot parsed the whole table even though only the sector in view is ever decoded. The sectors are now served
 * as individual binary `.deflate` chunks under `/city/` (see scripts/split-city-sectors.mjs). Content is unchanged:
 * each chunk is exactly the base64-decoded payload the bundle used to carry, verified by SHA-256 before decoding.
 *
 * Memory model (watch class):
 *   - Compressed chunks are kept in a small LRU (`CHUNK_CACHE_LIMIT` entries, ~35 KiB each on average) so a
 *     map pan that re-enters a city does not refetch it from the service-worker cache.
 *   - Decoding is still done on demand by advosmSectorEngine (max 3 decoded cities at a time).
 *
 * Runtime environments:
 *   - Browser: `fetch()` same-origin, cached offline by `public/sw.js` (atomic precache of `/city/index.json` files).
 *   - Node scripts/tests: set `globalThis.__watchnavReadPublicFile = (path) => Uint8Array|null` (synchronous, reads
 *     from `public/`) or call `setCitySectorFetcher(async (path) => Uint8Array)`; no Node built-ins are imported here.
 */
import type { EncodedAdvOsmSector } from '../data/geo/advosmSectors.generated';
import { CITY_SECTOR_INDEX, type CitySectorIndexEntry } from '../data/geo/cityMainStreets.generated';
import { decodeCitySectorBytes } from './cityCodec';

type ChunkFetcher = (path: string, signal?: AbortSignal) => Promise<Uint8Array>;
type SyncPublicReader = (path: string) => Uint8Array | null | undefined;

const CHUNK_CACHE_LIMIT = 12;
const chunkCache = new Map<string, Uint8Array>();
const inflight = new Map<string, Promise<Uint8Array | null>>();
const failed = new Map<string, number>();
const listeners = new Set<(id: string) => void>();
const byId = new Map<string, CitySectorIndexEntry>(CITY_SECTOR_INDEX.map(e => [e.id, e]));
let fetcher: ChunkFetcher | null = null;
let hexCache: Map<string, string> | null = null;

interface FetchResult {
  bytes: Uint8Array;
  liveStream: boolean;
  headerSha: string | null;
}

async function defaultFetcherWithMeta(asset: CitySectorIndexEntry['asset'], signal?: AbortSignal): Promise<FetchResult> {
  if (typeof fetch !== 'function') throw new Error('fetch unavailable');
  const { path, sha256 } = asset;
  const url = sha256 ? `${path}?sha256=${sha256}` : path;
  let response = await fetch(url, { signal, credentials: 'same-origin' });
  if (response.status === 404 && path.startsWith('/city/')) {
    response = await fetch(`/api/map-asset${path.replace(/\.[^.]+\.(?:bin|deflate)$/,'.live.deflate')}`, { signal, credentials: 'same-origin' });
  }
  if (!response.ok) throw new Error(`City sector missing (${response.status}).`);
  return {
    bytes: new Uint8Array(await response.arrayBuffer()),
    liveStream: response.headers.get('X-WatchNav-Stream-Live') === '1',
    headerSha: response.headers.get('X-WatchNav-SHA256'),
  };
}

/** Scripts and tests can route chunk reads through the filesystem or a test double. */
export function setCitySectorFetcher(fn: ChunkFetcher | null): void { fetcher = fn; }

function nodeSyncReader(): SyncPublicReader | null {
  const g = globalThis as typeof globalThis & { __watchnavReadPublicFile?: SyncPublicReader };
  return typeof g.__watchnavReadPublicFile === 'function' ? g.__watchnavReadPublicFile : null;
}

function remember(id: string, bytes: Uint8Array): void {
  chunkCache.delete(id);
  chunkCache.set(id, bytes);
  while (chunkCache.size > CHUNK_CACHE_LIMIT) chunkCache.delete(chunkCache.keys().next().value!);
}

async function sha256Hex(bytes: Uint8Array): Promise<string | null> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return null;
  const view = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', view));
  if (!hexCache) { hexCache = new Map(); for (let i = 0; i < 256; i++) hexCache.set(String(i), i.toString(16).padStart(2, '0')); }
  let out = '';
  for (let i = 0; i < digest.length; i++) out += hexCache.get(String(digest[i]));
  return out;
}

function verifyLength(entry: CitySectorIndexEntry, bytes: Uint8Array): boolean {
  return bytes.byteLength === entry.asset.bytes;
}

/** Index entry for a city id, or null when the id is not part of this build. */
export function citySectorEntry(id: string): CitySectorIndexEntry | null { return byId.get(id) ?? null; }

/** True when the chunk is already resident (decoding it will not touch the network). */
export function isCitySectorResident(id: string): boolean { return chunkCache.has(id); }

/**
 * Synchronous decode for the render loop. Returns null when the chunk is not resident yet; call
 * `requestCitySector(id)` (or `ensureCitySectors`) to fetch it, and subscribe with `onCitySectorReady`.
 */
export function citySectorSync(id: string): EncodedAdvOsmSector | null {
  const entry = byId.get(id);
  if (!entry) return null;
  let bytes = chunkCache.get(id);
  if (!bytes) {
    const reader = nodeSyncReader();
    if (!reader) return null;
    const read = reader(entry.asset.path);
    if (!read || !verifyLength(entry, read)) return null;
    bytes = read;
    remember(id, bytes);
  } else {
    remember(id, bytes); // LRU touch
  }
  try { return decodeCitySectorBytes(bytes); } catch { chunkCache.delete(id); return null; }
}

/** Fetch + verify one chunk (deduplicated). Resolves to null (never throws) when the asset is unavailable. */
export function requestCitySector(id: string, signal?: AbortSignal): Promise<Uint8Array | null> {
  const entry = byId.get(id);
  if (!entry) return Promise.resolve(null);
  const hit = chunkCache.get(id);
  if (hit) return Promise.resolve(hit);
  const pending = inflight.get(id);
  if (pending) return pending;
  const lastFailure = failed.get(id);
  if (lastFailure && Date.now() - lastFailure < 15_000) return Promise.resolve(null);
  const task = (async () => {
    try {
      let bytes: Uint8Array;
      let liveStream = false;
      let headerSha: string | null = null;
      if (fetcher) {
        bytes = await fetcher(entry.asset.path, signal);
      } else {
        const res = await defaultFetcherWithMeta(entry.asset, signal);
        bytes = res.bytes;
        liveStream = res.liveStream;
        headerSha = res.headerSha;
      }
      const digest = await sha256Hex(bytes);
      if (liveStream) {
        if (!headerSha || !digest || digest !== headerSha.toLowerCase()) throw new Error('Streamed city sector checksum mismatch.');
        // Verify codec integrity before caching
        if(decodeCitySectorBytes(bytes).id!==entry.id)throw Error('Wrong city sector.');
      } else {
        if (!verifyLength(entry, bytes)) throw new Error('City sector size mismatch.');
        if (digest && digest !== entry.asset.sha256) throw new Error('City sector checksum mismatch.');
      }
      remember(id, bytes);
      failed.delete(id);
      for (const listener of listeners) { try { listener(id); } catch { /* listener errors never break loading */ } }
      return bytes;
    } catch {
      if (!signal?.aborted) failed.set(id, Date.now());
      return null;
    } finally { inflight.delete(id); }
  })();
  inflight.set(id, task);
  return task;
}

/** Resolves once every listed sector is resident or has failed; used before synchronous routing lookups. */
export async function ensureCitySectors(ids: Iterable<string>, signal?: AbortSignal): Promise<void> {
  await Promise.all(Array.from(ids, id => requestCitySector(id, signal)));
}

/** Index entries whose bbox ([minLat, minLon, maxLat, maxLon]) intersects the query box. */
export function citySectorsIntersecting(minLat: number, minLon: number, maxLat: number, maxLon: number): CitySectorIndexEntry[] {
  return CITY_SECTOR_INDEX.filter(e => e.bbox[2] >= minLat && e.bbox[0] <= maxLat && e.bbox[3] >= minLon && e.bbox[1] <= maxLon);
}

/** Convenience for routers: make every sector around the given points resident before snapping. */
export async function ensureCitySectorsAround(points: Array<{ lat: number; lon: number }>, padDeg = 0.02, signal?: AbortSignal): Promise<void> {
  const ids = new Set<string>();
  for (const p of points) for (const e of citySectorsIntersecting(p.lat - padDeg, p.lon - padDeg, p.lat + padDeg, p.lon + padDeg)) ids.add(e.id);
  await ensureCitySectors(ids, signal);
}

export function onCitySectorReady(listener: (id: string) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Compressed bytes currently resident (for the RAM telemetry panel). */
export function getCityChunkCacheBytes(): number {
  let total = 0;
  for (const bytes of chunkCache.values()) total += bytes.byteLength;
  return total;
}

export function clearCityChunkCache(): void { chunkCache.clear(); failed.clear(); }
