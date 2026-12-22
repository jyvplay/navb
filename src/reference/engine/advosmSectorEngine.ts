import {
  ADVOSM_CLS_ORDER,
  ADVOSM_SECTOR_SCALE,
  BUILTIN_ADVOSM_SECTORS,
  EncodedAdvOsmSector,
} from '../data/geo/advosmSectors.generated';
import { insideLaneArcSavedM as computeInsideLaneTurnSavedM } from './turnGeometry';
import { actionableRoadIncidents, incidentWithinRoadSegmentM } from './incidentProximity';
import { CITY_SECTOR_INDEX } from '../data/geo/cityMainStreets.generated';
import { citySectorSync, citySectorsIntersecting, ensureCitySectors, onCitySectorReady, requestCitySector } from './cityStore';
import {
  AdvOsmRoadClass,
  AdvOsmWarningCode,
  ComputedRoute,
  DemoScenario,
  JjLabRoutingOptions,
  PoiKind,
  PoiRecord,
  RouteAnalytics,
  RouteManeuver,
  RouteProfile,
  TrafficIncident,
} from '../types/navigation';

export const DEFAULT_JJ_LAB_ROUTING: JjLabRoutingOptions = {
  maximizeRightTurns: false,
  minimizeLeftTurns: false,
  maximizeStopSigns: false,
  maximizeStopLights: false,
  avoidTraffic: false,
  avoidUnpaved: false,
  hugInsideLane: false,
};
import { computeUpAheadAlerts, ContinentalRouteOptions, DEFAULT_AVOID_OPTIONS, haversineKm, initialBearingDeg } from './continentalRouter';
import { DEFAULT_VEHICLE, planRouteStops } from './cruiseSupport';
import { demElevation } from './dem';
import { sampleOfflineElevationMeters } from './powerGovernor';
import { cachedRealElevation } from './terrainTiles';
import { roadLabel } from './routingSupport';
import { mercY } from './viewport';
import { getMemoryTier } from './memoryGovernor';
import { cullFootprintsOverRoads } from './buildingGeometry';

export interface DecodedRoadWay {
  startVert: number;
  ptCount: number;
  minLat: number;
  minLon: number;
  maxLat: number;
  maxLon: number;
  cls: AdvOsmRoadClass;
  warn: AdvOsmWarningCode | '';
  name: string;
  ref: string;
  dest: string;
  exitRef: string;
  /** lanes in the way's forward direction when OSM records them (0 = not recorded) */
  lanes: number;
  /** lanes in the way's backward direction when recorded (0 = not recorded) */
  lanesBwd: number;
  /** `lanes` tag total (both directions) when recorded */
  lanesTotal: number;
  /** surveyed turn:lanes for forward travel ('' = not recorded) */
  turnLanes: string;
  /** surveyed turn:lanes for backward travel ('' = not recorded) */
  turnLanesBwd: string;
  oneway: -1 | 0 | 1;
  isBridge: boolean;
  isLink: boolean;
  speedKmh: number;
  osmId?: number;
}

export interface DecodedBuilding {
  osmId?: number;
  heightSource?: 'height' | 'levels' | 'estimate' | 'type_default' | 'unknown';
  buildingType?: string;
  minHeightM?: number;
  startVert: number;
  ptCount: number;
  cLat: number;
  cLon: number;
  heightM: number;
  kind: 0 | 1 | 2; // 0=res, 1=comm/ind, 2=civic/historic
}

export interface DecodedWaterway {
  startVert: number;
  ptCount: number;
  name: string;
}

export interface SectorControl { lat: number; lon: number; kind: number }
/** CONTROL kinds (scripts/lib/lanes.mjs): 1 stop, 2 signal, 3 give way, 4 minor stop; +8 forward-only, +16 backward-only */
export const CONTROL_STOP = 1, CONTROL_SIGNAL = 2, CONTROL_GIVE_WAY = 3, CONTROL_STOP_MINOR = 4;

/**
 * Lane spec string (slot 8): "<tlFwd>\u0001<tlBwd>\u0001<lanesF>\u0001<lanesB>\u0001<total>". Legacy strings without the
 * separator are a forward-direction turn:lanes string. Returns only what OSM recorded.
 */
export function decodeLaneSpec(spec: string, slotLanes: number): { lanesF: number; lanesB: number; total: number; tlF: string; tlB: string } {
  if (!spec) return { lanesF: slotLanes || 0, lanesB: 0, total: 0, tlF: '', tlB: '' };
  if (!spec.includes('\u0001')) return { lanesF: slotLanes || spec.split('|').length, lanesB: 0, total: 0, tlF: spec, tlB: '' };
  const [tlF = '', tlB = '', lf = '', lb = '', tot = ''] = spec.split('\u0001');
  return { lanesF: Number(lf) || slotLanes || 0, lanesB: Number(lb) || 0, total: Number(tot) || 0, tlF, tlB };
}

/** Lane fields for a maneuver in the direction the edge is actually driven. Only recorded values; never a class default. */
export function laneFieldsFor(
  road: DecodedRoadWay,
  stepDir: 1 | -1
): { lanes?: number; lanesTotal?: number; turnLanes?: string; laneEvidence?: 'OSM_WAY'; approachWayId?: number; approachDirection?: 1 | -1; junctionGeometry?: 'OSM_NODE' } {
  const fwd = stepDir === 1;
  const lanes = fwd ? road.lanes : road.lanesBwd;
  const tl = fwd ? road.turnLanes : road.turnLanesBwd;
  const hasOsmId = typeof road.osmId === 'number' && Number.isSafeInteger(road.osmId) && road.osmId > 0;
  const hasRecorded = Boolean(lanes || road.lanesTotal || tl);
  return {
    lanes: lanes || undefined,
    lanesTotal: road.lanesTotal || undefined,
    turnLanes: tl || undefined,
    laneEvidence: hasOsmId && hasRecorded ? 'OSM_WAY' : undefined,
    approachWayId: hasOsmId ? road.osmId : undefined,
    approachDirection: hasOsmId ? stepDir : undefined,
    junctionGeometry: hasOsmId ? 'OSM_NODE' : undefined,
  };
}

export interface DecodedAdvOsmSector {
  id: string;
  name: string;
  subtitle: string;
  isOta?: boolean;
  cLat: number;
  cLon: number;
  bbox: [number, number, number, number]; // [minLat, minLon, maxLat, maxLon]
  roadLatLon: Float32Array; // interleaved [lat, lon]
  roadMercY: Float32Array;  // precomputed mercY per road vertex
  roads: DecodedRoadWay[];
  bldgLatLon: Float32Array | Float64Array; // interleaved [lat, lon]
  bldgMercY: Float32Array;
  buildings: DecodedBuilding[];
  waterLatLon: Float32Array;
  waterMercY: Float32Array;
  waterways: DecodedWaterway[];
  pois: PoiRecord[];
  /** real OSM stop/signal/give-way nodes (empty when surveyed and none exist) */
  controls: SectorControl[];
  /** false = never fetched for this sector → the engine must not infer any control */
  controlsSurveyed: boolean;
  /** footprints hidden because they intersect a mapped paved road centreline in this same sector */
  buildingsCulledOnRoads?: number;
  bytesUsed: number;
}

