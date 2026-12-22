import { inflateSync } from 'fflate';

/**
 * WNA1 offline address pack reader (built by scripts/geofabrik/build-address-pack.mjs).
 * Lossless with the OSM extract: node id, street, house number, city, postcode, lat/lon at 1e-7°.
 * Used by the server rehydrator (PostgreSQL is a cache of these files) and usable fully offline in the browser.
 */
export interface AddressPack {
  region: string;
  count: number;
  streets: string[];
  cities: string[];
  postcodes: string[];
  osmNodeId: Float64Array;
  streetIdx: Uint32Array;
  lat: Float64Array;
  lon: Float64Array;
  cityIdx: Uint32Array;
  postcodeIdx: Uint32Array;
  numbers: string[];
}

export function decodeAddressPack(packed: Uint8Array): AddressPack {
  const raw = inflateSync(packed);
  const magic = String.fromCharCode(raw[0], raw[1], raw[2], raw[3]);
  if (magic !== 'WNA1') throw new Error(`Not a WNA1 address pack (magic ${magic}).`);
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const hl = view.getUint32(4, true);
  const h = JSON.parse(new TextDecoder().decode(raw.subarray(8, 8 + hl))) as { region: string; count: number; streets: string[]; cities: string[]; postcodes: string[] };
  let p = 8 + hl;
  const rd = (b: Uint8Array, o: { i: number }) => { let v = 0, m = 1, x: number; do { x = b[o.i++]; v += (x & 127) * m; m *= 128; } while (x & 128); return v; };
  const uz = (v: number) => (v % 2 === 1 ? -(v + 1) / 2 : v / 2);
  const sec: Uint8Array[] = [];
  for (let k = 0; k < 7; k++) { const o = { i: p }; const len = rd(raw, o); sec.push(raw.subarray(o.i, o.i + len)); p = o.i + len; }
  const n = h.count;
  const out: AddressPack = {
    region: h.region, count: n, streets: h.streets, cities: h.cities, postcodes: h.postcodes,
    osmNodeId: new Float64Array(n), streetIdx: new Uint32Array(n), lat: new Float64Array(n), lon: new Float64Array(n),
    cityIdx: new Uint32Array(n), postcodeIdx: new Uint32Array(n),
    numbers: n ? new TextDecoder().decode(sec[6]).split('\n') : [],
  };
  const c = sec.map(() => ({ i: 0 }));
  let a = 0, s = 0, la = 0, lo = 0;
  for (let i = 0; i < n; i++) {
    a += uz(rd(sec[0], c[0])); s += rd(sec[1], c[1]); la += uz(rd(sec[2], c[2])); lo += uz(rd(sec[3], c[3]));
    out.osmNodeId[i] = a; out.streetIdx[i] = s; out.lat[i] = la / 1e7; out.lon[i] = lo / 1e7;
    out.cityIdx[i] = rd(sec[4], c[4]); out.postcodeIdx[i] = rd(sec[5], c[5]);
  }
  return out;
}

/** One exact source node; never an interpolated house number or fabricated entrance. */
export interface ExactAddressHit {
  osmNodeId: number; number: string; street: string; city: string; postcode: string; lat: number; lon: number;
}

/**
 * Low-allocation exact lookup over the existing WNA1 columns.
 * Unlike decodeAddressPack, this does not materialize six count-sized typed arrays
 * (36 bytes/address) or split every house number into a JS string. It still inflates
 * one verified regional payload; it is not a zero-RAM or paged-address claim.
 */
