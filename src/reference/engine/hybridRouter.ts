/**
 * Hybrid street ⇄ highway offline router (algorithm id `HYBRID_STREET_HWY`).
 *
 * Problem it solves: the continent-wide signed-road network (naRoadGraph, Natural Earth 10m) snaps each endpoint
 * to the nearest Interstate / US / state route and *discloses* the access gap ("reach it 1.8 km from your start —
 * local streets are not in the offline network"). When the endpoint lies inside one of the bundled city
 * main-street sectors (259k real OSM arterial ways, 134 metros) that gap is in fact routable: this module routes
 * the access legs on the real city streets, hands off to the signed network at a real street junction that lies
 * on the Natural Earth centreline (approximate, not a verified road connection), and stitches the legs into one continuous ComputedRoute with
 * cumulative distance, ETA, maneuver indices and lane / junction-view attributes derived from the merged geometry.
 *
 * Honesty rules:
 *  - A handoff is accepted only at a real OSM junction within HYBRID_HANDOFF_MAX_M of the NA centreline. Natural
 *    Earth centrelines are generalized (≈ 50–150 m positional tolerance), so the ≤ 150 m link between the junction
 *    and its projection onto the centreline is the *same physical road* drawn at two generalization levels; the link
 *    length is reported in diagnostics (`offRoadConnectorKm`) and in the warnings — never hidden.
 *  - If no handoff exists the plain NA route (with its disclosed gap) is returned unchanged.
 *  - The street leg must not be a detour: it is rejected if longer than 3× the straight-line distance + 1.5 km.
 */
import type { ComputedRoute, RouteManeuver, RouteProfile, VehicleFuelConfig, TrafficIncident } from '../types/navigation';
import type { RoadRouteOptions, RoutePoint } from './routingSupport';
import { computeNaRoadRoute, type NaRouteFailure, type NaRouteSuccess } from './naRoadGraph';
import {
  computeSectorStreetRoute,
  findSectorContaining,
  prefetchCitySectorsAround,
  findSectorJunctionsNearPolyline,
  nearestSectorJunctionM,
  type DecodedAdvOsmSector,
  type SectorHandoffCandidate,
} from './advosmSectorEngine';
import { haversineKm } from './continentalRouter';
import { DEFAULT_VEHICLE } from './cruiseSupport';
import { HYBRID_LINK_MAX_KM, routeDistanceIndex } from './routingSupport';
import { ROAD_PACKS, inRoadBox, loadBundledRoadTile } from './bundledRoadPacks';
import { routeRoadTiles, type RoadTile } from './roadNetwork';

/** Max distance between an OSM street junction and the generalized NA centreline to count as the same road. */
export const HYBRID_HANDOFF_MAX_M = 150;
/** Endpoints closer than this to the signed road do not need a street leg. */
export const HYBRID_MIN_ACCESS_KM = 0.08;
const MAX_HANDOFF_ATTEMPTS = 6;
const MIN_CANDIDATE_SPACING_M = 250;
const CONNECTOR_KMH = 25;

export interface HybridLegInfo {
  sectorId: string;
  sectorName: string;
  streetKm: number;
  handoffRoad: string;
  /** metres between the OSM junction and the NA centreline at the handoff */
  handoffLinkM: number;
}

/** Why an access leg was *not* stitched on one side — surfaced in diagnostics so the gap is never silent. */
export type HybridSkipReason =
  | 'ENDPOINT_ON_ROAD'            // endpoint already within HYBRID_MIN_ACCESS_KM of the signed road
  | 'NO_SECTOR'                   // no bundled street sector covers the endpoint
  | 'ENDPOINT_FAR_FROM_STREET'    // endpoint > 100 m from any routable arterial junction of the sector
  | 'NO_JUNCTION_NEAR_CENTRELINE' // the sector has no junction within HYBRID_HANDOFF_MAX_M of the NA centreline slice
  | 'NO_STREET_PATH';             // street A* found no non-detour path to any handoff junction

export interface HybridRouteResult {
  ok: true;
  route: ComputedRoute;
  originLeg?: HybridLegInfo;
  destLeg?: HybridLegInfo;
  /** true when at least one access leg was replaced by real city streets */
  stitched: boolean;
  skipped: { origin?: HybridSkipReason; dest?: HybridSkipReason };
}

