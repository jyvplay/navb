import { inflateSync } from 'fflate';
import type { GeocodedPlace, PoiRecord } from '../types/navigation';
import { mercY } from './viewport';
import { readBounded } from '@/lib/boundedFetch';

export interface CivicManifest {
  id: string; path: string; sha256: string; bytes: number; rawBytes: number;
  records: number; withTaggedAddress: number; numberAndStreet: number;
  source: string; sourceSha256: string; retrievedAt: string; sourceDataAt: string | null;
  bbox: [number, number, number, number]; completenessPercent: null; note: string;
}
export interface CivicPlace {
  type: 'node' | 'way' | 'relation'; id: number; lat: number; lon: number;
  name: string; number: string; street: string; city: string; postcode: string;
  full: string; hours: string; editedAt: string; category: string;
}
interface CivicPayload { format: 'WNC1'; strings: string[]; rows: number[][] }
const TYPES = ['node', 'way', 'relation'] as const;

/** WNC1 is a dictionary-coded, raw-DEFLATE JSON envelope. Original IDs/types and coordinates preserved. */
export function decodeCivicPack(bytes: Uint8Array, rawBytes: number): CivicPlace[] {
  if (!Number.isSafeInteger(rawBytes) || rawBytes < 20 || rawBytes > 16 * 1048576) throw Error('Civic decode budget exceeded');
  const out = new Uint8Array(rawBytes);
  const raw = inflateSync(bytes, { out });
  const p = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)) as CivicPayload;
  if (p.format !== 'WNC1' || !Array.isArray(p.strings) || !p.strings.every(s => typeof s === 'string') || !Array.isArray(p.rows) || p.rows.length > 50000) throw Error('Invalid civic pack');
  const seen = new Set<string>();
  return p.rows.map(r => {
    if (!Array.isArray(r) || (r.length !== 12 && r.length !== 13) || !TYPES[r[0]] || !Number.isSafeInteger(r[1]) || r[1] <= 0 || !Number.isFinite(r[2]) || Math.abs(r[2]) > 90 || !Number.isFinite(r[3]) || Math.abs(r[3]) > 180 || r.slice(4).some(i => !Number.isSafeInteger(i) || i < 0 || i >= p.strings.length)) throw Error('Invalid civic record');
    const type = TYPES[r[0]], key = `${type}/${r[1]}`;
    if (seen.has(key)) throw Error('Duplicate civic identity'); seen.add(key);
    const museumRow = r.length === 13;
    const category = museumRow ? p.strings[r[4]] : '';
    const [name, number, street, city, postcode, full, hours, editedAt] = r.slice(museumRow ? 5 : 4).map(i => p.strings[i]);
    return { type, id: r[1], lat: r[2], lon: r[3], name, number, street, city, postcode, full, hours, editedAt, category };
  });
}
export function civicAddress(p: CivicPlace): string {
  return p.number && p.street ? [p.number + ' ' + p.street, p.city, p.postcode].filter(Boolean).join(', ') : p.full;
}

type PlacesIndex = { cityhalls?: CivicManifest; pharmacy24?: CivicManifest; museums?: CivicManifest };
let indexPromise: Promise<PlacesIndex | null> | null = null;
async function loadPlacesIndex(): Promise<PlacesIndex | null> {
  if (!indexPromise) {
    indexPromise = fetch('/places/index.json')
      .then(r => (r.ok ? (r.json() as Promise<PlacesIndex>) : null))
      .catch(() => { indexPromise = null; return null; });
  }
  return indexPromise;
}

const loaded = new Map<'cityhalls' | 'pharmacy24' | 'museums', { hash: string; rows: CivicPlace[] }>();
const loading = new Map<'cityhalls' | 'pharmacy24' | 'museums', Promise<CivicPlace[]>>();

export async function civicManifest(): Promise<CivicManifest | null> {
  return (await loadPlacesIndex())?.cityhalls ?? null;
}

export async function pharmacy24Manifest(): Promise<CivicManifest | null> {
  return (await loadPlacesIndex())?.pharmacy24 ?? null;
}
export async function museumsManifest(): Promise<CivicManifest | null> {
  return (await loadPlacesIndex())?.museums ?? null;
}

