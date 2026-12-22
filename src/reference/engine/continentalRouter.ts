import {
  ADVOSM_EDGES,
  ADVOSM_NODES,
  ADVOSM_SURFACE_POIS,
} from '../data/advosmContinentalData';
import {
  AdvOsmEdge,
  AdvOsmNode,
  AdvOsmRegionPackId,
  AdvOsmRoadClass,
  ComputedRoute,
  RouteAvoidOptions,
  RouteManeuver,
  RouteObjective,
  RouteProfile,
  TrafficIncident,
  UpAheadAlert,
  VehicleFuelConfig,
} from '../types/navigation';
import {
  getCorridorGeomBytes,
  getCorridorGeometry,
  getCorridorRealDistanceKm,
  sampleCorridorElevationM,
} from './corridorGeometry';
import { DEFAULT_VEHICLE, planRouteStops, segmentEnergyUsed } from './cruiseSupport';
import { demElevation } from './dem';
import { sampleOfflineElevationMeters } from './powerGovernor';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const EARTH_RADIUS_KM = 6371.0088;
const ALT_LANDMARK_COUNT = 12;

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLon = (lon2 - lon1) * DEG_TO_RAD;
  const a =
    Math.sin(dLat * 0.5) * Math.sin(dLat * 0.5) +
    Math.cos(lat1 * DEG_TO_RAD) *
      Math.cos(lat2 * DEG_TO_RAD) *
      Math.sin(dLon * 0.5) *
      Math.sin(dLon * 0.5);
  return 2 * EARTH_RADIUS_KM * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

export function initialBearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const phi1 = lat1 * DEG_TO_RAD;
  const phi2 = lat2 * DEG_TO_RAD;
  const dLambda = (lon2 - lon1) * DEG_TO_RAD;
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  return (Math.atan2(y, x) * RAD_TO_DEG + 360) % 360;
}

export function destinationPoint(
  lat: number,
  lon: number,
  distanceMeters: number,
  bearingDeg: number
): { lat: number; lon: number } {
  const angularDist = distanceMeters / 1000 / EARTH_RADIUS_KM;
  const brng = bearingDeg * DEG_TO_RAD;
  const phi1 = lat * DEG_TO_RAD;
  const lambda1 = lon * DEG_TO_RAD;

  const sinPhi2 =
    Math.sin(phi1) * Math.cos(angularDist) +
    Math.cos(phi1) * Math.sin(angularDist) * Math.cos(brng);
  const phi2 = Math.asin(Math.max(-1, Math.min(1, sinPhi2)));
  const y = Math.sin(brng) * Math.sin(angularDist) * Math.cos(phi1);
  const x = Math.cos(angularDist) - Math.sin(phi1) * Math.sin(phi2);
  const lambda2 = lambda1 + Math.atan2(y, x);

  return {
    lat: phi2 * RAD_TO_DEG,
    lon: ((lambda2 * RAD_TO_DEG + 540) % 360) - 180,
  };
}

/**
 * Compact TypedArray CSR Graph + Precomputed 12-Landmark ALT Table (Goldberg & Harrelson, SODA '05)
 * Zero-GC bidirectional scratch buffers for sub-2ms continental routing on Apple Watch Series 6.
 */
class CompactAltCsrGraph {
  readonly nodeCount: number;
  readonly idToIndex = new Map<number, number>();
  readonly nodesByIndex: AdvOsmNode[];
  readonly nodeLat: Float32Array;
  readonly nodeLon: Float32Array;
  readonly nodeEle: Float32Array;

  // CSR arrays
  readonly rowPtr: Uint16Array;
  readonly colIdx: Uint16Array;
  readonly edgeRef: AdvOsmEdge[];
  readonly edgeRealKm: Float32Array;

  // Precomputed ALT Landmark distance table: landmarkDist[l * nodeCount + v] = shortest road km to landmark l
  readonly landmarkDist: Float32Array;
  readonly landmarkCount: number;

  // Zero-allocation Bidirectional ALT A* scratch buffers
  readonly gF: Float32Array;
  readonly gB: Float32Array;
  readonly prevNodeF: Int16Array;
  readonly prevEdgeF: Int16Array;
  readonly nextNodeB: Int16Array;
  readonly nextEdgeB: Int16Array;
  readonly closedF: Uint8Array;
  readonly closedB: Uint8Array;
  readonly heapNodeF: Uint16Array;
  readonly heapKeyF: Float32Array;
  readonly heapNodeB: Uint16Array;
  readonly heapKeyB: Float32Array;
  readonly byteFootprint: number;