export type HybridRouteOutcome = HybridRouteResult | NaRouteFailure;

interface Piece {
  /** polyline source; when absent, `point` is a single explicit vertex (handoff projection) */
  route?: ComputedRoute;
  startIdx: number;
  endIdx: number;
  point?: { lat: number; lon: number; ele: number };
  /** the hop from the previous vertex into this piece is a junction⇄centreline link (counted as connector) */
  linkBefore?: boolean;
  maneuvers: RouteManeuver[];
  durationMin: number;
}

const pLat = (r: ComputedRoute, i: number) => r.polyline[i * 4];
const pLon = (r: ComputedRoute, i: number) => r.polyline[i * 4 + 1];
const pEle = (r: ComputedRoute, i: number) => r.polyline[i * 4 + 2];
const pCum = (r: ComputedRoute, i: number) => r.polyline[i * 4 + 3];

function insideBbox(sec: DecodedAdvOsmSector, lat: number, lon: number, pad = 0.004): boolean {
  const [a, b, c, d] = sec.bbox;
  return lat >= a - pad && lat <= c + pad && lon >= b - pad && lon <= d + pad;
}

/** Index range of the NA polyline that lies inside the sector, contiguous from the start or the end. */
function sectorSlice(na: ComputedRoute, sec: DecodedAdvOsmSector, fromStart: boolean): [number, number] | null {
  const n = na.pointCount;
  if (fromStart) {
    let k = -1;
    for (let i = 0; i < n; i++) { if (insideBbox(sec, pLat(na, i), pLon(na, i))) k = i; else if (k >= 0) break; }
    if (k < 0) return null;
    return [0, Math.min(n - 1, k + 1)]; // include the first segment leaving the bbox
  }
  let k = -1;
  for (let i = n - 1; i >= 0; i--) { if (insideBbox(sec, pLat(na, i), pLon(na, i))) k = i; else if (k >= 0) break; }
  if (k < 0) return null;
  return [Math.max(0, k - 1), n - 1];
}

function etaAt(r: ComputedRoute, idx: number): number {
  return (pCum(r, idx) / Math.max(1e-6, r.totalDistanceKm)) * r.totalDurationMin;
}

interface LegHit { leg: ComputedRoute; cand: SectorHandoffCandidate }
type LegOutcome = LegHit | HybridSkipReason;

function tryStreetLeg(
  sec: DecodedAdvOsmSector,
  na: ComputedRoute,
  endpoint: RoutePoint & { label: string },
  isOrigin: boolean,
  profile: RouteProfile,
  opts: RoadRouteOptions,
  vehicle: VehicleFuelConfig,
  liveTraffic?: TrafficIncident[]
): LegOutcome {
  if (nearestSectorJunctionM(sec, endpoint.lat, endpoint.lon, profile) > 100) return 'ENDPOINT_FAR_FROM_STREET';
  const slice = sectorSlice(na, sec, isOrigin);
  if (!slice) return 'NO_JUNCTION_NEAR_CENTRELINE';
  const all = findSectorJunctionsNearPolyline(sec, na.polyline, 4, slice[0], slice[1], HYBRID_HANDOFF_MAX_M, profile);
  if (all.length === 0) return 'NO_JUNCTION_NEAR_CENTRELINE';
  // Deepest into the city first: origin side wants the handoff furthest along the route, destination side the earliest.
  all.sort((x, y) => (isOrigin ? y.alongM - x.alongM : x.alongM - y.alongM) || x.distM - y.distM);
  const picked: SectorHandoffCandidate[] = [];
  for (const c of all) {
    if (picked.length >= MAX_HANDOFF_ATTEMPTS) break;
    if (picked.some((p) => Math.abs(p.alongM - c.alongM) < MIN_CANDIDATE_SPACING_M)) continue;
    picked.push(c);
  }
  for (const cand of picked) {
    const straight = haversineKm(endpoint.lat, endpoint.lon, cand.lat, cand.lon);
    if (straight < HYBRID_MIN_ACCESS_KM) continue;
    const h = { lat: cand.lat, lon: cand.lon };
    const street = isOrigin
      ? computeSectorStreetRoute(sec, endpoint, { ...h, label: 'Handoff' }, profile, opts.lab, { objective: opts.objective, avoid: opts.avoid, vehicle, liveTraffic })
      : computeSectorStreetRoute(sec, h, endpoint, profile, opts.lab, { objective: opts.objective, avoid: opts.avoid, vehicle, liveTraffic });
    if (!street || street.pointCount < 2) continue;
    const snapM = isOrigin ? street.diagnostics?.endSnapM ?? Infinity : street.diagnostics?.startSnapM ?? Infinity;
    if (snapM > 30) continue; // must end exactly at the junction we asked for
    if (street.totalDistanceKm > straight * 3 + 1.5) continue; // not a detour
    return { leg: street, cand };
  }
  return 'NO_STREET_PATH';
}

