import { inflateSync } from 'fflate';

/**
 * WNP1 reader for OSM-tagged colleges/universities, bars/pubs/nightclubs and places of worship
 * (scripts/geofabrik/build-poi-pack.mjs). Lossless with the extracted records. Addresses are the tags a
 * mapper entered (housenumber+street, city, postcode or addr:full); a missing address stays missing.
 */
export interface PoiPack {
  region: string;
  count: number;
  subs: string[];
  streets: string[]; cities: string[]; postcodes: string[]; religions: string[]; denominations: string[];
  osmId: Float64Array;
  sub: Uint8Array;
  isWay: Uint8Array;
  lat: Float64Array;
  lon: Float64Array;
  street: Uint32Array; city: Uint32Array; postcode: Uint32Array; religion: Uint32Array; denomination: Uint32Array;
  names: string[]; houseNumbers: string[]; fullAddresses: string[];
}

export function decodePoiPack(packed: Uint8Array): PoiPack {
  const raw = inflateSync(packed);
  if (String.fromCharCode(raw[0], raw[1], raw[2], raw[3]) !== 'WNP1') throw new Error('Not a WNP1 place pack.');
  const headerLength = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getUint32(4, true);
  const h = JSON.parse(new TextDecoder().decode(raw.subarray(8, 8 + headerLength))) as Pick<PoiPack, 'region' | 'count' | 'subs' | 'streets' | 'cities' | 'postcodes' | 'religions' | 'denominations'>;
  const read = (b: Uint8Array, o: { i: number }) => { let v = 0, m = 1, x: number; do { x = b[o.i++]; v += (x & 127) * m; m *= 128; } while (x & 128); return v; };
  const unzig = (v: number) => (v % 2 === 1 ? -(v + 1) / 2 : v / 2);
  const sections: Uint8Array[] = [];
  let p = 8 + headerLength;
  for (let k = 0; k < 12; k++) { const o = { i: p }; const length = read(raw, o); sections.push(raw.subarray(o.i, o.i + length)); p = o.i + length; }
  const n = h.count, td = new TextDecoder();
  const split = (b: Uint8Array) => (n ? td.decode(b).split('\n') : []);
  const out: PoiPack = {
    ...h, osmId: new Float64Array(n), sub: new Uint8Array(n), isWay: new Uint8Array(n), lat: new Float64Array(n), lon: new Float64Array(n),
    street: new Uint32Array(n), city: new Uint32Array(n), postcode: new Uint32Array(n), religion: new Uint32Array(n), denomination: new Uint32Array(n),
    names: split(sections[9]), houseNumbers: split(sections[10]), fullAddresses: split(sections[11]),
  };
  const c = sections.map(() => ({ i: 0 }));
  let id = 0, la = 0, lo = 0;
  for (let i = 0; i < n; i++) {
    id += unzig(read(sections[0], c[0])); const st = read(sections[1], c[1]);
    la += unzig(read(sections[2], c[2])); lo += unzig(read(sections[3], c[3]));
    out.osmId[i] = id; out.sub[i] = st >> 1; out.isWay[i] = st & 1; out.lat[i] = la / 1e7; out.lon[i] = lo / 1e7;
    out.street[i] = read(sections[4], c[4]); out.city[i] = read(sections[5], c[5]); out.postcode[i] = read(sections[6], c[6]);
    out.religion[i] = read(sections[7], c[7]); out.denomination[i] = read(sections[8], c[8]);
  }
  return out;
}

/** The address exactly as mapped, or '' when the OSM feature has none. */
export function poiTaggedAddress(pack: PoiPack, i: number): string {
  const number = pack.houseNumbers[i], street = pack.streets[pack.street[i]];
  const city = pack.cities[pack.city[i]], postcode = pack.postcodes[pack.postcode[i]];
  if (number && street) return `${number} ${street}${city ? `, ${city}` : ''}${postcode ? ` ${postcode}` : ''}`;
  return pack.fullAddresses[i] || '';
}
