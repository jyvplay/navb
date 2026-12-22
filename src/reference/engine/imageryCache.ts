import { filterRadarPixels } from './weatherFx';
import { repairCloudTileWithDonor } from './cloudMask';
import { cachedRealElevation } from './terrainTiles';
import { GOLDEN_ATLASES } from '../data/geo/demoImagery';
/**
 * Offline Imagery & Topo Tile Cache — real, authoritative sources, no API keys.
 *
 *   ESRI_SAT     Esri World Imagery (public, global, attribution shown on map)
 *                https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/z/y/x
 *   USGS_3DEP    USGS National Map 3DEP tinted hillshade (public domain; US/Canada/Mexico source coverage)
 *                ImageServer exportImage, 256×256 Web Mercator windows; actual resolution varies by area.
 *   USGS_TOPO    USGS National Map "USGSTopo" (public domain, US only)
 *                https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/z/y/x
 *   OPENTOPOMAP  OpenTopoMap (CC-BY-SA 3.0, global; © OpenStreetMap contributors + SRTM + OpenTopoMap)
 *                https://tile.opentopomap.org/z/x/y.png
 *
 * Usage policies are honored: prefetch is capped per run, politely delayed (120 ms),
 * and limited to zoom ≤ 17 (Esri) / ≤ 16 (USGS Topo) / ≤ 15 (OpenTopoMap, which is
 * volunteer-run and strictly rate-limited — do not bulk-download it).
 *
 * Tiles are stored in IndexedDB (database `advosm_tilecache_v1`, store `tiles`)
 * as Blobs so multi-day offline use works without any network.
 */
import { clearRefinedRasters, getRefinedRaster, type UpscaleMode } from './rasterRefinement';
import { getWeatherRadarTileUrl, radarMaxZoomForTile, radarTileEpoch, radarTileProvider } from './weatherRoadModel';
import { imagerySourceCap, imageryTotalCap, pixelSampleCacheCap, warmBlobByteCap } from './memoryGovernor';

export type ImagerySource = 'ESRI_SAT' | 'USGS_IMAGERY' | 'USGS_3DEP' | 'USGS_TOPO' | 'USGS_RELIEF' | 'OPENTOPOMAP' | 'WEATHER_RADAR' | 'EOX_S2' | 'NASA_GIBS' | 'USGS_NAIP_PLUS' | 'NASA_LANDSAT' | 'NASA_HLS' | 'USDA_NAIP' | 'MS_PC_S2';
export const isAerialImagerySource = (source: ImagerySource): boolean => source === 'ESRI_SAT' || source === 'USGS_IMAGERY';
/** Openly licensed backup aerials used by the dual-load fallback (never presented as the primary source). */
export const isBackupAerialSource = (source: ImagerySource): boolean => source === 'EOX_S2' || source === 'NASA_GIBS' || source === 'USGS_NAIP_PLUS' || source === 'NASA_LANDSAT' || source === 'NASA_HLS' || source === 'USDA_NAIP' || source === 'MS_PC_S2';

export const IMAGERY_SOURCE_META: Record<ImagerySource, { label: string; maxZoom: number; license: string }> = {
  ESRI_SAT: { label: 'Esri World Imagery', maxZoom: 19, license: '© Esri & contributors — online view only here; persistent offline caching is not enabled' },
  USGS_IMAGERY: { label: 'USGS / USDA NAIP aerial (US)', maxZoom: 16, license: 'USGS The National Map / USDA NAIP public-domain imagery where available; source/date vary' },
  USGS_3DEP: { label: 'USGS 3DEP Tinted Hillshade (North America)', maxZoom: 15, license: 'USGS National Map 3DEP — public domain; Canada/Mexico source coverage and resolution vary' },
  USGS_RELIEF: { label: 'USGS Shaded Relief', maxZoom: 16, license: 'USGS The National Map / 3DEP — public domain' },
  USGS_TOPO: { label: 'USGS Topo (US)', maxZoom: 16, license: 'USGS National Map — public domain (US only)' },
  OPENTOPOMAP: { label: 'OpenTopoMap (global)', maxZoom: 15, license: '© OpenStreetMap contributors · SRTM · OpenTopoMap (CC-BY-SA 3.0)' },
  EOX_S2: { label: 'Sentinel-2 cloudless 2016 (EOX) — global backup', maxZoom: 14, license: 'Sentinel-2 cloudless – https://s2maps.eu by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2016 & 2017) · CC BY 4.0 · 10 m mosaic, not current imagery' },
  USGS_NAIP_PLUS: { label: 'USGS NAIP Plus high-resolution orthoimagery (US) — sharp backup', maxZoom: 18, license: 'USGS, USDA, The National Map: Orthoimagery — public domain; 0.3–1 m, capture year varies by state (not current imagery)' },
  MS_PC_S2: { label: 'Sentinel-2 L2A 10 m, latest cloud-filtered scene (Microsoft Planetary Computer) — global backup', maxZoom: 16, license: 'Contains modified Copernicus Sentinel data (ESA), Copernicus open licence; accessed via Microsoft Planetary Computer (keyless mosaic registration per area); 10 m, date varies by place, cloud < 20% at registration' },
  USDA_NAIP: { label: 'USDA NAIP (FPAC image service) — independent US host', maxZoom: 18, license: 'USDA Farm Production and Conservation Business Center, National Agriculture Imagery Program — public domain; 0.6–1 m, capture year varies by state; hosted separately from the USGS services' },
  NASA_HLS: { label: 'NASA HLS Sentinel-2 surface reflectance — recent global backup', maxZoom: 12, license: 'NASA GIBS / ESDIS, Harmonized Landsat Sentinel-2 (HLS S30) nadir BRDF-adjusted reflectance — free and open; 30 m, dated per tile (last cloud-free pass), not same-day' },
  NASA_LANDSAT: { label: 'NASA GIBS Landsat WELD annual composite — global mid-zoom backup', maxZoom: 12, license: 'NASA GIBS / ESDIS, Landsat WELD true colour annual composite — free and open; 30 m, circa 2000, not current imagery' },
  NASA_GIBS: { label: 'NASA GIBS Blue Marble — global low-zoom backup', maxZoom: 8, license: 'NASA Global Imagery Browse Services (GIBS), part of NASA ESDIS — free and open; ~500 m composite, not current imagery' },
  WEATHER_RADAR: { label: 'NOAA MRMS hybrid-scan (Iowa State Mesonet) / RainViewer', maxZoom: 9, license: 'NOAA MRMS via Iowa State Mesonet (CONUS) · RainViewer z≤7 elsewhere — live data, needs internet' },
};

const DB = 'advosm_tilecache_v1';
const STORE = 'tiles';

/**
 * One shared IndexedDB connection for the whole session. The previous code opened (and closed) the database for
 * every single tile read and write, which serialised tile loading behind dozens of open() round-trips per second
 * while driving — a major cause of imagery lagging behind the camera.
 */
