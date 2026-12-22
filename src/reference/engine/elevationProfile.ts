import { BUNDLED_TERRAIN, DEM_CACHE_TILE_LIMIT } from '../data/geo/bundledTerrain';
import { BASE_URL } from '../compat';
import type { ComputedRoute, ElevationSource } from '../types/navigation';
import { demElevation } from './dem';
import { terrainMemTileCap } from './memoryGovernor';
import { sampleOfflineElevationMeters } from './powerGovernor';
import { checkAbort, fetchBoundedJson } from './routingSupport';
import { cachedRealElevation } from './terrainTiles';

const TERRARIUM_ZOOM = 11; // ~75m/pixel, ~19km per tile
const MAX_TERRARIUM_TILES = 160;
const MAX_OPENTOPODATA_POINTS = 100;
const MAX_USGS_3DEP_SAMPLES = 12000; // total dense profile samples per route (≈ 3,000 km at 250 m)
const USGS_3DEP_BATCH = 600; // service documentation notes an approximate 1,000-point default limit
const USGS_3DEP_SAMPLES_URL = 'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/getSamples';

interface DecodedTerrainTile {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}
const memTerrainTiles = new Map<string, DecodedTerrainTile | null>();

// --------------------------------------------------------------------------
// Persistent offline cache for REAL open-source Terrarium tiles.
// Raw PNG bytes are stored in IndexedDB (bounded LRU); the saved route also
// stores its own terrain values. Storage may be evicted by the browser.
// --------------------------------------------------------------------------
const DEM_TILE_DB = 'advosm_terrarium_tiles_v1';
const DEM_TILE_STORE = 'tiles';
/**
 * Persisted Terrarium tiles (z11 ≈ 19 km, 75 m/px, 50–150 KB PNG each). 240 tiles ≈ 4,500 km of route or a
 * 500 × 170 km region — enough for a multi-day trip to keep REAL DEM for Eco-Glide / crest cues fully offline.
 * Bounded LRU; the browser may still evict storage.
 */
const DEM_TILE_CAP = DEM_CACHE_TILE_LIMIT;

async function demTileDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return null;
  return new Promise((resolve) => {
    let req: IDBOpenDBRequest;
    try { req = indexedDB.open(DEM_TILE_DB, 1); } catch { resolve(null); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(DEM_TILE_STORE)) {
        db.createObjectStore(DEM_TILE_STORE, { keyPath: 'k' }).createIndex('ts', 'ts');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
}

async function idbGetDemTile(key: string): Promise<ArrayBuffer | null> {
  const db = await demTileDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(DEM_TILE_STORE, 'readwrite');
      const store = tx.objectStore(DEM_TILE_STORE);
      const req = store.get(key);
      req.onsuccess = () => {
        const row = req.result as { k: string; ts: number; buf: ArrayBuffer } | undefined;
        if (row) { try { store.put({ ...row, ts: Date.now() }); } catch { /* best effort */ } }
        resolve(row?.buf ?? null);
      };
      req.onerror = () => resolve(null);
      tx.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
    } catch { resolve(null); }
  });
}

async function idbPutDemTile(key: string, buf: ArrayBuffer): Promise<void> {
  const db = await demTileDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(DEM_TILE_STORE, 'readwrite');
      const store = tx.objectStore(DEM_TILE_STORE);
      store.put({ k: key, ts: Date.now(), buf });
      tx.oncomplete = () => {
        db.close();
        // Bounded LRU keeps large PNG sets off a small watch's storage.
        void (async () => {
          const db2 = await demTileDb();
          if (!db2) return;
          try {
            const tx2 = db2.transaction(DEM_TILE_STORE, 'readwrite');
            const st = tx2.objectStore(DEM_TILE_STORE);
            const idx = st.index('ts');
            const keysReq = idx.getAllKeys();
            keysReq.onsuccess = () => {
              const keys = keysReq.result as string[];
              if (keys.length > DEM_TILE_CAP) {
                for (const k of keys.slice(0, keys.length - DEM_TILE_CAP)) st.delete(k);
              }
            };
            tx2.oncomplete = () => db2.close();
          } catch { db2.close(); }
        })();
        resolve();
      };
      tx.onerror = () => { db.close(); resolve(); };
    } catch { resolve(); }
  });
}

