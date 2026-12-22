/**
 * Honest lane encoding shared by every sector build script and by fetch-sector-truth.mjs.
 *
 * roadMeta slot 7  = lanes in the way's FORWARD direction when OpenStreetMap records them (0 = not recorded).
 *                    one-way: `lanes`; two-way: `lanes:forward` only (a bare total is NOT split in half).
 * roadMeta slot 8  = string index of a lane spec:  "<tlFwd>\u0001<tlBwd>\u0001<lanesF>\u0001<lanesB>\u0001<total>"
 *                    tlFwd/tlBwd = surveyed turn:lanes for each travel direction ('' when not recorded),
 *                    total = `lanes` tag (both directions) when recorded. Legacy strings without \u0001 are read
 *                    as a forward-direction turn:lanes string (decoder: advosmSectorEngine.decodeLaneSpec).
 * Nothing is defaulted from road class any more.
 */
export const LANE_SEP = '\u0001';
const n = (v) => { const x = parseInt(String(v ?? ''), 10); return Number.isFinite(x) && x > 0 && x <= 12 ? x : 0; };

export function laneSpec(t) {
  const oneway = t.oneway === 'yes' || t.oneway === '1' || t.highway === 'motorway' || t.highway === 'motorway_link' || t.junction === 'roundabout';
  const reverse = t.oneway === '-1';
  const total = n(t.lanes);
  let lanesF = 0, lanesB = 0, tlF = '', tlB = '';
  if (oneway) { lanesF = total; tlF = t['turn:lanes'] || t['turn:lanes:forward'] || ''; }
  else if (reverse) { lanesB = total; tlB = t['turn:lanes:backward'] || t['turn:lanes'] || ''; }
  else {
    lanesF = n(t['lanes:forward']); lanesB = n(t['lanes:backward']);
    // Do not subtract a missing direction from `lanes`. A center or reversible lane may exist.
    // Matches osmEvidence.ts — JCV and the big view must not invent a directional count.
    tlF = t['turn:lanes:forward'] || ''; tlB = t['turn:lanes:backward'] || '';
    // A bare turn:lanes on a two-way road is ambiguous tagging — not used (would be a guess).
  }
  if (!lanesF && tlF) lanesF = tlF.split('|').length;
  if (!lanesB && tlB) lanesB = tlB.split('|').length;
  const spec = (tlF || tlB || lanesF || lanesB || total) ? [tlF, tlB, lanesF || '', lanesB || '', total || ''].join(LANE_SEP) : '';
  return { lanesF, lanesB, total, tlF, tlB, spec };
}

/** Intersection-control kinds stored per sector (real OSM nodes only). */
export const CONTROL_KIND = { STOP: 1, SIGNAL: 2, GIVE_WAY: 3, STOP_MINOR: 4 };
export const CONTROL_DIR_FORWARD = 8, CONTROL_DIR_BACKWARD = 16;
export function controlKind(tags) {
  const hw = tags.highway;
  let k = hw === 'traffic_signals' ? CONTROL_KIND.SIGNAL : hw === 'give_way' ? CONTROL_KIND.GIVE_WAY : hw === 'stop' ? (tags.stop === 'minor' ? CONTROL_KIND.STOP_MINOR : CONTROL_KIND.STOP) : 0;
  if (!k) return 0;
  if (tags.direction === 'forward') k |= CONTROL_DIR_FORWARD; else if (tags.direction === 'backward') k |= CONTROL_DIR_BACKWARD;
  return k;
}
