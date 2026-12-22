import { readBounded } from '../../lib/boundedFetch';
import type { ComputedRoute, JjLabRoutingOptions, RouteAvoidOptions, RouteObjective, RouteProfile, TrafficIncident, VehicleFuelConfig } from '../types/navigation';
export interface RoutePoint {lat:number;lon:number;label?:string;headingDeg?:number;ele?:number;}
export interface RoadRouteOptions {objective?:RouteObjective;avoid?:Partial<RouteAvoidOptions>;lab?:Partial<JjLabRoutingOptions>;vehicle?:VehicleFuelConfig;liveTraffic?:TrafficIncident[];signal?:AbortSignal;onlineAllowed?:boolean;deferSave?:boolean;routerUrl?:string;roadUrl?:string;maxTiles?:number;allowOfflineBackbone?:boolean;[key:string]:unknown;}
export const HYBRID_LINK_MAX_KM=2.5;
export function validCoordinate(value:unknown):value is {lat:number;lon:number}{if(!value||typeof value!=='object')return false;const p=value as {lat?:unknown;lon?:unknown};return typeof p.lat==='number'&&Number.isFinite(p.lat)&&Math.abs(p.lat)<=85.051129&&typeof p.lon==='number'&&Number.isFinite(p.lon)&&p.lon>=-180&&p.lon<=180;}
export function checkAbort(signal?:AbortSignal):void{if(!signal?.aborted)return;if(typeof signal.throwIfAborted==='function')signal.throwIfAborted();const error=new Error('Operation aborted.');error.name='AbortError';throw error;}
export function roadLabel(name?:string|null,ref?:string|null,osmId?:number,fallback?:string):string{const r=ref?.split(';')[0]?.trim(),n=name?.split(';')[0]?.trim();if(r)return r;if(n)return n;if(fallback?.trim())return fallback.trim();return Number.isSafeInteger(osmId)&&!!osmId?`OSM way ${osmId}`:'Unnamed mapped road';}
export function routeDistanceIndex(polyline:Float32Array|number[],pointCount:number,distanceKm:number):number{const n=Math.min(pointCount,Math.floor(polyline.length/4));if(n<=1||!Number.isFinite(distanceKm))return 0;const target=Math.max(0,Math.min(polyline[(n-1)*4+3],distanceKm));let lo=0,hi=n-1;while(lo<hi){const mid=(lo+hi)>>>1;if(polyline[mid*4+3]<target)lo=mid+1;else hi=mid;}return lo>0&&Math.abs(polyline[(lo-1)*4+3]-target)<=Math.abs(polyline[lo*4+3]-target)?lo-1:lo;}
export function isDetailedRoadRoute(route:ComputedRoute|null|undefined):route is ComputedRoute{if(!route||route.kind!=='GRAPH'||!route.diagnostics||route.diagnostics.guidanceLevel==='PREVIEW')return false;return ['EDGE_BASED_ASTAR','WNG_EDGE_ASTAR','OSM_TILE_ASTAR','OSRM_LIVE_OSM'].includes(route.diagnostics.algorithm)&&route.diagnostics.roadFollowPct>=95&&route.pointCount>=2&&route.polyline.length>=route.pointCount*4;}
function distanceM(a:RoutePoint,b:RoutePoint):number{const r=Math.PI/180,dLat=(b.lat-a.lat)*r,dLon=(b.lon-a.lon)*r,x=Math.sin(dLat/2)**2+Math.cos(a.lat*r)*Math.cos(b.lat*r)*Math.sin(dLon/2)**2;return 6371008.8*2*Math.atan2(Math.sqrt(x),Math.sqrt(Math.max(0,1-x)));}
export function validateRoadRoute(route:ComputedRoute,from:RoutePoint,to:RoutePoint,snapToleranceM=250):void{if(!route||!validCoordinate(from)||!validCoordinate(to))throw new Error('Valid route endpoints are required.');if(!(route.polyline instanceof Float32Array)||!Number.isInteger(route.pointCount)||route.pointCount<2||route.polyline.length<route.pointCount*4)throw new Error('Route geometry is incomplete.');if(!Number.isFinite(route.totalDistanceKm)||route.totalDistanceKm<=0||!Number.isFinite(route.totalDurationMin)||route.totalDurationMin<0)throw new Error('Route distance or duration is invalid.');let prior=-Infinity;for(let i=0;i<route.pointCount;i++){const o=i*4,lat=route.polyline[o],lon=route.polyline[o+1],ele=route.polyline[o+2],km=route.polyline[o+3];if(!validCoordinate({lat,lon})||!Number.isFinite(ele)||!Number.isFinite(km)||km<prior)throw new Error(`Invalid route vertex ${i+1}.`);prior=km;}if(Math.abs(prior-route.totalDistanceKm)>Math.max(.02,route.totalDistanceKm*.03))throw new Error('Route distance does not match its geometry.');const end=(route.pointCount-1)*4,limit=Math.max(0,Number.isFinite(snapToleranceM)?snapToleranceM:250);if(distanceM(from,{lat:route.polyline[0],lon:route.polyline[1]})>limit||distanceM(to,{lat:route.polyline[end],lon:route.polyline[end+1]})>limit)throw new Error('Route endpoints are too far from the requested coordinates.');}
export function routingKey(from:RoutePoint,to:RoutePoint,profile:RouteProfile,options:RoadRouteOptions={}):string{const q=(n:number)=>n.toFixed(6),policy=JSON.stringify({objective:options.objective??'FASTEST',avoid:options.avoid??null,lab:options.lab??null,vehicle:options.vehicle?{id:options.vehicle.id,powertrain:options.vehicle.powertrain,efficiency:options.vehicle.efficiency}:null});let h=2166136261;for(let i=0;i<policy.length;i++)h=Math.imul(h^policy.charCodeAt(i),16777619);return`route-v${options.avoid?.stateRoutesOnly||options.avoid?.localRoadsOnly||options.avoid?.avoidStateRoutes?3:2}:${profile}:${q(from.lat)},${q(from.lon)}:${q(to.lat)},${q(to.lon)}:${(h>>>0).toString(36)}`;}
export async function fetchBoundedJson<T>(input: RequestInfo | URL, init: RequestInit = {}, maxBytes = 2 * 1024 * 1024, timeoutMs = 12_000): Promise<{data:T; response:Response}> {
  const controller = new AbortController();
  const upstream = init.signal;
  const abort = () => controller.abort(upstream?.reason);
  if (upstream?.aborted) abort();
  else upstream?.addEventListener('abort', abort, {once:true});
  const timer = setTimeout(() => controller.abort(new Error('Request timed out.')), Math.max(250, timeoutMs));
  try {
    const response = await fetch(input, {...init, signal:controller.signal});
    if (!response.ok) {
      let message = `Request failed (HTTP ${response.status}).`;
      if (response.headers.get('content-type')?.includes('json')) {
        try {
          const body = await readBounded(new Response(response.body, {headers:response.headers}), 8192);
          const details = JSON.parse(new TextDecoder().decode(body));
          if (typeof details?.message === 'string' && details.message.trim().length > 0) message = details.message.trim().slice(0, 300);
        } catch { /* HTTP status is an honest fallback */ }
      } else await response.body?.cancel().catch(() => undefined);
      throw new Error(message);
    }
    const bytes = await readBounded(response, maxBytes);
    let data: T;
    try { data = JSON.parse(new TextDecoder().decode(bytes)) as T; }
    catch { throw new Error('Provider returned invalid JSON.'); }
    return { data, response };
  } finally {
    clearTimeout(timer);
    upstream?.removeEventListener('abort', abort);
  }
}