function latLonToTerrariumPixel(lat: number, lon: number, z: number) {
  const n = 1 << z;
  const clampedLat = Math.max(-85.05, Math.min(85.05, lat));
  const fx = ((lon + 180) / 360) * n;
  const rad = (clampedLat * Math.PI) / 180;
  const fy = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
  const tx = Math.max(0, Math.min(n - 1, Math.floor(fx)));
  const ty = Math.max(0, Math.min(n - 1, Math.floor(fy)));
  const px = Math.max(0, Math.min(255, Math.floor((fx - tx) * 256)));
  const py = Math.max(0, Math.min(255, Math.floor((fy - ty) * 256)));
  return { tx, ty, px, py };
}

async function decodeTerrariumBuffer(buf: ArrayBuffer, key: string): Promise<DecodedTerrainTile | null> {
  const blob = new Blob([buf], { type: 'image/png' });
  let image: CanvasImageSource;
  let bmp: ImageBitmap | null = null;
  if (typeof createImageBitmap === 'function') {
    bmp = await createImageBitmap(blob);
    image = bmp;
  } else {
    const url = URL.createObjectURL(blob);
    try {
      image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = url;
      });
    } finally { URL.revokeObjectURL(url); }
  }
  const canvas = document.createElement('canvas');
  canvas.width = (image as HTMLImageElement | ImageBitmap).width;
  canvas.height = (image as HTMLImageElement | ImageBitmap).height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    bmp?.close?.();
    return null;
  }
  ctx.drawImage(image, 0, 0);
  bmp?.close?.();
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const decoded: DecodedTerrainTile = { data: img.data, width: canvas.width, height: canvas.height };
  const memCap = terrainMemTileCap(false);
  while (memTerrainTiles.size >= memCap) {
    const oldest = memTerrainTiles.keys().next().value;
    if (oldest !== undefined) memTerrainTiles.delete(oldest);
  }
  memTerrainTiles.set(key, decoded);
  return decoded;
}