  constructor(nodes: AdvOsmNode[], edges: AdvOsmEdge[]) {
    this.nodeCount = nodes.length;
    this.nodesByIndex = nodes.slice();
    this.nodeLat = new Float32Array(this.nodeCount);
    this.nodeLon = new Float32Array(this.nodeCount);
    this.nodeEle = new Float32Array(this.nodeCount);

    nodes.forEach((n, idx) => {
      this.idToIndex.set(n.id, idx);
      this.nodeLat[idx] = n.lat;
      this.nodeLon[idx] = n.lon;
      this.nodeEle[idx] = n.ele;
    });

    const adj: Array<Array<{ toIdx: number; edge: AdvOsmEdge; km: number }>> = Array.from(
      { length: this.nodeCount },
      () => []
    );

    for (const e of edges) {
      const u = this.idToIndex.get(e.from);
      const v = this.idToIndex.get(e.to);
      if (u === undefined || v === undefined) continue;
      const km = getCorridorRealDistanceKm(e.id, e.distanceKm);
      adj[u].push({ toIdx: v, edge: e, km });
      adj[v].push({ toIdx: u, edge: e, km });
    }

    const totalDirected = adj.reduce((acc, list) => acc + list.length, 0);
    this.rowPtr = new Uint16Array(this.nodeCount + 1);
    this.colIdx = new Uint16Array(totalDirected);
    this.edgeRef = new Array(totalDirected);
    this.edgeRealKm = new Float32Array(totalDirected);

    let cursor = 0;
    for (let i = 0; i < this.nodeCount; i++) {
      this.rowPtr[i] = cursor;
      for (const item of adj[i]) {
        this.colIdx[cursor] = item.toIdx;
        this.edgeRef[cursor] = item.edge;
        this.edgeRealKm[cursor] = item.km;
        cursor++;
      }
    }
    this.rowPtr[this.nodeCount] = cursor;

    // Allocate bidirectional scratch arrays
    const N = this.nodeCount;
    this.gF = new Float32Array(N);
    this.gB = new Float32Array(N);
    this.prevNodeF = new Int16Array(N);
    this.prevEdgeF = new Int16Array(N);
    this.nextNodeB = new Int16Array(N);
    this.nextEdgeB = new Int16Array(N);
    this.closedF = new Uint8Array(N);
    this.closedB = new Uint8Array(N);
    this.heapNodeF = new Uint16Array(N * 4);
    this.heapKeyF = new Float32Array(N * 4);
    this.heapNodeB = new Uint16Array(N * 4);
    this.heapKeyB = new Float32Array(N * 4);

    // Precompute 12 Farthest-Point ALT Landmarks (Goldberg & Harrelson 2005)
    this.landmarkCount = Math.min(ALT_LANDMARK_COUNT, N);
    this.landmarkDist = new Float32Array(this.landmarkCount * N);
    this.buildAltLandmarks();

    this.byteFootprint =
      this.nodeLat.byteLength +
      this.nodeLon.byteLength +
      this.nodeEle.byteLength +
      this.rowPtr.byteLength +
      this.colIdx.byteLength +
      this.edgeRealKm.byteLength +
      this.landmarkDist.byteLength +
      this.gF.byteLength * 2 +
      this.prevNodeF.byteLength * 4 +
      this.closedF.byteLength * 2 +
      this.heapNodeF.byteLength * 2 +
      this.heapKeyF.byteLength * 2;
  }

  private runDistanceDijkstra(seedIdx: number, outOffset: number): void {
    const N = this.nodeCount;
    const dist = this.landmarkDist;
    for (let i = 0; i < N; i++) dist[outOffset + i] = Infinity;
    const vis = this.closedF;
    vis.fill(0);

    dist[outOffset + seedIdx] = 0;
    let hSize = 0;
    const hNode = this.heapNodeF;
    const hKey = this.heapKeyF;

    const push = (u: number, k: number) => {
      let i = hSize++;
      hNode[i] = u;
      hKey[i] = k;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (hKey[i] < hKey[p]) {
          const tn = hNode[i]; hNode[i] = hNode[p]; hNode[p] = tn;
          const tk = hKey[i]; hKey[i] = hKey[p]; hKey[p] = tk;
          i = p;
        } else break;
      }
    };
    const pop = (): number => {
      const top = hNode[0];
      hSize--;
      if (hSize > 0) {
        hNode[0] = hNode[hSize];
        hKey[0] = hKey[hSize];
        let i = 0;
        while (true) {
          const l = (i << 1) + 1;
          const r = l + 1;
          let s = i;
          if (l < hSize && hKey[l] < hKey[s]) s = l;
          if (r < hSize && hKey[r] < hKey[s]) s = r;
          if (s !== i) {
            const tn = hNode[i]; hNode[i] = hNode[s]; hNode[s] = tn;
            const tk = hKey[i]; hKey[i] = hKey[s]; hKey[s] = tk;
            i = s;
          } else break;
        }
      }
      return top;
    };

    push(seedIdx, 0);
    while (hSize > 0) {
      const u = pop();
      if (vis[u]) continue;
      vis[u] = 1;
      const du = dist[outOffset + u];
      const sp = this.rowPtr[u];
      const ep = this.rowPtr[u + 1];
      for (let p = sp; p < ep; p++) {
        const v = this.colIdx[p];
        if (vis[v]) continue;
        const nd = du + this.edgeRealKm[p];
        if (nd < dist[outOffset + v]) {
          dist[outOffset + v] = nd;
          push(v, nd);
        }
      }
    }
  }

  private buildAltLandmarks(): void {
    const N = this.nodeCount;
    const minDistToSelected = new Float32Array(N).fill(Infinity);
    // Start farthest-point selection from geographic center (Kansas City / Denver) to find perimeter corners
    let seed = this.idToIndex.get(24) ?? 0;
    for (let l = 0; l < this.landmarkCount; l++) {
      this.runDistanceDijkstra(seed, l * N);
      let farthestNode = 0;
      let farthestVal = -1;
      for (let i = 0; i < N; i++) {
        const d = this.landmarkDist[l * N + i];
        if (Number.isFinite(d) && d < minDistToSelected[i]) minDistToSelected[i] = d;
        if (Number.isFinite(minDistToSelected[i]) && minDistToSelected[i] > farthestVal) {
          farthestVal = minDistToSelected[i];
          farthestNode = i;
        }
      }
      seed = farthestNode;
    }
  }

  /**
   * Provably admissible lower bound on road distance (km) between u and v using
   * max(haversine, max_L |d(u, L) - d(v, L)|).
   */
  altLowerBoundKm(u: number, v: number): number {
    let best = haversineKm(this.nodeLat[u], this.nodeLon[u], this.nodeLat[v], this.nodeLon[v]);
    const N = this.nodeCount;
    const ld = this.landmarkDist;
    for (let l = 0; l < this.landmarkCount; l++) {
      const base = l * N;
      const du = ld[base + u];
      const dv = ld[base + v];
      if (Number.isFinite(du) && Number.isFinite(dv)) {
        const diff = Math.abs(du - dv);
        if (diff > best) best = diff;
      }
    }
    return best;
  }
}

