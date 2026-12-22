import { inflateSync } from 'fflate';

/**
 * WNR1 — Approximate Street-Range Index (NOT a lossless address book) (built by scripts/geofabrik/build-address-range-pack.mjs).
 * Collapses sequential same-parity house numbers on each (street, city, postcode) into compact
 * range intervals: (startNum, endNum, parity, startLat, startLon, endLat, endLon, count),
 * Intermediate coordinates are interpolated by lookupInAddressRangePack. Never use this
 * for exact address navigation; use the WNA1 node pack for exact coordinates.
 *
 * parity: 0 = single/non-numeric or mixed, 1 = odd, 2 = even.
 */
export interface AddressRangePack {
  region: string;
  rangeCount: number;
  sourceAddresses: number;
  streets: string[];
  cities: string[];
  postcodes: string[];
  streetIdx: Uint32Array;
  cityIdx: Uint32Array;
  postcodeIdx: Uint32Array;
  startNum: Int32Array;
  endNum: Int32Array;
  parity: Uint8Array;
  startLat: Float64Array;
  startLon: Float64Array;
  endLat: Float64Array;
  endLon: Float64Array;
  exactStrings: string[]; // non-empty when house number had alpha/unit suffix
}

export function decodeAddressRangePack(packed: Uint8Array): AddressRangePack {
  const raw = inflateSync(packed);
  const magic = String.fromCharCode(raw[0], raw[1], raw[2], raw[3]);
  if (magic !== 'WNR1') throw new Error(`Not a WNR1 range address pack (magic ${magic}).`);
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const hl = view.getUint32(4, true);
  const h = JSON.parse(new TextDecoder().decode(raw.subarray(8, 8 + hl))) as {
    region: string;
    rangeCount: number;
    sourceAddresses: number;
    streets: string[];
    cities: string[];
    postcodes: string[];
  };
  let p = 8 + hl;
  const rd = (b: Uint8Array, o: { i: number }) => {
    let v = 0, m = 1, x: number;
    do { x = b[o.i++]; v += (x & 127) * m; m *= 128; } while (x & 128);
    return v;
  };
  const uz = (v: number) => (v % 2 === 1 ? -(v + 1) / 2 : v / 2);
  const sec: Uint8Array[] = [];
  for (let k = 0; k < 12; k++) {
    const o = { i: p };
    const len = rd(raw, o);
    sec.push(raw.subarray(o.i, o.i + len));
    p = o.i + len;
  }
  const n = h.rangeCount;
  const out: AddressRangePack = {
    region: h.region,
    rangeCount: n,
    sourceAddresses: h.sourceAddresses,
    streets: h.streets,
    cities: h.cities,
    postcodes: h.postcodes,
    streetIdx: new Uint32Array(n),
    cityIdx: new Uint32Array(n),
    postcodeIdx: new Uint32Array(n),
    startNum: new Int32Array(n),
    endNum: new Int32Array(n),
    parity: sec[5],
    startLat: new Float64Array(n),
    startLon: new Float64Array(n),
    endLat: new Float64Array(n),
    endLon: new Float64Array(n),
    exactStrings: n ? new TextDecoder().decode(sec[11]).split('\n') : [],
  };
  const c = sec.map(() => ({ i: 0 }));
  let s = 0, sLa = 0, sLo = 0;
  for (let i = 0; i < n; i++) {
    s += rd(sec[0], c[0]);
    out.streetIdx[i] = s;
    out.cityIdx[i] = rd(sec[1], c[1]);
    out.postcodeIdx[i] = rd(sec[2], c[2]);
    const stN = uz(rd(sec[3], c[3]));
    const spanN = rd(sec[4], c[4]);
    out.startNum[i] = stN;
    out.endNum[i] = stN + spanN;
    sLa += uz(rd(sec[6], c[6]));
    sLo += uz(rd(sec[7], c[7]));
    const dLa = uz(rd(sec[8], c[8]));
    const dLo = uz(rd(sec[9], c[9]));
    out.startLat[i] = sLa / 1e6;
    out.startLon[i] = sLo / 1e6;
    out.endLat[i] = (sLa + dLa) / 1e6;
    out.endLon[i] = (sLo + dLo) / 1e6;
    rd(sec[10], c[10]); // source count per range
  }
  return out;
}

export function lookupInAddressRangePack(
  pack: AddressRangePack,
  houseNumber: string,
  streetMatch: (street: string) => boolean,
  limit = 8,
): Array<{ number: string; street: string; city: string; postcode: string; lat: number; lon: number; interpolated: boolean }> {
  const numStr = houseNumber.trim();
  const parsed = /^\d+/.exec(numStr);
  const num = parsed ? Number(parsed[0]) : NaN;
  const hasSuffix = parsed ? parsed[0].length < numStr.length : true;
  const results: Array<{ number: string; street: string; city: string; postcode: string; lat: number; lon: number; interpolated: boolean }> = [];

  for (let si = 0; si < pack.streets.length && results.length < limit; si++) {
    if (!streetMatch(pack.streets[si])) continue;
    let lo = 0, hi = pack.rangeCount;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (pack.streetIdx[mid] < si) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < pack.rangeCount && pack.streetIdx[i] === si && results.length < limit; i++) {
      const exact = pack.exactStrings[i];
      if (exact) {
        if (exact.toLowerCase() !== numStr.toLowerCase()) continue;
        results.push({
          number: exact,
          street: pack.streets[si],
          city: pack.cities[pack.cityIdx[i]],
          postcode: pack.postcodes[pack.postcodeIdx[i]],
          lat: pack.startLat[i],
          lon: pack.startLon[i],
          interpolated: false,
        });
        continue;
      }
      if (hasSuffix || !Number.isFinite(num)) continue;
      const a = pack.startNum[i], b = pack.endNum[i], par = pack.parity[i];
      if (num < a || num > b) continue;
      if (par === 1 && (num & 1) === 0) continue;
      if (par === 2 && (num & 1) === 1) continue;
      const t = b > a ? (num - a) / (b - a) : 0;
      results.push({
        number: String(num),
        street: pack.streets[si],
        city: pack.cities[pack.cityIdx[i]],
        postcode: pack.postcodes[pack.postcodeIdx[i]],
        lat: pack.startLat[i] + (pack.endLat[i] - pack.startLat[i]) * t,
        lon: pack.startLon[i] + (pack.endLon[i] - pack.startLon[i]) * t,
        interpolated: a !== b,
      });
    }
  }
  return results;
}
