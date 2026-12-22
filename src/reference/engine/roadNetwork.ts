import { boundedPackCorridors } from './packCorridor';
import type { ComputedRoute, RouteManeuver, RouteProfile, SignagePoint, TrafficIncident } from '../types/navigation';
import { insideLaneArcSavedFromTagM as insideLaneArcSavedM } from './turnGeometry';
import { DEFAULT_AVOID_OPTIONS, haversineKm, initialBearingDeg } from './continentalRouter';
import { checkAbort, fetchBoundedJson, roadLabel, validCoordinate } from './routingSupport';
import type { RoadRouteOptions, RoutePoint } from './routingSupport';
import { getRoutingRecord, listRoutingRecords, putRoutingRecord } from './routingDatabase';
import type { RoutingRecord } from './routingDatabase';
import { inRoadBox, loadBundledRoadTile, ROAD_PACKS, roadPackIntersects } from './bundledRoadPacks';
import { osmLaneEvidence, osmMotorDirection, osmSignKind } from './osmEvidence';
import { actionableRoadIncidents, incidentWithinRoadSegmentM } from './incidentProximity';

export type RoadBBox = [number, number, number, number];
export interface OsmElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  nodes?: number[];
  tags?: Record<string, string>;
  members?: { type: string; ref: number; role: string }[];
}
export interface RoadWay { id: number; nodes: number[]; tags: Record<string, string> }
export interface RoadRestriction { from: number; to: number; via: number; viaWay?: number; only: boolean; uturn: boolean }
export interface RoadTile {
  version: 1;
  downloadedAt?: number;
  nodes: [number, number, number][];
  ways: RoadWay[];
  restrictions: RoadRestriction[];
  blockedWays: number[];
  blockedNodes: number[];
  stopNodes?: number[];
  signalNodes?: number[];
  coverage?: RoadBBox;
  signs?: SignagePoint[];
  motorwayJunctions?: [number, string][];
}
export const ROAD_TILE_DEGREES = 0.02;
export const DEFAULT_ROAD_ENDPOINT = 'https://maps.mail.ru/osm/tools/overpass/api/interpreter';
export function isSharedRoadEndpoint(endpoint?: string): boolean {
  if (!endpoint) return true;
  return /(^|\.)(overpass-api\.de|private\.coffee|kumi\.systems|mail\.ru)$/.test(new URL(endpoint).hostname);
}
const MAX_GRAPH_NODES = 20000;
const MAX_GRAPH_EDGES = 60000;

export function roadTileAt(p: RoutePoint): { key: string; bbox: RoadBBox } {
  const x = Math.floor((p.lon + 180) / ROAD_TILE_DEGREES);
  const y = Math.floor((p.lat + 90) / ROAD_TILE_DEGREES);
  const w = x * ROAD_TILE_DEGREES - 180;
  const s = y * ROAD_TILE_DEGREES - 90;
  return { key: `roads-v2:${x}:${y}`, bbox: [w, s, w + ROAD_TILE_DEGREES, s + ROAD_TILE_DEGREES] };
}

export function compileRoadTile(elements: OsmElement[], coverage?: RoadBBox): RoadTile {
  if (!Array.isArray(elements) || elements.length > 150000) throw new Error('Invalid or oversized OSM road data.');
  const ways: RoadWay[] = [];
  const needed = new Set<number>();
  const restrictions: RoadRestriction[] = [];
  const blockedWays = new Set<number>();
  const blockedNodes: number[] = [];
  const stopNodes: number[] = [];
  const signalNodes: number[] = [];
  const signs: SignagePoint[] = [];
  const motorwayJunctions: [number, string][] = [];
  for (const el of elements) {
    if (!Number.isSafeInteger(el.id) || el.id <= 0) throw new Error('OSM elements require stable positive IDs.');
    if (el.type === 'way' && (el.tags?.highway || el.tags?.route === 'ferry') && Array.isArray(el.nodes) && el.nodes.length >= 2) {
      if (!el.nodes.every(id => Number.isSafeInteger(id) && id > 0)) throw new Error('Invalid OSM way topology.');
      ways.push({ id: el.id, nodes: el.nodes, tags: el.tags });
      el.nodes.forEach(id => needed.add(id));
    }
    if (el.type === 'relation' && /^restriction(?::(?:motorcar|motor_vehicle|vehicle))?$/.test(el.tags?.type ?? '')) {
      const tags = el.tags!;
      const froms = (el.members ?? []).filter(m => m.role === 'from' && m.type === 'way');
      const tos = (el.members ?? []).filter(m => m.role === 'to' && m.type === 'way');
      const vias = (el.members ?? []).filter(m => m.role === 'via');
      const rule = tags['restriction:motorcar'] ?? tags['restriction:motor_vehicle'] ?? tags['restriction:vehicle'] ?? tags.restriction;
      if (tags.except?.split(';').some(t => ['vehicle', 'motorcar', 'motor_vehicle'].includes(t.trim()))) continue;
      // Single via-way no_* restrictions are enforced as from -> viaWay -> to transitions without blocking straight travel on from.
      // Unsupported only_* via-way, multi-via, or conditional rules remain fail-closed.
      const hasConditional = Object.keys(tags).some(k => k.includes('conditional'));
      if (!hasConditional && froms.length && tos.length && vias.length === 1 && vias[0].type === 'way' && /^no_/.test(rule ?? '')) {
        for (const from of froms) for (const to of tos) {
          restrictions.push({ from: from.ref, to: to.ref, via: 0, viaWay: vias[0].ref, only: false, uturn: rule === 'no_u_turn' });
        }
        continue;
      }
      if (!froms.length || !tos.length || vias.length !== 1 || vias[0].type !== 'node' || !/^(?:no_|only_)/.test(rule ?? '') || hasConditional) {
        froms.forEach(from => blockedWays.add(from.ref));
        continue;
      }
      for (const from of froms) for (const to of tos) restrictions.push({ from: from.ref, to: to.ref, via: vias[0].ref, only: rule!.startsWith('only_'), uturn: rule === 'no_u_turn' || rule === 'only_u_turn' });
    }
  }
  const nodes: RoadTile['nodes'] = [];
  for (const el of elements) {
    if (el.type !== 'node') continue;
    const tag = el.tags ?? {};
    const kind = osmSignKind(tag);
    if (kind && validCoordinate({ lat: el.lat!, lon: el.lon! }) && (!coverage || inRoadBox(coverage, el.lat!, el.lon!))) {
      signs.push({ id: `os-node-${el.id}`, lat: el.lat!, lon: el.lon!, kind, ref: kind === 'HIGHWAY_EXIT' ? tag.ref : undefined, source: 'OSM_DATA' });
    }
    if (!needed.has(el.id)) continue;
    if (!validCoordinate({ lat: el.lat!, lon: el.lon! })) throw new Error('OSM road node has invalid coordinates.');
    nodes.push([el.id, el.lat!, el.lon!]);
    const tags = el.tags ?? {};
    if ((tags.barrier && !['cattle_grid', 'toll_booth', 'border_control', 'entrance'].includes(tags.barrier) && tags.access !== 'yes') || ['no', 'private'].includes(tags.access)) blockedNodes.push(el.id);
    // Directional and minor-road signs remain map markers, not guaranteed controls on the route's approach.
    if (tags.highway === 'stop' && !tags.direction && tags.stop !== 'minor') stopNodes.push(el.id);
    if (tags.highway === 'traffic_signals' && !tags.direction && !tags['traffic_signals:direction']) signalNodes.push(el.id);
    if (tags.highway === 'motorway_junction' && tags.ref) motorwayJunctions.push([el.id, tags.ref]);
  }
  const present = new Set(nodes.map(n => n[0]));
  if (ways.some(w => w.nodes.some(id => !present.has(id)))) throw new Error('Road data is incomplete: a way is missing node coordinates.');
  if (!ways.length) throw new Error('No road ways were found in this area.');
  return { version: 1, downloadedAt: Date.now(), nodes, ways, restrictions, blockedWays: [...blockedWays], blockedNodes, stopNodes, signalNodes, coverage, signs, motorwayJunctions };
}

