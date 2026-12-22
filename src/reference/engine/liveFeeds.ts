import { RoadCamera, TrafficIncident } from '../types/navigation';
import { loadOfflineRecord, saveOfflineRecord } from './imgGpxParser';

const TRAFFIC_CACHE_KEY = 'live_traffic_cache_v1';
const CAM_CACHE_KEY = 'live_cameras_cache_v1';

// ---------------------------------------------------------------------------
// 1. Free Satellite Imagery Tile Loader (Esri World Imagery, CORS *, No API Key)
// ---------------------------------------------------------------------------
interface SatTileEntry {
  key: string;
  img: HTMLImageElement;
  ready: boolean;
  failed: boolean;
  lastUsed: number;
}

const satCache = new Map<string, SatTileEntry>();
let satOnLoadCallback: (() => void) | null = null;

export function setSatelliteRepaintCallback(cb: (() => void) | null): void {
  satOnLoadCallback = cb;
}

export function getSatelliteTile(z: number, x: number, y: number, isSeries6LowRam: boolean): HTMLImageElement | null {
  const maxTiles = isSeries6LowRam ? 20 : 48;
  const maxCoord = 1 << z;
  const wx = ((x % maxCoord) + maxCoord) % maxCoord;
  if (y < 0 || y >= maxCoord) return null;

  const key = `${z}/${wx}/${y}`;
  const existing = satCache.get(key);
  if (existing) {
    existing.lastUsed = performance.now();
    return existing.ready ? existing.img : null;
  }

  // Respect LRU memory cap
  if (satCache.size >= maxTiles) {
    let oldestKey = '';
    let oldestTs = Infinity;
    satCache.forEach((v, k) => {
      if (v.lastUsed < oldestTs) {
        oldestTs = v.lastUsed;
        oldestKey = k;
      }
    });
    if (oldestKey) satCache.delete(oldestKey);
  }

  const img = new Image();
  img.crossOrigin = 'anonymous';
  const entry: SatTileEntry = { key, img, ready: false, failed: false, lastUsed: performance.now() };
  satCache.set(key, entry);

  img.onload = () => {
    entry.ready = true;
    satOnLoadCallback?.();
  };
  img.onerror = () => {
    entry.failed = true;
  };
  // Esri World Imagery uses z/y/x ordering
  img.src = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${wx}`;
  return null;
}

export function clearSatelliteCache(): void {
  satCache.clear();
}

export function getSatelliteCacheCount(): number {
  return satCache.size;
}

// ---------------------------------------------------------------------------
// 2. Free Live Traffic & Weather Road Alerts (NWS API + Caltrans Lane Closures)
// ---------------------------------------------------------------------------
export interface TrafficSyncResult {
  incidents: TrafficIncident[];
  liveOnline: boolean;
  syncedAt: number | null;
  statusMsg: string;
}

export async function restoreCachedTraffic(): Promise<TrafficSyncResult> {
  const cached = await loadOfflineRecord<{ incidents: TrafficIncident[]; syncedAt: number }>(TRAFFIC_CACHE_KEY);
  if (cached?.incidents?.length) {
    return {
      incidents: cached.incidents.map((x) => ({ ...x, source: 'CACHED' })),
      liveOnline: false,
      syncedAt: cached.syncedAt,
      statusMsg: `Cached (${cached.incidents.length} alerts from ${new Date(cached.syncedAt).toLocaleTimeString()})`,
    };
  }
  return { incidents: [], liveOnline: false, syncedAt: null, statusMsg: 'Offline — no traffic cached yet' };
}

export async function fetchFreeLiveTraffic(): Promise<TrafficSyncResult> {
  const incidents: TrafficIncident[] = [];
  let anySuccess = false;

  // A. Caltrans statewide active districts (D3..D12) live lane closures (CORS *, free)
  const caltransUrls = [
    'https://cwwp2.dot.ca.gov/data/d3/lcs/lcsStatusD03.json',
    'https://cwwp2.dot.ca.gov/data/d4/lcs/lcsStatusD04.json',
    'https://cwwp2.dot.ca.gov/data/d5/lcs/lcsStatusD05.json',
    'https://cwwp2.dot.ca.gov/data/d6/lcs/lcsStatusD06.json',
    'https://cwwp2.dot.ca.gov/data/d7/lcs/lcsStatusD07.json',
    'https://cwwp2.dot.ca.gov/data/d8/lcs/lcsStatusD08.json',
    'https://cwwp2.dot.ca.gov/data/d10/lcs/lcsStatusD10.json',
    'https://cwwp2.dot.ca.gov/data/d11/lcs/lcsStatusD11.json',
    'https://cwwp2.dot.ca.gov/data/d12/lcs/lcsStatusD12.json',
  ];
  await Promise.all(
    caltransUrls.map(async (url, idx) => {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(7500) });
        if (!res.ok) return;
        anySuccess = true;
        const j = await res.json();
        const rows = Array.isArray(j?.data) ? j.data : [];
        for (const row of rows.slice(0, 14)) {
          const lcs = row?.lcs;
          const b = lcs?.location?.begin;
          const lat = parseFloat(b?.beginLatitude);
          const lon = parseFloat(b?.beginLongitude);
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
          const routeName = `${b?.beginRoute || 'Hwy'} ${lcs?.location?.travelFlowDirection || ''}`.trim();
          const desc = lcs?.closure?.typeOfClosure || lcs?.closure?.typeOfWork || 'Lane closure';
          incidents.push({
            id: `ct-${idx}-${lcs?.index || incidents.length}`,
            title: `${routeName}: ${desc} (${b?.beginNearbyPlace || 'CA'})`,
            severity: /full/i.test(desc) ? 'HIGH' : 'MOD',
            routeName,
            lat,
            lon,
            // Caltrans does not publish a measured delay for this record.
            delayMin: 0,
            source: 'CALTRANS',
          });
        }
      } catch {
        // Offline or unreachable
      }
    })
  );

  // B. National Weather Service active road/storm alerts (US-wide, CORS *, free)
  try {
    const res = await fetch(
      'https://api.weather.gov/alerts/active?status=actual&severity=Extreme,Severe,Moderate',
      { signal: AbortSignal.timeout(8000), headers: { Accept: 'application/geo+json' } }
    );
    if (res.ok) {
      anySuccess = true;
      const gj = await res.json();
      const feats = Array.isArray(gj?.features) ? gj.features : [];
      for (const f of feats) {
        if (incidents.length >= 90) break;
        const props = f?.properties || {};
        const evt = String(props.event || '');
        if (!/Winter|Blizzard|Ice|Snow|Wind|Flood|Storm|Fog|Dust|Freeze|Tornado|Hurricane/i.test(evt)) continue;
        // Extract polygon centroid or bounding point if geometry present
        let lat: number | null = null;
        let lon: number | null = null;
        const g = f?.geometry;
        if (g?.type === 'Polygon' && Array.isArray(g.coordinates?.[0]?.[0])) {
          const ring = g.coordinates[0] as number[][];
          let sLat = 0, sLon = 0;
          for (const pt of ring) {
            sLon += pt[0];
            sLat += pt[1];
          }
          lat = sLat / ring.length;
          lon = sLon / ring.length;
        }
        if (lat === null || lon === null) continue;
        const sev = props.severity === 'Extreme' || props.severity === 'Severe' ? 'HIGH' : 'MOD';
        incidents.push({
          id: `nws-${f.id || incidents.length}`,
          title: `${evt}: ${String(props.areaDesc || '').split(';')[0].trim()}`,
          severity: sev,
          routeName: evt,
          lat,
          lon,
          // Weather polygon centroids are not road-specific traffic delays.
          delayMin: 0,
          source: 'NWS',
          expiresAt: props.expires,
        });
      }
    }
  } catch {
    // Offline
  }

  if (anySuccess) {
    const syncedAt = Date.now();
    await saveOfflineRecord(TRAFFIC_CACHE_KEY, { incidents, syncedAt });
    return {
      incidents,
      liveOnline: true,
      syncedAt,
      statusMsg: `Live: ${incidents.length} DOT closures & NWS road hazards`,
    };
  }

  return restoreCachedTraffic();
}

// ---------------------------------------------------------------------------
// 3. Free Live Public DOT Road Cameras (Caltrans statewide D3..D12 CCTV)
// ---------------------------------------------------------------------------
export async function restoreCachedCameras(): Promise<RoadCamera[]> {
  const cached = await loadOfflineRecord<RoadCamera[]>(CAM_CACHE_KEY);
  return Array.isArray(cached) ? cached : [];
}

export async function fetchLiveRoadCameras(): Promise<{ cameras: RoadCamera[]; liveOnline: boolean }> {
  const cameras: RoadCamera[] = [];
  let ok = false;
  const urls = [
    'https://cwwp2.dot.ca.gov/data/d3/cctv/cctvStatusD03.json',
    'https://cwwp2.dot.ca.gov/data/d4/cctv/cctvStatusD04.json',
    'https://cwwp2.dot.ca.gov/data/d5/cctv/cctvStatusD05.json',
    'https://cwwp2.dot.ca.gov/data/d6/cctv/cctvStatusD06.json',
    'https://cwwp2.dot.ca.gov/data/d7/cctv/cctvStatusD07.json',
    'https://cwwp2.dot.ca.gov/data/d8/cctv/cctvStatusD08.json',
    'https://cwwp2.dot.ca.gov/data/d10/cctv/cctvStatusD10.json',
    'https://cwwp2.dot.ca.gov/data/d11/cctv/cctvStatusD11.json',
    'https://cwwp2.dot.ca.gov/data/d12/cctv/cctvStatusD12.json',
  ];
  await Promise.all(
    urls.map(async (url) => {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(7500) });
        if (!res.ok) return;
        ok = true;
        const j = await res.json();
        const list = Array.isArray(j?.data) ? j.data : [];
        let distCount = 0;
        for (const item of list) {
          const c = item?.cctv;
          if (!c || c.inService !== 'true') continue;
          const loc = c.location || {};
          const lat = parseFloat(loc.latitude);
          const lon = parseFloat(loc.longitude);
          const imageUrl = c.imageData?.static?.currentImageURL || '';
          if (!Number.isFinite(lat) || !Number.isFinite(lon) || !imageUrl) continue;
          cameras.push({
            id: `cam-${loc.district}-${c.index}`,
            name: loc.locationName || `${loc.route} Camera`,
            routeName: loc.route || 'Highway',
            place: loc.nearbyPlace || loc.county || 'California',
            direction: loc.direction || '',
            lat,
            lon,
            imageUrl,
            streamUrl: c.imageData?.streamingVideoURL || undefined,
            source: 'CALTRANS',
            updatedAt: `${c.recordTimestamp?.recordDate || ''} ${c.recordTimestamp?.recordTime || ''}`.trim(),
          });
          distCount++;
          if (distCount >= 36 || cameras.length >= 320) break;
        }
      } catch {
        // Offline
      }
    })
  );

  if (ok && cameras.length > 0) {
    await saveOfflineRecord(CAM_CACHE_KEY, cameras);
    return { cameras, liveOnline: true };
  }
  return { cameras: await restoreCachedCameras(), liveOnline: false };
}
