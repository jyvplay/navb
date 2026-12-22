import { parseCoordinatePair } from '../utils/coordinateInput';
import { ADVOSM_NODES } from '../data/advosmContinentalData';
import { nearestNaPlace, searchNaPlaces } from './naPlaces';
import { REGION_CATALOG } from '../data/regionCatalog';
import { GeocodedPlace, SavedLocationPin, TrekWaypoint } from '../types/navigation';
import { haversineKm } from './continentalRouter';
import { getPoiIndex } from './geoLayers';
import { loadOfflineRecord, saveOfflineRecord } from './imgGpxParser';
import { ROAD_PACKS, loadBundledAddressPoints } from './bundledRoadPacks';
import { fetchBoundedJson, checkAbort } from './routingSupport';
import { searchRegionalAddressPoints } from './regionalAddressLookup';
import { searchMuseumsOffline, searchPharmacy24Offline } from './civicPlaces';
import { searchSavedTigerStreets } from './tigerStreets';

const GEOCODE_CACHE_KEY = 'geocode_cache_v1';
const MAX_CACHED_PLACES = 180;

let memPlaces: GeocodedPlace[] = [];
let cacheLoaded = false;

export async function preloadGeocoderCache(): Promise<void> {
  if (cacheLoaded) return;
  cacheLoaded = true;
  const saved = await loadOfflineRecord<GeocodedPlace[]>(GEOCODE_CACHE_KEY);
  if (Array.isArray(saved)) memPlaces = saved;
}

async function persistPlaces(places: GeocodedPlace[]): Promise<void> {
  if (!places.length) return;
  const byKey = new Map<string, GeocodedPlace>();
  for (const p of memPlaces) {
    byKey.set(`${p.name.toLowerCase()}|${p.lat.toFixed(3)}|${p.lon.toFixed(3)}`, p);
  }
  for (const p of places) {
    byKey.set(`${p.name.toLowerCase()}|${p.lat.toFixed(3)}|${p.lon.toFixed(3)}`, {
      ...p,
      source: p.source === 'NOMINATIM' || p.source === 'PHOTON' ? 'GEOCODE_CACHE' : p.source,
    });
  }
  memPlaces = Array.from(byKey.values()).slice(-MAX_CACHED_PLACES);
  await saveOfflineRecord(GEOCODE_CACHE_KEY, memPlaces);
}

/** Parses direct coordinate input: "39.755, -105.221" or "40.015 -105.27" or "N39.75 W105.22" */
export function parseCoordinateInput(raw: string): GeocodedPlace | null {
  const pair = parseCoordinatePair(raw);
  if (!pair) return null;
  const { lat, lon } = pair;
  return {
    id: `coord-${lat}-${lon}`,
    name: `${lat.toFixed(6)}, ${lon.toFixed(6)}`,
    subtitle: 'Entered coordinates · WGS84',
    lat,
    lon,
    kind: 'coords',
    source: 'COORDS',
  };
}