/** Persistence read-back must prove the exact requested tile and OSM topology exist. */
export function isVerifiedRoadTile(record: RoutingRecord<RoadTile> | null, key: string, bbox: RoadBBox): boolean {
  if (!record || record.key !== key || record.kind !== 'roads' || !Number.isFinite(record.bytes) || record.bytes <= 0 ||
    record.data?.version !== 1 || !record.bbox || !Array.isArray(record.data.nodes) || !Array.isArray(record.data.ways) ||
    record.data.nodes.length < 2 || record.data.ways.length === 0) return false;
  if (bbox.some((value, index) => Math.abs(value - record.bbox![index]) > 0.00001)) return false;
  const nodes = new Set<number>();
  for (const [id, lat, lon] of record.data.nodes) {
    if (!Number.isSafeInteger(id) || !validCoordinate({ lat, lon })) return false;
    nodes.add(id);
  }
  return record.data.ways.every(way => Number.isSafeInteger(way.id) && way.nodes.length >= 2 &&
    way.nodes.every(id => nodes.has(id)));
}

export async function storeRoadTile(key: string, bbox: RoadBBox, tile: RoadTile): Promise<number> {
  const bytes = new TextEncoder().encode(JSON.stringify(tile)).byteLength;
  await putRoutingRecord({ key, kind: 'roads', bbox, bytes, savedAt: Date.now(), data: tile });
  return bytes;
}

export async function downloadRoadTile(key: string, bbox: RoadBBox, signal?: AbortSignal, endpoint = DEFAULT_ROAD_ENDPOINT): Promise<number> {
  checkAbort(signal);
  const existing = await getRoutingRecord<RoadTile>(key);
  if (isVerifiedRoadTile(existing, key, bbox)) return existing!.bytes;
  const [w, s, e, n] = bbox;
  const box = `${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)}`;
  const query = `[out:json][timeout:25];(way[highway](${box});way[route=ferry](${box});)->.roads;(.roads;rel(bw.roads)[type~"^restriction(:|$)"];node["traffic_sign"~"(US:R1-[12]|US:W4-1|CA:W[AB])"](${box}););(._;>>;);out body;`;
  const { data } = await fetchBoundedJson<{ elements?: OsmElement[]; remark?: string }>(endpoint, {
    method: 'POST', body: `data=${encodeURIComponent(query)}`, signal,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
  }, 3 * 1024 * 1024, 35000);
  if (data.remark) throw new Error(`Road download was incomplete: ${data.remark.slice(0, 120)}`);
  const tile = compileRoadTile(data.elements!, bbox);
  checkAbort(signal);
  await storeRoadTile(key, bbox, tile);
  const readBack = await getRoutingRecord<RoadTile>(key);
  if (!isVerifiedRoadTile(readBack, key, bbox)) throw new Error('Road tile failed storage read-back; route preparation was blocked.');
  return readBack!.bytes;
}

interface Edge { id: number; from: number; to: number; way: RoadWay; km: number; speed: number; direction: 1 | -1 }
interface Segment { a: number; b: number; way: RoadWay; direction: number; speed: number; forwardSpeed?: number; backwardSpeed?: number }

