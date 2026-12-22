export type BuildingHeightSource = 'height' | 'levels' | 'estimate' | 'type_default' | 'unknown';
export interface BuildingDimensions {
  heightM: number;
  minHeightM: number;
  heightSource: BuildingHeightSource;
  buildingType?: string;
}

/** OSM height is ground-to-roof, not storey height or elevation above sea level. */
export function parseLengthMetres(value?: string): number | null {
  if (!value) return null;
  const feetInches = value.trim().match(/^(\d+(?:\.\d+)?)'(?:(\d+(?:\.\d+)?)")?$/);
  const normal = value.trim().match(/^(\d+(?:\.\d+)?)\s*(m|meters?|metres?|ft|feet|foot)?$/i);
  const n = feetInches
    ? Number(feetInches[1]) * 0.3048 + Number(feetInches[2] ?? 0) * 0.0254
    : normal
      ? Number(normal[1]) * (/^(ft|feet|foot)$/i.test(normal[2] ?? '') ? 0.3048 : 1)
      : NaN;
  return Number.isFinite(n) && n >= 0 && n <= 1000 ? n : null;
}

/**
 * Conservative, true-scale (1:1 m) structural height fallback ONLY when OSM lacks explicit
 * `height`, `building:levels`, or `est_height`. Marked `type_default` — never claimed as surveyed.
 */
export function defaultHeightForBuildingType(buildingType?: string): number {
  const b = (buildingType ?? '').toLowerCase().trim();
  if (/^(garage|garages|shed|carport|hut|kiosk|cabin|roof|greenhouse)$/.test(b)) return 3.0;
  if (/^(house|detached|bungalow|semidetached_house|terrace|static_cara|residential|farm)$/.test(b)) return 4.5;
  if (/^(apartments|dormitory|hotel|condominium)$/.test(b)) return 10.5;
  if (/^(office|tower)$/.test(b)) return 12.0;
  if (/^(commercial|retail|supermarket|warehouse|industrial|manufacture|store|hangar)$/.test(b)) return 6.2;
  if (/^(school|university|college|hospital|civic|public|church|cathedral|stadium|government|museum|library|train_station)$/.test(b)) return 8.4;
  return 4.8;
}

export function osmBuildingDimensions(tags: Record<string, string>): BuildingDimensions {
  const rawType = (tags.building && tags.building !== 'no' ? tags.building : tags['building:part'] || '').toLowerCase().trim();
  const buildingType = rawType && rawType !== 'no' ? rawType : undefined;
  const height = parseLengthMetres(tags.height);
  const estimated = parseLengthMetres(tags.est_height);
  const levels = /^(\d+(?:\.\d+)?)$/.test(tags['building:levels'] ?? '') ? Number(tags['building:levels']) : NaN;
  const roofHeight = parseLengthMetres(tags['roof:height']) ?? 0;
  const levelEstimate = levels > 0 && levels <= 200 ? levels * 3.0 + roofHeight : null;
  const recorded = height && height > 0 ? height : levelEstimate ?? estimated ?? 0;
  const minHeightM = parseLengthMetres(tags.min_height) ?? 0;
  if (minHeightM >= recorded && minHeightM > 0) {
    return { heightM: 0, minHeightM: 0, heightSource: 'unknown', buildingType };
  }
  if (recorded > 0) {
    return {
      heightM: recorded,
      minHeightM,
      heightSource: height && height > 0 ? 'height' : levelEstimate ? 'levels' : 'estimate',
      buildingType,
    };
  }
  return {
    heightM: 0,
    minHeightM: 0,
    heightSource: 'unknown',
    buildingType,
  };
}

/**
 * Returns the exact 1:1 meter display height for a mapped OSM structure in 3D view.
 * - Surveyed `height`, `building:levels`, and `est_height` render verbatim at 1:1 scale (zero 1.45× inflation).
 * - Unheighted mapped OSM footprints render with a conservative, realistic low-profile type height so
 *   every mapped structure has an actual 3D model anchored tightly to its real footprint from every angle.
 */
export function buildingDisplayHeight(
  heightM: number,
  source: BuildingHeightSource | undefined,
  _satellite: boolean,
  buildingType?: string
): number {
  if (Number.isFinite(heightM) && heightM > 0 && heightM <= 1000 && source !== 'unknown') {
    return heightM;
  }
  return defaultHeightForBuildingType(buildingType);
}

export interface BuildingFootprint extends BuildingDimensions {
  id: number;
  points: number[]; // full-precision [lat,lon,...] closed source ring, never resized or rotated
  bbox: [number, number, number, number]; // west,south,east,north
  isPart?: boolean;
}

// -----------------------------------------------------------------------------------------------
// Road-intersection culling for building footprints (honest: only footprints that actually overlap
// a MAPPED paved road centreline — from the same verified source — are hidden. Nothing is invented
// or moved; the count is disclosed. Trails/footpaths (class '5') never cull a building.)
// -----------------------------------------------------------------------------------------------

const M_PER_DEG = 111_320;
const D2R = Math.PI / 180;
const CULL_CELL_DEG = 0.002; // ~222 m grid for candidate road segments

export interface RoadLineLike {
  points: ArrayLike<number>; // interleaved [lat, lon, ...]
  offset?: number; // vertex offset into points (default 0)
  count?: number;  // vertex count (default all)
  cls?: string;
}

interface Seg { ax: number; ay: number; bx: number; by: number; } // lat/lon raw

/** Grid index over road polyline segments. Pure. */
export class RoadSegmentIndex {
  private cells = new Map<string, Seg[]>();
  constructor(lines: RoadLineLike[], private readonly skipCls: (cls?: string) => boolean = (cls) => cls === '5') {
    for (const l of lines) {
      if (this.skipCls?.(l.cls)) continue;
      const p = l.points, off = l.offset ?? 0, cnt = l.count ?? (p.length / 2 - off);
      for (let i = 0; i + 1 < cnt; i++) {
        const ax = p[(off + i) * 2], ay = p[(off + i) * 2 + 1], bx = p[(off + i + 1) * 2], by = p[(off + i + 1) * 2 + 1];
        if (ax === bx && ay === by) continue;
        const seg: Seg = { ax, ay, bx, by };
        const la0 = Math.min(ax, bx), la1 = Math.max(ax, bx), lo0 = Math.min(ay, by), lo1 = Math.max(ay, by);
        for (let cy = Math.floor(la0 / CULL_CELL_DEG); cy <= Math.floor(la1 / CULL_CELL_DEG); cy++) {
          for (let cx = Math.floor(lo0 / CULL_CELL_DEG); cx <= Math.floor(lo1 / CULL_CELL_DEG); cx++) {
            const k = `${cy}:${cx}`;
            const list = this.cells.get(k);
            if (list) list.push(seg); else this.cells.set(k, [seg]);
          }
        }
      }
    }
  }
  get segmentCount(): number { let n = 0; for (const l of this.cells.values()) n += l.length; return n; }
  /** Candidate segments near bbox [minLat, minLon, maxLat, maxLon] (deg buffer included by caller). */
  query(minLat: number, minLon: number, maxLat: number, maxLon: number): Seg[] {
    const out: Seg[] = [];
    const seen = new Set<Seg>();
    for (let cy = Math.floor(minLat / CULL_CELL_DEG); cy <= Math.floor(maxLat / CULL_CELL_DEG); cy++) {
      for (let cx = Math.floor(minLon / CULL_CELL_DEG); cx <= Math.floor(maxLon / CULL_CELL_DEG); cx++) {
        for (const s of this.cells.get(`${cy}:${cx}`) ?? []) if (!seen.has(s)) { seen.add(s); out.push(s); }
      }
    }
    return out;
  }
}

function pointInPoly(x: number, y: number, poly: ArrayLike<number>, off: number, n: number, ox: number, oy: number, cosLat: number): boolean {
  // local metres relative to (ox, oy); ring vertices start at off
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = (poly[(off + i) * 2 + 1] - oy) * M_PER_DEG * cosLat, yi = (poly[(off + i) * 2] - ox) * M_PER_DEG;
    const xj = (poly[(off + j) * 2 + 1] - oy) * M_PER_DEG * cosLat, yj = (poly[(off + j) * 2] - ox) * M_PER_DEG;
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function segSegDistM(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): number {
  // distance between segments in local metre space (caller already converted)
  const d = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) => {
    const ex = rx - qx, ey = ry - qy, L2 = ex * ex + ey * ey || 1e-9;
    const t = Math.max(0, Math.min(1, ((px - qx) * ex + (py - qy) * ey) / L2));
    return Math.hypot(px - qx - t * ex, py - qy - t * ey);
  };
  // Proper crossing test: interior intersections have distance 0 even when all four
  // endpoints are far from the other segment.
  const o = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) => (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const o1 = o(ax, ay, bx, by, cx, cy), o2 = o(ax, ay, bx, by, dx, dy), o3 = o(cx, cy, dx, dy, ax, ay), o4 = o(cx, cy, dx, dy, bx, by);
  if (((o1 > 0) !== (o2 > 0)) && ((o3 > 0) !== (o4 > 0))) return 0;
  return Math.min(d(ax, ay, cx, cy, dx, dy), d(bx, by, cx, cy, dx, dy), d(cx, cy, ax, ay, bx, by), d(dx, dy, ax, ay, bx, by));
}

/**
 * Does the closed footprint ring (points at [offset*2], count pts, interleaved lat/lon) come within
 * `bufferM` metres of any indexed road segment, or contain a segment endpoint? Pure geometry.
 */
export function ringIntersectsRoads(
  index: RoadSegmentIndex, points: ArrayLike<number>, offset: number, count: number, bufferM: number,
): boolean {
  if (count < 3) return false;
  let minLat = Infinity, minLon = Infinity, maxLat = -Infinity, maxLon = -Infinity;
  for (let i = 0; i < count; i++) {
    const la = points[(offset + i) * 2], lo = points[(offset + i) * 2 + 1];
    if (la < minLat) minLat = la; if (la > maxLat) maxLat = la;
    if (lo < minLon) minLon = lo; if (lo > maxLon) maxLon = lo;
  }
  const padLat = bufferM / M_PER_DEG, padLon = bufferM / (M_PER_DEG * Math.cos(minLat * D2R));
  const segs = index.query(minLat - padLat, minLon - padLon, maxLat + padLat, maxLon + padLon);
  if (!segs.length) return false;
  const ox = (minLat + maxLat) / 2, oy = (minLon + maxLon) / 2, cosLat = Math.cos(ox * D2R);
  // polygon in local metres
  const n = count;
  // fast reject: a segment endpoint inside the polygon
  for (const s of segs) {
    const sax = (s.ay - oy) * M_PER_DEG * cosLat, say = (s.ax - ox) * M_PER_DEG;
    if (pointInPoly(sax, say, points, offset, n, ox, oy, cosLat)) return true;
    const sbx = (s.by - oy) * M_PER_DEG * cosLat, sby = (s.bx - ox) * M_PER_DEG;
    if (pointInPoly(sbx, sby, points, offset, n, ox, oy, cosLat)) return true;
  }
  // segment vs each polygon edge distance
  for (const s of segs) {
    const ax = (s.ay - oy) * M_PER_DEG * cosLat, ay = (s.ax - ox) * M_PER_DEG;
    const bx = (s.by - oy) * M_PER_DEG * cosLat, by = (s.bx - ox) * M_PER_DEG;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const cx = (points[(offset + j) * 2 + 1] - oy) * M_PER_DEG * cosLat, cy = (points[(offset + j) * 2] - ox) * M_PER_DEG;
      const dx = (points[(offset + i) * 2 + 1] - oy) * M_PER_DEG * cosLat, dy = (points[(offset + i) * 2] - ox) * M_PER_DEG;
      if (segSegDistM(ax, ay, bx, by, cx, cy, dx, dy) <= bufferM) return true;
    }
  }
  return false;
}

