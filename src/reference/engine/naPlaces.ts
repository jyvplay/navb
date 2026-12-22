/**
 * naPlaces.ts — Offline gazetteer of every North American city/town ≥ 5,000 people
 * (GeoNames cities5000, CC-BY 4.0; US/CA/MX; 10,727 places incl. all capitals).
 *
 * Parsed lazily from a single packed string into parallel arrays (no per-place objects until a
 * search returns), so the resident cost on the watch is ~0.6 MB instead of several MB of objects.
 */
import type { GeocodedPlace } from '../types/navigation';
import { NA_PLACES_COUNT, naPlacesText } from '../data/geo/naPlaces.generated';

interface PlaceIndex {
  names: string[];
  lower: string[];
  adm: string[];
  cc: string[];
  lat: Float32Array;
  lon: Float32Array;
  pop: Uint32Array;
  rank: Uint8Array;
}
let INDEX: PlaceIndex | null = null;

const COUNTRY_LABEL: Record<string, string> = { US: 'USA', CA: 'Canada', MX: 'Mexico' };

function normalize(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

export function getNaPlaceIndex(): PlaceIndex {
  if (INDEX) return INDEX;
  const lines = naPlacesText().split('\n');
  const n = lines.length;
  const idx: PlaceIndex = { names: new Array(n), lower: new Array(n), adm: new Array(n), cc: new Array(n), lat: new Float32Array(n), lon: new Float32Array(n), pop: new Uint32Array(n), rank: new Uint8Array(n) };
  for (let i = 0; i < n; i++) {
    const f = lines[i].split('|');
    idx.names[i] = f[0];
    idx.lower[i] = normalize(f[0]);
    idx.adm[i] = f[1];
    idx.cc[i] = f[2];
    idx.lat[i] = Number(f[3]);
    idx.lon[i] = Number(f[4]);
    idx.pop[i] = Number(f[5]) || 0;
    idx.rank[i] = Number(f[6]) || 3;
  }
  INDEX = idx;
  return idx;
}

export function naPlaceCount(): number {
  return NA_PLACES_COUNT;
}

function fmtPop(p: number): string {
  if (p >= 1_000_000) return `${(p / 1_000_000).toFixed(1)}M`;
  if (p >= 1000) return `${Math.round(p / 1000)}k`;
  return String(p);
}

export function naPlaceToGeocoded(i: number, idx = getNaPlaceIndex()): GeocodedPlace {
  const rankLabel = idx.rank[i] === 0 ? 'National capital' : idx.rank[i] === 1 ? 'State/Province capital' : idx.rank[i] === 2 ? 'County seat' : 'City/Town';
  return {
    id: `na-place-${i}`,
    name: `${idx.names[i]}, ${idx.adm[i]}`,
    subtitle: `${COUNTRY_LABEL[idx.cc[i]] ?? idx.cc[i]} • ${rankLabel} • pop ${fmtPop(idx.pop[i])} • offline gazetteer`,
    lat: idx.lat[i],
    lon: idx.lon[i],
    kind: 'city',
    source: 'OFFLINE_GAZETTEER',
    city: idx.names[i],
    state: idx.adm[i],
  };
}

/**
 * Token search: every token must match the name or admin1/country ("portland or", "san jose ca",
 * "monterrey nuevo leon"). Results ordered by match quality, then administrative rank, then population.
 */
export function searchNaPlaces(query: string, limit = 12): GeocodedPlace[] {
  const q = normalize(query.trim());
  if (q.length < 2) return [];
  const idx = getNaPlaceIndex();
  const tokens = q.split(/[\s,]+/).filter(Boolean);
  const scored: Array<{ i: number; s: number }> = [];
  for (let i = 0; i < idx.names.length; i++) {
    const name = idx.lower[i];
    const adm = idx.adm[i].toLowerCase();
    const cc = idx.cc[i].toLowerCase();
    const country = (COUNTRY_LABEL[idx.cc[i]] ?? '').toLowerCase();
    let ok = true;
    let s = 0;
    for (const tk of tokens) {
      if (name === tk) s += 0;
      else if (name.startsWith(tk)) s += 2;
      else if (name.includes(tk)) s += 6;
      else if (adm === tk || cc === tk || country === tk || adm.startsWith(tk) || country.startsWith(tk)) s += 1;
      else { ok = false; break; }
    }
    if (!ok) continue;
    if (name === q) s -= 5;
    s += idx.rank[i] * 0.5;
    s -= Math.min(3, Math.log10(Math.max(1, idx.pop[i])) * 0.4);
    scored.push({ i, s });
  }
  scored.sort((x, y) => x.s - y.s || idx.pop[y.i] - idx.pop[x.i]);
  return scored.slice(0, limit).map(x => naPlaceToGeocoded(x.i, idx));
}

/** Nearest place to a coordinate (reverse lookup) with distance in km. */
export function nearestNaPlace(lat: number, lon: number, minPop = 0): { place: GeocodedPlace; distKm: number } | null {
  const idx = getNaPlaceIndex();
  const cos = Math.cos((lat * Math.PI) / 180);
  let best = -1, bestD2 = Infinity;
  for (let i = 0; i < idx.names.length; i++) {
    if (idx.pop[i] < minPop) continue;
    const dy = (idx.lat[i] - lat) * 110.574;
    const dx = (idx.lon[i] - lon) * 111.32 * cos;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) { bestD2 = d2; best = i; }
  }
  if (best < 0) return null;
  return { place: naPlaceToGeocoded(best, idx), distKm: Math.sqrt(bestD2) };
}

/** Deterministic random place sampler for route tests (seeded LCG). */
export function sampleNaPlaces(seed: number, count: number, minPop = 20000, countries: string[] = ['US', 'CA', 'MX']): number[] {
  const idx = getNaPlaceIndex();
  const pool: number[] = [];
  for (let i = 0; i < idx.names.length; i++) if (idx.pop[i] >= minPop && countries.includes(idx.cc[i])) pool.push(i);
  let s = (seed >>> 0) || 1;
  const next = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  const out: number[] = [];
  for (let k = 0; k < count; k++) out.push(pool[Math.floor(next() * pool.length)]);
  return out;
}