function allowedWay(way: RoadWay, profile: RouteProfile, opts: RoadRouteOptions): Omit<Segment, 'a' | 'b' | 'way'> | null {
  const t = way.tags;
  const foot = profile === 'TOPO_TREK';
  const hierarchy = foot ? ['foot','access'] : ['motorcar','motor_vehicle','vehicle','access'];
  const accessIn = (side: 'forward' | 'backward') => {
    for (const key of hierarchy) {
      const access = t[`${key}:${side}`] ?? t[key];
      if (access != null) return ['yes','designated','permissive','official'].includes(access.trim().toLowerCase());
    }
    return true;
  };
  if (Object.keys(t).some(k => /conditional/.test(k)) || ['construction', 'proposed', 'abandoned', 'raceway'].includes(t.highway)) return null;
  if (foot && /^(motorway|motorway_link)$/.test(t.highway)) return null;
  if (!foot && /^(path|footway|cycleway|steps|bridleway|pedestrian|corridor)$/.test(t.highway)) return null;
  if (opts.avoid?.avoidHighways && /^(motorway|trunk)/.test(t.highway)) return null;
  if (opts.avoid?.localRoadsOnly && (!/^(residential|living_street|unclassified)$/.test(t.highway) || t.ref?.trim() || t.route === 'ferry')) return null;
  if (opts.avoid?.stateRoutesOnly || ((opts.avoid?.avoidInterstates || opts.avoid?.avoidStateRoutes) && !opts.avoid?.localRoadsOnly)) return null;
  if (opts.avoid?.avoidTolls && (t['toll:motorcar'] ?? t['toll:motor_vehicle'] ?? t.toll) === 'yes') return null;
  if ((opts.avoid?.avoidUnpaved || opts.lab?.avoidUnpaved) && !/^(paved|asphalt|concrete(?::lanes|:plates)?|paving_stones|sett|cobblestone)$/.test(t.surface ?? '')) return null;
  if (t.route === 'ferry' && opts.avoid?.avoidFerries) return null;
  const rawFoot = t['oneway:foot'];
  const direction = foot ? (rawFoot === '-1' ? -1 : ['yes', '1', 'true'].includes(rawFoot) ? 1 : rawFoot === undefined || ['no', '0', 'false'].includes(rawFoot) ? 0 : null) : osmMotorDirection(t);
  if (direction === null) return null;
  const forward = direction !== -1 && accessIn('forward'), backward = direction !== 1 && accessIn('backward');
  if (!forward && !backward) return null;
  const posted = postedSpeedKmh(t.maxspeed);
  const speed = t.route === 'ferry' ? 20 : foot ? 4.5 : posted !== null ? Math.max(5, Math.min(130, posted)) : /motorway|trunk/.test(t.highway) ? 90 : /primary|secondary/.test(t.highway) ? 55 : 30;
  const sideSpeed = (side: string) => {
    const declared = foot ? null : postedSpeedKmh(t[`maxspeed:${side}`]);
    return declared == null ? undefined : Math.max(5, Math.min(130, declared));
  };
  return { direction: forward && backward ? 0 : forward ? 1 : -1, speed, forwardSpeed: sideSpeed('forward'), backwardSpeed: sideSpeed('backward') };
}

function postedSpeedKmh(value?: string): number | null {
  const match = value?.trim().match(/^(\d+(?:\.\d+)?)\s*(mph|km\/h|kph)?$/i);
  if (!match) return null;
  const speed = Number(match[1]) * (match[2]?.toLowerCase() === 'mph' ? 1.609344 : 1);
  return Number.isFinite(speed) && speed > 0 && speed <= 200 ? Math.round(speed) : null;
}

function incidentNearLocalEdge(
  nodes: Map<number, RoutePoint>,
  edge: Edge,
  incidents?: TrafficIncident[]
): { hit: boolean; delayMin: number } {
  if (!incidents || incidents.length === 0) return { hit: false, delayMin: 0 };
  const a = nodes.get(edge.from)!;
  const b = nodes.get(edge.to)!;
  let hit = false;
  let delayMin = 0;
  for (const inc of incidents) {
    if (incidentWithinRoadSegmentM(inc, a, b)) {
      hit = true;
      delayMin += Math.max(0, inc.delayMin || 0);
    }
  }
  return { hit, delayMin };
}

// Hug Inside Lane arc-length model shared with the sector engine (see turnGeometry.ts)


// Recursed ways can extend beyond the survey bounds. For a segment straddling packs,
// merge the line's intervals inside each bbox; no gap in mapped coverage may be crossed.
function segmentCovered(a: RoutePoint, b: RoutePoint, bounds: RoadBBox[]): boolean {
  if (!bounds.length) return true; // legacy/test tile, explicitly labelled in diagnostics
  if (bounds.some(x => inRoadBox(x, a.lat, a.lon) && inRoadBox(x, b.lat, b.lon))) return true;
  const intervals: [number, number][] = [];
  for (const box of bounds) {
    let low = 0, high = 1;
    for (let axis = 0; axis < 2; axis++) {
      const start = axis ? a.lat : a.lon, d = (axis ? b.lat : b.lon) - start;
      if (!d) { if (start < box[axis] || start > box[axis + 2]) { high = -1; break; } }
      else {
        const t = (box[axis] - start) / d, u = (box[axis + 2] - start) / d;
        low = Math.max(low, Math.min(t, u)); high = Math.min(high, Math.max(t, u));
      }
    }
    if (low <= high) intervals.push([low, high]);
  }
  let covered = 0;
  for (const [lo, hi] of intervals.sort((x, y) => x[0] - y[0])) {
    if (lo > covered + 1e-10) return false;
    covered = Math.max(covered, hi);
    if (covered >= 1 - 1e-10) return true;
  }
  return false;
}