async function fetchTerrariumTile(tx: number, ty: number, online: boolean, signal?: AbortSignal): Promise<DecodedTerrainTile | null> {
  const key = `${TERRARIUM_ZOOM}/${tx}/${ty}`;
  if (memTerrainTiles.has(key)) return memTerrainTiles.get(key) ?? null;
  if (typeof document === 'undefined') return null;

  // 1) Persistent offline cache hit — zero network, instant re-prepare
  try {
    const cached = await idbGetDemTile(key);
    if (cached) {
      checkAbort(signal);
      const decoded = await decodeTerrariumBuffer(cached, key);
      if (decoded) return decoded;
    }
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
  }

  if (BUNDLED_TERRAIN.has(key)) {
    try {
      const local = await fetch(`${BASE_URL}terrain/${key}.png`, { signal });
      if (local.ok) {
        const buf = await local.arrayBuffer();
        if (buf.byteLength > 100 && buf.byteLength < 300_000) {
          const decoded = await decodeTerrariumBuffer(buf, key);
          if (decoded) return decoded;
        }
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
    }
  }

  if (!online) return null;

  // 2) Network fetch from the open-source AWS Open Terrain Tiles bucket (Mapzen Terrarium)
  const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${TERRARIUM_ZOOM}/${tx}/${ty}.png`;
  try {
    checkAbort(signal);
    const res = await fetch(url, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(6500)]) : AbortSignal.timeout(6500), mode: 'cors' });
    if (!res.ok) {
      memTerrainTiles.set(key, null);
      return null;
    }
    const buf = await res.arrayBuffer();
    checkAbort(signal);
    const decoded = await decodeTerrariumBuffer(buf, key);
    if (decoded) await idbPutDemTile(key, buf);
    checkAbort(signal);
    return decoded;
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
    return null;
  }
}

function sampleDecodedTileM(tile: DecodedTerrainTile, px: number, py: number): number {
  const idx = (py * tile.width + px) * 4;
  const r = tile.data[idx];
  const g = tile.data[idx + 1];
  const b = tile.data[idx + 2];
  return Math.round(r * 256 + g + b / 256 - 32768);
}

/** One batched getSamples POST (≤ 800 points). Returns null unless EVERY point is covered. */
async function usgs3DepBatch(points: Array<[number, number]>, signal?: AbortSignal): Promise<{ eles: number[]; cellM: number } | null> {
  try {
    const body = new URLSearchParams({
      geometryType: 'esriGeometryMultipoint',
      geometry: JSON.stringify({ points, spatialReference: { wkid: 4326 } }),
      // Ask for the seamless 1-arc-second (~30 m) layer: orders of magnitude faster than 1 m lidar tiles and
      // the resolution this app labels (USGS_3DEP_30M). Each sample reports the true source cell size.
      pixelSize: JSON.stringify({ x: 0.000278, y: 0.000278, spatialReference: { wkid: 4326 } }),
      returnFirstValueOnly: 'true',
      interpolation: 'RSP_BilinearInterpolation',
      f: 'json',
    });
    const { data } = await fetchBoundedJson<{ samples?: Array<{ locationId?: number; value?: string | number; resolution?: number }>; error?: unknown }>(
      USGS_3DEP_SAMPLES_URL,
      { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body, signal },
      2 * 1024 * 1024,
      25000
    );
    if (data.error || !Array.isArray(data.samples)) return null;
    const eles = new Array<number>(points.length).fill(NaN);
    let cellM = 0;
    for (const sm of data.samples) {
      if (sm.locationId == null || sm.value == null || typeof sm.value === 'string' && !sm.value.trim()) continue;
      const id = Number(sm.locationId), v = Number(sm.value), res = Number(sm.resolution);
      if (!Number.isInteger(id) || id < 0 || id >= points.length || !Number.isFinite(v) || v < -500 || v > 9500 || !Number.isFinite(res) || res <= 0) continue;
      eles[id] = v;
      cellM = Math.max(cellM, res * 111320);
    }
    return eles.every(Number.isFinite) ? { eles, cellM } : null;
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error;
    return null;
  }
}

/**
 * Dense, evenly spaced USGS 3DEP profile along the whole route (public domain). Step is 100 m up to 80 km,
 * 250 m beyond, and never coarser than totalKm/12000. Chunked (≤ 800 pts / request, 3 in flight); the profile
 * is complete-or-nothing so a gap is never papered over.
 */
async function sampleUsGs3DepRoute(
  route: ComputedRoute,
  signal?: AbortSignal
): Promise<{ sampleKm: number[]; elevationsM: number[]; resolutionM: number; stepKm: number } | null> {
  const totalKm = route.totalDistanceKm;
  if (!(totalKm > 0)) return null;
  const idealStep = totalKm <= 80 ? 0.1 : 0.25;
  const count = Math.max(2, Math.min(MAX_USGS_3DEP_SAMPLES, Math.ceil(totalKm / idealStep) + 1));
  const stepKm = totalKm / (count - 1);
  const poly = route.polyline;
  const pts: Array<[number, number]> = [];
  const km: number[] = [];
  let seg = 0;
  for (let i = 0; i < count; i++) {
    const d = Math.min(totalKm, i * stepKm);
    while (seg + 1 < route.pointCount - 1 && poly[(seg + 1) * 4 + 3] < d) seg++;
    const next = Math.min(route.pointCount - 1, seg + 1);
    const d0 = poly[seg * 4 + 3], d1 = poly[next * 4 + 3];
    const t = d1 > d0 ? Math.max(0, Math.min(1, (d - d0) / (d1 - d0))) : 0;
    pts.push([Number((poly[seg * 4 + 1] + (poly[next * 4 + 1] - poly[seg * 4 + 1]) * t).toFixed(6)), Number((poly[seg * 4] + (poly[next * 4] - poly[seg * 4]) * t).toFixed(6))]);
    km.push(d);
  }
  const chunks: Array<[number, number]> = [];
  for (let i = 0; i < count; i += USGS_3DEP_BATCH) chunks.push([i, Math.min(count, i + USGS_3DEP_BATCH)]);
  const out = new Array<number>(count).fill(NaN);
  let cellM = 0, failed = false, cursor = 0;
  const worker = async () => {
    while (!failed) {
      const idx = cursor++;
      if (idx >= chunks.length) return;
      checkAbort(signal);
      const [a, b] = chunks[idx];
      const r = await usgs3DepBatch(pts.slice(a, b), signal);
      if (!r) { failed = true; return; }
      for (let k = 0; k < r.eles.length; k++) out[a + k] = r.eles[k];
      cellM = Math.max(cellM, r.cellM);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  if (failed || !out.every(Number.isFinite)) return null;
  return { sampleKm: km, elevationsM: out, stepKm, resolutionM: Math.ceil(Math.max(cellM, stepKm * 1000)) };
}

/**
 * Enriches a route's Float32Array polyline `[lat, lon, ele, cumKm, ...]` with the highest-fidelity
 * REAL terrain elevation data available. The 1,201-sample budget makes routes
 * longer than ~300 km coarser than 250 m; Cruise Support suppresses cues then.
 *  1. SRTM_HGT           — local imported USGS 1"/3" .hgt tiles
 *  1b. USGS_3DEP_30M     — USGS National Map 3DEP public-domain bare-earth DEM (US/Canada/Mexico), batched getSamples
 *  2. TERRARIUM_DEM      — real open-source Mapzen/AWS Terrarium SRTM/NED/GMTED2010 tiles (~250 m sampling)
 *  3. SRTM_90M / COPERNICUS_DEM_90M — OpenTopoData / Open-Meteo, respectively
 *  4. HYPSOMETRIC_MODEL  — offline continental approximation (explicitly badged; NO Cruise Support coast cues!)
 */
export async function enrichRouteElevation(
  route: ComputedRoute,
  opts: { onlineAllowed?: boolean; signal?: AbortSignal } = {}
): Promise<ComputedRoute> {
  const n = route.pointCount;
  if (n < 2) return route;

  // Preserve verified real baked terrain (e.g. Terrarium-backed NA highway corridors) when complete
  if (
    route.diagnostics?.elevationComplete && route.diagnostics.elevationResolutionM !== undefined &&
    (route.diagnostics.elevationSource === 'SRTM_HGT' ||
      route.diagnostics.elevationSource === 'USGS_3DEP_30M' ||
      route.diagnostics.elevationSource === 'SRTM_90M' ||
      route.diagnostics.elevationSource === 'TERRARIUM_DEM' ||
      route.diagnostics.elevationSource === 'COPERNICUS_DEM_90M')
  ) {
    return route;
  }

  const poly = route.polyline;
  // 1. Check whether imported SRTM .hgt or already-decoded bundled/cached Terrarium covers the entire route
  let srtmCovered = 0;
  let cachedTerrCovered = 0;
  let checked = 0;
  for (let i = 0; i < n; i++) {
    checked++;
    const h = demElevation(poly[i * 4], poly[i * 4 + 1]);
    if (h !== null) srtmCovered++;
    else if (cachedRealElevation(poly[i * 4], poly[i * 4 + 1]) !== null) cachedTerrCovered++;
  }
  if (checked > 0 && srtmCovered === checked) {
    let longestGapM = 0;
    for (let i = 1; i < n; i++) longestGapM = Math.max(longestGapM, (poly[i * 4 + 3] - poly[(i - 1) * 4 + 3]) * 1000);
    return applyProfile(route, (lat, lon) => demElevation(lat, lon) ?? 0, 'SRTM_HGT', true, longestGapM);
  }
  if (checked > 0 && srtmCovered + cachedTerrCovered === checked) {
    const totalKm = route.totalDistanceKm;
    const stepKm = Math.max(0.2, totalKm / 1200);
    const sampleCount = Math.max(2, Math.min(1201, Math.ceil(totalKm / stepKm) + 1));
    const sampleKm: number[] = [];
    const eles: number[] = [];
    let seg = 0;
    let allHit = true;
    for (let s = 0; s < sampleCount; s++) {
      const targetKm = s === sampleCount - 1 ? totalKm : (s * totalKm) / (sampleCount - 1);
      while (seg + 1 < n - 1 && poly[(seg + 1) * 4 + 3] < targetKm) seg++;
      const d0 = poly[seg * 4 + 3];
      const d1 = poly[Math.min(n - 1, seg + 1) * 4 + 3];
      const t = d1 > d0 ? Math.max(0, Math.min(1, (targetKm - d0) / (d1 - d0))) : 0;
      const la = poly[seg * 4] + (poly[Math.min(n - 1, seg + 1) * 4] - poly[seg * 4]) * t;
      const lo = poly[seg * 4 + 1] + (poly[Math.min(n - 1, seg + 1) * 4 + 1] - poly[seg * 4 + 1]) * t;
      const e = demElevation(la, lo) ?? cachedRealElevation(la, lo);
      if (e === null) { allHit = false; break; }
      sampleKm.push(targetKm);
      eles.push(Math.round(e));
    }
    if (allHit) {
      return attachTerrariumProfile(route, sampleKm, eles);
    }
  }

  const online = opts.onlineAllowed ?? (typeof navigator === 'undefined' || navigator.onLine !== false);
  if (online) {
    // Preferred: USGS National Map 3DEP (public domain) — one batched request, complete-or-nothing.
    const usgs = await sampleUsGs3DepRoute(route, opts.signal);
    checkAbort(opts.signal);
    if (usgs) {
      const enriched = interpolateSamplesOntoRoute(route, usgs.sampleKm, usgs.elevationsM, 'USGS_3DEP_30M', usgs.resolutionM);
      return { ...enriched, terrain: { stepKm: usgs.stepKm, eles: Float32Array.from(usgs.elevationsM), source: 'USGS_3DEP_30M' } };
    }
  }
  if (online || typeof indexedDB !== 'undefined') {
    // 2. Cached real terrain also works with the network switched off.
    try {
      checkAbort(opts.signal);
      const totalKm = route.totalDistanceKm;
      const stepKm = Math.max(0.25, totalKm / 1200);
      const sampleCount = Math.max(2, Math.min(1201, Math.ceil(totalKm / stepKm) + 1));
      const sampleCoords: Array<{ km: number; lat: number; lon: number }> = [];
      const neededTiles = new Map<string, { tx: number; ty: number; at: { index: number; px: number; py: number }[] }>();

      let seg = 0;
      for (let s = 0; s < sampleCount; s++) {
        const targetKm = s === sampleCount - 1 ? totalKm : (s * totalKm) / (sampleCount - 1);
        while (seg + 1 < n - 1 && poly[(seg + 1) * 4 + 3] < targetKm) seg++;
        const d0 = poly[seg * 4 + 3];
        const d1 = poly[Math.min(n - 1, seg + 1) * 4 + 3];
        const t = d1 > d0 ? Math.max(0, Math.min(1, (targetKm - d0) / (d1 - d0))) : 0;
        const la = poly[seg * 4] + (poly[Math.min(n - 1, seg + 1) * 4] - poly[seg * 4]) * t;
        const lo = poly[seg * 4 + 1] + (poly[Math.min(n - 1, seg + 1) * 4 + 1] - poly[seg * 4 + 1]) * t;
        sampleCoords.push({ km: targetKm, lat: la, lon: lo });
        const { tx, ty, px, py } = latLonToTerrariumPixel(la, lo, TERRARIUM_ZOOM);
        const key = `${tx}/${ty}`;
        const tile = neededTiles.get(key) ?? { tx, ty, at: [] };
        tile.at.push({ index: s, px, py });
        neededTiles.set(key, tile);
      }

      if (typeof document !== 'undefined' && neededTiles.size <= MAX_TERRARIUM_TILES) {
        const eles = sampleCoords.map(c => demElevation(c.lat, c.lon) ?? NaN);
        const tileList = [...neededTiles.values()];
        for (let i = 0; i < tileList.length; i += 3) {
          checkAbort(opts.signal);
          await Promise.all(tileList.slice(i, i + 3).map(async ({ tx, ty, at }) => {
            if (at.every(({ index }) => Number.isFinite(eles[index]))) return;
            const tile = await fetchTerrariumTile(tx, ty, online, opts.signal);
            if (tile) for (const { index, px, py } of at) if (!Number.isFinite(eles[index])) eles[index] = sampleDecodedTileM(tile, px, py);
          }));
        }
        if (eles.every(e => Number.isFinite(e) && e >= -500 && e <= 9500)) {
          return attachTerrariumProfile(route, sampleCoords.map(c => c.km), eles);
        }
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
    }

  }
  if (online) {
    // 3. Fallback real SRTM 90m via OpenTopoData (or Open-Meteo) up to 100 samples
    try {
      checkAbort(opts.signal);
      const totalKm = route.totalDistanceKm;
      const targetSamples = Math.max(2, Math.min(MAX_OPENTOPODATA_POINTS, Math.ceil(totalKm / 0.25) + 1));
      const sampleKm: number[] = [];
      const locs: string[] = [];
      const lats: string[] = [];
      const lons: string[] = [];
      let seg = 0;
      for (let s = 0; s < targetSamples; s++) {
        const km = s === targetSamples - 1 ? totalKm : (s * totalKm) / (targetSamples - 1);
        while (seg + 1 < n - 1 && poly[(seg + 1) * 4 + 3] < km) seg++;
        const d0 = poly[seg * 4 + 3];
        const d1 = poly[Math.min(n - 1, seg + 1) * 4 + 3];
        const t = d1 > d0 ? Math.max(0, Math.min(1, (km - d0) / (d1 - d0))) : 0;
        const la = poly[seg * 4] + (poly[Math.min(n - 1, seg + 1) * 4] - poly[seg * 4]) * t;
        const lo = poly[seg * 4 + 1] + (poly[Math.min(n - 1, seg + 1) * 4 + 1] - poly[seg * 4 + 1]) * t;
        sampleKm.push(km);
        locs.push(`${la.toFixed(5)},${lo.toFixed(5)}`);
        lats.push(la.toFixed(5));
        lons.push(lo.toFixed(5));
      }

      // 3a. OpenTopoData SRTM 90m
      try {
        const otdUrl = `https://api.opentopodata.org/v1/srtm90m?locations=${locs.join('|')}`;
        const { data } = await fetchBoundedJson<{ results?: Array<{ elevation?: number | null }> }>(
          otdUrl,
          { signal: opts.signal, headers: { Accept: 'application/json' } },
          256 * 1024,
          7500
        );
        const eles = (data?.results ?? []).map((r) => r.elevation);
        if (eles.length === sampleKm.length && eles.every((v): v is number => typeof v === 'number' && Number.isFinite(v))) {
          return interpolateSamplesOntoRoute(route, sampleKm, eles, 'SRTM_90M');
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') throw err;
      }

      // 3b. Open-Meteo Copernicus DEM 90m
      const omUrl = `https://api.open-meteo.com/v1/elevation?latitude=${lats.join(',')}&longitude=${lons.join(',')}`;
      const { data } = await fetchBoundedJson<{ elevation?: number[] }>(
        omUrl,
        { signal: opts.signal, headers: { Accept: 'application/json' } },
        256 * 1024,
        7000
      );
      const eles = data?.elevation;
      if (Array.isArray(eles) && eles.length === sampleKm.length && eles.every((v) => Number.isFinite(v))) {
        return interpolateSamplesOntoRoute(route, sampleKm, eles, 'COPERNICUS_DEM_90M');
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
    }
  }

  // 4. Offline fallback: SRTM where loaded, else built-in continental hypsometric estimate (Cruise Support shows TERRAIN ESTIMATE ONLY, no coast cues)
  return applyProfile(
    route,
    (lat, lon) => demElevation(lat, lon) ?? sampleOfflineElevationMeters(lat, lon),
    'HYPSOMETRIC_MODEL',
    false
  );
}

