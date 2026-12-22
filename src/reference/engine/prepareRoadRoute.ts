import type { AdvOsmRegionPackId, ComputedRoute, RouteProfile, TrafficIncident, VehicleFuelConfig } from '../types/navigation';
import type { RoadRouteOptions, RoutePoint } from './routingSupport';
import { checkAbort, isGuidableRoute, isDetailedRoadRoute, routingKey, validCoordinate, validateRoadRoute } from './routingSupport';
import { getRoutingRecord, listRoutingRecords, loadPreparedRoute, savePreparedRoute } from './routingDatabase';
import { fetchOnlineOsmRoute } from './onlineRoadRouter';
import { downloadRoadTile, isSharedRoadEndpoint, isVerifiedRoadTile, loadLocalRoadRoute, roadTileAt } from './roadNetwork';
import type { RoadBBox, RoadTile } from './roadNetwork';
import { computeSectorStreetRoute, getRoutingSectorFor } from './advosmSectorEngine';
import { computeContinentalRoute, findNearestAdvOsmNode, DEFAULT_AVOID_OPTIONS } from './continentalRouter';
import { computeHybridOfflineRouteAsync } from './hybridRouter';
import { graphPolicyForAvoid, routeOfflineGeofabrik } from './geofabrikGraph';
import { findNearestCorridorPoint } from './corridorGeometry';
import { buildSameCorridorRoadRoute } from './liveNavigator';
import { ROAD_PACKS, inRoadBox } from './bundledRoadPacks';
import { actionableRoadIncidents } from './incidentProximity';
import { enrichRouteElevation } from './elevationProfile';
import { DEFAULT_VEHICLE, planRouteStops } from './cruiseSupport';
import { computeNaRoadRoute } from './naRoadGraph';
import { computePrisecRoute } from './prisecGraph';
import { routeTigerCounties, tigerPolicyForAvoid } from './tigerRouter';

export type PreparationMode = 'ITINERARY' | 'CORRIDOR';
export interface RoutingPreferences {
  mode: PreparationMode;
  routerUrl: string;
  footRouterUrl: string;
  roadUrl: string;
}
export const DEFAULT_ROUTING_PREFERENCES: RoutingPreferences = { mode: 'ITINERARY', routerUrl: '', footRouterUrl: '', roadUrl: '' };
export function loadRoutingPreferences(): RoutingPreferences {
  try {
    const saved = JSON.parse(localStorage.getItem('advosm_routing_preferences_v3') || '{}');
    return { mode: saved.mode === 'CORRIDOR' ? 'CORRIDOR' : 'ITINERARY', routerUrl: typeof saved.routerUrl === 'string' ? saved.routerUrl : '', footRouterUrl: typeof saved.footRouterUrl === 'string' ? saved.footRouterUrl : '', roadUrl: typeof saved.roadUrl === 'string' ? saved.roadUrl : '' };
  }
  catch { return DEFAULT_ROUTING_PREFERENCES; }
}
export interface RoutePreparationState {
  stage: 'idle' | 'checking' | 'routing' | 'roads' | 'validating' | 'saving' | 'ready' | 'error' | 'cancelled';
  message: string;
  completed: number;
  total: number;
  bytes: number;
}
export const IDLE_PREPARATION: RoutePreparationState = { stage: 'idle', message: '', completed: 0, total: 0, bytes: 0 };
export function isPreparing(s: RoutePreparationState): boolean {
  return ['checking', 'routing', 'roads', 'validating', 'saving'].includes(s.stage);
}

interface Request extends RoadRouteOptions {
  from: RoutePoint & { headingDeg: number };
  to: RoutePoint & { label: string };
  profile: RouteProfile;
  mode?: PreparationMode;
  signal?: AbortSignal;
  onlineAllowed?: boolean;
  maxTiles?: number;
  routerUrl?: string;
  roadUrl?: string;
  vehicle?: VehicleFuelConfig;
  enabledRegions?: AdvOsmRegionPackId[];
  liveTraffic?: TrafficIncident[];
  allowOfflineBackbone?: boolean;
  onProgress?: (state: RoutePreparationState) => void;
}
interface PreparationServices {
  loadRoute: typeof loadPreparedRoute;
  localRoute: typeof loadLocalRoadRoute;
  fetchRoute: typeof fetchOnlineOsmRoute;
  downloadTile: typeof downloadRoadTile;
  saveRoute: typeof savePreparedRoute;
  enrichElevation: typeof enrichRouteElevation;
}