/** Edge-state A*: joins ONLY identical OSM node IDs, not geometrically crossing bridges. */
export function routeRoadTiles(
  tiles: RoadTile[],
  from: RoutePoint,
  to: RoutePoint & { label: string },
  profile: RouteProfile,
  opts: RoadRouteOptions & { liveTraffic?: TrafficIncident[] } = {},
  signal?: AbortSignal
): ComputedRoute | null {
  checkAbort(signal);
  if (opts.objective && !['FASTEST', 'SHORTEST'].includes(opts.objective)) throw new Error('Local road routing supports Fastest and Shortest, not EV/fuel optimization.');
  if (opts.avoid?.avoidBorders) throw new Error('Border avoidance requires a routing provider with country-boundary data.');
  const t0 = performance.now();
  const nodes = new Map<number, RoutePoint>();
  const ways = new Map<number, RoadWay>();
  const blockedWays = new Set<number>();
  const blockedNodes = new Set<number>();
  const stopNodes = new Set<number>();
  const signalNodes = new Set<number>();
  const restrictions: RoadRestriction[] = [];
  const bounds = tiles.flatMap(tile => tile.coverage ? [tile.coverage] : []);
  const freewayExits = new Map<number, string>();
  // Keep irrelevant pedestrian/cycle geometry out of a driving graph's working node map.
  const usedNodes = new Set<number>();
  for (const tile of tiles) for (const way of tile.ways) {
    if (allowedWay(way,profile,opts) && (profile === 'TOPO_TREK' || !tile.blockedWays.includes(way.id))) for (const node of way.nodes) usedNodes.add(node);
  }
  for (const tile of tiles) {
    for (const [id, lat, lon] of tile.nodes) {
      if (!usedNodes.has(id)) continue;
      const previous = nodes.get(id);
      if (previous && haversineKm(previous.lat, previous.lon, lat, lon) > 0.002) throw new Error('Downloaded road tiles disagree about shared node coordinates. Refresh this area.');
      nodes.set(id, { lat, lon });
    }
    for (const w of tile.ways) {
      const existing = ways.get(w.id);
      if (existing && (existing.nodes.length !== w.nodes.length || existing.nodes.some((id, i) => id !== w.nodes[i]) ||
          Object.keys(existing.tags).length !== Object.keys(w.tags).length || Object.keys(existing.tags).some(key => existing.tags[key] !== w.tags[key]))) {
        throw new Error('Overlapping road packs disagree about an OSM way. Refresh the overlapping packs together.');
      }
      ways.set(w.id, w);
    }
    for (const [id, ref] of tile.motorwayJunctions ?? []) freewayExits.set(id, ref);
    tile.blockedWays.forEach(id => blockedWays.add(id));
    tile.blockedNodes.forEach(id => blockedNodes.add(id));
    tile.stopNodes?.forEach(id => stopNodes.add(id));
    tile.signalNodes?.forEach(id => signalNodes.add(id));
    restrictions.push(...tile.restrictions);
  }
  const lab = opts.lab;
  const hasLabBias = Boolean(lab && (lab.maximizeRightTurns || lab.minimizeLeftTurns || lab.maximizeStopSigns || lab.maximizeStopLights));
  const verifiedIncidents = actionableRoadIncidents(opts.liveTraffic);
  const useRealTraffic = Boolean((opts.avoid?.avoidTraffic || lab?.avoidTraffic) && verifiedIncidents.length);
  const segments: Segment[] = [];
  for (const way of ways.values()) {
    const permission = allowedWay(way, profile, opts);
    if (!permission || (profile !== 'TOPO_TREK' && blockedWays.has(way.id))) continue;
    for (let i = 1; i < way.nodes.length; i++) {
      const a = way.nodes[i - 1], b = way.nodes[i];
      if (!nodes.has(a) || !nodes.has(b) || blockedNodes.has(a) || blockedNodes.has(b)) continue;
      if (!segmentCovered(nodes.get(a)!, nodes.get(b)!, bounds)) continue;
      segments.push({ a, b, way, ...permission });
    }
  }
  const participatingNodes = new Set<number>();
  for (const segment of segments) { participatingNodes.add(segment.a); participatingNodes.add(segment.b); }
  for (const id of nodes.keys()) if (!participatingNodes.has(id)) nodes.delete(id);
  if (nodes.size > MAX_GRAPH_NODES) throw new Error('The eligible local graph exceeds the small-device working-memory budget. Use a prepared itinerary.');
  const nearest = (p: RoutePoint) => {
    let best: { index: number; t: number; point: RoutePoint; km: number } | null = null;
    const cos = Math.cos(p.lat * Math.PI / 180);
    segments.forEach((seg, index) => {
      const a = nodes.get(seg.a)!, b = nodes.get(seg.b)!;
      const dx = (b.lon - a.lon) * cos, dy = b.lat - a.lat;
      const denominator = dx * dx + dy * dy;
      const t = denominator ? Math.max(0, Math.min(1, (((p.lon - a.lon) * cos) * dx + (p.lat - a.lat) * dy) / denominator)) : 0;
      const point = { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t };
      const km = haversineKm(p.lat, p.lon, point.lat, point.lon);
      if (!best || km < best.km) best = { index, t, point, km };
    });
    return best as { index: number; t: number; point: RoutePoint; km: number } | null;
  };
  const start = nearest(from), goal = nearest(to);
  if (!start || !goal || start.km > 0.1 || goal.km > 0.1) return null;
  const startSeg = segments[start.index], goalSeg = segments[goal.index];
  const startId = start.t < 1e-7 ? startSeg.a : start.t > 1 - 1e-7 ? startSeg.b : -1;
  const goalId = goal.t < 1e-7 ? goalSeg.a : goal.t > 1 - 1e-7 ? goalSeg.b : -2;
  if (startId === goalId || haversineKm(start.point.lat, start.point.lon, goal.point.lat, goal.point.lon) < 0.001) return null;
  if (startId < 0) nodes.set(startId, start.point);
  if (goalId < 0) nodes.set(goalId, goal.point);
  const edges: Edge[] = [];
  const adj = new Map<number, Edge[]>();
  const addEdge = (a: number, b: number, segment: Segment, direction: 1 | -1) => {
    if (a === b) return;
    const A = nodes.get(a)!, B = nodes.get(b)!;
    const edge: Edge = { id: edges.length, from: a, to: b, way: segment.way, km: haversineKm(A.lat, A.lon, B.lat, B.lon), speed: (direction === 1 ? segment.forwardSpeed : segment.backwardSpeed) ?? segment.speed, direction };
    edges.push(edge);
    const list = adj.get(a) ?? [];
    list.push(edge); adj.set(a, list);
  };
  segments.forEach((seg, index) => {
    const cuts = [{ id: seg.a, t: 0 }, { id: seg.b, t: 1 }];
    if (index === start.index && startId < 0) cuts.push({ id: startId, t: start.t });
    if (index === goal.index && goalId < 0) cuts.push({ id: goalId, t: goal.t });
    cuts.sort((a, b) => a.t - b.t);
    for (let i = 1; i < cuts.length; i++) {
      if (seg.direction !== -1) addEdge(cuts[i - 1].id, cuts[i].id, seg, 1);
      if (seg.direction !== 1) addEdge(cuts[i].id, cuts[i - 1].id, seg, -1);
    }
  });
  if (edges.length > MAX_GRAPH_EDGES) throw new Error('Local road graph is too dense for the configured device budget.');
  const rules = new Map<string, RoadRestriction[]>();
  const viaWayRules = new Map<string, RoadRestriction[]>();
  if (profile !== 'TOPO_TREK') for (const r of restrictions) {
    if (r.viaWay) {
      const wKey = `${r.viaWay}:${r.to}`;
      const wList = viaWayRules.get(wKey) ?? []; wList.push(r); viaWayRules.set(wKey, wList);
      continue;
    }
    const key = `${r.via}:${r.from}`;
    const list = rules.get(key) ?? []; list.push(r); rules.set(key, list);
  }
  const costs = new Float64Array(edges.length).fill(Infinity);
  const previous = new Int32Array(edges.length).fill(-1);
  const entryWayBeforeVia = (edge: Edge): number | null => {
    let cur = previous[edge.id];
    for (let depth = 0; cur >= 0 && depth < 16; depth++) {
      const e = edges[cur];
      if (e.way.id !== edge.way.id) return e.way.id;
      cur = previous[cur];
    }
    return null;
  };
  const legalTransition = (current: Edge, next: Edge): boolean => {
    if (current.way.id !== next.way.id) {
      const viaLimits = viaWayRules.get(`${current.way.id}:${next.way.id}`);
      if (viaLimits?.length) {
        const entryWay = entryWayBeforeVia(current);
        if (entryWay !== null && viaLimits.some(r => !r.only && r.from === entryWay)) return false;
      }
    }
    const limits = rules.get(`${current.to}:${current.way.id}`) ?? [];
    const turnsBack = current.way.id === next.way.id && current.direction !== next.direction;
    const applies = (r: RoadRestriction) => r.to === next.way.id && (!r.uturn || turnsBack);
    if (limits.some(r=>r.only) && !limits.some(r=>r.only&&applies(r))) return false;
    if (limits.some(r=>!r.only&&applies(r))) return false;
    return !(turnsBack && !limits.some(r=>r.only&&applies(r)) && (adj.get(current.to)?.length ?? 0) < 3);
  };
  const heap: { id: number; cost: number; score: number }[] = [];
  const shortest = opts.objective === 'SHORTEST';
  const hScale = shortest ? 1 : 130;
  // Combined Lab bonuses can reduce costs below any fixed speed-based A* estimate.
  const h = (id: number) => { if (hasLabBias) return 0; const p = nodes.get(id)!; return haversineKm(p.lat, p.lon, goal.point.lat, goal.point.lon) / hScale; };
  const push = (id: number, cost: number) => {
    const item = { id, cost, score: cost + h(edges[id].to) };
    heap.push(item);
    let i = heap.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (heap[p].score <= item.score) break; heap[i] = heap[p]; i = p; }
    heap[i] = item;
  };
  const pop = () => {
    const result = heap[0], last = heap.pop()!;
    if (heap.length) {
      let i = 0;
      while (i * 2 + 1 < heap.length) {
        let child = i * 2 + 1;
        if (child + 1 < heap.length && heap[child + 1].score < heap[child].score) child++;
        if (heap[child].score >= last.score) break;
        heap[i] = heap[child]; i = child;
      }
      heap[i] = last;
    }
    return result;
  };
  const avoidedTrafficWays = new Set<number>();
  for (const edge of adj.get(startId) ?? []) {
    let c0 = edge.km / (shortest ? 1 : edge.speed);
    if (useRealTraffic) {
      const inc = incidentNearLocalEdge(nodes, edge, verifiedIncidents);
      if (inc.hit) {
        c0 *= 3.5;
        avoidedTrafficWays.add(edge.way.id);
      }
    }
    costs[edge.id] = c0;
    push(edge.id, c0);
  }
  let found = -1, expanded = 0;
  while (heap.length) {
    const item = pop();
    if (item.cost !== costs[item.id]) continue;
    const current = edges[item.id];
    if (++expanded % 512 === 0) checkAbort(signal);
    if (current.to === goalId) { found = current.id; break; }
    for (const next of adj.get(current.to) ?? []) {
      if (!legalTransition(current, next)) continue;
      let stepCost = next.km / (shortest ? 1 : next.speed);
      if (useRealTraffic) {
        const inc = incidentNearLocalEdge(nodes, next, verifiedIncidents);
        if (inc.hit) {
          // A penalty steers the route away; no unpublished delay is invented.
          stepCost *= 3.5;
          avoidedTrafficWays.add(next.way.id);
        }
      }
      if (hasLabBias && profile !== 'TOPO_TREK') {
        const aPt = nodes.get(current.from)!, midPt = nodes.get(current.to)!, bPt = nodes.get(next.to)!;
        const angle = ((initialBearingDeg(midPt.lat, midPt.lon, bPt.lat, bPt.lon) - initialBearingDeg(aPt.lat, aPt.lon, midPt.lat, midPt.lon) + 540) % 360) - 180;
        const isRight = current.way.id !== next.way.id && angle >= 28 && angle <= 145;
        const isLeft = current.way.id !== next.way.id && angle <= -28 && angle >= -145;
        if (lab?.minimizeLeftTurns && isLeft) stepCost = stepCost * 2.2 + (shortest ? 0.25 : 30 / 3600);
        if (lab?.maximizeRightTurns) {
          if (isRight) stepCost *= 0.48;
          else if (isLeft) stepCost = stepCost * 1.7 + (shortest ? 0.15 : 15 / 3600);
          else stepCost *= 1.15;
        }
        if (lab?.maximizeStopSigns) {
          if (stopNodes.has(next.to) || stopNodes.has(current.to)) stepCost *= 0.45;
          else stepCost *= 1.18;
        }
        if (lab?.maximizeStopLights) {
          if (signalNodes.has(next.to) || signalNodes.has(current.to)) stepCost *= 0.48;
          else stepCost *= 1.15;
        }
        // Inside-lane geometry is advisory only. It cannot prove a legal lane is available.
      }
      const cost = item.cost + Math.max(1e-7, stepCost);
      if (cost >= costs[next.id]) continue;
      costs[next.id] = cost; previous[next.id] = current.id; push(next.id, cost);
    }
  }
  if (found < 0) return null;
  const path: Edge[] = [];
  for (let id = found; id >= 0; id = previous[id]) { path.push(edges[id]); if (path.length > edges.length) throw new Error('Invalid route predecessor chain.'); }
  path.reverse();
  const polyline = new Float32Array((path.length + 1) * 4);
  const maneuvers: RouteManeuver[] = [];
  const terrainExclusions: [number, number][] = [];
  let km = 0, minutes = 0, unrecorded = 0, insideLaneSavedM = 0;
  const traversedStops = new Set<number>();
  const traversedSignals = new Set<number>();
  const incidentWaysOnPath = new Set<number>();
  path.forEach((edge, i) => {
    const p = nodes.get(edge.from)!;
    polyline.set([p.lat, p.lon, 0, km], i * 4);
    const edgeTags = edge.way.tags;
    if ((edgeTags.bridge && edgeTags.bridge !== 'no') || (edgeTags.tunnel && edgeTags.tunnel !== 'no') || edgeTags.route === 'ferry') {
      const last = terrainExclusions.at(-1);
      if (last && last[1] === km) last[1] += edge.km;
      else terrainExclusions.push([km, km + edge.km]);
    }
    if (stopNodes.has(edge.from)) traversedStops.add(edge.from);
    if (stopNodes.has(edge.to)) traversedStops.add(edge.to);
    if (signalNodes.has(edge.from)) traversedSignals.add(edge.from);
    if (signalNodes.has(edge.to)) traversedSignals.add(edge.to);
    if (useRealTraffic && incidentNearLocalEdge(nodes, edge, verifiedIncidents).hit) {
      incidentWaysOnPath.add(edge.way.id);
    }
    if (i > 0 && lab?.hugInsideLane && edge.way.id !== path[i - 1].way.id) {
      const prev = path[i - 1];
      const a = nodes.get(prev.from)!;
      const b = nodes.get(edge.to)!;
      const dAngle = Math.abs(((initialBearingDeg(p.lat, p.lon, b.lat, b.lon) - initialBearingDeg(a.lat, a.lon, p.lat, p.lon) + 540) % 360) - 180);
      insideLaneSavedM += insideLaneArcSavedM(dAngle, osmLaneEvidence(prev.way.tags, prev.direction, prev.way.id).turnLanes);
    }
    const incoming = i ? path[i - 1] : null;
    const changed = incoming && (edge.way.id !== incoming.way.id || edge.direction !== incoming.direction);
    const inTags = incoming?.way.tags;
    const outTags = edge.way.tags;
    const sameNamedRoad = Boolean(inTags && ((outTags.name && outTags.name === inTags.name) || (outTags.ref && outTags.ref === inTags.ref)));
    const sideRoads = Boolean(changed && adj.get(edge.from)?.some(other => other.to !== incoming.from && other.way.id !== edge.way.id && other.way.id !== incoming.way.id));
    const explicitJunction = Boolean(incoming && (edge.direction !== incoming.direction && edge.way.id === incoming.way.id || outTags.junction && outTags.junction !== inTags?.junction || freewayExits.has(edge.from)));
    // OSM ways commonly split at a change of speed limit, lane tag, or surface, not at a turn.
    // Preserve those vertices, but don't issue or count a maneuver unless there is a decision or a real road change.
    if (!i || (changed && (explicitJunction || sideRoads || !sameNamedRoad))) {
      const prev = i ? path[i - 1] : null;
      let turnType: RouteManeuver['turnType'] = 'START';
      let approachBrg: number | undefined;
      const departBrg = Math.round(initialBearingDeg(p.lat, p.lon, nodes.get(edge.to)!.lat, nodes.get(edge.to)!.lon));
      if (prev) {
        const a = nodes.get(prev.from)!;
        approachBrg = Math.round(initialBearingDeg(a.lat, a.lon, p.lat, p.lon));
        const angle = ((departBrg - approachBrg + 540) % 360) - 180;
        turnType = !sideRoads && !explicitJunction ? 'STRAIGHT' : Math.abs(angle) > 150 ? 'UTURN' : Math.abs(angle) < 25 ? 'STRAIGHT' : angle < 0 ? (angle > -55 ? 'SLIGHT_LEFT' : 'LEFT') : (angle < 55 ? 'SLIGHT_RIGHT' : 'RIGHT');
      }
      const tags = edge.way.tags;
      if (!tags.name && !tags.ref) unrecorded++;
      const label = roadLabel(tags.name, tags.ref, edge.way.id);
      const priorJunction = prev?.way.tags.junction;
      const isRoundabout = Boolean(prev && (tags.junction === 'roundabout' || tags.junction === 'circular') && tags.junction !== priorJunction);
      // Count real outgoing exits passed along this mapped OSM roundabout loop before exiting.
      let roundaboutExit: number | undefined;
      let roundaboutEndKm: number | undefined;
      let roundaboutTargetLabel: string | undefined;
      if (isRoundabout) {
        let exits = 0, loopDistance = km;
        const countedNodes = new Set<number>();
        for (let k = i; k < path.length; k++) {
          const step = path[k];
          if (step.way.tags.junction !== 'roundabout' && step.way.tags.junction !== 'circular') {
            roundaboutTargetLabel = roadLabel(step.way.tags.name, step.way.tags.ref, step.way.id);
            roundaboutEndKm = loopDistance;
            roundaboutExit = exits || undefined;
            break;
          }
          loopDistance += step.km;
          const nextOnPath = path[k + 1];
          if (!nextOnPath) break; // Arrival on the loop is not an exit.
          const outgoing = (adj.get(step.to) ?? []).filter(out =>
            out.way.tags.junction !== 'roundabout' && out.way.tags.junction !== 'circular' && legalTransition(step, out));
          // One actual traversable exit arm per loop junction, not one per way fragment or entry-only arm.
          if (outgoing.length && !countedNodes.has(step.to)) { countedNodes.add(step.to); exits++; }
        }
      }

      const isLink = /^(?:motorway|trunk)_link$/.test(tags.highway ?? '');
      const exitRef = prev && isLink ? freewayExits.get(edge.from) : undefined;
      const laneFields = prev && (sideRoads || explicitJunction) && profile !== 'TOPO_TREK' ? osmLaneEvidence(prev.way.tags, prev.direction, prev.way.id) : {};
      const suffix = edge.direction === 1 ? 'forward' : 'backward';
      const destination = tags[`destination:${suffix}`] ?? (osmMotorDirection(tags) === edge.direction ? tags.destination : undefined);
      const jcvKind: RouteManeuver['jcvKind'] = exitRef ? 'FREEWAY_EXIT' : isRoundabout ? 'ROUNDABOUT' : turnType === 'UTURN'
        ? 'UTURN' : turnType === 'STRAIGHT' || turnType === 'START' ? 'STRAIGHT' : 'URBAN_TURN';
      const ord = (n: number) => n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`;
      const instruction = !i
        ? `Depart on ${label}`
        : isRoundabout
          ? `Enter roundabout${roundaboutExit ? `, take ${ord(roundaboutExit)} exit` : ''}${roundaboutTargetLabel ? ` onto ${roundaboutTargetLabel}` : ''}`
          : turnType === 'UTURN'
            ? `Make a U-turn onto ${label}`
            : turnType === 'STRAIGHT'
              ? `Continue on ${label}`
              : `Turn ${turnType.toLowerCase().replace('_', ' ')} onto ${label}`;
      maneuvers.push({
        stepIndex: maneuvers.length,
        nodeId: edge.from,
        nodeName: roundaboutTargetLabel ?? label,
        instruction,
        turnType,
        roadName: roundaboutTargetLabel ?? label,
        roadClass: profile === 'TOPO_TREK' ? '5' : /motorway|trunk/.test(tags.highway) ? 'A' : /primary/.test(tags.highway) ? 'B' : /secondary/.test(tags.highway) ? 'C' : 'D',
        legDistanceKm: 0,
        cumulativeDistanceKm: km,
        etaMinutes: minutes,
        lat: p.lat,
        lon: p.lon,
        ele: 0,
        warnings: [],
        regionPack: 'Custom_GPX',
        jcvKind,
        roundaboutExit, roundaboutEndKm,
        shieldRef: tags.ref?.split(';')[0]?.trim(),
        exitRef,
        signboardDest: destination,
        signSource: destination ? 'OSM_DESTINATION' : exitRef ? 'OSM_EXIT' : 'NONE',
        junctionGeometry: prev && (sideRoads || explicitJunction) && edge.from > 0 ? 'OSM_NODE' : undefined,
        ...laneFields,
        isJunctionRamp: isLink,
        speedLimitKmh: postedSpeedKmh(tags[`maxspeed:${suffix}`] ?? tags.maxspeed) ?? undefined,
        approachBearingDeg: approachBrg,
        departBearingDeg: departBrg,
      });
    }
    km += edge.km; minutes += edge.km / edge.speed * 60;
  });
  polyline.set([goal.point.lat, goal.point.lon, 0, km], path.length * 4);
  maneuvers.push({ ...maneuvers[0], stepIndex: maneuvers.length, nodeId: goalId, nodeName: to.label, instruction: `Arrive at road access for ${to.label}`, turnType: 'ARRIVE', roadName: to.label, jcvKind: 'STRAIGHT', lanes: undefined, lanesTotal: undefined, turnLanes: undefined, laneEvidence: undefined, cumulativeDistanceKm: km, etaMinutes: minutes, lat: goal.point.lat, lon: goal.point.lon });
  maneuvers.forEach((m, i) => { m.legDistanceKm = (maneuvers[i + 1]?.cumulativeDistanceKm ?? km) - m.cumulativeDistanceKm; });
  const rightTurns = maneuvers.filter(m => m.turnType === 'RIGHT' || m.turnType === 'SLIGHT_RIGHT').length;
  const leftTurns = maneuvers.filter(m => m.turnType === 'LEFT' || m.turnType === 'SLIGHT_LEFT').length;
  let avoidedTrafficCount = 0;
  if (useRealTraffic) {
    for (const wid of avoidedTrafficWays) {
      if (!incidentWaysOnPath.has(wid)) avoidedTrafficCount++;
    }
  }
  const loadedCount = verifiedIncidents.length;
  return {
    originId: 0, destinationId: 0, profile, objective: opts.objective ?? 'FASTEST', avoid: { ...DEFAULT_AVOID_OPTIONS, ...opts.avoid }, kind: 'GRAPH', destLabel: to.label, destLat: goal.point.lat, destLon: goal.point.lon,
    totalDistanceKm: km, totalDurationMin: minutes, totalAscentM: 0, totalDescentM: 0, computeTimeMs: performance.now() - t0, ramUsedBytes: polyline.byteLength + costs.byteLength + previous.byteLength, crossedRegions: [], polyline, pointCount: path.length + 1, maneuvers, terrainExclusions, upAhead: [],
    analytics: {
      rightTurns,
      leftTurns,
      controlsSurveyed: tiles.every(tile => Array.isArray(tile.stopNodes) && Array.isArray(tile.signalNodes)),
      stopSigns: traversedStops.size,
      stopLights: traversedSignals.size,
      trafficSegmentsAvoided: avoidedTrafficCount,
      trafficMinutesSaved: 0,
      insideLaneSavedM: Math.round(insideLaneSavedM * 10) / 10,
      trafficNotice:
        loadedCount === 0
          ? 'No current DOT road incidents loaded; weather/cached alerts do not trigger traffic avoidance.'
          : `${loadedCount} current DOT incident(s) checked within 250 m. Delay savings are not measured; nearby parallel roads may be affected.`,
    },
    diagnostics: {
      algorithm: 'OSM_TILE_ASTAR',
      statesExpanded: expanded,
      roadFollowPct: 100,
      offRoadConnectorKm: 0,
      isOnlineFetched: false,
      sourceLabel: hasLabBias ? "On-device OSM road graph (JJ's Lab sculpted)" : 'On-device OSM road graph (downloaded area only)',
      startSnapM: start.km * 1000,
      endSnapM: goal.km * 1000,
      unrecordedNames: unrecorded,
      dataTimestamp: Math.min(...tiles.map(tile => tile.downloadedAt ?? 0)) || undefined,
      warnings: [
        'Route follows mapped OSM connections inside available packs. Access, temporary closures and lane markings may have changed.',
        ...(opts.avoid?.avoidTraffic && loadedCount === 0 ? ['No live traffic incidents loaded — avoiding nothing.'] : []),
      ],
    },
  };
}

export async function loadLocalRoadRoute(from: RoutePoint, to: RoutePoint & { label: string }, profile: RouteProfile, opts: RoadRouteOptions & { liveTraffic?: TrafficIncident[] }, signal?: AbortSignal): Promise<ComputedRoute | null> {
  if (!validCoordinate(from) || !validCoordinate(to)) return null;
  type Candidate = { id: string; bbox: RoadBBox; bytes: number; load: () => Promise<RoadTile | null> };
  const diagonal = Math.hypot(from.lat - to.lat, from.lon - to.lon);
  // Distant places use the server or the overview network; don't decode a continent's worth of tiles.
  if (diagonal > 1.6) return null;
  const margin = Math.min(0.08, Math.max(0.02, diagonal / 3));
  const box: RoadBBox = [Math.min(from.lon, to.lon) - margin, Math.min(from.lat, to.lat) - margin, Math.max(from.lon, to.lon) + margin, Math.max(from.lat, to.lat) + margin];
  const baked: Candidate[] = ROAD_PACKS.filter(p => roadPackIntersects(p.bbox, box)).map(p => ({ id: p.id, bbox: p.bbox, bytes: p.roads.rawBytes, load: () => loadBundledRoadTile(p, signal) }));
  const records = await listRoutingRecords('roads').catch(() => []);
  const saved: Candidate[] = records.filter(r => r.bbox && roadPackIntersects(r.bbox, box)).map(r => ({
    id: r.key, bbox: r.bbox!, bytes: r.bytes,
    load: async () => {
      const record = await getRoutingRecord<RoadTile>(r.key);
      return isVerifiedRoadTile(record, r.key, r.bbox!) ? (record!.data.coverage ? record!.data : { ...record!.data, coverage: r.bbox! }) : null;
    },
  }));
  // Separate snapshot groups avoid mixing contradictory restrictions; the combined pass only succeeds
  // when shared IDs/coordinates agree. Try a component joining both endpoints, not unrelated cached areas.
  let conflict: unknown;
  for (const candidates of [saved, baked, [...saved, ...baked]]) {
    if (!candidates.length) continue;
    checkAbort(signal);
    for (const group of boundedPackCorridors(candidates, from, to)) {
      try {
        const tiles: RoadTile[] = [];
        for (const entry of group) { checkAbort(signal); const tile = await entry.load(); if (tile) tiles.push(tile); }
        if (!tiles.length) continue;
        const biased = routeRoadTiles(tiles, from, to, profile, opts, signal);
        const { lab } = opts;
        if (!biased || !lab || !(lab.maximizeRightTurns || lab.minimizeLeftTurns || lab.maximizeStopSigns || lab.maximizeStopLights)) {
          if (biased) return biased;
          continue;
        }
        const baseline = routeRoadTiles(tiles, from, to, profile, { ...opts, lab: { ...lab, maximizeRightTurns: false, minimizeLeftTurns: false, maximizeStopSigns: false, maximizeStopLights: false } }, signal);
        const r = biased.analytics!, b = baseline?.analytics;
        // Accept sculpted route only when it never worsens ANY requested Lab metric and stays within a bounded detour (<= 1.35x distance / <= 1.4x ETA).
        const regressedMetric = Boolean(
          b && (
            (lab.maximizeRightTurns && r.rightTurns < b.rightTurns) ||
            (lab.minimizeLeftTurns && r.leftTurns > b.leftTurns) ||
            (lab.maximizeStopSigns && r.stopSigns < b.stopSigns) ||
            (lab.maximizeStopLights && r.stopLights < b.stopLights)
          )
        );
        const excessiveDetour = Boolean(
          baseline && (
            biased.totalDistanceKm > baseline.totalDistanceKm * 1.35 + 0.25 ||
            biased.totalDurationMin > baseline.totalDurationMin * 1.4 + 1.5
          )
        );
        if (regressedMetric || excessiveDetour) return baseline;
        return biased;
      } catch (error) { checkAbort(signal); conflict = error; }
    }
  }
  if (conflict) throw conflict;
  return null;
}