function attachTerrariumProfile(route: ComputedRoute, sampleKm: number[], elevations: number[]): ComputedRoute {
  const stepKm = route.totalDistanceKm / Math.max(1, elevations.length - 1);
  const enriched = interpolateSamplesOntoRoute(route, sampleKm, elevations, 'TERRARIUM_DEM', Math.max(100, Math.ceil(stepKm * 1000)));
  return { ...enriched, terrain: { stepKm, eles: Float32Array.from(elevations), source: 'TERRARIUM_DEM' } };
}

function interpolateSamplesOntoRoute(
  route: ComputedRoute,
  sampleKm: number[],
  eles: number[],
  source: ElevationSource,
  sourceResolutionM?: number
): ComputedRoute {
  const n = route.pointCount;
  const nextPoly = new Float32Array(route.polyline);
  let seg = 0;
  for (let i = 0; i < n; i++) {
    const d = nextPoly[i * 4 + 3];
    while (seg + 1 < sampleKm.length - 1 && sampleKm[seg + 1] < d) seg++;
    const d0 = sampleKm[seg];
    const d1 = sampleKm[seg + 1] ?? d0;
    const t = d1 > d0 ? Math.max(0, Math.min(1, (d - d0) / (d1 - d0))) : 0;
    const srtm = demElevation(nextPoly[i * 4], nextPoly[i * 4 + 1]);
    const e0 = eles[seg];
    const e1 = eles[seg + 1] ?? e0;
    nextPoly[i * 4 + 2] = srtm !== null ? srtm : e0 + (e1 - e0) * t;
  }
  return finalizeElevation(route, nextPoly, source, true, sourceResolutionM ?? (route.totalDistanceKm * 1000) / Math.max(1, sampleKm.length - 1));
}

