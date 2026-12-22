#!/usr/bin/env node
/**
 * build-na-natural.mjs — named natural & protected-land features for North America (offline POIs).
 * Sources (all Natural Earth, public domain): geography_regions_elevation_points (peaks/passes/plateaus/
 * depressions), geography_regions_points (waterfalls, capes, islands), rivers_north_america (named rivers),
 * lakes_north_america (named lakes/reservoirs), parks_and_protected_lands (NPS units: parks, monuments,
 * trails, seashores, historic sites). Output: src/reference/data/geo/naNatural.generated.ts
 * Format per line: name|kind|sub|lat|lon|elevM(or empty)  — kinds map to existing PoiKind values.
 * Usage: node scripts/build-na-natural.mjs [--dir=/tmp/nat]
 */
import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
const require = createRequire(import.meta.url); const shapefile = require('shapefile');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DIR = (process.argv.find(a => a.startsWith('--dir=')) || '--dir=/tmp/nat').slice(6);
const inNA = (la, lo) => la >= 7 && la <= 84 && lo >= -180 && lo <= -52 && !(lo > -75 && la > 60 && lo < -52 && la < 84 && false);
const clean = s => String(s ?? '').replace(/[|\n]/g, ' ').trim();
async function* read(base) { const s = await shapefile.open(`${DIR}/${base}/${base}.shp`, `${DIR}/${base}/${base}.dbf`, { encoding: 'utf8' }); while (true) { const r = await s.read(); if (r.done) return; yield r.value; } }
async function* readF(dirBase, file) { const s = await shapefile.open(`${DIR}/${dirBase}/${file}.shp`, `${DIR}/${dirBase}/${file}.dbf`, { encoding: 'utf8' }); while (true) { const r = await s.read(); if (r.done) return; yield r.value; } }
const rows = []; const seen = new Set();
const push = (name, kind, sub, lat, lon, ele = '') => { name = clean(name); if (!name || !inNA(lat, lon)) return; const k = `${name}|${kind}|${lat.toFixed(1)}|${lon.toFixed(1)}`; if (seen.has(k)) return; seen.add(k); rows.push([name, kind, clean(sub), lat.toFixed(4), lon.toFixed(4), ele === '' ? '' : String(Math.round(ele))].join('|')); };
const counts = {};
const bump = k => { counts[k] = (counts[k] || 0) + 1; };