function stitch(pieces: Piece[], base: ComputedRoute, destLabel: string): { route: ComputedRoute; connectorKm: number } {
  let total = 0;
  for (const p of pieces) total += p.point ? 1 : p.endIdx - p.startIdx + 1;
  const poly = new Float32Array(total * 4);
  let n = 0, cum = 0, lastLat = NaN, lastLon = NaN, connectorKm = 0;
  const vertexMaps: Array<Int32Array | null> = [];
  const push = (lat: number, lon: number, ele: number, isConnector: boolean) => {
    if (n > 0) {
      const d = haversineKm(lastLat, lastLon, lat, lon);
      if (lat === lastLat && lon === lastLon) return false; // only exact duplicate vertices; retain every mapped bend
      cum += d;
      if (isConnector) connectorKm += d;
    }
    poly[n * 4] = lat; poly[n * 4 + 1] = lon; poly[n * 4 + 2] = ele; poly[n * 4 + 3] = cum;
    lastLat = lat; lastLon = lon; n++;
    return true;
  };
  pieces.forEach((p) => {
    if (p.point) { push(p.point.lat, p.point.lon, p.point.ele, Boolean(p.linkBefore)); vertexMaps.push(null); return; }
    const r = p.route!;
    const indices = new Int32Array(p.endIdx - p.startIdx + 1);
    for (let i = p.startIdx; i <= p.endIdx; i++) {
      push(pLat(r, i), pLon(r, i), pEle(r, i), i === p.startIdx && Boolean(p.linkBefore));
      indices[i - p.startIdx] = n - 1;
    }
    vertexMaps.push(indices);
  });
  const polyline = n === total ? poly : poly.slice(0, n * 4);
  const totalDistanceKm = polyline[(n - 1) * 4 + 3];

  // Maneuvers: re-index into merged polyline; distance from merged geometry; ETA linear within each piece.
  const maneuvers: RouteManeuver[] = [];
  let durationBefore = 0;
  pieces.forEach((p, pi) => {
    if (p.point) { durationBefore += p.durationMin; return; }
    const r = p.route!;
    const legKm = Math.max(1e-6, pCum(r, p.endIdx) - pCum(r, p.startIdx));
    const indices = vertexMaps[pi]!;
    for (const m of p.maneuvers) {
      // Source maneuvers use ordinals, not polyline vertex indexes. Find the matching source distance.
      const target = Math.max(pCum(r,p.startIdx), Math.min(pCum(r,p.endIdx),m.cumulativeDistanceKm));
      let sourceIndex = Math.max(p.startIdx,Math.min(p.endIdx,routeDistanceIndex(r.polyline,r.pointCount,target)));
      if (sourceIndex > p.startIdx && Math.abs(pCum(r,sourceIndex-1)-target) < Math.abs(pCum(r,sourceIndex)-target)) sourceIndex--;
      const stepIndex = indices[sourceIndex - p.startIdx];
      const frac = Math.max(0, Math.min(1, (target - pCum(r,p.startIdx)) / legKm));
      maneuvers.push({
        ...m,
        stepIndex,
        lat: polyline[stepIndex * 4],
        lon: polyline[stepIndex * 4 + 1],
        cumulativeDistanceKm: polyline[stepIndex * 4 + 3],
        roundaboutEndKm: m.roundaboutEndKm === undefined ? undefined : polyline[indices[Math.max(0,Math.min(indices.length-1,routeDistanceIndex(r.polyline,r.pointCount,m.roundaboutEndKm)-p.startIdx))]*4+3],
        etaMinutes: durationBefore + frac * p.durationMin,
      });
    }
    durationBefore += p.durationMin;
  });
  for (let i = 0; i < maneuvers.length - 1; i++) maneuvers[i].legDistanceKm = Math.max(0, maneuvers[i + 1].cumulativeDistanceKm - maneuvers[i].cumulativeDistanceKm);
  const last = maneuvers[maneuvers.length - 1];
  last.stepIndex = n - 1; last.cumulativeDistanceKm = totalDistanceKm; last.etaMinutes = durationBefore; last.legDistanceKm = 0;
  last.lat = polyline[(n - 1) * 4]; last.lon = polyline[(n - 1) * 4 + 1];

  let ascent = 0, descent = 0;
  for (let i = 1; i < n; i++) { const d = polyline[i * 4 + 2] - polyline[(i - 1) * 4 + 2]; if (Number.isFinite(d)) { if (d > 0) ascent += d; else descent -= d; } }

  const route: ComputedRoute = {
    ...base,
    kind: 'GRAPH',
    destLabel,
    totalDistanceKm,
    totalDurationMin: durationBefore,
    totalAscentM: Math.round(ascent),
    totalDescentM: Math.round(descent),
    polyline,
    pointCount: n,
    maneuvers,
    upAhead: [],
    terrain: undefined, // dense DEM profile is re-fetched for the stitched geometry by the preparation gate
    ramUsedBytes: pieces.reduce((s, p) => s + (p.route?.ramUsedBytes ?? 0), 0) + polyline.byteLength,
  };
  return { route, connectorKm };
}

