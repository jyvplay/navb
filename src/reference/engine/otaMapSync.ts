import { osmBuildingDimensions } from './buildingGeometry';
import { laneSpecFromTags } from './osmEvidence';
import { ADVOSM_CLS_ORDER, ADVOSM_SECTOR_SCALE, EncodedAdvOsmSector } from '../data/geo/advosmSectors.generated';
import {
  DecodedAdvOsmSector,
  registerOtaSector,
  removeOtaSector,
} from './advosmSectorEngine';
import { loadOfflineRecord, saveOfflineRecord } from './imgGpxParser';
import { extractAndPersistSignageFromElements, GLOBAL_OVERPASS_ENDPOINTS } from './signage';

/**
 * Wireless map persistence. Each sector is stored under its own IndexedDB key and a
 * small index record lists the ids, so saving one tile never rewrites the whole library.
 */
const OTA_INDEX_KEY = 'ota_index_v4';
const OTA_RECORD_PREFIX = 'ota_sector_v4:';
const LEGACY_OTA_KEY = 'ota_sectors_v3';
const OTA_CONFIG_KEY = 'ota_sync_config_v3';

export interface OtaSyncConfig {
  autoSyncEnabled: boolean;
  url: string;
  lastSyncedAt: number | null;
}

export const PRESET_OTA_LINKS: Array<{ label: string; sub: string; url: string }> = [
  {
    label: 'Moab & Arches 4x4 Pack',
    sub: '76 KB • Slickrock, US-191, Colorado River & Moab town',
    url: './samples/moab-arches-advosm.json',
  },
  {
    label: 'Telluride & Black Bear Pass, CO',
    sub: 'OSM 0.6 • S5 switchbacks, town grid & buildings',
    url: 'https://api.openstreetmap.org/api/0.6/map.json?bbox=-107.822,37.928,-107.792,37.946',
  },
  {
    label: 'Lower Manhattan & Brooklyn Bridge',
    sub: 'OSM 0.6 • FDR Drive, streets, bridges & towers',
    url: 'https://api.openstreetmap.org/api/0.6/map.json?bbox=-74.016,40.703,-73.996,40.715',
  },
  {
    label: 'Sedona Schnebly Hill, AZ',
    sub: 'OSM 0.6 • AZ-179 roundabouts, unpaved tracks & POIs',
    url: 'https://api.openstreetmap.org/api/0.6/map.json?bbox=-111.772,34.858,-111.748,34.876',
  },
];

export function buildLiveOsmBbox(lat: number, lon: number, halfSpanDeg = 0.011): [number, number, number, number] {
  const cos = Math.max(0.3, Math.cos((lat * Math.PI) / 180));
  const dLon = halfSpanDeg / cos;
  return [
    Number((lon - dLon).toFixed(4)),
    Number((lat - halfSpanDeg).toFixed(4)),
    Number((lon + dLon).toFixed(4)),
    Number((lat + halfSpanDeg).toFixed(4)),
  ];
}

export function buildLiveOsmBboxUrl(lat: number, lon: number, halfSpanDeg = 0.011): string {
  const [w, s, e, n] = buildLiveOsmBbox(lat, lon, halfSpanDeg);
  return `https://api.openstreetmap.org/api/0.6/map.json?bbox=${w},${s},${e},${n}`;
}

/**
 * Fetches OSM elements for `[w, s, e, n]`. Tries OSM API 0.6 first and transparently
 * falls back to a lean Overpass query (highways + buildings + waterways + signage + POIs)
 * if the box is too dense (HTTP 400) or rate-limited.
 */
let localStreetProxyMissing = false;

