import { subtypeIconOf, subtypeGlyph } from './poiIcons';
import type { PoiRecord } from '../types/navigation';
import { mercY } from './viewport';
import { fetchBoundedJson, validCoordinate, type RoutePoint } from './routingSupport';
import { bundledNearbyPois } from '../data/geo/nearbyPois.generated';
import { localPackPlaces } from './poiLocal';
import { museumsNearby, pharmacy24Nearby } from './civicPlaces';

export type NearbyCategory = 'food' | 'fuel' | 'landmark' | 'service' | 'campus' | 'nightlife' | 'faith' | 'school' | 'mall' | 'park' | 'rvpark' | 'campsite' | 'autorepair' | 'pharmacy24' | 'cityhall';
export interface NearbyElement {
  type: string; id: number; lat?: number; lon?: number;
  center?: RoutePoint; tags?: Record<string, string>;
}
export type PackedNearbyPoi = [id: string, kind: PoiRecord['kind'], name: string, lat: number, lon: number];
/** One-word labels: the panel shows an icon per category and spells the word out only for the selected one. */
export const nearbyChoices: { id: NearbyCategory; label: string }[] = [
  {id:'food', label:'Food'}, {id:'fuel', label:'Fuel'}, {id:'landmark', label:'Sights'}, {id:'service', label:'Help'},
  {id:'campus', label:'Campus'}, {id:'nightlife', label:'Bars'}, {id:'faith', label:'Faith'},
  {id:'school', label:'School'}, {id:'mall', label:'Malls'}, {id:'park', label:'Parks'},
  {id:'rvpark', label:'RV'}, {id:'campsite', label:'Camp'}, {id:'autorepair', label:'Repair'}, {id:'pharmacy24', label:'24h Rx'}, {id:'cityhall', label:'Hall'},
];
const names: Record<NearbyCategory, string> = {food:'Food',fuel:'Fuel / EV',landmark:'Sights / trails',service:'Services',campus:'Colleges & universities',nightlife:'Bars & clubs',faith:'Places of worship',school:'High schools',mall:'Shopping malls',park:'Parks',rvpark:'RV parks',campsite:'Campsites',autorepair:'Auto repair',pharmacy24:'24-hour pharmacies',cityhall:'City halls'};
const typeName: Record<string,string> = {charging_station:'EV charging',fuel:'Fuel station',fast_food:'Fast food',restaurant:'Restaurant',cafe:'Café',toilets:'Restrooms',parking:'Parking',pharmacy:'Pharmacy',hospital:'Hospital',clinic:'Clinic',viewpoint:'Viewpoint',university:'University',college:'College',bar:'Bar',pub:'Pub',nightclub:'Nightclub',place_of_worship:'Place of worship',high_school:'High school',shopping_mall:'Shopping mall',trailhead:'Trailhead',museum:'Museum',attraction:'Attraction',park:'Park',caravan_site:'RV park',camp_site:'Campsite',car_repair:'Auto repair',pharmacy_24h:'24-hour pharmacy',townhall:'City hall'};

/** Same honest high-school rule as the extractor: ISCED 3, explicit 9-12 grades, a high/secondary school tag, age 11-17, or a high-school name. */
export function isHighSchoolTags(t: Record<string, string>): boolean {
  if (t.amenity !== 'school') return false;
  const levels = new Set<number>();
  for (const part of String(t['isced:level'] || '').split(/[;,/ ]+/)) { const m = /^(\d)\s*-\s*(\d)$/.exec(part); if (m) { for (let n = Number(m[1]); n <= Number(m[2]); n++) levels.add(n); } else if (/^\d$/.test(part)) levels.add(Number(part)); }
  if (levels.has(3)) return true;
  const nums = String(t.grades || '').match(/\d+/g)?.map(Number) ?? [];
  if (nums.length && Math.min(...nums) >= 9 && Math.max(...nums) >= 12) return true;
  if (/high[_ -]?school|secondary|senior/.test(String(t.school || '').toLowerCase())) return true;
  const minAge = Number(t.min_age), maxAge = Number(t.max_age);
  if (Number.isFinite(minAge) && Number.isFinite(maxAge) && minAge >= 11 && maxAge >= 17 && maxAge <= 19) return true;
  return /\b(high school|senior high|secondary school)\b/i.test(t.name || '') && !/\b(elementary|primary|middle school)\b/i.test(t.name || '');
}

