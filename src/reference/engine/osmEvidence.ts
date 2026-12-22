import type { RouteManeuver, SignagePoint } from '../types/navigation';

export const roadDirections = ['left', 'slight_left', 'sharp_left', 'through', 'right', 'slight_right', 'sharp_right', 'reverse', 'merge_to_left', 'merge_to_right'] as const;
export type LaneIndication = typeof roadDirections[number];
const recognized = new Set<string>(roadDirections);
const integer = (value?: string) => /^(?:[1-9]|1[0-9]|2[0-4])$/.test(value?.trim() ?? '') ? Number(value) : undefined;

/** Left to right in the direction of travel, independent of OSM node order for :backward.
 * Blank/none means unmarked, NOT straight. Unknown values remain visible as unknown. */
export function decodeTurnMarkings(raw?: string) {
  if (!raw || raw.length > 400) return [];
  const columns = raw.split('|');
  if (columns.length > 24) return [];
  return columns.map(column => {
    const values = column.toLowerCase().trim().split(';').map(v => v.trim()).filter(v => v && v !== 'none');
    return { indications: [...new Set(values.filter(v => recognized.has(v)))] as LaneIndication[], unknown: values.some(v => !recognized.has(v)) };
  });
}

/** Explicit direction wins over implicit motorway/roundabout defaults. Null = dynamic or unknown. */
export function osmMotorDirection(tags: Record<string, string>): -1 | 0 | 1 | null {
  const raw = tags['oneway:motorcar'] ?? tags['oneway:motor_vehicle'] ?? tags['oneway:vehicle'] ?? tags.oneway;
  if (raw === undefined) return tags.highway === 'motorway' || (tags.junction === 'roundabout' || tags.junction === 'circular') ? 1 : 0;
  switch (raw.toLowerCase().trim()) {
    case 'yes': case 'true': case '1': return 1;
    case '-1': return -1;
    case 'no': case 'false': case '0': return 0;
    default: return null;
  }
}

/** Do not split a two-way count arithmetically: there may be a center or reversible lane. */
export function osmLaneEvidence(tags: Record<string, string>, direction: 1 | -1, wayId: number): Partial<RouteManeuver> {
  const oneway = osmMotorDirection(tags);
  if (oneway === null || (oneway && direction !== oneway)) return {};
  const suffix = direction === 1 ? 'forward' : 'backward';
  const total = integer(tags.lanes);
  const directionalCount = integer(tags[`lanes:${suffix}`]);
  const lanes = directionalCount ?? (oneway ? total : undefined);
  const structuralConflict = Boolean(directionalCount && total && (directionalCount > total || (oneway && directionalCount !== total)));
  const raw = tags[`turn:lanes:${suffix}`] ?? (oneway ? tags['turn:lanes'] : undefined);
  const marks = decodeTurnMarkings(raw);
  const conditional = Object.keys(tags).some(k => /^(?:turn:lanes|lanes|oneway|destination:lanes)(?::[^:]+)*:conditional$/.test(k));
  const countConflict = Boolean(marks.length && ((lanes && marks.length !== lanes) || (total && marks.length > total)));
  const conflict = structuralConflict || countConflict;
  const turnLanes = !conditional && !conflict && marks.length > 0 ? raw : undefined;
  const expectedCols = turnLanes ? marks.length : lanes;
  const rawDestLanes = tags[`destination:lanes:${suffix}`] ?? (oneway ? tags['destination:lanes'] : undefined);
  let destinationLanes: string | undefined;
  if (!conditional && !conflict && rawDestLanes && rawDestLanes.length <= 400) {
    const destCols = rawDestLanes.split('|');
    if (destCols.length > 0 && destCols.length <= 24 && (!expectedCols || destCols.length === expectedCols) && destCols.some(c => c.trim().length > 0)) {
      destinationLanes = rawDestLanes;
    }
  }
  return {
    approachWayId: wayId,
    approachDirection: direction,
    lanes: !conditional && !structuralConflict ? lanes ?? (turnLanes ? marks.length : undefined) : undefined,
    lanesTotal: !conditional && !oneway ? total : undefined,
    turnLanes,
    destinationLanes,
    laneEvidence: conditional || conflict ? 'OSM_CONFLICT' : turnLanes || lanes || total || destinationLanes ? 'OSM_WAY' : undefined,
  };
}

const laneCount = (value?: string) => {
  const n = parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) && n > 0 && n <= 12 ? n : 0;
};

/**
 * Sector lane-spec string shared with scripts/lib/lanes.mjs.
 * A two-way total is never split into directions. Empty string means nothing was recorded.
 */
