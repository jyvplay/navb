#!/usr/bin/env node
/** Lists North American places (GeoNames, bundled) ≥ --minpop (default 100000) with no bundled street sector within 8 km. */
import fs from 'node:fs'; import path from 'node:path';
import { readPlacesText } from './lib/geo-unpack.mjs';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const args = Object.fromEntries(process.argv.slice(2).map(a => { const m = a.match(/^--([^=]+)=(.*)$/); return m ? [m[1], m[2]] : [a.replace(/^--/, ''), true]; }));
const MINPOP = Number(args.minpop ?? 100000), LIMIT = Number(args.limit ?? 400);
const idx = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/reference/data/geo/cityMainStreets.generated.ts'), 'utf8').match(/CITY_SECTOR_INDEX: CitySectorIndexEntry\[\] = (\[.*?\]);/s)[1]);
const txt = readPlacesText(ROOT);
const places = txt.split('\n').map(l => l.split('|')).filter(f => f.length >= 6).map(f => ({ name: f[0], adm: f[1], cc: f[2], lat: +f[3], lon: +f[4], pop: +f[5] })).filter(p => p.pop >= MINPOP);
const covered = (p) => idx.some(s => { const [a, b, c, d] = s.bbox; const cLat = (a + c) / 2, cLon = (b + d) / 2; const dKm = Math.hypot((p.lat - cLat) * 111.32, (p.lon - cLon) * 111.32 * Math.cos(p.lat * Math.PI / 180)); return dKm < 8 || (p.lat >= a && p.lat <= c && p.lon >= b && p.lon <= d); });
const out = places.filter(p => !covered(p)).sort((a, b) => b.pop - a.pop).slice(0, LIMIT);
const used = new Set(idx.map(s => s.id));
const slug = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 10);
const list = out.map(p => { let id = `city_${slug(p.name)}`; let k = 2; while (used.has(id)) id = `city_${slug(p.name)}${k++}`; used.add(id); return { id, name: `${p.name}, ${p.adm}`, lat: p.lat, lon: p.lon, pop: p.pop, cc: p.cc }; });
fs.writeFileSync(path.join(ROOT, 'test-results/metro-expansion-plan.json'), JSON.stringify(list, null, 1));
console.log(`${list.length} uncovered places ≥ ${MINPOP} (of ${places.length}); by country: ${JSON.stringify(list.reduce((a, p) => (a[p.cc] = (a[p.cc] || 0) + 1, a), {}))}`);
console.log(list.slice(0, 12).map(p => `${p.name} (${p.pop})`).join('; '));