async function loadPlacePack(key: 'cityhalls' | 'pharmacy24' | 'museums'): Promise<CivicPlace[]> {
  const m = key === 'cityhalls' ? await civicManifest() : key === 'pharmacy24' ? await pharmacy24Manifest() : await museumsManifest();
  if (!m) return [];
  const cached = loaded.get(key);
  if (cached?.hash === m.sha256) return cached.rows;
  const pending = loading.get(key);
  if (pending) return pending;
  const run = (async () => {
    if (m.bytes > 2 * 1048576 || !/^[a-f0-9]{64}$/.test(m.sha256)) throw Error('Invalid place pack manifest');
    const r = await fetch(`${m.path}?sha256=${m.sha256}`);
    if (!r.ok) return [];
    const bytes = await readBounded(r, m.bytes);
    if (bytes.length !== m.bytes) throw Error('Incomplete place pack');
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)))].map(v => v.toString(16).padStart(2, '0')).join('');
    if (hash !== m.sha256) throw Error('Place pack checksum mismatch');
    const rows = decodeCivicPack(bytes, m.rawBytes);
    if (rows.length !== m.records) throw Error('Place pack record count mismatch');
    loaded.set(key, { hash, rows });
    return rows;
  })().finally(() => { loading.delete(key); });
  loading.set(key, run);
  return run;
}

if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.hidden) loaded.clear(); });

export async function civicNearby(origin: { lat: number; lon: number }, radiusM = 6000, limit = 15): Promise<PoiRecord[]> {
  const rows = await loadPlacePack('cityhalls');
  const cos = Math.cos(origin.lat * Math.PI / 180);
  return rows.map(p => ({ p, distance: Math.hypot(p.lat - origin.lat, (p.lon - origin.lon) * cos) * 111320 }))
    .filter(r => r.distance <= radiusM).sort((a, b) => a.distance - b.distance).slice(0, limit).map(({ p }) => ({
      id: `osm-poi-${p.type}-${p.id}`, name: p.name || 'Mapped town hall', kind: 'cityhall',
      sub: `${civicAddress(p) || 'Address not mapped'} · OSM${p.type !== 'node' ? ' · area center, not entrance' : ''}`,
      lat: p.lat, lon: p.lon, my: mercY(p.lat), glyph: 'sub:townhall', priority: 0, minSpan: 0.55,
    }));
}

export async function pharmacy24Nearby(origin: { lat: number; lon: number }, radiusM = 24000, limit = 15): Promise<PoiRecord[]> {
  const rows = await loadPlacePack('pharmacy24');
  const cos = Math.cos(origin.lat * Math.PI / 180);
  return rows.map(p => ({ p, distance: Math.hypot(p.lat - origin.lat, (p.lon - origin.lon) * cos) * 111320 }))
    .filter(r => r.distance <= radiusM).sort((a, b) => a.distance - b.distance).slice(0, limit).map(({ p }) => ({
      id: `osm-poi-${p.type}-${p.id}`, name: p.name || '24-hour pharmacy', kind: 'pharmacy24',
      sub: `${civicAddress(p) || 'Address not mapped'} · ${p.hours || '24/7'} · OSM`,
      lat: p.lat, lon: p.lon, my: mercY(p.lat), glyph: 'sub:pharmacy_24h', priority: 0, minSpan: 0.55,
    }));
}

const museumLabel = (category: string) => category === 'art' ? 'Art museum / gallery' : category === 'history' ? 'History museum' : category === 'science' ? 'Science / technology museum' : 'Museum';
export async function museumsNearby(origin: { lat: number; lon: number }, radiusM = 30000, limit = 18): Promise<PoiRecord[]> {
  const rows = await loadPlacePack('museums');
  const cos = Math.cos(origin.lat * Math.PI / 180);
  return rows.map(p => ({ p, distance: Math.hypot(p.lat - origin.lat, (p.lon - origin.lon) * cos) * 111320 }))
    .filter(r => r.distance <= radiusM).sort((a,b) => a.distance-b.distance).slice(0,limit).map(({p}) => ({
      id:`osm-poi-${p.type}-${p.id}`, name:p.name || museumLabel(p.category), kind:'landmark',
      sub:`${museumLabel(p.category)} · ${civicAddress(p) || 'Address not mapped'} · OSM${p.type !== 'node' ? ' · mapped feature center' : ''}`,
      lat:p.lat, lon:p.lon, my:mercY(p.lat), glyph:p.category === 'art' ? 'sub:museum_art' : p.category === 'history' ? 'sub:museum_history' : p.category === 'science' ? 'sub:museum_science' : 'sub:museum', priority:0, minSpan:0.55,
    }));
}

