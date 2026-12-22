import { naNaturalText } from '../data/geo/naNatural.generated';
import {
  AIRPORT_POIS,
  CITY_POIS,
  COUNTRY_LABELS,
  EncodedLayer,
  GEO_LAYERS,
  GEO_Q,
  LAKE_LABELS,
  PARK_POIS,
  PEAK_POIS,
  STATE_LABELS,
} from '../data/geo/basemap.generated';
import { ADVOSM_SURFACE_POIS } from '../data/advosmContinentalData';
import { PoiRecord } from '../types/navigation';
import { getAdvOsmRegistryVersion, getSectorStreetPois } from './advosmSectorEngine';
import { mercY } from './viewport';

/** Decoded ring geometry: interleaved [lon, mercY] + per-ring offsets & bounding boxes */
export interface DecodedLayer {
  xy: Float32Array;
  ringStart: Uint32Array;
  ringLen: Uint32Array;
  bbox: Float32Array; // [minLon, minMy, maxLon, maxMy] per ring
  ringCount: number;
  bytes: number;
}

export type GeoLayerName = keyof typeof GEO_LAYERS;

function decodeBase64ToInt16(b64: string): Int16Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Int16Array(bytes.buffer, 0, bytes.length >> 1);
}

function decodeLayer(enc: EncodedLayer): DecodedLayer {
  const raw = decodeBase64ToInt16(enc.s);
  const n = raw.length >> 1;
  const xy = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    xy[i * 2] = raw[i * 2] / GEO_Q;
    xy[i * 2 + 1] = mercY(raw[i * 2 + 1] / GEO_Q);
  }
  const ringCount = enc.p.length;
  const ringStart = new Uint32Array(ringCount);
  const ringLen = new Uint32Array(ringCount);
  const bbox = new Float32Array(ringCount * 4);
  let cursor = 0;
  for (let r = 0; r < ringCount; r++) {
    const len = enc.p[r];
    ringStart[r] = cursor;
    ringLen[r] = len;
    let a = Infinity;
    let b = Infinity;
    let c = -Infinity;
    let d = -Infinity;
    for (let i = cursor; i < cursor + len; i++) {
      const x = xy[i * 2];
      const y = xy[i * 2 + 1];
      if (x < a) a = x;
      if (y < b) b = y;
      if (x > c) c = x;
      if (y > d) d = y;
    }
    bbox[r * 4] = a;
    bbox[r * 4 + 1] = b;
    bbox[r * 4 + 2] = c;
    bbox[r * 4 + 3] = d;
    cursor += len;
  }
  return {
    xy,
    ringStart,
    ringLen,
    bbox,
    ringCount,
    bytes: xy.byteLength + ringStart.byteLength + ringLen.byteLength + bbox.byteLength,
  };
}

const layerCache = new Map<GeoLayerName, DecodedLayer>();

/** Lazy, memoised decode — each layer is decoded at most once per session. */
export function getGeoLayer(name: GeoLayerName): DecodedLayer {
  let l = layerCache.get(name);
  if (!l) {
    l = decodeLayer(GEO_LAYERS[name]);
    layerCache.set(name, l);
  }
  return l;
}

