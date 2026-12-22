#!/usr/bin/env node
/**
 * Reproducible offline basemap builder.
 *
 * Source: Natural Earth (public domain) — https://www.naturalearthdata.com
 *   via https://github.com/nvkelso/natural-earth-vector (geojson/)
 *
 * Usage:  node scripts/build-geodata.mjs [/path/to/geojson/dir]
 * Output: src/reference/data/geo/basemap.generated.ts
 *
 * Pipeline per layer:
 *   1. Douglas-Peucker simplification (layer-specific tolerance in degrees)
 *   2. Quantize to 0.01° (≈1.1 km) and store as interleaved Int16 [lon*100, lat*100]
 *   3. Base64-encode the Int16Array + a per-ring point-count array
 * The watch decodes once at boot straight into Float32Arrays (no JSON geometry parse).
 */
import fs from 'node:fs';
import path from 'node:path';

const SRC = process.argv[2] || '/tmp/ne';
const OUT = path.resolve('src/reference/data/geo/basemap.generated.ts');
const Q = 100; // quantization: 0.01 degree

const read = (name) => JSON.parse(fs.readFileSync(path.join(SRC, `${name}.geojson`), 'utf8'));

function perpDist(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  if (dx === 0 && dy === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function simplify(pts, tol) {
  if (pts.length <= 2) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    let maxD = 0;
    let idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = perpDist(pts[i], pts[s], pts[e]);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD > tol && idx > 0) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

function ringArea(r) {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]);
  return Math.abs(a / 2);
}

function ringsOf(geom, polygon) {
  if (!geom) return [];
  const t = geom.type;
  if (t === 'Polygon') return geom.coordinates;
  if (t === 'MultiPolygon') return geom.coordinates.flat();
  if (t === 'LineString') return [geom.coordinates];
  if (t === 'MultiLineString') return geom.coordinates;
  return polygon ? [] : [];
}

/** Encodes rings into { s: base64 Int16 interleaved lon/lat, p: point counts } */
function encodeLayer(features, { tol, polygon, minArea = 0, filter = () => true }) {
  const coords = [];
  const parts = [];
  for (const f of features) {
    if (!filter(f)) continue;
    for (const ring of ringsOf(f.geometry, polygon)) {
      if (polygon && minArea > 0 && ringArea(ring) < minArea) continue;
      const simp = simplify(ring, tol);
      // quantize + dedupe consecutive identical points
      const q = [];
      for (const [lon, lat] of simp) {
        const x = Math.round(lon * Q);
        const y = Math.round(lat * Q);
        const last = q[q.length - 1];
        if (!last || last[0] !== x || last[1] !== y) q.push([x, y]);
      }
      if (q.length < (polygon ? 4 : 2)) continue;
      parts.push(q.length);
      for (const [x, y] of q) coords.push(x, y);
    }
  }
  const buf = Buffer.from(new Int16Array(coords).buffer);
  return { s: buf.toString('base64'), p: parts, n: coords.length / 2 };
}

const r2 = (v) => Math.round(v * 100) / 100;

// ---------- Layers ----------
const land110 = read('ne_110m_land');
const land50 = read('ne_50m_land');
const borders = read('ne_50m_admin_0_boundary_lines_land');
const admin1Lines = read('ne_50m_admin_1_states_provinces_lines');
const lakes = read('ne_50m_lakes');
const rivers = read('ne_50m_rivers_lake_centerlines');
const parks = read('ne_10m_parks_and_protected_lands_area');

const layers = {
  landLo: encodeLayer(land110.features, { tol: 0.12, polygon: true, minArea: 0.5 }),
  landHi: encodeLayer(land50.features, { tol: 0.04, polygon: true, minArea: 0.012 }),
  borders: encodeLayer(borders.features, { tol: 0.05, polygon: false }),
  states: encodeLayer(admin1Lines.features, { tol: 0.045, polygon: false }),
  lakes: encodeLayer(lakes.features, { tol: 0.03, polygon: true, minArea: 0.01 }),
  rivers: encodeLayer(rivers.features, {
    tol: 0.05,
    polygon: false,
    filter: (f) => (f.properties.scalerank ?? 9) <= 6 && f.properties.featurecla !== 'Lake Centerline',
  }),
  parks: encodeLayer(parks.features, { tol: 0.01, polygon: true }),
};

// ---------- Labels ----------
const countries = read('ne_110m_admin_0_countries').features
  .map((f) => [f.properties.NAME, r2(f.properties.LABEL_Y), r2(f.properties.LABEL_X), f.properties.LABELRANK])
  .filter((c) => c[0] && Number.isFinite(c[1]));

const states = read('ne_110m_admin_1_states_provinces').features
  .map((f) => [f.properties.name, f.properties.postal, r2(f.properties.latitude), r2(f.properties.longitude)])
  .filter((s) => s[0] && Number.isFinite(s[2]));