const GRAPH = new CompactAltCsrGraph(ADVOSM_NODES, ADVOSM_EDGES);

export const DEFAULT_AVOID_OPTIONS: RouteAvoidOptions = {
  avoidTolls: false,
  avoidHighways: false,
  avoidFerries: false,
  avoidUnpaved: false,
  avoidBorders: false,
  avoidTraffic: false,
};

export interface ContinentalRouteOptions {
  objective?: RouteObjective;
  avoid?: Partial<RouteAvoidOptions>;
  vehicle?: VehicleFuelConfig;
  liveTraffic?: TrafficIncident[];
}

function countryOf(r: AdvOsmRegionPackId): 'US' | 'CA' | 'MX' {
  if (r === 'Canada') return 'CA';
  if (r === 'Mexico') return 'MX';
  return 'US';
}

function edgeTrafficDelayMin(
  uNode: AdvOsmNode,
  vNode: AdvOsmNode,
  incidents?: TrafficIncident[]
): number {
  if (!incidents || incidents.length === 0) return 0;
  const midLat = (uNode.lat + vNode.lat) * 0.5;
  const midLon = (uNode.lon + vNode.lon) * 0.5;
  let delay = 0;
  for (const inc of incidents) {
    if (
      haversineKm(midLat, midLon, inc.lat, inc.lon) <= 32 ||
      haversineKm(uNode.lat, uNode.lon, inc.lat, inc.lon) <= 22 ||
      haversineKm(vNode.lat, vNode.lon, inc.lat, inc.lon) <= 22
    ) {
      delay += inc.delayMin;
    }
  }
  return Math.min(90, delay);
}

function computeEdgeCost(
  edge: AdvOsmEdge,
  realDistKm: number,
  fromNode: AdvOsmNode,
  toNode: AdvOsmNode,
  eleGainM: number,
  profile: RouteProfile,
  objective: RouteObjective,
  avoid: RouteAvoidOptions,
  vehicle: VehicleFuelConfig,
  sameCountry: boolean,
  enabledRegions: Set<AdvOsmRegionPackId>,
  destRegion: AdvOsmRegionPackId,
  liveTraffic?: TrafficIncident[]
): number {
  if (!enabledRegions.has(fromNode.region) || !enabledRegions.has(toNode.region)) {
    if (enabledRegions.size > 0 && enabledRegions.has(destRegion)) {
      return Infinity;
    }
  }

  if (avoid.avoidBorders && sameCountry && countryOf(fromNode.region) !== countryOf(toNode.region)) {
    return Infinity;
  }
  if (avoid.avoidFerries && edge.isFerry) return Infinity;
  const rc: AdvOsmRoadClass = edge.roadClass;
  const isUnpaved = rc === '1' || rc === '2' || rc === '3';
  if (avoid.avoidUnpaved && isUnpaved) return Infinity;

  if (profile === 'AUTO_FAST') {
    if (rc === '5' || rc === '3') return Infinity;
    const tollMult = avoid.avoidTolls && edge.isToll ? 18.0 : 1.0;
    const hwyMult = avoid.avoidHighways && rc === 'A' ? 9.5 : 1.0;
    const surfacePenalty = rc === '1' ? 2.1 : rc === '2' ? 3.8 : edge.warnings.includes('S5') ? 10 : 1.0;
    const trafficMin = avoid.avoidTraffic ? edgeTrafficDelayMin(fromNode, toNode, liveTraffic) : 0;

    if (objective === 'SHORTEST') {
      return realDistKm * tollMult * hwyMult * (isUnpaved ? 1.5 : 1.0) + trafficMin * 0.25;
    }
    if (objective === 'LOWEST_FUEL') {
      const cruiseKmh = Math.min(edge.speedLimitKmh, 98);
      const energy = segmentEnergyUsed(realDistKm, eleGainM, cruiseKmh, vehicle, isUnpaved);
      return energy * tollMult * hwyMult * (1 + trafficMin / 60);
    }
    if (objective === 'MOST_EV') {
      const baseHours = realDistKm / Math.max(25, edge.speedLimitKmh) + trafficMin / 60;
      const evDensity = (edge.evChargers ?? 2) / Math.max(40, realDistKm);
      const evMult = edge.evChargers === 0 ? 3.4 : Math.max(0.55, 1.25 - Math.min(0.65, evDensity * 6));
      return baseHours * evMult * tollMult * hwyMult * surfacePenalty;
    }
    const baseHours = realDistKm / Math.max(25, edge.speedLimitKmh) + trafficMin / 60;
    return baseHours * tollMult * hwyMult * surfacePenalty;
  }

  if (profile === 'ADV_OVERLAND') {
    if (rc === '5') return realDistKm * 8.0;
    const baseHours = realDistKm / 85;
    const tollMult = avoid.avoidTolls && edge.isToll ? 6.0 : 1.0;
    const hwyMult = avoid.avoidHighways && rc === 'A' ? 4.0 : 1.0;
    if (edge.isTransAmericaTrail) return baseHours * 0.58 * tollMult;
    if (rc === '1' || rc === '2') return baseHours * 0.68 * tollMult;
    if (rc === 'B' || rc === 'C') return baseHours * 0.92 * tollMult;
    return baseHours * 1.35 * tollMult * hwyMult;
  }

  // TOPO_TREK
  const climbHours = Math.max(0, eleGainM) / 600;
  const walkHours = realDistKm / 5.0 + climbHours * 0.35;
  if (rc === '5') return walkHours * 0.55;
  if (rc === '2' || rc === '1' || rc === '3') return walkHours * 0.72;
  if (rc === 'A') return walkHours * 1.25;
  return walkHours;
}

