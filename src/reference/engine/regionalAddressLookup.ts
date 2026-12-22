import type { GeocodedPlace } from '../types/navigation';
import { searchExactAddressBytes } from './addressPack';
import { decodeAddressRangePack, lookupInAddressRangePack } from './addressRangePack';
import { fetchBoundedJson } from './routingSupport';
import { getGeofabrikCatalog, type GeofabrikRegionCatalog } from './tigerStreets';

const CACHE = 'watchnav-explicit-maps-v1';
const regions = Object.fromEntries([
  'AL alabama','AK alaska','AZ arizona','AR arkansas','CA california','CO colorado','CT connecticut','DE delaware',
  'DC district-of-columbia','FL florida','GA georgia','HI hawaii','ID idaho','IL illinois','IN indiana','IA iowa',
  'KS kansas','KY kentucky','LA louisiana','ME maine','MD maryland','MA massachusetts','MI michigan','MN minnesota',
  'MS mississippi','MO missouri','MT montana','NE nebraska','NV nevada','NH new-hampshire','NJ new-jersey',
  'NM new-mexico','NY new-york','NC north-carolina','ND north-dakota','OH ohio','OK oklahoma','OR oregon',
  'PA pennsylvania','RI rhode-island','SC south-carolina','SD south-dakota','TN tennessee','TX texas','UT utah',
  'VT vermont','VA virginia','WA washington','WV west-virginia','WI wisconsin','WY wyoming',
  'ON ontario','QC quebec','BC british-columbia','AB alberta','MB manitoba','SK saskatchewan','NB new-brunswick',
  'NS nova-scotia','PE prince-edward-island','NL newfoundland-and-labrador','NT northwest-territories','NU nunavut','YT yukon',
].map(row => row.split(' ')));
const stateByRegion = new Map(Object.entries(regions).map(([k, v]) => [v, k]));
const normal = (s: string) => s.normalize('NFC').toLowerCase().trim();
const suffix: Record<string, string> = { avenue: 'ave', street: 'st', road: 'rd', boulevard: 'blvd', drive: 'dr', lane: 'ln', court: 'ct', place: 'pl', circle: 'cir', trail: 'trl', parkway: 'pkwy', terrace: 'ter', highway: 'hwy' };
const streetKey = (s: string) => normal(s).replace(/\b([a-z]+)\.?$/, (_, word: string) => suffix[word] ?? word);

type AddressRecord = { id: number | null; number: string; street: string; city?: string | null; region?: string | null; postcode?: string | null; lat: number; lon: number };
const asPlace = (p: AddressRecord): GeocodedPlace => {
  const state = p.region ? stateByRegion.get(p.region) ?? p.region : undefined;
  return { kind: 'address', source: 'OSM_ADDRESS', id: `osm-address-${p.id ?? `${p.lat}-${p.lon}`}`, name: `${p.number} ${p.street}`,
    subtitle: [p.city, state, p.postcode, 'OSM address point'].filter(Boolean).join(' · '), lat: p.lat, lon: p.lon,
    city: p.city ?? undefined, state, streetName: p.street, houseNumber: p.number, zip: p.postcode ?? undefined };
};