/** A POI must have a mapped tag and a real node or a provider-supplied feature center. Never inferred from imagery. */
export function osmNearbyPoi(e: NearbyElement): PoiRecord | null {
  if (!['node','way','relation'].includes(e.type) || !Number.isSafeInteger(e.id) || e.id <= 0 || !e.tags) return null;
  const point = e.type === 'node' ? {lat:e.lat!,lon:e.lon!} : e.center;
  if (!point || !validCoordinate(point)) return null;
  const t = e.tags, amenity = t.amenity;
  let kind: PoiRecord['kind'], key: string;
  if (amenity && ['restaurant','fast_food','cafe','food_court'].includes(amenity)) { kind='food'; key=amenity; }
  else if (amenity === 'fuel' || amenity === 'charging_station') { kind='fuel'; key=amenity; }
  else if (amenity === 'university' || amenity === 'college') { kind='college'; key=amenity; }
  else if (amenity === 'bar') { kind='bar'; key=amenity; }
  else if (amenity === 'pub') { kind='pub'; key=amenity; }
  else if (amenity === 'nightclub') { kind='nightclub'; key=amenity; }
  else if (amenity === 'place_of_worship') { kind='worship'; key=amenity; }
  else if (isHighSchoolTags(t)) { kind='school'; key='high_school'; }
  else if (t.shop==='mall' || t.building==='mall' || amenity==='mall') { kind='mall'; key='shopping_mall'; }
  else if (t.tourism==='caravan_site') { kind='rvpark'; key='caravan_site'; }
  else if (t.tourism==='camp_site' || t.tourism==='camp_pitch') { kind='campsite'; key='camp_site'; }
  else if (t.shop==='car_repair' || t.craft==='car_repair' || amenity==='vehicle_repair') { kind='autorepair'; key='car_repair'; }
  else if (amenity === 'pharmacy' && /24\/7|24\/24|\b24\s?h\b/i.test(t.opening_hours || '')) { kind='pharmacy24'; key='pharmacy_24h'; }
  else if (amenity === 'townhall') { kind='cityhall'; key='townhall'; }
  else if (amenity && ['parking','pharmacy','toilets','doctors','dentist','hospital','clinic'].includes(amenity)) { kind=amenity==='parking'?'parking':amenity==='hospital'||amenity==='clinic'?'emergency':'service'; key=amenity; }
  else if (t.highway==='trailhead') { kind='trailhead'; key='trailhead'; }
  else if (t.tourism==='viewpoint') { kind='viewpoint'; key=t.tourism; }
  else if (t.leisure==='park') { kind='park'; key='park'; }
  else if (t.tourism && ['attraction','museum'].includes(t.tourism)) { kind='landmark'; key=t.tourism; }
  else return null;
  if (['private','no'].includes(t.access ?? '') && kind !== 'emergency') return null;
  const caption = typeName[key] ?? key.replaceAll('_',' ');
  const title = (t.name?.trim() || t.brand?.trim() || t.operator?.trim() || caption).slice(0, 110);
  const religion = (t.religion ?? '').toLowerCase();
  return {id:`osm-poi-${e.type}-${e.id}`, name:title, sub:`${caption} · OpenStreetMap`, lat:point.lat,lon:point.lon,my:mercY(point.lat),kind,priority:0,minSpan:0.55,
    glyph: kind==='worship' && ['christian','muslim','jewish','buddhist','hindu'].includes(religion) ? religion : subtypeGlyph(key)};
}