/** US state abbreviations (full names + 2-letter codes) */
const STATE_MAP: Record<string, string> = {
  'al': 'AL', 'alabama': 'AL', 'ak': 'AK', 'alaska': 'AK', 'az': 'AZ', 'arizona': 'AZ',
  'ar': 'AR', 'arkansas': 'AR', 'ca': 'CA', 'california': 'CA', 'co': 'CO', 'colorado': 'CO',
  'ct': 'CT', 'connecticut': 'CT', 'de': 'DE', 'delaware': 'DE', 'fl': 'FL', 'florida': 'FL',
  'ga': 'GA', 'georgia': 'GA', 'hi': 'HI', 'hawaii': 'HI', 'id': 'ID', 'idaho': 'ID',
  'il': 'IL', 'illinois': 'IL', 'in': 'IN', 'indiana': 'IN', 'ia': 'IA', 'iowa': 'IA',
  'ks': 'KS', 'kansas': 'KS', 'ky': 'KY', 'kentucky': 'KY', 'la': 'LA', 'louisiana': 'LA',
  'me': 'ME', 'maine': 'ME', 'md': 'MD', 'maryland': 'MD', 'ma': 'MA', 'massachusetts': 'MA',
  'mi': 'MI', 'michigan': 'MI', 'mn': 'MN', 'minnesota': 'MN', 'ms': 'MS', 'mississippi': 'MS',
  'mo': 'MO', 'missouri': 'MO', 'mt': 'MT', 'montana': 'MT', 'ne': 'NE', 'nebraska': 'NE',
  'nv': 'NV', 'nevada': 'NV', 'nh': 'NH', 'newhampshire': 'NH', 'nj': 'NJ', 'newjersey': 'NJ',
  'nm': 'NM', 'newmexico': 'NM', 'ny': 'NY', 'newyork': 'NY', 'nc': 'NC', 'northcarolina': 'NC',
  'nd': 'ND', 'northdakota': 'ND', 'oh': 'OH', 'ohio': 'OH', 'ok': 'OK', 'oklahoma': 'OK',
  'or': 'OR', 'oregon': 'OR', 'pa': 'PA', 'pennsylvania': 'PA', 'ri': 'RI', 'rhodeisland': 'RI',
  'sc': 'SC', 'southcarolina': 'SC', 'sd': 'SD', 'southdakota': 'SD', 'tn': 'TN', 'tennessee': 'TN',
  'tx': 'TX', 'texas': 'TX', 'ut': 'UT', 'utah': 'UT', 'vt': 'VT', 'vermont': 'VT',
  'va': 'VA', 'virginia': 'VA', 'wa': 'WA', 'washington': 'WA', 'wv': 'WV', 'westvirginia': 'WV',
  'wi': 'WI', 'wisconsin': 'WI', 'wy': 'WY', 'wyoming': 'WY', 'dc': 'DC', 'district of columbia': 'DC',
  'on': 'ON', 'ontario': 'ON', 'bc': 'BC', 'british columbia': 'BC', 'ab': 'AB', 'alberta': 'AB',
  'qc': 'QC', 'quebec': 'QC', 'mb': 'MB', 'manitoba': 'MB', 'sk': 'SK', 'saskatchewan': 'SK',
  'nb': 'NB', 'new brunswick': 'NB', 'ns': 'NS', 'nova scotia': 'NS', 'nl': 'NL', 'newfoundland and labrador': 'NL',
  'pe': 'PE', 'prince edward island': 'PE', 'yt': 'YT', 'yukon': 'YT', 'nt': 'NT', 'northwest territories': 'NT', 'nu': 'NU', 'nunavut': 'NU',
};

const normalize = (text: string): string => text.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
const stateCode = (text: string): string => STATE_MAP[text.toLowerCase().trim()] ?? text.trim().toUpperCase();

/** A street-level result must carry the exact house number and street, not a nearby city. */
export function matchesAddress(query: GeocodedPlace, place: GeocodedPlace): boolean {
  if (!query.houseNumber || !query.streetName || !place.houseNumber || !place.streetName) return false;
  if (normalize(query.houseNumber) !== normalize(place.houseNumber)) return false;
  const suffix: Record<string, string> = { avenue: 'ave', street: 'st', road: 'rd', boulevard: 'blvd', drive: 'dr', lane: 'ln', court: 'ct', place: 'pl', circle: 'cir', trail: 'trl', parkway: 'pkwy', terrace: 'ter', highway: 'hwy' };
  const streetKey = (text: string) => normalize(text.replace(/\b([a-z]+)\.?$/i, (m, token: string) => suffix[token.toLowerCase()] ?? m));
  const wantedStreet = streetKey(query.streetName);
  const actualStreet = streetKey(place.streetName);
  if (wantedStreet !== actualStreet) return false;
  if (query.city && (!place.city || normalize(query.city) !== normalize(place.city))) return false;
  if (query.state && (!place.state || stateCode(query.state) !== stateCode(place.state))) return false;
  if (query.zip && (!place.zip || normalize(query.zip) !== normalize(place.zip))) return false;
  return Number.isFinite(place.lat) && Number.isFinite(place.lon) && (place.lat !== 0 || place.lon !== 0);
}

