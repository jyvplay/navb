import type { AdvOsmRoadClass, ComputedRoute, RouteManeuver, RouteProfile, VehicleFuelConfig } from '../types/navigation';
import { DEFAULT_AVOID_OPTIONS, haversineKm } from './continentalRouter';
import { demElevation } from './dem';
import { checkAbort, fetchBoundedJson, roadLabel, routingKey, validateRoadRoute } from './routingSupport';
import type { RoadRouteOptions, RoutePoint } from './routingSupport';
import { loadPreparedRoute, savePreparedRoute } from './routingDatabase';
import { recordRoutePath } from './osmCorridor';

interface OsrmStep {
  distance: number;
  duration: number;
  name?: string;
  ref?: string;
  destinations?: string;
  exits?: string;
  mode?: string;
  geometry?: { coordinates?: [number, number][] };
  maneuver: { location: [number, number]; type: string; modifier?: string; bearing_before?: number; bearing_after?: number; exit?: number };
  intersections?: { lanes?: { indications?: string[]; valid?: boolean }[] }[];
}
interface OsrmResponse {
  code?: string;
  message?: string;
  data_version?: string;
  waypoints?: { distance?: number; location: [number, number] }[];
  routes?: { distance: number; duration: number; legs?: { steps?: OsrmStep[] }[] }[];
}
export interface OnlineRoadOptions extends RoadRouteOptions {
  vehicle?: VehicleFuelConfig;
  signal?: AbortSignal;
  routerUrl?: string;
  deferSave?: boolean;
  snapLimitM?: number;
}

// Old caches had 800 m proximity hits, lossy geometry, and no preference identity.
// They are deliberately not migrated into the verified road-route database.
const recent = new Map<string, ComputedRoute>();
export async function preloadCachedOsmRoutes(): Promise<void> { /* read individual routes lazily */ }
export function syncCachedOsmRouteLookup(from: RoutePoint, to: RoutePoint, profile: RouteProfile, opts: RoadRouteOptions = {}): ComputedRoute | null {
  return recent.get(routingKey(from, to, profile, opts)) ?? null;
}

function mapTurn(step: OsrmStep): RouteManeuver['turnType'] {
  if (step.maneuver.type === 'depart') return 'START';
  if (step.maneuver.type === 'arrive') return 'ARRIVE';
  const modifier = step.maneuver.modifier ?? '';
  if (modifier === 'uturn') return 'UTURN';
  if (modifier.includes('left')) return modifier.includes('slight') ? 'SLIGHT_LEFT' : 'LEFT';
  if (modifier.includes('right')) return modifier.includes('slight') ? 'SLIGHT_RIGHT' : 'RIGHT';
  return 'STRAIGHT';
}
function roadClass(step: OsrmStep, profile: RouteProfile): AdvOsmRoadClass {
  if (profile === 'TOPO_TREK') return '5';
  const ref = `${step.ref ?? ''} ${step.name ?? ''}`;
  if (/\b(I[- ]\d+|Interstate|Freeway|Turnpike|Expressway|Motorway)\b/i.test(ref)) return 'A';
  if (/\b(US[- ]\d+|Highway|Hwy|MEX[- ]\d+|ON[- ]\d+)\b/i.test(ref)) return 'B';
  return 'D';
}