let dbPromise: Promise<IDBDatabase> | null = null;
function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB unavailable'));
    const req = indexedDB.open(DB, 2);
    req.onupgradeneeded = event => {
      const database = req.result;
      const store = database.objectStoreNames.contains(STORE) ? req.transaction!.objectStore(STORE) : database.createObjectStore(STORE);
      // Earlier builds persisted Esri World Imagery without an export entitlement. Purge it at upgrade.
      if (event.oldVersion < 2) {
        const cursor = store.openCursor();
        cursor.onsuccess = () => { const row = cursor.result; if (!row) return; if (String(row.key).startsWith('ESRI_SAT/')) row.delete(); row.continue(); };
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      db.onclose = () => { dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

// ---------------------------------------------------------------------------
// Network scheduler: bounded concurrency, visible tiles first, newest first
// ---------------------------------------------------------------------------
/** 0 = visible now, 1 = placeholder ancestor, 2 = predictive prefetch along the route */
export type TilePriority = 0 | 1 | 2;
const MAX_NET_IN_FLIGHT = 12;
let prefetchInFlight = 0;
/** Slow server-rendered sources get their own small cap so they never starve the satellite/topo tiles. */
const PER_SOURCE_IN_FLIGHT: Partial<Record<string, number>> = { USGS_3DEP: 2, OPENTOPOMAP: 1, EOX_S2: 4, NASA_GIBS: 2, USGS_NAIP_PLUS: 2, NASA_LANDSAT: 2, NASA_HLS: 2, USDA_NAIP: 2 };
/** Predictive look-ahead concurrency; raised by the 3D ground at high speed so tiles land before the camera does. */
let prefetchCap = 5;
export function setPrefetchConcurrency(n: number): void { prefetchCap = Math.max(3, Math.min(9, Math.round(n) || 5)); }
/** At high simulated speeds, a 20-second speculative-tile lock fills the small cache with tiles
 * already behind the camera. Recently accessed imagery and in-flight requests remain protected. */
let prefetchMotionMps = 0;
export function setPrefetchMotion(speedMps: number): void {
  prefetchMotionMps = Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0;
}
export function speculativeTileMinAgeMs(speedMps: number): number {
  return speedMps > 180 ? 3000 : speedMps > 70 ? 5000 : 20000;
}
const MAX_QUEUED = 128;
let netInFlight = 0;
const netInFlightBySource = new Map<string, number>();
let netSeq = 0;
interface NetJob { prio: TilePriority; seq: number; key: string; run: () => Promise<void>; drop: () => void }
const netQueue: NetJob[] = [];
function pumpNet(): void {
  let guard = 0;
  while (netInFlight < MAX_NET_IN_FLIGHT && netQueue.length > 0 && guard++ < 64) {
    // lowest priority number first; within a priority the NEWEST request first (the camera has moved on);
    // skip sources that are at their own cap
    let bi = -1;
    for (let i = 0; i < netQueue.length; i++) {
      const a = netQueue[i];
      const src = a.key.split('/')[0];
      if (a.prio === 2 && (prefetchInFlight >= prefetchCap || netInFlight >= MAX_NET_IN_FLIGHT - 2 || (typeof navigator !== 'undefined' && navigator.onLine === false))) continue;
      const cap = PER_SOURCE_IN_FLIGHT[src];
      if (cap !== undefined && (netInFlightBySource.get(src) ?? 0) >= cap) continue;
      if (bi < 0) { bi = i; continue; }
      const b = netQueue[bi];
      if (a.prio < b.prio || (a.prio === b.prio && a.seq > b.seq)) bi = i;
    }
    if (bi < 0) return;
    const job = netQueue.splice(bi, 1)[0];
    const src = job.key.split('/')[0];
    netInFlight++;
    const speculative = job.prio === 2; if (speculative) prefetchInFlight++;
    netInFlightBySource.set(src, (netInFlightBySource.get(src) ?? 0) + 1);
    void job.run().finally(() => { netInFlight--; if (speculative) prefetchInFlight--; netInFlightBySource.set(src, (netInFlightBySource.get(src) ?? 1) - 1); pumpNet(); });
  }
}
function scheduleNet(prio: TilePriority, key: string, run: () => Promise<void>, drop: () => void): void {
  netQueue.push({ prio, seq: ++netSeq, key, run, drop });
  if (netQueue.length > MAX_QUEUED) {
    // shed the oldest lowest-priority job (its placeholder is released so it can be requested again later)
    let wi = 0;
    for (let i = 1; i < netQueue.length; i++) {
      const a = netQueue[i], b = netQueue[wi];
      if (a.prio > b.prio || (a.prio === b.prio && a.seq < b.seq)) wi = i;
    }
    netQueue.splice(wi, 1)[0].drop();
  }
  pumpNet();
}
export function getNetQueueStats(): { inFlight: number; queued: number } {
  return { inFlight: netInFlight, queued: netQueue.length };
}

export function tileUrl(source: ImagerySource, z: number, x: number, y: number): string {
  const max = 1 << z;
  const wx = ((x % max) + max) % max;
  if (source === 'ESRI_SAT') return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${wx}?blankTile=false`;
  if (source === 'USGS_NAIP_PLUS') {
    // Dynamic ImageServer export of one Web-Mercator tile footprint (public domain). z15–18 only: lower zooms are
    // served faster by the cached USGS basemap.
    if (z < 15 || z > 18) return '';
    const R = 20037508.342789244, size = (2 * R) / max;
    const minx = -R + wx * size, maxy = R - y * size;
    return `https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer/exportImage?bbox=${minx.toFixed(2)},${(maxy - size).toFixed(2)},${(minx + size).toFixed(2)},${maxy.toFixed(2)}&bboxSR=3857&imageSR=3857&size=256,256&format=jpg&interpolation=RSP_BilinearInterpolation&f=image`;
  }
  if (source === 'MS_PC_S2') {
    // Keyless Planetary Computer mosaic (latest Sentinel-2 L2A scenes with < 20% cloud over a 2°×2° area). The mosaic id
    // is registered once per area; until then the tile is not requested and the next backup is used.
    if (z < 8 || z > 16) return '';
    const sid = pcMosaicFor(z, wx, y);
    return sid ? `https://planetarycomputer.microsoft.com/api/data/v1/mosaic/${sid}/tiles/WebMercatorQuad/${z}/${wx}/${y}@1x?collection=sentinel-2-l2a&assets=B04&assets=B03&assets=B02&rescale=0,3000&format=png` : '';
  }
  if (source === 'USDA_NAIP') {
    if (z < 15 || z > 18) return '';
    const R = 20037508.342789244, size = (2 * R) / max, minx = -R + wx * size, maxy = R - y * size;
    return `https://apps.geo.fpac.usda.gov/geo-imagery/rest/services/naip/conus_naip/ImageServer/exportImage?bbox=${minx.toFixed(2)},${(maxy - size).toFixed(2)},${(minx + size).toFixed(2)},${maxy.toFixed(2)}&bboxSR=3857&imageSR=3857&size=256,256&format=jpg&f=image`;
  }
  if (source === 'NASA_HLS') {
    // HLS is published only for the days a satellite passed over the tile (~5-day cycle, cloud-free swaths). The
    // date to request is resolved per 1°×1° area by hlsDateFor(); an unresolved area returns '' (no request).
    if (z > 12) return '';
    const date = hlsDateFor(z, wx, y);
    return date ? `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/HLS_S30_Nadir_BRDF_Adjusted_Reflectance/default/${date}/GoogleMapsCompatible_Level12/${z}/${y}/${wx}.png` : '';
  }
  if (source === 'NASA_LANDSAT') return z <= 12 ? `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/Landsat_WELD_CorrectedReflectance_TrueColor_Global_Annual/default/2000-01-01/GoogleMapsCompatible_Level12/${z}/${y}/${wx}.jpg` : '';
  if (source === 'EOX_S2') return z <= 14 ? `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/${z}/${y}/${wx}.jpg` : '';
  if (source === 'NASA_GIBS') return z <= 8 ? `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/${z}/${y}/${wx}.jpeg` : '';
  if (source === 'USGS_IMAGERY') return `https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/${z}/${y}/${wx}`;
  if (source === 'USGS_3DEP') {
    const world = 20037508.342789244;
    const span = (world * 2) / max;
    const west = -world + wx * span;
    const north = world - y * span;
    const params = new URLSearchParams({
      bbox: `${west},${north - span},${west + span},${north}`,
      bboxSR: '3857',
      imageSR: '3857',
      size: '256,256',
      format: 'png32',
      transparent: 'true',
      f: 'image',
      renderingRule: JSON.stringify({ rasterFunction: 'Hillshade Elevation Tinted' }),
    });
    return `https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage?${params.toString()}`;
  }
  if (source === 'USGS_RELIEF') return `https://basemap.nationalmap.gov/arcgis/rest/services/USGSShadedReliefOnly/MapServer/tile/${z}/${y}/${wx}`;
  if (source === 'USGS_TOPO') return `https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/${z}/${y}/${wx}`;
  if (source === 'WEATHER_RADAR') return getWeatherRadarTileUrl(z, wx, y);
  return `https://tile.opentopomap.org/${z}/${wx}/${y}.png`;
}

async function readCachedBlob(key: string): Promise<Blob | null> {
  try {
    const db = await openDb();
    return await new Promise<Blob | null>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => resolve((req.result as Blob) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null; /* idb unavailable — fall through to network */
  }
}

/** Persistent offline storage is limited to public-domain or explicitly redistributable sources. */
export const canPersistImagerySource = (source: ImagerySource): boolean => source === 'USGS_IMAGERY' || source === 'USGS_TOPO' || source === 'USGS_RELIEF' || source === 'USGS_3DEP' || source === 'EOX_S2' || source === 'NASA_GIBS' || source === 'USGS_NAIP_PLUS' || source === 'NASA_LANDSAT' || source === 'NASA_HLS' || source === 'USDA_NAIP';
const mayPersistTile = canPersistImagerySource;

/** Auto-save rendered public-domain USGS aerial/topo/relief tiles into compressed/budgeted offline IndexedDB.
 *  Esri World Imagery & OpenTopoMap remain online-view-only and are never persisted. */
let autoCachePublicRendered = true;
export function setAutoCacheRenderedTiles(enabled: boolean): void { autoCachePublicRendered = Boolean(enabled); }
export function getAutoCacheRenderedTiles(): boolean { return autoCachePublicRendered; }
/**
 * Explicit user-initiated USGS/USDA public-domain aerial downloads may persist into a separate
 * compressed store. Esri World Imagery is view-only here and never persisted. Compressed JPEG/WebP
 * economizes the watch storage budget; NAIP source dates and coverage vary by location.
 */
export const SAT_COMPRESSED_DB = 'advosm_satcache_v1';
const SAT_STORE = 'tiles';
export const SAT_COMPRESSED_BUDGET = { series6: 160, ultra: 320 } as const;
let satDbPromise: Promise<IDBDatabase> | null = null;
function openSatDb(): Promise<IDBDatabase> {
  if (satDbPromise) return satDbPromise;
  satDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB unavailable'));
    const req = indexedDB.open(SAT_COMPRESSED_DB, 2);
    req.onupgradeneeded = event => {
      const database = req.result;
      const store = database.objectStoreNames.contains(SAT_STORE) ? req.transaction!.objectStore(SAT_STORE) : database.createObjectStore(SAT_STORE);
      // Purge any legacy Esri archives: this cache is now only for USGS/USDA public-domain aerial tiles.
      if (event.oldVersion < 2) {
        const cursor = store.openCursor();
        cursor.onsuccess = () => { const row = cursor.result; if (!row) return; if (String(row.key).startsWith('ESRI_SAT/')) row.delete(); row.continue(); };
      }
    }; 
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); satDbPromise = null; };
      db.onclose = () => { satDbPromise = null; };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
  satDbPromise.catch(() => { satDbPromise = null; });
  return satDbPromise;
}
async function readSatBlob(key: string): Promise<Blob | null> {
  try {
    const db = await openSatDb();
    return await new Promise<Blob | null>((resolve, reject) => {
      const tx = db.transaction(SAT_STORE, 'readonly');
      const req = tx.objectStore(SAT_STORE).get(key);
      req.onsuccess = () => {
        const v = req.result as { blob?: Blob; ts?: number } | Blob | undefined;
        resolve((v && typeof v === 'object' && 'blob' in (v as object) ? (v as { blob: Blob }).blob : v as Blob) ?? null);
      };
      req.onerror = () => reject(req.error);
    });
  } catch { return null; }
}
/** Session 6: originals are kept byte-for-byte. Re-encoding already-JPEG tiles cost a main-thread toBlob per tile
 * (93% of CPU in a Mach-1 profile) AND added a second lossy generation (visible blur). Only the conservative
 * Series 6 profile re-encodes large lossless PNG tiles to fit its small storage budget. */
export async function compressSatelliteBlob(blob: Blob, lowRam = false): Promise<{ blob: Blob; compressed: boolean }> {
  if (!lowRam || blob.size < 60_000) return { blob, compressed: false };
  try {
    const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    if (!(head[0] === 0x89 && head[1] === 0x50)) return { blob, compressed: false }; // not PNG: already lossy/compact
    if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') return { blob, compressed: false };
    const bmp = await createImageBitmap(blob);
    if (bmp.width !== 256 || bmp.height !== 256) { bmp.close(); return { blob, compressed: false }; }
    const canvas = document.createElement('canvas');
    canvas.width = 256; canvas.height = 256;
    const ctx = canvas.getContext('2d');
    if (!ctx) { bmp.close(); return { blob, compressed: false }; }
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    const type = 'image/jpeg';
    const out: Blob | null = await new Promise(res => canvas.toBlob(res, type, 0.82));
    if (!out || out.size >= blob.size || out.size < 64) return { blob, compressed: false };
    return { blob: out, compressed: true };
  } catch { return { blob, compressed: false }; }
}
async function putSatBlob(key: string, blob: Blob, lowRam: boolean): Promise<boolean> {
  try {
    const { blob: stored } = await compressSatelliteBlob(blob, lowRam);
    const db = await openSatDb();
    const budget = lowRam ? SAT_COMPRESSED_BUDGET.series6 : SAT_COMPRESSED_BUDGET.ultra;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SAT_STORE, 'readwrite');
      const store = tx.objectStore(SAT_STORE);
      store.put({ blob: stored, ts: Date.now() }, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    // LRU trim by timestamp.
    try {
      const db2 = await openSatDb();
      await new Promise<void>(resolve => {
        const tx = db2.transaction(SAT_STORE, 'readwrite');
        const store = tx.objectStore(SAT_STORE);
        const req = store.openCursor();
        const rows: Array<{ key: IDBValidKey; ts: number }> = [];
        req.onsuccess = () => {
          const cur = req.result;
          if (!cur) {
            if (rows.length > budget) {
              rows.sort((a, b) => a.ts - b.ts);
              const tx2 = db2.transaction(SAT_STORE, 'readwrite');
              for (const r of rows.slice(0, rows.length - budget)) tx2.objectStore(SAT_STORE).delete(r.key);
            }
            resolve();
            return;
          }
          const v = cur.value as { ts?: number };
          rows.push({ key: cur.key, ts: typeof v?.ts === 'number' ? v.ts : 0 });
          cur.continue();
        };
        req.onerror = () => resolve();
      });
    } catch { /* trim is best-effort */ }
    return true;
  } catch { return false; }
}
export async function getSatCacheStats(): Promise<{ tiles: number; bytes: number }> {
  try {
    const db = await openSatDb();
    return await new Promise<{ tiles: number; bytes: number }>((resolve, reject) => {
      const tx = db.transaction(SAT_STORE, 'readonly');
      const req = tx.objectStore(SAT_STORE).openCursor();
      let tiles = 0, bytes = 0;
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur) { resolve({ tiles, bytes }); return; }
        const v = cur.value as { blob?: Blob };
        tiles++;
        bytes += v?.blob?.size ?? 0;
        cur.continue();
      };
      req.onerror = () => reject(req.error);
    });
  } catch { return { tiles: 0, bytes: 0 }; }
}
export async function clearSatCache(): Promise<void> {
  try {
    const db = await openSatDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SAT_STORE, 'readwrite');
      tx.objectStore(SAT_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch { /* ignore */ }
}
const TILE_BODY_LIMIT = 512 * 1024;
async function fetchTileNet(source: ImagerySource, z: number, x: number, y: number): Promise<Blob | null> {
  try {
    const url = tileUrl(source, z, x, y);
    if (!url) return null; // no tile served at this zoom (e.g. radar above its max); parents are used
    const res = await fetch(url, { signal: AbortSignal.timeout(source === 'USGS_3DEP' || source === 'USGS_NAIP_PLUS' || source === 'USDA_NAIP' ? 14000 : 7000) });
    if (!res.ok || res.headers.get('x-esri-error') || !/^image\//.test(res.headers.get('content-type') ?? '') || Number(res.headers.get('content-length')) > TILE_BODY_LIMIT) return null;
    const reader = res.body?.getReader();
    if (!reader) return null;
    const chunks: ArrayBuffer[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > TILE_BODY_LIMIT) return null;
        chunks.push(Uint8Array.from(part.value).buffer);
      }
    } finally { await reader.cancel().catch(() => undefined); }
    // The NAIP Plus export answers 200 with a ~1.7 kB uniform JPEG outside its coverage (real tiles are 8–30 kB):
    // treat that as a miss so the next backup source is used instead of drawing a blank square.
    // HLS answers 200 with a 334-byte transparent PNG where no pass exists for that date: a miss, and the date
    // probe moves on. NAIP Plus answers ~1.7 kB uniform JPEGs outside coverage.
    if (source === 'NASA_HLS' && bytes <= 2000) { hlsDateMiss(z, x, y); return null; }
    if (source === 'NASA_HLS') hlsDateHit(z, x, y);
    return bytes > (source === 'USGS_NAIP_PLUS' || source === 'USDA_NAIP' ? 2500 : 64) ? new Blob(chunks, { type: res.headers.get('content-type') ?? '' }) : null;
  } catch { return null; }
}