function applyProfile(
  route: ComputedRoute,
  sampler: (lat: number, lon: number) => number,
  source: ElevationSource,
  complete: boolean,
  resolutionM?: number
): ComputedRoute {
  const n = route.pointCount;
  const nextPoly = new Float32Array(route.polyline);
  for (let i = 0; i < n; i++) {
    nextPoly[i * 4 + 2] = sampler(nextPoly[i * 4], nextPoly[i * 4 + 1]);
  }
  return finalizeElevation(route, nextPoly, source, complete, resolutionM);
}

function finalizeElevation(
  route: ComputedRoute,
  nextPoly: Float32Array,
  source: ElevationSource,
  complete: boolean,
  resolutionM?: number
): ComputedRoute {
  let ascent = 0;
  let descent = 0;
  const n = route.pointCount;
  let refEle = nextPoly[2];
  for (let i = 1; i < n; i++) {
    const e = nextPoly[i * 4 + 2];
    const diff = e - refEle;
    if (Math.abs(diff) >= 2.0) {
      if (diff > 0) ascent += diff;
      else descent -= diff;
      refEle = e;
    }
  }
  const maneuvers = route.maneuvers.map((m) => {
    const srtm = demElevation(m.lat, m.lon);
    if (srtm !== null) return { ...m, ele: Math.round(srtm) };
    const targetKm = m.cumulativeDistanceKm;
    let lo = 0;
    let hi = n - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (nextPoly[mid * 4 + 3] <= targetKm) lo = mid;
      else hi = mid;
    }
    return { ...m, ele: Math.round(nextPoly[lo * 4 + 2]) };
  });

  const prevWarnings = (route.diagnostics?.warnings ?? []).filter(
    (w) => !w.includes('Elevation is unavailable') && !w.includes('No elevation data') && !w.includes('Terrain elevation uses')
  );
  if (source === 'HYPSOMETRIC_MODEL') {
    prevWarnings.push('Terrain elevation uses continental estimate only (import SRTM .hgt or prepare online for ~250 m real DEM & Cruise Support cues).');
  }

  return {
    ...route,
    polyline: nextPoly,
    totalAscentM: Math.round(ascent),
    totalDescentM: Math.round(descent),
    maneuvers,
    diagnostics: route.diagnostics
      ? {
          ...route.diagnostics,
          elevationComplete: complete,
          elevationSource: source,
          elevationResolutionM: resolutionM,
          warnings: prevWarnings,
        }
      : undefined,
  };
}