for await (const f of read('ne_10m_geography_regions_elevation_points')) { const p = f.properties; const [lo, la] = f.geometry.coordinates; const fc = p.featurecla; const kind = fc === 'pass' ? 'pass' : fc === 'mountain' || fc === 'spot elevation' ? 'peak' : 'landmark'; const lab = fc === 'depression' ? 'Depression' : fc === 'plateau' ? 'Plateau' : fc === 'pass' ? 'Pass' : fc === 'mountain' ? 'Peak' : 'Spot elevation'; if (inNA(la, lo)) { push(p.name, kind, `${lab} • Natural Earth`, la, lo, p.elevation); bump(lab); } }
for await (const f of read('ne_10m_geography_regions_points')) { const p = f.properties; const [lo, la] = f.geometry.coordinates; const fc = p.featurecla; if (fc === 'waterfall' || fc === 'cape' || fc === 'island' || fc === 'island group' || fc === 'plain') { push(p.name, 'landmark', `${fc[0].toUpperCase() + fc.slice(1)} • Natural Earth`, la, lo); if (inNA(la, lo)) bump(fc); } }
// NPS units (points include parks, monuments, trails, seashores…)
for await (const f of readF('ne_10m_parks_and_protected_lands', 'ne_10m_parks_and_protected_lands_point')) { const p = f.properties; const [lo, la] = f.geometry.coordinates; const t = p.unit_type || 'Park unit'; push(p.unit_name || p.name, /National Park$/i.test(t) ? 'park' : 'landmark', `${t} • NPS`, la, lo); bump('NPS'); }
// Rivers: one label point per distinct name at the midpoint of its longest segment (rivers_north_america + world centerlines in NA)
const longest = new Map();
const addRiver = (name, geom, sub) => { name = clean(name); if (!name || !geom) return; const lines = geom.type === 'LineString' ? [geom.coordinates] : geom.coordinates; for (const ln of lines) { if (ln.length < 2) continue; let len = 0; for (let i = 1; i < ln.length; i++) len += Math.hypot(ln[i][0] - ln[i - 1][0], ln[i][1] - ln[i - 1][1]); const cur = longest.get(name); if (!cur || len > cur.len) { const mid = ln[Math.floor(ln.length / 2)]; longest.set(name, { len, lon: mid[0], lat: mid[1], sub }); } } };
for await (const f of read('ne_10m_rivers_north_america')) { const p = f.properties; if (p.featurecla === 'Lake Centerline') continue; addRiver(p.name, f.geometry, p.featurecla === 'Canal' ? 'Canal • Natural Earth' : 'River • Natural Earth'); }
for await (const f of read('ne_10m_rivers_lake_centerlines')) { const p = f.properties; if (p.featurecla === 'Lake Centerline') continue; addRiver(p.name, f.geometry, 'River • Natural Earth'); }
for (const [name, r] of longest) { if (inNA(r.lat, r.lon)) { push(name, 'landmark', r.sub, r.lat, r.lon); bump('River'); } }
// Lakes
const lakeSeen = new Map();
for await (const f of read('ne_10m_lakes_north_america')) { const p = f.properties; const name = clean(p.name); if (!name) continue; const g = f.geometry; const rings = g.type === 'Polygon' ? [g.coordinates[0]] : g.coordinates.map(c => c[0]); for (const ring of rings) { let a = 0, cx = 0, cy = 0; for (const [x, y] of ring) { cx += x; cy += y; } cx /= ring.length; cy /= ring.length; for (let i = 1; i < ring.length; i++) a += Math.abs(ring[i][0] * ring[i - 1][1] - ring[i - 1][0] * ring[i][1]); const cur = lakeSeen.get(name); if (!cur || a > cur.a) lakeSeen.set(name, { a, lat: cy, lon: cx, sub: `${p.featurecla} • Natural Earth` }); } }
for (const [name, l] of lakeSeen) { push(name, 'landmark', l.sub, l.lat, l.lon); bump('Lake'); }
// ---- USGS GNIS Domestic Names (public domain): notable natural formations, bounded & thinned for the watch ----
const GNIS = (process.argv.find(a => a.startsWith('--gnis=')) || '--gnis=/tmp/gnis/Text/DomesticNames_National.txt').slice(7);
const ST = { Alabama: 'AL', Alaska: 'AK', Arizona: 'AZ', Arkansas: 'AR', California: 'CA', Colorado: 'CO', Connecticut: 'CT', Delaware: 'DE', 'District of Columbia': 'DC', Florida: 'FL', Georgia: 'GA', Hawaii: 'HI', Idaho: 'ID', Illinois: 'IL', Indiana: 'IN', Iowa: 'IA', Kansas: 'KS', Kentucky: 'KY', Louisiana: 'LA', Maine: 'ME', Maryland: 'MD', Massachusetts: 'MA', Michigan: 'MI', Minnesota: 'MN', Mississippi: 'MS', Missouri: 'MO', Montana: 'MT', Nebraska: 'NE', Nevada: 'NV', 'New Hampshire': 'NH', 'New Jersey': 'NJ', 'New Mexico': 'NM', 'New York': 'NY', 'North Carolina': 'NC', 'North Dakota': 'ND', Ohio: 'OH', Oklahoma: 'OK', Oregon: 'OR', Pennsylvania: 'PA', 'Rhode Island': 'RI', 'South Carolina': 'SC', 'South Dakota': 'SD', Tennessee: 'TN', Texas: 'TX', Utah: 'UT', Vermont: 'VT', Virginia: 'VA', Washington: 'WA', 'West Virginia': 'WV', Wisconsin: 'WI', Wyoming: 'WY', 'Puerto Rico': 'PR' };
if (fs.existsSync(GNIS)) {
  const KEEP_ALL = { Falls: ['landmark', 'Waterfall'], Arch: ['landmark', 'Natural arch'], Pillar: ['landmark', 'Pillar / spire'], Crater: ['landmark', 'Crater'], Glacier: ['landmark', 'Glacier'], Lava: ['landmark', 'Lava feature'], Rapids: ['landmark', 'Rapids'], Cliff: ['landmark', 'Cliff'], Range: ['peak', 'Mountain range'] };
  const THIN = { Summit: ['peak', 'Summit', 0.25], Valley: ['landmark', 'Valley / canyon', 0.25], Gap: ['pass', 'Pass / gap', 0.2] };
  const cells = new Map(); let gcount = 0;
  const rank = n => /^(Mount|Mt\.?) /.test(n) ? 0 : / Peak$/.test(n) ? 1 : / Mountain$/.test(n) ? 2 : / (Butte|Mesa|Dome|Needle|Spire|Pinnacle)$/.test(n) ? 3 : 5;
  for (const line of fs.readFileSync(GNIS, 'utf8').split('\n')) {
    const f = line.split('|'); if (f.length < 17) continue;
    const cls = f[2], name = f[1], la = Number(f[15]), lo = Number(f[16]); if (!Number.isFinite(la) || !Number.isFinite(lo) || !name) continue;
    const st = ST[f[3]] || f[3];
    if (KEEP_ALL[cls]) { const [k, sub] = KEEP_ALL[cls]; if (inNA(la, lo) || (lo > 0 && lo > 172)) { rows.push([clean(name), k, `${sub} • ${st} • USGS GNIS`, la.toFixed(3), lo.toFixed(3), ''].join('|')); gcount++; bump('GNIS ' + cls); } continue; }
    const t = THIN[cls]; if (!t) continue;
    if (cls === 'Gap' && !/ (Pass|Notch|Saddle)$/.test(name)) continue;
    if (cls === 'Valley' && !/ (Canyon|Valley|Gorge|Gulch|Hollow)$/.test(name)) continue;
    if (cls === 'Summit' && rank(name) > 3) continue;
    const key = `${cls}|${Math.floor(la / t[2])}|${Math.floor(lo / t[2])}`; const score = rank(name) * 100 + name.length;
    const cur = cells.get(key); if (!cur || score < cur.score) cells.set(key, { score, name, k: t[0], sub: t[1], st, la, lo, cls });
  }
  for (const c of cells.values()) { rows.push([clean(c.name), c.k, `${c.sub} • ${c.st} • USGS GNIS`, c.la.toFixed(3), c.lo.toFixed(3), ''].join('|')); gcount++; bump('GNIS ' + c.cls); }
  console.log('GNIS features kept:', gcount);
}
const text = rows.join('\n');
fs.writeFileSync(path.join(ROOT, 'src/reference/data/geo/naNatural.generated.ts'), `/* AUTO-GENERATED by scripts/build-na-natural.mjs — Natural Earth (public domain). ${rows.length} named natural/protected features. */\nexport const NA_NATURAL_COUNTS = ${JSON.stringify(counts)} as const;\nexport const NA_NATURAL_TEXT = ${JSON.stringify(text)};\n`);
console.log(rows.length, 'features', counts, (text.length / 1024).toFixed(0), 'KiB');