// Tier-2 session RAM compressed blob cache (~25 KB/tile vs 262 KB decoded RGBA).
// Holds ~300 extra tiles in ~7.5 MB on Ultra for <1 ms re-decode with zero network/IDB round-trips.
const warmBlobs = new Map<string, Blob>();
let warmBlobBytes = 0;

function rememberWarmBlob(key: string, blob: Blob, lowRam: boolean): void {
  const prev = warmBlobs.get(key);
  if (prev) {
    warmBlobBytes -= prev.size;
    warmBlobs.delete(key);
  }
  warmBlobs.set(key, blob);
  warmBlobBytes += blob.size;
  const cap = warmBlobByteCap(lowRam);
  while (warmBlobBytes > cap && warmBlobs.size > 0) {
    const oldestKey = warmBlobs.keys().next().value!;
    const oldest = warmBlobs.get(oldestKey)!;
    warmBlobBytes -= oldest.size;
    warmBlobs.delete(oldestKey);
  }
}

export function getWarmBlobStats(): { tiles: number; bytes: number } {
  return { tiles: warmBlobs.size, bytes: warmBlobBytes };
}

const blobJobs = new Map<string, { prio: TilePriority; promise: Promise<Blob | null> }>();
function promoteRequest(key: string, prio: TilePriority) {
  const existing = blobJobs.get(key);
  if (!existing || prio >= existing.prio) return;
  existing.prio = prio;
  const queued = netQueue.find(j => j.key === key);
  if (queued) { queued.prio = prio; queued.seq = ++netSeq; pumpNet(); }
}

export function getTileBlob(source: ImagerySource, z: number, x: number, y: number, prio: TilePriority = 0, persist = false, lowRam = false): Promise<Blob | null> {
  if (!Number.isInteger(z) || z < 0 || z > IMAGERY_SOURCE_META[source].maxZoom || y < 0 || y >= 2 ** z) return Promise.resolve(null);
  const max = 1 << z;
  const wx = ((x % max) + max) % max;
  const key = tileCacheKey(source, z, wx, y);
  let job = blobJobs.get(key);
  if (job) promoteRequest(key, prio);
  else {
    const load = async () => {
      // Tier-2 warm compressed RAM hit (session-only; zero network/IDB latency; Esri never served offline).
      const online = typeof navigator === 'undefined' || navigator.onLine !== false;
      const warm = warmBlobs.get(key);
      if (warm && (online || source !== 'ESRI_SAT')) {
        warmBlobs.delete(key);
        warmBlobs.set(key, warm);
        return warm;
      }
      // Public-domain USGS topo/DEM tiles use the main blob store. Explicit USGS aerial packs use
      // the compressed satellite store. Esri is deliberately online-view-only and never restored offline.
      if (source !== 'WEATHER_RADAR' && source !== 'OPENTOPOMAP' && source !== 'ESRI_SAT' && source !== 'USGS_IMAGERY') {
        const blob = await readCachedBlob(key);
        if (blob && blob.size > 64 && blob.size <= TILE_BODY_LIMIT) {
          rememberWarmBlob(key, blob, lowRam);
          return blob;
        }
      }
      if (source === 'USGS_IMAGERY') {
        const sat = await readSatBlob(key);
        if (sat && sat.size > 64 && sat.size <= TILE_BODY_LIMIT) {
          rememberWarmBlob(key, sat, lowRam);
          return sat;
        }
      }
      if (!online) return null;
      const netBlob = await new Promise<Blob | null>(resolve => {
        scheduleNet(blobJobs.get(key)?.prio ?? prio, key, async () => resolve(await fetchTileNet(source, z, wx, y)), () => resolve(null));
      });
      if (netBlob) rememberWarmBlob(key, netBlob, lowRam);
      return netBlob;
    };
    job = { prio, promise: load().finally(() => blobJobs.delete(key)) };
    blobJobs.set(key, job);
  }
  if (!persist) return job.promise;
  if (source === 'USGS_IMAGERY') return job.promise.then(async blob => blob && await putSatBlob(key, blob, lowRam) ? blob : null);
  if (source === 'ESRI_SAT') return Promise.resolve(null); // no offline/export grant for Esri in this app
  if (mayPersistTile(source)) return job.promise.then(async blob => blob && await putTileBlob(source, z, wx, y, blob) ? blob : null);
  return Promise.resolve(null);
}

export async function putTileBlob(source: ImagerySource, z: number, x: number, y: number, blob: Blob): Promise<boolean> {
  if (!mayPersistTile(source)) return false;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(blob, `${source}/${z}/${x}/${y}`);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch { return false; }
}

export interface TileCacheStats {
  tiles: number;
  bytes: number;
  /** per-source tile counts */
  bySource: Partial<Record<ImagerySource, number>>;
}

/** Honest cache inventory: tile count + stored bytes (IndexedDB Blob sizes) + per-source breakdown. Includes the compressed satellite store. */
export async function getTileCacheStats(): Promise<TileCacheStats> {
  const empty: TileCacheStats = { tiles: 0, bytes: 0, bySource: {} };
  try {
    const db = await openDb();
    const out = await new Promise<TileCacheStats>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const store = tx.objectStore(STORE);
      const stats: TileCacheStats = { tiles: 0, bytes: 0, bySource: {} };
      const req = store.openCursor();
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur) { resolve(stats); return; }
        const blob = cur.value as Blob;
        stats.tiles++;
        stats.bytes += blob?.size ?? 0;
        const src = String(cur.key).split('/')[0] as ImagerySource;
        stats.bySource[src] = (stats.bySource[src] ?? 0) + 1;
        cur.continue();
      };
      req.onerror = () => reject(req.error);
    });
    const sat = await getSatCacheStats();
    out.tiles += sat.tiles;
    out.bytes += sat.bytes;
    if (sat.tiles) out.bySource.USGS_IMAGERY = (out.bySource.USGS_IMAGERY ?? 0) + sat.tiles;
    return out;
  } catch {
    return empty;
  }
}

export async function countCachedTiles(): Promise<number> {
  return (await getTileCacheStats()).tiles;
}

export async function clearTileCache(): Promise<void> {
  try {
    await clearSatCache();
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    for (const [src, cache] of sourceCaches) {
      for (const key of cache.keys()) evictTile(src, key);
    }
    pixelCache.clear();
    warmBlobs.clear();
    warmBlobBytes = 0;
    visionCache.clear();
    clearRefinedRasters();
    markTilesChanged();
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
// Decoded-image LRU (synchronous reads for canvas)
// ---------------------------------------------------------------------------
interface MemTile {
  /** Decoded tile, or a same-size canvas when the cloud repair replaced the pixels. */
  img: HTMLImageElement | ImageBitmap | HTMLCanvasElement | OffscreenCanvas | null;
  ready: boolean;
  lastUsed: number;
  /** set when the load failed (offline / HTTP error / decode); the tile is retried after TILE_RETRY_MS */
  failedAt?: number;
  /** Fraction repainted by cloud repair (0 when the tile was clear or repair did not run). */
  cloudFrac?: number;
}
/** A failed tile is retried after this delay (and immediately when the browser reports it is back online). */
const TILE_RETRY_MS = 6000;
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    for (const [src, cache] of sourceCaches) {
      for (const [k, v] of cache) if (v.failedAt !== undefined) evictTile(src, k);
    }
    tileRepaint?.();
  });
}
// Partitioned per-source LRU caches so Topo/Relief tiles can NEVER evict Satellite tiles mid-drive
// (which previously caused white Topo flashes when both layers were active).
const sourceCaches = new Map<ImagerySource, Map<string, MemTile>>();
function cacheFor(source: ImagerySource): Map<string, MemTile> {
  let m = sourceCaches.get(source);
  if (!m) {
    m = new Map();
    sourceCaches.set(source, m);
  }
  return m;
}
function sourceCap(source: ImagerySource, isSeries6LowRam: boolean): number {
  return imagerySourceCap(source, isSeries6LowRam);
}
const pixelCache = new Map<string, Uint8ClampedArray>();
let tileRepaint: (() => void) | null = null;
const tileListeners = new Set<() => void>();
export function subscribeTileRepaint(listener: () => void): () => void {
  tileListeners.add(listener);
  return () => { tileListeners.delete(listener); };
}
/** Increments whenever a tile finishes decoding — lets renderers rebuild composites only when content changed. */
let tileEpoch = 0;
let notifyPending = false;
let retryTimer: number | undefined;
function markTilesChanged() {
  tileEpoch++;
  if (notifyPending || typeof window === 'undefined') return;
  notifyPending = true;
  window.requestAnimationFrame(() => { notifyPending = false; tileRepaint?.(); for (const callback of tileListeners) callback(); });
}
function closeImage(img: MemTile['img']) {
  if (img && 'close' in img && typeof (img as ImageBitmap).close === 'function') queueMicrotask(() => (img as ImageBitmap).close());
}
function evictTile(source: ImagerySource, key: string) {
  const cache = cacheFor(source);
  closeImage(cache.get(key)?.img ?? null);
  cache.delete(key);
  pixelCache.delete(key);
}
export function getTileEpoch(): number { return tileEpoch; }