export function getDecodedGeoBytes(): number {
  let total = 0;
  layerCache.forEach((l) => (total += l.bytes));
  return total;
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------
export interface MapLabel {
  text: string;
  short?: string;
  lat: number;
  lon: number;
  my: number;
  rank: number;
  minSpan: number; // visible when zoomDegSpan <= minSpan
  maxSpan: number; // hidden when zoomDegSpan > maxSpan
}

const mk = (
  text: string,
  lat: number,
  lon: number,
  rank: number,
  minSpan: number,
  maxSpan: number,
  short?: string
): MapLabel => ({ text, short, lat, lon, my: mercY(lat), rank, minSpan, maxSpan });

export const CONTINENT_LABELS: MapLabel[] = [
  mk('NORTH AMERICA', 47, -102, 0, 999, 999),
  mk('SOUTH AMERICA', -15, -59, 0, 999, 999),
  mk('EUROPE', 51, 15, 0, 999, 999),
  mk('AFRICA', 5, 20, 0, 999, 999),
  mk('ASIA', 48, 92, 0, 999, 999),
  mk('AUSTRALIA', -25, 134, 0, 999, 999),
  mk('ANTARCTICA', -78, 20, 0, 999, 999),
].map((l) => ({ ...l, minSpan: 999, maxSpan: 999 }));

/** Water body labels: [name, lat, lon, rank(0=ocean,1=sea/gulf,2=bay)] */
const WATER_RAW: Array<[string, number, number, number]> = [
  ['Pacific Ocean', 20, -140, 0],
  ['Pacific Ocean', 0, 170, 0],
  ['Atlantic Ocean', 30, -45, 0],
  ['Atlantic Ocean', -20, -20, 0],
  ['Indian Ocean', -20, 80, 0],
  ['Arctic Ocean', 82, -20, 0],
  ['Southern Ocean', -62, 60, 0],
  ['Gulf of Mexico', 25.3, -90.5, 1],
  ['Caribbean Sea', 15, -75, 1],
  ['Hudson Bay', 60, -86, 1],
  ['Gulf of Alaska', 57, -145, 1],
  ['Bering Sea', 58, -178, 1],
  ['Labrador Sea', 58, -55, 1],
  ['Gulf of California', 27.5, -111.3, 2],
  ['Gulf of Maine', 43, -68.5, 2],
  ['Chesapeake Bay', 37.9, -76.2, 2],
  ['Puget Sound', 47.7, -122.45, 2],
  ['San Francisco Bay', 37.7, -122.25, 2],
  ['Mediterranean Sea', 35, 18, 1],
  ['North Sea', 56, 3, 1],
  ['Norwegian Sea', 68, 3, 1],
  ['Baltic Sea', 57, 19.5, 1],
  ['Black Sea', 43.3, 34, 1],
  ['Red Sea', 20, 38.5, 1],
  ['Arabian Sea', 15, 64, 1],
  ['Bay of Bengal', 15, 88, 1],
  ['South China Sea', 13, 114, 1],
  ['East China Sea', 29, 125, 1],
  ['Sea of Japan', 40, 135, 1],
  ['Sea of Okhotsk', 53, 148, 1],
  ['Coral Sea', -16, 154, 1],
  ['Tasman Sea', -40, 162, 1],
  ['Beaufort Sea', 72, -140, 1],
  ['Greenland Sea', 76, -5, 1],
  ['Gulf of St. Lawrence', 48.3, -62, 2],
  ['Long Island Sound', 41.1, -72.9, 2],
  ['Salton Sea', 33.3, -115.8, 2],
];

export const WATER_LABELS: MapLabel[] = WATER_RAW.map(([n, la, lo, r]) =>
  mk(n, la, lo, r, r === 0 ? 999 : r === 1 ? 60 : 9, r === 0 ? 999 : r === 1 ? 999 : 999)
);

export const COUNTRY_MAP_LABELS: MapLabel[] = COUNTRY_LABELS.map(([n, la, lo, rank]) =>
  mk(n.toUpperCase(), la, lo, rank, rank <= 2 ? 120 : rank <= 4 ? 60 : 25, 999)
);

export const STATE_MAP_LABELS: MapLabel[] = STATE_LABELS.map(([n, postal, la, lo]) =>
  mk(n.toUpperCase(), la, lo, 3, 32, 999, postal)
);

export const LAKE_MAP_LABELS: MapLabel[] = LAKE_LABELS.map(([n, la, lo, sr]) =>
  mk(n, la, lo, sr, sr <= 1 ? 22 : sr <= 3 ? 9 : 3.5, 999)
);

// ---------------------------------------------------------------------------
// Unified POI index (sorted by priority so label placement is greedy-optimal)
// ---------------------------------------------------------------------------
function fmtPop(p: number): string {
  if (p >= 1_000_000) return `${(p / 1_000_000).toFixed(1)}M`;
  if (p >= 1000) return `${Math.round(p / 1000)}k`;
  return String(p);
}

let poiIndex: PoiRecord[] | null = null;
let poiIndexRegVer = -1;

export function getPoiIndex(): PoiRecord[] {
  const curVer = getAdvOsmRegistryVersion();
  if (poiIndex && poiIndexRegVer === curVer) return poiIndex;
  poiIndexRegVer = curVer;
  const out: PoiRecord[] = [];

  CITY_POIS.forEach(([name, lat, lon, pop, cap, region], i) => {
    const kind = cap > 0 ? 'capital' : 'city';
    const minSpan =
      pop >= 5_000_000 ? 90 : pop >= 1_500_000 ? 40 : pop >= 500_000 ? 16 : pop >= 150_000 ? 7 : 3;
    out.push({
      id: `c${i}`,
      kind,
      name,
      sub: `${region ? `${region} • ` : ''}${fmtPop(pop)}${cap === 2 ? ' • Capital' : cap === 1 ? ' • State cap.' : ''}`,
      lat,
      lon,
      my: mercY(lat),
      priority: 10 - Math.log10(Math.max(10, pop)) - (cap === 2 ? 1 : cap === 1 ? 0.4 : 0),
      minSpan: cap === 2 ? Math.max(minSpan, 30) : cap === 1 ? Math.max(minSpan, 9) : minSpan,
    });
  });

  PEAK_POIS.forEach(([name, lat, lon, ele, isPass], i) => {
    out.push({
      id: `k${i}`,
      kind: isPass ? 'pass' : 'peak',
      name,
      sub: `${ele.toLocaleString()} m${isPass ? ' pass' : ''}`,
      lat,
      lon,
      my: mercY(lat),
      priority: 6 - ele / 2500,
      minSpan: ele >= 4000 ? 10 : ele >= 2500 ? 5 : 2.5,
      ele,
    });
  });

  PARK_POIS.forEach(([name, lat, lon, type], i) => {
    out.push({
      id: `p${i}`,
      kind: 'park',
      name,
      sub: type,
      lat,
      lon,
      my: mercY(lat),
      priority: type === 'National Park' ? 4.5 : 6.5,
      minSpan: type === 'National Park' ? 9 : 4,
    });
  });

  AIRPORT_POIS.forEach(([iata, name, lat, lon], i) => {
    out.push({
      id: `a${i}`,
      kind: 'airport',
      name: iata,
      sub: name,
      lat,
      lon,
      my: mercY(lat),
      priority: 7.5,
      minSpan: 2.2,
    });
  });

  ADVOSM_SURFACE_POIS.forEach((p) => {
    out.push({
      id: p.id,
      kind: 'hazard',
      name: p.label,
      sub: p.description,
      lat: p.lat,
      lon: p.lon,
      my: mercY(p.lat),
      priority: 5,
      minSpan: 4,
      ele: p.ele,
    });
  });

  // Natural & protected-land features (Natural Earth + USGS GNIS, public domain): visible even where roads are sparse.
  const naturalMinSpan = (sub: string): number =>
    /Mountain range/.test(sub) ? 6 : /^(River|Canal)/.test(sub) ? 4 : /^(Lake|Reservoir)/.test(sub) ? 5 : /National Park/.test(sub) ? 9
      : /Summit|Peak/.test(sub) ? 0.5 : /Pass|gap/i.test(sub) ? 0.35 : /Glacier|Crater|Lava/.test(sub) ? 0.7 : 0.3;
  let ni = 0;
  for (const line of naNaturalText().split('\n')) {
    const f = line.split('|');
    if (f.length < 5) continue;
    const lat = Number(f[3]), lon = Number(f[4]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const ele = f[5] ? Number(f[5]) : undefined;
    out.push({
      id: `n${ni++}`,
      kind: f[1] as PoiRecord['kind'],
      name: f[0].replace(/\u0000+/g, '').trim(), // Natural Earth DBF strings are NUL-padded
      sub: `${f[2]}${ele ? ` • ${ele.toLocaleString()} m` : ''}`,
      lat,
      lon,
      my: mercY(lat),
      priority: 7.2 + (/GNIS/.test(f[2]) ? 0.6 : 0),
      minSpan: naturalMinSpan(f[2]),
      ele,
    });
  }

  // Merge street-level Auto & Adventure POIs from all active AdvOSM HD + Wireless OTA Sectors
  out.push(...getSectorStreetPois());

  out.sort((a, b) => a.priority - b.priority);
  poiIndex = out;
  return out;
}

/** Simple ranked text search across all offline POIs + US states */
export function searchPois(query: string, limit = 24): PoiRecord[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const idx = getPoiIndex();
  const scored: Array<{ p: PoiRecord; s: number }> = [];
  for (const p of idx) {
    const n = p.name.toLowerCase();
    const sub = p.sub.toLowerCase();
    let s = -1;
    if (n === q) s = 0;
    else if (n.startsWith(q)) s = 1;
    else if (n.includes(q)) s = 2;
    else if (sub.includes(q)) s = 3;
    if (s >= 0) scored.push({ p, s: s * 100 + p.priority });
  }
  scored.sort((a, b) => a.s - b.s);
  return scored.slice(0, limit).map((x) => x.p);
}