function inCategory(kind: PoiRecord['kind'], category: NearbyCategory): boolean {
  return category==='landmark' ? ['landmark','viewpoint','trailhead','park','peak','pass'].includes(kind)
    : category==='service' ? ['service','parking','emergency'].includes(kind)
    : category==='campus' ? kind==='college'
    : category==='nightlife' ? ['bar','pub','nightclub'].includes(kind)
    : category==='faith' ? kind==='worship'
    : category==='school' ? kind==='school'
    : category==='mall' ? kind==='mall'
    : category==='park' ? kind==='park'
    : category==='rvpark' ? kind==='rvpark'
    : category==='campsite' ? kind==='campsite'
    : category==='autorepair' ? kind==='autorepair'
    : category==='pharmacy24' ? kind==='pharmacy24' : kind===category;
}

export function nearbyResults(points: readonly PoiRecord[], origin: RoutePoint, category: NearbyCategory, radiusM = 4200, limit = 15) {
  const scale = Math.cos(origin.lat * Math.PI / 180);
  return points.filter(p => inCategory(p.kind,category)).map(p=>[p,Math.hypot((p.lat-origin.lat)*111_320,(((p.lon-origin.lon+540)%360)-180)*111_320*scale)] as const)
    .filter(([,d])=>d <= radiusM).sort((a,b)=>a[1]-b[1]).filter(([p], idx, all)=>!all.slice(0,idx).some(([q])=>p.id===q.id || (p.name===q.name && p.kind===q.kind && Math.abs(p.lat-q.lat)<0.00016 && Math.abs(p.lon-q.lon)<0.00018)))
    .slice(0,limit).map(([p])=>p);
}

export async function localNearbyPlaces(origin: RoutePoint, category: NearbyCategory): Promise<PoiRecord[]> {
  const packKinds = category==='campus' ? ['college' as const] : category==='nightlife' ? ['bar' as const,'pub' as const,'nightclub' as const] : category==='faith' ? ['worship' as const] : category==='school' ? ['school' as const] : category==='mall' ? ['mall' as const] : category==='park' ? ['park' as const] : category==='rvpark' ? ['rvpark' as const] : category==='campsite' ? ['campsite' as const] : category==='autorepair' ? ['autorepair' as const] : category==='pharmacy24' ? ['pharmacy24' as const] : category==='cityhall' ? ['cityhall' as const] : null;
  let saved: PoiRecord[] = [];
  if (packKinds) {
    try { saved = await localPackPlaces(origin, packKinds); } catch { /* retain bundled place results */ }
  }
  if (category === 'pharmacy24') {
    const rx = await pharmacy24Nearby(origin, 32000, 15).catch(() => []);
    for (const p of rx) if (!saved.some(m => m.id === p.id)) saved.push(p);
  }
  if (category === 'landmark') {
    const museums = await museumsNearby(origin, 30000, 18).catch(() => []);
    for (const p of museums) if (!saved.some(m => m.id === p.id)) saved.push(p);
  }
  if (saved.length) return nearbyResults(saved, origin, category, category === 'pharmacy24' ? 32000 : 30000, 15);
  const { getPoiIndex } = await import('./geoLayers');
  const regional = bundledNearbyPois().map(([id,kind,name,lat,lon]):PoiRecord=>({id,kind,name,lat,lon,sub:'Bundled OpenStreetMap',my:mercY(lat),priority:0,minSpan:0.55}));
  const civic = category === 'landmark' ? await museumsNearby(origin, 30000, 18).catch(() => []) : [];
  return nearbyResults([...regional,...getPoiIndex(),...civic],origin,category,30000,15);
}

const PACK_KINDS: Array<PoiRecord['kind']> = ['college','bar','pub','nightclub','worship','school','mall','park','rvpark','campsite','autorepair','pharmacy24','cityhall','fuel','food','parking','service','emergency','viewpoint','trailhead','landmark'];
const AMBIENT_EXCLUDE = new Set<PoiRecord['kind']>(['city','capital','peak','pass']);
/**
 * Places visible on the map itself, not only after a Search-around tap. Bundled OSM places plus saved WNP1 packs
 * around the camera, nearest first with a per-kind cap so one dense category cannot hide fuel/food/emergency.
 */