/** Bound the total decoded working set as well as each provider. Atlases keep their own pixels,
 * so replacing stale tiles here cannot clear the currently published ground texture. */
function reserveImagerySlot(preferred: ImagerySource, lowRam: boolean, speculative: boolean): boolean {
  const limit = imageryTotalCap(lowRam);
  let total = 0;
  // Failed placeholders hold no bitmap and must not consume the decoded-tile budget: a primary host that is down
  // used to fill the compact (watch) budget with failures and lock every backup source out.
  for (const cache of sourceCaches.values()) for (const tile of cache.values()) if (tile.failedAt === undefined) total++;
  const now = performance.now();
  while (total >= limit) {
    let victim: {source: ImagerySource; key: string; score: number} | undefined;
    for (const [source,cache] of sourceCaches) for (const [key,tile] of cache) {
      // Keep the recently used satellite working set when a weaker overlay requests space.
      if (tile.failedAt !== undefined) continue; // not counted above, so evicting it frees nothing
      const age = now - tile.lastUsed;
      // Never evict an in-flight tile to make room for speculation. Visible tiles update
      // lastUsed on access, while old tiles may be recycled sooner at very high speed.
      if (speculative && (!tile.ready || age < speculativeTileMinAgeMs(prefetchMotionMps))) continue;
      if (source === 'ESRI_SAT' && preferred !== source && age < 3500) continue;
      // Protect visible/in-flight WEATHER_RADAR tiles from being evicted by ESRI_SAT / topo loads (prevents radar strobe loop).
      if (source === 'WEATHER_RADAR' && preferred !== 'WEATHER_RADAR' && (age < RADAR_PIN_MS || !tile.ready)) continue;
      const score = age + (tile.failedAt !== undefined ? 60000 : 0) - (!tile.ready && tile.failedAt === undefined ? 8000 : 0);
      if (!victim || score > victim.score) victim={source,key,score};
    }
    if (!victim) return false;
    evictTile(victim.source,victim.key); total--;
  }
  return true;
}

export function setTileRepaintCallback(cb: (() => void) | null): void {
  tileRepaint = cb;
}

async function decodeBlob(blob: Blob): Promise<HTMLImageElement | ImageBitmap> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob);
    } catch {
      /* fall through */
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('tile decode failed'));
      el.src = url;
    });
    return img;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
}

export const RADAR_PIN_MS = 2500;
/** LRU evictable key. With `pinMs`, tiles drawn within `pinMs` and in-flight loads are never chosen. */
export function pickEvictableTileKey(entries: Iterable<[string, { lastUsed: number; ready: boolean; failedAt?: number }]>, now: number, pinMs = 0): string {
  let oldestKey = '', oldestTs = Infinity;
  for (const [k, v] of entries) {
    if (pinMs > 0 && (now - v.lastUsed < pinMs || (!v.ready && v.failedAt === undefined))) continue;
    if (v.lastUsed < oldestTs) { oldestTs = v.lastUsed; oldestKey = k; }
  }
  return oldestKey;
}
function previousRadarTile(z: number, wx: number, y: number): CanvasImageSource | null {
  const epoch = radarTileEpoch(z, wx, y, true);
  const hit = epoch ? cacheFor('WEATHER_RADAR').get(`WEATHER_RADAR@${epoch}/${z}/${wx}/${y}`) : undefined;
  if (!hit?.ready || !hit.img) return null;
  hit.lastUsed = performance.now();
  return hit.img as CanvasImageSource;
}

/**
 * Synchronous tile getter for canvas drawing. Returns a decoded image if it is
 * already in memory; otherwise kicks off an async load (IDB → network) and
 * returns null until it lands (caller should repaint on setTileRepaintCallback).
 */
export function getCachedTileImage(
  source: ImagerySource,
  z: number,
  x: number,
  y: number,
  isSeries6LowRam: boolean
): CanvasImageSource | null {
  const max = 1 << z;
  if (z < 0 || z > IMAGERY_SOURCE_META[source].maxZoom || y < 0 || y >= max) return null;
  const wx = ((x % max) + max) % max;
  const key = tileCacheKey(source, z, wx, y);
  const cache = cacheFor(source);
  const hit = cache.get(key);
  if (hit) {
    hit.lastUsed = performance.now();
    if (hit.ready) return hit.img;
    if (hit.failedAt === undefined) { promoteRequest(key, 0); return null; }
    if (performance.now() - hit.failedAt < TILE_RETRY_MS || navigator.onLine === false) return null;
    evictTile(source, key);
  }
  const maxMem = sourceCap(source, isSeries6LowRam);
  // Radar: never evict a tile drawn in the last RADAR_PIN_MS or one still downloading. Evicting visible tiles to
  // make room for other visible tiles was a reload loop (the high-rate flashing). When everything is pinned the
  // new request waits; the previous frame or a cropped ancestor is drawn meanwhile.
  // Never evict an in-flight download or a tile painted in the last frame to make room for another
  // LOD level — doing so created an infinite reload loop when all 4 LODs loaded together.
  const pinMs = source === 'WEATHER_RADAR' ? RADAR_PIN_MS : isAerialImagerySource(source) ? 1200 : 0;
  while (cache.size >= maxMem) {
    const oldestKey = pickEvictableTileKey(cache, performance.now(), pinMs);
    if (!oldestKey) { if (pinMs) return null; break; }
    evictTile(source, oldestKey);
  }
  if (!reserveImagerySlot(source,isSeries6LowRam,false)) return null;
  return startTileLoad(source, z, wx, y, key, 0, isSeries6LowRam);
}

/** Cloud-free(ish) donors, public-domain first. NAIP is flown for clear skies; EOX is a cloudless mosaic (global, ≤ z14). */
const CLOUD_DONORS: ImagerySource[] = ['USDA_NAIP', 'USGS_NAIP_PLUS', 'EOX_S2'];
let donorsInFlight = 0;
let donorScratch: HTMLCanvasElement | OffscreenCanvas | null = null;
/**
 * The same 256×256 window of ground from another source, as RGBA, or null. A donor that is blank, uniform or
 * saturated (a "no data" tile outside the provider's footprint) is rejected, so it can never paint a flat colour.
 * Beyond a source's maximum zoom the ancestor tile is cropped, which is blurrier but still cloud-free ground.
 */
async function fetchCloudDonor(primary: ImagerySource, z: number, wx: number, y: number, lowRam: boolean): Promise<{ data: Uint8ClampedArray; source: string } | null> {
  const limit = lowRam ? 1 : 2;
  const waitUntil = performance.now() + 2500;
  while (donorsInFlight >= limit) { if (performance.now() > waitUntil) return null; await new Promise((r) => setTimeout(r, 60)); }
  donorsInFlight++;
  try {
    for (const src of CLOUD_DONORS) {
      if (src === primary) continue;
      const dz = Math.max(0, z - IMAGERY_SOURCE_META[src].maxZoom);
      if (z - dz < 4) continue;
      const tz = z - dz, tx = wx >> dz, ty = y >> dz;
      const blob = await Promise.race([getTileBlob(src, tz, tx, ty, 1, false, lowRam), new Promise<null>((r) => setTimeout(() => r(null), 4500))]);
      if (!blob) continue;
      const bmp = await decodeBlob(blob);
      try {
        if (!donorScratch) donorScratch = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(256, 256) : Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
        const g = donorScratch.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
        if (!g) continue;
        g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
        const span = bmp.width >> dz;
        g.clearRect(0, 0, 256, 256);
        g.drawImage(bmp, (wx - (tx << dz)) * span, (y - (ty << dz)) * span, span, span, 0, 0, 256, 256);
        const px = g.getImageData(0, 0, 256, 256).data;
        let sum = 0, sq = 0, clipped = 0;
        for (let i = 0; i < px.length; i += 16) { const l = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000; sum += l; sq += l * l; if (l < 4 || l > 251) clipped++; }
        const nS = px.length / 16, mean = sum / nS, sd = Math.sqrt(Math.max(0, sq / nS - mean * mean));
        if (sd < 6 || clipped > nS * 0.6 || mean < 12 || mean > 225) continue;
        return { data: new Uint8ClampedArray(px), source: src };
      } finally { closeImage(bmp); }
    }
    return null;
  } catch { return null; } finally { donorsInFlight--; }
}