async function loadPacksNear(lat: number, lon: number, signal?: AbortSignal): Promise<RoadTile[]> {
  const tiles: RoadTile[] = [];
  for (const pack of ROAD_PACKS) {
    const clat = Math.min(pack.bbox[3], Math.max(pack.bbox[1], lat));
    const clon = Math.min(pack.bbox[2], Math.max(pack.bbox[0], lon));
    if (haversineKm(lat, lon, clat, clon) > 0.12) continue;
    const tile = await loadBundledRoadTile(pack, signal);
    if (tile) tiles.push(tile);
  }
  return tiles;
}

function packHandoffCandidates(tiles: RoadTile[], na: ComputedRoute, slice: [number, number], isOrigin: boolean): Array<{ lat: number; lon: number; distM: number; segIdx: number; projLat: number; projLon: number }> {
  const nodes = new Map<number, [number, number]>();
  for (const tile of tiles) for (const [id, lat, lon] of tile.nodes) nodes.set(id, [lat, lon]);
  const junctions = new Map<number, [number, number]>();
  for (const tile of tiles) for (const way of tile.ways) {
    const ends = [way.nodes[0], way.nodes[way.nodes.length - 1]];
    for (const id of ends) {
      const c = nodes.get(id);
      if (c) junctions.set(id, c);
    }
  }
  const hits: Array<{ lat: number; lon: number; distM: number; segIdx: number; projLat: number; projLon: number; alongM: number }> = [];
  for (const [lat, lon] of junctions.values()) {
    let best = Infinity, bestI = slice[0];
    for (let i = slice[0]; i <= slice[1]; i++) {
      const d = haversineKm(lat, lon, pLat(na, i), pLon(na, i));
      if (d < best) { best = d; bestI = i; }
    }
    if (best * 1000 > HYBRID_HANDOFF_MAX_M) continue;
    hits.push({ lat, lon, distM: best * 1000, segIdx: bestI, projLat: pLat(na, bestI), projLon: pLon(na, bestI), alongM: pCum(na, bestI) * 1000 });
  }
  hits.sort((a, b) => (isOrigin ? b.alongM - a.alongM : a.alongM - b.alongM) || a.distM - b.distM);
  const picked: typeof hits = [];
  for (const hit of hits) {
    if (picked.length >= MAX_HANDOFF_ATTEMPTS) break;
    if (picked.some(p => Math.abs(p.alongM - hit.alongM) < MIN_CANDIDATE_SPACING_M)) continue;
    picked.push(hit);
  }
  return picked;
}