export async function ambientNearbyPlaces(origin: RoutePoint, signal?: AbortSignal, radiusM = 7500, limit = 24): Promise<PoiRecord[]> {
  if (!validCoordinate(origin)) return [];
  const all: PoiRecord[] = bundledNearbyPois().map(([id,kind,name,lat,lon]):PoiRecord=>({id,kind,name,lat,lon,sub:'Bundled OpenStreetMap',my:mercY(lat),priority:0,minSpan:0.55}));
  try { all.push(...await localPackPlaces(origin, PACK_KINDS, radiusM, 96, signal)); } catch { /* offline/bundled still applies */ }
  try { const { getPoiIndex } = await import('./geoLayers'); all.push(...getPoiIndex()); } catch { /* bundled + packs still apply */ }
  const scale = Math.cos(origin.lat * Math.PI / 180);
  const seenId = new Set<string>(), seenNear = new Set<string>();
  const ranked = all.filter(p => validCoordinate(p) && !AMBIENT_EXCLUDE.has(p.kind))
    .map(p => ({ p, d: Math.hypot((p.lat-origin.lat)*111_320,(((p.lon-origin.lon+540)%360)-180)*111_320*scale) }))
    .filter(({d}) => d <= radiusM).sort((a,b) => a.d-b.d)
    .filter(({p}) => { const nearKey = `${p.kind}|${p.name.toLowerCase()}|${Math.round(p.lat*5000)}|${Math.round(p.lon*5000)}`; if (seenId.has(p.id) || seenNear.has(nearKey)) return false; seenId.add(p.id); seenNear.add(nearKey); return true; });
  const out: PoiRecord[] = [], perKind = new Map<PoiRecord['kind'], number>();
  for (const {p} of ranked) { if (out.length >= limit) break; const n = perKind.get(p.kind) ?? 0; if (n >= 6) continue; perKind.set(p.kind, n+1); out.push(p); }
  if (out.length < limit) for (const {p} of ranked) { if (out.length >= limit) break; if (!out.includes(p)) out.push(p); }
  return out;
}

export async function liveNearbyPlaces(origin: RoutePoint, category: NearbyCategory, signal?: AbortSignal): Promise<PoiRecord[]> {
  if (!validCoordinate(origin)) return [];
  const scope = `(around:3600,${origin.lat.toFixed(4)},${origin.lon.toFixed(4)})`;
  const selectors = category==='food' ? ['[amenity~"^(restaurant|fast_food|cafe|food_court)$"]']
    : category==='fuel' ? ['[amenity~"^(fuel|charging_station)$"]']
    : category==='service' ? ['[amenity~"^(parking|toilets|pharmacy|hospital|clinic)$"]']
    : category==='campus' ? ['[amenity~"^(university|college)$"]']
    : category==='nightlife' ? ['[amenity~"^(bar|pub|nightclub)$"]']
    : category==='faith' ? ['[amenity="place_of_worship"]']
    : category==='school' ? ['[amenity="school"][~"^isced:level$"~"(^|[^0-9])[23]($|[^0-9])"]','[amenity="school"][~"^(school|grades|name)$"~"high|secondary|senior|9|10|11|12",i]']
    : category==='mall' ? ['[shop="mall"]','[building="mall"]','[amenity="mall"]']
    : category==='park' ? ['[leisure="park"][name]']
    : category==='rvpark' ? ['[tourism="caravan_site"]']
    : category==='campsite' ? ['[tourism~"^(camp_site|camp_pitch)$"]']
    : category==='autorepair' ? ['[shop="car_repair"]','[craft="car_repair"]','[amenity="vehicle_repair"]']
    : category==='pharmacy24' ? ['[amenity="pharmacy"][opening_hours~"24/7|24/24|24h",i]']
    : category==='cityhall' ? ['[amenity="townhall"]']
    : ['[tourism~"^(viewpoint|museum|attraction)$"]','[highway="trailhead"]','[leisure="park"][name]'];
  const query = `[out:json][timeout:8];(${selectors.map(selector=>`nwr${selector}${scope};`).join('')});out center 320;`;
  const {data} = await fetchBoundedJson<{elements?:NearbyElement[];remark?:string}>('https://maps.mail.ru/osm/tools/overpass/api/interpreter',{
    method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},body:`data=${encodeURIComponent(query)}`,signal,
  }, 740_000, 10_000);
  if (!Array.isArray(data.elements) || data.remark) throw new Error('Nearby map provider returned an incomplete area');
  return nearbyResults(data.elements.flatMap(e=>{const poi=osmNearbyPoi(e);return poi?[poi]:[];}),origin,category);
}