function startTileLoad(source: ImagerySource, z: number, wx: number, y: number, key: string, prio: TilePriority, isSeries6LowRam = false): null {
  const cache = cacheFor(source);
  const entry: MemTile = { img: null, ready: false, lastUsed: performance.now() };
  cache.set(key, entry);
  const markFailed = () => {
    const cur = cache.get(key);
    if (cur !== entry || cur.ready) return;
    cur.failedAt = performance.now();
    if (!retryTimer && typeof window !== 'undefined' && navigator.onLine !== false) {
      retryTimer = window.setTimeout(() => { retryTimer = undefined; if (!document.hidden) tileRepaint?.(); }, TILE_RETRY_MS + 200);
    }
  };
  // Automatically persist rendered public-domain USGS tiles for offline reuse (bounded LRU; never persists Esri).
  const autoPersist = autoCachePublicRendered && prio <= 1 && mayPersistTile(source);
  void getTileBlob(source, z, wx, y, prio, autoPersist, isSeries6LowRam).then(async (blob) => {
    if (!blob) {
      // shed from the queue (never attempted) → forget the placeholder so it can be requested again
      if (prio === 2 && cache.get(key) === entry && performance.now() - entry.lastUsed > 1500) { evictTile(source, key); return; }
      markFailed();
      return;
    }
    try {
      let decoded: NonNullable<MemTile['img']> = await decodeBlob(blob);
      const cur = cache.get(key);
      if (cur === entry && decoded.width === 256 && decoded.height === 256) {
        if (source === 'WEATHER_RADAR') {
          // The radar layer must be transparent where there is no connected moderate echo. A 2D map
          // and a 3D map then see exactly the same filtered observation; neither paints weak green clutter.
          const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
          const g = canvas.getContext('2d', { willReadFrequently: true });
          if (!g) { closeImage(decoded); markFailed(); return; }
          try {
            g.drawImage(decoded, 0, 0, 256, 256);
            const frame = g.getImageData(0, 0, 256, 256);
            filterRadarPixels(frame.data, 256, 256, radarTileProvider(z, wx, y), z);
            g.putImageData(frame, 0, 0);
            closeImage(decoded); decoded = canvas;
          } catch { closeImage(decoded); markFailed(); return; }
        }
        // Cloud detection and in-painting: active for all visible tiles (prio <= 1) and prefetch within speed limit
        const allowCloudRepair = cloudRepairEnabled && (prio <= 1 || shouldRepairClouds(cloudRepairEnabled, prefetchMotionMps));
        let cloudFrac = 0;
        // z ≥ 8 (was 12): the horizon band of the 3D view is drawn from z9–z11 tiles, so clouds there turned the far
        // ground white. A visibly clouded tile first asks another imagery source for the same ground (donor composite).
        if (allowCloudRepair && z >= 8 && (isAerialImagerySource(source) || source === 'USGS_NAIP_PLUS' || source === 'EOX_S2')) {
          const n = 1 << z, lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n))) * 180) / Math.PI, lon = ((wx + 0.5) / n) * 360 - 180;
          const fixed = await repairCloudTileWithDonor(decoded as CanvasImageSource & { width: number; height: number }, lat, cachedRealElevation(lat, lon), isSeries6LowRam,
            () => fetchCloudDonor(source, z, wx, y, isSeries6LowRam));
          if (fixed && cache.get(key) === entry) {
            closeImage(decoded); decoded = fixed.canvas; cloudRepairedKeys.add(key);
            // A donor-repaired tile must not also be swapped wholesale for a backup tile (a mismatched patchwork).
            cloudFrac = fixed.donorUsed ? 0 : fixed.repaintedFraction;
          }
        }
        cur.cloudFrac = cloudFrac;
        cur.img = decoded;
        cur.ready = true;
        cur.failedAt = undefined;
        cur.lastUsed = performance.now();
        markTilesChanged();
      } else { closeImage(decoded); markFailed(); }
    } catch {
      markFailed();
    }
  });
  return null;
}

/**
 * Predictive prefetch (low priority): decode a tile the camera will need soon (e.g. the route ahead) so it is
 * already in memory when it scrolls into view. Never re-requests a tile that is cached, loading or recently failed.
 */
export function prefetchTile(source: ImagerySource, z: number, x: number, y: number, isSeries6LowRam: boolean): void {
  const max = 1 << z;
  if (z < 0 || z > IMAGERY_SOURCE_META[source].maxZoom || y < 0 || y >= max) return;
  const wx = ((x % max) + max) % max;
  const key = tileCacheKey(source, z, wx, y);
  const cache = cacheFor(source);
  if (cache.has(key)) return;
  const maxMem = sourceCap(source, isSeries6LowRam);
  if (cache.size >= maxMem) {
    // Preserve active downloads and recently viewed tiles. At Mach-class demo speeds,
    // recycle older decoded tiles sooner so look-ahead does not stall behind the camera.
    const now = performance.now();
    let oldestKey = '', oldestTs = Infinity;
    for (const [k, v] of cache) if ((v.ready || v.failedAt !== undefined) && v.lastUsed < oldestTs) { oldestTs = v.lastUsed; oldestKey = k; }
    if (!oldestKey || now - oldestTs < speculativeTileMinAgeMs(prefetchMotionMps)) return;
    evictTile(source, oldestKey);
  }
  if (typeof document !== 'undefined' && (document.hidden || navigator.onLine === false)) return;
  if (reserveImagerySlot(source,isSeries6LowRam,true)) startTileLoad(source, z, wx, y, key, 2, isSeries6LowRam);
}

/** Approximate decoded RAM used by in-memory raster tiles (256×256×4 bytes each). */
export function getImageryMemoryBytes(): number {
  let count = 0;
  for (const map of sourceCaches.values()) {
    for (const tile of map.values()) if (tile.ready) count++;
  }
  // Exact Tier-1 decoded RGBA bitmaps + Tier-2 warm compressed blobs + vision scratch cache
  return (count + 9*[...previewImages.values()].filter(v=>v.loaded).length) * 256 * 256 * 4 + warmBlobBytes + visionCache.size * 256 * 256 * 4;
}

// Reusable 256×256 scratch canvas for live visual parsers (zero network fetches; reads already-decoded tiles).
let visionCanvas: HTMLCanvasElement | null = null;
let visionCtx: CanvasRenderingContext2D | null = null;
const visionCache = new Map<string, { data: Uint8ClampedArray; width: number; height: number }>();

/**
 * Read raw 256×256 RGBA pixels from an already-decoded in-memory tile (no network I/O).
 * Returns null if the tile is not decoded or canvas readback is blocked.
 */
export function readDecodedTileRgba(
  source: ImagerySource,
  z: number,
  x: number,
  y: number
): { data: Uint8ClampedArray; width: number; height: number } | null {
  if (typeof document === 'undefined') return null;
  const max = 1 << z;
  if (z < 0 || y < 0 || y >= max) return null;
  const wx = ((x % max) + max) % max;
  const key = tileCacheKey(source, z, wx, y);
  const cached = visionCache.get(key);
  if (cached) {
    visionCache.delete(key);
    visionCache.set(key, cached);
    return cached;
  }
  const img = peekCachedTileImage(source, z, wx, y);
  if (!img) return null;
  try {
    if (!visionCanvas) {
      visionCanvas = document.createElement('canvas');
      visionCanvas.width = 256;
      visionCanvas.height = 256;
      visionCtx = visionCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (!visionCtx) return null;
    visionCtx.clearRect(0, 0, 256, 256);
    visionCtx.drawImage(img, 0, 0, 256, 256);
    const imgData = visionCtx.getImageData(0, 0, 256, 256);
    const out = { data: imgData.data, width: 256, height: 256 };
    visionCache.set(key, out);
    // Bound vision RGBA scratch cache to 8 tiles (~2 MB max) so live parsers never bloat RAM.
    while (visionCache.size > 8) visionCache.delete(visionCache.keys().next().value!);
    return out;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Ancestor fallback (Garmin/Google-style progressive imagery)
// ---------------------------------------------------------------------------

/** Memory-only lookup: never triggers a fetch. */
export function peekCachedTileImage(source: ImagerySource, z: number, x: number, y: number): CanvasImageSource | null {
  const max = 1 << z;
  if (z < 0 || y < 0 || y >= max) return null;
  const wx = ((x % max) + max) % max;
  const hit = cacheFor(source).get(tileCacheKey(source, z, wx, y));
  if (hit?.ready) { hit.lastUsed = performance.now(); return hit.img; }
  return null;
}

export interface TileDraw {
  img: CanvasImageSource;
  /** source sub-rectangle inside the 256×256 image */
  sx: number; sy: number; sw: number; sh: number;
  /** zoom levels below the requested one (0 = exact tile, >0 = upscaled ancestor) */
  overzoom: number;
  refined?: boolean;
  /** explicit raster source used when the requested aerial tile is unavailable */
  fallbackSource?: ImagerySource;
}

/** Pixel-exact USGS starter atlases. Geographic UV crop is invariant under any camera heading.
 * At most one near-field atlas plus the regional backdrop on small devices. */
const previewImages = new Map<string, { img: HTMLCanvasElement; loaded: boolean; controller: AbortController }>();
function releaseGoldenWindow(id: string) {
  const row = previewImages.get(id);
  if (!row) return;
  previewImages.delete(id);
  row.controller.abort();
  row.img.width = row.img.height = 0;
}
export function primeGoldenAerial(lat: number, lon: number, low: boolean) {
  if (typeof Image === 'undefined') return;
  if (lat < 39.60 || lat > 39.86 || lon < -105.31 || lon > -105.01) {
    for (const id of previewImages.keys()) releaseGoldenWindow(id);
    return;
  }
  const local = GOLDEN_ATLASES.filter(a => a.installed && lon >= a.bounds[0] && lon <= a.bounds[2] && lat >= a.bounds[1] && lat <= a.bounds[3]).sort((a, b) => b.z - a.z);
  const regional = GOLDEN_ATLASES.find(a => a.installed && a.id === 'region');
  // Keep a regional backdrop as well as the nearest fine window. Compact displays
  // never retain more than two 768² RGBA surfaces (4.5 MiB before canvas overhead).
  const keep = [...new Set([...local.slice(0, low ? 1 : 3), ...(regional ? [regional] : [])])];
  const ids = new Set(keep.map(a => a.id));
  for (const id of previewImages.keys()) if (!ids.has(id)) releaseGoldenWindow(id);
  for (const a of keep) {
    if (previewImages.has(a.id)) continue;
    const img = document.createElement('canvas'); img.width = img.height = 768;
    const controller = new AbortController(), row = { img, loaded: false, controller };
    const { signal } = controller;
    previewImages.set(a.id, row);
    void (async () => {
      const res = await fetch(a.url, { signal });
      if (!res.ok) throw Error('Missing demo imagery');
      const buf = await res.arrayBuffer();
      if (buf.byteLength !== a.bytes) throw Error('Wrong image window');
      if (globalThis.crypto?.subtle) {
        const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)), v => v.toString(16).padStart(2, '0')).join('');
        if (hash !== a.sha256) throw Error('Demo imagery checksum mismatch');
      }
      signal.throwIfAborted();
      const d = new DataView(buf), ctx = img.getContext('2d');
      if (!ctx || d.getUint32(0) !== 0x574e4a31) throw Error('Invalid image window');
      let pos = 4;
      for (let i = 0; i < 9; i++) {
        const n = d.getUint32(pos); pos += 4;
        if (!n || pos + n > buf.byteLength) throw Error('Invalid JPEG section');
        const tile = await decodeBlob(new Blob([buf.slice(pos, pos + n)], { type: 'image/jpeg' })); pos += n;
        try { signal.throwIfAborted(); ctx.drawImage(tile, (i % 3) * 256, Math.floor(i / 3) * 256); }
        finally { if ('close' in tile) tile.close(); }
      }
      if (pos !== buf.byteLength) throw Error('Trailing image data');
      row.loaded = true; markTilesChanged();
    })().catch(() => {
      if (!signal.aborted) setTimeout(() => { if (previewImages.get(a.id) === row) releaseGoldenWindow(a.id); }, 30_000);
    });
  }
}
function previewDraw(z:number,x:number,y:number,_low:boolean):TileDraw|null{
  // Finest containing atlas wins: iterating in catalog order let a coarse z12 region window
  // shadow the sharp z16 approach/destination windows where they overlap (blur + puzzle seams).
  // Beyond 32x stretch (an 8 px sliver) the crop is withheld so the live exact tile — or an
  // honest hole — is used instead of a smeared block beside sharp neighbours.
  const sorted=[...GOLDEN_ATLASES].sort((p,q)=>q.z-p.z);
  for(const a of sorted){const img=previewImages.get(a.id);if(!img?.loaded)continue;const n=2**(a.z-z),sx=(x*n-a.x0)*256,sy=(y*n-a.y0)*256,side=n*256;
    if(z-a.z>5||side<8)continue;
    if(sx>=-0.001&&sy>=-0.001&&sx+side<=a.n*256+0.001&&sy+side<=a.n*256+0.001)return{img:img.img,sx:Math.max(0,sx),sy:Math.max(0,sy),sw:side,sh:side,overzoom:Math.max(0,z-a.z)};
  }return null;
}
const MAX_OVERZOOM = 5;