/** Includes each crossed grid cell and a 400 m margin. Never skips/truncates cells. */
export function planRoadCorridor(route: ComputedRoute, maxTiles = 48): { key: string; bbox: RoadBBox }[] {
  const cells = new Map<string, { key: string; bbox: RoadBBox }>();
  const add = (lat: number, lon: number) => {
    const dLat = 0.0036;
    const dLon = dLat / Math.max(0.15, Math.cos(lat * Math.PI / 180));
    for (const y of [lat - dLat, lat, lat + dLat]) for (const x of [lon - dLon, lon, lon + dLon]) {
      if (Math.abs(x) > 180 || Math.abs(y) > 90) continue;
      const cell = roadTileAt({ lat: y, lon: x });
      cells.set(cell.key, cell);
      if (cells.size > maxTiles) throw new Error(`The full rerouting corridor needs more than ${maxTiles} road tiles. No partial corridor will be marked ready. Choose Full itinerary for a long trip, or prepare shorter corridor legs.`);
    }
  };
  add(route.polyline[0], route.polyline[1]);
  for (let i = 1; i < route.pointCount; i++) {
    const latA = route.polyline[(i - 1) * 4], lonA = route.polyline[(i - 1) * 4 + 1];
    const latB = route.polyline[i * 4], lonB = route.polyline[i * 4 + 1];
    if (Math.abs(lonB - lonA) > 180) throw new Error('Antimeridian corridor downloads must be prepared as separate legs.');
    const samples = Math.max(1, Math.ceil(Math.max(Math.abs(latB - latA), Math.abs(lonB - lonA)) / 0.005));
    for (let j = 1; j <= samples; j++) add(latA + (latB - latA) * j / samples, lonA + (lonB - lonA) * j / samples);
  }
  return [...cells.values()];
}

const MAX_OFFLINE_CORRIDOR_SNAP_KM = 2.5;
/** Built-in Natural Earth network: every signed Interstate/US/state/provincial/federal route. Towns
 *  sit within a few km of one; the measured access leg is disclosed, never drawn. */
const MAX_NA_ACCESS_SNAP_KM = 12;