/**
 * Ground-anchored 3D/2D billboard marker with distinct vector symbols per category
 * (gas pump for fuel, fork & knife for food, mountain peak for sights/trails, medical/service badge).
 * Category icons only — never fabricated brand logos.
 */
function starPath(ctx: CanvasRenderingContext2D, cx: number, cy: number, outer: number, inner: number) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) { const r = i % 2 ? inner : outer, a = -Math.PI / 2 + (i * Math.PI) / 5; ctx[i ? 'lineTo' : 'moveTo'](cx + Math.cos(a) * r, cy + Math.sin(a) * r); }
  ctx.closePath(); ctx.fill();
}

/** Distinct, hand-drawn symbols for campus, bar, pub, club and worship. A faith symbol is used only when OSM tags the religion. */
function drawCommunityGlyph(ctx: CanvasRenderingContext2D, kind: PoiRecord['kind'], glyph: string | undefined, color: string): boolean {
  const white = '#ffffff';
  ctx.fillStyle = white; ctx.strokeStyle = white; ctx.lineWidth = 1.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  if (kind === 'college') { // mortarboard
    ctx.beginPath(); ctx.moveTo(0, -19.6); ctx.lineTo(6, -16.6); ctx.lineTo(0, -13.6); ctx.lineTo(-6, -16.6); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(-3.6, -14.6); ctx.lineTo(-3.6, -11.6); ctx.quadraticCurveTo(0, -9.4, 3.6, -11.6); ctx.lineTo(3.6, -14.6); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(6, -16.6); ctx.lineTo(6, -12.4); ctx.stroke();
    return true;
  }
  if (kind === 'bar') { // cocktail glass
    ctx.beginPath(); ctx.moveTo(-5.2, -19.4); ctx.lineTo(5.2, -19.4); ctx.lineTo(0, -13.2); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(0, -13.2); ctx.lineTo(0, -9.6); ctx.moveTo(-3.2, -9.6); ctx.lineTo(3.2, -9.6); ctx.stroke();
    ctx.fillStyle = color; ctx.beginPath(); ctx.arc(1.5, -17.3, 1.05, 0, Math.PI * 2); ctx.fill();
    return true;
  }
  if (kind === 'pub') { // beer mug
    ctx.beginPath(); ctx.roundRect(-5, -19.4, 7.6, 9.8, 1.2); ctx.fill();
    ctx.beginPath(); ctx.arc(3, -14.6, 2.7, -1.45, 1.45); ctx.stroke();
    ctx.strokeStyle = color; ctx.lineWidth = 0.9; ctx.beginPath(); ctx.moveTo(-3, -16.2); ctx.lineTo(-3, -11.6); ctx.moveTo(-0.7, -16.2); ctx.lineTo(-0.7, -11.6); ctx.stroke();
    return true;
  }
  if (kind === 'nightclub') { // music note
    ctx.beginPath(); ctx.ellipse(-1.8, -11.6, 2.6, 1.9, -0.45, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.moveTo(0.4, -12.3); ctx.lineTo(0.4, -19.6); ctx.bezierCurveTo(1.8, -18.4, 4.8, -18.3, 4.6, -15.2); ctx.stroke();
    return true;
  }
  if (kind === 'school') { // schoolhouse: roof, flag and open book
    ctx.beginPath(); ctx.moveTo(0, -20); ctx.lineTo(5.6, -15.8); ctx.lineTo(-5.6, -15.8); ctx.closePath(); ctx.fill();
    ctx.fillRect(-4.4, -15.8, 8.8, 5.6);
    ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(0, -20); ctx.lineTo(0, -22); ctx.lineTo(2.6, -21.1); ctx.lineTo(0, -20.2); ctx.closePath(); ctx.fill();
    ctx.fillStyle = white; ctx.fillRect(-2.4, -12.8, 4.8, 2.2);
    return true;
  }
  if (kind === 'mall') { // shopping bag
    ctx.beginPath(); ctx.roundRect(-5, -17.5, 10, 8.5, 1); ctx.fill();
    ctx.beginPath(); ctx.arc(0, -17.2, 2.4, Math.PI, 0); ctx.stroke();
    ctx.fillStyle = color; ctx.fillRect(-1.6, -13.8, 3.2, 2.2);
    return true;
  }
  if (kind !== 'worship') return false;
  if (glyph === 'christian') { ctx.fillRect(-1.1, -20, 2.2, 11); ctx.fillRect(-4, -16.6, 8, 2.2); return true; }
  if (glyph === 'muslim') { // crescent and star
    ctx.beginPath(); ctx.arc(-0.8, -14.5, 5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = color; ctx.beginPath(); ctx.arc(1, -14.9, 4.2, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = white; starPath(ctx, 3.6, -16.6, 1.9, 0.8);
    return true;
  }
  if (glyph === 'jewish') { // hexagram
    ctx.lineWidth = 1.15;
    ctx.beginPath(); ctx.moveTo(0, -20); ctx.lineTo(4.6, -12.2); ctx.lineTo(-4.6, -12.2); ctx.closePath(); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, -9.6); ctx.lineTo(4.6, -17.4); ctx.lineTo(-4.6, -17.4); ctx.closePath(); ctx.stroke();
    return true;
  }
  if (glyph === 'buddhist') { // dharma wheel
    ctx.beginPath(); ctx.arc(0, -14.5, 4.7, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(0, -14.5, 1.1, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = 0.9; ctx.beginPath();
    for (let i = 0; i < 8; i++) { const a = (i * Math.PI) / 4; ctx.moveTo(Math.cos(a) * 1.4, -14.5 + Math.sin(a) * 1.4); ctx.lineTo(Math.cos(a) * 4.5, -14.5 + Math.sin(a) * 4.5); }
    ctx.stroke();
    return true;
  }
  if (glyph === 'hindu') { // stepped temple tower
    ctx.beginPath(); ctx.moveTo(-4.8, -9.8); ctx.lineTo(4.8, -9.8); ctx.lineTo(3.2, -12.6); ctx.lineTo(-3.2, -12.6); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(-3.2, -12.6); ctx.lineTo(3.2, -12.6); ctx.lineTo(2, -15.4); ctx.lineTo(-2, -15.4); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(-2, -15.4); ctx.lineTo(2, -15.4); ctx.lineTo(0, -19.8); ctx.closePath(); ctx.fill();
    return true;
  }
  // Neutral place of worship: a plain building with a door, no faith implied.
  ctx.beginPath(); ctx.moveTo(-5, -9.8); ctx.lineTo(-5, -15); ctx.lineTo(0, -19.6); ctx.lineTo(5, -15); ctx.lineTo(5, -9.8); ctx.closePath(); ctx.fill();
  ctx.fillStyle = color; ctx.fillRect(-1.3, -13, 2.6, 3.2);
  return true;
}

export function drawNearbyMarker(ctx: CanvasRenderingContext2D, kind: PoiRecord['kind'], x: number, y: number, size = 1, glyph?: string) {
  const spec = subtypeIconOf(glyph);
  const kindColor =
    kind === 'college' ? '#4338ca'
      : kind === 'bar' ? '#be185d'
      : kind === 'pub' ? '#b45309'
      : kind === 'nightclub' ? '#7e22ce'
      : kind === 'worship' ? '#0f766e'
      : kind === 'school' ? '#0e7490'
      : kind === 'mall' ? '#c026d3'
      : kind === 'pharmacy24' ? '#047857'
      : kind === 'cityhall' ? '#334155'
      : kind === 'rvpark' ? '#b45309'
      : kind === 'campsite' ? '#4d7c0f'
      : kind === 'autorepair' ? '#475569'
      : kind === 'fuel' ? '#0284c7'
      : kind === 'food' ? '#ea580c'
        : kind === 'parking' ? '#2563eb'
          : kind === 'emergency' ? '#c81e33'
            : kind === 'service' ? '#4f46e5'
              : kind === 'park' ? '#15803d'
                : kind === 'trailhead' ? '#0d9488'
                  : kind === 'viewpoint' ? '#0284c7'
                    : kind === 'capital' ? '#dc2626'
                      : kind === 'airport' ? '#1d4ed8'
                        : '#047857';
  const color = spec?.color ?? kindColor;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size, size);
  // Ground anchor shadow & stem
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.beginPath(); ctx.ellipse(0, 0, 4.2, 1.8, 0, 0, Math.PI * 2); ctx.fill();
  ctx.lineWidth = 1.5; ctx.strokeStyle = '#f8fafc';
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -6); ctx.stroke();
  // Shield body
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.roundRect(-8.5, -22.5, 17, 16.5, 4.5); ctx.fill();
  ctx.lineWidth = 1.3; ctx.strokeStyle = '#ffffff'; ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#ffffff';
  if (spec) {
    spec.draw(ctx); // subtype-specific glyph (restaurant ≠ fast food ≠ café, pharmacy ≠ hospital, gas ≠ EV charging, …)
  } else if (drawCommunityGlyph(ctx, kind, glyph, color)) {
    // Distinct campus / nightlife / worship glyph drawn above.
  } else if (kind === 'fuel') {
    // Crisp vector gas pump silhouette (body + screen + hose nozzle)
    ctx.beginPath(); ctx.roundRect(-4.2, -19.2, 6.2, 9.5, 1); ctx.fill();
    ctx.fillStyle = '#0284c7';
    ctx.fillRect(-3.1, -18.0, 4.0, 2.8);
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(2.0, -16.5); ctx.lineTo(4.3, -15.2); ctx.lineTo(4.3, -11.2); ctx.lineTo(2.8, -10.8); ctx.stroke();
  } else if (kind === 'food') {
    // Crisp vector fork (left) + knife (right)
    ctx.lineWidth = 1.15;
    ctx.beginPath();
    ctx.moveTo(-3.2, -19.2); ctx.lineTo(-3.2, -15.2);
    ctx.moveTo(-1.8, -19.2); ctx.lineTo(-1.8, -15.2);
    ctx.moveTo(-2.5, -15.2); ctx.lineTo(-2.5, -9.8);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(2.6, -19.2); ctx.lineTo(2.6, -9.8);
    ctx.lineTo(3.9, -13.5); ctx.lineTo(2.6, -19.2);
    ctx.fill(); ctx.stroke();
  } else if (kind === 'pharmacy24') {
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.font = '900 8.5px system-ui';
    ctx.fillText('24', 0, -16.4, 10);
    ctx.fillRect(-0.8, -11.8, 1.6, 3.4); ctx.fillRect(-2.4, -10.4, 4.8, 1.6);
  } else if (kind === 'parking' || kind === 'emergency' || kind === 'service') {
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.font = '900 10.5px system-ui';
    ctx.fillText(kind === 'parking' ? 'P' : kind === 'emergency' ? '+' : '⚙', 0, -14.2, 12);
  } else if (kind === 'park') {
    // Crisp tree icon (canopy + trunk)
    ctx.beginPath();
    ctx.moveTo(0, -19.5); ctx.lineTo(4.8, -12.5); ctx.lineTo(2.2, -12.5);
    ctx.lineTo(2.2, -10); ctx.lineTo(-2.2, -10); ctx.lineTo(-2.2, -12.5);
    ctx.lineTo(-4.8, -12.5); ctx.closePath();
    ctx.fill();
  } else if (kind === 'trailhead' || kind === 'trek') {
    // Trail / hiker marker
    ctx.beginPath();
    ctx.arc(0, -18.5, 2, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(0, -16); ctx.lineTo(0, -12.5);
    ctx.moveTo(-2.5, -14.2); ctx.lineTo(2.5, -14.2);
    ctx.moveTo(-1.8, -10); ctx.lineTo(0, -12.5); ctx.lineTo(1.8, -10);
    ctx.stroke();
  } else if (kind === 'viewpoint') {
    // Scenic viewpoint eye
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(-5.2, -14.2); ctx.quadraticCurveTo(0, -18.8, 5.2, -14.2);
    ctx.quadraticCurveTo(0, -9.6, -5.2, -14.2);
    ctx.stroke();
    ctx.beginPath(); ctx.arc(0, -14.2, 2, 0, Math.PI * 2); ctx.fill();
  } else if (kind === 'rvpark') {
    // RV / caravan side profile: body, cab window, two wheels.
    ctx.beginPath(); ctx.roundRect(-5.8, -17.8, 11.6, 4.8, 1); ctx.fill();
    ctx.fillStyle = color; ctx.fillRect(2.4, -16.9, 2.2, 1.8);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(-3.1, -11.6, 1.5, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(3.1, -11.6, 1.5, 0, Math.PI * 2); ctx.fill();
  } else if (kind === 'campsite') {
    // Tent: fly, opening, ground line.
    ctx.beginPath();
    ctx.moveTo(0, -19.8); ctx.lineTo(5.8, -10.4); ctx.lineTo(-5.8, -10.4); ctx.closePath();
    ctx.fill();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, -16.4); ctx.lineTo(2.2, -10.4); ctx.lineTo(-2.2, -10.4); ctx.closePath();
    ctx.fill();
  } else if (kind === 'autorepair') {
    // Wrench crossed over a gear tooth suggestion.
    ctx.lineWidth = 1.7;
    ctx.beginPath(); ctx.moveTo(-4.4, -10.2); ctx.lineTo(3.2, -18.6); ctx.stroke();
    ctx.beginPath(); ctx.arc(3.8, -18, 2.2, 0.5, Math.PI * 1.65); ctx.stroke();
    ctx.beginPath(); ctx.arc(-4.2, -10.4, 1.3, 0, Math.PI * 2); ctx.fill();
  } else if (kind === 'capital') {
    // Capital star
    starPath(ctx, 0, -14.2, 5.2, 2.3);
  } else if (kind === 'airport') {
    // Airplane silhouette
    ctx.lineWidth = 1.15;
    ctx.beginPath();
    ctx.moveTo(0, -20); ctx.lineTo(0, -9.8);
    ctx.moveTo(-5.5, -15); ctx.lineTo(5.5, -15);
    ctx.moveTo(-2.5, -10.8); ctx.lineTo(2.5, -10.8);
    ctx.stroke();
  } else {
    // Mountain peak triangle with snow line
    ctx.beginPath();
    ctx.moveTo(0, -19.4); ctx.lineTo(5.2, -10.2); ctx.lineTo(-5.2, -10.2); ctx.closePath();
    ctx.fill();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(-1.8, -15.5); ctx.lineTo(0, -14); ctx.lineTo(1.8, -15.5); ctx.lineTo(2.8, -13.5); ctx.lineTo(-2.8, -13.5); ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

export function nearbyCategoryLabel(category: NearbyCategory): string { return names[category]; }