export async function fetchOsmElementsForBbox(
  bbox: [number, number, number, number],
  signal?: AbortSignal,
  preferOverpass = false,
  splitDepth = 0
): Promise<{ elements: RawOsmElement[]; bytes: number; tooBig: boolean; source: 'OSM_06' | 'OVERPASS' }> {
  const [w, s, e, n] = bbox;
  // Use same-origin proxy only if present (static Vite PWA has no /api/local-streets route).
  if (typeof window !== 'undefined' && !localStreetProxyMissing) {
    try {
      const proxyUrl = `${window.location.origin}/api/local-streets?w=${w.toFixed(5)}&s=${s.toFixed(5)}&e=${e.toFixed(5)}&n=${n.toFixed(5)}`;
      const res = await fetch(proxyUrl, { signal, headers: { Accept: 'application/json' } });
      if (res.status === 404 || res.status === 405) {
        localStreetProxyMissing = true;
      } else if (res.ok) {
        const text = await res.text();
        const parsed = JSON.parse(text) as { elements?: RawOsmElement[] };
        if (Array.isArray(parsed.elements)) {
          return { elements: parsed.elements, bytes: text.length, tooBig: false, source: 'OVERPASS' };
        }
      } else if (res.status === 413) {
        return { elements: [], bytes: 0, tooBig: true, source: 'OVERPASS' };
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
    }
  }
  let osm06TooBig = false;
  if (!preferOverpass) {
    const url = `https://api.openstreetmap.org/api/0.6/map.json?bbox=${w.toFixed(5)},${s.toFixed(5)},${e.toFixed(5)},${n.toFixed(5)}`;
    try {
      const res = await fetch(url, { signal, headers: { Accept: 'application/json' } });
      if (res.ok) {
        const text = await res.text();
        const parsed = JSON.parse(text) as { elements?: RawOsmElement[] };
        return { elements: parsed.elements ?? [], bytes: text.length, tooBig: false, source: 'OSM_06' };
      }
      if (res.status === 400) osm06TooBig = true;
      // Fall through to Overpass on 400 (dense city >50k nodes), 429, 509, 5xx
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
    }
  }

  // Lean Overpass query: ~5-15x smaller than /0.6/map.json while capturing ALL roads, 3D buildings, waterways, signage & POIs
  const ovBox = `${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)}`;
  const query =
    `[out:json][timeout:22];(` +
    `way["highway"](${ovBox});` +
    `way["building"](${ovBox});` +
    `way["building:part"](${ovBox});` +
    `way["waterway"](${ovBox});` +
    `node["highway"~"^(motorway_junction|traffic_signals|stop|give_way|speed_camera)$"](${ovBox});` +
    `node["emergency"~"^(turnaround|emergency_bay)$"](${ovBox});` +
    `way["emergency"~"^(turnaround|emergency_bay)$"](${ovBox});` +
    `node["amenity"~"^(fuel|charging_station|hospital|restaurant|cafe)$"](${ovBox});` +
    `node["tourism"~"^(viewpoint|attraction)$"](${ovBox});` +
    `);(._;>;);out body;`;
  const body = `data=${encodeURIComponent(query)}`;

  for (const ep of GLOBAL_OVERPASS_ENDPOINTS) {
    try {
      const res = await fetch(ep, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: '*/*' },
        body,
        signal,
      });
      if (res.status === 400 || res.status === 413 || res.status === 504) {
        return { elements: [], bytes: 0, tooBig: true, source: 'OVERPASS' };
      }
      if (!res.ok) continue;
      const text = await res.text();
      if (text.length > 16 * 1024 * 1024) {
        return { elements: [], bytes: 0, tooBig: true, source: 'OVERPASS' };
      }
      const parsed = JSON.parse(text) as { elements?: RawOsmElement[]; remark?: string };
      if (parsed.remark && /timed out|out of memory/i.test(parsed.remark) && (!parsed.elements || parsed.elements.length === 0)) {
        return { elements: [], bytes: 0, tooBig: true, source: 'OVERPASS' };
      }
      return { elements: parsed.elements ?? [], bytes: text.length, tooBig: false, source: 'OVERPASS' };
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
    }
  }
  // Fallback when Overpass mirrors are unavailable and OSM 0.6 rejected a dense bbox (>50k nodes):
  // split into 4 smaller sub-quadrants on OSM 0.6 (bounded to depth 2)
  if ((osm06TooBig || preferOverpass) && splitDepth < 2) {
    const mx = (w + e) * 0.5;
    const my = (s + n) * 0.5;
    const quads: Array<[number, number, number, number]> = [
      [w, s, mx, my],
      [mx, s, e, my],
      [w, my, mx, n],
      [mx, my, e, n],
    ];
    const seen = new Set<string>();
    const elements: RawOsmElement[] = [];
    let bytes = 0;
    const parts = await Promise.all(
      quads.map((q) => fetchOsmElementsForBbox(q, signal, false, splitDepth + 1).catch(() => null))
    );
    for (const part of parts) {
      if (!part) continue;
      bytes += part.bytes;
      for (const el of part.elements) {
        const key = `${el.type}:${el.id}`;
        if (!seen.has(key)) {
          seen.add(key);
          elements.push(el);
        }
      }
    }
    if (elements.length > 0) return { elements, bytes, tooBig: false, source: 'OSM_06' };
  }
  throw new Error('OSM & Overpass mirrors busy — retry shortly');
}