async function tryOfflineSectorOrBackbone(
  from: RoutePoint & { headingDeg: number },
  to: RoutePoint & { label: string },
  profile: RouteProfile,
  opts: RoadRouteOptions,
  enabledRegions?: AdvOsmRegionPackId[],
  vehicle?: VehicleFuelConfig,
  liveTraffic?: TrafficIncident[],
  allowBackbone = false
): Promise<{ route: ComputedRoute | null; gapMessage?: string }> {
  // 1. Built-in HD / City Main-Street / OTA Sectors (100% streets, full JJ's Lab turn & signal sculpting)
  const sector = getRoutingSectorFor(from.lat, from.lon, to.lat, to.lon);
  if (sector) {
    const street = computeSectorStreetRoute(sector, from, to, profile, opts.lab, {
      objective: opts.objective,
      avoid: opts.avoid,
      vehicle: vehicle ?? DEFAULT_VEHICLE,
      liveTraffic,
    });
    if (street) return { route: street };
  }

  if (!allowBackbone) return { route: null };

  // 2. Continent-wide offline network (37,955 junctions / 53,059 signed edges / 807,000 km) with city
  //    main-street access legs stitched at either end when a bundled metro sector covers the endpoint
  //    (HYBRID_STREET_HWY). Supersedes the sparse 264-hub backbone for arbitrary endpoints anywhere in NA.
  let naGap: string | undefined;
  try {
    const na = await computeHybridOfflineRouteAsync(
      { lat: from.lat, lon: from.lon, headingDeg: from.headingDeg },
      { lat: to.lat, lon: to.lon, label: to.label },
      profile,
      opts,
      MAX_NA_ACCESS_SNAP_KM,
      vehicle ?? DEFAULT_VEHICLE,
      liveTraffic
    );
    if (na.ok) return { route: na.route };
    naGap = na.message;
  } catch (error) {
    naGap = error instanceof Error ? error.message : String(error);
  }

  // 3. Same-corridor mid-highway real OSM slice when both endpoints are <= 2.5 km from the same corridor
  const snapA = findNearestCorridorPoint(from.lat, from.lon);
  const snapB = findNearestCorridorPoint(to.lat, to.lon);
  if (snapA && snapB && snapA.edgeId === snapB.edgeId && snapA.distKm <= MAX_OFFLINE_CORRIDOR_SNAP_KM && snapB.distKm <= MAX_OFFLINE_CORRIDOR_SNAP_KM && snapA.vertexIdx !== snapB.vertexIdx) {
    const sameHwy = buildSameCorridorRoadRoute(snapA.edgeId, snapA.vertexIdx, snapB.vertexIdx, from, to, profile, {
      objective: opts.objective,
      avoid: opts.avoid,
      vehicle: vehicle ?? DEFAULT_VEHICLE,
      liveTraffic,
    });
    if (sameHwy) return { route: sameHwy };
  }

  // 3. North America Highway Backbone (real OSM geometry + Terrarium DEM)
  // Strict <= 2.5 km endpoint snap guard: NEVER silently jump 85 km across terrain to a distant hub!
  const origNear = findNearestAdvOsmNode(from.lat, from.lon);
  const destNear = findNearestAdvOsmNode(to.lat, to.lon);
  const origBestKm = Math.min(origNear.distKm, snapA?.distKm ?? Infinity);
  const destBestKm = Math.min(destNear.distKm, snapB?.distKm ?? Infinity);
  if (origBestKm > MAX_OFFLINE_CORRIDOR_SNAP_KM || destBestKm > MAX_OFFLINE_CORRIDOR_SNAP_KM) {
    const farSide = origBestKm > destBestKm ? `origin (${origBestKm.toFixed(1)} km from ${origNear.node.name})` : `destination (${destBestKm.toFixed(1)} km from ${destNear.node.name})`;
    return {
      route: null,
      gapMessage: `${naGap ? naGap + ' ' : ''}No mapped offline road within ${MAX_OFFLINE_CORRIDOR_SNAP_KM} km of ${farSide}. Hidden hub jumps are disabled — connect online or download local OSM roads for this area.`,
    };
  }
  if (origNear.node.id === destNear.node.id) return { route: null };

  const backbone = computeContinentalRoute(
    origNear.node.id,
    destNear.node.id,
    profile,
    enabledRegions && enabledRegions.length ? enabledRegions : ['USA_East', 'USA_Central', 'USA_West', 'Canada', 'Mexico', 'USA_Alaska'],
    from,
    {
      objective: opts.objective,
      avoid: opts.avoid,
      vehicle: vehicle ?? DEFAULT_VEHICLE,
      liveTraffic,
    }
  );
  if (!backbone || backbone.pointCount < 2) return { route: null };
  const warnings = [
    ...(backbone.diagnostics?.warnings ?? []),
    'Computed offline on the built-in North America highway backbone. Connect or download local road packs for street-level turns.',
  ];
  return {
    route: {
      ...backbone,
      destLabel: to.label,
      diagnostics: {
        ...backbone.diagnostics!,
        startSnapM: Math.round(origNear.distKm * 1000),
        endSnapM: Math.round(destNear.distKm * 1000),
        warnings,
      },
    },
  };
}