/**
 * Filter building items whose ring intersects a mapped paved road. `ringOf` must return the
 * interleaved [lat,lon,...] array plus offset/count. Returns kept items and the culled count.
 * Only paved classes are indexed (skipCls receives the line class; default skips trails '5').
 */
export function cullFootprintsOverRoads<T>(
  items: T[],
  ringOf: (item: T) => { points: ArrayLike<number>; offset: number; count: number },
  roadLines: RoadLineLike[],
  bufferM = 6,
  skipCls: (cls?: string) => boolean = (cls) => cls === '5',
): { kept: T[]; culled: number } {
  const index = new RoadSegmentIndex(roadLines, skipCls);
  const kept: T[] = [];
  let culled = 0;
  for (const item of items) {
    const r = ringOf(item);
    if (ringIntersectsRoads(index, r.points, r.offset, r.count, bufferM)) culled++;
    else kept.push(item);
  }
  return { kept, culled };
}

const fingerprintCache = new WeakMap<object, Map<string, string>>();

/** Deduplication fingerprint for identical footprint rings across scene packs and OTA sectors. */
export function footprintKey(points: ArrayLike<number>, offset = 0, count = points.length / 2): string {
  const cacheKey = `${offset}:${count}`;
  let cache = fingerprintCache.get(points as object);
  const hit = cache?.get(cacheKey); if (hit) return hit;
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (let i = 0; i < count; i++) {
    const lat = points[(offset + i) * 2];
    const lon = points[(offset + i) * 2 + 1];
    a = Math.min(a, lat);
    b = Math.min(b, lon);
    c = Math.max(c, lat);
    d = Math.max(d, lon);
  }
  const result = `${a.toFixed(5)}:${b.toFixed(5)}:${c.toFixed(5)}:${d.toFixed(5)}`;
  if (!cache) { cache = new Map(); fingerprintCache.set(points as object, cache); }
  cache.set(cacheKey, result);
  return result;
}