export async function searchMuseumsOffline(query: string, limit = 8, bias?: { lat: number; lon: number }): Promise<GeocodedPlace[]> {
  const tokens = query.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  const wantsMuseum = tokens.some(t => ['museum','museums','gallery','galleries','art','history','historical','science','technology'].includes(t));
  if (!tokens.length || (!wantsMuseum && !/\d/.test(query) && tokens.join('').length < 4)) return [];
  const rows = await loadPlacePack('museums');
  const cos = bias ? Math.cos(bias.lat * Math.PI / 180) : 1;
  return rows.map(p => {
    const addr = civicAddress(p), category = museumLabel(p.category);
    const hay = `${p.name} ${addr} ${p.city} ${p.postcode} ${category} museum gallery art history science technology`.toLowerCase();
    return { p, addr, hay, score: (addr ? -10 : 0) + (bias ? Math.hypot(p.lat-bias.lat,(p.lon-bias.lon)*cos)*0.25 : 0) };
  }).filter(x => tokens.every(t => x.hay.includes(t))).sort((a,b)=>a.score-b.score).slice(0,limit).map(({p,addr})=>({
    id:`osm-museum-${p.type}-${p.id}`, name:addr ? `${p.name || museumLabel(p.category)} (${addr})` : (p.name || museumLabel(p.category)),
    subtitle:`${museumLabel(p.category)} · ${addr || 'Address not mapped'} · OSM`, lat:p.lat,lon:p.lon,
    kind:'landmark',source:'OSM_ADDRESS',streetName:p.street||undefined,houseNumber:p.number||undefined,city:p.city||undefined,zip:p.postcode||undefined,
  }));
}

export async function searchPharmacy24Offline(query: string, limit = 8, bias?: { lat: number; lon: number }): Promise<GeocodedPlace[]> {
  const tokens = query.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const wantsPharmacy = tokens.some(t => ['pharmacy', 'pharmacies', '24h', '24hr', '24', 'rx', 'cvs', 'walgreens', 'rite', 'farmacia'].includes(t));
  const addrLike = /\d/.test(query);
  if (!wantsPharmacy && !addrLike && tokens.join('').length < 3) return [];
  const rows = await loadPlacePack('pharmacy24');
  const cos = bias ? Math.cos(bias.lat * Math.PI / 180) : 1;
  const scored: Array<{ score: number; place: GeocodedPlace }> = [];
  for (const p of rows) {
    const addr = civicAddress(p);
    const hay = `${p.name} ${addr} ${p.city} ${p.postcode} ${p.hours} 24h 24/7 pharmacy`.toLowerCase();
    if (!tokens.every(t => hay.includes(t))) continue;
    let score = 0;
    if (p.number && tokens.includes(p.number.toLowerCase())) score -= 30;
    if (addr) score -= 10;
    if (bias) score += Math.hypot(p.lat - bias.lat, (p.lon - bias.lon) * cos) * 0.25;
    scored.push({
      score,
      place: {
        id: `osm-rx24-${p.type}-${p.id}`,
        name: addr ? `${p.name || '24-hour pharmacy'} (${addr})` : (p.name || '24-hour pharmacy'),
        subtitle: `${addr || 'Address not mapped'} · ${p.hours || '24/7'} · OSM`,
        lat: p.lat, lon: p.lon, kind: 'pharmacy24', source: 'OSM_ADDRESS',
        streetName: p.street || undefined, houseNumber: p.number || undefined,
        city: p.city || undefined, zip: p.postcode || undefined,
      },
    });
  }
  scored.sort((a, b) => a.score - b.score);
  return scored.slice(0, limit).map(x => x.place);
}