// --------------------------------------------------------------------------
// Route elevation pack: make the REAL DEM along the whole active route available offline.
// --------------------------------------------------------------------------
export interface RouteDemCoverage { needed: number; cached: number; capped: boolean }
export interface RouteDemPrefetchResult extends RouteDemCoverage { fetched: number; failed: number }

function routeDemTiles(route: ComputedRoute): Array<{ k: string; tx: number; ty: number }> {
  const poly = route.polyline, n = route.pointCount;
  const seen = new Map<string, { k: string; tx: number; ty: number }>();
  const stepKm = Math.max(0.5, route.totalDistanceKm / 4000);
  let seg = 0;
  for (let km = 0; km <= route.totalDistanceKm; km += stepKm) {
    while (seg + 1 < n - 1 && poly[(seg + 1) * 4 + 3] < km) seg++;
    const { tx, ty } = latLonToTerrariumPixel(poly[seg * 4], poly[seg * 4 + 1], TERRARIUM_ZOOM);
    const k = `${TERRARIUM_ZOOM}/${tx}/${ty}`;
    if (!seen.has(k)) seen.set(k, { k, tx, ty });
  }
  const last = latLonToTerrariumPixel(poly[(n - 1) * 4], poly[(n - 1) * 4 + 1], TERRARIUM_ZOOM);
  const lk = `${TERRARIUM_ZOOM}/${last.tx}/${last.ty}`;
  if (!seen.has(lk)) seen.set(lk, { k: lk, tx: last.tx, ty: last.ty });
  return [...seen.values()];
}