/** Diagnostics: backup tiles asked for per source, and how many were refused for lack of a tile-budget slot. */
export const imageryBackupStats: { requested: Partial<Record<ImagerySource, number>>; refusedNoSlot: number } = { requested: {}, refusedNoSlot: 0 };
if (typeof window !== 'undefined') (window as unknown as { __watchnavImageryStats?: typeof imageryBackupStats }).__watchnavImageryStats = imageryBackupStats;
/** In-painting replaces clouds and white haze with the surrounding ground and continues mapped roads.
 * Active by default on visible tiles; user can toggle off in Settings. */
let cloudRepairEnabled = true;
export function shouldRepairClouds(enabled: boolean, speedMps: number): boolean {
  return enabled && Number.isFinite(speedMps) && speedMps < 85;
}
const cloudRepairedKeys = new Set<string>();
export function setCloudRepairEnabled(on: boolean): void {
  cloudRepairEnabled = on;
  try { localStorage.setItem('watchnav.cloud-repair.v1', on ? '1' : '0'); } catch { /* ignore */ }
  // Repaired tiles were built from the original bytes; dropping them makes the next decode honour the switch.
  for (const k of cloudRepairedKeys) { const src = k.split('/')[0] as ImagerySource; evictTile(src, k); }
  cloudRepairedKeys.clear();
  markTilesChanged();
}
export function isCloudRepairEnabled(): boolean { return cloudRepairEnabled; }
/** Test/diagnostic hook: number of in-memory tiles currently backed by a repaired canvas. */
export function cloudRepairedTileCount(): number { let n = 0; for (const k of cloudRepairedKeys) { const src = k.split('/')[0] as ImagerySource; if (cacheFor(src).get(k)?.ready) n++; } return n; }
if (typeof window !== 'undefined') (window as unknown as { __watchnavCloudRepair?: () => number }).__watchnavCloudRepair = cloudRepairedTileCount;
try { if (typeof localStorage !== 'undefined') cloudRepairEnabled = localStorage.getItem('watchnav.cloud-repair.v1') !== '0'; } catch { /* default on */ }
// ---- NASA HLS date resolution: per 1°×1° area, walk back from today in 1-day steps until a tile has pixels. ----
// ---- Planetary Computer mosaic registration: one POST per 2°×2° area, reused for 6 hours ----
const pcMosaics = new Map<string, { id: string | null; at: number; pending: boolean }>();
function pcAreaOf(z: number, x: number, y: number): { key: string; w: number; s: number; e: number; n: number } {
  const n2 = 1 << z, lon0 = (x / n2) * 360 - 180, lon1 = ((x + 1) / n2) * 360 - 180;
  const lat = (yy: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * yy) / n2))) * 180) / Math.PI;
  const la0 = lat(y + 1), la1 = lat(y);
  const kx = Math.floor(lon0 / 2), ky = Math.floor(la0 / 2);
  return { key: `${kx},${ky}`, w: kx * 2, s: ky * 2, e: kx * 2 + 2, n: ky * 2 + 2 + (lon1 < -999 ? 0 : 0) };
}
function pcMosaicFor(z: number, x: number, y: number): string | null {
  const a = pcAreaOf(z, x, y);
  const hit = pcMosaics.get(a.key);
  const fresh = hit && performance.now() - hit.at < 6 * 3600_000;
  if (hit?.id && fresh) return hit.id;
  if (hit?.pending || (typeof navigator !== 'undefined' && navigator.onLine === false)) return null;
  pcMosaics.set(a.key, { id: null, at: performance.now(), pending: true });
  const ring = [[a.w, a.s], [a.e, a.s], [a.e, a.n], [a.w, a.n], [a.w, a.s]];
  void fetch('https://planetarycomputer.microsoft.com/api/data/v1/mosaic/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(12000),
    body: JSON.stringify({ collections: ['sentinel-2-l2a'], 'filter-lang': 'cql2-json', filter: { op: 'and', args: [{ op: 's_intersects', args: [{ property: 'geometry' }, { type: 'Polygon', coordinates: [ring] }] }, { op: 'lt', args: [{ property: 'eo:cloud_cover' }, 20] }] }, sortby: [{ field: 'datetime', direction: 'desc' }] }),
  }).then((r) => (r.ok ? r.json() : null)).then((j: { searchid?: string } | null) => {
    pcMosaics.set(a.key, { id: j?.searchid ?? null, at: performance.now(), pending: false });
  }).catch(() => { pcMosaics.set(a.key, { id: null, at: performance.now(), pending: false }); });
  return null;
}
/** Planetary Computer areas registered this session (diagnostics). */
export function pcRegisteredAreas(): number { let n = 0; for (const v of pcMosaics.values()) if (v.id) n++; return n; }

const hlsState = new Map<string, { date: string; tried: number; resolved: boolean }>();
const HLS_MAX_TRIES = 16; // ~3 satellite cycles; beyond that the area is left to the coarser backups
function hlsAreaKey(z: number, x: number, y: number): string {
  const n = 1 << z, lon = Math.floor(((x + 0.5) / n) * 360 - 180), lat = Math.floor((Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n))) * 180) / Math.PI);
  return `${lat},${lon}`;
}
function isoDaysAgo(days: number): string { const d = new Date(Date.now() - days * 86_400_000); return d.toISOString().slice(0, 10); }
function hlsDateFor(z: number, x: number, y: number): string {
  const key = hlsAreaKey(z, x, y);
  let st = hlsState.get(key);
  if (!st) { st = { date: isoDaysAgo(2), tried: 0, resolved: false }; hlsState.set(key, st); }
  return st.tried >= HLS_MAX_TRIES && !st.resolved ? '' : st.date;
}
function hlsDateMiss(z: number, x: number, y: number): void {
  const st = hlsState.get(hlsAreaKey(z, x, y));
  if (!st || st.resolved) return;
  st.tried++;
  st.date = isoDaysAgo(2 + st.tried);
  // Drop the failed placeholder so the next frame re-requests with the new date instead of waiting for retry.
  const max = 1 << z, wx = ((x % max) + max) % max, k = tileCacheKey('NASA_HLS', z, wx, y);
  queueMicrotask(() => { if (cacheFor('NASA_HLS').get(k)?.ready !== true) evictTile('NASA_HLS', k); });
}
function hlsDateHit(z: number, x: number, y: number): void {
  const st = hlsState.get(hlsAreaKey(z, x, y));
  if (st) st.resolved = true;
}
/** Dates currently used per area (attribution/diagnostics). */
export function hlsResolvedDates(): string[] { return [...new Set([...hlsState.values()].filter((s) => s.resolved).map((s) => s.date))]; }
const backupUseAt = new Map<ImagerySource, number>();
/** Backup sources actually drawn in the last few seconds (for on-map attribution). */
export function activeBackupImagery(windowMs = 4000): ImagerySource[] {
  const now = performance.now(), out: ImagerySource[] = [];
  for (const [src, at] of backupUseAt) if (now - at < windowMs) out.push(src);
  return out;
}
/** USGS/USDA NAIP coverage: CONUS, Alaska, Hawaii. Elsewhere that service has no detailed aerials to offer. */
export function inUsAerialCoverage(lat: number, lon: number): boolean {
  if (lat >= 51 && lat <= 71.6 && lon >= -170 && lon <= -129.9) return true; // Alaska
  if (lat >= 18.8 && lat <= 22.4 && lon >= -160.5 && lon <= -154.6) return true; // Hawaii
  if (!(lat >= 24.3 && lat <= 49.5 && lon >= -125 && lon <= -66.5)) return false;
  // Cheap border rules so tiles are not requested for the populated parts of Canada and Mexico that fall inside
  // the rectangle. They are deliberately approximate; blank responses are rejected in fetchTileNet as the safety net.
  if (lon < -95.15 && lat > 49.0) return false;                                   // western Canada
  if (lon < -123.2 && lat > 48.3) return false;                                   // Vancouver Island
  if (lon > -82.4 && lon < -78.95 && lat > 42.25 + (lon + 82.4) * 0.2) return false;  // southern Ontario
  if (lon >= -78.95 && lon < -74.4 && lat > 43.6 + (lon + 78.95) * 0.27) return false; // eastern Ontario
  if (lon >= -74.7 && lon < -71.5 && lat > 45.02) return false;                   // southern Quebec
  if (lon < -114.7 && lat < 32.55) return false;                                  // Baja California
  if (lon >= -114.8 && lon < -111.07 && lat < 31.33 + (-111.07 - lon) * 0.31) return false; // Sonora (diagonal border)
  if (lon >= -111.07 && lon < -108.2 && lat < 31.33) return false;                // Sonora / Chihuahua
  if (lon >= -108.2 && lon < -106.5 && lat < 31.78) return false;                 // Chihuahua (New Mexico border)
  if (lon < -103 && lat < 28.9) return false;                                     // northern Mexico interior
  if (lon < -99.6 && lat < 28.2) return false;                                    // Coahuila / Nuevo León
  return true;
}
/** True when the last attempt to load this exact tile failed (provider down, blank, or offline). */
export function imageryTileFailed(source: ImagerySource, z: number, x: number, y: number): boolean { return backupTileFailed(source, z, ((x % (1 << z)) + (1 << z)) % (1 << z), y); }
function backupTileFailed(source: ImagerySource, z: number, x: number, y: number): boolean {
  return cacheFor(source).get(tileCacheKey(source, z, x, y))?.failedAt !== undefined;
}
/** Finest first. Each entry is an independent host/dataset, so one provider outage cannot blank the ground. */
export function backupAerialChain(source: ImagerySource, z: number, lat: number, lon: number): ImagerySource[] {
  const us = inUsAerialCoverage(lat, lon), chain: ImagerySource[] = [];
  if (us && z >= 17) chain.push('USGS_NAIP_PLUS', 'USDA_NAIP');
  if (us && source === 'ESRI_SAT') chain.push('USGS_IMAGERY');
  chain.push('MS_PC_S2', 'EOX_S2', 'NASA_HLS', 'NASA_LANDSAT', 'NASA_GIBS');
  return chain;
}
function backupAerialDraw(source: ImagerySource, z: number, wx: number, y: number, lowRam: boolean, ownOverzoom: number, forceRequest = false): TileDraw | null {
  const n = 1 << z;
  const lon = ((wx + 0.5) / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n))) * 180) / Math.PI;
  const online = typeof navigator === 'undefined' || navigator.onLine !== false;
  const primaryFailed = backupTileFailed(source, z, wx, y);
  let best: TileDraw | null = null, pending = 0;
  for (const b of backupAerialChain(source, z, lat, lon)) {
    const bz = Math.min(z, IMAGERY_SOURCE_META[b].maxZoom), shift = z - bz;
    // Beyond 64× stretch a backup texel is one flat colour: leave the ground to the haze instead.
    if (shift > 6 || shift >= ownOverzoom || (best && shift >= best.overzoom)) continue;
    let found = false;
    for (let d = 0; d <= 2 && bz - d >= 0; d++) {
      const total = shift + d;
      if (total > 6 || total >= ownOverzoom || (best && total >= best.overzoom)) break;
      const fx = wx >> total, fy = y >> total;
      const img = peekCachedTileImage(b, bz - d, fx, fy);
      if (!img) continue;
      const span = 256 / (1 << total);
      best = { img, sx: (wx - (fx << total)) * span, sy: (y - (fy << total)) * span, sw: span, sh: span, overzoom: total, fallbackSource: b };
      found = true;
      break;
    }
    if (found) continue;
    const fx = wx >> shift, fy = y >> shift;
    if (backupTileFailed(b, bz, fx, fy)) continue; // that host is failing: fall through to the next one
    // At most the two finest missing sources are requested per tile; coarser ones only if those fail.
    if (pending >= 2) continue;
    pending++;
    if (online && !primaryFailed && !forceRequest) {
      // Primary still loading: fetch the backup as a placeholder (priority 1, droppable) so a healthy but slow
      // primary is not competing with a second full set of visible-priority requests.
      prefetchTile(b, bz, fx, fy, lowRam);
      promoteRequest(tileCacheKey(b, bz, fx, fy), 1);
    } else {
      // Primary failed (or offline): the backup is what will be drawn, so request it like a visible tile. This
      // also lets it claim a slot in the small compact-profile tile budget, where speculative requests are
      // refused while the budget is full of failed primary tiles.
      getCachedTileImage(b, bz, fx, fy, lowRam);
    }
    imageryBackupStats.requested[b] = (imageryBackupStats.requested[b] ?? 0) + 1;
    if (!cacheFor(b).has(tileCacheKey(b, bz, fx, fy))) imageryBackupStats.refusedNoSlot++;
  }
  if (best?.fallbackSource) backupUseAt.set(best.fallbackSource, performance.now());
  return best;
}

