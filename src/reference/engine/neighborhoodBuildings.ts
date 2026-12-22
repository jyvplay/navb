import { buildingCellCap, buildingSceneByteCap, getMemoryBudgetProfile } from './memoryGovernor';
import { osmBuildingDimensions, type BuildingFootprint } from './buildingGeometry';
import { decodeFootprintRows } from './buildingCodec';

export const BUILDING_CACHE = 'watchnav-footprints-v2';

export type Neighborhood = {
  id: string;
  city: string;
  state: string;
  abbr: string;
  scope: 'neighborhood';
  center: [number, number];
  bounds: [number, number, number, number];
  ways: number;
  nodes: number;
  edges: number;
  addrCount?: number;
  buildings: number;
  file: string;
  bytes: number;
  sha256: string;
  addrFile?: string;
  addrBytes?: number;
  addrSha256?: string;
  sceneFile: string;
  sceneBytes: number;
  sceneSha256: string;
  fetchedAt: string;
};

const GRID_DEG = 0.01; // ~1.11 km × 0.85 km cells


let catalog: Promise<Neighborhood[]> | null = null;
const residentCells = new Map<string, { footprints: BuildingFootprint[]; centerLat: number; centerLon: number; source: string; fetchedAt: string | null }>();
const inflightCells = new Map<string, Promise<void>>();
const failedCells = new Map<string, number>();

let activeFetches = 0;
const fetchWaiters: Array<() => void> = [];
async function footprintSlot(signal?: AbortSignal): Promise<() => void> {
  signal?.throwIfAborted();
  if(activeFetches>=3) await new Promise<void>((resolve,reject)=>{
    if(fetchWaiters.length>=24){reject(new Error('Footprint queue full'));return;}
    const abort=()=>{const i=fetchWaiters.indexOf(start);if(i>=0)fetchWaiters.splice(i,1);reject(new DOMException('Aborted','AbortError'));};
    const start=()=>{signal?.removeEventListener('abort',abort);if(signal?.aborted){reject(new DOMException('Aborted','AbortError'));return;}activeFetches++;resolve();};
    fetchWaiters.push(start);signal?.addEventListener('abort',abort,{once:true});
  }); else activeFetches++;
  return ()=>{activeFetches--;while(activeFetches<3&&fetchWaiters.length)fetchWaiters.shift()!();};
}

export function neighborhoods(): Promise<Neighborhood[]> {
  if (!catalog) {
    catalog = fetch('/neighborhoods.json')
      .then((r) => {
        if (!r.ok) throw new Error('Catalog unavailable');
        return r.json() as Promise<Neighborhood[]>;
      })
      .catch((e) => {
        catalog = null;
        throw e;
      });
  }
  return catalog;
}

export function cellAt(lat: number, lon: number, step = GRID_DEG): string {
  const maxX = Math.round(360 / step) - 1;
  const maxY = Math.round(180 / step) - 1;
  return `${Math.min(maxX, Math.max(0, Math.floor((lon + 180) / step)))},${Math.min(maxY, Math.max(0, Math.floor((lat + 90) / step)))}`;
}

/** Up to 6 prioritized 0.01° cells covering the camera AND the forward 3D/2D view cone (scales with zoomScale). */
export function visibleBuildingCells(
  lat: number,
  lon: number,
  headingDeg = 0,
  forwardCone = true,
  zoomScale = 1,
  lowRam = false
): Array<{ key: string; cLat: number; cLon: number }> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return [];
  const seen = new Set<string>();
  const out: Array<{ key: string; cLat: number; cLon: number }> = [];
  const addAt = (la: number, lo: number) => {
    const k = cellAt(la, lo, GRID_DEG);
    if (seen.has(k)) return;
    seen.add(k);
    const [x, y] = k.split(',').map(Number);
    out.push({ key: k, cLat: -90 + (y + 0.5) * GRID_DEG, cLon: -180 + (x + 0.5) * GRID_DEG });
  };
  addAt(lat, lon);
  const cos = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  if (forwardCone) {
    const rad = (headingDeg * Math.PI) / 180;
    for (const ang of [0, -0.58, 0.58]) {
      addAt(lat + Math.cos(rad + ang) * 0.0052, lon + (Math.sin(rad + ang) * 0.0052) / cos);
    }
    if (zoomScale > 1.35) {
      const farDeg = Math.min(0.018, 0.009 * zoomScale * 0.55);
      for (const ang of [0, -0.42, 0.42]) {
        addAt(lat + Math.cos(rad + ang) * farDeg, lon + (Math.sin(rad + ang) * farDeg) / cos);
      }
    }
  } else {
    const step = zoomScale > 1.5 ? 0.0095 : 0.0052;
    addAt(lat + step, lon);
    addAt(lat - step, lon);
    addAt(lat, lon + step / cos);
    addAt(lat, lon - step / cos);
  }
  // Complete forward fan instead of six isolated points. Prioritise near cells;
  // larger profiles retain more real cells, not synthetic residences at unobserved locations.
  if (forwardCone) {
    const profile = getMemoryBudgetProfile(lowRam);
    const max = profile === 'S6_24M' ? 6 : profile === 'ULTRA_512M' ? 32 : 16;
    const rad = headingDeg * Math.PI / 180;
    const far = Math.min(0.075, Math.max(0.025, 0.013 * zoomScale));
    for (let d = 0.01; d <= far; d += 0.008) for (const a of [0, -0.24, 0.24, -0.48, 0.48]) {
      addAt(lat + Math.cos(rad + a) * d, lon + Math.sin(rad + a) * d / cos);
    }
    return out.slice(0, max);
  }
  return out.slice(0, 9);
}