/** Parses an address like "123 Main St, Anytown, CA" or "456 Oak Avenue, New York, NY 10001" */
export function parseAddressInput(raw: string): GeocodedPlace | null {
  const clean = raw.trim();
  if (!clean) return null;

  // Pattern: [house number] [street name] [suffix], [city], [state] [ZIP?]
  const addrRe = /^(\d{1,6}[A-Za-z]?)\s+(.+?)(?:,\s*([^,]+?))?(?:\s*,\s*([A-Za-z]{2}|[A-Za-z\s]+?))?(?:\s*(\d{5}(?:-\d{4})?))?$/;
  const m = clean.match(addrRe);
  if (!m) return null;

  const houseNumber = m[1];
  const streetName = m[2].trim();
  const city = m[3] ? m[3].trim() : '';
  const stateRaw = m[4] ? m[4].trim() : '';
  const zip = m[5] || '';

  // Validate street name isn't just a number or suffix
  const streetLower = streetName.toLowerCase();
  if (streetLower.length < 2) return null;

  // Resolve state abbreviation
  let state = '';
  const stateKey = stateRaw.toLowerCase();
  if (STATE_MAP[stateKey]) {
    state = STATE_MAP[stateKey];
  } else if (/^[A-Z]{2}$/.test(stateRaw)) {
    state = stateRaw;
  } else {
    // Try to match state by prefix
    if (stateKey.length >= 3) for (const [key, abbr] of Object.entries(STATE_MAP)) {
      if (key.startsWith(stateKey)) { state = abbr; break; }
    }
  }

  // Build display name
  const displayParts = [houseNumber, streetName];
  if (city) displayParts.push(city);
  if (state) displayParts.push(state);
  if (zip) displayParts.push(zip);

  const fullName = displayParts.join(', ');
  const subtitle = state ? `${city ? city + ', ' : ''}${state}${zip ? ' ' + zip : ''}` : 'Address';

  return {
    id: `addr-${houseNumber}-${streetName.replace(/\s+/g, '-').toLowerCase()}-${city?.toLowerCase().replace(/\s+/g, '-') || 'na'}-${state}`,
    name: fullName,
    subtitle,
    lat: 0, // Internal query placeholder only; NEVER returned as a navigation result.
    lon: 0,
    kind: 'address',
    source: 'ADDRESS_PARSE',
    streetName,
    houseNumber,
    city,
    state,
    zip,
    needsGeocode: true,
  };
}

/** Enhances an offline place with full address fields for display */
export function addressPlaceFromParts(houseNumber: string, streetName: string, city: string, state: string, lat: number, lon: number): GeocodedPlace {
  const fullName = [houseNumber, streetName, city, state].filter(Boolean).join(', ');
  return {
    id: `addr-${houseNumber}-${streetName.replace(/\s+/g, '-').toLowerCase()}-${city.toLowerCase().replace(/\s+/g, '-')}-${state}`,
    name: fullName,
    subtitle: `${city}, ${state}`,
    lat,
    lon,
    kind: 'address',
    source: 'ADDRESS_PARSE',
    streetName,
    houseNumber,
    city,
    state,
  };
}

/** Pure offline search across hubs, 2,200+ global cities/peaks/parks/POIs, catalog regions, saved pins, and cached online geocodes. */
export function searchOfflinePlaces(
  query: string,
  extra?: { savedPins?: SavedLocationPin[]; trekWaypoints?: TrekWaypoint[]; limit?: number }
): GeocodedPlace[] {
  const limit = extra?.limit ?? 16;
  const coord = parseCoordinateInput(query);
  if (coord) return [coord];

  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const tokens = q.split(/[\s,]+/).filter((t) => t.length >= 2);
  const scored: Array<{ place: GeocodedPlace; score: number }> = [];
  const seen = new Set<string>();

  const pushMatch = (place: GeocodedPlace, bonus: number) => {
    const key = `${place.name.toLowerCase()}|${place.lat.toFixed(2)}|${place.lon.toFixed(2)}`;
    if (seen.has(key)) return;
    const hay = `${place.name} ${place.subtitle}`.toLowerCase();
    if (!tokens.every((tk) => hay.includes(tk))) return;
    seen.add(key);
    const nLow = place.name.toLowerCase();
    const s = nLow === q ? 0 : nLow.startsWith(q) ? 10 : hay.startsWith(q) ? 20 : 40;
    scored.push({ place, score: s + bonus });
  };

  for (const p of memPlaces) {
    pushMatch(p, 3);
  }
  // Built-in offline gazetteer: every US/CA/MX city or town ≥ 5,000 people (GeoNames, CC-BY).
  for (const p of searchNaPlaces(query, 12)) {
    pushMatch(p, 2);
  }
  for (const pin of extra?.savedPins ?? []) {
    pushMatch(
      { id: pin.id, name: pin.name, subtitle: 'Saved Watch Pin', lat: pin.lat, lon: pin.lon, kind: 'pin', source: 'OFFLINE_GAZETTEER' },
      1
    );
  }
  for (const wp of extra?.trekWaypoints ?? []) {
    pushMatch(
      { id: wp.id, name: wp.name, subtitle: `Trek ${wp.category}`, lat: wp.lat, lon: wp.lon, kind: 'trek', source: 'OFFLINE_GAZETTEER' },
      2
    );
  }
  for (const n of ADVOSM_NODES) {
    pushMatch(
      {
        id: `hub-${n.id}`,
        name: `${n.name}, ${n.state}`,
        subtitle: `${n.code} • ${n.region} Highway Hub`,
        lat: n.lat,
        lon: n.lon,
        kind: 'hub',
        source: 'OFFLINE_HUB',
      },
      n.tier === 2 ? 4 : 7
    );
  }
  for (const r of REGION_CATALOG) {
    const cLat = (r.bbox[1] + r.bbox[3]) / 2;
    const cLon = (r.bbox[0] + r.bbox[2]) / 2;
    pushMatch(
      {
        id: `cat-${r.id}`,
        name: r.name,
        subtitle: `${r.group} • Offline Download Area`,
        lat: cLat,
        lon: cLon,
        kind: r.kind.toLowerCase(),
        source: 'OFFLINE_GAZETTEER',
        bbox: r.bbox,
      },
      8
    );
  }
  for (const p of getPoiIndex()) {
    pushMatch(
      {
        id: p.id,
        name: p.name,
        subtitle: p.sub,
        lat: p.lat,
        lon: p.lon,
        kind: p.kind,
        source: 'OFFLINE_GAZETTEER',
      },
      p.priority + 5
    );
  }

  scored.sort((a, b) => a.score - b.score);
  return scored.slice(0, limit).map((x) => x.place);
}