const lakeLabels = lakes.features
  .filter((f) => f.properties.name && (f.properties.scalerank ?? 9) <= 6)
  .map((f) => {
    const rings = ringsOf(f.geometry, true);
    let best = rings[0];
    for (const r of rings) if (ringArea(r) > ringArea(best)) best = r;
    let sx = 0;
    let sy = 0;
    for (const [x, y] of best) {
      sx += x;
      sy += y;
    }
    return [f.properties.name, r2(sy / best.length), r2(sx / best.length), f.properties.scalerank ?? 6];
  });

// ---------- POIs ----------
const NA = new Set(['USA', 'CAN', 'MEX']);
const cities = read('ne_10m_populated_places_simple').features
  .map((f) => f.properties)
  .filter((p) => (NA.has(p.adm0_a3) && p.pop_max >= 50000) || p.scalerank <= 2 || p.pop_max >= 2500000)
  .sort((a, b) => b.pop_max - a.pop_max)
  .map((p) => [
    p.nameascii || p.name,
    r2(p.latitude),
    r2(p.longitude),
    p.pop_max,
    p.adm0cap ? 2 : p.adm1name && p.featurecla?.includes('Admin-1 capital') ? 1 : 0,
    p.adm0_a3 === 'USA' ? p.adm1name || '' : p.adm0_a3,
  ]);

const peaks = read('ne_10m_geography_regions_elevation_points').features
  .map((f) => f.properties)
  .filter((p) => p.name && Number.isFinite(p.elevation))
  .map((p) => [p.name, r2(p.lat_y), r2(p.long_x), Math.round(p.elevation), p.featurecla === 'pass' ? 1 : 0]);

const airports = read('ne_10m_airports').features
  .filter((f) => f.properties.iata_code && (f.properties.scalerank ?? 9) <= 5)
  .map((f) => [f.properties.iata_code, f.properties.name, r2(f.geometry.coordinates[1]), r2(f.geometry.coordinates[0])]);

const parkPois = parks.features.map((f) => {
  const rings = ringsOf(f.geometry, true);
  let best = rings[0];
  for (const r of rings) if (ringArea(r) > ringArea(best)) best = r;
  let sx = 0;
  let sy = 0;
  for (const [x, y] of best) {
    sx += x;
    sy += y;
  }
  return [f.properties.unit_name || f.properties.name, r2(sy / best.length), r2(sx / best.length), f.properties.unit_type || 'Park'];
});

const header = `/* eslint-disable */
// AUTO-GENERATED by scripts/build-geodata.mjs — DO NOT EDIT BY HAND.
// Data: Natural Earth (public domain). Quantized to 0.01°, Douglas-Peucker simplified.
// Geometry blobs: base64 Int16Array interleaved [lon*100, lat*100]; p = point count per ring.
`;

const body = `
export interface EncodedLayer { s: string; p: number[]; }
export const GEO_Q = ${Q};
export const GEO_LAYERS: Record<'landLo'|'landHi'|'borders'|'states'|'lakes'|'rivers'|'parks', EncodedLayer> = ${JSON.stringify(
  Object.fromEntries(Object.entries(layers).map(([k, v]) => [k, { s: v.s, p: v.p }]))
)};
/** [name, labelLat, labelLon, labelRank] */
export const COUNTRY_LABELS: Array<[string, number, number, number]> = ${JSON.stringify(countries)};
/** [name, postal, lat, lon] — US states */
export const STATE_LABELS: Array<[string, string, number, number]> = ${JSON.stringify(states)};
/** [name, lat, lon, scalerank] */
export const LAKE_LABELS: Array<[string, number, number, number]> = ${JSON.stringify(lakeLabels)};
/** [name, lat, lon, population, capital(0|1 state|2 national), region] sorted by population desc */
export const CITY_POIS: Array<[string, number, number, number, number, string]> = ${JSON.stringify(cities)};
/** [name, lat, lon, elevationM, isPass] */
export const PEAK_POIS: Array<[string, number, number, number, number]> = ${JSON.stringify(peaks)};
/** [iata, name, lat, lon] */
export const AIRPORT_POIS: Array<[string, string, number, number]> = ${JSON.stringify(airports)};
/** [name, lat, lon, unitType] — US National Park Service units */
export const PARK_POIS: Array<[string, number, number, string]> = ${JSON.stringify(parkPois)};
`;

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, header + body);
const stats = Object.entries(layers).map(([k, v]) => `${k}:${v.n}pts/${v.p.length}rings`).join(' ');
console.log(`Wrote ${OUT} (${(fs.statSync(OUT).size / 1024).toFixed(1)} KB)`);
console.log(stats);
console.log(`labels: countries ${countries.length}, states ${states.length}, lakes ${lakeLabels.length}`);
console.log(`pois: cities ${cities.length}, peaks ${peaks.length}, airports ${airports.length}, parks ${parkPois.length}`);