async function fromSaved(query: GeocodedPlace, matches: (q: GeocodedPlace, p: GeocodedPlace) => boolean, signal?: AbortSignal): Promise<GeocodedPlace[]> {
  if (!globalThis.crypto?.subtle) return [];
  const cache = typeof caches !== 'undefined' ? await caches.open(CACHE).catch(() => null) : null;
  const keys = cache ? new Set((await cache.keys()).map(key => { const u = new URL(key.url); return u.pathname + u.search; })) : new Set<string>();
  let catalog = getGeofabrikCatalog();
  if (!catalog.length) {
    const { data } = await fetchBoundedJson<{ regions: GeofabrikRegionCatalog[] }>('/routing/index.json', { signal }, 380_000, 3300);
    catalog = data.regions ?? [];
  }
  const capMiB = window.innerWidth <= 195 ? 1 : window.innerWidth <= 360 ? 5 : 32;
  const capCount = window.innerWidth <= 195 ? 80_000 : window.innerWidth <= 360 ? 470_000 : 2_000_000;
  const wantedRegion = query.state ? regions[query.state] : undefined;
  const street = streetKey(query.streetName!);
  const result = new Map<string, GeocodedPlace>();
  const hasWna1 = (r: GeofabrikRegionCatalog) =>
    Boolean(r.addrBytes && r.addrCount && r.addrBytes <= capMiB * 1048576 && (r.addrRawBytes != null ? Number.isSafeInteger(r.addrRawBytes) && r.addrRawBytes >= r.addrBytes && r.addrRawBytes <= (window.innerWidth <= 240 ? 8 : window.innerWidth <= 540 ? 16 : 64) * 1048576 : r.addrCount <= capCount) &&
      r.addrFile && /^[a-z0-9-]+\.addr\.(?:deflate|bin)$/.test(r.addrFile) && r.addrSha256 && /^[a-f0-9]{64}$/.test(r.addrSha256));
  // WNR1 interpolates missing house numbers between range endpoints. It is
  // intentionally excluded from navigation address resolution. Only an exact
  // WNA1 node pack that fits the device budget is eligible here.
  const hasWnr1 = (_r: GeofabrikRegionCatalog) => false;


  const candidates = catalog.filter(r =>
    (r.installed || keys.has(`/routing/${r.addrFile}?sha256=${r.addrSha256}`) || keys.has(`/routing/${r.addrRangeFile}?sha256=${r.addrRangeSha256}`)) &&
    (!wantedRegion || r.id === wantedRegion || r.abbr === query.state) &&
    (hasWna1(r) || hasWnr1(r))
  );
  // Prefer explicitly saved packs first, then hosted SW-cached / same-origin packs.
  candidates.sort((a, b) =>
    Number(keys.has(`/routing/${b.addrFile}?sha256=${b.addrSha256}`) || keys.has(`/routing/${b.addrRangeFile}?sha256=${b.addrRangeSha256}`)) -
    Number(keys.has(`/routing/${a.addrFile}?sha256=${a.addrSha256}`) || keys.has(`/routing/${a.addrRangeFile}?sha256=${a.addrRangeSha256}`))
  );
  const selected = candidates.filter(r => !query.city || !r.city || r.city.toLowerCase() === query.city.toLowerCase());
  for (const row of selected.filter(r => r.scope === 'neighborhood').concat(selected.filter(r => r.scope !== 'neighborhood').slice(0, 6))) {
    signal?.throwIfAborted();
    const useExact = hasWna1(row);
    const file = useExact ? row.addrFile! : row.addrRangeFile!;
    const expectedBytes = useExact ? row.addrBytes! : row.addrRangeBytes!;
    const expectedSha = useExact ? row.addrSha256! : row.addrRangeSha256!;
    const url = `/routing/${file}?sha256=${expectedSha}`;
    let response = cache ? await cache.match(url) : undefined;
    if (response && response.headers.get('X-WatchNav-SHA256') !== expectedSha) response = undefined;
    if (!response && typeof caches !== 'undefined') response = (await caches.match(url)) ?? undefined;
    if (!response) {
      response = await fetch(url, { cache: 'force-cache', signal }).catch(() => undefined);
      if (response && !response.ok) response = undefined;
    }
    if (!response) continue;
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength !== expectedBytes) continue;
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
    if (hash !== expectedSha) continue;
    if (useExact) {
      const placeFor = (h: { osmNodeId: number; number: string; street: string; city: string; postcode: string; lat: number; lon: number }) => asPlace({ id: h.osmNodeId, number: h.number, street: h.street, city: h.city, postcode: h.postcode, region: row.abbr || row.id, lat: h.lat, lon: h.lon });
      const exact = searchExactAddressBytes(new Uint8Array(bytes), {
        number: query.houseNumber!, streetMatches: st => streetKey(st) === street,
        expectedRegion: row.id, expectedCount: row.addrCount,
        limit: 12 - result.size, accept: hit => matches(query, placeFor(hit)),
      });
      for (const hit of exact.hits) { const found = placeFor(hit); result.set(found.id, found); }
    } else {
      const pack = decodeAddressRangePack(new Uint8Array(bytes));
      if (pack.region !== row.id || pack.rangeCount !== row.addrRangeCount) continue;
      const hits = lookupInAddressRangePack(pack, query.houseNumber!, st => streetKey(st) === street, 12);
      for (const h of hits) {
        const found = asPlace({ id: null, number: h.number, street: h.street, city: h.city, postcode: h.postcode, region: row.abbr || row.id, lat: h.lat, lon: h.lon });
        if (matches(query, found)) result.set(found.id, found);
      }
    }
    if (result.size >= 12) break;
  }
  return [...result.values()];
}

/** Never resolves a missing numbered address to a nearby town or fabricated coordinate. */
export async function searchRegionalAddressPoints(query: GeocodedPlace, matches: (q: GeocodedPlace, p: GeocodedPlace) => boolean, signal?: AbortSignal): Promise<GeocodedPlace[]> {
  if (!query.houseNumber || !query.streetName || typeof window === 'undefined') return [];
  const local = await fromSaved(query, matches, signal).catch(() => []);
  signal?.throwIfAborted();
  if (local.length || !navigator.onLine) return local;
  const params = new URLSearchParams({ number: query.houseNumber, street: query.streetName });
  if (query.city) params.set('city', query.city);
  if (query.zip) params.set('postcode', query.zip);
  if (query.state && regions[query.state]) params.set('region', regions[query.state]);
  try {
    const { data } = await fetchBoundedJson<{ items: AddressRecord[] }>(`/api/addresses?${params}`, { signal }, 30_000, 2500);
    return (data.items ?? []).map(asPlace).filter(p => matches(query, p));
  } catch { return []; }
}