/**
 * Online + Offline universal city / town / address / POI geocoder.
 * Uses Photon for explicitly submitted searches when online; public services have no SLA.
 * and automatically saves resolved places in IndexedDB for offline reuse.
 */
export async function searchPlacesEverywhere(
  query: string,
  opts?: {
    biasLat?: number;
    biasLon?: number;
    savedPins?: SavedLocationPin[];
    trekWaypoints?: TrekWaypoint[];
    limit?: number;
    signal?: AbortSignal;
  }
): Promise<GeocodedPlace[]> {
  await preloadGeocoderCache();
  const limit = opts?.limit ?? 12;
  const coord = parseCoordinateInput(query);
  if (coord) return [coord];

  let offline = searchOfflinePlaces(query, {
    savedPins: opts?.savedPins,
    trekWaypoints: opts?.trekWaypoints,
    limit,
  });

  const addr = parseAddressInput(query);
  if (addr) {
    offline = offline.filter(place => place.source === 'GEOCODE_CACHE' && matchesAddress(addr, place));
    const regional = await searchRegionalAddressPoints(addr, matchesAddress, opts?.signal);
    if (regional.length) return regional.slice(0, limit);
    const seen = new Set<number>();
    for (const pack of ROAD_PACKS) {
      // Match queries to actual fields. Pack locality provides disambiguating context only where the address lacks it.
      const aliases = pack.areaAliases.map(normalize);
      for (const p of await loadBundledAddressPoints(pack, opts?.signal)) {
        if (seen.has(p.id) || normalize(addr.houseNumber!) !== normalize(p.number)) continue;
        if (!p.city && addr.city && !aliases.includes(normalize(addr.city))) continue;
        if (!p.region && addr.state && !aliases.includes(normalize(addr.state))) continue;
        const result: GeocodedPlace = {
          id: `osm-address-${p.id}`, name: `${p.number} ${p.street}`, subtitle: `${pack.name} · OSM address point`,
          lat: p.lat, lon: p.lon, kind: 'address', source: 'OSM_ADDRESS', streetName: p.street, houseNumber: p.number,
          city: p.city, state: p.region, zip: p.postcode,
        };
        if (!matchesAddress({ ...addr, city: p.city ? addr.city : undefined, state: p.region ? addr.state : undefined }, result)) continue;
        seen.add(p.id); offline.push(result);
      }
    }
    const bias = opts?.biasLat != null && opts?.biasLon != null ? { lat: opts.biasLat, lon: opts.biasLon } : undefined;
    const [rxHits, museumHits] = await Promise.all([
      searchPharmacy24Offline(query, limit, bias).catch(() => []),
      searchMuseumsOffline(query, limit, bias).catch(() => []),
    ]);
    for (const place of [...rxHits, ...museumHits]) if (!offline.some(o => o.id === place.id)) offline.push(place);
    if (seen.size || rxHits.length || museumHits.length) return offline.slice(0, limit);
  }

  const q = query.trim();
  if (q.length >= 2) {
    const bias = opts?.biasLat != null && opts?.biasLon != null ? { lat: opts.biasLat, lon: opts.biasLon } : undefined;
    const [rxHits, museumHits] = await Promise.all([
      searchPharmacy24Offline(q, Math.min(4, limit), bias).catch(() => []),
      searchMuseumsOffline(q, Math.min(4, limit), bias).catch(() => []),
    ]);
    for (const place of [...rxHits, ...museumHits]) if (!offline.some(o => o.id === place.id)) offline.push(place);
  }
  if (q.length < 2) return offline;
  if (!addr && offline.length < limit) {
    const tigerHits = await searchSavedTigerStreets(q, Math.max(4, limit - offline.length)).catch(() => []);
    for (const t of tigerHits) {
      offline.push({
        id: t.id,
        name: t.name,
        subtitle: `${t.county} · Census TIGER 2024 street`,
        lat: t.lat,
        lon: t.lon,
        kind: 'poi',
        source: 'GEOCODE_CACHE',
      });
    }
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return offline.slice(0, limit);

  const onlineResults: GeocodedPlace[] = [];

  const photonQuery = addr
    ? [`${addr.houseNumber} ${addr.streetName}`, addr.city, addr.state, addr.zip].filter(Boolean).join(', ')
    : q;

  // Public Nominatim is intentionally not used: no autocomplete or generic-service permission.
  if (onlineResults.length < 3) {
    try {
      const bias =
        opts?.biasLat !== undefined && opts?.biasLon !== undefined
          ? `&lat=${opts.biasLat.toFixed(3)}&lon=${opts.biasLon.toFixed(3)}`
          : '';
      const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(photonQuery)}&limit=8${bias}`;
      checkAbort(opts?.signal);
      const { data: gj } = await fetchBoundedJson<{
          features?: Array<{
            geometry?: { coordinates?: [number, number] };
              properties?: {
                osm_id?: number;
                name?: string;
                street?: string;
                housenumber?: string;
                city?: string;
                state?: string;
                country?: string;
                countrycode?: string;
                postcode?: string;
                osm_value?: string;
                extent?: [number, number, number, number];
              };
          }>;
        }>(url, { signal: opts?.signal, headers: { Accept: 'application/json' } }, 512 * 1024, 6500);
      {
        for (const f of gj.features ?? []) {
          const coords = f.geometry?.coordinates;
          if (!coords || coords.length < 2) continue;
          const lon = coords[0];
          const lat = coords[1];
          if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
          const pr = f.properties || {};
          if (addr && pr.countrycode && !['us', 'ca', 'mx'].includes(pr.countrycode.toLowerCase())) continue;
          const name =
            pr.name ||
            [pr.housenumber, pr.street].filter(Boolean).join(' ') ||
            pr.city ||
            q;
          const sub = [pr.city !== name ? pr.city : '', pr.state, pr.countrycode || pr.country].filter(Boolean).join(', ');
          const ext = pr.extent;
          const bbox: [number, number, number, number] | undefined =
            ext && ext.length === 4 ? [ext[0], ext[3], ext[2], ext[1]] : undefined;
          const place: GeocodedPlace = {
            id: `pho-${pr.osm_id || onlineResults.length}-${lat.toFixed(3)}`,
            name,
            subtitle: sub || pr.osm_value || 'Place',
            lat,
            lon,
            kind: pr.osm_value || 'place',
            source: 'PHOTON',
            bbox,
            streetName: pr.street || undefined,
            houseNumber: pr.housenumber || undefined,
            city: pr.city || undefined,
            state: pr.state || undefined,
            zip: pr.postcode || undefined,
          };
          if (!addr || matchesAddress(addr, place)) onlineResults.push(place);
        }
      }
    } catch {
      /* offline or unreachable */
    }
  }

  if (onlineResults.length > 0) {
    void persistPlaces(onlineResults);
  }

  // Merge offline + online deduplicated by coordinate proximity (~1.5 km) + similar name
  const merged: GeocodedPlace[] = [];
  const pushUnique = (pl: GeocodedPlace) => {
    const dup = merged.some(
      (m) => m.name.toLowerCase() === pl.name.toLowerCase() && haversineKm(m.lat, m.lon, pl.lat, pl.lon) < 3
    );
    if (!dup) merged.push(pl);
  };
  for (const r of onlineResults) pushUnique(r);
  for (const r of offline) pushUnique(r);
  return merged.slice(0, limit);
}

/** Offline-first reverse lookup for labeling a dropped pin or location. */
export function reversePlaceOffline(lat: number, lon: number): string {
  let bestName = `${lat.toFixed(3)}, ${lon.toFixed(3)}`;
  let bestKm = 80;
  const town = nearestNaPlace(lat, lon);
  if (town && town.distKm < bestKm) {
    bestKm = town.distKm;
    bestName = town.distKm < 3 ? town.place.name : `Near ${town.place.name}`;
  }
  for (const p of getPoiIndex()) {
    if (p.kind !== 'city' && p.kind !== 'capital' && p.kind !== 'park') continue;
    const d = haversineKm(lat, lon, p.lat, p.lon);
    if (d < bestKm) {
      bestKm = d;
      bestName = d < 3 ? p.name : `Near ${p.name}`;
    }
  }
  return bestName;
}