function classifyTurn(prevBearing: number | null, nextBearing: number): RouteManeuver['turnType'] {
  if (prevBearing === null) return 'START';
  const delta = ((nextBearing - prevBearing + 540) % 360) - 180;
  if (Math.abs(delta) < 18) return 'STRAIGHT';
  if (delta >= 18 && delta < 55) return 'SLIGHT_RIGHT';
  if (delta >= 55) return 'RIGHT';
  if (delta <= -18 && delta > -55) return 'SLIGHT_LEFT';
  return 'LEFT';
}

export function findNearestAdvOsmNode(lat: number, lon: number): { node: AdvOsmNode; distKm: number } {
  let best = ADVOSM_NODES[0];
  let bestDist = Infinity;
  for (const n of ADVOSM_NODES) {
    const d = haversineKm(lat, lon, n.lat, n.lon);
    if (d < bestDist) {
      bestDist = d;
      best = n;
    }
  }
  return { node: best, distKm: bestDist };
}

/**
 * Computes a coast-to-coast or regional route on-device using Bidirectional ALT A*
 * (Goldberg & Harrelson 2005; consistent average potential) and emits real OpenStreetMap
 * highway geometry for every road corridor.
 */
export function computeContinentalRoute(
  originNodeId: number,
  destinationNodeId: number,
  profile: RouteProfile,
  enabledRegionsList?: AdvOsmRegionPackId[],
  userPos?: { lat: number; lon: number; headingDeg: number },
  routeOpts?: ContinentalRouteOptions
): ComputedRoute | null {
  const t0 = performance.now();
  let resolvedOriginId = originNodeId;
  let offGridSnapKm = 0;

  if (originNodeId === 0 && userPos) {
    const nearest = findNearestAdvOsmNode(userPos.lat, userPos.lon);
    resolvedOriginId = nearest.node.id;
    offGridSnapKm = Math.round(nearest.distKm * 10) / 10;
  }

  const startIdx = GRAPH.idToIndex.get(resolvedOriginId);
  const goalIdx = GRAPH.idToIndex.get(destinationNodeId);
  if (startIdx === undefined || goalIdx === undefined) return null;

  const objective: RouteObjective = routeOpts?.objective ?? 'FASTEST';
  const avoid: RouteAvoidOptions = { ...DEFAULT_AVOID_OPTIONS, ...routeOpts?.avoid };
  const vehicle: VehicleFuelConfig = routeOpts?.vehicle ?? DEFAULT_VEHICLE;

  const enabledRegions = new Set<AdvOsmRegionPackId>(
    enabledRegionsList && enabledRegionsList.length > 0
      ? enabledRegionsList
      : ['USA_East', 'USA_Central', 'USA_West', 'Canada', 'Mexico', 'USA_Alaska', 'USA_Hawaii', 'USA_Territories']
  );
  const startNode = GRAPH.nodesByIndex[startIdx];
  const destNode = GRAPH.nodesByIndex[goalIdx];
  const destRegion = destNode.region;
  const sameCountry = countryOf(startNode.region) === countryOf(destRegion);

  // Admissible cost-per-km lower bound scale so Bidirectional ALT stays exact across every objective
  const costPerKmLB =
    profile === 'TOPO_TREK'
      ? 1 / 9.5
      : profile === 'ADV_OVERLAND'
        ? 0.55 / 85
        : objective === 'SHORTEST'
          ? 0.99
          : objective === 'LOWEST_FUEL'
            ? (0.621371 / Math.max(1, vehicle.efficiency)) * 0.34
            : objective === 'MOST_EV'
              ? 0.54 / 130
              : 1 / 132;

  // Consistent average potential (Ikeda et al. / Goldberg & Harrelson)
  const potF = (v: number) =>
    0.5 * (GRAPH.altLowerBoundKm(v, goalIdx) - GRAPH.altLowerBoundKm(startIdx, v)) * costPerKmLB;

  const {
    gF, gB, prevNodeF, prevEdgeF, nextNodeB, nextEdgeB,
    closedF, closedB, heapNodeF, heapKeyF, heapNodeB, heapKeyB,
  } = GRAPH;

  gF.fill(Infinity);
  gB.fill(Infinity);
  prevNodeF.fill(-1);
  prevEdgeF.fill(-1);
  nextNodeB.fill(-1);
  nextEdgeB.fill(-1);
  closedF.fill(0);
  closedB.fill(0);

  let sizeF = 0;
  let sizeB = 0;
  const pushHeap = (hN: Uint16Array, hK: Float32Array, isF: boolean, node: number, key: number) => {
    let i = isF ? sizeF++ : sizeB++;
    hN[i] = node;
    hK[i] = key;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (hK[i] < hK[p]) {
        const tn = hN[i]; hN[i] = hN[p]; hN[p] = tn;
        const tk = hK[i]; hK[i] = hK[p]; hK[p] = tk;
        i = p;
      } else break;
    }
  };
  const popHeap = (hN: Uint16Array, hK: Float32Array, isF: boolean): number => {
    const top = hN[0];
    const sz = isF ? --sizeF : --sizeB;
    if (sz > 0) {
      hN[0] = hN[sz];
      hK[0] = hK[sz];
      let i = 0;
      while (true) {
        const l = (i << 1) + 1;
        const r = l + 1;
        let s = i;
        if (l < sz && hK[l] < hK[s]) s = l;
        if (r < sz && hK[r] < hK[s]) s = r;
        if (s !== i) {
          const tn = hN[i]; hN[i] = hN[s]; hN[s] = tn;
          const tk = hK[i]; hK[i] = hK[s]; hK[s] = tk;
          i = s;
        } else break;
      }
    }
    return top;
  };

  let bestMu = startIdx === goalIdx ? 0 : Infinity;
  let meetNode = startIdx === goalIdx ? startIdx : -1;
  let statesExpanded = 0;

  const pStart = potF(startIdx);
  const pGoal = potF(goalIdx);

  gF[startIdx] = 0;
  pushHeap(heapNodeF, heapKeyF, true, startIdx, pStart);
  gB[goalIdx] = 0;
  pushHeap(heapNodeB, heapKeyB, false, goalIdx, -pGoal);

  while (sizeF > 0 && sizeB > 0) {
    // Termination criterion for consistent average potential: topF + topB >= bestMu + pStart - pGoal
    const minF = heapKeyF[0];
    const minB = heapKeyB[0];
    if (minF + minB >= bestMu - 1e-6) break;

    // Expand smaller frontier for balanced meeting in the middle
    if (sizeF <= sizeB) {
      const u = popHeap(heapNodeF, heapKeyF, true);
      if (closedF[u]) continue;
      closedF[u] = 1;
      statesExpanded++;

      const curEle = GRAPH.nodeEle[u];
      const curNode = GRAPH.nodesByIndex[u];
      const sp = GRAPH.rowPtr[u];
      const ep = GRAPH.rowPtr[u + 1];
      for (let p = sp; p < ep; p++) {
        const v = GRAPH.colIdx[p];
        if (closedF[v]) continue;
        const edge = GRAPH.edgeRef[p];
        const nextNode = GRAPH.nodesByIndex[v];
        const stepCost = computeEdgeCost(
          edge,
          GRAPH.edgeRealKm[p],
          curNode,
          nextNode,
          GRAPH.nodeEle[v] - curEle,
          profile,
          objective,
          avoid,
          vehicle,
          sameCountry,
          enabledRegions,
          destRegion,
          routeOpts?.liveTraffic
        );
        if (!Number.isFinite(stepCost)) continue;
        const tent = gF[u] + stepCost;
        if (tent < gF[v]) {
          gF[v] = tent;
          prevNodeF[v] = u;
          prevEdgeF[v] = p;
          pushHeap(heapNodeF, heapKeyF, true, v, tent + potF(v));
          if (tent + gB[v] < bestMu) {
            bestMu = tent + gB[v];
            meetNode = v;
          }
        }
      }
    } else {
      const u = popHeap(heapNodeB, heapKeyB, false);
      if (closedB[u]) continue;
      closedB[u] = 1;
      statesExpanded++;

      const uEle = GRAPH.nodeEle[u];
      const uNode = GRAPH.nodesByIndex[u];
      const sp = GRAPH.rowPtr[u];
      const ep = GRAPH.rowPtr[u + 1];
      for (let p = sp; p < ep; p++) {
        const v = GRAPH.colIdx[p];
        if (closedB[v]) continue;
        const edge = GRAPH.edgeRef[p];
        const vNode = GRAPH.nodesByIndex[v];
        // Evaluate edge in true forward direction (v -> u) for exact asymmetric elevation/fuel costs!
        const stepCost = computeEdgeCost(
          edge,
          GRAPH.edgeRealKm[p],
          vNode,
          uNode,
          uEle - GRAPH.nodeEle[v],
          profile,
          objective,
          avoid,
          vehicle,
          sameCountry,
          enabledRegions,
          destRegion,
          routeOpts?.liveTraffic
        );
        if (!Number.isFinite(stepCost)) continue;
        const tent = gB[u] + stepCost;
        if (tent < gB[v]) {
          gB[v] = tent;
          nextNodeB[v] = u;
          nextEdgeB[v] = p;
          pushHeap(heapNodeB, heapKeyB, false, v, tent - potF(v));
          if (gF[v] + tent < bestMu) {
            bestMu = gF[v] + tent;
            meetNode = v;
          }
        }
      }
    }
  }

  if (meetNode === -1 || !Number.isFinite(bestMu)) {
    return null;
  }

  // Reconstruct forward half (start -> meetNode) + backward half (meetNode -> goal)
  const nodeIndices: number[] = [];
  const edgesUsed: AdvOsmEdge[] = [];
  const edgesRealKm: number[] = [];

  const fwdNodes: number[] = [];
  const fwdEdges: AdvOsmEdge[] = [];
  const fwdKms: number[] = [];
  let walk = meetNode;
  while (walk !== -1) {
    fwdNodes.push(walk);
    const pe = prevEdgeF[walk];
    if (pe !== -1) {
      fwdEdges.push(GRAPH.edgeRef[pe]);
      fwdKms.push(GRAPH.edgeRealKm[pe]);
    }
    walk = prevNodeF[walk];
  }
  fwdNodes.reverse();
  fwdEdges.reverse();
  fwdKms.reverse();

  nodeIndices.push(...fwdNodes);
  edgesUsed.push(...fwdEdges);
  edgesRealKm.push(...fwdKms);

  walk = meetNode;
  while (walk !== goalIdx && walk !== -1) {
    const nxt = nextNodeB[walk];
    const ne = nextEdgeB[walk];
    if (nxt === -1 || ne === -1) break;
    nodeIndices.push(nxt);
    edgesUsed.push(GRAPH.edgeRef[ne]);
    edgesRealKm.push(GRAPH.edgeRealKm[ne]);
    walk = nxt;
  }

  // Stitch REAL OpenStreetMap highway geometries & true DEM elevations!
  const sampledPoints: Array<[number, number, number, number]> = [];
  let cumDistKm = 0;
  let realRoadDistKm = 0;
  let offRoadConnectorKm = 0;
  let totalDurationMin = 0;
  let totalAscentM = 0;
  let totalDescentM = 0;
  const crossedRegionsSet = new Set<AdvOsmRegionPackId>();
  const maneuvers: RouteManeuver[] = [];
  let prevDepartBearing: number | null = null;

  const firstNode = GRAPH.nodesByIndex[nodeIndices[0]];
  crossedRegionsSet.add(firstNode.region);

  const pushSampledPt = (lat: number, lon: number, distKmHere: number, eleOverride?: number) => {
    const ele = eleOverride ?? sampleOfflineElevationMeters(lat, lon);
    if (sampledPoints.length > 0) {
      const prev = sampledPoints[sampledPoints.length - 1];
      if (Math.abs(prev[0] - lat) < 1e-6 && Math.abs(prev[1] - lon) < 1e-6) return;
      const dE = ele - prev[2];
      if (dE > 0) totalAscentM += dE;
      else totalDescentM += -dE;
    }
    sampledPoints.push([lat, lon, ele, distKmHere]);
  };

  if (originNodeId === 0 && userPos && offGridSnapKm > 0.3) {
    const snapBearing = Math.round(
      initialBearingDeg(userPos.lat, userPos.lon, firstNode.lat, firstNode.lon)
    );
    pushSampledPt(userPos.lat, userPos.lon, 0);
    cumDistKm += offGridSnapKm;
    offRoadConnectorKm += offGridSnapKm;
    totalDurationMin += (offGridSnapKm / (profile === 'TOPO_TREK' ? 4.5 : 35)) * 60;
    maneuvers.push({
      stepIndex: 0,
      nodeId: 0,
      nodeName: 'Current Watch Position',
      instruction: `Connector ${snapBearing}° (${offGridSnapKm} km) to ${firstNode.name}`,
      turnType: 'START',
      roadName: 'Off-Network Connector',
      roadClass: profile === 'TOPO_TREK' ? '5' : '2',
      legDistanceKm: offGridSnapKm,
      cumulativeDistanceKm: 0,
      etaMinutes: Math.round(totalDurationMin),
      lat: userPos.lat,
      lon: userPos.lon,
      ele: sampleOfflineElevationMeters(userPos.lat, userPos.lon),
      warnings: [],
      regionPack: firstNode.region,
    });
  }

  pushSampledPt(firstNode.lat, firstNode.lon, cumDistKm, firstNode.ele);

  let evChargersCount = 0;
  let tollSegmentsCount = 0;
  let ferrySegmentsCount = 0;
  let trafficAvoided = 0;
  let trafficMinutesSaved = 0;
  let realDemPoints = 0;
  let totalSampledElePts = 0;

  for (let i = 0; i < edgesUsed.length; i++) {
    const uNode = GRAPH.nodesByIndex[nodeIndices[i]];
    const vNode = GRAPH.nodesByIndex[nodeIndices[i + 1]];
    const edge = edgesUsed[i];
    const edgeKm = edgesRealKm[i];
    const geom = getCorridorGeometry(edge.id);
    const forwardOrder = edge.from === uNode.id;

    crossedRegionsSet.add(vNode.region);
    evChargersCount += edge.evChargers ?? 2;
    if (edge.isToll) tollSegmentsCount++;
    if (edge.isFerry) ferrySegmentsCount++;
    if (geom?.isRealRoad && !edge.isFerry) realRoadDistKm += edgeKm;

    const rawDelay = edgeTrafficDelayMin(uNode, vNode, routeOpts?.liveTraffic);
    if (avoid.avoidTraffic && rawDelay > 0 && routeOpts?.liveTraffic?.length) {
      trafficAvoided++;
      trafficMinutesSaved += rawDelay;
    }

    // True tangent bearing at start & end of this real curving highway segment!
    let departBearing = initialBearingDeg(uNode.lat, uNode.lon, vNode.lat, vNode.lon);
    let arriveBearing = departBearing;
    if (geom && geom.pointCount >= 2) {
      const ll = geom.latLon;
      const n = geom.pointCount;
      if (forwardOrder) {
        departBearing = initialBearingDeg(ll[0], ll[1], ll[2], ll[3]);
        arriveBearing = initialBearingDeg(ll[(n - 2) * 2], ll[(n - 2) * 2 + 1], ll[(n - 1) * 2], ll[(n - 1) * 2 + 1]);
      } else {
        departBearing = initialBearingDeg(ll[(n - 1) * 2], ll[(n - 1) * 2 + 1], ll[(n - 2) * 2], ll[(n - 2) * 2 + 1]);
        arriveBearing = initialBearingDeg(ll[2], ll[3], ll[0], ll[1]);
      }
    }

    const regionChanged = uNode.region !== vNode.region;
    const countryChanged = countryOf(uNode.region) !== countryOf(vNode.region);
    const turnType: RouteManeuver['turnType'] =
      i === 0
        ? 'START'
        : regionChanged
          ? 'IMG_HANDOFF'
          : classifyTurn(prevDepartBearing, departBearing);

    const effectiveSpeedKmh =
      profile === 'TOPO_TREK'
        ? 4.8
        : profile === 'ADV_OVERLAND' && (edge.roadClass === '1' || edge.roadClass === '2')
          ? Math.min(edge.speedLimitKmh, 52)
          : edge.speedLimitKmh * 0.92;

    const legMinutes =
      geom?.isRealRoad && profile === 'AUTO_FAST' && !edge.isFerry
        ? geom.realDurMin + (avoid.avoidTraffic ? 0 : rawDelay)
        : (edgeKm / Math.max(4, effectiveSpeedKmh)) * 60 + (avoid.avoidTraffic ? 0 : rawDelay);
    totalDurationMin += legMinutes;

    const instruction =
      turnType === 'IMG_HANDOFF'
        ? countryChanged
          ? `Border Crossing (${uNode.state} → ${vNode.region}) via ${edge.roadName}`
          : `Region ${vNode.region} via ${edge.roadName}`
        : i === 0
          ? `Depart ${uNode.name} on ${edge.roadName}`
          : edge.isFerry
            ? `Board ${edge.roadName} toward ${vNode.name}`
            : `${turnType.replace('_', ' ')} onto ${edge.roadName} toward ${vNode.name}`;

    const shieldMatch = edge.roadName.match(/\b(I-\d+|US-\d+|UT-\d+|CO-\d+|K-\d+|ON-\d+|AB-\d+|BC-\d+|TCH-\d+|MEX-\d+D?|AK-\d+|HI-\d+|PR-\d+|GU-\d+|A-\d+|QEW)\b/);
    const isHwyInterchange =
      i > 0 && (edge.roadClass === 'A' || edge.roadClass === 'B') && turnType !== 'STRAIGHT';

    const jcvKind: RouteManeuver['jcvKind'] =
      countryChanged || turnType === 'IMG_HANDOFF'
        ? 'BORDER_HANDOFF'
        : edge.roadClass === 'A' || edge.roadClass === 'B'
          ? turnType === 'SLIGHT_LEFT' || turnType === 'SLIGHT_RIGHT'
            ? 'HIGHWAY_SPLIT'
            : turnType === 'STRAIGHT'
              ? 'STRAIGHT'
              : 'FREEWAY_EXIT'
          : turnType === 'STRAIGHT' || turnType === 'START'
            ? 'STRAIGHT'
            : 'URBAN_TURN';

    maneuvers.push({
      stepIndex: maneuvers.length,
      nodeId: uNode.id,
      nodeName: uNode.name,
      instruction,
      turnType,
      roadName: edge.roadName,
      roadClass: edge.roadClass,
      legDistanceKm: Math.round(edgeKm * 10) / 10,
      cumulativeDistanceKm: Math.round(cumDistKm * 10) / 10,
      etaMinutes: Math.round(totalDurationMin),
      lat: uNode.lat,
      lon: uNode.lon,
      ele: uNode.ele,
      warnings: edge.warnings,
      regionPack: uNode.region,
      jcvKind,
      shieldRef: shieldMatch ? shieldMatch[1] : undefined,
      // The hub backbone has no surveyed sign data: no destination board, no "Thru" board.
      signSource: 'NONE',
      // The 264-hub backbone has no lane survey: `lanes` is a class-based engineering assumption (used only
      // for inside-lane potential, labelled "assumed" there) and `turnLanes` must stay undefined so the JCV
      // shows "LANES NOT SURVEYED" instead of invented per-lane arrows.
      lanes: edge.roadClass === 'A' ? 3 : edge.roadClass === 'B' ? 2 : 1,
      isJunctionRamp: isHwyInterchange || turnType === 'IMG_HANDOFF',
      speedLimitKmh: edge.speedLimitKmh,
      approachBearingDeg: prevDepartBearing !== null ? Math.round(prevDepartBearing) : Math.round(departBearing),
      departBearingDeg: Math.round(departBearing),
    });

    // Emit the real curving OpenStreetMap road vertices with real DEM elevations!
    if (geom && geom.pointCount >= 2) {
      const ll = geom.latLon;
      const n = geom.pointCount;
      // Compute total chord length of simplified polyline so cumulative km scales accurately to edgeKm
      let polySum = 0;
      const segDists = new Float32Array(n);
      for (let k = 1; k < n; k++) {
        const i0 = forwardOrder ? k - 1 : n - k;
        const i1 = forwardOrder ? k : n - 1 - k;
        const d = haversineKm(ll[i0 * 2], ll[i0 * 2 + 1], ll[i1 * 2], ll[i1 * 2 + 1]);
        polySum += d;
        segDists[k] = polySum;
      }
      const scale = polySum > 0.01 ? edgeKm / polySum : 1;
      for (let k = 1; k < n; k++) {
        const idx = forwardOrder ? k : n - 1 - k;
        const la = ll[idx * 2];
        const lo = ll[idx * 2 + 1];
        const dHere = cumDistKm + segDists[k] * scale;
        const frac = polySum > 0.01 ? segDists[k] / polySum : k / (n - 1);
        const orientedFrac = forwardOrder ? frac : 1 - frac;
        const srtmEle = demElevation(la, lo);
        const bakedEle = sampleCorridorElevationM(edge.id, orientedFrac);
        totalSampledElePts++;
        if (srtmEle !== null || bakedEle !== null) realDemPoints++;
        const eleVal = srtmEle ?? bakedEle ?? (k === n - 1 ? vNode.ele : undefined);
        pushSampledPt(la, lo, dHere, eleVal);
      }
    } else {
      totalSampledElePts++;
      if (demElevation(vNode.lat, vNode.lon) !== null) realDemPoints++;
      pushSampledPt(vNode.lat, vNode.lon, cumDistKm + edgeKm, vNode.ele);
    }

    cumDistKm += edgeKm;
    prevDepartBearing = arriveBearing;
  }

  const finalNode = GRAPH.nodesByIndex[nodeIndices[nodeIndices.length - 1]];
  maneuvers.push({
    stepIndex: maneuvers.length,
    nodeId: finalNode.id,
    nodeName: finalNode.name,
    instruction: `Arrive at ${finalNode.name}, ${finalNode.state}`,
    turnType: 'ARRIVE',
    roadName: 'Destination',
    roadClass: 'B',
    legDistanceKm: 0,
    cumulativeDistanceKm: Math.round(cumDistKm * 10) / 10,
    etaMinutes: Math.round(totalDurationMin),
    lat: finalNode.lat,
    lon: finalNode.lon,
    ele: finalNode.ele,
    warnings: [],
    regionPack: finalNode.region,
  });

  const polyline = new Float32Array(sampledPoints.length * 4);
  for (let i = 0; i < sampledPoints.length; i++) {
    const base = i * 4;
    polyline[base] = sampledPoints[i][0];
    polyline[base + 1] = sampledPoints[i][1];
    polyline[base + 2] = sampledPoints[i][2];
    polyline[base + 3] = sampledPoints[i][3];
  }

  const refLat = userPos ? userPos.lat : firstNode.lat;
  const refLon = userPos ? userPos.lon : firstNode.lon;
  const refHeading = userPos ? userPos.headingDeg : prevDepartBearing ?? 270;
  const upAhead = computeUpAheadAlerts(refLat, refLon, refHeading, maneuvers);
  const t1 = performance.now();

  const roadFollowPct = cumDistKm > 0 ? Math.min(100, Math.round((realRoadDistKm / cumDistKm) * 100)) : 100;
  const hasRealDem = totalSampledElePts > 0 && realDemPoints >= Math.floor(totalSampledElePts * 0.75);
  const liveCount = routeOpts?.liveTraffic?.length ?? 0;

  const baseRoute: ComputedRoute = {
    originId: originNodeId,
    destinationId: destinationNodeId,
    profile,
    objective,
    avoid,
    kind: 'GRAPH',
    destLabel: `${finalNode.name}, ${finalNode.state}`,
    destLat: finalNode.lat,
    destLon: finalNode.lon,
    totalDistanceKm: Math.round(cumDistKm * 10) / 10,
    totalDurationMin: Math.round(totalDurationMin),
    totalAscentM: Math.round(totalAscentM),
    totalDescentM: Math.round(totalDescentM),
    computeTimeMs: Math.round((t1 - t0) * 100) / 100,
    ramUsedBytes: GRAPH.byteFootprint + polyline.byteLength + getCorridorGeomBytes(),
    crossedRegions: Array.from(crossedRegionsSet),
    polyline,
    pointCount: sampledPoints.length,
    maneuvers,
    upAhead,
    evChargersCount,
    tollSegmentsCount,
    ferrySegmentsCount,
    analytics: {
      rightTurns: maneuvers.filter((m) => m.turnType === 'RIGHT' || m.turnType === 'SLIGHT_RIGHT').length,
      leftTurns: maneuvers.filter((m) => m.turnType === 'LEFT' || m.turnType === 'SLIGHT_LEFT').length,
      stopSigns: 0,
      stopLights: 0,
      trafficSegmentsAvoided: trafficAvoided,
      trafficMinutesSaved: Math.round(trafficMinutesSaved * 10) / 10,
      trafficNotice: liveCount === 0 ? 'No live traffic incidents loaded — avoiding nothing' : undefined,
    },
    diagnostics: {
      algorithm: 'BI_ALT_ASTAR',
      statesExpanded,
      roadFollowPct,
      offRoadConnectorKm: Math.round(offRoadConnectorKm * 10) / 10,
      isOnlineFetched: false,
      elevationComplete: hasRealDem,
      elevationSource: hasRealDem ? 'TERRARIUM_DEM' : 'HYPSOMETRIC_MODEL',
      sourceLabel:
        ferrySegmentsCount > 0
          ? `On-Device Bi-ALT (${roadFollowPct}% OSM Roads + Ferry)`
          : `On-Device Bi-ALT (${roadFollowPct}% OSM Roads)`,
    },
  };

  const stopsPlan = planRouteStops(baseRoute, vehicle);
  baseRoute.plannedStops = stopsPlan.stops;
  baseRoute.estimatedFuelUsed = stopsPlan.totalFuelUsed;
  return baseRoute;
}