/** FULL per-step geometry, without vertex decimation or drawn endpoint connectors. */
export function parseOsrmRoadRoute(json: OsrmResponse, from: RoutePoint, to: RoutePoint & { label: string }, profile: RouteProfile, opts: OnlineRoadOptions = {}, sourceUrl = ''): ComputedRoute {
  const snapLimitM = opts.snapLimitM ?? 100;
  if (json.code !== 'Ok') throw new Error(json.message || 'No connected route was found by the road server.');
  const raw = json.routes?.[0];
  if (!raw || !Number.isFinite(raw.distance) || raw.distance <= 0 || !Number.isFinite(raw.duration) || raw.duration <= 0) throw new Error('Road server returned invalid distance or duration.');
  const steps = raw.legs?.flatMap(leg => leg.steps ?? []) ?? [];
  if (steps.length < 2 || steps.length > 12000) throw new Error('Road server returned missing or oversized turn guidance.');
  const coords: [number, number][] = [];
  for (const step of steps) {
    if (!step || !step.maneuver || typeof step.maneuver.type !== 'string' || !Array.isArray(step.maneuver.location) || step.maneuver.location.length !== 2 || !step.maneuver.location.every(Number.isFinite) || Math.abs(step.maneuver.location[0]) > 180 || Math.abs(step.maneuver.location[1]) > 85.051129) throw new Error('Road server returned an invalid maneuver location.');
    if (profile === 'TOPO_TREK' && ['driving', 'cycling'].includes(step.mode ?? '')) throw new Error('The selected walking endpoint returned a non-pedestrian route. Configure a genuine foot-profile server.');
    if (profile !== 'TOPO_TREK' && ['walking', 'cycling'].includes(step.mode ?? '')) throw new Error('The selected driving endpoint returned a non-driving route.');
    if (opts.avoid?.avoidFerries && step.mode === 'ferry') throw new Error('The provider returned a ferry despite the selected exclusion. Route rejected.');
    if (!Number.isFinite(step.distance) || step.distance < 0 || !Number.isFinite(step.duration) || step.duration < 0) throw new Error('Invalid road step lengths.');
    const geometry = step.geometry?.coordinates;
    if (!geometry?.length && step.distance > 1) throw new Error('The road server did not supply full step geometry.');
    if (coords.length && geometry?.length) {
      const last = coords[coords.length - 1], first = geometry[0];
      if (haversineKm(last[1], last[0], first[1], first[0]) > 0.005) throw new Error('Road geometry has a gap between instructions. No route was displayed.');
    }
    for (const coord of geometry ?? []) {
      if (!Array.isArray(coord) || coord.length < 2 || !coord.every(Number.isFinite) || Math.abs(coord[0]) > 180 || Math.abs(coord[1]) > 90) throw new Error('Invalid road geometry coordinate.');
      const last = coords[coords.length - 1];
      if (!last || last[0] !== coord[0] || last[1] !== coord[1]) coords.push(coord);
      if (coords.length > 120000) throw new Error('Full route exceeds the configured device geometry budget. Prepare separate legs.');
    }
  }
  if (coords.length < 2) throw new Error('No road geometry was returned.');
  const waypoints = json.waypoints;
  if (!waypoints || waypoints.length !== 2 || waypoints.some(p => !p || !Number.isFinite(p.distance) || p.distance! < 0 || p.distance! > snapLimitM)) throw new Error(`An endpoint is not within ${snapLimitM} m of an accessible mapped road. Select its road entrance.`);
  const polyline = new Float32Array(coords.length * 4);
  let km = 0, ascent = 0, descent = 0, noElevation = false;
  coords.forEach(([lon, lat], i) => {
    if (i) km += haversineKm(coords[i - 1][1], coords[i - 1][0], lat, lon);
    const height = demElevation(lat, lon);
    if (height === null) noElevation = true;
    polyline.set([lat, lon, height ?? 0, km], i * 4);
    if (i && height !== null) {
      const previous = demElevation(coords[i - 1][1], coords[i - 1][0]);
      if (previous !== null) { const diff = height - previous; if (diff > 0) ascent += diff; else descent -= diff; }
    }
  });
  if (km <= 0 || raw.distance / 1000 < km * 0.95 || raw.distance / 1000 > km * 1.15 + 0.1) throw new Error('Full road geometry and server distance do not agree.');
  const totalKm = raw.distance / 1000;
  for (let i = 0; i < coords.length; i++) polyline[i * 4 + 3] *= totalKm / km;
  let cumulativeKm = 0, cumulativeMin = 0, unrecordedNames = 0;
  const maneuvers: RouteManeuver[] = steps.map((step, i) => {
    const turnType = mapTurn(step);
    const [lon, lat] = step.maneuver.location;
    const isArrival = turnType === 'ARRIVE';
    if (!isArrival && !step.name?.trim() && !step.ref?.trim()) unrecordedNames++;
    // OSRM step responses do not expose OSM way IDs. A segment ordinal is not an OSM ID.
    const title = isArrival ? to.label : roadLabel(step.name, step.ref, undefined, `Road segment ${i + 1} [provider segment; OSM ID unavailable]`);
    // OSRM lanes may be attached to a later intersection or augmented by route anticipation; no OSM way identity
    // is returned here. Never pass them off as recorded directional lane markings for this maneuver.
    const start = step.geometry?.coordinates?.[0];
    const locatedJunction = i > 0 && !isArrival && start && haversineKm(lat, lon, start[1], start[0]) <= 0.002;
    const action = turnType === 'START' ? 'Depart on' : isArrival ? 'Arrive at road access for' : step.maneuver.type.includes('ramp') ? `Take${step.exits ? ` exit ${step.exits}` : ' the ramp'} onto` : step.maneuver.type.includes('roundabout') || step.maneuver.type === 'rotary' ? `Take roundabout exit ${step.maneuver.exit ?? ''} onto` : step.maneuver.modifier === 'uturn' ? 'Make a U-turn onto' : turnType === 'STRAIGHT' ? 'Continue on' : `Turn ${turnType.toLowerCase().replace('_', ' ')} onto`;
    const result: RouteManeuver = {
      stepIndex: i, nodeId: 0, nodeName: title, roadName: title,
      instruction: `${action} ${title}${step.destinations && !isArrival ? ` toward ${step.destinations}` : ''}`,
      turnType, roadClass: roadClass(step, profile), legDistanceKm: step.distance / 1000,
      cumulativeDistanceKm: cumulativeKm, etaMinutes: cumulativeMin, lat, lon, ele: demElevation(lat, lon) ?? 0,
      warnings: [], regionPack: 'Custom_GPX', shieldRef: step.ref?.split(';')[0], exitRef: step.exits,
      signboardDest: step.destinations || undefined,
      signSource: step.destinations ? 'OSM_DESTINATION' : step.exits ? 'OSM_EXIT' : 'NONE',
      throughSignDest: undefined,
      roundaboutExit: typeof step.maneuver.exit === 'number' && step.maneuver.exit > 0 ? step.maneuver.exit : undefined,
      roundaboutEndKm: step.maneuver.type === 'roundabout' || step.maneuver.type === 'rotary' ? cumulativeKm + step.distance / 1000 : undefined,
      junctionGeometry: locatedJunction ? 'PROVIDER_GEOMETRY' : undefined,
      isJunctionRamp: step.maneuver.type.includes('ramp') || step.maneuver.type === 'fork',
      approachBearingDeg: step.maneuver.bearing_before, departBearingDeg: step.maneuver.bearing_after,
      jcvKind:
        step.maneuver.type.includes('roundabout') || step.maneuver.type === 'rotary'
          ? 'ROUNDABOUT'
          : turnType === 'UTURN'
            ? 'UTURN'
            : step.maneuver.type === 'off ramp' && step.exits
              ? 'FREEWAY_EXIT'
              : step.maneuver.type === 'fork'
                ? 'HIGHWAY_SPLIT'
                : turnType === 'STRAIGHT' || turnType === 'START' || turnType === 'ARRIVE'
                  ? 'STRAIGHT'
                  : 'URBAN_TURN',
    };
    cumulativeKm += step.distance / 1000; cumulativeMin += step.duration / 60;
    return result;
  });
  const dataDate = typeof json.data_version === 'string' ? Date.parse(json.data_version) : NaN;
  const last = coords[coords.length - 1];
  const startSnapM = waypoints[0].distance ?? 0;
  const endSnapM = waypoints[waypoints.length - 1].distance ?? 0;
  const rightTurns = maneuvers.filter(m => m.turnType === 'RIGHT' || m.turnType === 'SLIGHT_RIGHT').length;
  const leftTurns = maneuvers.filter(m => m.turnType === 'LEFT' || m.turnType === 'SLIGHT_LEFT').length;
  const route: ComputedRoute = {
    originId: 0, destinationId: 0, profile, kind: 'GRAPH', objective: opts.objective ?? 'FASTEST', avoid: { ...DEFAULT_AVOID_OPTIONS, ...opts.avoid }, destLabel: to.label, destLat: last[1], destLon: last[0],
    totalDistanceKm: totalKm, totalDurationMin: raw.duration / 60, totalAscentM: ascent, totalDescentM: descent, computeTimeMs: 0, ramUsedBytes: polyline.byteLength, crossedRegions: [], polyline, pointCount: coords.length, maneuvers, upAhead: [],
    analytics: {
      rightTurns,
      leftTurns,
      stopSigns: 0,
      stopLights: 0,
      trafficSegmentsAvoided: 0,
      trafficMinutesSaved: 0,
    },
    diagnostics: {
      algorithm: 'OSRM_LIVE_OSM', statesExpanded: steps.length, roadFollowPct: 100, offRoadConnectorKm: 0, isOnlineFetched: true, sourceLabel: 'OSM road route (server-calculated, full geometry)', sourceUrl,
      startSnapM, endSnapM, unrecordedNames, elevationComplete: !noElevation, elevationSource: noElevation ? 'UNAVAILABLE' : 'SRTM_HGT', dataTimestamp: Number.isFinite(dataDate) ? dataDate : undefined,
      warnings: [
        'A saved itinerary does not contain every surrounding road or guarantee offline detours.',
        ...(Number.isFinite(dataDate) ? [] : ['The provider did not publish a map-data version for this route. Retrieval time is not a survey date.']),
        ...(startSnapM > 100 ? [`Origin snapped ${Math.round(startSnapM)} m to nearest mapped road.`] : []),
        ...(endSnapM > 100 ? [`Destination snapped ${Math.round(endSnapM)} m to nearest mapped road.`] : []),
        ...(noElevation ? ['Elevation is unavailable outside imported DEM coverage.'] : []),
        ...(opts.avoid?.avoidTraffic ? ['No live incident graph was available. The server does not avoid live traffic.'] : []),
        ...(steps.some(step => step.mode === 'ferry') ? ['Includes a ferry; availability and schedules are not verified.'] : []),
      ],
    },
  };
  validateRoadRoute(route, from, to, snapLimitM);
  return route;
}