export function laneSpecFromTags(tags: Record<string, string | undefined>): { lanesF: number; spec: string } {
  const oneway = tags.oneway === 'yes' || tags.oneway === '1' || tags.highway === 'motorway' || tags.highway === 'motorway_link' || tags.junction === 'roundabout';
  const reverse = tags.oneway === '-1';
  const total = laneCount(tags.lanes);
  let lanesF = 0;
  let lanesB = 0;
  let tlF = '';
  let tlB = '';
  if (oneway) {
    lanesF = total;
    tlF = tags['turn:lanes'] || tags['turn:lanes:forward'] || '';
  } else if (reverse) {
    lanesB = total;
    tlB = tags['turn:lanes:backward'] || tags['turn:lanes'] || '';
  } else {
    lanesF = laneCount(tags['lanes:forward']);
    lanesB = laneCount(tags['lanes:backward']);
    tlF = tags['turn:lanes:forward'] || '';
    tlB = tags['turn:lanes:backward'] || '';
  }
  if (!lanesF && tlF) lanesF = tlF.split('|').length;
  if (!lanesB && tlB) lanesB = tlB.split('|').length;
  const spec = (tlF || tlB || lanesF || lanesB || total)
    ? [tlF, tlB, lanesF || '', lanesB || '', total || ''].join('\u0001')
    : '';
  return { lanesF, spec };
}

/** Only surveyed markers. A highway link is not necessarily a merge or a signed exit. */
export function osmSignKind(tags: Record<string, string>): SignagePoint['kind'] | undefined {
  if (tags.highway === 'traffic_signals') return 'TRAFFIC_SIGNAL';
  if (tags.highway === 'stop') return 'STOP';
  if (tags.highway === 'give_way') return 'GIVE_WAY';
  if (tags.highway === 'motorway_junction' && tags.ref) return 'HIGHWAY_EXIT';
  if (tags.highway === 'speed_camera') return 'SPEED_CAMERA';
  if (tags.emergency === 'turnaround') return 'EMERGENCY_TURNAROUND';
  if (tags.emergency === 'emergency_bay' || tags.highway === 'emergency_bay') return 'EMERGENCY_BAY';
  const signTokens = tags.traffic_sign?.split(/[;,]/).map(t => t.trim()) ?? [];
  // FHWA MUTCD W4-1 = Merge. W4-2 (lane ends) and W4-3 (added lane) are distinct signs.
  if (signTokens.some(t => /^US:W4-1(?:[LR])?$/i.test(t))) return 'MERGE';
  if (signTokens.some(t => /^US:R1-1$/i.test(t))) return 'STOP';
  if (signTokens.some(t => /^US:R1-2$/i.test(t))) return 'GIVE_WAY';
  return undefined;
}

const freshWays = new Map<number, { at: number; tags: Record<string, string>; updated?: string }>();
let refreshChain: Promise<void> = Promise.resolve();
let lastWayRead = 0;
/** A small, paced refresh. Missing tags explicitly clear old lane fields; results never become mandatory guidance. */
export async function refreshOsmWayLanes(wayId: number, direction: 1 | -1, signal?: AbortSignal): Promise<Partial<RouteManeuver> | null> {
  if (!Number.isSafeInteger(wayId) || wayId <= 0 || typeof navigator !== 'undefined' && !navigator.onLine) return null;
  const clear = { lanes: undefined, lanesTotal: undefined, turnLanes: undefined, destinationLanes: undefined, laneEvidence: undefined, laneEvidenceUpdatedAt: undefined };
  const cached = freshWays.get(wayId);
  if (cached && Date.now() - cached.at < 5 * 60_000) return { ...clear, ...osmLaneEvidence(cached.tags, direction, wayId), laneEvidenceUpdatedAt: cached.updated };
  const pacing = refreshChain.catch(()=>undefined).then(async () => {
    await new Promise(resolve=>setTimeout(resolve,Math.max(0,1100-(Date.now()-lastWayRead))));
    signal?.throwIfAborted(); lastWayRead=Date.now();
  });
  refreshChain = pacing.catch(()=>undefined);
  try {
    await pacing;
    const { fetchBoundedJson } = await import('./routingSupport');
    const {data} = await fetchBoundedJson<{elements?:Array<{type:string;id:number;timestamp?:string;tags?:Record<string,string>}>}>(`https://api.openstreetmap.org/api/0.6/way/${wayId}.json`, {signal,headers:{Accept:'application/json'}},128*1024,6500);
    const way = data.elements?.find(el=>el.type==='way'&&el.id===wayId);
    if (!way) return null;
    const updated = way.timestamp && /^\d{4}-\d{2}-\d{2}T/.test(way.timestamp) ? way.timestamp : undefined;
    freshWays.set(wayId,{at:Date.now(),tags:way.tags ?? {},updated});
    while (freshWays.size>32) freshWays.delete(freshWays.keys().next().value!);
    return { ...clear, ...osmLaneEvidence(way.tags ?? {},direction,wayId), laneEvidenceUpdatedAt: updated };
  } catch { return null; }
}