/** How many of the route's DEM tiles are already stored offline (IndexedDB) — honest status for the UI. */
/** Single-point public-domain USGS 3DEP bare-earth elevation lookup (EPQS v1). Returns meters or null. */
export async function sampleUsgsEpqsPoint(lat: number, lon: number, signal?: AbortSignal): Promise<number | null> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  try {
    const url = `https://epqs.nationalmap.gov/v1/json?x=${lon.toFixed(6)}&y=${lat.toFixed(6)}&wkid=4326&units=Meters&includeDate=false`;
    const { data } = await fetchBoundedJson<{ value?: string | number }>(url, { signal, headers: { Accept: 'application/json' } }, 16 * 1024, 6500);
    const v = Number(data?.value);
    return Number.isFinite(v) && v > -500 && v < 9500 ? v : null;
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
    return null;
  }
}

export async function routeDemCoverage(route: ComputedRoute): Promise<RouteDemCoverage> {
  const tiles = routeDemTiles(route);
  let cached = 0;
  for (const t of tiles) if (memTerrainTiles.get(t.k) || (await idbGetDemTile(t.k))) cached++;
  return { needed: tiles.length, cached, capped: tiles.length > DEM_TILE_CAP };
}

/**
 * Downloads (and persists) every Terrarium tile along the route that is not cached yet, bounded by DEM_TILE_CAP and
 * paced for the public AWS bucket. Resumable: cached tiles are skipped. Returns measured counts, never a promise of
 * coverage the storage layer could not keep.
 */
export async function prefetchRouteDemTiles(route: ComputedRoute, opts: { signal?: AbortSignal; onProgress?: (r: RouteDemPrefetchResult) => void } = {}): Promise<RouteDemPrefetchResult> {
  const tiles = routeDemTiles(route);
  const res: RouteDemPrefetchResult = { needed: tiles.length, cached: 0, fetched: 0, failed: 0, capped: tiles.length > DEM_TILE_CAP };
  const budget = tiles.slice(0, DEM_TILE_CAP);
  for (let i = 0; i < budget.length; i += 3) {
    checkAbort(opts.signal);
    await Promise.all(budget.slice(i, i + 3).map(async (t) => {
      if (memTerrainTiles.get(t.k) || (await idbGetDemTile(t.k))) { res.cached++; return; }
      const got = await fetchTerrariumTile(t.tx, t.ty, true, opts.signal);
      if (got) { res.fetched++; res.cached++; } else res.failed++;
    }));
    opts.onProgress?.({ ...res });
    await new Promise((r) => setTimeout(r, 120));
  }
  return res;
}
