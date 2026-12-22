/** Every place subtype must draw a visibly different marker through the real drawNearbyMarker (used by the 2D map and
 *  the 3D perspective pass). A recording 2D context hashes the full command stream; two subtypes with the same hash
 *  would be indistinguishable to the user.  npx tsx scripts/test-poi-icons.ts */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { drawNearbyMarker } from '../src/reference/engine/nearbyPlaces';
import { SUBTYPE_ICONS, subtypeGlyph, poiMarkerScale } from '../src/reference/engine/poiIcons';

function record(kind: string, glyph?: string) {
  const log: string[] = [];
  const target: Record<string, unknown> = {};
  const ctx = new Proxy(target, {
    get: (t, k: string) => (k in t ? t[k] : (...a: unknown[]) => { log.push(`${k}(${a.map((v) => (typeof v === 'number' ? v.toFixed(2) : Array.isArray(v) ? v.join('/') : String(v))).join(',')})`); }),
    set: (t, k: string, v) => { t[k] = v; log.push(`${k}=${v}`); return true; },
  }) as unknown as CanvasRenderingContext2D;
  drawNearbyMarker(ctx, kind as never, 0, 0, 1, glyph);
  return log.join('|');
}
// [OSM subtype, pack kind, caption] for every subtype the packs can contain.
const SUBS: Array<[string, string]> = [
  ['university', 'college'], ['bar', 'bar'], ['pub', 'pub'], ['nightclub', 'nightclub'], ['place_of_worship', 'worship'], ['high_school', 'school'], ['shopping_mall', 'mall'], ['park', 'park'], ['caravan_site', 'rvpark'], ['camp_site', 'campsite'], ['car_repair', 'autorepair'], ['pharmacy_24h', 'pharmacy24'], ['townhall', 'cityhall'],
  ['fuel', 'fuel'], ['charging_station', 'fuel'], ['restaurant', 'food'], ['fast_food', 'food'], ['cafe', 'food'], ['food_court', 'food'], ['parking', 'parking'],
  ['pharmacy', 'service'], ['toilets', 'service'], ['doctors', 'service'], ['dentist', 'service'], ['hospital', 'emergency'], ['clinic', 'emergency'],
  ['viewpoint', 'viewpoint'], ['trailhead', 'trailhead'], ['attraction', 'landmark'], ['museum', 'landmark'],
];
const sigs = new Map<string, string>();
for (const [sub, kind] of SUBS) {
  const glyph = subtypeGlyph(sub);
  const stream = record(kind, glyph);
  assert.ok(stream.length > 200, `${sub}: nothing drawn`);
  const h = crypto.createHash('sha1').update(stream).digest('hex').slice(0, 10);
  assert.ok(!sigs.has(h), `${sub} draws exactly the same marker as ${sigs.get(h)}`);
  sigs.set(h, sub);
}
const colours = new Set(Object.values(SUBTYPE_ICONS).map((i) => i.color));
assert.equal(colours.size, Object.keys(SUBTYPE_ICONS).length, 'every subtype icon has its own shield colour');
for (const [sub, icon] of Object.entries(SUBTYPE_ICONS)) { const w = record('service', `sub:${sub}`); assert.ok(w.includes(`fillStyle=${icon.color}`), `${sub} shield uses its own colour`); }
// Unknown glyph strings fall back to the kind icon instead of drawing nothing.
assert.ok(record('fuel', 'sub:not-a-real-subtype').length > 200);
// 3D scale: large near, smaller far, never below 0.6, monotone.
let last = Infinity; for (const d of [50, 300, 800, 1500, 2500, 4000]) { const s = poiMarkerScale(d); assert.ok(s <= last && s >= 0.6 && s <= 1.35); last = s; }
fs.mkdirSync('test-results', { recursive: true });
fs.writeFileSync('test-results/poi-icons.json', JSON.stringify({ at: new Date().toISOString(), subtypes: SUBS.length, distinctMarkers: sigs.size, subtypeIconsAdded: Object.keys(SUBTYPE_ICONS).length }, null, 2) + '\n');
console.log(`PASS ${sigs.size}/${SUBS.length} place subtypes draw distinct markers (${Object.keys(SUBTYPE_ICONS).length} new subtype glyphs)`);