async function tryPackStreetLeg(
  na: ComputedRoute,
  endpoint: RoutePoint & { label: string },
  isOrigin: boolean,
  profile: RouteProfile,
  opts: RoadRouteOptions,
  liveTraffic?: TrafficIncident[],
  signal?: AbortSignal
): Promise<LegOutcome> {
  const tiles = await loadPacksNear(endpoint.lat, endpoint.lon, signal);
  if (!tiles.length) return 'NO_SECTOR';
  const slice = sectorSlice(na, { bbox: [
    Math.min(...tiles.map(t => t.coverage![1])),
    Math.min(...tiles.map(t => t.coverage![0])),
    Math.max(...tiles.map(t => t.coverage![3])),
    Math.max(...tiles.map(t => t.coverage![2])),
  ] } as DecodedAdvOsmSector, isOrigin);
  if (!slice) return 'NO_JUNCTION_NEAR_CENTRELINE';
  const candidates = packHandoffCandidates(tiles, na, slice, isOrigin);
  if (!candidates.length) return 'NO_JUNCTION_NEAR_CENTRELINE';
  for (const cand of candidates) {
    const straight = haversineKm(endpoint.lat, endpoint.lon, cand.lat, cand.lon);
    if (straight < HYBRID_MIN_ACCESS_KM) continue;
    const h = { lat: cand.lat, lon: cand.lon, label: 'Handoff' };
    const street = isOrigin
      ? routeRoadTiles(tiles, endpoint, h, profile, { ...opts, liveTraffic }, signal)
      : routeRoadTiles(tiles, h, endpoint, profile, { ...opts, liveTraffic }, signal);
    if (!street || street.pointCount < 2) continue;
    const snapM = isOrigin ? street.diagnostics?.endSnapM ?? Infinity : street.diagnostics?.startSnapM ?? Infinity;
    if (snapM > 30) continue;
    if (street.totalDistanceKm > straight * 3 + 1.5) continue;
    return { leg: street, cand: { lat: cand.lat, lon: cand.lon, distM: cand.distM, alongM: pCum(na, cand.segIdx) * 1000, segIdx: cand.segIdx, t: 0, projLat: cand.projLat, projLon: cand.projLon, degree: 2 } };
  }
  return 'NO_STREET_PATH';
}

export function skipText(r?: HybridSkipReason): string {
  switch (r) {
    case 'ENDPOINT_ON_ROAD': return 'endpoint is already on the signed road';
    case 'NO_SECTOR': return 'no bundled street sector covers this point';
    case 'ENDPOINT_FAR_FROM_STREET': return 'endpoint is more than 100 m from any bundled arterial junction';
    case 'NO_JUNCTION_NEAR_CENTRELINE': return 'no bundled street junction lies on this signed road inside the sector';
    case 'NO_STREET_PATH': return 'no non-detour street path reaches the signed road';
    default: return 'no bundled street data';
  }
}

/**
 * Offline A→B anywhere in North America: city streets at either end when a bundled sector covers the endpoint,
 * the signed continental network in between. Falls back to the plain NA route when no honest handoff exists.
 */
export function computeHybridOfflineRoute(
  from: RoutePoint & { headingDeg?: number },
  to: RoutePoint & { label: string },
  profile: RouteProfile,
  opts: RoadRouteOptions,
  maxSnapKm: number,
  vehicle: VehicleFuelConfig = DEFAULT_VEHICLE,
  liveTraffic?: TrafficIncident[]
): HybridRouteOutcome {
  const t0 = performance.now();
  const na = computeNaRoadRoute({
    from: { lat: from.lat, lon: from.lon, headingDeg: from.headingDeg },
    to: { lat: to.lat, lon: to.lon, label: to.label },
    profile,
    options: { objective: opts.objective, avoid: opts.avoid, maxSnapKm, lab: opts.lab },
  });
  if (!na.ok) return na;
  const naOk: NaRouteSuccess = na;
  const naRoute = naOk.route;

  const skipped: HybridRouteResult['skipped'] = {};
  const originSec = naOk.originSnap.distKm >= HYBRID_MIN_ACCESS_KM ? findSectorContaining(from.lat, from.lon, 0.002) : null;
  const destSec = naOk.destSnap.distKm >= HYBRID_MIN_ACCESS_KM ? findSectorContaining(to.lat, to.lon, 0.002) : null;
  if (!originSec) skipped.origin = naOk.originSnap.distKm < HYBRID_MIN_ACCESS_KM ? 'ENDPOINT_ON_ROAD' : 'NO_SECTOR';
  if (!destSec) skipped.dest = naOk.destSnap.distKm < HYBRID_MIN_ACCESS_KM ? 'ENDPOINT_ON_ROAD' : 'NO_SECTOR';
  if (!originSec && !destSec) return { ok: true, route: naRoute, stitched: false, skipped };

  const oOut = originSec ? tryStreetLeg(originSec, naRoute, { ...from, label: 'Origin' }, true, profile, opts, vehicle, liveTraffic) : null;
  const dOut = destSec ? tryStreetLeg(destSec, naRoute, to, false, profile, opts, vehicle, liveTraffic) : null;
  const originLeg: LegHit | null = oOut && typeof oOut !== 'string' ? oOut : null;
  const destLeg: LegHit | null = dOut && typeof dOut !== 'string' ? dOut : null;
  if (typeof oOut === 'string') skipped.origin = oOut;
  if (typeof dOut === 'string') skipped.dest = dOut;
  return assembleHybrid(naOk, originLeg, destLeg, skipped, originSec?.name, destSec?.name, to.label, t0);
}