function b64ToInt16(b64: string): Int16Array {
  if (!b64) return new Int16Array(0);
  const bin = atob(b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return new Int16Array(u8.buffer, 0, u8.byteLength >> 1);
}

function mapPoiCategory(cat: string): PoiKind {
  switch (cat) {
    case 'fuel':
      return 'fuel';
    case 'emergency':
      return 'emergency';
    case 'viewpoint':
      return 'viewpoint';
    case 'trailhead':
      return 'trailhead';
    case 'landmark':
      return 'landmark';
    case 'food':
      return 'food';
    case 'service':
      return 'service';
    case 'parking':
      return 'parking';
    case 'cattleguard':
      return 'hazard';
    default:
      return 'landmark';
  }
}

export function decodeAdvOsmSector(enc: EncodedAdvOsmSector, isOta = false): DecodedAdvOsmSector {
  const { cLat, cLon, strings } = enc;
  const invScale = 1 / ADVOSM_SECTOR_SCALE;

  // 1. Roads
  const rawR = b64ToInt16(enc.roadCoordsB64);
  const rVertCount = rawR.length >> 1;
  const roadLatLon = new Float32Array(rVertCount * 2);
  const roadMercY = new Float32Array(rVertCount);
  for (let i = 0; i < rVertCount; i++) {
    const lat = cLat + rawR[i * 2] * invScale;
    const lon = cLon + rawR[i * 2 + 1] * invScale;
    roadLatLon[i * 2] = lat;
    roadLatLon[i * 2 + 1] = lon;
    roadMercY[i] = mercY(lat);
  }

  let rCursor = 0;
  const roads: DecodedRoadWay[] = enc.roadMeta.map((m, idx) => {
    const [ptCount, clsIdx, warnIdx, nameIdx, refIdx, destIdx, exitIdx, lanes, turnIdx, flags, speedKmh] = m;
    const startVert = rCursor;
    let minLat = Infinity, minLon = Infinity, maxLat = -Infinity, maxLon = -Infinity;
    for (let i = 0; i < ptCount; i++) {
      const la = roadLatLon[(startVert + i) * 2];
      const lo = roadLatLon[(startVert + i) * 2 + 1];
      if (la < minLat) minLat = la;
      if (la > maxLat) maxLat = la;
      if (lo < minLon) minLon = lo;
      if (lo > maxLon) maxLon = lo;
    }
    rCursor += ptCount;
    const cls = (ADVOSM_CLS_ORDER[clsIdx] || 'E') as AdvOsmRoadClass;
    const oneway: -1 | 0 | 1 = flags & 1 ? 1 : flags & 2 ? -1 : 0;
    return {
      startVert,
      ptCount,
      minLat,
      minLon,
      maxLat,
      maxLon,
      cls,
      warn: (strings[warnIdx] || '') as AdvOsmWarningCode | '',
      name: strings[nameIdx] || '',
      ref: strings[refIdx] || '',
      dest: strings[destIdx] || '',
      exitRef: strings[exitIdx] || '',
      // Legacy sectors (no truth pass yet) carry class-defaulted lane counts in slot 7: those are NOT OSM data and are
      // ignored (0 = not recorded) unless a real turn:lanes string gives the count. Surveyed sectors store real values.
      ...(() => { const ls = decodeLaneSpec(strings[turnIdx] || '', enc.controlsSurveyed ? lanes || 0 : 0); return { lanes: ls.lanesF, lanesBwd: ls.lanesB, lanesTotal: ls.total, turnLanes: ls.tlF, turnLanesBwd: ls.tlB }; })(),
      oneway,
      isBridge: Boolean(flags & 4),
      isLink: Boolean(flags & 8),
      speedKmh,
      osmId: enc.roadOsmIds?.[idx],
    };
  });

  // 2. Buildings / Structures
  const rawB = b64ToInt16(enc.bldgCoordsB64);
  const bVertCount = rawB.length >> 1;
  const bldgLatLon = new Float64Array(bVertCount * 2);
  const bldgMercY = new Float32Array(bVertCount);
  for (let i = 0; i < bVertCount; i++) {
    const lat = enc.bldgCoordsExact?.[i * 2] ?? cLat + rawB[i * 2] * invScale;
    const lon = enc.bldgCoordsExact?.[i * 2 + 1] ?? cLon + rawB[i * 2 + 1] * invScale;
    bldgLatLon[i * 2] = lat;
    bldgLatLon[i * 2 + 1] = lon;
    bldgMercY[i] = mercY(lat);
  }

  let bCursor = 0;
  let buildings: DecodedBuilding[] = enc.bldgMeta.map(([ptCount, heightM, kindCode], idx) => {
    const startVert = bCursor;
    let sumLat = 0, sumLon = 0;
    for (let i = 0; i < ptCount; i++) {
      sumLat += bldgLatLon[(startVert + i) * 2];
      sumLon += bldgLatLon[(startVert + i) * 2 + 1];
    }
    bCursor += ptCount;
    return {
      startVert,
      ptCount,
      cLat: sumLat / ptCount,
      cLon: sumLon / ptCount,
      heightM,
      osmId: enc.bldgOsmIds?.[idx],
      heightSource: enc.bldgHeightSources?.[idx] ?? 'unknown',
      buildingType: enc.bldgTypes?.[idx],
      minHeightM: enc.bldgMinHeights?.[idx] ?? 0,
      kind: (kindCode === 2 ? 2 : kindCode === 1 ? 1 : 0) as 0 | 1 | 2,
    };
  });
  // Honest overlap cull: hide only footprints that actually intersect a MAPPED paved road centreline
  // from this same verified sector (source-data overlap). Trails ('5') never cull. The culled count
  // is exposed so stats can disclose it; routing never used buildings.
  let buildingsCulledOnRoads = 0;
  try {
    const roadLines = roads.map((r) => ({ points: roadLatLon as ArrayLike<number>, offset: r.startVert, count: r.ptCount, cls: r.cls }));
    const res = cullFootprintsOverRoads(buildings, (b: DecodedBuilding) => ({ points: bldgLatLon, offset: b.startVert, count: b.ptCount }), roadLines, 6);
    buildings = res.kept; buildingsCulledOnRoads = res.culled;
  } catch { /* geometry cull is best-effort; never fail decode */ }

  // 3. Waterways
  const rawW = b64ToInt16(enc.waterCoordsB64);
  const wVertCount = rawW.length >> 1;
  const waterLatLon = new Float32Array(wVertCount * 2);
  const waterMercY = new Float32Array(wVertCount);
  for (let i = 0; i < wVertCount; i++) {
    const lat = cLat + rawW[i * 2] * invScale;
    const lon = cLon + rawW[i * 2 + 1] * invScale;
    waterLatLon[i * 2] = lat;
    waterLatLon[i * 2 + 1] = lon;
    waterMercY[i] = mercY(lat);
  }

  let wCursor = 0;
  const waterways: DecodedWaterway[] = enc.waterMeta.map(([ptCount, nameIdx]) => {
    const startVert = wCursor;
    wCursor += ptCount;
    return { startVert, ptCount, name: strings[nameIdx] || '' };
  });

  // 4. Street-level POIs
  const pois: PoiRecord[] = enc.pois.map(([cat, name, sub, lat, lon], idx) => {
    const kind = mapPoiCategory(cat);
    const priority =
      kind === 'emergency' || kind === 'fuel' || kind === 'viewpoint'
        ? 2.8
        : kind === 'trailhead' || kind === 'landmark'
          ? 3.4
          : kind === 'service' || kind === 'food'
            ? 4.2
            : 5.0;
    return {
      id: `sec-${enc.id}-p${idx}`,
      kind,
      name,
      sub,
      lat,
      lon,
      my: mercY(lat),
      priority,
      minSpan: kind === 'parking' ? 0.04 : kind === 'food' || kind === 'service' ? 0.08 : 0.22,
    };
  });

  const bytesUsed =
    roadLatLon.byteLength +
    roadMercY.byteLength +
    bldgLatLon.byteLength +
    bldgMercY.byteLength +
    waterLatLon.byteLength +
    waterMercY.byteLength;

  const rawC = b64ToInt16(enc.controlsB64 || '');
  const controls: SectorControl[] = [];
  for (let i = 0; i + 2 < rawC.length; i += 3) controls.push({ lat: cLat + rawC[i] * invScale, lon: cLon + rawC[i + 1] * invScale, kind: rawC[i + 2] });

  return {
    id: enc.id,
    name: enc.name,
    subtitle: enc.subtitle,
    isOta,
    cLat,
    cLon,
    bbox: enc.bbox,
    roadLatLon,
    roadMercY,
    roads,
    bldgLatLon,
    bldgMercY,
    buildings,
    waterLatLon,
    waterMercY,
    waterways,
    pois,
    controls,
    controlsSurveyed: Boolean(enc.controlsSurveyed),
    buildingsCulledOnRoads,
    bytesUsed,
  };
}

// ---------------------------------------------------------------------------
// Sector Registry (Built-in HD + Lazy City Main Streets + Runtime Wireless OTA Sectors)
// ---------------------------------------------------------------------------
const decodedRegistry = new Map<string, DecodedAdvOsmSector>();
const decodedCityQueue: string[] = [];
const MAX_DECODED_CITY_SECTORS = 3;
/** Decoded-sector budget by memory tier: Ultra ('high') holds 6, mid 4, Series 6 low-RAM the historical 3. */
function cityDecodeCap(): number {
  const tier = getMemoryTier(false);
  return tier === 'high' ? 6 : tier === 'mid' ? 4 : MAX_DECODED_CITY_SECTORS;
}
let registryVersion = 1;

function ensureBuiltinLoaded(): void {
  if (decodedRegistry.size > 0) return;
  for (const enc of BUILTIN_ADVOSM_SECTORS) {
    decodedRegistry.set(enc.id, decodeAdvOsmSector(enc, false));
  }
}

/** Lazily decodes matching built-in City Main-Street arterial sectors on demand with LRU eviction. */
export function ensureCitySectorsForBbox(minLat: number, minLon: number, maxLat: number, maxLon: number, visual = false): void {
  ensureBuiltinLoaded();
  let changed = false;
  const cap = cityDecodeCap();
  const lat = (minLat + maxLat) / 2, lon = (minLon + maxLon) / 2;
  const distance = (e: typeof CITY_SECTOR_INDEX[number]) => Math.hypot((e.bbox[0] + e.bbox[2]) / 2 - lat, ((e.bbox[1] + e.bbox[3]) / 2 - lon) * Math.cos(lat * Math.PI / 180));
  // Thrash-proof selection (both visual and routing callers): only the `cap` nearest intersecting sectors are ever
  // candidates, so a view touching more sectors than the cache holds can no longer evict + re-decode every frame
  // (that churn made whole blocks of 3D buildings appear and vanish — the "flashing houses").
  const candidates = CITY_SECTOR_INDEX.filter(e => e.installed !== false && e.bbox[2] >= minLat && e.bbox[0] <= maxLat && e.bbox[3] >= minLon && e.bbox[1] <= maxLon)
    .sort((a, b) => distance(a) - distance(b) || a.id.localeCompare(b.id)).slice(0, cap);
  const wanted = new Set(candidates.map(e => e.id));
  for (const enc of candidates) {
    const existingIdx = decodedCityQueue.indexOf(enc.id);
    if (existingIdx >= 0) {
      decodedCityQueue.splice(existingIdx, 1);
      decodedCityQueue.push(enc.id);
      continue;
    }
    if (!decodedRegistry.has(enc.id)) {
      if (decodedCityQueue.length >= cap) {
        // Evict the oldest sector the current view does NOT need; if every resident sector is wanted, keep them all.
        const victimIdx = decodedCityQueue.findIndex(id => !wanted.has(id));
        if (victimIdx < 0) continue;
        const [oldest] = decodedCityQueue.splice(victimIdx, 1);
        decodedRegistry.delete(oldest);
        graphCache.delete(oldest);
        changed = true;
      }
      const raw = citySectorSync(enc.id);
      if (!raw) {
        // Chunk not resident yet: fetch it (deduplicated, hash-verified). The ready listener below re-runs this
        // bbox so the city appears on the next frame without the caller having to poll.
        lastRequestedBox = [minLat, minLon, maxLat, maxLon, visual];
        void requestCitySector(enc.id);
        continue;
      }
      decodedRegistry.set(enc.id, decodeAdvOsmSector(raw, false));
      decodedCityQueue.push(enc.id);
      changed = true;
    }
  }
  if (changed) registryVersion++;
}

let lastRequestedBox: [number, number, number, number, boolean] | null = null;
let readyHooked = false;
function hookCityReady(): void {
  if (readyHooked) return;
  readyHooked = true;
  onCitySectorReady(() => {
    if (!lastRequestedBox) return;
    const [a, b, c, d, visual] = lastRequestedBox;
    ensureCitySectorsForBbox(a, b, c, d, visual);
    registryVersion++; // force dependants (canvas, 3D, prediction) to re-read even if nothing new was inserted
  });
}
hookCityReady();

/** Awaitable variant for routing: fetches every intersecting city chunk, then performs the synchronous insert. */
export async function ensureCitySectorsForBboxAsync(minLat: number, minLon: number, maxLat: number, maxLon: number, signal?: AbortSignal): Promise<void> {
  await ensureCitySectors(citySectorsIntersecting(minLat, minLon, maxLat, maxLon).map(e => e.id), signal);
  ensureCitySectorsForBbox(minLat, minLon, maxLat, maxLon);
}

/** Makes the sectors around route endpoints resident so `findSectorContaining` can answer synchronously. */
export async function prefetchCitySectorsAround(points: Array<{ lat: number; lon: number }>, padDeg = 0.015, signal?: AbortSignal): Promise<void> {
  for (const p of points) await ensureCitySectorsForBboxAsync(p.lat - padDeg, p.lon - padDeg, p.lat + padDeg, p.lon + padDeg, signal);
}

let sectorListCache: DecodedAdvOsmSector[] = [];
let sectorListVersion = -1;

/** Cached per registry version: the render loop calls this every frame. */
export function getAllAdvOsmSectors(): DecodedAdvOsmSector[] {
  ensureBuiltinLoaded();
  if (sectorListVersion !== registryVersion) {
    sectorListCache = Array.from(decodedRegistry.values());
    sectorListVersion = registryVersion;
  }
  return sectorListCache;
}

export function getAdvOsmRegistryVersion(): number {
  return registryVersion;
}

export function registerOtaSector(enc: EncodedAdvOsmSector): DecodedAdvOsmSector {
  ensureBuiltinLoaded();
  const dec = decodeAdvOsmSector(enc, true);
  decodedRegistry.set(dec.id, dec);
  graphCache.delete(dec.id);
  registryVersion++;
  return dec;
}

export function removeOtaSector(id: string): void {
  if (decodedRegistry.get(id)?.isOta) {
    decodedRegistry.delete(id);
    graphCache.delete(id);
    registryVersion++;
  }
}

export function getAdvOsmSectorBytes(): number {
  ensureBuiltinLoaded();
  let sum = 0;
  decodedRegistry.forEach((s) => (sum += s.bytesUsed));
  return sum;
}

/** Metadata lookup for prediction. Looking ahead must not evict the city sectors being drawn now. */
export function hasMappedSectorAt(lat: number, lon: number): boolean {
  const contains = (s: { bbox: [number, number, number, number] }) =>
    lat >= s.bbox[0] && lat <= s.bbox[2] && lon >= s.bbox[1] && lon <= s.bbox[3];
  for (const s of decodedRegistry.values()) if (contains(s)) return true;
  return false; // A catalog footprint alone is not local map coverage.
}

/** True only when a decoded sector covering (lat, lon) actually carries 3D building footprints. */
export function hasSectorBuildingsAt(lat: number, lon: number): boolean {
  for (const s of decodedRegistry.values()) {
    if (s.buildings.length === 0) continue;
    if (lat >= s.bbox[0] && lat <= s.bbox[2] && lon >= s.bbox[1] && lon <= s.bbox[3]) return true;
  }
  return false;
}

export function findSectorContaining(lat: number, lon: number, padDeg = 0.015): DecodedAdvOsmSector | null {
  ensureCitySectorsForBbox(lat - padDeg, lon - padDeg, lat + padDeg, lon + padDeg);
  for (const s of decodedRegistry.values()) {
    const [minLat, minLon, maxLat, maxLon] = s.bbox;
    if (lat >= minLat - padDeg && lat <= maxLat + padDeg && lon >= minLon - padDeg && lon <= maxLon + padDeg) {
      return s;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Cross-tile routing: downloaded tiles that touch the trip are merged into one
// routable network (shared intersection vertices join automatically in the graph).
// ---------------------------------------------------------------------------
const mergedCache = new Map<string, DecodedAdvOsmSector>();
const MERGED_CACHE_MAX = 3;

function mergeDecodedSectors(list: DecodedAdvOsmSector[], id: string): DecodedAdvOsmSector {
  const seenWay = new Set<string>();
  const llRoad: number[] = [];
  const mRoad: number[] = [];
  const roads: DecodedRoadWay[] = [];
  const llBldg: number[] = [];
  const mBldg: number[] = [];
  const buildings: DecodedBuilding[] = [];
  const llWater: number[] = [];
  const mWater: number[] = [];
  const waterways: DecodedWaterway[] = [];
  const pois: PoiRecord[] = [];
  const mergedControls: SectorControl[] = [];
  let mergedSurveyed = true;
  const seenPoi = new Set<string>();
  let minLat = 90, minLon = 180, maxLat = -90, maxLon = -180;
  let cLatSum = 0, cLonSum = 0;

  for (const s of list) {
    minLat = Math.min(minLat, s.bbox[0]);
    minLon = Math.min(minLon, s.bbox[1]);
    maxLat = Math.max(maxLat, s.bbox[2]);
    maxLon = Math.max(maxLon, s.bbox[3]);
    cLatSum += s.cLat;
    cLonSum += s.cLon;

    for (const r of s.roads) {
      const la = s.roadLatLon[r.startVert * 2];
      const lo = s.roadLatLon[r.startVert * 2 + 1];
      const key = `${r.name}|${r.ref}|${r.cls}|${r.ptCount}|${la.toFixed(5)}|${lo.toFixed(5)}`;
      if (seenWay.has(key)) continue;
      seenWay.add(key);
      const off = llRoad.length / 2;
      for (let i = 0; i < r.ptCount; i++) {
        const v = r.startVert + i;
        llRoad.push(s.roadLatLon[v * 2], s.roadLatLon[v * 2 + 1]);
        mRoad.push(s.roadMercY[v]);
      }
      roads.push({ ...r, startVert: off });
    }

    for (const b of s.buildings) {
      const off = llBldg.length / 2;
      for (let i = 0; i < b.ptCount; i++) {
        const v = b.startVert + i;
        llBldg.push(s.bldgLatLon[v * 2], s.bldgLatLon[v * 2 + 1]);
        mBldg.push(s.bldgMercY[v]);
      }
      buildings.push({ ...b, startVert: off });
    }

    for (const w of s.waterways) {
      const off = llWater.length / 2;
      for (let i = 0; i < w.ptCount; i++) {
        const v = w.startVert + i;
        llWater.push(s.waterLatLon[v * 2], s.waterLatLon[v * 2 + 1]);
        mWater.push(s.waterMercY[v]);
      }
      waterways.push({ ...w, startVert: off });
    }

    for (const p of s.pois) {
      const key = `${p.name}|${p.lat.toFixed(4)}|${p.lon.toFixed(4)}`;
      if (seenPoi.has(key)) continue;
      seenPoi.add(key);
      pois.push(p);
    }
  }

  const roadLatLon = Float32Array.from(llRoad);
  const roadMercY = Float32Array.from(mRoad);
  const bldgLatLon = Float32Array.from(llBldg);
  const bldgMercY = Float32Array.from(mBldg);
  const waterLatLon = Float32Array.from(llWater);
  const waterMercY = Float32Array.from(mWater);
  return {
    id,
    name: `Combined network (${list.length} tiles)`,
    subtitle: 'Routing network',
    isOta: true,
    cLat: cLatSum / Math.max(1, list.length),
    cLon: cLonSum / Math.max(1, list.length),
    bbox: [minLat, minLon, maxLat, maxLon],
    roadLatLon,
    roadMercY,
    roads,
    bldgLatLon,
    bldgMercY,
    buildings,
    waterLatLon,
    waterMercY,
    waterways,
    pois,
    controls: (() => { for (const sec of list) { if (!sec.controlsSurveyed) mergedSurveyed = false; mergedControls.push(...sec.controls); } return mergedControls; })(),
    controlsSurveyed: (() => { for (const sec of list) if (!sec.controlsSurveyed) mergedSurveyed = false; return mergedSurveyed; })(),
    buildingsCulledOnRoads: list.reduce((n, s) => n + (s.buildingsCulledOnRoads ?? 0), 0),
    bytesUsed: roadLatLon.byteLength * 2 + bldgLatLon.byteLength * 2 + waterLatLon.byteLength * 2,
  };
}

/** Returns one routable network covering the trip (single tile or merged neighbours). */
export function getRoutingSectorFor(lat1: number, lon1: number, lat2: number, lon2: number): DecodedAdvOsmSector | null {
  const pad = 0.012;
  const minLat = Math.min(lat1, lat2) - pad;
  const maxLat = Math.max(lat1, lat2) + pad;
  const minLon = Math.min(lon1, lon2) - pad;
  const maxLon = Math.max(lon1, lon2) + pad;
  ensureCitySectorsForBbox(minLat, minLon, maxLat, maxLon);
  const hits: DecodedAdvOsmSector[] = [];
  for (const s of decodedRegistry.values()) {
    const [a, b, c, d] = s.bbox;
    if (c < minLat || a > maxLat || d < minLon || b > maxLon) continue;
    hits.push(s);
  }
  if (hits.length === 0) return null;
  if (hits.length === 1) return hits[0];
  hits.sort((x, y) => (x.id < y.id ? -1 : 1));
  const key = `${hits.map((h) => h.id).join('|')}@${registryVersion}`;
  const cached = mergedCache.get(key);
  if (cached) return cached;
  if (mergedCache.size >= MERGED_CACHE_MAX) {
    const oldest = mergedCache.keys().next().value as string;
    graphCache.delete(mergedCache.get(oldest)?.id ?? '');
    mergedCache.delete(oldest);
  }
  const merged = mergeDecodedSectors(hits, `merged-${registryVersion}-${hits.length}`);
  mergedCache.set(key, merged);
  return merged;
}

export function getSectorStreetPois(): PoiRecord[] {
  ensureBuiltinLoaded();
  const out: PoiRecord[] = [];
  for (const s of decodedRegistry.values()) {
    out.push(...s.pois);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Street-Level Intersection Graph & A* Router (with Junction View Synthesis)
// ---------------------------------------------------------------------------
interface StreetEdge {
  edgeId: number;
  from: number;
  to: number;
  wayIdx: number;
  fromVert: number;
  toVert: number;
  stepDir: 1 | -1;
  distKm: number;
  /** Tangent bearing entering the edge (deg) and exiting the edge (deg) for exact turn costs */
  enterBrg: number;
  exitBrg: number;
}

interface SectorGraph {
  nodeLat: Float32Array;
  nodeLon: Float32Array;
  /** 0 = uncontrolled/grade-separated, 1 = stop sign, 2 = traffic signal (stop light) */
  nodeControl: Uint8Array;
  adj: StreetEdge[][];
  edges: StreetEdge[];
}

const graphCache = new Map<string, SectorGraph>();

function buildSectorGraph(sec: DecodedAdvOsmSector): SectorGraph {
  const existing = graphCache.get(sec.id);
  if (existing) return existing;

  // Spatial key rounded to 1e-5 deg (~1.1m) merges exact shared OSM intersection vertices
  const keyToNode = new Map<string, number>();
  const lats: number[] = [];
  const lons: number[] = [];
  const adj: StreetEdge[][] = [];
  const allEdges: StreetEdge[] = [];

  const getNode = (lat: number, lon: number): number => {
    const k = `${Math.round(lat * 100000)},${Math.round(lon * 100000)}`;
    const found = keyToNode.get(k);
    if (found !== undefined) return found;
    const id = lats.length;
    keyToNode.set(k, id);
    lats.push(lat);
    lons.push(lon);
    adj.push([]);
    return id;
  };

  // Count vertex occurrences across all roads to identify shared intersections
  const vertCounts = new Map<string, number>();
  for (const r of sec.roads) {
    for (let i = 0; i < r.ptCount; i++) {
      const v = r.startVert + i;
      const k = `${Math.round(sec.roadLatLon[v * 2] * 100000)},${Math.round(sec.roadLatLon[v * 2 + 1] * 100000)}`;
      vertCounts.set(k, (vertCounts.get(k) || 0) + 1);
    }
  }

  sec.roads.forEach((r, wayIdx) => {
    let segStartI = 0;
    let uNode = getNode(sec.roadLatLon[r.startVert * 2], sec.roadLatLon[r.startVert * 2 + 1]);
    let accKm = 0;

    for (let i = 1; i < r.ptCount; i++) {
      const prevV = r.startVert + i - 1;
      const curV = r.startVert + i;
      const la0 = sec.roadLatLon[prevV * 2];
      const lo0 = sec.roadLatLon[prevV * 2 + 1];
      const la1 = sec.roadLatLon[curV * 2];
      const lo1 = sec.roadLatLon[curV * 2 + 1];
      accKm += haversineKm(la0, lo0, la1, lo1);

      const k = `${Math.round(la1 * 100000)},${Math.round(lo1 * 100000)}`;
      const isJunction = i === r.ptCount - 1 || (vertCounts.get(k) || 0) > 1;
      if (isJunction && accKm > 0.0005) {
        const vNode = getNode(la1, lo1);
        if (uNode !== vNode) {
          const vStart = r.startVert + segStartI;
          const vEnd = curV;
          if (r.oneway >= 0) {
            const nxt = Math.min(vEnd, vStart + 1);
            const prv = Math.max(vStart, vEnd - 1);
            const eObj: StreetEdge = {
              edgeId: allEdges.length,
              from: uNode,
              to: vNode,
              wayIdx,
              fromVert: vStart,
              toVert: vEnd,
              stepDir: 1,
              distKm: accKm,
              enterBrg: initialBearingDeg(sec.roadLatLon[vStart * 2], sec.roadLatLon[vStart * 2 + 1], sec.roadLatLon[nxt * 2], sec.roadLatLon[nxt * 2 + 1]),
              exitBrg: initialBearingDeg(sec.roadLatLon[prv * 2], sec.roadLatLon[prv * 2 + 1], sec.roadLatLon[vEnd * 2], sec.roadLatLon[vEnd * 2 + 1]),
            };
            allEdges.push(eObj);
            adj[uNode].push(eObj);
          }
          if (r.oneway <= 0) {
            const nxt = Math.max(vStart, vEnd - 1);
            const prv = Math.min(vEnd, vStart + 1);
            const eObj: StreetEdge = {
              edgeId: allEdges.length,
              from: vNode,
              to: uNode,
              wayIdx,
              fromVert: vEnd,
              toVert: vStart,
              stepDir: -1,
              distKm: accKm,
              enterBrg: initialBearingDeg(sec.roadLatLon[vEnd * 2], sec.roadLatLon[vEnd * 2 + 1], sec.roadLatLon[nxt * 2], sec.roadLatLon[nxt * 2 + 1]),
              exitBrg: initialBearingDeg(sec.roadLatLon[prv * 2], sec.roadLatLon[prv * 2 + 1], sec.roadLatLon[vStart * 2], sec.roadLatLon[vStart * 2 + 1]),
            };
            allEdges.push(eObj);
            adj[vNode].push(eObj);
          }
        }
        uNode = vNode;
        segStartI = i;
        accKm = 0;
      }
    }
  });

  // Intersection controls come ONLY from surveyed OSM nodes (highway=stop|traffic_signals|give_way), snapped to the
  // nearest graph junction within 25 m. Sectors that were never surveyed keep every node at 0 (unknown) — nothing is
  // inferred from road class, lane count or degree any more.
  const nodeControl = new Uint8Array(lats.length);
  if (sec.controlsSurveyed && sec.controls.length) {
    const cell = new Map<string, number[]>();
    const ck = (la: number, lo: number) => `${Math.round(la * 2000)}:${Math.round(lo * 2000)}`;
    for (let i = 0; i < lats.length; i++) { const k = ck(lats[i], lons[i]); const arr = cell.get(k); if (arr) arr.push(i); else cell.set(k, [i]); }
    for (const c of sec.controls) {
      const base = c.kind & 7;
      if (base !== 1 && base !== 2 && base !== 4 && base !== 3) continue;
      let best = -1, bestD = 25;
      const la0 = Math.round(c.lat * 2000), lo0 = Math.round(c.lon * 2000);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const arr = cell.get(`${la0 + dy}:${lo0 + dx}`);
        if (!arr) continue;
        for (const i of arr) { const d = haversineKm(lats[i], lons[i], c.lat, c.lon) * 1000; if (d < bestD) { bestD = d; best = i; } }
      }
      if (best < 0 || adj[best].length < 3) continue; // a signal mid-block (crossing) is not an intersection control
      const v = base === 2 ? 2 : base === 3 ? 3 : 1;
      if (nodeControl[best] < v || v === 2) nodeControl[best] = v; // signal outranks stop/yield at the same junction
    }
  }

  const graph: SectorGraph = {
    nodeLat: new Float32Array(lats),
    nodeLon: new Float32Array(lons),
    nodeControl,
    adj,
    edges: allEdges,
  };
  graphCache.set(sec.id, graph);
  return graph;
}

/**
 * Only current, located DOT road incidents can affect street-edge costs.
 */
function incidentNearEdge(
  sec: DecodedAdvOsmSector,
  e: StreetEdge,
  liveTraffic?: TrafficIncident[]
): { hit: boolean; delayMin: number } {
  if (!liveTraffic || liveTraffic.length === 0) return { hit: false, delayMin: 0 };
  const r = sec.roads[e.wayIdx];
  let hit = false;
  let delayMin = 0;
  for (const inc of liveTraffic) {
    // Fast bbox reject (~0.25 km ≈ 0.0025 deg)
    if (inc.lat < r.minLat - 0.003 || inc.lat > r.maxLat + 0.003 || inc.lon < r.minLon - 0.004 || inc.lon > r.maxLon + 0.004) {
      continue;
    }
    let edgeHit = false;
    const loIdx = Math.min(e.fromVert, e.toVert);
    const hiIdx = Math.max(e.fromVert, e.toVert);
    for (let v = loIdx; v < hiIdx; v++) {
      const a = { lat: sec.roadLatLon[v * 2], lon: sec.roadLatLon[v * 2 + 1] };
      const b = { lat: sec.roadLatLon[(v + 1) * 2], lon: sec.roadLatLon[(v + 1) * 2 + 1] };
      if (incidentWithinRoadSegmentM(inc, a, b)) { edgeHit = true; break; }
    }
    if (edgeHit) {
      hit = true;
      delayMin += Math.max(0, inc.delayMin || 0);
    }
  }
  return { hit, delayMin };
}

const CLASS_ROUTING_SPEED_KMH: Record<string, number> = {
  A: 92, B: 56, C: 45, D: 40, E: 32, '4': 24, '1': 25, '2': 18,
};

function edgeAllowedAndSpeed(road: DecodedRoadWay, profile: RouteProfile): number {
  const c = road.cls;
  if (profile === 'AUTO_FAST') {
    if (c === '5' || c === '3') return 0; // Disallow footpaths & closed tracks for cars
    const baseSpeed = road.speedKmh > 0 ? road.speedKmh : (CLASS_ROUTING_SPEED_KMH[c] ?? 32);
    const penalty = c === '1' ? 0.52 : c === '2' ? 0.25 : c === '4' ? 0.65 : 1.0;
    return baseSpeed * penalty;
  }
  if (profile === 'ADV_OVERLAND') {
    if (c === '5') return 0;
    // Favor unpaved scenic roads & 4x4 tracks!
    const bonus = c === '1' || c === '2' ? 1.85 : c === 'C' || c === 'D' ? 1.15 : c === 'A' ? 0.65 : 0.9;
    return Math.max(25, road.speedKmh) * bonus;
  }
  // TOPO_TREK (Foot / Hike)
  if (c === 'A' && !road.isLink) return 0; // Keep walkers off interstates
  const walkBonus = c === '5' ? 1.5 : c === '2' || c === '3' || c === '1' ? 1.25 : 0.95;
  return 5.0 * walkBonus;
}

function findCandidateGraphNodes(
  graph: SectorGraph,
  sec: DecodedAdvOsmSector,
  lat: number,
  lon: number,
  profile: RouteProfile,
  maxSnapM = 100,
  limit = 6
): Array<{ node: number; snapM: number; score: number }> {
  const cos = Math.cos((lat * Math.PI) / 180);
  const cands: Array<{ node: number; snapM: number; score: number }> = [];
  for (let i = 0; i < graph.adj.length; i++) {
    const edges = graph.adj[i];
    if (edges.length === 0) continue;
    if (!edges.some((e) => edgeAllowedAndSpeed(sec.roads[e.wayIdx], profile) > 0)) continue;
    const snapM = haversineKm(graph.nodeLat[i], graph.nodeLon[i], lat, lon) * 1000;
    if (snapM > maxSnapM) continue;
    const dLat = graph.nodeLat[i] - lat;
    const dLon = (graph.nodeLon[i] - lon) * cos;
    const distDeg = Math.hypot(dLat, dLon);
    // In AUTO_FAST, avoid snapping onto an adjacent dirt track if a paved carriageway is within ~80m
    const hasPaved = edges.some((e) => 'ABCDE'.includes(sec.roads[e.wayIdx].cls));
    const penalty = profile === 'AUTO_FAST' && !hasPaved ? 0.0009 : 0;
    cands.push({ node: i, snapM, score: distDeg + penalty });
  }
  cands.sort((a, b) => a.score - b.score);
  return cands.slice(0, limit);
}

function findNearestGraphNode(graph: SectorGraph, sec: DecodedAdvOsmSector, lat: number, lon: number, profile: RouteProfile): number {
  return findCandidateGraphNodes(graph, sec, lat, lon, profile, 1e6, 1)[0]?.node ?? -1;
}

export interface SectorHandoffCandidate {
  /** street-graph junction position (real OSM vertex) */
  lat: number;
  lon: number;
  /** metres from the junction to the reference polyline */
  distM: number;
  /** polyline segment index the junction projects onto, and fraction along it */
  segIdx: number;
  t: number;
  /** projected point on the polyline */
  projLat: number;
  projLon: number;
  /** metres along the polyline from `startIdx` to the projection */
  alongM: number;
  /** number of routable street edges meeting here */
  degree: number;
}

/**
 * Real street junctions of a sector that lie within `maxM` of a polyline slice [startIdx, endIdx].
 * Used by the hybrid router to hand off between OSM city streets and the generalized Natural Earth
 * centreline of the same physical road. Only junctions with a routable edge for `profile` are returned.
 */
export function findSectorJunctionsNearPolyline(
  sec: DecodedAdvOsmSector,
  poly: Float32Array,
  stride: number,
  startIdx: number,
  endIdx: number,
  maxM: number,
  profile: RouteProfile
): SectorHandoffCandidate[] {
  const graph = buildSectorGraph(sec);
  if (endIdx <= startIdx) return [];
  const refLat = poly[startIdx * stride];
  const cos = Math.cos((refLat * Math.PI) / 180);
  const toX = (lon: number) => lon * cos * M_PER_DEG_LAT;
  const toY = (lat: number) => lat * M_PER_DEG_LAT;
  const segs: { ax: number; ay: number; bx: number; by: number; len: number; along0: number }[] = [];
  let along = 0;
  for (let i = startIdx; i < endIdx; i++) {
    const ax = toX(poly[i * stride + 1]), ay = toY(poly[i * stride]);
    const bx = toX(poly[(i + 1) * stride + 1]), by = toY(poly[(i + 1) * stride]);
    const len = Math.hypot(bx - ax, by - ay);
    segs.push({ ax, ay, bx, by, len, along0: along });
    along += len;
  }
  const out: SectorHandoffCandidate[] = [];
  for (let n = 0; n < graph.adj.length; n++) {
    const edges = graph.adj[n];
    if (edges.length === 0) continue;
    let degree = 0;
    for (const e of edges) if (edgeAllowedAndSpeed(sec.roads[e.wayIdx], profile) > 0) degree++;
    if (degree === 0) continue;
    const px = toX(graph.nodeLon[n]), py = toY(graph.nodeLat[n]);
    let best = Infinity, bestSeg = -1, bestT = 0;
    for (let s = 0; s < segs.length; s++) {
      const g = segs[s];
      if (g.len === 0) continue;
      let t = ((px - g.ax) * (g.bx - g.ax) + (py - g.ay) * (g.by - g.ay)) / (g.len * g.len);
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = px - (g.ax + t * (g.bx - g.ax)), dy = py - (g.ay + t * (g.by - g.ay));
      const d = Math.hypot(dx, dy);
      if (d < best) { best = d; bestSeg = s; bestT = t; }
    }
    if (bestSeg < 0 || best > maxM) continue;
    const g = segs[bestSeg];
    out.push({
      lat: graph.nodeLat[n],
      lon: graph.nodeLon[n],
      distM: best,
      segIdx: startIdx + bestSeg,
      t: bestT,
      projLat: (g.ay + bestT * (g.by - g.ay)) / M_PER_DEG_LAT,
      projLon: (g.ax + bestT * (g.bx - g.ax)) / (cos * M_PER_DEG_LAT),
      alongM: g.along0 + bestT * g.len,
      degree,
    });
  }
  return out;
}

const M_PER_DEG_LAT = 111_320;

/** Metres from a point to the nearest routable street-graph node of the sector (Infinity when none). */
export function nearestSectorJunctionM(sec: DecodedAdvOsmSector, lat: number, lon: number, profile: RouteProfile): number {
  const graph = buildSectorGraph(sec);
  const n = findNearestGraphNode(graph, sec, lat, lon, profile);
  if (n < 0) return Infinity;
  return haversineKm(graph.nodeLat[n], graph.nodeLon[n], lat, lon) * 1000;
}

function classifyTurnAngle(prevBrg: number, nextBrg: number, isLink: boolean): RouteManeuver['turnType'] {
  const delta = ((nextBrg - prevBrg + 540) % 360) - 180;
  if (isLink && Math.abs(delta) < 55) {
    return delta >= 0 ? 'SLIGHT_RIGHT' : 'SLIGHT_LEFT';
  }
  if (Math.abs(delta) < 20) return 'STRAIGHT';
  if (delta >= 20 && delta < 58) return 'SLIGHT_RIGHT';
  if (delta >= 58) return 'RIGHT';
  if (delta <= -20 && delta > -58) return 'SLIGHT_LEFT';
  return 'LEFT';
}

/**
 * Street-accurate A* route inside an AdvOSM HD Sector!
 * Produces exact curvy road geometry + Garmin Junction View / Lane Assist maneuvers.
 */
export function computeSectorStreetRoute(
  sec: DecodedAdvOsmSector,
  from: { lat: number; lon: number },
  to: { lat: number; lon: number; label: string },
  profile: RouteProfile,
  labOpts?: Partial<JjLabRoutingOptions>,
  routeOpts?: ContinentalRouteOptions
): ComputedRoute | null {
  const t0 = performance.now();
  const opts: JjLabRoutingOptions = { ...DEFAULT_JJ_LAB_ROUTING, ...labOpts };
  const objective = routeOpts?.objective ?? 'FASTEST';
  const avoid = routeOpts?.avoid;
  const trafficActive = Boolean(opts.avoidTraffic || avoid?.avoidTraffic);
  const verifiedIncidents = actionableRoadIncidents(routeOpts?.liveTraffic);
  const hasLabBias =
    opts.maximizeRightTurns ||
    opts.minimizeLeftTurns ||
    opts.maximizeStopSigns ||
    opts.maximizeStopLights;

  const graph = buildSectorGraph(sec);
  const startCands = findCandidateGraphNodes(graph, sec, from.lat, from.lon, profile, 100, 6);
  const goalCands = findCandidateGraphNodes(graph, sec, to.lat, to.lon, profile, 100, 6);
  if (startCands.length === 0 || goalCands.length === 0) return null;

  const E = graph.edges.length;
  const gEdge = new Float32Array(E);
  const fEdge = new Float32Array(E);
  const prevEdge = new Int32Array(E);
  const closedEdge = new Uint8Array(E);
  const maxHeuristicKmh = profile === 'TOPO_TREK' ? 12 : hasLabBias ? 225 : 120;
  const heap: number[] = [];
  const push = (eid: number) => {
    heap.push(eid);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (fEdge[heap[i]] < fEdge[heap[p]]) {
        const tmp = heap[i];
        heap[i] = heap[p];
        heap[p] = tmp;
        i = p;
      } else break;
    }
  };
  const pop = (): number => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      while (true) {
        const l = i * 2 + 1;
        const r = l + 1;
        let s = i;
        if (l < heap.length && fEdge[heap[l]] < fEdge[heap[s]]) s = l;
        if (r < heap.length && fEdge[heap[r]] < fEdge[heap[s]]) s = r;
        if (s !== i) {
          const tmp = heap[i];
          heap[i] = heap[s];
          heap[s] = tmp;
          i = s;
        } else break;
      }
    }
    return top;
  };

  const baseEdgeCost = (e: StreetEdge): number => {
    const road = sec.roads[e.wayIdx];
    let effKmh = edgeAllowedAndSpeed(road, profile);
    if (effKmh <= 0) return Infinity;
    if ((opts.avoidUnpaved || avoid?.avoidUnpaved) && (road.cls === '1' || road.cls === '2')) {
      effKmh *= 0.12;
    }
    if (avoid?.avoidHighways && road.cls === 'A') {
      effKmh *= 0.08;
    }
    let c =
      objective === 'SHORTEST'
        ? e.distKm / 90
        : objective === 'LOWEST_FUEL'
          ? (e.distKm / Math.min(effKmh, 85)) * (road.cls === '1' || road.cls === '2' ? 1.25 : 1.0)
          : e.distKm / effKmh;
    if (trafficActive) {
      const inc = incidentNearEdge(sec, e, verifiedIncidents);
      if (inc.hit) c *= 3.5;
    }
    return c;
  };

  let startNode = startCands[0].node;
  let goalNode = goalCands[0].node;
  let startSnapM = startCands[0].snapM;
  let endSnapM = goalCands[0].snapM;
  let bestGoalEdge = -1;
  let statesExpanded = 0;
  const avoidedIncidentEdges = new Set<number>();

  // Try nearest snap pair first; if a one-way stub or isolated divider prevents reaching the goal,
  // try the next closest real OSM intersection within 100 m (never inventing off-road connections).
  const goalSet = new Set(goalCands.map((g) => g.node));
  const targetLat = graph.nodeLat[goalCands[0].node];
  const targetLon = graph.nodeLon[goalCands[0].node];

  for (const sc of startCands) {
    if (goalSet.has(sc.node) && goalCands.length === 1) continue;
    gEdge.fill(Infinity);
    fEdge.fill(Infinity);
    prevEdge.fill(-1);
    closedEdge.fill(0);
    heap.length = 0;
    statesExpanded = 0;
    avoidedIncidentEdges.clear();
    startNode = sc.node;
    startSnapM = sc.snapM;

    for (const e0 of graph.adj[startNode]) {
      const c0 = baseEdgeCost(e0);
      if (!Number.isFinite(c0)) continue;
      if (trafficActive && verifiedIncidents.length) {
        const inc = incidentNearEdge(sec, e0, verifiedIncidents);
        if (inc.hit && !avoidedIncidentEdges.has(e0.wayIdx)) {
          avoidedIncidentEdges.add(e0.wayIdx);
        }
      }
      gEdge[e0.edgeId] = c0;
      fEdge[e0.edgeId] =
        c0 + haversineKm(graph.nodeLat[e0.to], graph.nodeLon[e0.to], targetLat, targetLon) / maxHeuristicKmh;
      push(e0.edgeId);
    }

    while (heap.length > 0) {
      const curEid = pop();
      if (closedEdge[curEid]) continue;
      closedEdge[curEid] = 1;
      statesExpanded++;

      const curE = graph.edges[curEid];
      if (goalSet.has(curE.to) && curE.to !== startNode) {
        bestGoalEdge = curEid;
        goalNode = curE.to;
        endSnapM = goalCands.find((g) => g.node === curE.to)?.snapM ?? goalCands[0].snapM;
        break;
      }

      const u = curE.to;
      const uCtrl = graph.nodeControl[u];
      const prevBrg = curE.exitBrg;
      const outEdges = graph.adj[u];

      for (let ei = 0; ei < outEdges.length; ei++) {
        const nxtE = outEdges[ei];
        if (closedEdge[nxtE.edgeId]) continue;

        let stepCost = baseEdgeCost(nxtE);
        if (!Number.isFinite(stepCost)) continue;
        const nxtRoad = sec.roads[nxtE.wayIdx];
        if (trafficActive && verifiedIncidents.length) {
          const inc = incidentNearEdge(sec, nxtE, verifiedIncidents);
          if (inc.hit && !avoidedIncidentEdges.has(nxtE.wayIdx)) {
            avoidedIncidentEdges.add(nxtE.wayIdx);
          }
        }

        const delta = ((nxtE.enterBrg - prevBrg + 540) % 360) - 180;
        const absDelta = Math.abs(delta);
        const isUTurn = nxtE.to === curE.from || absDelta > 155;
        const isRightTurn = delta >= 28 && delta <= 145;
        const isLeftTurn = delta <= -28 && delta >= -145;

        let turnPenaltyHr = 0;
        if (profile !== 'TOPO_TREK') {
          if (isUTurn) turnPenaltyHr = 45 / 3600;
          else if (isLeftTurn) turnPenaltyHr = 11 / 3600;
          else if (isRightTurn) turnPenaltyHr = 4.5 / 3600;
          else if (absDelta >= 20) turnPenaltyHr = 2 / 3600;
        }

        if (!opts.maximizeStopSigns && uCtrl === 1) turnPenaltyHr += 7 / 3600;
        if (!opts.maximizeStopLights && uCtrl === 2) turnPenaltyHr += 14 / 3600;

        if (opts.minimizeLeftTurns && isLeftTurn) {
          stepCost = stepCost * 2.1 + 30 / 3600;
        }
        if (opts.maximizeRightTurns) {
          if (isRightTurn) stepCost *= 0.52;
          else if (isLeftTurn) stepCost = stepCost * 1.65 + 15 / 3600;
          else stepCost *= 1.18;
        }

        const destCtrl = graph.nodeControl[nxtE.to];
        if (opts.maximizeStopSigns) {
          if (destCtrl === 1) stepCost *= 0.46;
          else if (nxtRoad.cls === 'A') stepCost *= 2.4;
          else stepCost *= 1.22;
        }
        if (opts.maximizeStopLights) {
          if (destCtrl === 2) stepCost *= 0.48;
          else if (nxtRoad.cls === 'A' && !nxtRoad.isLink) stepCost *= 2.1;
          else stepCost *= 1.18;
        }

        const tentative = gEdge[curEid] + Math.max(0.00001, stepCost + turnPenaltyHr);
        if (tentative < gEdge[nxtE.edgeId]) {
          prevEdge[nxtE.edgeId] = curEid;
          gEdge[nxtE.edgeId] = tentative;
          fEdge[nxtE.edgeId] =
            tentative + haversineKm(graph.nodeLat[nxtE.to], graph.nodeLon[nxtE.to], targetLat, targetLon) / maxHeuristicKmh;
          push(nxtE.edgeId);
        }
      }
    }
    if (bestGoalEdge >= 0) break;
  }

  if (bestGoalEdge < 0) return null;

  // Reconstruct directed edge chain from edge-based states
  const chain: Array<{ u: number; edge: StreetEdge }> = [];
  let curEid = bestGoalEdge;
  while (curEid !== -1) {
    const eObj = graph.edges[curEid];
    chain.push({ u: eObj.from, edge: eObj });
    curEid = prevEdge[curEid];
  }
  chain.reverse();
  if (chain.length === 0) return null;

  // Stitch exact street geometry vertices + compute elevation & cumulative km
  const pts: Array<[number, number, number, number]> = [];
  let cumKm = 0;
  let ascentM = 0;
  let descentM = 0;
  let srtmHits = 0;
  let terrariumHits = 0;
  let totalEleChecks = 0;

  const pushPt = (lat: number, lon: number) => {
    const srtm = demElevation(lat, lon);
    const terr = srtm === null ? cachedRealElevation(lat, lon) : null;
    totalEleChecks++;
    if (srtm !== null) srtmHits++;
    else if (terr !== null) terrariumHits++;
    const ele = srtm !== null ? Math.round(srtm) : terr !== null ? Math.round(terr) : sampleOfflineElevationMeters(lat, lon);
    if (pts.length > 0) {
      const prev = pts[pts.length - 1];
      const d = haversineKm(prev[0], prev[1], lat, lon);
      if (d < 0.0004) return;
      cumKm += d;
      const dE = ele - prev[2];
      if (dE > 0) ascentM += dE;
      else descentM += -dE;
    }
    pts.push([lat, lon, ele, cumKm]);
  };

  for (const step of chain) {
    const { fromVert, toVert, stepDir } = step.edge;
    for (let v = fromVert; stepDir > 0 ? v <= toVert : v >= toVert; v += stepDir) {
      pushPt(sec.roadLatLon[v * 2], sec.roadLatLon[v * 2 + 1]);
    }
  }

  // Consolidate maneuvers wherever road identity changes or a ramp/significant turn occurs!
  const maneuvers: RouteManeuver[] = [];
  let totalMin = 0;

  const roadDisplayName = (r: DecodedRoadWay, wayIdx: number): string => {
    if (r.ref && r.name) return `${r.ref} (${r.name})`;
    if (r.ref) return r.ref;
    if (r.name) return r.name;
    if (r.osmId !== undefined) return roadLabel('', '', r.osmId, 'Road');
    return `Road [sector ${sec.id}:${wayIdx + 1}] (name not recorded; OSM ID unavailable)`;
  };

  const firstRoad = sec.roads[chain[0].edge.wayIdx];
  let groupStartKm = 0;
  let groupDistKm = 0;
  let groupStartLat = graph.nodeLat[chain[0].u];
  let groupStartLon = graph.nodeLon[chain[0].u];
  let curRoad = firstRoad;

  const edgeBearing = (st: { edge: StreetEdge }): number => {
    const v0 = st.edge.fromVert;
    const v1 = st.edge.toVert;
    return initialBearingDeg(
      sec.roadLatLon[v0 * 2],
      sec.roadLatLon[v0 * 2 + 1],
      sec.roadLatLon[v1 * 2],
      sec.roadLatLon[v1 * 2 + 1]
    );
  };

  const firstLabel = roadDisplayName(firstRoad, chain[0].edge.wayIdx);
  maneuvers.push({
    stepIndex: 0,
    nodeId: chain[0].u,
    nodeName: firstLabel,
    instruction: `Depart on ${firstLabel}`,
    turnType: 'START',
    roadName: firstLabel,
    roadClass: firstRoad.cls,
    legDistanceKm: 0,
    cumulativeDistanceKm: 0,
    etaMinutes: 0,
    lat: groupStartLat,
    lon: groupStartLon,
    ele: sampleOfflineElevationMeters(groupStartLat, groupStartLon),
    warnings: firstRoad.warn ? [firstRoad.warn] : [],
    regionPack: 'Custom_GPX',
    shieldRef: firstRoad.ref || undefined,
    ...laneFieldsFor(firstRoad, chain[0].edge.stepDir),
    // The encoded speed is a class-based routing estimate, not a posted limit.
    speedLimitKmh: undefined,
    departBearingDeg: Math.round(edgeBearing(chain[0])),
  });

  let runKm = 0;
  for (let i = 0; i < chain.length; i++) {
    const st = chain[i];
    const r = sec.roads[st.edge.wayIdx];
    const legMin = (st.edge.distKm / Math.max(4, profile === 'TOPO_TREK' ? 4.8 : r.speedKmh * 0.85)) * 60;
    totalMin += legMin;
    groupDistKm += st.edge.distKm;
    runKm += st.edge.distKm;

    if (i < chain.length - 1) {
      const nextSt = chain[i + 1];
      const nextR = sec.roads[nextSt.edge.wayIdx];
      const prevLabel = roadDisplayName(curRoad, st.edge.wayIdx);
      const nextLabel = roadDisplayName(nextR, nextSt.edge.wayIdx);
      const brgIn = edgeBearing(st);
      const brgOut = edgeBearing(nextSt);
      const angleDelta = Math.abs(((brgOut - brgIn + 540) % 360) - 180);

      const enteredRamp = !curRoad.isLink && nextR.isLink;
      const exitedRamp = curRoad.isLink && !nextR.isLink;
      const nameChanged = prevLabel !== nextLabel && groupDistKm >= 0.04;
      const sharpSameRoadTurn = angleDelta >= 52 && groupDistKm >= 0.08;

      if (enteredRamp || exitedRamp || nameChanged || sharpSameRoadTurn) {
        maneuvers[maneuvers.length - 1].legDistanceKm = Math.round(groupDistKm * 100) / 100;
        const turnType = classifyTurnAngle(brgIn, brgOut, nextR.isLink);
        const turnLat = graph.nodeLat[nextSt.u];
        const turnLon = graph.nodeLon[nextSt.u];

        // "Through" board text only when the continuing way carries a surveyed OSM destination tag.
        let throughSign = '';
        for (const alt of graph.adj[nextSt.u]) {
          if (alt.wayIdx === nextSt.edge.wayIdx) continue;
          const altR = sec.roads[alt.wayIdx];
          if (altR.dest) { throughSign = altR.dest; break; }
        }

        const isJunctionRamp =
          enteredRamp ||
          exitedRamp ||
          curRoad.cls === 'A' ||
          nextR.cls === 'A' ||
          (curRoad.lanes >= 2 && (curRoad.cls === 'B' || nextR.cls === 'B'));

        // Sign text is OSM `destination` / `destination:ref` only — never the road name dressed up as a sign.
        const signDest = nextR.dest || undefined;
        const exitTag = nextR.exitRef || curRoad.exitRef || undefined;
        const signSource: RouteManeuver['signSource'] = nextR.dest ? 'OSM_DESTINATION' : exitTag ? 'OSM_EXIT' : 'NONE';
        const verb = enteredRamp
          ? exitTag
            ? `Take Exit ${exitTag}`
            : `Take ramp`
          : turnType === 'STRAIGHT'
            ? 'Continue'
            : `Turn ${turnType.toLowerCase().replace('_', ' ')}`;

        const destClean = nextR.dest ? nextR.dest.split('•').pop()?.trim() : '';
        const instruction = nextLabel.startsWith('Ramp toward ')
          ? `${verb} ${nextLabel.replace(/^Ramp /, '')}`
          : `${verb} onto ${nextLabel}${destClean && !nextLabel.includes(destClean) ? ` toward ${destClean}` : ''}`;

        const jcvKind: RouteManeuver['jcvKind'] =
          enteredRamp || exitedRamp
            ? turnType === 'SLIGHT_LEFT' || turnType === 'SLIGHT_RIGHT'
              ? curRoad.cls === 'A' && nextR.isLink && !exitTag
                ? 'HIGHWAY_SPLIT'
                : 'FREEWAY_EXIT'
              : 'FREEWAY_EXIT'
            : curRoad.cls === 'A' || nextR.cls === 'A'
              ? turnType === 'STRAIGHT'
                ? 'STRAIGHT'
                : 'HIGHWAY_SPLIT'
              : turnType === 'STRAIGHT'
                ? 'STRAIGHT'
                : 'URBAN_TURN';

        maneuvers.push({
          stepIndex: maneuvers.length,
          nodeId: nextSt.u,
          nodeName: nextLabel,
          instruction,
          turnType,
          roadName: nextLabel,
          roadClass: nextR.cls,
          legDistanceKm: 0,
          cumulativeDistanceKm: Math.round(runKm * 1000) / 1000,
          etaMinutes: Math.round(totalMin),
          lat: turnLat,
          lon: turnLon,
          ele: sampleOfflineElevationMeters(turnLat, turnLon),
          warnings: nextR.warn ? [nextR.warn] : [],
          regionPack: 'Custom_GPX',
          jcvKind,
          shieldRef: nextR.ref || curRoad.ref || undefined,
          exitRef: exitTag,
          signboardDest: signDest,
          signSource,
          throughSignDest: throughSign || undefined,
          ...laneFieldsFor(curRoad, st.edge.stepDir),
          isJunctionRamp,
          speedLimitKmh: undefined,
          approachBearingDeg: Math.round(brgIn),
          departBearingDeg: Math.round(brgOut),
        });

        curRoad = nextR;
        groupStartKm = runKm;
        groupDistKm = 0;
      }
    }
  }

  maneuvers[maneuvers.length - 1].legDistanceKm = Math.round((cumKm - groupStartKm) * 100) / 100;
  const endPt = pts[pts.length - 1];
  maneuvers.push({
    stepIndex: maneuvers.length,
    nodeId: goalNode,
    nodeName: to.label,
    instruction: `Arrive at ${to.label}`,
    turnType: 'ARRIVE',
    roadName: to.label,
    roadClass: curRoad.cls,
    legDistanceKm: 0,
    cumulativeDistanceKm: Math.round(cumKm * 1000) / 1000,
    etaMinutes: Math.max(1, Math.round(totalMin)),
    lat: endPt[0],
    lon: endPt[1],
    ele: endPt[2],
    warnings: [],
    regionPack: 'Custom_GPX',
  });

  const polyline = new Float32Array(pts.length * 4);
  for (let i = 0; i < pts.length; i++) {
    polyline[i * 4] = pts[i][0];
    polyline[i * 4 + 1] = pts[i][1];
    polyline[i * 4 + 2] = pts[i][2];
    polyline[i * 4 + 3] = pts[i][3];
  }

  // Compute real Route Analytics for JJ's Lab & Stats page
  let rightTurns = 0;
  let leftTurns = 0;
  let stopSigns = 0;
  let stopLights = 0;
  let insideLaneSavedM = 0;
  const visitedCtrl = new Set<number>();
  const incidentWaysOnRoute = new Set<number>();

  for (let i = 0; i < chain.length; i++) {
    const st = chain[i];
    const r = sec.roads[st.edge.wayIdx];
    if (trafficActive && verifiedIncidents.length) {
      if (incidentNearEdge(sec, st.edge, verifiedIncidents).hit) {
        incidentWaysOnRoute.add(st.edge.wayIdx);
      }
    }
    const toNode = st.edge.to;
    if (!visitedCtrl.has(toNode)) {
      visitedCtrl.add(toNode);
      if (graph.nodeControl[toNode] === 1) stopSigns++;
      else if (graph.nodeControl[toNode] === 2) stopLights++;
    }
    if (i > 0) {
      const b0 = edgeBearing(chain[i - 1]);
      const b1 = edgeBearing(st);
      const delta = ((b1 - b0 + 540) % 360) - 180;
      if (delta >= 28 && delta <= 145) rightTurns++;
      else if (delta <= -28 && delta >= -145) leftTurns++;
      if (opts.hugInsideLane && chain[i - 1].edge.wayIdx !== st.edge.wayIdx) {
        insideLaneSavedM += computeInsideLaneTurnSavedM(Math.abs(delta), r.lanes);
      }
    }
    if (opts.hugInsideLane) {
      const { fromVert, toVert, stepDir } = st.edge;
      const steps = Math.abs(toVert - fromVert);
      for (let s = 1; s < steps; s++) {
        const va = fromVert + (s - 1) * stepDir;
        const vb = fromVert + s * stepDir;
        const vc = fromVert + (s + 1) * stepDir;
        const bA = initialBearingDeg(sec.roadLatLon[va * 2], sec.roadLatLon[va * 2 + 1], sec.roadLatLon[vb * 2], sec.roadLatLon[vb * 2 + 1]);
        const bB = initialBearingDeg(sec.roadLatLon[vb * 2], sec.roadLatLon[vb * 2 + 1], sec.roadLatLon[vc * 2], sec.roadLatLon[vc * 2 + 1]);
        const bend = Math.abs(((bB - bA + 540) % 360) - 180);
        if (bend >= 25) insideLaneSavedM += computeInsideLaneTurnSavedM(bend, r.lanes);
      }
    }
  }

  let avoidedSegs = 0;
  if (trafficActive && verifiedIncidents.length) {
    for (const wIdx of avoidedIncidentEdges) {
      if (!incidentWaysOnRoute.has(wIdx)) avoidedSegs++;
    }
  }
  const liveLoadedCount = verifiedIncidents.length;
  const analytics: RouteAnalytics = {
    rightTurns,
    leftTurns,
    stopSigns,
    stopLights,
    controlsSurveyed: sec.controlsSurveyed,
    trafficSegmentsAvoided: avoidedSegs,
    trafficMinutesSaved: 0,
    insideLaneSavedM: Math.round(insideLaneSavedM * 10) / 10,
    trafficNotice:
      liveLoadedCount === 0
        ? 'No current DOT road incidents loaded; weather/cached alerts do not trigger traffic avoidance.'
        : `${liveLoadedCount} current DOT incident(s) checked within 250 m. Delay savings are not measured; nearby parallel roads may be affected.`,
  };

  const hasSrtm = totalEleChecks > 0 && srtmHits === totalEleChecks;
  const hasRealDem = totalEleChecks > 0 && (srtmHits + terrariumHits) === totalEleChecks;

  const t1 = performance.now();
  const routeObj: ComputedRoute = {
    originId: 0,
    destinationId: 0,
    profile,
    objective,
    avoid: { ...DEFAULT_AVOID_OPTIONS, ...avoid },
    kind: 'GRAPH',
    destLabel: to.label,
    destLat: endPt[0],
    destLon: endPt[1],
    totalDistanceKm: cumKm,
    totalDurationMin: Math.max(1, Math.round(totalMin)),
    totalAscentM: Math.round(ascentM),
    totalDescentM: Math.round(descentM),
    computeTimeMs: Math.round((t1 - t0) * 100) / 100,
    ramUsedBytes: polyline.byteLength,
    crossedRegions: [],
    polyline,
    pointCount: pts.length,
    maneuvers,
    upAhead: computeUpAheadAlerts(pts[0][0], pts[0][1], maneuvers[0].departBearingDeg ?? 0, maneuvers),
    analytics,
    diagnostics: {
      algorithm: 'EDGE_BASED_ASTAR',
      statesExpanded,
      roadFollowPct: 100,
      offRoadConnectorKm: 0,
      isOnlineFetched: false,
      startSnapM,
      endSnapM,
      elevationComplete: hasRealDem,
      elevationSource: hasSrtm ? 'SRTM_HGT' : hasRealDem ? 'TERRARIUM_DEM' : 'HYPSOMETRIC_MODEL',
      sourceLabel: 'On-Device Edge-A* (100% Streets)',
    },
  };
  const stopPlan = planRouteStops(routeObj, routeOpts?.vehicle ?? DEFAULT_VEHICLE);
  routeObj.plannedStops = stopPlan.stops;
  routeObj.estimatedFuelUsed = stopPlan.totalFuelUsed;
  return routeObj;
}

// ---------------------------------------------------------------------------
// Curated Live-Action Demo Scenarios (Real Street Routing + Junction View + 3D)
// ---------------------------------------------------------------------------
export const BUILTIN_DEMO_SCENARIOS: DemoScenario[] = [
  {
    id: 'demo-golden-jcv',
    title: 'Golden US-6 → Downtown & CO-58',
    subtitle: 'US-6 Exit Ramps • Lane Guidance • 3D Town Buildings',
    sectorId: 'golden_i70',
    profile: 'AUTO_FAST',
    from: { lat: 39.72532, lon: -105.20062, label: 'US-6 / C-470 Approach' },
    to: { lat: 39.7568, lon: -105.2212, label: 'Downtown Golden (Washington Ave)' },
    default3d: true,
  },
  {
    id: 'demo-houston-zumo',
    title: 'Houston I-45 / I-610 Flyover (AdvOSM HD)',
    subtitle: 'AdvOSM Zumo Ref 29.6257,-95.2210 • Multi-Lane Interchange',
    sectorId: 'houston_hd',
    profile: 'AUTO_FAST',
    from: { lat: 29.6155, lon: -95.2145, label: 'I-45 Gulf Freeway North' },
    to: { lat: 29.6382, lon: -95.2345, label: 'Airport Blvd / Broadway District' },
    default3d: true,
  },
  {
    id: 'demo-cripple-adv',
    title: 'Cripple Creek → Victor Overland 4x4',
    subtitle: 'AdvOSM Flagship 38.7484,-105.0404 • Unpaved Tracks & Structures',
    sectorId: 'cripple_creek',
    profile: 'ADV_OVERLAND',
    from: { lat: 38.7468, lon: -105.1782, label: 'Cripple Creek Bennett Ave' },
    to: { lat: 38.7135, lon: -105.1398, label: 'Victor Historic Mining District' },
    default3d: true,
  },
  {
    id: 'demo-sf-urban',
    title: 'San Francisco I-280 → Cesar Chavez',
    subtitle: 'AdvOSM CA Ref 37.7444,-122.3907 • Split Ramps & Urban 3D',
    sectorId: 'sf_hd',
    profile: 'AUTO_FAST',
    from: { lat: 37.73554, lon: -122.4057, label: 'I-280 Southern Embarcadero Fwy' },
    to: { lat: 37.7501, lon: -122.3878, label: 'Third St Waterfront District' },
    default3d: true,
  },
  {
    id: 'detail-golden-lanes',
    title: 'Golden · Recorded OSM lanes',
    subtitle: '19th Street → West 16th Avenue · detailed offline graph and directional lane markings',
    sectorId: 'golden_i70',
    profile: 'AUTO_FAST',
    from: { lat: 39.7464427, lon: -105.2218672, label: '19th Street, Golden' },
    to: { lat: 39.7423381, lon: -105.1955313, label: 'West 16th Avenue, Golden' },
    default3d: true,
  },
  {
    id: 'detail-greenlevel', title: 'Green Level Church · Route controls',
    subtitle: 'Cary, NC · actual street geometry and mapped OSM signals and stops',
    sectorId: 'greenlevel', profile: 'AUTO_FAST', default3d: true,
    from: { lat:35.7851704, lon:-78.9036471, label:'Green Level Church Road south' },
    to: { lat:35.8047799, lon:-78.9020054, label:'Green Level Church Road north' },
  },
  {
    id: 'detail-cary-roundabout',
    title: 'Cary, NC · Mapped Roundabout (OSM)',
    subtitle: 'Cameron Pond → Parkman Grant · real OSM roundabout exit & 1-per-crossroad signage',
    sectorId: 'cary-nc540',
    profile: 'AUTO_FAST',
    from: { lat: 35.8199348, lon: -78.8898001, label: 'Cameron Pond Dr, Cary' },
    to: { lat: 35.8198837, lon: -78.886711, label: 'Parkman Grant Dr, Cary' },
    default3d: true,
  },
  {
    id: 'detail-morrisville-scene',
    title: 'Davis Drive · Source footprints',
    subtitle: 'Screenshot area · real OSM footprints over aerial imagery; unknown heights stay flat',
    sectorId: 'morrisville-davis', profile: 'AUTO_FAST',
    from: { lat: 35.831, lon: -78.8565, label: 'Ruthwin Drive, Cary' },
    to: { lat: 35.8345055, lon: -78.8577755, label: "Toyar’s BBQ & Hotpot Restaurant" },
    default3d: true,
  },
];
