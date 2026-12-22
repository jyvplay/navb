/**
 * One distinct vector glyph per place SUBTYPE (pack field `sub`), drawn white on a coloured shield by
 * `drawNearbyMarker` in nearbyPlaces.ts. Kind-level icons (pump, fork and knife, tree, eye, hiker, mortarboard,
 * cocktail, mug, note, faith symbols) stay in nearbyPlaces.ts; this registry covers the subtypes that used to share
 * one: restaurant / fast food / café / food court, gas / EV charging, pharmacy / doctor / dentist / restrooms,
 * hospital / clinic, museum / attraction. A subtype is only drawn for what OpenStreetMap tags, never inferred.
 * Coordinates are in the shield's local space: x ∈ [−6, 6], y ∈ [−20, −9] (shield centre 0, −14.2).
 */
export interface SubtypeIcon { color: string; caption: string; draw: (ctx: CanvasRenderingContext2D) => void }

const white = (ctx: CanvasRenderingContext2D, width = 1.2) => { ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = width; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; };

export const SUBTYPE_ICONS: Record<string, SubtypeIcon> = {
  charging_station: { color: '#16a34a', caption: 'EV charging', draw: (ctx) => { // lightning bolt
    white(ctx); ctx.beginPath(); ctx.moveTo(1.8, -20); ctx.lineTo(-3.6, -13.6); ctx.lineTo(-0.5, -13.6); ctx.lineTo(-1.8, -9.2); ctx.lineTo(3.6, -15.6); ctx.lineTo(0.5, -15.6); ctx.closePath(); ctx.fill(); } },
  fast_food: { color: '#d97706', caption: 'Fast food', draw: (ctx) => { // burger: bun, patty, bun
    white(ctx); ctx.beginPath(); ctx.arc(0, -14.4, 5.2, Math.PI, 0); ctx.closePath(); ctx.fill();
    ctx.fillRect(-5.6, -13.5, 11.2, 1.7); ctx.beginPath(); ctx.roundRect(-5.2, -11.4, 10.4, 2.4, 1.1); ctx.fill(); } },
  cafe: { color: '#92400e', caption: 'Café', draw: (ctx) => { // cup with handle and steam
    white(ctx, 1.1); ctx.beginPath(); ctx.moveTo(-4.4, -15); ctx.lineTo(3.2, -15); ctx.lineTo(2.4, -10); ctx.lineTo(-3.6, -10); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.arc(3.8, -12.8, 2.1, -1.3, 1.3); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-2, -16.2); ctx.quadraticCurveTo(-3.2, -17.8, -1.6, -19); ctx.moveTo(0.8, -16.2); ctx.quadraticCurveTo(-0.4, -17.8, 1.2, -19); ctx.stroke(); } },
  food_court: { color: '#c2410c', caption: 'Food court', draw: (ctx) => { // serving cloche
    white(ctx, 1.2); ctx.beginPath(); ctx.arc(0, -13.2, 5.4, Math.PI, 0); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(-6, -12.4); ctx.lineTo(6, -12.4); ctx.stroke(); ctx.beginPath(); ctx.arc(0, -19.2, 1, 0, Math.PI * 2); ctx.fill(); ctx.fillRect(-4.6, -11.2, 9.2, 1.4); } },
  pharmacy: { color: '#059669', caption: 'Pharmacy', draw: (ctx) => { // capsule, two halves
    white(ctx, 1.2); ctx.save(); ctx.translate(0, -14.4); ctx.rotate(-0.7);
    ctx.beginPath(); ctx.roundRect(-5.8, -2.6, 11.6, 5.2, 2.6); ctx.stroke();
    ctx.beginPath(); ctx.roundRect(-5.8, -2.6, 5.8, 5.2, [2.6, 0, 0, 2.6]); ctx.fill(); ctx.restore(); } },
  toilets: { color: '#0891b2', caption: 'Restrooms', draw: (ctx) => { // two figures
    white(ctx, 1.2); for (const [cx, dress] of [[-3.2, false], [3.2, true]] as const) {
      ctx.beginPath(); ctx.arc(cx, -18.6, 1.4, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); if (dress) { ctx.moveTo(cx, -16.8); ctx.lineTo(cx - 2.4, -12.2); ctx.lineTo(cx + 2.4, -12.2); ctx.closePath(); ctx.fill(); } else { ctx.moveTo(cx, -16.8); ctx.lineTo(cx, -12.6); ctx.stroke(); ctx.beginPath(); ctx.moveTo(cx - 1.8, -16); ctx.lineTo(cx + 1.8, -16); ctx.stroke(); }
      ctx.beginPath(); ctx.moveTo(cx - (dress ? 0.9 : 1.2), -12.2); ctx.lineTo(cx - (dress ? 0.9 : 1.2), -9.6); ctx.moveTo(cx + (dress ? 0.9 : 1.2), -12.2); ctx.lineTo(cx + (dress ? 0.9 : 1.2), -9.6); ctx.stroke(); }
    ctx.beginPath(); ctx.moveTo(0, -19.6); ctx.lineTo(0, -9.8); ctx.stroke(); } },
  doctors: { color: '#4f46e5', caption: 'Doctor', draw: (ctx) => { // person with a small cross
    white(ctx, 1.1); ctx.beginPath(); ctx.arc(-1.2, -18, 2.1, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.moveTo(-5.2, -9.6); ctx.quadraticCurveTo(-1.2, -16.4, 2.8, -9.6); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(4.2, -19.4); ctx.lineTo(4.2, -14.6); ctx.moveTo(1.8, -17); ctx.lineTo(6.6, -17); ctx.stroke(); } },
  dentist: { color: '#0ea5e9', caption: 'Dentist', draw: (ctx) => { // tooth
    white(ctx, 1.1); ctx.beginPath(); ctx.moveTo(-4.8, -17.4); ctx.quadraticCurveTo(-4.4, -20.2, -1.8, -19.6); ctx.quadraticCurveTo(0, -19, 1.8, -19.6);
    ctx.quadraticCurveTo(4.4, -20.2, 4.8, -17.4); ctx.quadraticCurveTo(5, -14.6, 3.6, -13); ctx.quadraticCurveTo(3, -9.6, 1.9, -9.6); ctx.quadraticCurveTo(0.9, -9.6, 0.6, -12.8);
    ctx.lineTo(-0.6, -12.8); ctx.quadraticCurveTo(-0.9, -9.6, -1.9, -9.6); ctx.quadraticCurveTo(-3, -9.6, -3.6, -13); ctx.quadraticCurveTo(-5, -14.6, -4.8, -17.4); ctx.closePath(); ctx.fill(); } },
  hospital: { color: '#c81e33', caption: 'Hospital', draw: (ctx) => { // bold cross
    white(ctx); ctx.fillRect(-1.8, -19.6, 3.6, 10.8); ctx.fillRect(-5.4, -16, 10.8, 3.6); } },
  clinic: { color: '#e11d48', caption: 'Clinic', draw: (ctx) => { // small building with a cross
    white(ctx, 1.1); ctx.beginPath(); ctx.moveTo(-5.6, -9.6); ctx.lineTo(-5.6, -15.4); ctx.lineTo(0, -19.6); ctx.lineTo(5.6, -15.4); ctx.lineTo(5.6, -9.6); ctx.closePath(); ctx.stroke();
    ctx.fillRect(-0.9, -16.4, 1.8, 5.2); ctx.fillRect(-2.6, -14.7, 5.2, 1.8); } },
  museum: { color: '#9333ea', caption: 'Museum', draw: (ctx) => { // columned building
    white(ctx, 1.1); ctx.beginPath(); ctx.moveTo(-6, -15.6); ctx.lineTo(0, -19.8); ctx.lineTo(6, -15.6); ctx.closePath(); ctx.fill();
    for (const x of [-4, -1.3, 1.3, 4]) ctx.fillRect(x - 0.55, -14.8, 1.1, 4); ctx.fillRect(-6, -10.6, 12, 1.3); } },
  attraction: { color: '#a16207', caption: 'Attraction', draw: (ctx) => { // five-point star
    white(ctx, 1); ctx.beginPath(); for (let i = 0; i < 10; i++) { const r = i % 2 ? 2.4 : 5.6, a = -Math.PI / 2 + (i * Math.PI) / 5; ctx.lineTo(Math.cos(a) * r, -14.4 + Math.sin(a) * r); } ctx.closePath(); ctx.fill(); } },
  caravan_site: { color: '#b45309', caption: 'RV park', draw: (ctx) => {
    white(ctx, 1.1); ctx.beginPath(); ctx.roundRect(-5.8, -17.8, 11.6, 4.8, 1); ctx.fill();
    ctx.beginPath(); ctx.arc(-3.1, -11.6, 1.5, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(3.1, -11.6, 1.5, 0, Math.PI * 2); ctx.fill(); } },
  camp_site: { color: '#4d7c0f', caption: 'Campsite', draw: (ctx) => {
    white(ctx, 1.1); ctx.beginPath(); ctx.moveTo(0, -19.8); ctx.lineTo(5.8, -10.4); ctx.lineTo(-5.8, -10.4); ctx.closePath(); ctx.fill(); } },
  car_repair: { color: '#475569', caption: 'Auto repair', draw: (ctx) => {
    white(ctx, 1.4); ctx.beginPath(); ctx.moveTo(-4.4, -10.2); ctx.lineTo(3.2, -18.6); ctx.stroke();
    ctx.beginPath(); ctx.arc(3.8, -18, 2.2, 0.5, Math.PI * 1.65); ctx.stroke(); } },
  pharmacy_24h: { color: '#047857', caption: '24-hour pharmacy', draw: (ctx) => {
    white(ctx, 1.2); ctx.beginPath(); ctx.arc(0, -14.4, 5.4, 0, Math.PI * 2); ctx.stroke();
    ctx.fillRect(-0.9, -18.8, 1.8, 8.8); ctx.fillRect(-4.4, -15.3, 8.8, 1.8); } },
  townhall: { color: '#334155', caption: 'City hall', draw: (ctx) => {
    white(ctx, 1.1); ctx.beginPath(); ctx.moveTo(-5.6, -11.2); ctx.lineTo(-5.6, -16.2); ctx.lineTo(0, -19.8); ctx.lineTo(5.6, -16.2); ctx.lineTo(5.6, -11.2); ctx.closePath(); ctx.stroke();
    ctx.fillRect(-1.1, -15.6, 2.2, 4.4); } },
};

export const SUBTYPE_GLYPH_PREFIX = 'sub:';
export const hasSubtypeIcon = (sub: string) => Object.prototype.hasOwnProperty.call(SUBTYPE_ICONS, sub);
export const subtypeGlyph = (sub: string) => (hasSubtypeIcon(sub) ? `${SUBTYPE_GLYPH_PREFIX}${sub}` : undefined);
export function subtypeIconOf(glyph: string | undefined): SubtypeIcon | undefined {
  return glyph && glyph.startsWith(SUBTYPE_GLYPH_PREFIX) ? SUBTYPE_ICONS[glyph.slice(SUBTYPE_GLYPH_PREFIX.length)] : undefined;
}
/** Marker scale for the 3D view: large when close, never below 0.6 so a far gas station is still recognisable. */
export const poiMarkerScale = (distM: number) => Math.max(0.6, Math.min(1.35, 1.35 - distM / 2400));
