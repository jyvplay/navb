import type { PoiRecord } from '../types/navigation';
import { readBounded } from '../../lib/boundedFetch';
import { mercY } from './viewport';
import { getGeofabrikCatalog, type GeofabrikRegionCatalog } from './tigerStreets';
import { subtypeGlyph } from './poiIcons';
import { civicNearby } from './civicPlaces';
import { decodePoiPack, poiTaggedAddress, type PoiPack } from './poiPack';

const KIND_OF: Record<string, PoiRecord['kind']> = {
  university: 'college', college: 'college', bar: 'bar', pub: 'pub', nightclub: 'nightclub', place_of_worship: 'worship', high_school: 'school', shopping_mall: 'mall', park: 'park', caravan_site: 'rvpark', camp_site: 'campsite', car_repair: 'autorepair', pharmacy_24h: 'pharmacy24', townhall: 'cityhall',
  fuel: 'fuel', charging_station: 'fuel', restaurant: 'food', fast_food: 'food', cafe: 'food', food_court: 'food', parking: 'parking',
  pharmacy: 'service', toilets: 'service', doctors: 'service', dentist: 'service', hospital: 'emergency', clinic: 'emergency',
  viewpoint: 'viewpoint', trailhead: 'trailhead', attraction: 'landmark', museum: 'landmark',
};
const CAPTION: Record<string, string> = {
  university: 'University', college: 'College', bar: 'Bar', pub: 'Pub', nightclub: 'Nightclub', place_of_worship: 'Place of worship', high_school: 'High school', shopping_mall: 'Shopping mall', park: 'Park', caravan_site: 'RV park', camp_site: 'Campsite', car_repair: 'Auto repair',
  fuel: 'Fuel station', charging_station: 'EV charging', restaurant: 'Restaurant', fast_food: 'Fast food', cafe: 'Café', food_court: 'Food court', parking: 'Parking',
  pharmacy: 'Pharmacy', toilets: 'Restrooms', doctors: 'Doctor', dentist: 'Dentist', hospital: 'Hospital', clinic: 'Clinic',
  viewpoint: 'Viewpoint', trailhead: 'Trailhead', attraction: 'Attraction', museum: 'Museum', pharmacy_24h: '24-hour pharmacy', townhall: 'City hall',
};
/** A symbol is drawn only for an explicitly tagged religion; anything else keeps the neutral building. */
const GLYPH_RELIGIONS = new Set(['christian', 'muslim', 'jewish', 'buddhist', 'hindu']);

const loaded = new Map<string, PoiPack>();
const inflight = new Map<string, Promise<PoiPack | null>>();
let lifecycleBound = false;

async function catalog(signal?: AbortSignal): Promise<GeofabrikRegionCatalog[]> {
  const known = getGeofabrikCatalog();
  if (known.length) return known;
  try {
    const res = await fetch('/routing/index.json', { signal });
    return res.ok ? ((await res.json()) as { regions?: GeofabrikRegionCatalog[] }).regions ?? [] : [];
  } catch { return []; }
}

async function loadPack(row: GeofabrikRegionCatalog, signal?: AbortSignal): Promise<PoiPack | null> {
  if (!row.poiFile || !row.poiSha256 || !row.poiBytes || !/^[a-z0-9-]+\.poi\.bin$/.test(row.poiFile) || !globalThis.crypto?.subtle) return null;
  if (typeof document !== 'undefined' && !lifecycleBound) {
    lifecycleBound = true;
    document.addEventListener('visibilitychange', () => { if (document.hidden) loaded.clear(); });
  }
  const key = `${row.id}:${row.poiSha256}`;
  const hit = loaded.get(key);
  if (hit) { loaded.delete(key); loaded.set(key, hit); return hit; }
  const pending = inflight.get(key);
  if (pending) return pending;
  const task = (async () => {
    try {
      const res = await fetch(`/routing/${row.poiFile}?sha256=${row.poiSha256}`, { signal, cache: 'force-cache' });
      const bytes = await readBounded(res, row.poiBytes!);
      if (bytes.byteLength !== row.poiBytes) return null;
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
      if (digest !== row.poiSha256) return null;
      const pack = decodePoiPack(bytes);
      if (pack.region !== row.id || pack.count !== row.poiCount) return null;
      // Compact viewports keep one decoded pack; larger ones keep two.
      const keep = typeof window !== 'undefined' && window.innerWidth <= 540 ? 1 : 2;
      while (loaded.size >= keep) loaded.delete(loaded.keys().next().value!);
      loaded.set(key, pack);
      return pack;
    } catch { return null; }
    finally { inflight.delete(key); }
  })();
  inflight.set(key, task);
  return task;
}

/** Nearby tagged places from verified WNP1 packs (offline once saved). */
export async function localPackPlaces(
  origin: { lat: number; lon: number }, kinds: ReadonlyArray<PoiRecord['kind']>, radiusM = 6000, limit = 15, signal?: AbortSignal,
): Promise<PoiRecord[]> {
  const scale = Math.cos((origin.lat * Math.PI) / 180), latPad = radiusM / 111_320, lonPad = latPad / Math.max(0.01, scale);
  // Overlap, not containment: places just across a shard border still belong on this map.
  const rows = (await catalog(signal)).filter((r) => r.poiFile && r.bbox && origin.lat >= r.bbox[0] - latPad && origin.lat <= r.bbox[2] + latPad && origin.lon >= r.bbox[1] - lonPad && origin.lon <= r.bbox[3] + lonPad);
  const wanted = new Set(kinds), seen = new Set<string>(), hits: Array<{ d: number; poi: PoiRecord }> = [];
  if (wanted.has('cityhall')) {
    try { for (const poi of await civicNearby(origin, radiusM, limit)) { const d = Math.hypot(poi.lat-origin.lat, (poi.lon-origin.lon)*scale)*111320; hits.push({d,poi}); seen.add(poi.id); } } catch { /* offline source missing, never fabricate a hall */ }
  }
  for (const row of rows) {
    if (row.id === 'us-cityhalls' && !wanted.has('cityhall')) continue;
    const pack = await loadPack(row, signal);
    if (!pack) continue;
    for (let i = 0; i < pack.count; i++) {
      if (Math.abs(pack.lat[i] - origin.lat) > latPad || Math.abs(pack.lon[i] - origin.lon) > lonPad) continue;
      const sub = pack.subs[pack.sub[i]], kind = KIND_OF[sub];
      if (!kind || !wanted.has(kind)) continue;
      const key = `${pack.isWay[i] ? 'w' : 'n'}${pack.osmId[i]}`;
      if (seen.has(key)) continue;
      const d = Math.hypot((pack.lat[i] - origin.lat) * 111_320, (pack.lon[i] - origin.lon) * 111_320 * scale);
      if (d > radiusM) continue;
      seen.add(key);
      const religion = pack.religions[pack.religion[i]];
      const address = poiTaggedAddress(pack, i);
      const caption = CAPTION[sub] ?? sub.replaceAll('_', ' ');
      hits.push({ d, poi: {
        id: `wnp-${row.id}-${key}`, kind, name: pack.names[i] || `Unnamed ${caption.toLowerCase()}`,
        sub: `${caption} · ${address || 'address not mapped'} · OpenStreetMap`,
        lat: pack.lat[i], lon: pack.lon[i], my: mercY(pack.lat[i]), priority: 0, minSpan: 0.55,
        glyph: (kind === 'worship' && GLYPH_RELIGIONS.has(religion) ? religion : undefined) ?? subtypeGlyph(sub),
      } });
    }
  }
  return hits.sort((a, b) => a.d - b.d).slice(0, limit).map((h) => h.poi);
}