function assembleHybrid(
  naOk: NaRouteSuccess,
  originLeg: LegHit | null,
  destLeg: LegHit | null,
  skipped: HybridRouteResult['skipped'],
  originName: string | undefined,
  destName: string | undefined,
  toLabel: string,
  t0: number
): HybridRouteResult {
  const naRoute = naOk.route;
  if (!originLeg && !destLeg) return { ok: true, route: naRoute, stitched: false, skipped };
  const naStart = originLeg ? originLeg.cand.segIdx + 1 : 0;
  const naEnd = destLeg ? destLeg.cand.segIdx : naRoute.pointCount - 1;
  if (naEnd < naStart) return { ok: true, route: naRoute, stitched: false, skipped };
  const naManeuvers = naRoute.maneuvers.filter((m) => m.cumulativeDistanceKm >= pCum(naRoute,naStart) && m.cumulativeDistanceKm <= pCum(naRoute,naEnd) && m.turnType !== 'START' && m.turnType !== 'ARRIVE');
  const naFirstRoad = ([...naRoute.maneuvers].reverse().find((m) => m.cumulativeDistanceKm <= pCum(naRoute,naStart)) ?? naRoute.maneuvers[0]).roadName;
  const naLastRoad = ([...naRoute.maneuvers].reverse().find((m) => m.cumulativeDistanceKm <= pCum(naRoute,naEnd)) ?? naRoute.maneuvers[0]).roadName;
  const naDuration = Math.max(0, etaAt(naRoute, naEnd) - etaAt(naRoute, naStart));
  const naEleAt = (i: number) => pEle(naRoute, Math.max(0, Math.min(naRoute.pointCount - 1, i)));
  const pieces: Piece[] = [];
  if (originLeg) {
    const street = originLeg.leg;
    const ms = street.maneuvers.filter((m) => m.turnType !== 'ARRIVE');
    const arrive = street.maneuvers[street.maneuvers.length - 1];
    ms.push({ ...arrive, turnType: 'STRAIGHT', jcvKind: 'URBAN_TURN', instruction: `Continue onto ${naFirstRoad}`, roadName: naFirstRoad, nodeName: naFirstRoad, shieldRef: naRoute.maneuvers[0]?.shieldRef, signboardDest: undefined, signSource: 'NONE', junctionGeometry: undefined, lanes: undefined, lanesTotal: undefined, turnLanes: undefined, destinationLanes: undefined, laneEvidence: undefined });
    pieces.push({ route: street, startIdx: 0, endIdx: street.pointCount - 1, maneuvers: ms, durationMin: street.totalDurationMin });
    pieces.push({ point: { lat: originLeg.cand.projLat, lon: originLeg.cand.projLon, ele: naEleAt(naStart) }, linkBefore: true, startIdx: 0, endIdx: 0, maneuvers: [], durationMin: (originLeg.cand.distM / 1000 / CONNECTOR_KMH) * 60 });
  }
  const naLegManeuvers: RouteManeuver[] = [];
  if (!originLeg) naLegManeuvers.push(naRoute.maneuvers[0]);
  naLegManeuvers.push(...naManeuvers);
  if (!destLeg) naLegManeuvers.push(naRoute.maneuvers[naRoute.maneuvers.length - 1]);
  if (naEnd >= naStart) pieces.push({ route: naRoute, startIdx: naStart, endIdx: naEnd, maneuvers: naLegManeuvers, durationMin: naDuration });
  if (destLeg) {
    pieces.push({ point: { lat: destLeg.cand.projLat, lon: destLeg.cand.projLon, ele: naEleAt(naEnd) }, startIdx: 0, endIdx: 0, maneuvers: [], durationMin: (destLeg.cand.distM / 1000 / CONNECTOR_KMH) * 60 });
    const street = destLeg.leg;
    const ms = street.maneuvers.slice();
    if (ms[0]?.turnType === 'START') ms[0] = { ...ms[0], turnType: 'STRAIGHT', instruction: `Leave ${naLastRoad} onto ${ms[0].roadName}`, jcvKind: 'URBAN_TURN' };
    pieces.push({ route: street, linkBefore: true, startIdx: 0, endIdx: street.pointCount - 1, maneuvers: ms, durationMin: street.totalDurationMin });
  }
  const { route, connectorKm } = stitch(pieces, naRoute, toLabel);
  if (connectorKm > HYBRID_LINK_MAX_KM) return { ok: true, route: naRoute, stitched: false, skipped };
  const streetKm = (originLeg?.leg.totalDistanceKm ?? 0) + (destLeg?.leg.totalDistanceKm ?? 0);
  const warnings = (naRoute.diagnostics?.warnings ?? []).filter((w) => !/access leg is not drawn/.test(w));
  const linkNote = (m: number) => `${Math.round(m)} m link between the OSM junction and the generalized Natural Earth centreline (approximate, not a verified road connection)`;
  if (originLeg) warnings.push(`Origin leg: ${originLeg.leg.totalDistanceKm.toFixed(2)} km on real OpenStreetMap streets${originName ? ` (${originName})` : ''}; joins ${naFirstRoad} via a ${linkNote(originLeg.cand.distM)}.`);
  else if (naOk.originSnap.distKm > 0.1) warnings.push(`Origin is ${(naOk.originSnap.distKm * 1000).toFixed(0)} m from ${naOk.originSnap.name}; that access leg is not drawn (${skipText(skipped.origin)}).`);
  if (destLeg) warnings.push(`Destination leg: ${destLeg.leg.totalDistanceKm.toFixed(2)} km on real OpenStreetMap streets${destName ? ` (${destName})` : ''}; leaves ${naLastRoad} via a ${linkNote(destLeg.cand.distM)}.`);
  else if (naOk.destSnap.distKm > 0.1) warnings.push(`Destination is ${(naOk.destSnap.distKm * 1000).toFixed(0)} m from ${naOk.destSnap.name}; that access leg is not drawn (${skipText(skipped.dest)}).`);
  warnings.push('Street-level access is limited to bundled OSM packs and arterial sectors. This is not a complete North America street graph.');
  route.diagnostics = {
    ...naRoute.diagnostics!,
    algorithm: 'HYBRID_STREET_HWY',
    guidanceLevel: 'HIGHWAY',
    statesExpanded: (naRoute.diagnostics?.statesExpanded ?? 0) + (originLeg?.leg.diagnostics?.statesExpanded ?? 0) + (destLeg?.leg.diagnostics?.statesExpanded ?? 0),
    sourceLabel: `OSM streets (${[originName, destName].filter(Boolean).join(' / ') || 'bundled'}) + Natural Earth 10m signed roads — offline`,
    startSnapM: originLeg ? originLeg.leg.diagnostics?.startSnapM ?? 0 : naRoute.diagnostics?.startSnapM,
    endSnapM: destLeg ? destLeg.leg.diagnostics?.endSnapM ?? 0 : naRoute.diagnostics?.endSnapM,
    roadFollowPct: Math.round((1000 * (route.totalDistanceKm - connectorKm)) / Math.max(1e-6, route.totalDistanceKm)) / 10,
    offRoadConnectorKm: Math.round(connectorKm * 1000) / 1000,
    warnings,
  };
  route.computeTimeMs = performance.now() - t0;
  (route as ComputedRoute & { hybridStats?: Record<string, number> }).hybridStats = { streetKm, highwayKm: route.totalDistanceKm - streetKm - connectorKm, linkKm: connectorKm, handoffs: (originLeg ? 1 : 0) + (destLeg ? 1 : 0) };
  const info = (hit: LegHit | null, name: string | undefined, road: string): HybridLegInfo | undefined =>
    hit ? { sectorId: name ?? 'osm-pack', sectorName: name ?? 'Detailed OSM pack', streetKm: hit.leg.totalDistanceKm, handoffRoad: road, handoffLinkM: Math.round(hit.cand.distM) } : undefined;
  return { ok: true, route, stitched: true, skipped, originLeg: info(originLeg, originName, naFirstRoad), destLeg: info(destLeg, destName, naLastRoad) };
}