export function searchExactAddressBytes(packed: Uint8Array, options: {
  number: string;
  streetMatches: (street: string) => boolean;
  accept?: (hit: ExactAddressHit) => boolean;
  limit?: number;
  expectedRegion?: string;
  expectedCount?: number;
}): { region: string; count: number; hits: ExactAddressHit[]; rawBytes: number; avoidedTypedArrayBytes: number } {
  const raw = inflateSync(packed);
  if (raw.length < 8 || String.fromCharCode(...raw.subarray(0, 4)) !== 'WNA1') throw Error('Not an exact WNA1 address book.');
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength), hl = view.getUint32(4, true);
  if (hl > raw.length - 8) throw Error('Truncated address header.');
  const decoder = new TextDecoder();
  const header = JSON.parse(decoder.decode(raw.subarray(8, 8 + hl))) as { region: string; count: number; streets: string[]; cities: string[]; postcodes: string[] };
  if (!Number.isSafeInteger(header.count) || header.count < 0 || header.count > 20_000_000 || !Array.isArray(header.streets) || !Array.isArray(header.cities) || !Array.isArray(header.postcodes)) throw Error('Invalid address book header.');
  if ((options.expectedRegion !== undefined && header.region !== options.expectedRegion) || (options.expectedCount !== undefined && header.count !== options.expectedCount)) throw Error('Address catalog does not match its payload.');
  const rd = (bytes: Uint8Array, cursor: { i: number }): number => {
    let value = 0, mul = 1;
    for (let k = 0; k < 8; k++) {
      if (cursor.i >= bytes.length) throw Error('Truncated address column.');
      const b = bytes[cursor.i++]; value += (b & 127) * mul;
      if (!(b & 128)) { if (!Number.isSafeInteger(value)) throw Error('Unsafe address integer.'); return value; }
      mul *= 128;
    }
    throw Error('Invalid address integer.');
  };
  const sections: Uint8Array[] = []; let pos = 8 + hl;
  for (let k = 0; k < 7; k++) {
    const c = { i: pos }, length = rd(raw, c);
    if (length > raw.length - c.i) throw Error('Truncated address section.');
    sections.push(raw.subarray(c.i, c.i + length)); pos = c.i + length;
  }
  if (pos !== raw.length) throw Error('Unexpected address payload tail.');
  const wanted = new Set<number>();
  header.streets.forEach((street, i) => { if (typeof street === 'string' && options.streetMatches(street)) wanted.add(i); });
  const result = { region: header.region, count: header.count, hits: [] as ExactAddressHit[], rawBytes: raw.length, avoidedTypedArrayBytes: header.count * 36 };
  const limit = Math.max(0, Math.min(100, options.limit ?? 12));
  if (!wanted.size || !limit) return result;
  let lastStreet = -1; for (const i of wanted) lastStreet = Math.max(lastStreet, i);
  const cursors = Array.from({ length: 6 }, () => ({ i: 0 })), numbers = sections[6];
  const normalize = (s: string) => s.normalize('NFC').trim().toLowerCase();
  const number = normalize(options.number);
  const unzig = (n: number) => n % 2 ? -(n + 1) / 2 : n / 2;
  let id = 0, streetIndex = 0, lat = 0, lon = 0, numberAt = 0;
  for (let i = 0; i < header.count; i++) {
    id += unzig(rd(sections[0], cursors[0])); streetIndex += rd(sections[1], cursors[1]);
    lat += unzig(rd(sections[2], cursors[2])); lon += unzig(rd(sections[3], cursors[3]));
    const city = rd(sections[4], cursors[4]), postcode = rd(sections[5], cursors[5]);
    if (streetIndex > lastStreet) break;
    const start = numberAt; while (numberAt < numbers.length && numbers[numberAt] !== 10) numberAt++;
    const end = numberAt; numberAt++;
    if (!wanted.has(streetIndex)) continue;
    const houseNumber = decoder.decode(numbers.subarray(start, end));
    if (number && normalize(houseNumber) !== number) continue;
    if (header.streets[streetIndex] === undefined || header.cities[city] === undefined || header.postcodes[postcode] === undefined) throw Error('Invalid address dictionary index.');
    const hit: ExactAddressHit = { osmNodeId: id, number: houseNumber, street: header.streets[streetIndex], city: header.cities[city], postcode: header.postcodes[postcode], lat: lat / 1e7, lon: lon / 1e7 };
    if (!options.accept || options.accept(hit)) result.hits.push(hit);
    if (result.hits.length >= limit) break;
  }
  return result;
}

/** Exact house-number + street-prefix lookup (records are street-sorted, so the scan is a binary-searched range). */
export function searchAddressPack(pack: AddressPack, number: string, streetPrefix: string, limit = 8): Array<{ label: string; lat: number; lon: number; osmNodeId: number }> {
  const q = streetPrefix.trim().toLowerCase();
  const out: Array<{ label: string; lat: number; lon: number; osmNodeId: number }> = [];
  if (!q) return out;
  for (let si = 0; si < pack.streets.length && out.length < limit; si++) {
    if (!pack.streets[si].toLowerCase().startsWith(q)) continue;
    let lo = 0, hi = pack.count;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (pack.streetIdx[mid] < si) lo = mid + 1; else hi = mid; }
    for (let i = lo; i < pack.count && pack.streetIdx[i] === si && out.length < limit; i++) {
      if (number && pack.numbers[i] !== number) continue;
      const city = pack.cities[pack.cityIdx[i]];
      out.push({ label: `${pack.numbers[i]} ${pack.streets[si]}${city ? `, ${city}` : ''}`, lat: pack.lat[i], lon: pack.lon[i], osmNodeId: pack.osmNodeId[i] });
    }
  }
  return out;
}