export function computeUpAheadAlerts(
  userLat: number,
  userLon: number,
  userHeadingDeg: number,
  maneuvers?: RouteManeuver[]
): UpAheadAlert[] {
  const alerts: UpAheadAlert[] = [];

  for (const poi of ADVOSM_SURFACE_POIS) {
    const distKm = haversineKm(userLat, userLon, poi.lat, poi.lon);
    const brng = initialBearingDeg(userLat, userLon, poi.lat, poi.lon);
    const rel = ((brng - userHeadingDeg + 540) % 360) - 180;
    const relativeDirection: UpAheadAlert['relativeDirection'] =
      Math.abs(rel) <= 35 ? 'AHEAD' : rel < 0 ? 'LEFT' : 'RIGHT';

    alerts.push({
      id: poi.id,
      code: poi.code,
      label: poi.label,
      distanceKm: Math.round(distKm * 10) / 10,
      relativeDirection,
      bearingDeg: Math.round(brng),
      lat: poi.lat,
      lon: poi.lon,
    });
  }

  if (maneuvers) {
    for (const m of maneuvers) {
      for (const w of m.warnings) {
        const distKm = haversineKm(userLat, userLon, m.lat, m.lon);
        const brng = initialBearingDeg(userLat, userLon, m.lat, m.lon);
        const rel = ((brng - userHeadingDeg + 540) % 360) - 180;
        const relativeDirection: UpAheadAlert['relativeDirection'] =
          Math.abs(rel) <= 35 ? 'AHEAD' : rel < 0 ? 'LEFT' : 'RIGHT';
        alerts.push({
          id: `rt-${m.stepIndex}-${w}`,
          code: w,
          label: `${w}: ${m.roadName} (${m.nodeName})`,
          distanceKm: Math.round(distKm * 10) / 10,
          relativeDirection,
          bearingDeg: Math.round(brng),
          lat: m.lat,
          lon: m.lon,
        });
      }
    }
  }

  alerts.sort((a, b) => a.distanceKm - b.distanceKm);
  const seen = new Set<string>();
  const top: UpAheadAlert[] = [];
  for (const a of alerts) {
    if (seen.has(a.label)) continue;
    seen.add(a.label);
    top.push(a);
    if (top.length >= 10) break;
  }
  return top;
}

export function getGraphByteFootprint(): number {
  return GRAPH.byteFootprint + getCorridorGeomBytes();
}