/** Contemporary route comparison starts on different carriageways at the Golden seam.
 * Keep it released for simulation only until a field-confirmed approach resolves it. */
export function hasUnverifiedGoldenApproach(shards?: readonly string[]): boolean {
  return Boolean(shards && shards.length > 1 && shards.includes('golden-approach-center'));
}

/** Routes that may drive live guidance: detailed road routes, plus offline routes that declare an honest guidance level. */
const detailedRoute = (route: ComputedRoute | null | undefined): boolean => isDetailedRoadRoute(route);
export function isGuidableRoute(route: ComputedRoute | null | undefined): route is ComputedRoute {
  // Historical cached overview routes may be marked HIGHWAY. Generalized geometry cannot
  // validate a live turn, ramp or arrival; it remains available to inspect and simulate.
  const algorithm = route?.diagnostics?.algorithm;
  if (algorithm === 'NA_ROADNET_ASTAR' || algorithm === 'HYBRID_STREET_HWY' || algorithm === 'PRISEC_ASTAR') return false;
  if (algorithm === 'WNG_EDGE_ASTAR' && hasUnverifiedGoldenApproach(route?.diagnostics?.sourceShards)) return false;
  if (detailedRoute(route)) return true;
  if (!route || route.kind !== 'GRAPH' || !route.diagnostics) return false;
  const level = route.diagnostics.guidanceLevel;
  return (level === 'STREET' || level === 'HIGHWAY') && route.pointCount >= 2 && route.polyline.length >= route.pointCount * 4 && route.maneuvers.length >= 2;
}
export function guidanceLabel(route: ComputedRoute | null | undefined): string {
  if (!isGuidableRoute(route)) return 'Planning Preview';
  if (detailedRoute(route)) return 'Route Overview';
  return route.diagnostics?.guidanceLevel === 'HIGHWAY' ? 'Highway-level Route' : 'Offline Street Route';
}
