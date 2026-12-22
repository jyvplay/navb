import { ADVOSM_EDGES } from '../data/advosmContinentalData';
import { CORRIDOR_ELEVATIONS } from '../data/geo/corridorElevations.generated';
import { CORRIDOR_GEOM_SCALE, CORRIDOR_GEOMETRIES } from '../data/geo/corridorGeometries.generated';
import { CORRIDOR_BOUNDS } from '../data/geo/corridorBounds.generated';
import { mercY } from './viewport';

export interface DecodedCorridorGeom {
  edgeId: number;
  realDistKm: number;
  realDurMin: number;
  isRealRoad: boolean;
  /** Interleaved [lat0, lon0, lat1, lon1, ...] oriented from edge.from -> edge.to */
  latLon: Float32Array;
  /** Precomputed Mercator Y per vertex for zero-trig 2D canvas drawing */
  mercYs: Float32Array;
  pointCount: number;
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

const cache = new Map<number, DecodedCorridorGeom>();
const eleCache = new Map<number, Int16Array>();
const MAX_DECODED_CORRIDORS = 40;
let totalBytes = 0;

function decodeB64Int16(b64: string): Int16Array {
  if (!b64) return new Int16Array(0);
  const bin = atob(b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return new Int16Array(u8.buffer, 0, u8.byteLength >> 1);
}

/**
 * Decodes real OpenStreetMap road geometry for a continental corridor edge once and caches it.
 */
export function getCorridorGeometry(edgeId: number): DecodedCorridorGeom | null {
  const existing = cache.get(edgeId);
  if (existing) {
    cache.delete(edgeId);
    cache.set(edgeId, existing);
    return existing;
  }

  const entry = CORRIDOR_GEOMETRIES[edgeId];
  if (!entry) return null;
  const [sLat, sLon, realDistKm, realDurMin, isRealFlag, b64] = entry;
  const deltas = decodeB64Int16(b64);
  const pairCount = deltas.length >> 1;
  const pointCount = pairCount + 1;
  const latLon = new Float32Array(pointCount * 2);
  const mercYs = new Float32Array(pointCount);

  let curLatQ = Math.round(sLat * CORRIDOR_GEOM_SCALE);
  let curLonQ = Math.round(sLon * CORRIDOR_GEOM_SCALE);
  const inv = 1 / CORRIDOR_GEOM_SCALE;

  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;

  const writePt = (idx: number, la: number, lo: number) => {
    latLon[idx * 2] = la;
    latLon[idx * 2 + 1] = lo;
    mercYs[idx] = mercY(la);
    if (la < minLat) minLat = la;
    if (la > maxLat) maxLat = la;
    if (lo < minLon) minLon = lo;
    if (lo > maxLon) maxLon = lo;
  };

  writePt(0, curLatQ * inv, curLonQ * inv);
  for (let i = 0; i < pairCount; i++) {
    curLatQ += deltas[i * 2];
    curLonQ += deltas[i * 2 + 1];
    writePt(i + 1, curLatQ * inv, curLonQ * inv);
  }

  const decoded: DecodedCorridorGeom = {
    edgeId,
    realDistKm,
    realDurMin,
    isRealRoad: isRealFlag === 1,
    latLon,
    mercYs,
    pointCount,
    minLat,
    maxLat,
    minLon,
    maxLon,
  };
  if (cache.size >= MAX_DECODED_CORRIDORS) {
    const first = cache.keys().next().value;
    if (first !== undefined) {
      const old = cache.get(first)!;
      totalBytes -= old.latLon.byteLength + old.mercYs.byteLength;
      cache.delete(first);
    }
  }
  cache.set(edgeId, decoded);
  totalBytes += latLon.byteLength + mercYs.byteLength;
  return decoded;
}

export function getCorridorGeomBytes(): number {
  return totalBytes;
}

/**
 * Returns real OSM road distance in km for an edge (falls back to table distance if absent).
 */
export function getCorridorRealDistanceKm(edgeId: number, fallbackKm: number): number {
  const entry = CORRIDOR_GEOMETRIES[edgeId];
  return entry && entry[2] > 0 ? entry[2] : fallbackKm;
}

/**
 * Samples real baked Mapzen/SRTM/NED terrain elevation (meters) along a corridor
 * at normalized fraction `frac` (0 = edge.from, 1 = edge.to), or null if absent.
 */
export function sampleCorridorElevationM(edgeId: number, frac: number): number | null {
  let arr = eleCache.get(edgeId);
  if (!arr) {
    const entry = CORRIDOR_ELEVATIONS[edgeId];
    if (!entry) return null;
    arr = decodeB64Int16(entry[1]);
    if (arr.length === 0) return null;
    if (eleCache.size >= 16) {
      const oldest = eleCache.keys().next().value;
      if (oldest !== undefined) eleCache.delete(oldest);
    }
    eleCache.set(edgeId, arr);
  }
  if (arr.length === 1) return arr[0];
  const f = Math.max(0, Math.min(1, frac));
  const pos = f * (arr.length - 1);
  const i0 = Math.floor(pos);
  const i1 = Math.min(arr.length - 1, i0 + 1);
  const t = pos - i0;
  return Math.round(arr[i0] * (1 - t) + arr[i1] * t);
}

export interface CorridorSnap {
  edgeId: number;
  fromNodeId: number;
  toNodeId: number;
  vertexIdx: number;
  snapLat: number;
  snapLon: number;
  distKm: number;
}

/**
 * Reference-map nearest vertex lookup, not a legal road access snap. The exact
 * precomputed bounds avoid decoding every corridor on each 8x demo frame.
 */
export function findNearestCorridorPoint(lat: number, lon: number): CorridorSnap | null {
  let best: CorridorSnap | null = null;
  const cos = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const degToKm = 111.32;

  for (const e of ADVOSM_EDGES) {
    if (e.isFerry) continue;
    const bounds = CORRIDOR_BOUNDS[e.id];
    const radiusKm = Math.min(35, best?.distKm ?? 35);
    if (bounds && (lat < bounds[0] - radiusKm / degToKm || lat > bounds[2] + radiusKm / degToKm ||
        lon < bounds[1] - radiusKm / (degToKm * cos) || lon > bounds[3] + radiusKm / (degToKm * cos))) continue;
    const g = getCorridorGeometry(e.id);
    if (!g || g.pointCount < 2) continue;
    // Fast bbox rejection
    if (best) {
      const bestDeg = best.distKm / degToKm + 0.05;
      if (lat < g.minLat - bestDeg || lat > g.maxLat + bestDeg) continue;
      if (lon < g.minLon - bestDeg / cos || lon > g.maxLon + bestDeg / cos) continue;
    }
    const ll = g.latLon;
    for (let i = 0; i < g.pointCount; i++) {
      const la = ll[i * 2];
      const lo = ll[i * 2 + 1];
      const dKm = Math.hypot((la - lat) * degToKm, (lo - lon) * degToKm * cos);
      if (!best || dKm < best.distKm) {
        best = {
          edgeId: e.id,
          fromNodeId: e.from,
          toNodeId: e.to,
          vertexIdx: i,
          snapLat: la,
          snapLon: lo,
          distKm: dKm,
        };
      }
    }
  }
  return best;
}