let networkQueue: Promise<void> = Promise.resolve();
let lastRequestAt = 0;
async function pace(signal?: AbortSignal): Promise<void> {
  const next = networkQueue.catch(() => undefined).then(async () => {
    const wait = Math.max(0, 1100 - (Date.now() - lastRequestAt));
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    checkAbort(signal);
    lastRequestAt = Date.now();
  });
  networkQueue = next;
  await next;
}

/** North American coverage comes from the provider, not the sparse bundled graph. */
export async function fetchOnlineOsmRoute(from: RoutePoint & { headingDeg: number }, to: RoutePoint & { label: string }, profile: RouteProfile, opts: OnlineRoadOptions = {}): Promise<ComputedRoute | null> {
  const key = routingKey(from, to, profile, opts);
  if (opts.objective && opts.objective !== 'FASTEST') throw new Error('This OSRM provider supports Fastest only. Use downloaded road data for Shortest. Fuel/EV optimization is not available here.');
  if (opts.avoid?.localRoadsOnly) throw new Error('Local roads only needs a connected detailed OSM extract; public OSRM cannot enforce this policy.');
  if (opts.avoid?.avoidInterstates || opts.avoid?.avoidStateRoutes || opts.avoid?.stateRoutesOnly) throw new Error('This OSRM provider cannot exclude Interstates or state/provincial routes. The offline continental graph can.');
  if (opts.avoid?.avoidUnpaved || opts.avoid?.avoidBorders) throw new Error('This OSRM provider cannot guarantee unpaved/border avoidance. Change these options or use a compatible road graph.');
  const excludes = [opts.avoid?.avoidTolls && 'toll', opts.avoid?.avoidHighways && 'motorway', opts.avoid?.avoidFerries && 'ferry'].filter(Boolean);
  const coordinates = `${from.lon.toFixed(6)},${from.lat.toFixed(6)};${to.lon.toFixed(6)},${to.lat.toFixed(6)}`;
  const radius = Math.max(15, Math.min(500, Math.round(opts.snapLimitM ?? 100)));
  const api = typeof window !== 'undefined' ? `${window.location.origin}/api/route` : '/api/route';
  const proxyParams = new URLSearchParams({
    profile: profile === 'TOPO_TREK' ? 'foot' : 'driving',
    fromLat: from.lat.toFixed(6), fromLon: from.lon.toFixed(6),
    toLat: to.lat.toFixed(6), toLon: to.lon.toFixed(6), snapM: String(radius),
  });
  const directParams = new URLSearchParams({ steps: 'true', geometries: 'geojson', overview: 'false', radiuses: `${radius};${radius}`, alternatives: 'false' });
  if (excludes.length) { proxyParams.set('exclude', excludes.join(',')); directParams.set('exclude', excludes.join(',')); }
  const custom = opts.routerUrl?.replace(/\/$/, '');
  const requestUrl = custom ? `${custom}/${coordinates}?${directParams}` : `${api}?${proxyParams}`;
  try {
    await pace(opts.signal);
    const { data, response } = await fetchBoundedJson<OsrmResponse>(requestUrl, { signal: opts.signal, headers: { Accept: 'application/json' }, cache: 'no-store' }, 6 * 1024 * 1024, 12_000);
    const provider = response.headers.get('X-Route-Provider');
    const route = parseOsrmRoadRoute(data, from, to, profile, { ...opts, snapLimitM: radius }, custom || api);
    if (route.diagnostics && provider) route.diagnostics.sourceLabel = `OpenStreetMap via ${provider}${response.headers.get('X-Route-Tier') === 'public-demo' ? ' (public demo)' : ''}`;
    checkAbort(opts.signal);
    // Keep the OpenStreetMap centreline for offline reuse on this device (see osmCorridor.ts). Never blocks routing.
    void recordRoutePath(route).catch(() => undefined);
    if (!opts.deferSave) await savePreparedRoute(key, route);
    recent.set(key, route);
    while (recent.size > 2) recent.delete(recent.keys().next().value!);
    return route;
  } catch (error) {
    checkAbort(opts.signal);
    if (!opts.deferSave) {
      const saved = await loadPreparedRoute(key);
      if (saved) { validateRoadRoute(saved, from, to, radius); return saved; }
    }
    throw error;
  }
}