export async function prepareRoadRoute(request: Request, injected: Partial<PreparationServices> = {}): Promise<ComputedRoute> {
  const defaultEnrich: typeof enrichRouteElevation = async (rt, o) =>
    injected.fetchRoute ? rt : enrichRouteElevation(rt, o);
  const services: PreparationServices = {
    loadRoute: loadPreparedRoute,
    localRoute: loadLocalRoadRoute,
    fetchRoute: fetchOnlineOsmRoute,
    downloadTile: downloadRoadTile,
    saveRoute: savePreparedRoute,
    enrichElevation: defaultEnrich,
    ...injected,
  };
  const { from, to, profile, signal } = request;
  const mode = request.mode ?? 'ITINERARY';
  const opts: RoadRouteOptions = { objective: request.objective ?? 'FASTEST', avoid: request.avoid, lab: request.lab };
  // Turn-angle sculpting (minimizeLeftTurns / maximizeRightTurns) now also applies on the signed NA network
  // and hybrid routes; stop-sign/signal sculpting still needs local OSM data and is reported as such in the UI.
  const hasLabSculpt = Boolean(opts.lab && (opts.lab.maximizeRightTurns || opts.lab.minimizeLeftTurns || opts.lab.maximizeStopSigns || opts.lab.maximizeStopLights));
  const incidentAvoidance = Boolean(opts.avoid?.avoidTraffic || opts.lab?.avoidTraffic);
  const actionableIncidents = actionableRoadIncidents(request.liveTraffic);
  const effectiveOpts: RoadRouteOptions = incidentAvoidance && actionableIncidents.length === 0
    ? { ...opts, avoid: { ...opts.avoid, avoidTraffic: false }, lab: { ...opts.lab, avoidTraffic: false } }
    : opts;
  const key = routingKey(from, to, profile, opts);
  let bytes = 0, completed = 0, total = 0;
  const emit = (stage: RoutePreparationState['stage'], message: string) => {
    checkAbort(signal);
    request.onProgress?.({ stage, message, completed, total, bytes });
  };
  try {
    if (!validCoordinate(from) || !validCoordinate(to)) throw new Error('Enter valid latitude/longitude coordinates for both endpoints.');
    for (const endpoint of [request.routerUrl, request.roadUrl].filter(Boolean)) {
      const url = new URL(endpoint!);
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) throw new Error('Routing services must use HTTPS (or localhost for development).');
      if (url.username || url.password || url.search || url.hash) throw new Error('Use a clean routing-service endpoint without embedded credentials, query parameters, or fragments.');
    }
    emit('checking', 'Checking saved road routes and downloaded coverage...');
    let route = await services.loadRoute(key);
    checkAbort(signal);
    // Older cached Census itineraries were marked guidable and stored estimated
    // class speeds as speed limits. They cannot prove legal turns or the listed policies.
    if (route?.diagnostics?.algorithm === 'PRISEC_ASTAR') {
      if (opts.avoid?.avoidHighways || opts.avoid?.localRoadsOnly || opts.avoid?.avoidTraffic || opts.avoid?.avoidTolls || opts.avoid?.avoidFerries || opts.avoid?.avoidUnpaved || opts.avoid?.avoidBorders || profile === 'TOPO_TREK') route = null;
      else route = {
        ...route,
        maneuvers: route.maneuvers.map(({ speedLimitKmh: _estimatedSpeed, ...maneuver }) => maneuver),
        diagnostics: { ...route.diagnostics, guidanceLevel: 'PREVIEW', warnings: [...(route.diagnostics.warnings ?? []), 'Census centrelines are planning-only; turn restrictions and access are not verified.'] },
      };
    }
    const snapToleranceFor = (rt: ComputedRoute) => {
      if (rt.diagnostics?.algorithm === 'BI_ALT_ASTAR') return 2600;
      // Continent-wide signed-road network: the access distance to the nearest signed road is
      // measured, disclosed in START/ARRIVE and diagnostics, and bounded by MAX_NA_ACCESS_SNAP_KM.
      if (rt.diagnostics?.algorithm === 'NA_ROADNET_ASTAR' || rt.diagnostics?.algorithm === 'HYBRID_STREET_HWY' || rt.diagnostics?.algorithm === 'PRISEC_ASTAR') return Math.max(100, Math.ceil(Math.max(rt.diagnostics?.startSnapM ?? 0, rt.diagnostics?.endSnapM ?? 0) + 50));
      if (rt.diagnostics?.algorithm === 'EDGE_BASED_ASTAR') return 2500;
      return Math.max(100, Math.ceil(Math.max(rt.diagnostics?.startSnapM ?? 0, rt.diagnostics?.endSnapM ?? 0) + 10));
    };
    // Recompute if live DOT incidents are active and avoidTraffic is on, so stale cached routes don't ignore fresh closures
    if (incidentAvoidance && actionableIncidents.length > 0) route = null;
    if (route) {
      try { validateRoadRoute(route, from, to, snapToleranceFor(route)); } catch { route = null; }
    }
    const online = request.onlineAllowed ?? (typeof navigator === 'undefined' || navigator.onLine !== false);
    const localOpts = { ...effectiveOpts, liveTraffic: actionableIncidents };
    const localOnly = effectiveOpts.avoid?.localRoadsOnly === true;
    if (localOnly && effectiveOpts.avoid?.stateRoutesOnly) throw new Error('Choose either local-only or state/provincial-only roads, not both.');
    if (effectiveOpts.avoid?.avoidStateRoutes && effectiveOpts.avoid?.stateRoutesOnly) throw new Error('Cannot both avoid state/provincial routes and restrict to state/provincial routes only.');
    let offlineGapMsg: string | undefined;

    const bakedEndpoints = ROAD_PACKS.some(p => inRoadBox(p.bbox, from.lat, from.lon)) && ROAD_PACKS.some(p => inRoadBox(p.bbox, to.lat, to.lon));
    let localAttempted = false;
    let localError: unknown;
    const tryLocal = async () => {
      if (localAttempted) return null;
      localAttempted = true;
      try { return await services.localRoute(from, to, profile, localOpts, signal); }
      catch (error) { checkAbort(signal); localError = error; return null; }
    };
    // A usable detailed route must not be displaced by a stale overview cache.
    const savedOverview = route && !isDetailedRoadRoute(route) ? route : null;
    if (savedOverview) route = null;
    if (!route && (!online || localOnly || bakedEndpoints || hasLabSculpt || (incidentAvoidance && actionableIncidents.length))) route = await tryLocal();
    let providerError: unknown;
    if (!route && online && !localOnly) {
      emit('routing', 'Downloading the complete road path and turn instructions...');
      try {
        route = await services.fetchRoute(from, to, profile, { ...effectiveOpts, signal, routerUrl: request.routerUrl, deferSave: true, snapLimitM: 100 });
      } catch (error) { checkAbort(signal); providerError = error; }
      if (!route) route = await tryLocal();
    }
    // The lightweight WNG/overview formats do not prove these exclusions or advanced route objectives.
    // Never pass off a fallback computed without the requested policy as a matching itinerary.
    const requiresStrictPolicy = Boolean(effectiveOpts.avoid && Object.values(effectiveOpts.avoid).some(Boolean)) || (effectiveOpts.objective ?? 'FASTEST') !== 'FASTEST';
    // Exclusions the continental graph enforces edge by edge (tolls, freeways, ferries, unpaved, borders, Interstates,
    // state-routes-only). Fastest/Shortest only: the graph has no fuel or EV model.
    const naHonours = requiresStrictPolicy && !localOnly && (effectiveOpts.objective ?? 'FASTEST') !== 'LOWEST_FUEL' && (effectiveOpts.objective ?? 'FASTEST') !== 'MOST_EV' && !effectiveOpts.avoid?.avoidTraffic;
    // Directed OSM shards (highway backbone + local packs) honour Interstate/state exclusions edge by edge from the OSM ref.
    const graphPolicy = graphPolicyForAvoid(effectiveOpts.avoid);
    if (!route && mode === 'ITINERARY' && graphPolicy && !localOnly && !hasLabSculpt && (effectiveOpts.objective ?? 'FASTEST') === 'FASTEST' &&
        !effectiveOpts.avoid?.avoidTraffic && !effectiveOpts.avoid?.avoidTolls && !effectiveOpts.avoid?.avoidBorders && !effectiveOpts.avoid?.avoidUnpaved) {
      route = await routeOfflineGeofabrik(from, to, profile, signal, false, graphPolicy).catch(() => null);
      checkAbort(signal);
    }
    if (!route && mode === 'ITINERARY' && request.allowOfflineBackbone && naHonours) {
      // Continental highway + regional connector graph first so policy routes (no-Interstate,
      // no-state, no-freeway) yield a guidable HIGHWAY itinerary across US, Canada and Mexico.
      // Census PRISECROADS (~10 m centrelines, PREVIEW level) is consulted only when the overview
      // is disconnected inside US bounds.
      const na = computeNaRoadRoute({ from, to, profile, options: { objective: effectiveOpts.objective, avoid: effectiveOpts.avoid, maxSnapKm: 25 } });
      if (na.ok) {
        route = { ...na.route, destLabel: to.label };
      } else {
        const inUsBounds = (p: RoutePoint) => p.lat >= 17 && p.lat <= 72 && p.lon >= -180 && p.lon <= -64;
        let prisecMsg: string | undefined;
        if (!localOnly && inUsBounds(from) && inUsBounds(to)) {
          try {
            const pr = await computePrisecRoute({ from, to, profile, offlineOnly: !online, options: { objective: effectiveOpts.objective, avoid: effectiveOpts.avoid, maxSnapKm: 12 } });
            if (pr.ok) route = { ...pr.route, destLabel: to.label };
            else prisecMsg = pr.message;
          } catch (error) {
            checkAbort(signal);
            prisecMsg = error instanceof Error ? error.message : String(error);
          }
        }
        let tigerMsg: string | undefined;
        const tigerPolicy = tigerPolicyForAvoid(effectiveOpts.avoid);
        if (!route && tigerPolicy && profile !== 'TOPO_TREK' && inUsBounds(from) && inUsBounds(to)) {
          // Street-level US county linework (planning preview): no-Interstate / no-state policies on local streets.
          const tg = await routeTigerCounties({ from, to, profile, policy: tigerPolicy, objective: effectiveOpts.objective, offlineOnly: !online });
          checkAbort(signal);
          if (tg.ok) route = { ...tg.route, destLabel: to.label }; else tigerMsg = tg.message;
        }
        if (!route) offlineGapMsg = [na.message, prisecMsg, tigerMsg].filter(Boolean).join(' ');
      }
    }
    if (!route && mode === 'ITINERARY' && localOnly) {
      // WNG5 stores class/ref/oneway and represented via-node restrictions, but not full surface,
      // country and toll tags needed by other policy switches. Do not silently clear those switches.
      const wngSupported = (effectiveOpts.objective ?? 'FASTEST') === 'FASTEST' && !effectiveOpts.avoid?.avoidTraffic && !effectiveOpts.avoid?.avoidBorders && !effectiveOpts.avoid?.avoidTolls && !effectiveOpts.avoid?.avoidUnpaved && !effectiveOpts.lab?.avoidUnpaved && !hasLabSculpt;
      if (wngSupported) {
        route = await routeOfflineGeofabrik(from, to, profile, signal, true).catch(() => null);
        checkAbort(signal);
        if (route) route = { ...route, avoid: { ...DEFAULT_AVOID_OPTIONS, ...request.avoid, localRoadsOnly: true }, diagnostics: { ...route.diagnostics!, warnings: [
          ...(route.diagnostics?.warnings ?? []), 'Local roads only: unnumbered OSM residential, living-street and unclassified ways in the mapped area; a missing ref alone is not a current road survey.',
        ] } };
      }
      const inUs = (p: RoutePoint) => p.lat >= 17 && p.lat <= 72 && p.lon >= -180 && p.lon <= -64;
      if (!route && profile !== 'TOPO_TREK' && tigerPolicyForAvoid(effectiveOpts.avoid) === 'localOnly' && inUs(from) && inUs(to)) {
        // US county street linework, local/county roads only — planning preview (no one-way or turn data).
        const tg = await routeTigerCounties({ from, to, profile, policy: 'localOnly', objective: effectiveOpts.objective, offlineOnly: !online });
        checkAbort(signal);
        if (tg.ok) route = { ...tg.route, destLabel: to.label, avoid: { ...DEFAULT_AVOID_OPTIONS, ...request.avoid, localRoadsOnly: true } };
        else offlineGapMsg = `No connected local-road path in the county street files: ${tg.message}`;
      }
      if (!route && !offlineGapMsg) offlineGapMsg = 'No connected, policy-compatible local-road graph covers both points. The signed highway overview cannot supply local-only routing.';
    }
    if (!route && mode === 'ITINERARY' && !requiresStrictPolicy && !hasLabSculpt) {
      // Verified local geometry is independent of the generalized highway-preview switch.
      // Do not let an older cached overview shadow a newly downloaded regional graph.
      route = await routeOfflineGeofabrik(from, to, profile, signal).catch(() => null);
      checkAbort(signal);
      if (!route && request.allowOfflineBackbone) {
        if (savedOverview) route = savedOverview;
        else {
          const res = await tryOfflineSectorOrBackbone(from, to, profile, effectiveOpts, request.enabledRegions, request.vehicle, actionableIncidents, true);
          route = res.route;
          offlineGapMsg = res.gapMessage;
        }
      }
      const inUsBounds = (p: RoutePoint) => p.lat >= 17 && p.lat <= 72 && p.lon >= -180 && p.lon <= -64;
      const isOverviewOnly = !route || route.diagnostics?.algorithm === 'NA_ROADNET_ASTAR';
      if (isOverviewOnly && profile !== 'TOPO_TREK' && inUsBounds(from) && inUsBounds(to)) {
        const chordDeg = Math.hypot(to.lat - from.lat, (to.lon - from.lon) * Math.cos((from.lat * Math.PI) / 180));
        if (chordDeg <= 1.25) {
          const tg = await routeTigerCounties({ from, to, profile, policy: 'all', objective: effectiveOpts.objective, offlineOnly: !online }).catch(() => null);
          checkAbort(signal);
          if (tg?.ok) route = { ...tg.route, destLabel: to.label };
        }
        const snapMax = Math.max(route?.diagnostics?.startSnapM ?? 0, route?.diagnostics?.endSnapM ?? 0);
        if ((!route || (route.diagnostics?.algorithm === 'NA_ROADNET_ASTAR' && snapMax > 1500))) {
          const pr = await computePrisecRoute({ from, to, profile, offlineOnly: !online, options: { objective: effectiveOpts.objective, avoid: effectiveOpts.avoid, maxSnapKm: 12 } }).catch(() => null);
          checkAbort(signal);
          if (pr?.ok) {
            const prSnapMax = Math.max(pr.route.diagnostics?.startSnapM ?? 0, pr.route.diagnostics?.endSnapM ?? 0);
            if (!route || prSnapMax + 300 < snapMax) route = { ...pr.route, destLabel: to.label };
          }
        }
      }
    }
    if (!route && providerError && !offlineGapMsg) throw providerError;
    if (!route && localError && !offlineGapMsg) throw localError;
    checkAbort(signal);
    if (!route) {
      throw new Error(
        offlineGapMsg ||
          'Offline road coverage is missing or disconnected. Prepare this itinerary while connected, import complete OSM road data, or explicitly choose Compass navigation. No straight-line driving route was created.'
      );
    }
    const detailed = isDetailedRoadRoute(route);
    if (mode === 'CORRIDOR' && !detailed) throw new Error('A rerouting corridor needs a detailed mapped path. No corridor was saved from overview geometry.');
    emit('validating', 'Checking geometry, endpoints, elevation, and turns...');
    const snapTol = snapToleranceFor(route);
    validateRoadRoute(route, from, to, snapTol);
    // Enrich elevation profile honestly (SRTM .hgt > Open-Meteo 90m Copernicus DEM > labeled Hypsometric Model)
    route = await services.enrichElevation(route, { onlineAllowed: online && detailed, signal });
    checkAbort(signal);
    // Plan estimated Fuel/EV & Rest Stops along the verified route
    if (request.vehicle) {
      const stopPlan = planRouteStops(route, request.vehicle);
      route = { ...route, plannedStops: stopPlan.stops, estimatedFuelUsed: stopPlan.totalFuelUsed };
    }
    bytes = route.polyline.byteLength;
    if (mode === 'CORRIDOR') {
      const tiles = planRoadCorridor(route, request.maxTiles ?? 48);
      total = tiles.length;
      // Public Overpass is a shared service, not a continent-wide offline pack CDN.
      const savedKeys = new Set((await listRoutingRecords('roads')).map(record => record.key));
      const missing = tiles.filter(tile => !savedKeys.has(tile.key)).length;
      if (online && isSharedRoadEndpoint(request.roadUrl) && missing > 8) throw new Error('This corridor exceeds the 8-tile public-server limit. Configure your own Overpass endpoint, choose a shorter leg, or use Full itinerary. Bulk extraction from shared public servers is not supported.');
      const shared = isSharedRoadEndpoint(request.roadUrl);
      // Polite pacing only for shared public Overpass (1 at a time, 1.1s gap).
      // Self-hosted/private endpoints stream 4 tiles concurrently — this is the
      // difference between a watch that stalls for minutes and one that is
      // route-ready almost immediately on a good link.
      const concurrency = shared ? 1 : 4;
      const queue = [...tiles];
      let missingRequests = 0;
      let workerError: Error | null = null;
      const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
        while (queue.length > 0 && !workerError) {
          const tile = queue.shift();
          if (!tile) return;
          emit('roads', `Saving road network ${completed + 1}/${total}. Completed tiles resume on retry.`);
          try {
            let downloaded = false;
            let saved = savedKeys.has(tile.key) ? await getRoutingRecord<RoadTile>(tile.key) : null;
            if (!isVerifiedRoadTile(saved, tile.key, tile.bbox)) {
              if (!online) throw new Error('A required corridor road tile is missing or incomplete offline. Reconnect and retry; no partial corridor was published.');
              if (shared && ++missingRequests > 8) throw new Error('Public road service limit reached at eight new tiles. Choose a shorter leg or a self-hosted source.');
              await services.downloadTile(tile.key, tile.bbox, signal, request.roadUrl);
              saved = await getRoutingRecord<RoadTile>(tile.key);
              downloaded = true;
            }
            if (!isVerifiedRoadTile(saved, tile.key, tile.bbox)) {
              throw new Error('A required corridor road tile failed verification after download. No route was published.');
            }
            bytes += saved!.bytes;
            completed++;
            checkAbort(signal);
            if (downloaded && shared && queue.length > 0) await new Promise(resolve => setTimeout(resolve, 1100));
          } catch (err) {
            if (!workerError) workerError = err as Error;
            return;
          }
        }
      });
      await Promise.all(workers);
      if (workerError) throw workerError;
    }
    emit('saving', 'Committing the verified route to offline storage...');
    const warnings = [...(route.diagnostics?.warnings ?? [])];
    const guidable = isGuidableRoute(route), highwayLevel = !detailed && guidable && route.diagnostics?.guidanceLevel === 'HIGHWAY';
    if (!guidable) warnings.unshift('Planning preview only: generalized or inferred connections. Live guidance is not available on this route.');
    if (!detailed || route.diagnostics?.algorithm !== 'OSM_TILE_ASTAR') {
      if (hasLabSculpt) warnings.push('Detailed JJ’s Lab routing was unavailable; do not treat modeled turn or stop counts as mapped controls.');
    }
    if (incidentAvoidance && actionableIncidents.length === 0) warnings.push('No current, located DOT road incident was available. Traffic avoidance was not applied; cached/weather alerts cannot verify road delays.');
    if (route.diagnostics?.dataTimestamp && Date.now() - route.diagnostics.dataTimestamp > 7 * 86400000) warnings.push(`Road itinerary data is older than 7 days (${new Date(route.diagnostics.dataTimestamp).toLocaleDateString()}). Roads or access may have changed.`);
    const prepared: ComputedRoute = { ...route, destLabel: to.label, diagnostics: { ...route.diagnostics!, warnings: [...new Set(warnings)], requestedFrom: { lat: from.lat, lon: from.lon, label: `${from.lat.toFixed(5)}, ${from.lon.toFixed(5)}` }, requestedTo: to, prepared: { savedAt: Date.now(), mode, roadTiles: completed, bytes, geometry: 'FULL' } } };
    await services.saveRoute(key, prepared);
    checkAbort(signal);
    const readBack = await services.loadRoute(key);
    if (!readBack) throw new Error('Offline route could not be read back after saving. Route was not activated.');
    validateRoadRoute(readBack, from, to, snapTol);
    emit('ready', !guidable ? 'Planning preview saved. No live guidance on generalized geometry.' : highwayLevel ? 'Offline highway-level route saved. Signed-route guidance only; ramps, lanes and closures are not mapped.' : !detailed ? 'Offline street route saved from a verified excerpt. Surrounding roads are limited to that excerpt.' : mode === 'CORRIDOR' ? 'Mapped road path and corridor saved. Local detours depend on graph connectivity.' : 'Mapped road path and turns saved. Surrounding roads are not included.');
    return readBack;
  } catch (error) {
    const cancelled = signal?.aborted || (error instanceof Error && error.name === 'AbortError');
    request.onProgress?.({ stage: cancelled ? 'cancelled' : 'error', message: cancelled ? 'Preparation cancelled. No new route activated.' : error instanceof Error ? error.message : 'Road preparation failed.', completed, total, bytes });
    throw error;
  }
}