/** Async hybrid: after the synchronous arterial-sector pass, fill remaining access gaps from detailed OSM packs. */
export async function computeHybridOfflineRouteAsync(
  from: RoutePoint & { headingDeg?: number },
  to: RoutePoint & { label: string },
  profile: RouteProfile,
  opts: RoadRouteOptions,
  maxSnapKm: number,
  vehicle: VehicleFuelConfig = DEFAULT_VEHICLE,
  liveTraffic?: TrafficIncident[],
  signal?: AbortSignal
): Promise<HybridRouteOutcome> {
  const t0 = performance.now();
  const na = computeNaRoadRoute({
    from: { lat: from.lat, lon: from.lon, headingDeg: from.headingDeg },
    to: { lat: to.lat, lon: to.lon, label: to.label },
    profile,
    options: { objective: opts.objective, avoid: opts.avoid, maxSnapKm, lab: opts.lab },
  });
  if (!na.ok) return na;
  // City chunks are lazy: make the endpoint sectors resident before the synchronous snap below.
  await prefetchCitySectorsAround([from, to], 0.01, signal).catch(() => undefined);
  signal?.throwIfAborted();
  const skipped: HybridRouteResult['skipped'] = {};
  const originSec = na.originSnap.distKm >= HYBRID_MIN_ACCESS_KM ? findSectorContaining(from.lat, from.lon, 0.002) : null;
  const destSec = na.destSnap.distKm >= HYBRID_MIN_ACCESS_KM ? findSectorContaining(to.lat, to.lon, 0.002) : null;
  if (!originSec) skipped.origin = na.originSnap.distKm < HYBRID_MIN_ACCESS_KM ? 'ENDPOINT_ON_ROAD' : 'NO_SECTOR';
  if (!destSec) skipped.dest = na.destSnap.distKm < HYBRID_MIN_ACCESS_KM ? 'ENDPOINT_ON_ROAD' : 'NO_SECTOR';
  const oSector = originSec ? tryStreetLeg(originSec, na.route, { ...from, label: 'Origin' }, true, profile, opts, vehicle, liveTraffic) : null;
  const dSector = destSec ? tryStreetLeg(destSec, na.route, to, false, profile, opts, vehicle, liveTraffic) : null;
  const oPack = (!oSector || typeof oSector === 'string') && skipped.origin === 'NO_SECTOR'
    ? await tryPackStreetLeg(na.route, { ...from, label: 'Origin' }, true, profile, opts, liveTraffic, signal) : null;
  const dPack = (!dSector || typeof dSector === 'string') && skipped.dest === 'NO_SECTOR'
    ? await tryPackStreetLeg(na.route, to, false, profile, opts, liveTraffic, signal) : null;
  const originLeg = (oSector && typeof oSector !== 'string' ? oSector : null) ?? (oPack && typeof oPack !== 'string' ? oPack : null);
  const destLeg = (dSector && typeof dSector !== 'string' ? dSector : null) ?? (dPack && typeof dPack !== 'string' ? dPack : null);
  if (typeof oSector === 'string') skipped.origin = oSector;
  if (typeof oPack === 'string' && !originLeg) skipped.origin = oPack;
  if (typeof dSector === 'string') skipped.dest = dSector;
  if (typeof dPack === 'string' && !destLeg) skipped.dest = dPack;
  if (originLeg) delete skipped.origin;
  if (destLeg) delete skipped.dest;
  return assembleHybrid(na, originLeg, destLeg, skipped, originLeg ? (originSec?.name ?? 'detailed OSM pack') : undefined, destLeg ? (destSec?.name ?? 'detailed OSM pack') : undefined, to.label, t0);
}