/**
 * Exact tile if decoded, otherwise the nearest already-decoded ancestor (up to 5 levels), cropped to the
 * requested tile's footprint — real imagery at lower resolution instead of a hole while the sharp tile loads
 * or when only lower zooms were cached offline. The exact tile is always requested (IDB → network), and when no
 * ancestor is in memory the z−2 parent (1 tile covering 16 children) is requested as a cheap placeholder.
 * Nothing is synthesised: an area with no cached imagery at any level still returns null.
 */
export function getTileOrAncestor(
  source: ImagerySource,
  z: number,
  x: number,
  y: number,
  isSeries6LowRam: boolean,
   refine = false,
   upscaleNative = false,
   aerialBase = false
 ): TileDraw | null {
   if(source==='USGS_IMAGERY'){const preview=previewDraw(z,x,y,isSeries6LowRam);if(preview)return preview;}
   const mode: UpscaleMode = aerialBase && isAerialImagerySource(source) ? 'aerial720' : isAerialImagerySource(source) || isBackupAerialSource(source) ? 'sat' : source === 'OPENTOPOMAP' ? 'map' : 'topo';
  const max = 1 << z;
  if (y < 0 || y >= max) return null;
  const wx = ((x % max) + max) % max;
  if (source === 'WEATHER_RADAR') {
    // Deeper than the provider publishes (RainViewer z7, MRMS z9): crop the ceiling tile instead of a hole.
    const ceiling = radarMaxZoomForTile(z, wx, y);
    if (z > ceiling) {
      const shift = z - ceiling, fx = wx >> shift, fy = y >> shift;
      const base = getTileOrAncestor(source, ceiling, fx, fy, isSeries6LowRam);
      if (!base) return null;
      const span = base.sw / (1 << shift);
      return { ...base, sx: base.sx + (wx - (fx << shift)) * span, sy: base.sy + (y - (fy << shift)) * span, sw: span, sh: span, overzoom: base.overzoom + shift };
    }
  }
  const exact = getCachedTileImage(source, z, wx, y, isSeries6LowRam);
  if (!exact && source === 'WEATHER_RADAR') {
    // Same tile from the previous frame while the newer frame decodes: an in-place swap, never a blank flash.
    const previous = previousRadarTile(z, wx, y);
    if (previous) return { img: previous, sx: 0, sy: 0, sw: 256, sh: 256, overzoom: 0 };
  }
  if (exact) {
    // A mostly-cloudy primary tile: prefer a real clear backup (NAIP/EOX chain) when one is decoded,
    // and request it at visible priority. Until it arrives the in-painted primary stays on screen.
    const entry = cacheFor(source).get(tileCacheKey(source, z, wx, y));
    if ((source === 'ESRI_SAT' || source === 'USGS_IMAGERY') && z >= 14 && (entry?.cloudFrac ?? 0) >= 0.3) {
      const alt = backupAerialDraw(source, z, wx, y, isSeries6LowRam, 5, true);
      if (alt) return alt;
    }
    if (refine && upscaleNative && !isSeries6LowRam && source !== 'WEATHER_RADAR') {
      const hi = getRefinedRaster(`${source}/${z}/${wx}/${y}@2x`, exact, 0, 0, markTilesChanged, { sw: 256, sh: 256, mode, lowRam: false });
      if (hi) return { img: hi, sx: 0, sy: 0, sw: 512, sh: 512, overzoom: 0, refined: true };
    }
    return { img: exact, sx: 0, sy: 0, sw: 256, sh: 256, overzoom: 0 };
  }
  if (source === 'ESRI_SAT' && z >= 18) prefetchTile(source, z - 1, wx >> 1, y >> 1, isSeries6LowRam);
  // Keep one coarse radar anchor tile (z=4) warm so rapid zoom transitions from continental to street never blank.
  if (source === 'WEATHER_RADAR' && z >= 5) {
    const az = 4, sh = z - az;
    if (!peekCachedTileImage(source, az, wx >> sh, y >> sh)) prefetchTile(source, az, wx >> sh, y >> sh, isSeries6LowRam);
  }
  let own: TileDraw | null = null;
  const maxDepth = source === 'WEATHER_RADAR' ? 8 : MAX_OVERZOOM;
  for (let d = 1; d <= maxDepth && z - d >= 0; d++) {
    const px = wx >> d, py = y >> d;
    const img = peekCachedTileImage(source, z - d, px, py) ?? (source === 'WEATHER_RADAR' ? previousRadarTile(z - d, px, py) : null);
    if (!img) continue;
    const span = 256 / (1 << d);
    const sx = (wx - (px << d)) * span, sy = (y - (py << d)) * span;
    if (refine && d === 1 && source !== 'WEATHER_RADAR') {
      const enhanced = getRefinedRaster(`${source}/${z}/${wx}/${y}`, img, sx, sy, markTilesChanged, { sw: 128, sh: 128, mode, lowRam: isSeries6LowRam });
      if (enhanced) return { img: enhanced, sx: 0, sy: 0, sw: 256, sh: 256, overzoom: d, refined: true };
    }
    own = { img, sx, sy, sw: span, sh: span, overzoom: d };
    break;
  }
  // Use a verified local aerial before racing more providers. The requested tile
  // still loads and replaces this fallback, which never inherits Esri attribution.
  if (source === 'ESRI_SAT') {
    const local = previewDraw(z, wx, y, isSeries6LowRam);
    if (local && (!own || local.overzoom < own.overzoom)) {
      backupUseAt.set('USGS_IMAGERY', performance.now());
      return { ...local, fallbackSource:'USGS_IMAGERY' };
    }
  }
  // Dual-load backup: only switch to alternative aerial providers when the primary tile actually failed
  // or the device is offline. Racing 4 different-season/different-year providers against a healthy
  // loading Esri tile steals network slots and creates a permanent mismatched-puzzle patchwork.
  const primaryOfflineOrFailed = (typeof navigator !== 'undefined' && navigator.onLine === false) || backupTileFailed(source, z, wx, y);
  if ((source === 'ESRI_SAT' || source === 'USGS_IMAGERY') && primaryOfflineOrFailed && (!own || own.overzoom >= 2)) {
    const alt = backupAerialDraw(source, z, wx, y, isSeries6LowRam, own ? own.overzoom : 99);
    if (alt) return alt;
  }
  if (own) return own;
  // Request coarse parents at low priority so rapid pans / speed changes never lose base coverage.
  if (z >= 1 && refine) prefetchTile(source, z - 1, wx >> 1, y >> 1, isSeries6LowRam);
  if (z >= 2 && source !== 'WEATHER_RADAR') getCachedTileImage(source, z - 2, wx >> 2, y >> 2, isSeries6LowRam);
  if (source === 'WEATHER_RADAR' && z > 3) prefetchTile(source, Math.max(3, z - 2), wx >> Math.min(2, z - 3), y >> Math.min(2, z - 3), isSeries6LowRam);
  // Honest cached-only fallback chain for aerials: Esri -> cached public-domain USGS aerial -> cached USGS topo.
  // No other source is substituted, and the returned TileDraw names its actual source.
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const fallbackSource: ImagerySource | null = source === 'ESRI_SAT' ? 'USGS_IMAGERY' : source === 'USGS_IMAGERY' ? 'USGS_TOPO' : null;
    if (fallbackSource) {
      const fallbackZ = Math.min(z, IMAGERY_SOURCE_META[fallbackSource].maxZoom);
      const shift = z - fallbackZ, factor = 1 << shift;
      const fx = wx >> shift, fy = y >> shift;
      const base = getTileOrAncestor(fallbackSource, fallbackZ, fx, fy, isSeries6LowRam, false, false);
      if (base) {
        const span = base.sw / factor;
        const sx = base.sx + (wx - (fx << shift)) * span;
        const sy = base.sy + (y - (fy << shift)) * span;
        return { ...base, sx, sy, sw: span, sh: span, overzoom: base.overzoom + shift, fallbackSource };
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Pixel sampling (for 3D building shading) — reads a downsampled 48x48 grid per tile
// ---------------------------------------------------------------------------
let sampleCanvas: HTMLCanvasElement | null = null;
let sampleCtx: CanvasRenderingContext2D | null = null;
function sampleGridFor(source: ImagerySource, z: number, x: number, y: number): Uint8ClampedArray | null {
  const max = 1 << z;
  const wx = ((x % max) + max) % max;
  if (y < 0 || y >= max) return null;
  let key = tileCacheKey(source, z, wx, y);
  let mem = cacheFor(source).get(key);
  if ((!mem?.ready || !mem.img) && source === 'WEATHER_RADAR') {
    // 3D drape and FX sampling keep the previous frame (under its own key) until the newer tile decodes.
    const epoch = radarTileEpoch(z, wx, y, true);
    const previousKey = epoch ? `WEATHER_RADAR@${epoch}/${z}/${wx}/${y}` : '';
    const previous = previousKey ? cacheFor(source).get(previousKey) : undefined;
    if (previous?.ready && previous.img) { key = previousKey; mem = previous; }
  }
  const cached = pixelCache.get(key);
  if (cached) return cached;
  if (!mem?.ready || !mem.img) return null;
  try {
    if (!sampleCanvas) {
      sampleCanvas = document.createElement('canvas');
      sampleCanvas.width = 48;
      sampleCanvas.height = 48;
      sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (!sampleCtx) return null;
    // The scratch canvas is shared: a mostly transparent radar tile drawn over the previous tile's
    // pixels kept that tile's colours (ghost echoes that blinked as tiles alternated). Clear first.
    // Radar is sampled nearest-neighbour so palette colours stay exact instead of blending bands.
    sampleCtx.clearRect(0, 0, 48, 48);
    sampleCtx.imageSmoothingEnabled = source !== 'WEATHER_RADAR';
    sampleCtx.drawImage(mem.img as CanvasImageSource, 0, 0, 48, 48);
    const data = sampleCtx.getImageData(0, 0, 48, 48).data;
    pixelCache.set(key, data);
    if (pixelCache.size > pixelSampleCacheCap(false)) {
      const first = pixelCache.keys().next().value;
      if (first) pixelCache.delete(first);
    }
    return data;
  } catch {
    return null;
  }
}

/** Average imagery color at a ground point, probing decoded zooms so 3D buildings get consistent shading. */
/** Memory keys. A radar key carries its own provider's frame time, so stale frames are never redrawn as current
 *  and an update from one provider does not blank the other provider's tiles. */
function tileCacheKey(source: ImagerySource, z: number, wx: number, y: number): string {
  return source === 'WEATHER_RADAR' ? `${source}@${radarTileEpoch(z, wx, y) ?? 'none'}/${z}/${wx}/${y}` : `${source}/${z}/${wx}/${y}`;
}
/** RGBA from the decoded 48×48 sample grid of the first cached tile among `zooms` (no network). */
export function sampleImageryRgbaAt(source: ImagerySource, lat: number, lon: number, zooms: number[]): [number, number, number, number] | null {
  const sinLat = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
  const mercUnitY = 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
  for (const zz of zooms) {
    const max = 1 << zz, gx = ((lon + 180) / 360) * max, gy = mercUnitY * max, tx = Math.floor(gx), ty = Math.floor(gy);
    const grid = sampleGridFor(source, zz, tx, ty);
    if (!grid) continue;
    const i = (Math.min(47, Math.max(0, Math.floor((gy - ty) * 48))) * 48 + Math.min(47, Math.max(0, Math.floor((gx - tx) * 48)))) * 4;
    return [grid[i], grid[i + 1], grid[i + 2], grid[i + 3]];
  }
  return null;
}

export function sampleImageryAt(source: ImagerySource, lat: number, lon: number, z = 16): [number, number, number] | null {
  const sinLat = Math.sin((lat * Math.PI) / 180);
  const mercUnitY = 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
  const zooms = z === 17 ? [17, 16, 15, 14] : z === 15 ? [17, 16, 15, 14] : [z, 17, 16, 15, 14];
  for (const zz of zooms) {
    const max = 1 << zz;
    const gx = ((lon + 180) / 360) * max;
    const gy = mercUnitY * max;
    const tx = Math.floor(gx);
    const ty = Math.floor(gy);
    const grid = sampleGridFor(source, zz, tx, ty);
    if (!grid) continue;
    const px = Math.min(47, Math.max(0, Math.floor((gx - tx) * 48)));
    const py = Math.min(47, Math.max(0, Math.floor((gy - ty) * 48)));
    const i = (py * 48 + px) * 4;
    return [grid[i], grid[i + 1], grid[i + 2]];
  }
  return null;
}

// ---------------------------------------------------------------------------
// Region packs: bounded, resumable, honest topo/satellite downloads
// ---------------------------------------------------------------------------

/** Watch-safe budget for one region pack (Series 6) / Ultra. Tiles are ~40–90 KB each. */
export const REGION_PACK_TILE_BUDGET = { series6: 160, ultra: 320 } as const;
/** Estimated bytes per tile for the pre-download size estimate (Esri ≈ 60 KB, USGS raster ≈ 90 KB). */
export const REGION_PACK_BYTES_PER_TILE: Partial<Record<ImagerySource, number>> = { ESRI_SAT: 60_000, USGS_IMAGERY: 75_000, USGS_3DEP: 90_000, USGS_TOPO: 80_000, USGS_RELIEF: 35_000, OPENTOPOMAP: 45_000 };

export interface RegionPackPlan {
  source: ImagerySource;
  z: number;
  tiles: number;
  /** estimated download size */
  estBytes: number;
  /** true when the requested area was clamped to fit the budget (the plan covers a smaller area than asked) */
  clamped: boolean;
  latN: number; latS: number; lonW: number; lonE: number;
}

/**
 * Plan a region pack around a centre. Zoom follows the same rule as prefetchTilesAround; the tile count is
 * capped at the device budget and the covered area is clamped to the budget (reported, never silent).
 */
export function planRegionPack(
  source: ImagerySource,
  centerLat: number,
  centerLon: number,
  halfSpanDeg: number,
  isSeries6LowRam: boolean
): RegionPackPlan {
  const z = source === 'USGS_TOPO' || source === 'USGS_3DEP' || source === 'USGS_IMAGERY'
    ? Math.min(IMAGERY_SOURCE_META[source].maxZoom, 11 + Math.round(Math.log2(1 / Math.max(0.004, halfSpanDeg))))
    : Math.min(IMAGERY_SOURCE_META[source].maxZoom, 12 + Math.round(Math.log2(1 / Math.max(0.004, halfSpanDeg))));
  const max = 1 << z;
  const budget = isSeries6LowRam ? REGION_PACK_TILE_BUDGET.series6 : REGION_PACK_TILE_BUDGET.ultra;
  const cos = Math.max(0.25, Math.cos((centerLat * Math.PI) / 180));
  const dLon = halfSpanDeg / cos;
  const latN = Math.min(85, centerLat + halfSpanDeg);
  const latS = Math.max(-85, centerLat - halfSpanDeg);
  const lonW = centerLon - dLon, lonE = centerLon + dLon;
  const gx0 = Math.floor(((lonW + 180) / 360) * max), gx1 = Math.floor(((lonE + 180) / 360) * max);
  const myToTile = (lat: number) => { const s = Math.sin((lat * Math.PI) / 180); return Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * max); };
  const ty0 = myToTile(latN), ty1 = myToTile(latS);
  const cols = gx1 - gx0 + 1, rows = ty1 - ty0 + 1;
  const total = cols * rows;
  const clamped = total > budget;
  const tiles = Math.min(total, budget);
  const estBytes = tiles * (REGION_PACK_BYTES_PER_TILE[source] ?? 70_000);
  return { source, z, tiles, estBytes, clamped, latN, latS, lonW, lonE };
}

/**
 * Download a planned region pack. Resumable: tiles already in IndexedDB are skipped (getTileBlob reads the
 * cache first), so a retry after interruption only fetches what is missing. Polite pacing per source policy.
 */
export async function downloadRegionPack(
  plan: RegionPackPlan,
  onProgress?: (p: PrefetchProgress) => void,
  signal?: AbortSignal,
  lowRam = false
): Promise<PrefetchProgress> {
  // Explicit offline packs require public-domain/redistributable source rights; Esri is view-only here.
  if (!mayPersistTile(plan.source)) return { total: plan.tiles, done: 0, failed: plan.tiles };
  const max = 1 << plan.z;
  const myToTile = (lat: number) => { const s = Math.sin((lat * Math.PI) / 180); return Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * max); };
  const gx0 = Math.floor(((plan.lonW + 180) / 360) * max), gx1 = Math.floor(((plan.lonE + 180) / 360) * max);
  const ty0 = myToTile(plan.latN), ty1 = myToTile(plan.latS);
  const result: PrefetchProgress = { total: plan.tiles, done: 0, failed: 0 };
  let fetched = 0;
  for (let ty = ty0; ty <= ty1 && fetched < plan.tiles; ty++) {
    for (let tx = gx0; tx <= gx1 && fetched < plan.tiles; tx++) {
      if (signal?.aborted) return result;
      const blob = await getTileBlob(plan.source, plan.z, tx, ty, 1, true, lowRam);
      if (blob) result.done++; else result.failed++;
      fetched++;
      onProgress?.({ ...result });
      await new Promise((r) => setTimeout(r, plan.source === 'USGS_3DEP' ? 180 : 120));
    }
  }
  result.total = result.done + result.failed;
  return result;
}

// ---------------------------------------------------------------------------
// Prefetch a bounding box (used by "Download satellite / topo" buttons)
// ---------------------------------------------------------------------------
export interface PrefetchProgress {
  total: number;
  done: number;
  failed: number;
}

export async function prefetchTilesAround(
  source: ImagerySource,
  centerLat: number,
  centerLon: number,
  halfSpanDeg: number,
  isSeries6LowRam: boolean,
  onProgress?: (p: PrefetchProgress) => void
): Promise<PrefetchProgress> {
  // Explicit public-domain USGS aerial/topo downloads only; Esri remains online view-only.
  if (!mayPersistTile(source)) return { total: 0, done: 0, failed: 0 };
  const z = Math.min(IMAGERY_SOURCE_META[source].maxZoom, 11 + Math.round(Math.log2(1 / Math.max(0.004, halfSpanDeg))));
  const max = 1 << z;
  const cos = Math.max(0.25, Math.cos((centerLat * Math.PI) / 180));
  const dLon = halfSpanDeg / cos;
  const latN = Math.min(85, centerLat + halfSpanDeg);
  const latS = Math.max(-85, centerLat - halfSpanDeg);
  const gx0 = Math.floor(((centerLon - dLon + 180) / 360) * max);
  const gx1 = Math.floor(((centerLon + dLon + 180) / 360) * max);
  const myToTile = (lat: number) => {
    const s = Math.sin((lat * Math.PI) / 180);
    return Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * max);
  };
  const ty0 = myToTile(latN);
  const ty1 = myToTile(latS);
  let total = (gx1 - gx0 + 1) * (ty1 - ty0 + 1);
  const cap = isSeries6LowRam ? 90 : 160;
  const result: PrefetchProgress = { total, done: 0, failed: 0 };
  if (total > cap) {
    // Too large for one pass — clamp the region instead of hammering the CDN.
    total = cap;
  }
  let fetched = 0;
  for (let ty = ty0; ty <= ty1 && fetched < cap; ty++) {
    for (let tx = gx0; tx <= gx1 && fetched < cap; tx++) {
      const blob = await getTileBlob(source, z, tx, ty, 1, true, isSeries6LowRam);
      if (blob) result.done++;
      else result.failed++;
      fetched++;
      onProgress?.({ ...result });
      await new Promise((r) => setTimeout(r, source === 'USGS_3DEP' ? 180 : 120)); // keep public raster services polite
    }
  }
  result.total = result.done + result.failed;
  return result;
}