function int16ToBase64(arr: number[]): string {
  const i16 = new Int16Array(arr);
  const u8 = new Uint8Array(i16.buffer);
  let bin = '';
  const CHUNK = 8192;
  for (let i = 0; i < u8.length; i += CHUNK) {
    bin += String.fromCharCode(...u8.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

const UNPAVED_RE = /unpaved|gravel|fine_gravel|compacted|dirt|earth|ground|mud|sand|grass|pebbles|rock|stone|scree|clay/i;
const KEEP_HW = new Set([
  'motorway', 'motorway_link', 'trunk', 'trunk_link',
  'primary', 'primary_link', 'secondary', 'secondary_link',
  'tertiary', 'tertiary_link', 'unclassified', 'residential',
  'living_street', 'service', 'track', 'path', 'footway', 'cycleway',
  'bridleway', 'steps', 'pedestrian',
]);

export interface RawOsmElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  nodes?: number[];
  tags?: Record<string, string>;
}

/**
 * On-watch compiler: OSM 0.6 elements → compact AdvOSM sector (Int16 deltas, class codes,
 * warnings, lanes, exits, buildings, waterways, POIs). Runs within Series 6 RAM limits.
 */
export function compileOsmElementsOnDevice(
  elements: RawOsmElement[],
  sectorId: string,
  sectorName: string,
  sourceLabel: string,
  options?: { controlsSurveyed?: boolean }
): EncodedAdvOsmSector {
  const nodes = new Map<number, [number, number]>();
  const exitNodes = new Map<number, string>();
  const controlNodes: Array<{ lat: number; lon: number; kind: number }> = [];
  const ways: RawOsmElement[] = [];
  const pois: Array<[string, string, string, number, number]> = [];

  for (const el of elements) {
    if (el.type === 'node' && el.lat !== undefined && el.lon !== undefined) {
      nodes.set(el.id, [el.lat, el.lon]);
      if (el.tags?.highway === 'motorway_junction') {
        exitNodes.set(el.id, el.tags.ref || el.tags.name || '');
      }
      const kind = controlKind(el.tags);
      if (kind && controlNodes.length < 4000) controlNodes.push({ lat: el.lat, lon: el.lon, kind });
      if (el.tags && pois.length < 160) {
        const t = el.tags;
        const nm = t.name || t.brand || '';
        if (t.amenity === 'fuel' || t.amenity === 'charging_station') {
          pois.push(['fuel', nm || 'Fuel / EV', 'Fuel & service', el.lat, el.lon]);
        } else if (t.amenity === 'hospital' || t.amenity === 'clinic' || t.amenity === 'pharmacy') {
          pois.push(['emergency', nm || t.amenity, t.amenity.toUpperCase(), el.lat, el.lon]);
        } else if (t.tourism === 'viewpoint' || t.natural === 'peak') {
          pois.push(['viewpoint', nm || 'Viewpoint', t.ele ? `${t.ele} m` : 'Scenic', el.lat, el.lon]);
        } else if ((t.amenity === 'restaurant' || t.amenity === 'cafe' || t.amenity === 'fast_food') && nm) {
          pois.push(['food', nm, t.amenity, el.lat, el.lon]);
        } else if ((t.tourism === 'hotel' || t.tourism === 'attraction' || t.historic) && nm) {
          pois.push(['landmark', nm, t.tourism || 'Historic', el.lat, el.lon]);
        }
      }
    } else if (el.type === 'way' && el.nodes && el.tags) {
      ways.push(el);
    }
  }

  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  for (const [la, lo] of nodes.values()) {
    if (la < minLat) minLat = la;
    if (la > maxLat) maxLat = la;
    if (lo < minLon) minLon = lo;
    if (lo > maxLon) maxLon = lo;
  }
  if (!Number.isFinite(minLat)) {
    throw new Error('Map data contained no coordinates.');
  }

  const cLat = Number(((minLat + maxLat) / 2).toFixed(5));
  const cLon = Number(((minLon + maxLon) / 2).toFixed(5));

  const strPool = [''];
  const strMap = new Map<string, number>([['', 0]]);
  const intern = (s: string): number => {
    const clean = (s || '').trim().slice(0, 52);
    const ex = strMap.get(clean);
    if (ex !== undefined) return ex;
    const idx = strPool.length;
    strPool.push(clean);
    strMap.set(clean, idx);
    return idx;
  };
  const q = (v: number) => Math.max(-32767, Math.min(32767, Math.round(v * ADVOSM_SECTOR_SCALE)));

  const roadCoords: number[] = [];
  const roadMeta: EncodedAdvOsmSector['roadMeta'] = [];
  const roadOsmIds: number[] = [];
  const bldgCoords: number[] = [];
  const bldgMeta: EncodedAdvOsmSector['bldgMeta'] = [];
  const bldgOsmIds: number[] = [], bldgMinHeights: number[] = [], bldgCoordsExact: number[] = [];
  const bldgHeightSources: NonNullable<EncodedAdvOsmSector['bldgHeightSources']> = [];
  const bldgTypes: string[] = [];
  const waterCoords: number[] = [];
  const waterMeta: EncodedAdvOsmSector['waterMeta'] = [];

  for (const w of ways) {
    const t = w.tags!;
    const nids = w.nodes!;
    if (t.highway && KEEP_HW.has(t.highway)) {
      if (t.highway === 'service' && (t.service === 'parking_aisle' || t.service === 'driveway')) continue;
      const qPts: Array<[number, number]> = [];
      let exitRef = '';
      for (const nid of nids) {
        const nd = nodes.get(nid);
        if (!nd) continue;
        if (!exitRef && exitNodes.has(nid)) exitRef = exitNodes.get(nid)!;
        const qy = q(nd[0] - cLat);
        const qx = q(nd[1] - cLon);
        const last = qPts[qPts.length - 1];
        if (!last || last[0] !== qy || last[1] !== qx) qPts.push([qy, qx]);
      }
      if (qPts.length < 2) continue;
      for (const [qy, qx] of qPts) roadCoords.push(qy, qx);

      const hw = t.highway;
      const isLink = hw.endsWith('_link');
      const isUnpaved = UNPAVED_RE.test(t.surface || '') || hw === 'track';
      const cls =
        hw === 'footway' || hw === 'path' || hw === 'cycleway' || hw === 'bridleway' || hw === 'steps' || hw === 'pedestrian'
          ? '5'
          : hw === 'track'
            ? '2'
            : hw === 'service'
              ? '4'
              : isUnpaved
                ? '1'
                : hw === 'motorway' || hw === 'motorway_link' || hw === 'trunk' || hw === 'trunk_link'
                  ? 'A'
                  : hw === 'primary' || hw === 'primary_link'
                    ? 'B'
                    : hw === 'secondary' || hw === 'secondary_link'
                      ? 'C'
                      : hw === 'tertiary' || hw === 'tertiary_link'
                        ? 'D'
                        : 'E';

      let warn = '';
      if (t.ford && t.ford !== 'no') warn = 'Ford';
      else if (/very_horrible|impassable/i.test(t.smoothness || '')) warn = 'S5';
      else if (/very_bad|horrible/i.test(t.smoothness || '')) warn = 'S4';
      else if (/^bad$/i.test(t.smoothness || '')) warn = 'S3';
      else if (t.tracktype === 'grade3') warn = 'G3';
      else if (t.tracktype === 'grade2') warn = 'G2';

      let flags = 0;
      if(t.oneway==='-1')flags|=2;
      else if(/^(yes|true|1)$/.test(t.oneway||'')||(!t.oneway&&(hw==='motorway'||t.junction==='roundabout')))flags|=1;
      if (t.bridge && t.bridge !== 'no') flags |= 4;
      if (isLink) flags |= 8;

      const lane = laneSpecFromTags(t);
      const dest = [t['destination:ref'], t.destination].filter(Boolean).join(' • ').replace(/;/g, ' / ');
      const posted = String(t.maxspeed || '').match(/(\d+)/);
      // 0 = no posted maxspeed. The router then uses a disclosed class estimate, not a fake sign.
      const speed = posted
        ? Math.max(5, Math.min(130, /mph/i.test(t.maxspeed || '') ? Math.round(Number(posted[1]) * 1.60934) : Number(posted[1])))
        : 0;

      roadMeta.push([
        qPts.length,
        Math.max(0, ADVOSM_CLS_ORDER.indexOf(cls)),
        intern(warn),
        intern(t.name || ''),
        intern((t.ref || '').split(';')[0]),
        intern(dest),
        intern(exitRef),
        lane.lanesF,
        intern(lane.spec),
        flags,
        speed,
      ]);
      roadOsmIds.push(w.id);
    } else if ((t.building && t.building !== 'no' || t['building:part'] && t['building:part'] !== 'no') && bldgMeta.length < 3600) {
      if (nids.length < 4 || nids[0] !== nids.at(-1) || nids.some(id => !nodes.has(id))) continue;
      const qPts: Array<[number, number]> = [];
      const exact: number[] = [];
      for (const nid of nids) {
        const nd = nodes.get(nid)!;
        const qy = q(nd[0] - cLat), qx = q(nd[1] - cLon);
        qPts.push([qy, qx]); exact.push(nd[0], nd[1]);
      }
      for (const [qy, qx] of qPts) bldgCoords.push(qy, qx);
      const dimensions = osmBuildingDimensions(t);
      const kind = /commercial|retail|office|hotel|industrial/i.test(t.building || t['building:part']) ? 1 : 0;
      bldgMeta.push([qPts.length, dimensions.heightM, kind]);
      bldgOsmIds.push(w.id); bldgMinHeights.push(dimensions.minHeightM); bldgHeightSources.push(dimensions.heightSource);
      bldgTypes.push(dimensions.buildingType ?? '');
      bldgCoordsExact.push(...exact);
    } else if (t.waterway && (t.waterway === 'river' || t.waterway === 'stream' || t.waterway === 'canal') && waterMeta.length < 80) {
      const qPts: Array<[number, number]> = [];
      for (const nid of nids) {
        const nd = nodes.get(nid);
        if (!nd) continue;
        const qy = q(nd[0] - cLat);
        const qx = q(nd[1] - cLon);
        const last = qPts[qPts.length - 1];
        if (!last || last[0] !== qy || last[1] !== qx) qPts.push([qy, qx]);
      }
      if (qPts.length < 2) continue;
      for (const [qy, qx] of qPts) waterCoords.push(qy, qx);
      waterMeta.push([qPts.length, intern(t.name || '')]);
    }
  }

  return {
    id: sectorId,
    name: sectorName,
    subtitle: `${sourceLabel} • ${roadMeta.length} roads • ${bldgMeta.length} structures`,
    cLat,
    cLon,
    bbox: [Number(minLat.toFixed(4)), Number(minLon.toFixed(4)), Number(maxLat.toFixed(4)), Number(maxLon.toFixed(4))],
    strings: strPool,
    roadCoordsB64: int16ToBase64(roadCoords),
    roadMeta,
    roadOsmIds,
    bldgCoordsB64: int16ToBase64(bldgCoords),
    bldgMeta, bldgOsmIds, bldgHeightSources, bldgMinHeights, bldgTypes, bldgCoordsExact,
    waterCoordsB64: int16ToBase64(waterCoords),
    waterMeta,
    pois: pois.map(([c, n, s, la, lo]) => [c, n.slice(0, 36), s.slice(0, 40), Number(la.toFixed(5)), Number(lo.toFixed(5))]),
    controlsB64: controlNodes.length ? int16ToBase64(controlNodes.flatMap(c => [q(c.lat - cLat), q(c.lon - cLon), c.kind])) : '',
    controlsSurveyed: options?.controlsSurveyed === true,
  };
}

/** OSM highway=stop|traffic_signals|give_way only. Direction bits match scripts/lib/lanes.mjs. */
function controlKind(tags?: Record<string, string>): number {
  if (!tags) return 0;
  const hw = tags.highway;
  let kind = hw === 'traffic_signals' ? 2 : hw === 'give_way' ? 3 : hw === 'stop' ? (tags.stop === 'minor' ? 4 : 1) : 0;
  if (!kind) return 0;
  if (tags.direction === 'forward') kind |= 8;
  else if (tags.direction === 'backward') kind |= 16;
  return kind;
}

// ---------------------------------------------------------------------------
// Persistence (one record per sector + index)
// ---------------------------------------------------------------------------
export async function persistOtaSector(enc: EncodedAdvOsmSector): Promise<void> {
  await saveOfflineRecord(OTA_RECORD_PREFIX + enc.id, enc);
  const idx = (await loadOfflineRecord<string[]>(OTA_INDEX_KEY)) || [];
  if (!idx.includes(enc.id)) {
    idx.push(enc.id);
    await saveOfflineRecord(OTA_INDEX_KEY, idx);
  }
}

export async function removePersistedOtaSector(id: string): Promise<void> {
  removeOtaSector(id);
  const idx = (await loadOfflineRecord<string[]>(OTA_INDEX_KEY)) || [];
  if (idx.includes(id)) {
    await saveOfflineRecord(OTA_INDEX_KEY, idx.filter((x) => x !== id));
  }
  await saveOfflineRecord(OTA_RECORD_PREFIX + id, null);
}

export async function listPersistedOtaIds(): Promise<string[]> {
  return (await loadOfflineRecord<string[]>(OTA_INDEX_KEY)) || [];
}

/** Streams a map link (AdvOSM OTA JSON, OSM 0.6 JSON or GeoJSON), compiles and persists it. */
export async function downloadWirelessMapFromUrl(
  url: string,
  customLabel?: string,
  onProgress?: (bytes: number, stage: 'downloading' | 'compiling') => void
): Promise<DecodedAdvOsmSector> {
  // Detect OSM 0.6 bbox URLs so dense cities seamlessly fall back to lean Overpass on HTTP 400
  const bboxMatch = url.match(/api\.openstreetmap\.org\/api\/0\.6\/map\.json\?bbox=([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)/i);

  let parsed: Record<string, unknown> | null = null;
  let byteCount = 0;

  const res = await fetch(url, { headers: { Accept: 'application/json, application/geo+json, */*' } });
  if (!res.ok) {
    if (bboxMatch && (res.status === 400 || res.status === 429 || res.status === 509 || res.status >= 500)) {
      const box: [number, number, number, number] = [
        parseFloat(bboxMatch[1]),
        parseFloat(bboxMatch[2]),
        parseFloat(bboxMatch[3]),
        parseFloat(bboxMatch[4]),
      ];
      onProgress?.(2048, 'downloading');
      const ov = await fetchOsmElementsForBbox(box, undefined, true);
      if (ov.tooBig || ov.elements.length === 0) {
        throw new Error('Selected area is too dense for a single tile. Use Regions queue to auto-split.');
      }
      byteCount = ov.bytes;
      onProgress?.(byteCount, 'compiling');
      parsed = { elements: ov.elements };
    } else {
      throw new Error(`HTTP ${res.status} — ${res.statusText || 'download failed'}`);
    }
  } else {
    const reader = res.body?.getReader();
    let text = '';
    if (reader) {
      const decoder = new TextDecoder();
      let received = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          received += value.byteLength;
          if (received > 16 * 1024 * 1024) {
            reader.cancel();
            throw new Error('Map exceeds the 16 MB single-download limit. Choose a smaller area.');
          }
          onProgress?.(received, 'downloading');
          text += decoder.decode(value, { stream: true });
        }
      }
      text += decoder.decode();
    } else {
      text = await res.text();
      onProgress?.(text.length, 'downloading');
    }
    byteCount = text.length;
    onProgress?.(byteCount, 'compiling');
    parsed = JSON.parse(text) as Record<string, unknown>;
  }

  let encoded: EncodedAdvOsmSector;
  if (parsed?.format === 'ADVOSM_OTA_V1' && parsed.sector) {
    encoded = parsed.sector as EncodedAdvOsmSector;
  } else if (Array.isArray(parsed?.elements)) {
    const elements = parsed.elements as RawOsmElement[];
    const id = `ota-${Date.now().toString(36)}`;
    const title = customLabel || `Wireless map (${new URL(url, window.location.href).hostname})`;
    encoded = compileOsmElementsOnDevice(elements, id, title, 'Wireless OSM');
    // Automatically persist any signage / traffic signals / emergency turnarounds inside the downloaded area!
    void extractAndPersistSignageFromElements(elements);
  } else if (parsed?.type === 'FeatureCollection' && Array.isArray(parsed.features)) {
    const pseudo: RawOsmElement[] = [];
    let nid = 1;
    let wid = 1;
    for (const f of parsed.features as Array<{ properties?: Record<string, string>; geometry?: { type?: string; coordinates?: unknown } }>) {
      const p = f.properties || {};
      const g = f.geometry;
      if (!g) continue;
      if (g.type === 'Point' && Array.isArray(g.coordinates)) {
        pseudo.push({ type: 'node', id: nid++, lon: g.coordinates[0] as number, lat: g.coordinates[1] as number, tags: p });
      } else if (g.type === 'LineString' && Array.isArray(g.coordinates)) {
        const refs: number[] = [];
        for (const c of g.coordinates as Array<[number, number]>) {
          const id = nid++;
          pseudo.push({ type: 'node', id, lon: c[0], lat: c[1] });
          refs.push(id);
        }
        pseudo.push({ type: 'way', id: wid++, nodes: refs, tags: p.highway ? p : { ...p, highway: 'unclassified' } });
      }
    }
    encoded = compileOsmElementsOnDevice(pseudo, `ota-geo-${Date.now().toString(36)}`, customLabel || 'GeoJSON pack', 'GeoJSON');
    void extractAndPersistSignageFromElements(pseudo);
  } else {
    throw new Error('Unrecognized map file (expected AdvOSM OTA, OSM 0.6 JSON or GeoJSON).');
  }

  const decoded = registerOtaSector(encoded);
  await persistOtaSector(encoded);
  return decoded;
}

/** Restores all persisted sectors. Migrates the legacy single-array store on first run. */
export async function restoreSavedOtaSectors(): Promise<DecodedAdvOsmSector[]> {
  const legacy = await loadOfflineRecord<EncodedAdvOsmSector[]>(LEGACY_OTA_KEY);
  if (Array.isArray(legacy) && legacy.length > 0) {
    for (const enc of legacy) await persistOtaSector(enc);
    await saveOfflineRecord(LEGACY_OTA_KEY, []);
  }
  const ids = await listPersistedOtaIds();
  const out: DecodedAdvOsmSector[] = [];
  for (const id of ids) {
    const enc = await loadOfflineRecord<EncodedAdvOsmSector>(OTA_RECORD_PREFIX + id);
    if (enc) out.push(registerOtaSector(enc));
  }
  return out;
}

export async function deleteSavedOtaSector(id: string): Promise<void> {
  await removePersistedOtaSector(id);
}

export async function loadOtaSyncConfig(): Promise<OtaSyncConfig> {
  const saved = await loadOfflineRecord<OtaSyncConfig>(OTA_CONFIG_KEY);
  return saved || { autoSyncEnabled: true, url: './samples/moab-arches-advosm.json', lastSyncedAt: null };
}

export async function saveOtaSyncConfig(cfg: OtaSyncConfig): Promise<void> {
  await saveOfflineRecord(OTA_CONFIG_KEY, cfg);
}