export function decodeFootprints(bytes: Uint8Array): BuildingFootprint[] {
  const rows = decodeFootprintRows(bytes);
  return rows.map(([id, t, ints]) => {
    const points = ints.map((n) => n / 1e7);
    let w = 180, s = 90, e = -180, n = -90;
    for (let i = 0; i < points.length; i += 2) {
      s = Math.min(s, points[i]);
      n = Math.max(n, points[i]);
      w = Math.min(w, points[i + 1]);
      e = Math.max(e, points[i + 1]);
    }
    return { id, points, bbox: [w, s, e, n], ...osmBuildingDimensions(t), isPart: Boolean(t['building:part']) };
  });
}

function rememberCell(key: string, entry: { footprints: BuildingFootprint[]; centerLat: number; centerLon: number; source: string; fetchedAt: string | null }, lowRam: boolean) {
  residentCells.delete(key);
  residentCells.set(key, entry);
  while (residentCells.size > buildingCellCap(lowRam) || residentBuildingBytes() > buildingSceneByteCap(lowRam)) {
    const oldest = residentCells.keys().next().value;
    if (oldest) residentCells.delete(oldest);
    else break;
  }
}

export function residentBuildingBytes(): number {
  let bytes = 0;
  for (const c of residentCells.values()) for (const f of c.footprints) bytes += f.points.length * 8 + 192;
  return bytes;
}
export function residentBuildingStats() { return { cells: residentCells.size, estimatedBytes: residentBuildingBytes(), pending: inflightCells.size }; }

/** Synchronously gather all decoded structures from resident cells near `(lat, lon)`. */
export function getResidentStructuresNear(
  lat: number,
  lon: number,
  radiusDeg = 0.026
): { footprints: BuildingFootprint[]; sources: string[] } {
  const out: BuildingFootprint[] = [];
  const seen = new Set<number>();
  const srcs = new Set<string>();
  const cos = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const rLat = Math.max(0.018, radiusDeg);
  const rLon = rLat * 1.25;
  for (const cell of residentCells.values()) {
    if (Math.abs(cell.centerLat - lat) > rLat || Math.abs(cell.centerLon - lon) * cos > rLon) continue;
    srcs.add(cell.source);
    for (const fp of cell.footprints) {
      if (seen.has(fp.id)) continue;
      seen.add(fp.id);
      out.push(fp);
    }
  }
  return { footprints: out, sources: [...srcs] };
}

async function fetchSingleSource(
  storeKey: string,
  url: string,
  expectedSha: string | undefined,
  cLat: number,
  cLon: number,
  isBundledArea: boolean,
  fetchedAtHint: string | undefined,
  signal?: AbortSignal,
  lowRam = false
): Promise<void> {
  if (residentCells.has(storeKey)) return;
  const retryAfter = failedCells.get(storeKey) ?? 0;
  if (Date.now() < retryAfter) return;
  const active = inflightCells.get(storeKey);
  if (active) return active;

  const job = (async () => {
    try {
      const cache = typeof caches !== 'undefined' ? await caches.open(BUILDING_CACHE).catch(() => null) : null;
      // Explicit user-saved cells are durable separate receipts. Prefer them over
      // the small automatically-evicted viewed-cell LRU, including after restart.
      const pinned = !isBundledArea && typeof caches !== 'undefined'
        ? await (await caches.open('watchnav-explicit-maps-v1')).match(url).catch(() => undefined)
        : undefined;
      const stored = pinned ?? await cache?.match(url);
      const fresh =
        stored &&
        ((typeof navigator !== 'undefined' && !navigator.onLine) ||
          Date.now() - Date.parse(stored.headers.get('X-Fetched-At') || '') < 7 * 86_400_000);
      let r = fresh ? stored : undefined;
      let cached = Boolean(r);
      if (!r) {
        try {
          const release=await footprintSlot(signal);
          try {
            // A view change cancels queued requests, not a useful transfer already in flight.
            // Complete that bounded cell into the resident/cache LRU for the next view.
            const res=await fetch(url,{signal:AbortSignal.timeout(30000)});
            if(!res.ok)throw new Error(`HTTP ${res.status}`);
            const body=await res.arrayBuffer();
            if(body.byteLength>2500000)throw new Error('Footprint tile outside budget');
            r=new Response(body,{status:res.status,headers:res.headers});
          } finally {release();}
        } catch (e) {
          if (!stored || signal?.aborted) throw e;
          r = stored;
          cached = true;
        }
      }
      const bytes = new Uint8Array(await r.arrayBuffer());
      if (bytes.byteLength > 2_500_000) throw new Error('Footprint tile outside budget');
      const expected = expectedSha ?? r.headers.get('X-WatchNav-SHA256');
      if (crypto?.subtle && expected) {
        const sum = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (v) => v.toString(16).padStart(2, '0')).join('');
        if (sum !== expected) throw new Error('Bad footprint checksum');
        if (!cached && cache && !isBundledArea) {
          await cache
            .put(
              url,
              new Response(bytes, {
                headers: {
                  'X-WatchNav-SHA256': sum,
                  'X-Fetched-At': r.headers.get('X-Fetched-At') || new Date().toISOString(),
                  'X-Source': r.headers.get('X-Source') || 'OpenStreetMap',
                  'X-Result-Limited': r.headers.get('X-Result-Limited') || 'false',
                  'X-Feature-Count': r.headers.get('X-Feature-Count') || '0',
                  'Content-Length': String(bytes.length),
                },
              })
            )
            .catch(() => undefined);
          const keys = await cache.keys();
          for (const k of keys.slice(0, Math.max(0, keys.length - buildingCellCap(lowRam)))) await cache.delete(k);
        }
      }
      const footprints = decodeFootprints(bytes);
      failedCells.delete(storeKey);
      rememberCell(storeKey, {
        footprints,
        centerLat: cLat,
        centerLon: cLon,
        source: isBundledArea ? 'Bundled OSM excerpt' : `${cached ? 'Cached' : 'Streamed'} ${r.headers.get('X-Source') || 'OSM'}${r.headers.get('X-Result-Limited') === 'true' ? ' (partial)' : ''}`,
        fetchedAt: fetchedAtHint ?? r.headers.get('X-Fetched-At'),
      }, lowRam);
    } catch {
      if (!signal?.aborted) failedCells.set(storeKey, Date.now() + 4500);
      throw new Error('Footprint fetch failed');
    } finally {
      inflightCells.delete(storeKey);
    }
  })();

  inflightCells.set(storeKey, job);
  return job;
}

/**
 * Loads mapped 3D footprints around a coordinate when sources are available.
 * Bundled neighborhoods work offline only after saving them; other 0.01° cells are fetched online and may be partial.
 * Explicitly saved cells survive the transient LRU, subject to browser storage eviction.
 */
export async function loadNeighborhoodBuildings(
  lat: number,
  lon: number,
  signal: AbortSignal,
  headingDeg = 0,
  forwardCone = true,
  onPartialUpdate?: (footprints: BuildingFootprint[], label: string) => void,
  zoomScale = 1,
  lowRam = false
) {
  const c = await neighborhoods().catch(() => []);
  const matchingAreas = c.filter(
    (r) => lon >= r.bounds[0] - 0.008 && lat >= r.bounds[1] - 0.008 && lon <= r.bounds[2] + 0.008 && lat <= r.bounds[3] + 0.008
  );

  // 1) Load any intersecting bundled neighborhood scenes first
  for (const area of matchingAreas) {
    const key = `area:${area.id}`;
    await fetchSingleSource(
      key,
      `/scenes/${area.sceneFile}?sha256=${area.sceneSha256}`,
      area.sceneSha256,
      area.center[0],
      area.center[1],
      true,
      area.fetchedAt,
      signal,
      lowRam
    ).catch(() => undefined);
  }

  // 2) Also load visible 0.01° cells unless `(lat, lon)` sits squarely inside a bundled neighborhood's core
  const insideBundledCore = false; // A ~1 km² downtown never covers the full forward view; keep loading surrounding real cells.
  const radiusDeg = Math.max(0.035, Math.min(0.085, 0.02 * zoomScale));
  if (!insideBundledCore) {
    const cells = visibleBuildingCells(lat, lon, headingDeg, forwardCone, zoomScale, lowRam);
    // Bounded queue: centre/near footprints appear first; no 32-request burst on a watch.
    for (let start = 0; start < cells.length && !signal.aborted; start += 3) await Promise.allSettled(
      cells.slice(start, start + 3).map(async (cell) => {
        await fetchSingleSource(
          `cell10:${cell.key}`,
          `/api/footprints?grid=10&cell=${cell.key}`,
          undefined,
          cell.cLat,
          cell.cLon,
          false,
          undefined,
          signal,
          lowRam
        );
        if (!signal.aborted && onPartialUpdate) {
          const cur = getResidentStructuresNear(lat, lon, radiusDeg);
          onPartialUpdate(cur.footprints, cur.sources.join(' + ') || 'OSM');
        }
      })
    );
  }

  const merged = getResidentStructuresNear(lat, lon, radiusDeg);
  return {
    footprints: merged.footprints,
    source: merged.sources.join(' · ') || 'OSM',
    fetchedAt: new Date().toISOString(),
  };
}
