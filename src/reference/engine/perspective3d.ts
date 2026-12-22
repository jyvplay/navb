import { routeRoadLabelAt, routePointAt } from './routeLabels';
import { drawPrecipitationFx, RADAR_SEVERITY_SCALE, reportRadarOverlay, severityFromRadarRgba } from './weatherFx';
import { cloudRepairStats, donorRepairStats } from './cloudMask';
import { hlsResolvedDates, isCloudRepairEnabled, getTileOrAncestor, sampleImageryRgbaAt } from './imageryCache';
import { isNexradConus, radarFrameTimeAt } from './weatherRoadModel';
import { weatherProfileFresh } from './weatherRisk';
import { webglGroundReady, drawBuildingsWebGL, beginGround3dFrame } from './ground3dWebGL';
import { assembleBuildingsGL, lastMissingBases, type AssembledBuildings, type GLBuildingSource, type GLBuildingStyle } from './buildingMeshGL';
import { getTerrainDataSeq } from './terrainTiles';
import { renderedGroundReliefAt, renderedGroundHeightAt } from './worldTerrainMesh';
import { drawNearbyMarker } from './nearbyPlaces';
import { poiMarkerScale } from './poiIcons';
import { streetSignStyle } from './streetSignStyle';
import { getMemoryBudgetProfile } from './memoryGovernor';
import { routeProximityAhead } from './routeCorridor';
import { mercatorDegrees, geographicToGround, groundToTile, worldToCamera as worldToCam, cameraToScreen as camToScreen } from './projection3d';
import { buildingDisplayHeight, footprintKey } from './buildingGeometry';
import { clipProjectPolygon } from './clip3d';
import { sampleTerrainZ, warmTerrain3d, paintElevatedTerrainMesh } from './terrainElevation3d';
import { terrainDisplayZoom, terrainRenderRangeM } from './terrainHorizon';
import { hasVerifiedRouteElevation, makeGroundFrame, reconcileEyeDatum, reliefFromHeight, resolveEyeDatum, type GroundFrame, smoothEyeDatum } from './groundFrame';
import { drawVehicleSprite, getVehicleSilhouette, type VehicleSilhouetteSpec } from '../data/vehicleSilhouettes';
import { computeVehicleIndicator, sampleVehicleRoadGradePct } from './vehicleModel3d';
import { drawHydroplaneSign, hydroSeverity } from './hazardSign';
import type { ActiveWeatherVisual } from './weatherRoadModel';
import { computeSunShadowOffset, renderCelestialSky, type HorizontalCoord } from './celestialSky';
import { dedupeRoadSigns, drawRoadSign, drawRouteRef, routeRefLayout, getSignHalfSize } from './roadSignSymbols';
import { ADVOSM_EDGES } from '../data/advosmContinentalData';
import { CORRIDOR_BOUNDS } from '../data/geo/corridorBounds.generated';
import { type ImagerySource } from './imageryCache';
import { ground3dStats, landmarksNear, naRoadsNear, paintGroundDrape, type Landmark } from './ground3d';
import { drawTop3HorizonBadges, findTop3HorizonPeaks3D, formatTop3PeaksSummary } from './horizonPeak';
import {
  ComputedRoute,
  MapLayerKey,
  MapTheme,
  PoiRecord,
  SavedLocationPin,
  TrekWaypoint,
} from '../types/navigation';
import { DecodedAdvOsmSector, DecodedBuilding, DecodedRoadWay, ensureCitySectorsForBbox, getAllAdvOsmSectors } from './advosmSectorEngine';
import { getCorridorGeometry } from './corridorGeometry';
import { getGeoLayer, getPoiIndex } from './geoLayers';
import { getAllModels3D } from './model3dStore';
import type { RoadOverlay } from './mapRoadOverlay';
import type { LruTopoTilePool } from './powerGovernor';
import { roadStyleFor } from './roadStyle';
import { forEachTigerRoadInBox, tigerCountiesIntersecting, tigerCountySync, tigerStamp } from './tigerStreets';
import { CANVAS_FONT_FAMILY, typeScale } from './theme';
import { invMercY } from './viewport';
import { routeDistanceIndex } from './routingSupport';
import { sampleStableTerrainUv } from './terrainTiles';
import { activeLaneIndices, buildCohesiveLaneSpec, jcvLaneLayout, laneApproachPoints, offsetLanePoint, laneCentreOffsetM, laneDividerOffsetM } from './laneGeometry';
import { normalizeTerrainRelief, TERRAIN_VERTICAL_EXAGGERATION } from './terrainPreferences';
let radarWarmAt = -Infinity, radarWarmKey = '', radar3dCells = 0, radarStatus = '';
let radarXY = new Float32Array(0);

const D2R = Math.PI / 180;
const mercYDeg = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, lat)) * D2R) / 2)) / D2R;
const M_PER_DEG = 111_320;
const NEAR_M = 12;
const CLS_ORDER = ['A', 'B', 'C', 'D', 'E', '4', '1', '2', '3', '5'];
const CLS_INDEX: Record<string, number> = { A: 0, B: 1, C: 2, D: 3, E: 4, '4': 5, '1': 6, '2': 7, '3': 8, '5': 9 };

/**
 * 3D perspective shows only measured geometry: exact local streets (TIGER/OSM/sector),
 * the selected route ribbon, lanes and shields. Generalized hub-corridor and Natural Earth
 * overview polylines are NOT drawn here — stacked on top of exact streets and the route they
 * read as duplicate orange/yellow lines floating off the pavement. They remain available in
 * the 2D map/overview. Exported for regression tests.
 */
export const DRAW_GENERALIZED_ROADS_3D = false;

// Scratch buffers reused every frame: the hot path performs no per-vertex allocation.
let tigerScratch = new Float32Array(4096);
const SC_A = [0, 0, 0];
const SC_B = [0, 0, 0];
const SC_T = [0, 0, 0];
const SC_S = [0, 0];

export interface Camera3dState {
  lat: number;
  lon: number;
  headingDeg: number;
  speedMps: number;
  turnRateDegPerSec: number;
  arcDiameterM?: number;
  gradePct?: number;
  orbit?: { pitch: number; heightM: number };
  zoomScale: number; // 1.0 = standard car-nav; <1 closer, >1 wider overview
}

interface Cam3d {
  w: number;
  h: number;
  lat: number;
  lon: number;
  cosLat: number;
  mercatorY: number;
  sinYaw: number;
  cosYaw: number;
  camBackM: number;
  camHeightM: number;
  sinPitch: number;
  cosPitch: number;
  sinRoll: number;
  cosRoll: number;
  focal: number;
  centerY: number;
  horizonY: number;
  maxRangeM: number;
  /** Destination 360° only: eye-to-target ground distance (m); drives the target-anchored imagery windows. */
  orbitAimM?: number;
  /** Eye elevation from real DEM when 3D terrain relief mesh is active (null when flat). */
  eyeEleM?: number | null;
  /** Per-paint terrain frame shared with the imagery mesh (see groundFrame.ts). */
  ground?: GroundFrame;
  /** Active 3D terrain vertical exaggeration (1× true scale by default; user-adjustable; 0 when flat). */
  terrainExag?: number;
}

/** Projective automotive camera. Horizon sits 27–32% from the top; roads converge there. */
export function createCam3d(w: number, h: number, st: Camera3dState): Cam3d {
  const zs = Math.max(0.28, Math.min(6.0, st.zoomScale));

  const pitchDeg = 23; // Speed is not a camera pitch input; intersections no longer pump the horizon.
  const grade = Number.isFinite(st.gradePct) ? Math.max(-25, Math.min(25, st.gradePct!)) : 0;
  // When climbing steep hills (gradePct > 0), pitch the camera upward with the hill (reducing downward pitch)
  // by up to 8.5° so the camera looks naturally up the mountain with the vehicle sprite instead of plunging
  // face-first into the slope.
  const gradePitchRad = Math.atan(grade / 100) * 0.55;
  const pitch = st.orbit?.pitch ?? Math.max(13 * D2R, Math.min(32 * D2R, pitchDeg * D2R - gradePitchRad));
  const focal = Math.min(w, h) * 1.08;
  const horizonY = st.orbit ? h * 0.59 - Math.tan(pitch) * focal : Math.round(h * 0.28);
  const centerY = horizonY + Math.tan(pitch) * focal;
  // Solve camBackM so the exact vehicle origin (cam.lat, cam.lon, 0) naturally projects at ~82% down
  // the canvas (cleanly above the attribution footer and bottom TREK dock). That keeps screen rotation
  // and low-speed movement 100% cohesive with the visible ego chevron.
  const targetEgoSy = Math.min(h - 46, Math.round(h * 0.82));
  const egoTheta = Math.atan((targetEgoSy - centerY) / Math.max(1, focal));
  const camHeightM = st.orbit?.heightM ?? 98 * zs;
  const camBackM = st.orbit ? 0 : camHeightM / Math.max(0.15, Math.tan(pitch + egoTheta));
  const rollDeg = 0; // A map is not a banking aircraft: keep imagery and vector ground on one projective plane.
  const roll = rollDeg * D2R;
  const yaw = st.headingDeg * D2R;

  return {
    w,
    h,
    lat: st.lat,
    lon: st.lon,
    cosLat: Math.max(0.05, Math.cos(st.lat * D2R)),
    mercatorY: mercatorDegrees(st.lat),
    sinYaw: Math.sin(yaw),
    cosYaw: Math.cos(yaw),
    camBackM,
    camHeightM,
    sinPitch: Math.sin(pitch),
    cosPitch: Math.cos(pitch),
    sinRoll: Math.sin(roll),
    cosRoll: Math.cos(roll),
    focal,
    centerY,
    horizonY,
    maxRangeM: Math.min(14_000, (zs < 1 ? 3500 : 4300) * zs),
    orbitAimM: st.orbit ? st.orbit.heightM / Math.max(0.05, Math.tan(st.orbit.pitch)) : undefined,
  };
}

/**
 * Display-only terrain grounding height (m above the camera ground plane).
 * Primary source is the EXACT displayed triangle of the active world clipmap, so the
 * route and mesh can never disagree. Bounded fallback: only when the DEM tile is genuinely missing AND
 * the route carries its own real profile elevation (fallbackEleM), use that elevation through the same
 * reliefFromHeight curve. This makes a descending route render BELOW the horizon (lower topography ahead)
 * and an uphill route ABOVE it, instead of snapping flat to the horizon line when DEM tiles stream in.
 * The synthetic macro-estimate fallback is intentionally NOT used (it caused the floating-line jumps).
 */
const stableGroundXY = [0, 0];
const stableGroundUv = [0, 0];

function surfaceElevationAt(cam: Cam3d, lat: number, lon: number): number | null {
  geographicToGround(cam, lat, lon, stableGroundXY);
  const dist = Math.hypot(stableGroundXY[0], stableGroundXY[1]);
  groundToTile(cam, stableGroundXY[0], stableGroundXY[1], stableGroundUv);
  return sampleStableTerrainUv(terrainDisplayZoom(cam.lat, dist), stableGroundUv[0], stableGroundUv[1], dist);
}

function groundZ(cam: Cam3d, lat: number, lon: number): number {
  if (!cam.ground || !cam.ground.active) return 0;
  geographicToGround(cam, lat, lon, stableGroundXY);
  const farM = terrainRenderRangeM(cam.camHeightM);
  const displayed = renderedGroundReliefAt(cam.lat, cam.lon, cam.ground, stableGroundXY[0], stableGroundXY[1]);
  const rawEle = renderedGroundHeightAt(cam.lat, cam.lon, lat, lon) ?? surfaceElevationAt(cam, lat, lon);
  // No DEM-valley bridge inference: a raised deck requires a mapped structure and
  // measured/explicit geometry. Roads without that evidence stay on the same mesh as imagery.
  if (displayed !== undefined) return displayed ?? 0;
  // A route profile is not the same thing as the DEM terrain mesh. No synthetic
  // "mountain road" or floating building is drawn when the mesh has no DEM here.
  return rawEle === null ? 0 : reliefFromHeight(cam.ground, cam, lat, lon, rawEle, farM);
}

/** Canonical street/shield key so 'Fairmount Boulevard', 'Fairmount Blvd', and 'SR 175' never duplicate on screen. */
export function canonicalStreetKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[.,#']/g, ' ')
    .replace(/\b(north|south|east|west)\b/g, (m) => m[0])
    .replace(/\bboulevard\b/g, 'blvd')
    .replace(/\bavenue\b/g, 'ave')
    .replace(/\bstreet\b/g, 'st')
    .replace(/\broad\b/g, 'rd')
    .replace(/\bdrive\b/g, 'dr')
    .replace(/\blane\b/g, 'ln')
    .replace(/\bparkway\b/g, 'pkwy')
    .replace(/\bhighway\b/g, 'hwy')
    .replace(/\bstate\s+(?:route|rd|hwy)\b/g, 'sr')
    .replace(/\bcounty\s+(?:route|rd)\b/g, 'cr')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Fold a 2D screen-space road tangent angle (radians) into (-pi/2, +pi/2] so road-parallel text is never upside down. */
export function foldRoadTangentAngle(dx: number, dy: number): number {
  let theta = Math.atan2(dy, dx);
  if (theta > Math.PI * 0.5) theta -= Math.PI;
  else if (theta <= -Math.PI * 0.5) theta += Math.PI;
  return theta;
}

/**
 * Frontier-research optimized road-identifier budget (as of 2026-12-13) scaled to viewport area and glanceability:
 * caps simultaneous street-name pills and route shields, plus minimum Euclidean separation (px).
 */
export function frontierRoadLabelBudget(w: number, h: number, lowRam: boolean): {
  maxStreetLabels: number;
  maxRouteShields: number;
  minStreetSepPx: number;
  minShieldSepPx: number;
} {
  const area = Math.max(1, w * h);
  if (lowRam || w <= 320 || area <= 115_000) {
    return { maxStreetLabels: 3, maxRouteShields: 2, minStreetSepPx: 92, minShieldSepPx: 108 };
  }
  if (w <= 720 || area <= 360_000) {
    return { maxStreetLabels: 4, maxRouteShields: 3, minStreetSepPx: 118, minShieldSepPx: 136 };
  }
  return { maxStreetLabels: 5, maxRouteShields: 3, minStreetSepPx: 138, minShieldSepPx: 156 };
}

/** Roof/facade material is not measured by a footprint or one aerial pixel. Both renderers use
 * the same neutral, theme-aware palette instead of coloring the whole facade from a road/tree/shadow. */
function footprintMaterial(kind: number, day: boolean, nvg: boolean): [number, number, number] {
  if (nvg) return [106, 33, 32];
  if (!day) return kind === 2 ? [111, 121, 136] : kind === 1 ? [98, 113, 133] : [103, 110, 120];
  return kind === 2 ? [200, 186, 163] : kind === 1 ? [177, 188, 200] : [185, 179, 168];
}
/** Reuse immutable footprint draw metadata instead of rebuilding it every frame. */
const footprintDrawCache = new WeakMap<object, { building: DecodedBuilding; points: ArrayLike<number> }>();
type FootprintLike = { id?: number; points: ArrayLike<number>; bbox: ArrayLike<number>; heightM: number; minHeightM?: number; heightSource?: DecodedBuilding['heightSource']; buildingType?: string };
function preparedFootprint(footprint: FootprintLike): { building: DecodedBuilding; points: ArrayLike<number> } {
  let prepared = footprintDrawCache.get(footprint);
  if (!prepared) {
    const box = footprint.bbox, cLat = (box[1] + box[3]) / 2, cLon = (box[0] + box[2]) / 2;
    prepared = { building: {
      osmId: footprint.id, heightM: footprint.heightM, minHeightM: footprint.minHeightM,
      heightSource: footprint.heightSource, buildingType: footprint.buildingType,
      startVert: 0, ptCount: footprint.points.length / 2, cLat, cLon,
      kind: /commercial|retail|office|hotel|industrial|warehouse/i.test(footprint.buildingType ?? '') ? 1 : /civic|school|hospital|church|public/i.test(footprint.buildingType ?? '') ? 2 : 0,
    }, points: footprint.points };
    footprintDrawCache.set(footprint, prepared);
  }
  return prepared;
}
/** GPU building geometry cache: rebuilt on source/style change, ≥15% radius movement, or new DEM (≥0.7 s apart). */
let glAsm: AssembledBuildings | null = null, glSig = '', glAt = 0, glSeq = -1;
const objIds = new WeakMap<object, number>(); let nextObjId = 1;
const idOf = (o: object | null | undefined) => { if (!o) return 0; let v = objIds.get(o); if (!v) { v = nextObjId++; objIds.set(o, v); } return v; };
function paintBuildingsGL(
  ctx: CanvasRenderingContext2D, cam: Cam3d, overlay: FootprintLike[] | undefined, nearby: FootprintLike[] | undefined,
  sectors: DecodedAdvOsmSector[], styleOf: (b: DecodedBuilding) => GLBuildingStyle, styleKey: string, lowRam: boolean,
): { drawn: boolean; radius: number } {
  const max = getMemoryBudgetProfile(lowRam) === 'ULTRA_512M';
  const radius = lowRam ? 3000 : max ? 12000 : 7000, cap = lowRam ? 1500 : max ? 9000 : 4000;
  const meshBytes = (lowRam ? 1.5 : max ? 12 : 4) * 1048576;
  const sig = `${idOf(overlay)}|${idOf(nearby)}|${sectors.map((x) => x.id).join(',')}|${styleKey}|${radius}|${cap}`;
  const now = performance.now(), seq = getTerrainDataSeq();
  const moved = glAsm ? Math.hypot((cam.lat - glAsm.originLat) * 111320, (cam.lon - glAsm.originLon) * 111320 * cam.cosLat) : Infinity;
  if (!glAsm || sig !== glSig || moved > radius * 0.15 || (seq !== glSeq && lastMissingBases > 0 && now - glAt > 2500)) {
    const sources: GLBuildingSource[] = [], seen = new Set<string>();
    const add = (b: DecodedBuilding, pts: ArrayLike<number>) => {
      const k = b.osmId ? `o${b.osmId}` : footprintKey(pts, b.startVert, b.ptCount);
      if (!seen.has(k)) { seen.add(k); sources.push({ building: b, points: pts }); }
    };
    for (const f of overlay ?? []) { const q = preparedFootprint(f); add(q.building, q.points); }
    for (const f of nearby ?? []) { const q = preparedFootprint(f); add(q.building, q.points); }
    for (const sec of sectors) for (const b of sec.buildings) add(b, sec.bldgLatLon);
    glAsm = assembleBuildingsGL(sources, cam.lat, cam.lon, radius, cap, styleOf, cam.ground?.datumM ?? 0, meshBytes);
    glSig = sig; glAt = now; glSeq = seq;
  }
  const cosO = Math.cos(glAsm.originLat * Math.PI / 180);
  const offE = (cam.lon - glAsm.originLon) * 111319.49 * cosO, offN = (cam.lat - glAsm.originLat) * 111319.49;
  const drawn = drawBuildingsWebGL(ctx, cam, glAsm.verts, glAsm.triVerts, glAsm.lineVerts, glAsm.version, offE, offN, radius * 0.8, radius, meshBytes);
  if (drawn) ground3dStats.extrudedBuildings += glAsm.count;
  return { drawn, radius };
}
/** Cached wall/roof fill strings: sunFactor quantized to 1/32 steps (cap 512 entries). */
const shadeCache = new Map<string, string>();
const SHADE_CAP = 512;
function shadeCached(r: number, g: number, b: number, f: number): string {
  const q = Math.round(f * 32);
  const key = `${r}|${g}|${b}|${q}`;
  const hit = shadeCache.get(key);
  if (hit) return hit;
  const s = `rgb(${Math.min(255, Math.max(0, Math.round(r * (q / 32))))},${Math.min(255, Math.max(0, Math.round(g * (q / 32))))},${Math.min(255, Math.max(0, Math.round(b * (q / 32))))})`;
  if (shadeCache.size >= SHADE_CAP) shadeCache.delete(shadeCache.keys().next().value!);
  shadeCache.set(key, s);
  return s;
}
/**
 * Strokes a polyline stored in a strided typed array (lat at offset 0, lon at offset 1).
 * Clips against the near plane so lines entering from behind the camera stay clean.
 */
/**
 * `farM` lets the NAVIGATION ROUTE run out to the edge of the drawn scenery (terrain mesh + imagery reach 40–90 km) instead of being
 * cut at `cam.maxRangeM` (≈4.3 km, the range for buildings/POIs). Beyond the base range vertices are thinned to ≥ ~0.4 % of their
 * distance apart (sub-pixel at the 308 px watch viewport), so a 90 km window costs about the same as a 4 km one.
 */
export function strokeWay3d(ctx: CanvasRenderingContext2D, cam: Cam3d, arr: ArrayLike<number>, start: number, count: number, stride: number, z: number, useVerifiedProfileElevation = false, farM?: number, sinkArg?: CamSegmentSink): boolean {
  if (count < 2) return false;
  // Side roads / rivers drawn inside a sideBegin()…sideEnd() bracket use the same depth-taper sink as the route ribbon.
  const sink = sinkArg ?? (sideTaperOn ? taperSink : undefined);
  const farClip = Math.max(cam.maxRangeM, farM ?? cam.maxRangeM), thin = farClip > cam.maxRangeM;
  let pa = SC_A, pb = SC_B, pen = false, any = false;
  let prevLa = arr[start * stride], prevLo = arr[start * stride + 1];
  // Stride-4 route polylines also carry placeholder/estimated elevations. Only
  // use their third column when the route source has a verified metric DEM.
  let prevEle = useVerifiedProfileElevation && stride >= 4 ? arr[start * stride + 2] : undefined;
  const firstGz = groundZ(cam, prevLa, prevLo);
  worldToCam(cam, prevLa, prevLo, z + firstGz, pa);

  const emitVertex = (la: number, lo: number, _ele: number | undefined, _segDistM: number) => {
    // In Appalachian mountain grades the old 35% slope clamp flattened REAL
    // elevations, leaving the magenta route suspended above its DEM roadbed.
    const gz = groundZ(cam, la, lo);
    worldToCam(cam, la, lo, z + gz, pb);
    const depth = pb[2] - pa[2];
    let enter = 0, exit = 1;
    if (Math.abs(depth) < 1e-12) {
      if (pa[2] < NEAR_M || pa[2] > farClip) exit = -1;
    } else {
      const near = (NEAR_M - pa[2]) / depth, far = (farClip - pa[2]) / depth;
      enter = Math.max(0, Math.min(near, far)); exit = Math.min(1, Math.max(near, far));
    }
    if (enter <= exit) {
      const x0 = pa[0] + (pb[0] - pa[0]) * enter, y0 = pa[1] + (pb[1] - pa[1]) * enter, z0 = pa[2] + depth * enter;
      const x1 = pa[0] + (pb[0] - pa[0]) * exit, y1 = pa[1] + (pb[1] - pa[1]) * exit, z1 = pa[2] + depth * exit;
      if (sink) sink(x0, y0, z0, x1, y1, z1);
      else {
        if (!pen || enter > 0) { camToScreen(cam, x0, y0, z0, SC_S); ctx.moveTo(SC_S[0], SC_S[1]); }
        camToScreen(cam, x1, y1, z1, SC_S); ctx.lineTo(SC_S[0], SC_S[1]);
      }
      any = true; pen = exit === 1;
    } else pen = false;
    const swap = pa; pa = pb; pb = swap;
  };

  for (let i = 1; i < count; i++) {
    const idx = (start + i) * stride;
      const la = arr[idx], lo = arr[idx + 1];
      const ele = useVerifiedProfileElevation && stride >= 4 ? arr[idx + 2] : undefined;
    const distM = Math.hypot((la - prevLa) * M_PER_DEG, (lo - prevLo) * M_PER_DEG * cam.cosLat);
    if (thin && i < count - 1) {
      const fromEyeM = Math.hypot((la - cam.lat) * M_PER_DEG, (lo - cam.lon) * M_PER_DEG * cam.cosLat);
      if (fromEyeM > 900 && distM < fromEyeM * 0.004) continue; // sub-pixel step: drawn line is identical
    }
    // Subdivide long segments over hills/valleys so lines drape cleanly over terrain instead of floating across gaps.
    // Session 9: subdivision spacing grows with distance (far clipmap cells are hundreds of metres), so
    // distant roads stop paying ~14 terrain lookups per segment. Near segments keep 100 m steps.
    const midDistM = Math.hypot(((la + prevLa) / 2 - cam.lat) * M_PER_DEG, ((lo + prevLo) / 2 - cam.lon) * M_PER_DEG * cam.cosLat);
    const stepM = Math.max(100, midDistM * 0.06);
    const steps = cam.ground?.active && distM > stepM * 1.1 ? Math.min(14, Math.ceil(distM / stepM)) : 1;
    const stepDist = distM / steps;
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const sla = prevLa + (la - prevLa) * t;
      const slo = prevLo + (lo - prevLo) * t;
      const sele = prevEle !== undefined && ele !== undefined ? prevEle + (ele - prevEle) * t : undefined;
      emitVertex(sla, slo, sele, stepDist);
    }
    prevLa = la; prevLo = lo; prevEle = ele;
  }
  return any;
}

/**
 * Approximate line-of-sight occlusion: index ranges of a route polyline hidden
 * behind real terrain from the driver's eye. Eye and vertex elevations share
 * the exact cached DEM datum; any missing sample forces VISIBLE so absent
 * tiles can never invent a tunnel. Results are cached per route window and
 * recomputed at most every 600 ms (route windows move slowly; DEM arrivals are
 * picked up on the next refresh).
 */
const occlCache: { route: ComputedRoute | null; key: string; at: number; ranges: Array<[number, number]> } =
  { route: null, key: '', at: 0, ranges: [] };

function routeOcclusionRanges(
  cam: Cam3d,
  poly: Float32Array,
  route: ComputedRoute,
  startIdx: number,
  remCount: number,
  progressKm: number,
  nowMs: number,
): Array<[number, number]> {
  const key = `${startIdx}:${remCount}:${Math.round(progressKm * 20)}`;
  if (occlCache.route === route && occlCache.key === key && nowMs - occlCache.at < 600) return occlCache.ranges;
  const ranges: Array<[number, number]> = [];
  const store = (): Array<[number, number]> => {
    occlCache.route = route; occlCache.key = key; occlCache.at = nowMs; occlCache.ranges = ranges;
    return ranges;
  };
  if (!cam.ground?.active || surfaceElevationAt(cam, cam.lat, cam.lon) === null) return store();
  const eyeEle = cam.camHeightM;
  let open: [number, number] | null = null;
  const endIdx = startIdx + remCount - 1;
  // A route window can now reach the scenery horizon (thousands of vertices): sample at most ~420 of them.
  const scanStride = Math.max(1, Math.ceil(remCount / 420));
  for (let i = startIdx; i <= endIdx; i += i + scanStride > endIdx && i < endIdx ? endIdx - i : scanStride) {
    const vLat = poly[i * 4], vLon = poly[i * 4 + 1];
    const vEleSource = surfaceElevationAt(cam, vLat, vLon);
    let hidden = false;
    if (vEleSource !== null) {
      const vEle = groundZ(cam, vLat, vLon);
      const dLatM = (vLat - cam.lat) * M_PER_DEG;
      const dLonM = (vLon - cam.lon) * M_PER_DEG * cam.cosLat;
      const distM = Math.hypot(dLatM, dLonM);
      if (distM >= 600) {
        const steps = distM > 2500 ? 5 : 3;
        for (let s = 1; s <= steps; s++) {
          const t = s / (steps + 1);
          const tLat = cam.lat + (vLat - cam.lat) * t;
          const tLon = cam.lon + (vLon - cam.lon) * t;
          if (surfaceElevationAt(cam, tLat, tLon) === null) { hidden = false; break; }
          const terr = groundZ(cam, tLat, tLon);
          if (terr > eyeEle + (vEle - eyeEle) * t + 16) { hidden = true; break; }
        }
      }
    }
    if (hidden) {
      if (open) open[1] = i;
      else open = [i, i];
    } else if (open) {
      if (open[1] > open[0]) ranges.push(open);
      open = null;
    }
  }
  if (open && open[1] > open[0]) ranges.push(open);
  return store();
}

type CamSegmentSink = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => void;

/**
 * Navigation-line perspective. Width is proportional to 1/depth (a real ribbon's projected width), full size inside `refM`, never
 * thinner than `floor` of the base width (a hairline stays visible), and the colour fades to nothing toward the horizon on a
 * log-distance scale (haze is exponential in distance). Depth is metres along the camera axis.
 */
export const ROUTE_TAPER = { refM: 200, floor: 0.2, fadeStartM: 600, fadeExp: 1.5, taperEndM: 1000, widthStep: 1.14, depthStep: 1.12 } as const;
export function routeTaperAt(depthM: number, farM: number): { scale: number; alpha: number } {
  const d = Math.max(1, depthM);
  const scale = Math.max(ROUTE_TAPER.floor, Math.min(1, ROUTE_TAPER.refM / d));
  const span = Math.log(Math.max(farM, ROUTE_TAPER.fadeStartM * 2) / ROUTE_TAPER.fadeStartM);
  const s = d <= ROUTE_TAPER.fadeStartM ? 0 : Math.min(1, Math.log(d / ROUTE_TAPER.fadeStartM) / span);
  return { scale, alpha: Math.pow(1 - s, ROUTE_TAPER.fadeExp) };
}

/** Collects projected route pieces into (width, alpha) bands so a whole tapered line costs ≈ 25 strokes, not one per segment. */
const taperBands = new Map<number, number[]>();
let taperCam: Cam3d | null = null, taperFar = 0, taperPieces = 0;
const TAPER_ALPHA_LEVELS = 20, TAPER_MIN_ALPHA = 0.03;
const lnWidthStep = Math.log(ROUTE_TAPER.widthStep);
const taperTs: number[] = [];
function taperReset(cam: Cam3d, farM: number): void { taperCam = cam; taperFar = farM; taperPieces = 0; for (const a of taperBands.values()) a.length = 0; }
/** Camera-space segment → depth-split pieces (≤12 % depth change each inside the taper range, so width is continuous). */
const taperSink: CamSegmentSink = (x0, y0, z0, x1, y1, z1) => {
  const cam = taperCam!;
  const lo = Math.min(z0, z1), hi = Math.max(z0, z1), dz = z1 - z0;
  taperTs.length = 0; taperTs.push(0, 1);
  if (hi - lo > 1e-3) {
    const end = Math.min(hi, ROUTE_TAPER.taperEndM);
    for (let d = lo * ROUTE_TAPER.depthStep, n = 0; d < end && n < 48; d *= ROUTE_TAPER.depthStep, n++) taperTs.push((d - z0) / dz);
    taperTs.sort((a, b) => a - b);
  }
  let px = 0, py = 0, havePrev = false;
  for (let i = 0; i < taperTs.length - 1; i++) {
    const ta = taperTs[i], tb = taperTs[i + 1];
    if (tb - ta < 1e-6) continue;
    const ax = x0 + (x1 - x0) * ta, ay = y0 + (y1 - y0) * ta, az = z0 + dz * ta;
    const bx = x0 + (x1 - x0) * tb, by = y0 + (y1 - y0) * tb, bz = z0 + dz * tb;
    const { scale, alpha } = routeTaperAt((az + bz) * 0.5, taperFar);
    if (alpha < TAPER_MIN_ALPHA) { havePrev = false; continue; }
    const kScale = scale >= 1 ? 0 : Math.min(15, Math.round(Math.log(1 / scale) / lnWidthStep));
    const key = kScale * 32 + Math.round(alpha * TAPER_ALPHA_LEVELS);
    let arr = taperBands.get(key); if (!arr) { arr = []; taperBands.set(key, arr); }
    camToScreen(cam, ax, ay, az, SC_S); const sx0 = SC_S[0], sy0 = SC_S[1];
    camToScreen(cam, bx, by, bz, SC_S);
    arr.push(sx0, sy0, SC_S[0], SC_S[1]); taperPieces++;
    px = SC_S[0]; py = SC_S[1]; havePrev = true;
  }
  void px; void py; void havePrev;
};
function taperFlush(ctx: CanvasRenderingContext2D, baseWidthPx: number, color: string, baseAlpha: number): void {
  const keys = [...taperBands.keys()].filter((k) => (taperBands.get(k)?.length ?? 0) > 0)
    .sort((a, b) => (b >> 5) - (a >> 5) || (a & 31) - (b & 31)); // far (thin) first, near on top
  const prevAlpha = ctx.globalAlpha;
  ctx.strokeStyle = color;
  for (const key of keys) {
    const arr = taperBands.get(key)!, k = key >> 5, alpha = (key & 31) / TAPER_ALPHA_LEVELS;
    ctx.lineWidth = Math.max(0.7, baseWidthPx * Math.pow(ROUTE_TAPER.widthStep, -k));
    ctx.globalAlpha = Math.min(1, baseAlpha * alpha);
    ctx.beginPath();
    let lx = NaN, ly = NaN;
    for (let i = 0; i < arr.length; i += 4) {
      if (!(Math.abs(arr[i] - lx) < 0.02 && Math.abs(arr[i + 1] - ly) < 0.02)) ctx.moveTo(arr[i], arr[i + 1]);
      ctx.lineTo(arr[i + 2], arr[i + 3]); lx = arr[i + 2]; ly = arr[i + 3];
    }
    ctx.stroke();
    arr.length = 0;
  }
  ctx.globalAlpha = prevAlpha;
}
/**
 * Side roads, rivers, lake shores: the SAME perspective taper and horizon fade as the navigation ribbon, plus a
 * base translucency so the imagery stays readable underneath. Bracket the strokeWay3d calls with sideBegin/sideEnd
 * and replace ctx.stroke() by sideStroke(ctx, alpha): the current ctx.strokeStyle / lineWidth / dash are reused.
 */
export const SIDE_ROAD_ALPHA = 0.8, SIDE_CASING_ALPHA = 0.62, SIDE_WATER_ALPHA = 0.72;
let sideTaperOn = false;
function sideBegin(cam: Cam3d, farM: number): void { sideTaperOn = true; taperReset(cam, farM); }
function sideStroke(ctx: CanvasRenderingContext2D, alpha: number): void {
  if (!sideTaperOn) { ctx.stroke(); return; }
  taperFlush(ctx, ctx.lineWidth, String(ctx.strokeStyle), alpha);
  taperPieces = 0;
}
function sideEnd(): void { sideTaperOn = false; }
/** Solid navigation ribbon: thinner and fainter with distance (see ROUTE_TAPER). */
export function strokeRouteTapered(ctx: CanvasRenderingContext2D, cam: Cam3d, arr: ArrayLike<number>, start: number, count: number, z: number, verified: boolean, farM: number, widthPx: number, color: string, alpha = 1): boolean {
  sideTaperOn = false;
  taperReset(cam, farM);
  const any = strokeWay3d(ctx, cam, arr, start, count, 4, z, verified, farM, taperSink);
  taperFlush(ctx, widthPx, color, alpha);
  return any;
}
/**
 * World-anchored dashes along the route (arc-length based, so perspective shrinks them correctly and they do not slide when the
 * visible window changes). `offsetM` animates them forward. Skipped beyond `maxDepthM`, where they would be sub-pixel haze.
 */
export function routeDashesTapered(ctx: CanvasRenderingContext2D, cam: Cam3d, poly: Float32Array, start: number, count: number, z: number, farM: number, arcMaxKm: number, dashM: number, gapM: number, offsetM: number, maxDepthM: number, widthPx: number, color: string, alpha: number): number {
  taperReset(cam, farM);
  const period = dashM + gapM, A = [0, 0, 0], B = [0, 0, 0];
  let dashes = 0;
  for (let i = start; i < start + count - 1; i++) {
    const a0 = poly[i * 4 + 3] * 1000, a1 = poly[(i + 1) * 4 + 3] * 1000;
    if (a0 / 1000 > arcMaxKm) break;
    if (!(a1 > a0)) continue;
    const la0 = poly[i * 4], lo0 = poly[i * 4 + 1], la1 = poly[(i + 1) * 4], lo1 = poly[(i + 1) * 4 + 1];
    const k0 = Math.floor((a0 - offsetM) / period), k1 = Math.floor((a1 - offsetM) / period);
    for (let k = k0; k <= k1 && k - k0 < 64; k++) {
      const ds = offsetM + k * period, s0 = Math.max(ds, a0), s1 = Math.min(ds + dashM, a1);
      if (s1 <= s0) continue;
      const t0 = (s0 - a0) / (a1 - a0), t1 = (s1 - a0) / (a1 - a0);
      const pLa0 = la0 + (la1 - la0) * t0, pLo0 = lo0 + (lo1 - lo0) * t0, pLa1 = la0 + (la1 - la0) * t1, pLo1 = lo0 + (lo1 - lo0) * t1;
      worldToCam(cam, pLa0, pLo0, z + groundZ(cam, pLa0, pLo0), A);
      worldToCam(cam, pLa1, pLo1, z + groundZ(cam, pLa1, pLo1), B);
      let x0 = A[0], y0 = A[1], z0 = A[2], x1 = B[0], y1 = B[1], z1 = B[2];
      if (z0 < NEAR_M && z1 < NEAR_M) continue;
      if (z0 < NEAR_M) { const t = (NEAR_M - z0) / (z1 - z0); x0 += (x1 - x0) * t; y0 += (y1 - y0) * t; z0 = NEAR_M; }
      else if (z1 < NEAR_M) { const t = (NEAR_M - z0) / (z1 - z0); x1 = x0 + (x1 - x0) * t; y1 = y0 + (y1 - y0) * t; z1 = NEAR_M; }
      if (Math.min(z0, z1) > maxDepthM) continue;
      taperSink(x0, y0, z0, x1, y1, z1); dashes++;
    }
  }
  taperFlush(ctx, widthPx, color, alpha);
  return dashes;
}

/** Distance to which the navigation line is drawn: the same range the terrain mesh and imagery are drawn to. */
export function routeFarRangeM(cam: Pick<Cam3d, 'maxRangeM' | 'camHeightM'>, lowRam: boolean): number {
  return Math.max(cam.maxRangeM, Math.min(terrainRenderRangeM(cam.camHeightM), lowRam ? 36_000 : 90_000));
}

function strokeSeg3d(ctx: CanvasRenderingContext2D, cam: Cam3d, la1: number, lo1: number, la2: number, lo2: number, z: number): void {
  const a = SC_A;
  const b = SC_B;
  const s = SC_S;
  worldToCam(cam, la1, lo1, z, a);
  worldToCam(cam, la2, lo2, z, b);
  let x0 = a[0];
  let y0 = a[1];
  let z0 = a[2];
  let x1 = b[0];
  let y1 = b[1];
  let z1 = b[2];
  if (z0 < NEAR_M && z1 < NEAR_M) return;
  if (z0 < NEAR_M) {
    const t = (NEAR_M - z0) / (z1 - z0);
    x0 += (x1 - x0) * t;
    y0 += (y1 - y0) * t;
    z0 = NEAR_M;
  } else if (z1 < NEAR_M) {
    const t = (NEAR_M - z0) / (z1 - z0);
    x1 = x0 + (x1 - x0) * t;
    y1 = y0 + (y1 - y0) * t;
    z1 = NEAR_M;
  }
  if (Math.min(z0, z1) > cam.maxRangeM) return;
  camToScreen(cam, x0, y0, z0, s);
  ctx.moveTo(s[0], s[1]);
  camToScreen(cam, x1, y1, z1, s);
  ctx.lineTo(s[0], s[1]);
}

// Lazily cached basemap layers in lat/lon (converted once from Mercator).
const layerLatLon = new Map<string, Float32Array>();
function getLayerLatLon(name: 'rivers' | 'lakes' | 'parks'): Float32Array {
  const hit = layerLatLon.get(name);
  if (hit) return hit;
  const layer = getGeoLayer(name);
  const out = new Float32Array(layer.xy.length);
  for (let i = 0; i < layer.xy.length / 2; i++) {
    out[i * 2] = invMercY(layer.xy[i * 2 + 1]);
    out[i * 2 + 1] = layer.xy[i * 2];
  }
  layerLatLon.set(name, out);
  return out;
}

let radarNearLevel = 0;
/** Radar cell memory (world-anchored), so the 3D colour overlay does not blink while frames/tiles swap. */
const radarCellHold = new Map<number, { level: number; alpha: number; at: number }>();
export const RADAR_CELL_HOLD_MS = 6000, RADAR_CELL_GRACE_MS = 1400;
let radarViewMax = 0, radarViewHeld = 0, radarViewHeldAt = -Infinity, radarNearHeld = 0, radarNearHeldAt = -Infinity;
/** Radar reflectivity band at the camera in the last 3D frame (0 when the radar layer is off). */
export function getRadarNearSeverityLevel(): number { return radarNearLevel; }

export interface Render3dOptions {
  camState: Camera3dState;
  destination?: {destLat: number; destLon: number; label: string} | null;
  hideVehicle?: boolean;
  nearbyStructures?: import('./buildingGeometry').BuildingFootprint[];
  mapTheme: MapTheme;
  forcedAod: boolean;
  isSeries6LowRam: boolean;
  layers: Record<MapLayerKey, boolean>;
  route: ComputedRoute | null;
  routeProgressKm: number;
  laneManeuver?: import('../types/navigation').RouteManeuver | null;
  trekWaypoints: TrekWaypoint[];
  savedPins?: SavedLocationPin[];
  animPhase: number;
  tilePool?: LruTopoTilePool;
  showContours?: boolean;
  roadOverlay?: RoadOverlay | null;
  /** Shade extruded structures with cached Esri imagery + show SAT picture-in-picture (honest: only when tiles are cached). */
  imageryTint?: boolean;
  /** Real raster imagery draped on the 3D ground plane (full main view; replaces the old corner inset). */
  groundImagery?: Array<{ source: ImagerySource; alpha: number; blend?: 'source-over' | 'multiply' }>;
  signagePoints?: import('../types/navigation').SignagePoint[];
  roadCameras?: import('../types/navigation').RoadCamera[];
  communityAlerts?: import('../types/navigation').CommunityAlert[];
  weatherProfile?: import('../types/navigation').WeatherRouteProfile | null;
  /** distance units for far-field landmark labels */
  units?: 'imperial' | 'metric';
  /** false in UltraTrac: never decode the NA road graph just to draw the map (it may have been released from RAM) */
  allowNaDecode?: boolean;
  /** Junction camera: no compass letters, no horizon landmark labels, no attribution line (the panel has its own caption). */
  minimalChrome?: boolean;
  allowRefine?: boolean;
  labelAvoidRects?: Array<[number, number, number, number]>;
  /** Actual camera ground speed (including demo multiplier) so LOD selection keeps up at 8x demo. */
  effectiveSpeedMps?: number;
  terrainRelief?: number;
  terrainDatumM?: number | null;
  nearbyPois?: PoiRecord[];
  gasReference?: import('./gasPrices').GasReferencePrice | null;
  vehicleSpec?: VehicleSilhouetteSpec;
  braking?: boolean;
  brakeIntensity?: number;
  weatherVisual?: ActiveWeatherVisual | null;
}

interface Hit3d {
  x: number;
  y: number;
  poi: PoiRecord;
}

/** Topo contours on the ground plane around the camera (real DEM when loaded). */
function drawContours3d(ctx: CanvasRenderingContext2D, cam: Cam3d, pool: LruTopoTilePool, indexOnly: boolean, isDay: boolean): number {
  const TS = 0.045;
  const cx = Math.floor(cam.lon / TS);
  const cy = Math.floor(cam.lat / TS);
  ctx.lineCap = 'round';
  let count = 0;
  for (const major of [false, true]) {
    if (!major && indexOnly) continue;
    ctx.beginPath();
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const verts = pool.getOrBuildTile(cx + dx, cy + dy, TS, true, true).contourVertices;
        for (let i = 0; i < verts.length; i += 6) {
          const isIdx = verts[i + 4] === 1;
          if (isIdx !== major) continue;
          const elev = groundZ(cam, verts[i], verts[i + 1]);
          strokeSeg3d(ctx, cam, verts[i], verts[i + 1], verts[i + 2], verts[i + 3], elev + 0.25);
          count++;
        }
      }
    }
    ctx.strokeStyle = major
      ? isDay
        ? 'rgba(120,53,15,0.62)'
        : 'rgba(251,191,36,0.45)'
      : isDay
        ? 'rgba(146,64,14,0.34)'
        : 'rgba(251,191,36,0.22)';
    ctx.lineWidth = major ? 1.1 : 0.6;
    ctx.stroke();
  }
  return count;
}

export function renderPerspective3dScene(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  opts: Render3dOptions
): Hit3d[] {
  const {
    camState,
    mapTheme,
    forcedAod,
    isSeries6LowRam,
    layers,
    route,
    routeProgressKm,
    laneManeuver,
    trekWaypoints,
    savedPins = [],
    animPhase,
    tilePool,
    showContours = false,
    roadOverlay = null,
    imageryTint = false,
    groundImagery = [],
    signagePoints = [],
    roadCameras = [],
    communityAlerts = [],
    weatherProfile = null,
    units = 'imperial',
    allowNaDecode = true,
    minimalChrome = false,
    allowRefine = false,
    labelAvoidRects = [],
    effectiveSpeedMps = camState.speedMps,
  } = opts;
  beginGround3dFrame();
  const frameT0 = performance.now();
  ground3dStats.extrudedBuildings = 0; ground3dStats.footprints = 0; ground3dStats.routeSigns = 0; ground3dStats.nearbyMarkers = 0;
  ground3dStats.buildingDots = 0; ground3dStats.buildingCulled = 0; ground3dStats.buildingOnRoadCulled = 0;
  let naShieldCandidates: Array<{ pts: Float32Array; name: string; cls: string }> = [];
  const cam = createCam3d(w, h, camState);
  ground3dStats.cameraLat=cam.lat; ground3dStats.cameraLon=cam.lon;
  ground3dStats.cameraHeading=camState.headingDeg; ground3dStats.cameraHorizonY=cam.horizonY;
  const isSygic = mapTheme === 'SYGIC_VIBRANT' && !forcedAod;
  const isAlpine = mapTheme === 'TOPO_ALPINE' && !forcedAod;
  const isHighContrast = mapTheme === 'HIGH_CONTRAST' && !forcedAod;
  const isDay = (mapTheme === 'DAY' || isSygic || isAlpine || isHighContrast) && !forcedAod;
  const isNvg = mapTheme === 'NVG_RED' && !forcedAod;
  const hy = cam.horizonY;
  const lblFontPx = 8.5 * typeScale();
  const fontStr = (weight: number, px: number) => `${weight} ${px}px ${CANVAS_FONT_FAMILY}`;
  let realTerrainVisible = false;
  let activeSunCoord: HorizontalCoord | null = null;
  const requestedRelief = normalizeTerrainRelief(opts.terrainRelief ?? TERRAIN_VERTICAL_EXAGGERATION);

  // 1. Sky and ground plane; a ridge is drawn only from measured DEM samples.
  if (forcedAod) {
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(0,230,118,0.34)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, hy);
    ctx.lineTo(w, hy);
    ctx.stroke();
  } else {
    const wx = opts.weatherVisual;
    const wxActive = Boolean(wx && wx.kind !== 'OFF' && !isNvg);
    const sky = ctx.createLinearGradient(0, 0, 0, hy + 10);
    if (wxActive && wx!.kind === 'CLEAR_DAY') {
      sky.addColorStop(0, '#0369a1');
      sky.addColorStop(0.55, '#38bdf8');
      sky.addColorStop(1, '#fef9c3');
    } else if (wxActive && wx!.kind === 'CLEAR_NIGHT') {
      sky.addColorStop(0, '#020617');
      sky.addColorStop(0.65, '#0b1530');
      sky.addColorStop(1, '#1e293b');
    } else if (wxActive && (wx!.kind === 'CLOUDY' || wx!.kind === 'SNOW')) {
      sky.addColorStop(0, '#334155');
      sky.addColorStop(0.6, '#64748b');
      sky.addColorStop(1, '#cbd5e1');
    } else if (wxActive && (wx!.kind === 'RAIN' || wx!.kind === 'HAIL')) {
      sky.addColorStop(0, '#0f172a');
      sky.addColorStop(0.55, '#1e293b');
      sky.addColorStop(1, '#475569');
    } else if (isSygic) {
      sky.addColorStop(0, '#0284c7');
      sky.addColorStop(0.55, '#38bdf8');
      sky.addColorStop(1, '#e0f2fe');
    } else if (isAlpine) {
      sky.addColorStop(0, '#0f766e');
      sky.addColorStop(0.58, '#5eead4');
      sky.addColorStop(1, '#ecfdf5');
    } else if (isHighContrast) {
      sky.addColorStop(0, '#0f172a');
      sky.addColorStop(0.55, '#334155');
      sky.addColorStop(1, '#e2e8f0');
    } else if (isDay) {
      sky.addColorStop(0, '#1d4ed8');
      sky.addColorStop(0.55, '#60a5fa');
      sky.addColorStop(1, '#dbeafe');
    } else if (isNvg) {
      sky.addColorStop(0, '#050000');
      sky.addColorStop(0.7, '#1a0404');
      sky.addColorStop(1, '#3b0909');
    } else {
      sky.addColorStop(0, '#040a18');
      sky.addColorStop(0.58, '#0c1d3d');
      sky.addColorStop(0.88, '#173663');
      sky.addColorStop(1, '#264d7a');
    }
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, hy + 6);
    if (wxActive && wx!.kind === 'CLEAR_NIGHT') {
      // Real J2000 night sky: all 12 Zodiac + 12 major constellations static in world celestial coordinates
      renderCelestialSky(ctx, {
        lat: cam.lat,
        lon: cam.lon,
        camHeadingDeg: camState.headingDeg,
        w,
        horizonY: hy,
        focal: cam.focal,
        mode: 'STARS',
      });
    } else if (wxActive && wx!.kind === 'CLEAR_DAY') {
      // Real solar ephemeris sun static in world azimuth/altitude (moves realistically as vehicle turns!)
      activeSunCoord = renderCelestialSky(ctx, {
        lat: cam.lat,
        lon: cam.lon,
        camHeadingDeg: camState.headingDeg,
        w,
        horizonY: hy,
        focal: cam.focal,
        mode: 'SUN',
        forceDaytimeSun: wx!.source === 'USER_OVERRIDE',
      });
    }

    const glow = ctx.createLinearGradient(0, hy - 14, 0, hy + 8);
    glow.addColorStop(0, 'rgba(255,255,255,0)');
    glow.addColorStop(0.75, isDay ? 'rgba(255,255,255,0.48)' : isNvg ? 'rgba(220,38,38,0.18)' : 'rgba(56,189,248,0.22)');
    glow.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, hy - 14, w, 22);

    if (requestedRelief > 0 || showContours) warmTerrain3d(cam.lat, cam.lon, camState.headingDeg, effectiveSpeedMps, cam.camHeightM, isSeries6LowRam);
    // A bare-earth depression does not prove a bridge. Keep the default world surface
    // shared by the satellite mesh, road ribbon and building bases.
    // Decide the terrain frame ONCE, before any layer is drawn. The route, buildings, contours and mesh all read it.
    // Every datum candidate is reconciled with the DEM actually under the camera (fixes the crater-wall distortion).
    const rawCandidate = opts.terrainDatumM === undefined
      ? smoothEyeDatum(resolveEyeDatum(cam.lat, cam.lon), typeof performance !== 'undefined' ? performance.now() : Date.now(), effectiveSpeedMps)
      : opts.terrainDatumM;
    const reconciledEye = reconcileEyeDatum(rawCandidate, cam.lat, cam.lon);
    const eyeElevation = reconciledEye;
    const ground = makeGroundFrame(eyeElevation, requestedRelief);
    cam.ground = ground;
    cam.eyeEleM = ground.active ? ground.datumM : null;
    cam.terrainExag = ground.exag;

    // When climbing steep hills, ensure the camera eye and chase line of sight stay honestly
    // ABOVE the actual terrain surface, so the camera never penetrates or clips through the hill.
    if (!camState.orbit && cam.ground?.active && cam.camBackM > 10) {
      const minClearanceM = Math.max(34, 42 * (camState.zoomScale ?? 1));
      let maxDeficitM = 0;
      for (const t of [0.35, 0.70, 1.0]) {
        const dFwd = -cam.camBackM * t;
        const dEast = dFwd * cam.sinYaw;
        const dNorth = dFwd * cam.cosYaw;
        const gz = groundZ(cam, cam.lat + dNorth / M_PER_DEG, cam.lon + dEast / (M_PER_DEG * cam.cosLat));
        const losHeight = cam.camHeightM * t;
        const deficit = gz - (losHeight - minClearanceM);
        if (deficit > maxDeficitM) maxDeficitM = deficit;
      }
      if (maxDeficitM > 0) {
        cam.camHeightM += maxDeficitM;
        const egoTheta = Math.atan((Math.min(h - 46, Math.round(h * 0.82)) - cam.centerY) / Math.max(1, cam.focal));
        cam.camBackM = cam.camHeightM / Math.max(0.15, Math.tan(cam.sinPitch + egoTheta));
      }
    }

    const gnd = ctx.createLinearGradient(0, hy, 0, h);
    if (isSygic) {
      gnd.addColorStop(0, '#c8e6df');
      gnd.addColorStop(0.2, '#e6f4ea');
      gnd.addColorStop(1, '#eef5ef');
    } else if (isAlpine) {
      gnd.addColorStop(0, '#d6e3cf');
      gnd.addColorStop(0.2, '#ede8d5');
      gnd.addColorStop(1, '#f4efe0');
    } else if (isHighContrast) {
      gnd.addColorStop(0, '#e2e8f0');
      gnd.addColorStop(0.2, '#f8fafc');
      gnd.addColorStop(1, '#ffffff');
    } else if (isDay) {
      gnd.addColorStop(0, '#c8d6cc');
      gnd.addColorStop(0.18, '#e8e4d4');
      gnd.addColorStop(1, '#ede8d9');
    } else if (isNvg) {
      gnd.addColorStop(0, '#1e0606');
      gnd.addColorStop(0.3, '#120303');
      gnd.addColorStop(1, '#090101');
    } else {
      gnd.addColorStop(0, '#1a2f4a');
      gnd.addColorStop(0.16, '#152030');
      gnd.addColorStop(1, '#0e1521');
    }
    ctx.fillStyle = gnd;
    ctx.fillRect(0, hy, w, h - hy);
    if (groundImagery.length) {
      paintGroundDrape(
        ctx,
        cam,
        groundImagery,
        isSeries6LowRam,
        isDay ? '219,234,254' : isNvg ? '59,9,9' : '38,77,122',
        allowRefine && !forcedAod,
        eyeElevation,
        effectiveSpeedMps,
        requestedRelief,
        camState.zoomScale
      );
      if (ground.active && ground3dStats.terrainMeshTris > 0) {
        realTerrainVisible = true;
      } else if (ground3dStats.demEmbossed) {
        realTerrainVisible = true;
      }
    } else {
      ground3dStats.imageryRows = 0; ground3dStats.imageryRowsPainted = 0; ground3dStats.drapeMs = 0;
      ground3dStats.terrainMeshTris = ground.active ? paintElevatedTerrainMesh(ctx, cam, [], eyeElevation, ground.exag, isSeries6LowRam, {sharp:0}) : 0;
      ground3dStats.terrainExag = ground.exag; ground3dStats.demEmbossed = false;
      realTerrainVisible = ground3dStats.terrainMeshTris > 0;
    }

    const dirs: Array<[number, string]> = minimalChrome ? [] : [[0, 'N'], [45, 'NE'], [90, 'E'], [135, 'SE'], [180, 'S'], [225, 'SW'], [270, 'W'], [315, 'NW']];
    ctx.font = fontStr(800, 7.5 * typeScale());
    ctx.textAlign = 'center';
    for (const [deg, lbl] of dirs) {
      const diff = ((deg - camState.headingDeg + 540) % 360) - 180;
      if (Math.abs(diff) > 42) continue;
      ctx.fillStyle = deg === 0 ? '#f87171' : isDay ? '#ffffff' : '#93c5fd';
      ctx.fillText(lbl, w * 0.5 + (diff / 80) * w, Math.max(10, hy - 11));
    }
    ctx.textAlign = 'start';
  }

  // Attribution is drawn once at the bottom of the frame so terrain and imagery credits never collide.

  // Ground grid (optical speed cue)
  const gridStepDeg = 0.0025;
  const latSpanDeg = cam.maxRangeM / M_PER_DEG;
  const lonSpanDeg = latSpanDeg / cam.cosLat;
  const minLat = cam.lat - latSpanDeg;
  const maxLat = cam.lat + latSpanDeg;
  const minLon = cam.lon - lonSpanDeg;
  const maxLon = cam.lon + lonSpanDeg;
  if (!groundImagery.length || forcedAod) {
    ctx.strokeStyle = forcedAod ? 'rgba(0,230,118,0.08)' : isDay ? 'rgba(71,85,105,0.12)' : 'rgba(148,163,184,0.09)';
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    for (let gLat = Math.floor(minLat / gridStepDeg) * gridStepDeg; gLat <= maxLat; gLat += gridStepDeg) {
      strokeSeg3d(ctx, cam, gLat, minLon, gLat, maxLon, 0);
    }
    for (let gLon = Math.floor(minLon / gridStepDeg) * gridStepDeg; gLon <= maxLon; gLon += gridStepDeg) {
      strokeSeg3d(ctx, cam, minLat, gLon, maxLat, gLon, 0);
    }
    ctx.stroke();
  }

  // Topo contours in 3D (TOPO mode)
  if (showContours && tilePool && !forcedAod) {
    const contours = drawContours3d(ctx, cam, tilePool, isSeries6LowRam, isDay);
    realTerrainVisible ||= contours > 0;
  }

  ensureCitySectorsForBbox(minLat, minLon, maxLat, maxLon, true);
  const activeSectors: DecodedAdvOsmSector[] = getAllAdvOsmSectors().filter((s) => {
    const [sMinLat, sMinLon, sMaxLat, sMaxLon] = s.bbox;
    return !(sMaxLat < minLat || sMinLat > maxLat || sMaxLon < minLon || sMinLon > maxLon);
  });

  // 2. Water & protected areas: always render regional rivers/lakes/parks so rural edges around small sectors stay populated
  if (layers.water) {
    sideBegin(cam, cam.maxRangeM);
    {
      const rivers = getGeoLayer('rivers');
      const ll = getLayerLatLon('rivers');
      ctx.strokeStyle = forcedAod ? 'rgba(0,180,216,0.35)' : isDay ? '#4da3db' : '#2e79b5';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      for (let r = 0; r < rivers.ringCount; r++) {
        const b = r * 4;
        if (rivers.bbox[b + 2] < minLon - 0.5 || rivers.bbox[b] > maxLon + 0.5) continue;
        strokeWay3d(ctx, cam, ll, rivers.ringStart[r], rivers.ringLen[r], 2, 0);
      }
      sideStroke(ctx, SIDE_WATER_ALPHA);
      // Lake shores and protected-area (park / forest / wildlife) boundaries — Natural Earth, offline everywhere.
      for (const [name, color, dash] of [
        ['lakes', forcedAod ? 'rgba(0,180,216,0.4)' : isDay ? '#3b8fd0' : '#3a86c4', null],
        ['parks', forcedAod ? 'rgba(0,230,118,0.3)' : isDay ? 'rgba(22,128,61,0.75)' : 'rgba(52,211,153,0.6)', [6, 4]],
      ] as const) {
        const layer = getGeoLayer(name);
        const lll = getLayerLatLon(name);
        ctx.strokeStyle = color;
        ctx.lineWidth = name === 'lakes' ? 2.2 : 1.6;
        ctx.setLineDash(dash ? [...dash] : []);
        ctx.beginPath();
        const myMin = mercYDeg(minLat), myMax = mercYDeg(maxLat);
        for (let r = 0; r < layer.ringCount; r++) {
          const b = r * 4;
          if (layer.bbox[b + 2] < minLon - 0.3 || layer.bbox[b] > maxLon + 0.3 || layer.bbox[b + 3] < myMin - 0.3 || layer.bbox[b + 1] > myMax + 0.3) continue;
          strokeWay3d(ctx, cam, lll, layer.ringStart[r], layer.ringLen[r], 2, 0);
        }
        sideStroke(ctx, SIDE_WATER_ALPHA);
      }
      ctx.setLineDash([]);
    }
    ctx.strokeStyle = forcedAod ? 'rgba(0,180,216,0.45)' : isDay ? '#3897d6' : '#2d7fb8';
    ctx.lineWidth = 3.0;
    ctx.beginPath();
    for (const sec of activeSectors) {
      for (const ww of sec.waterways) strokeWay3d(ctx, cam, sec.waterLatLon, ww.startVert, ww.ptCount, 2, 0);
    }
    sideStroke(ctx, SIDE_WATER_ALPHA);
    sideEnd();
  }

  const overlayIds = new Set(roadOverlay?.lines.filter(l=>l.osmId>0).map(l=>l.osmId));
  // The Natural Earth network is a generalized overview, not verified route geometry.
  // Only the actual selected route polyline is painted as the route ribbon.
  let naRoads: ReturnType<typeof naRoadsNear> = [];
  const naRoadRadiusM = Math.min(14000, Math.max(5000, cam.maxRangeM * 3));
  if (layers.roads && DRAW_GENERALIZED_ROADS_3D) {
    naRoads = naRoadsNear(cam.lat, cam.lon, naRoadRadiusM, isSeries6LowRam, allowNaDecode, route);
  }
  // 3. Roads in AdvOSM legend styling. Clip below horizonY so distant roads never bleed into the sky.
  // Keep regional corridors visible beyond small OTA/sector boxes so background auto-downloads never blink.
  if (layers.roads) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, hy, w, h - hy);
    ctx.clip();
    // Loaded TIGER county boxes carry exact Census centrelines (~5–10 m): generalized overview
    // geometry (≈100 m) is skipped inside them so the 3D roads sit on the satellite pavement
    // instead of floating beside it as mismatched puzzle pieces.
    const tigerBoxes: Array<[number, number, number, number]> = [];
    if (layers.roads) {
      for (const entry of tigerCountiesIntersecting(minLat, minLon, maxLat, maxLon)) {
        const decoded = tigerCountySync(entry);
        if (decoded) tigerBoxes.push(decoded.bbox);
      }
    }
    const inExactStreets = (la: number, lo: number) =>
      tigerBoxes.some((b) => la >= b[0] && la <= b[2] && lo >= b[1] && lo <= b[3]);
    const inSector = (la: number, lo: number) =>
      activeSectors.some((sec) => la >= sec.bbox[0] && la <= sec.bbox[2] && lo >= sec.bbox[1] && lo <= sec.bbox[3]) ||
      Boolean(roadOverlay?.detailBounds?.some((b) => la >= b[1] && la <= b[3] && lo >= b[0] && lo <= b[2])) ||
      inExactStreets(la, lo);

    if (DRAW_GENERALIZED_ROADS_3D && (activeSectors.length === 0 || activeSectors.every((s) => s.isOta))) {
      ctx.lineCap = 'round';
      for (const e of ADVOSM_EDGES) {
        const bounds = CORRIDOR_BOUNDS[e.id];
        if (bounds && (bounds[2] < minLat || bounds[0] > maxLat || bounds[3] < minLon || bounds[1] > maxLon)) continue;
        const geom = getCorridorGeometry(e.id);
        // Never substitute a straight hub-to-hub chord for missing map data.
        if (!geom || (!geom.isRealRoad && !e.isFerry)) continue;
        // Exact local streets already draw this corridor: skip the generalized line at its midpoint.
        if (!e.isFerry && geom.pointCount > 0) {
          const mi = (geom.pointCount >> 1) * 2;
          if (inExactStreets(geom.latLon[mi], geom.latLon[mi + 1])) continue;
        }
        const st = roadStyleFor(e.roadClass, mapTheme, 1.1);
        ctx.beginPath();
        strokeWay3d(ctx, cam, geom.latLon, 0, geom.pointCount, 2, 0.2);
        ctx.strokeStyle = e.isFerry ? 'rgba(56,189,248,0.7)' : st.fill;
        ctx.lineWidth = e.isFerry ? 2.4 : st.width + 1.2;
        ctx.setLineDash(e.isFerry ? [5, 5] : st.dash ?? []);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }

    // Built-in signed-road network (Natural Earth 10m): every Interstate, US, state & provincial route in North
    // America, offline. Skipped inside OSM street sectors (they carry the exact geometry) and where the route
    // ribbon already follows the road.
    {
      let drawnNa = 0;
      ctx.lineCap = 'round';
      // Casing pass first so signed roads read as roads (dark outline) and never as branches of the magenta route.
      for (const pass of ['casing', 'fill'] as const) {
        for (const cls of ['D', 'C', 'B', 'A'] as const) {
          const st = roadStyleFor(cls, mapTheme, 1.0);
          ctx.beginPath();
          for (const r of naRoads) {
            if (r.cls !== cls || r.alongRoute) continue;
            const mid = (r.pts.length >> 2) << 1;
            if (inSector(r.pts[mid], r.pts[mid + 1])) continue;
            strokeWay3d(ctx, cam, r.pts, 0, r.pts.length / 2, 2, 0.15);
            if (pass === 'fill') drawnNa++;
          }
          if (pass === 'casing') {
            ctx.strokeStyle = st.casing ?? (isDay ? 'rgba(15,23,42,0.55)' : 'rgba(0,0,0,0.75)');
            ctx.lineWidth = st.width * 0.85 + 2.2;
            ctx.setLineDash([]);
          } else {
            // Class A is drawn in the legend's red (not the rose used for 2D night fills) so it cannot be confused
            // with the route ribbon; B/C/D keep their legend colours.
            ctx.strokeStyle = cls === 'A' ? (isDay ? '#dc2626' : '#ef4444') : st.fill;
            ctx.lineWidth = st.width * 0.85;
            ctx.setLineDash(st.dash ?? []);
          }
          ctx.stroke();
        }
      }
      ctx.setLineDash([]);
      ground3dStats.naRoads = drawnNa;
      naShieldCandidates = naRoads.filter((r) => !r.alongRoute);
    }

    // Exact Census TIGER streets in 3D (public domain): the same county chunks as the 2D "every
    // street" layer, perspective-projected. Drawn only where a county chunk is decoded in memory;
    // everywhere else the generalized overview above still applies (and says so in the legend).
    sideBegin(cam, cam.maxRangeM);
    if (layers.roads && tigerBoxes.length) {
      const wide = naRoadRadiusM > 8000;
      const maxTiger3d = isSeries6LowRam ? 1200 : 3000;
      const tigerCls = ['A', 'B', 'C', 'B', 'D', '4', '5', 'D'];
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      let seen = 0;
      // Road indices are per-county: collect and draw each county's buckets separately.
      for (const entry of tigerCountiesIntersecting(minLat, minLon, maxLat, maxLon)) {
        const county = tigerCountySync(entry);
        if (!county || seen >= maxTiger3d) continue;
        const { stamp, value } = tigerStamp(county);
        const buckets: number[][] = [[], [], [], [], [], [], [], []];
        forEachTigerRoadInBox(county, minLat, minLon, maxLat, maxLon, (r) => {
          if (seen >= maxTiger3d) return;
          const c = county.cls[r];
          if (wide && c >= 2 && c !== 3) return; // wide view: arterials + ramps only
          buckets[c].push(r); seen++;
        }, stamp, value);
        for (let c = 7; c >= 0; c--) {
          if (!buckets[c].length) continue;
          const st = roadStyleFor(tigerCls[c], mapTheme, 0.9);
          ctx.beginPath();
          for (const r of buckets[c]) {
            if (r >= county.partStart.length - 1) continue;
            const a = county.partStart[r], b = county.partStart[r + 1];
            const n = b - a;
            if (n < 2) continue;
            if (tigerScratch.length < n * 2) tigerScratch = new Float32Array(Math.min(32768, Math.max(tigerScratch.length * 2, n * 2)));
            const m = Math.min(n, tigerScratch.length >> 1);
            for (let i = 0; i < m; i++) {
              tigerScratch[i * 2] = county.coords[(a + i) * 2] / 1e6;
              tigerScratch[i * 2 + 1] = county.coords[(a + i) * 2 + 1] / 1e6;
            }
            strokeWay3d(ctx, cam, tigerScratch, 0, m, 2, 0.22);
          }
          ctx.strokeStyle = st.fill; ctx.lineWidth = st.width; ctx.setLineDash(st.dash ?? []); sideStroke(ctx, SIDE_ROAD_ALPHA);
        }
        // TIGER street-name pills are now rendered in Section 6 with road-parallel 3D tangent alignment
        // and unified frontier-research density deduplication across all road layers.
      }
      ctx.setLineDash([]);
    }

    // Visible, persisted OSM ways from the prepared corridor, not made-up
    // spokes from a reference hub. Drawn below the live route ribbon.
    if (roadOverlay?.lines.length) {
      for (const cls of CLS_ORDER) {
        ctx.beginPath();
        for (const line of roadOverlay.lines) {
          if (line.osmId < 0) continue; // NA-network lines are drawn above from the shared cache
          if (line.cls !== cls || line.bbox[3] < minLat || line.bbox[1] > maxLat || line.bbox[2] < minLon || line.bbox[0] > maxLon) continue;
          strokeWay3d(ctx, cam, line.points, 0, line.points.length / 2, 2, 0.25);
        }
        const style = roadStyleFor(cls, mapTheme, 1);
        ctx.strokeStyle = style.fill;
        ctx.lineWidth = cls === '5' ? 1.2 : style.width;
        ctx.lineCap = cls === '5' ? 'butt' : 'round';
        ctx.setLineDash(cls === '5' ? [3, 3] : style.dash ?? []);
        sideStroke(ctx, SIDE_ROAD_ALPHA);
      }
      ctx.setLineDash([]);
    }

    for (const sec of activeSectors) {
      const buckets: DecodedRoadWay[][] = CLS_ORDER.map(() => []);
      for (const r of sec.roads) {
        if (r.osmId && overlayIds.has(r.osmId)) continue;
        if (r.maxLat < minLat || r.minLat > maxLat || r.maxLon < minLon || r.minLon > maxLon) continue;
        const idx = CLS_INDEX[r.cls];
        if (idx !== undefined) buckets[idx].push(r);
      }

      // Casings (paved and unpaved roads that have one in the legend scheme)
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.setLineDash([]);
      for (let idx = 0; idx < CLS_ORDER.length; idx++) {
        const st = roadStyleFor(CLS_ORDER[idx], mapTheme, 1);
        if (!st.casing || CLS_ORDER[idx] === '5' || buckets[idx].length === 0) continue;
        ctx.beginPath();
        for (const r of buckets[idx]) strokeWay3d(ctx, cam, sec.roadLatLon, r.startVert, r.ptCount, 2, r.isBridge ? 5 : 0);
        ctx.strokeStyle = st.casing;
        ctx.lineWidth = st.width + 1.6;
        sideStroke(ctx, SIDE_CASING_ALPHA);
      }

      // Fills, dashes and trail dots exactly as the AdvOSM road legend defines them
      for (let idx = 0; idx < CLS_ORDER.length; idx++) {
        const cls = CLS_ORDER[idx];
        if (buckets[idx].length === 0) continue;
        if ((cls === 'E' || cls === '5') && isSeries6LowRam && camState.zoomScale > 1.6) continue;
        const st = roadStyleFor(cls, mapTheme, 1);
        ctx.beginPath();
        for (const r of buckets[idx]) strokeWay3d(ctx, cam, sec.roadLatLon, r.startVert, r.ptCount, 2, r.isBridge ? 5 : 0.2);
        ctx.strokeStyle = st.fill;
        ctx.lineWidth = cls === '5' ? 1.2 : st.width;
        ctx.lineCap = cls === '5' ? 'butt' : 'round';
        ctx.setLineDash(cls === '5' ? [3, 3] : st.dash ?? []);
        sideStroke(ctx, SIDE_ROAD_ALPHA);
      }
      ctx.setLineDash([]);
    }
    sideEnd();
    ctx.restore();
  }

  // 3z. Radar is behind the route ribbon: live precipitation radar draped on a WORLD-ANCHORED geographic grid
  // (snapped to fixed Earth lat/lon cells so storm patches stay rock-solid on the 3D terrain during motion/turns
  // instead of strobing with a camera-locked polar mesh). Live data: needs internet, never stored for offline use.
  radar3dCells = 0; radarStatus = ''; radarNearLevel = 0; radarViewMax = 0;
  if (layers.weather && !forcedAod) {
    const frameTime = radarFrameTimeAt(cam.lat, cam.lon);
    const conus = isNexradConus(cam.lat, cam.lon);
    const maxD = Math.max(600, Math.min(cam.maxRangeM * 0.85, 42_000));
    const zr = conus ? (maxD <= 8_500 ? 9 : maxD <= 24_000 ? 8 : 7) : (maxD <= 18_000 ? 7 : 6);
    const nT = 1 << zr, nowT = performance.now();
    const sl = Math.sin(cam.lat * Math.PI / 180);
    const tx = Math.floor(((cam.lon + 180) / 360) * nT), ty = Math.floor((0.5 - Math.log((1 + sl) / (1 - sl)) / (4 * Math.PI)) * nT);
    const warmKey = `${zr}/${tx}/${ty}/${frameTime ?? 0}`;
    if (frameTime && (warmKey !== radarWarmKey || nowT - radarWarmAt > 4000)) {
      radarWarmKey = warmKey; radarWarmAt = nowT;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (ty + dy >= 0 && ty + dy < nT) getTileOrAncestor('WEATHER_RADAR', zr, (tx + dx + nT) % nT, ty + dy, isSeries6LowRam);
      // Warm one coarse backdrop tile (z=5) so high-speed 3D motion never blanks between tile boundaries.
      const s5 = zr - 5;
      if (s5 > 0) getTileOrAncestor('WEATHER_RADAR', 5, (tx >> s5), (ty >> s5), isSeries6LowRam);
    }
    const probeZooms = conus ? [zr, Math.max(5, zr - 1), Math.max(4, zr - 2), 5, 4] : [zr, Math.max(4, zr - 1), 4];
    const gridN = isSeries6LowRam ? 11 : 17;
    const halfGrid = gridN >> 1;
    // Discrete power-of-two geographic step (~1.2 km near, ~2.4 km mid, ~4.8 km far) locked to Earth coordinates
    const stepM = maxD <= 7_000 ? 900 : maxD <= 16_000 ? 1800 : 3600;
    const stepLat = stepM / M_PER_DEG;
    const stepLon = stepM / (M_PER_DEG * Math.max(0.2, cam.cosLat));
    const aheadLat = cam.lat + (maxD * 0.42 * cam.cosYaw) / M_PER_DEG;
    const aheadLon = cam.lon + (maxD * 0.42 * cam.sinYaw) / (M_PER_DEG * Math.max(0.2, cam.cosLat));
    const baseLatIdx = Math.floor(aheadLat / stepLat) - halfGrid;
    const baseLonIdx = Math.floor(aheadLon / stepLon) - halfGrid;
    const verts = (gridN + 1) * (gridN + 1) * 2;
    if (radarXY.length < verts) radarXY = new Float32Array(verts);
    if (frameTime) {
      for (let r = 0; r <= gridN; r++) {
        const la = (baseLatIdx + r) * stepLat;
        for (let c2 = 0; c2 <= gridN; c2++) {
          const lo = (baseLonIdx + c2) * stepLon;
          const k = (r * (gridN + 1) + c2) * 2;
          worldToCam(cam, la, lo, groundZ(cam, la, lo) + 3, SC_T);
          if (SC_T[2] < NEAR_M || SC_T[2] > cam.maxRangeM * 0.95) { radarXY[k] = NaN; continue; }
          camToScreen(cam, SC_T[0], SC_T[1], SC_T[2], SC_S);
          radarXY[k] = SC_S[0]; radarXY[k + 1] = SC_S[1];
        }
      }
    }
    let sampled = 0;
    ctx.save();
    if (frameTime) {
      for (let r = 0; r < gridN; r++) {
        const laMid = (baseLatIdx + r + 0.5) * stepLat;
        for (let c2 = 0; c2 < gridN; c2++) {
          const a = (r * (gridN + 1) + c2) * 2, b2 = a + 2, d1 = a + (gridN + 1) * 2, d2 = d1 + 2;
          if (!Number.isFinite(radarXY[a]) || !Number.isFinite(radarXY[b2]) || !Number.isFinite(radarXY[d1]) || !Number.isFinite(radarXY[d2])) continue;
          const loMid = (baseLonIdx + c2 + 0.5) * stepLon;
          const px = sampleImageryRgbaAt('WEATHER_RADAR', laMid, loMid, probeZooms);
          // World-anchored cell memory: while a newer radar frame is still decoding (sample missing) the
          // last observed band of this exact cell is held for a few seconds instead of blinking off.
          const cellKey = stepM * 4_000_000_000 + ((baseLatIdx + r) & 0xffff) * 65536 + ((baseLonIdx + c2) & 0xffff);
          let sevLevel = 0, cellAlpha = 0;
          if (px) {
            sampled++;
            sevLevel = px[3] >= 40 ? severityFromRadarRgba(px[0], px[1], px[2], px[3]) : 0;
            cellAlpha = Math.min(1, px[3] / 190);
            if (sevLevel >= 2) radarCellHold.set(cellKey, { level: sevLevel, alpha: cellAlpha, at: nowT });
            else {
              // A real "no echo" reading clears the cell only after a short grace (edge pixels alternate).
              const held = radarCellHold.get(cellKey);
              if (held && nowT - held.at < RADAR_CELL_GRACE_MS) { sevLevel = held.level; cellAlpha = held.alpha * (1 - (nowT - held.at) / RADAR_CELL_GRACE_MS); }
              else if (held) radarCellHold.delete(cellKey);
            }
          } else {
            const held = radarCellHold.get(cellKey);
            if (held && nowT - held.at < RADAR_CELL_HOLD_MS) { sevLevel = held.level; cellAlpha = held.alpha; }
          }
          // Reject trace/ground clutter; only moderate or stronger live radar echoes are overlaid.
          if (sevLevel < 2 || cellAlpha <= 0.02) continue;
          if (sevLevel > radarViewMax) radarViewMax = sevLevel;
          const sv = RADAR_SEVERITY_SCALE[sevLevel].rgb;
          ctx.fillStyle = `rgba(${sv[0]},${sv[1]},${sv[2]},${((0.34 + 0.06 * sevLevel) * cellAlpha).toFixed(3)})`;
          ctx.beginPath(); ctx.moveTo(radarXY[a], radarXY[a + 1]); ctx.lineTo(radarXY[b2], radarXY[b2 + 1]);
          ctx.lineTo(radarXY[d2], radarXY[d2 + 1]); ctx.lineTo(radarXY[d1], radarXY[d1 + 1]); ctx.closePath(); ctx.fill();
          radar3dCells++;
        }
      }
    }
    ctx.restore();
    if (radarCellHold.size > 1600) { for (const [k, v] of radarCellHold) if (nowT - v.at > RADAR_CELL_HOLD_MS) radarCellHold.delete(k); if (radarCellHold.size > 1600) radarCellHold.clear(); }
    const here = frameTime ? sampleImageryRgbaAt('WEATHER_RADAR', cam.lat, cam.lon, probeZooms) : null;
    if (here) { radarNearHeld = severityFromRadarRgba(here[0], here[1], here[2], here[3]); radarNearHeldAt = nowT; }
    radarNearLevel = frameTime && nowT - radarNearHeldAt < RADAR_CELL_HOLD_MS ? radarNearHeld : 0;
    // The chip/legend level is held briefly as well, so the UI warning cannot flicker with one frame.
    if (radarViewMax >= 2) { radarViewHeld = radarViewMax; radarViewHeldAt = nowT; }
    else if (nowT - radarViewHeldAt < RADAR_CELL_HOLD_MS) radarViewMax = radarViewHeld;
    reportRadarOverlay(radarViewMax, radarNearLevel, radar3dCells);
    const provider = conus ? 'NOAA MRMS/IEM' : 'RainViewer';
    const utc = frameTime ? new Date(frameTime).toISOString().slice(11,16) + 'Z' : '';
    radarStatus = !frameTime ? 'Radar unavailable/stale' : sampled === 0 ? 'Radar loading · ' + provider : radar3dCells ? `${provider} ${utc}` : `${provider} ${utc} · no strong echoes`;
  }

  // 4. Route ribbon with animated direction chevrons
  if (route && route.pointCount > 1) {
    const poly = route.polyline;
    const routeHasVerifiedElevation = hasVerifiedRouteElevation(route);
    // Full continental itineraries may have tens of thousands of vertices. Keep
    // all of them for navigation, but project only a local odometer window in 3D.
    const startIdx = Math.max(0, routeDistanceIndex(poly, route.pointCount, Math.max(0, routeProgressKm - 0.3)) - 2);
    const routeFarM = routeFarRangeM(cam, isSeries6LowRam);
    const horizonKm = (routeFarM + cam.camBackM) / 1000 + 0.5;
    // A retraced window can have many dense points beside a kilometre-long coarse edge. Include a
    // segment past the requested distance so the route never disappears when the nearest-index lookup
    // lands on the last point behind the vehicle (particularly at high demo speeds).
    const endIdx = Math.min(route.pointCount - 1, Math.max(startIdx + 2, routeDistanceIndex(poly, route.pointCount, routeProgressKm + horizonKm) + 2));
    const remCount = Math.max(0, endIdx - startIdx + 1);
    if (remCount >= 2) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (route.kind === 'DIRECT') ctx.setLineDash([8, 5]);
      // Unknown/estimated profiles stay on the flat ground side of the horizon.
      // Verified DEM profiles may project above a flat horizon only when real
      // topography rises; a descent naturally projects below it.
      if (!routeHasVerifiedElevation) {
        ctx.beginPath();
        ctx.rect(0, hy + 0.5, w, h - hy);
        ctx.clip();
      }
      // Taper + horizon fade (routeTaperAt): casing, ribbon, then world-anchored centre dashes.
      if (!forcedAod) strokeRouteTapered(ctx, cam, poly, startIdx, remCount, 0.6, routeHasVerifiedElevation, routeFarM, 10, '#ffffff', 1);
      strokeRouteTapered(ctx, cam, poly, startIdx, remCount, 0.8, routeHasVerifiedElevation, routeFarM, forcedAod ? 3.2 : 6.6, forcedAod ? '#00e676' : '#e11d9a', 1);
      if (!forcedAod) {
        routeDashesTapered(ctx, cam, poly, startIdx, remCount, 1.0, routeFarM, routeProgressKm + 2.4, 1.8, 6.2, (animPhase % 1) * 8, 1600, 2.4, '#ffffff', 0.9);

        // Cohesive JCV <-> Big-View OSM Lane Guidance overlay:
        // Uses buildCohesiveLaneSpec — the exact same lane count, divider geometry, active lane indices,
        // and as-of-user-date freshness audit as JunctionViewPanel so JCV and 3D big view never disagree.
        const toJunction = laneManeuver ? laneManeuver.cumulativeDistanceKm - routeProgressKm : Infinity;
        const upcoming = toJunction > 0.007 && toJunction <= 0.38 ? laneManeuver : null;
        const cohesiveLaneSpec = buildCohesiveLaneSpec(upcoming, route);
        if (upcoming && cohesiveLaneSpec) {
          const approach = laneApproachPoints(route, upcoming, Math.max(0, routeProgressKm - 0.02));
          const lCount = approach.length;
          if (lCount >= 2) {
            const buildOffsetPolyline = (offsetM: number): Float32Array => {
              const buf = new Float32Array(lCount * 2);
              for (let k = 0; k < lCount; k++) {
                const [lat, lon] = offsetLanePoint(approach, k, offsetM);
                buf[k * 2] = lat; buf[k * 2 + 1] = lon;
              }
              return buf;
            };
            ctx.save();
            // Subtle white dashed dividers for each OSM lane boundary (identical to JCV columns)
            const isStale = cohesiveLaneSpec.freshness.tier === 'STALE' || cohesiveLaneSpec.freshness.tier === 'UNVERIFIED_DATE';
            ctx.strokeStyle = isStale ? 'rgba(226,232,240,0.46)' : 'rgba(248,250,252,0.62)';
            ctx.lineWidth = 1.25;
            ctx.setLineDash([5, 7]);
            for (const divOffM of cohesiveLaneSpec.dividerOffsetsM) {
              const divPts = buildOffsetPolyline(divOffM);
              ctx.beginPath();
              strokeWay3d(ctx, cam, divPts, 0, lCount, 2, 0.9, false);
              ctx.stroke();
            }
            // Match the JCV amber highlight verbatim (restrained opacity when date is stale/unverified).
            if (cohesiveLaneSpec.activeIndices.length > 0) {
              ctx.strokeStyle = isStale ? 'rgba(251,191,36,0.72)' : 'rgba(251,191,36,0.95)';
              ctx.lineWidth = 3.2;
              ctx.setLineDash([7, 7]);
              ctx.lineDashOffset = -animPhase * 16;
              for (const li of cohesiveLaneSpec.activeIndices) {
                const lanePts = buildOffsetPolyline(cohesiveLaneSpec.centreOffsetsM[li]);
                ctx.beginPath();
                strokeWay3d(ctx, cam, lanePts, 0, lCount, 2, 1.05, false);
                ctx.stroke();
              }
            }
            ctx.restore();
          }
        }
        // Behind-terrain spans: dim the ribbon with a dark veil plus a dashed
        // "behind" hatch so a road disappearing behind a hill reads honestly.
        // Buildings already occlude naturally (drawn after the ribbon).
        const hidden = routeOcclusionRanges(cam, poly, route, startIdx, remCount, routeProgressKm, performance.now());
        if (hidden.length > 0) {
          ctx.save();
          ctx.setLineDash([]);
          for (const [a, b] of hidden) strokeRouteTapered(ctx, cam, poly, a, b - a + 1, 0.8, routeHasVerifiedElevation, routeFarM, 6.6, '#0b1220', 0.55);
          for (const [a, b] of hidden) routeDashesTapered(ctx, cam, poly, a, b - a + 1, 1.0, routeFarM, routeProgressKm + 2.4, 1.4, 3.2, 0, 1600, 2.0, '#ffffff', 0.9);
          ctx.restore();
        }
      }
      ctx.restore();
    }
  }

  // 5. Mapped building footprints with estimated or recorded heights. Clip faces at the
  // camera's near plane and scale range with camera height/backset so 3D buildings render at EVERY zoom level.
  if (layers.buildings && !forcedAod) {
    ground3dStats.buildingOnRoadCulled = (roadOverlay?.buildingsCulledOnRoads ?? 0) + activeSectors.reduce((n, s) => n + (s.buildingsCulledOnRoads ?? 0), 0);
    const bldgT0 = performance.now();
    const maxMemory = getMemoryBudgetProfile(isSeries6LowRam) === 'ULTRA_512M';
    const bldgRangeM = Math.min(cam.maxRangeM * 0.90, Math.max(isSeries6LowRam ? 960 : 2400, cam.camBackM + (isSeries6LowRam ? 1100 : maxMemory ? 8000 : 4500)));
    const fullExtrudeRangeM = Math.min(bldgRangeM * 0.94, cam.camBackM + (isSeries6LowRam ? 950 : maxMemory ? 7200 : 3900));
    // Far-dot tier: cheap 2 px centroid markers from the end of full range out toward the
    // visible horizon (honest LOD — dots are dots, never fake extrusions; counts are capped).
    const farDotRangeM = Math.min(cam.maxRangeM * 0.95, cam.camBackM + (isSeries6LowRam ? 3500 : maxMemory ? 14000 : 9500));
    const farDotCap = isSeries6LowRam ? 350 : 900;
    const BUILDING_NEAR_M = 18;
    const knownFootprints = new Set<string>();
    const candidates: Array<{ building: DecodedBuilding; points: ArrayLike<number>; zDepth: number; groundEle: number }> = [];
    // Buildings can extend above the ground horizon. The old ground-only clip
    // chopped high-rises at `hy` in both the Canvas and GPU composition paths.
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();
    const addBuilding = (building: DecodedBuilding, points: ArrayLike<number>) => {
      const dE = (building.cLon - cam.lon) * M_PER_DEG * cam.cosLat;
      const dN = (building.cLat - cam.lat) * M_PER_DEG;
      const dist2 = dE * dE + dN * dN;
      if (dist2 > bldgRangeM * bldgRangeM) return;
      // Behind-camera pre-cull BEFORE any DEM sample or projection: the face clipper only
      // handles the near plane, so fully-behind centres were paying full price for nothing.
      if (dE * cam.sinYaw + dN * cam.cosYaw < -60) { ground3dStats.buildingCulled++; return; }
      const forward = dE * cam.sinYaw + dN * cam.cosYaw + cam.camBackM;
      const right = Math.abs(dE * cam.cosYaw - dN * cam.sinYaw);
      if (right > Math.max(0, forward) * (w / (2 * cam.focal) + 0.22) + 180) { ground3dStats.buildingCulled++; return; }
      const gEle = groundZ(cam, building.cLat, building.cLon);
      worldToCam(cam, building.cLat, building.cLon, gEle, SC_T);
      // Keep partially visible footprints even when their centres cross the near plane.
      // The face clipper handles the plane; only obviously distant centres are discarded.
      if (SC_T[2] < -80 || SC_T[2] > bldgRangeM + cam.camBackM) return;
      const idKey = building.osmId ? `osm:${building.osmId}` : '';
      const geometryKey = footprintKey(points, building.startVert, building.ptCount);
      if ((idKey && knownFootprints.has(idKey)) || knownFootprints.has(geometryKey)) return;
      if (idKey) knownFootprints.add(idKey);
      knownFootprints.add(geometryKey);
      candidates.push({ building, points, zDepth: SC_T[2], groundEle: gEle });
    };
    const glStyle = (b: DecodedBuilding): GLBuildingStyle => {
      const rgb = footprintMaterial(b.kind, isDay, isNvg);
      const height = buildingDisplayHeight(b.heightM, b.heightSource, imageryTint, b.buildingType);
      // Opaque: translucent depth-written walls let ground imagery show through and hid back walls (wrong colours).
      // Estimated heights are disclosed with a lighter tone, never translucency.
      const est = b.heightSource !== 'height' && b.heightSource !== 'levels';
      const shown: [number, number, number] = est && imageryTint ? [Math.round(rgb[0] * 0.85 + 38), Math.round(rgb[1] * 0.85 + 38), Math.round(rgb[2] * 0.85 + 38)] : rgb;
      const alpha = 1;
      return { rgb: shown, alpha, height, base: b.minHeightM ?? 0, key: `${shown.join(',')}|${alpha}|${height}|${b.minHeightM ?? 0}` };
    };
    let glDrawn = false, glRadiusM = 0;
    if (webglGroundReady(w, h)) {
      const r = paintBuildingsGL(ctx, cam, roadOverlay?.buildings as FootprintLike[] | undefined, opts.nearbyStructures as FootprintLike[] | undefined,
        activeSectors, glStyle, `${isDay}|${isNvg}|${imageryTint}`, isSeries6LowRam);
      glDrawn = r.drawn; glRadiusM = r.radius;
    }
    // Far-dot sources are collected without copying/preparing footprints when WebGL already drew the meshes.
    const dotSources: Array<{ cLat: number; cLon: number }> = [];
    const scanFootprints = (list: NonNullable<typeof roadOverlay>['buildings'] | undefined) => {
      if (!list) return;
      for (let i = 0; i < list.length; i++) {
        const footprint = list[i];
        const box = footprint.bbox;
        dotSources.push({ cLat: (box[1] + box[3]) * 0.5, cLon: (box[0] + box[2]) * 0.5 });
        if (!glDrawn) {
          const prepared = preparedFootprint(footprint);
          addBuilding(prepared.building, prepared.points);
        }
      }
    };
    scanFootprints(roadOverlay?.buildings);
    scanFootprints(opts.nearbyStructures);
    for (const sec of activeSectors) {
      for (const building of sec.buildings) {
        dotSources.push(building);
        if (!glDrawn) addBuilding(building, sec.bldgLatLon);
      }
    }
    candidates.sort((a, b) => b.zDepth - a.zDepth);
    // Ultra 512 MB profile can afford more extrusions per frame; Series 6 stays capped for thermal headroom.
    // The budget breathes with measured frame cost (EMA): sustained > 14 ms passes scale down to 50%,
    // fast passes recover toward 100%. The scale is disclosed via ground3dStats.buildingMs.
    const maxDraw = isSeries6LowRam ? 180 : maxMemory ? 1600 : 700; // stable deterministic cap: no load-driven model popping
    const basePts: number[] = [];
    const roofPts: number[] = [];
    const baseCam: number[] = [];
    const roofCam: number[] = [];
    const wallCam: number[] = [];
    const wallPts: number[] = [];
    const camZ: number[] = [];
    const wallStroke = isDay ? 'rgba(71,85,105,0.42)' : 'rgba(10,16,28,0.68)';
    const shadeRgb = shadeCached;
    // Consistent NW sun direction in world east/north space for realistic 360-degree lighting as the camera turns
    const sunE = -0.56, sunN = 0.83;
    const fadeStartM = bldgRangeM * 0.74;
    const prevAlpha = ctx.globalAlpha;

    if (!glDrawn) for (let ci = Math.max(0, candidates.length - maxDraw); ci < candidates.length; ci++) {
      const { building: b, points, zDepth, groundEle } = candidates[ci];
      const renderHeight = buildingDisplayHeight(b.heightM, b.heightSource, imageryTint, b.buildingType);
      const baseHeight = b.minHeightM ?? 0;
      const distFade = zDepth > fadeStartM ? Math.max(0.1, 1 - (zDepth - fadeStartM) / Math.max(40, bldgRangeM - fadeStartM)) : 1;
      const baseColor = footprintMaterial(b.kind, isDay, isNvg);

      basePts.length = 0;
      roofPts.length = 0;
      baseCam.length = 0;
      roofCam.length = 0;
      camZ.length = 0;
      let signedArea2 = 0;
      const n = b.ptCount;
      const estimatedHeight = b.heightSource !== 'height';
      const extrudeNow = renderHeight > baseHeight && zDepth <= fullExtrudeRangeM;

      // Small houses sit on effectively one DEM cell: reuse the centre elevation instead of
      // paying 2 DEM samples per vertex (a 6-vertex house drops from ~12 samples to 0 here).
      // Large footprints keep honest per-vertex drape so warehouses still follow slopes.
      let spanM = 0;
      if (cam.ground?.active) {
        let mnLa = Infinity, mxLa = -Infinity, mnLo = Infinity, mxLo = -Infinity;
        for (let k = 0; k < n; k++) {
          const vv = b.startVert + k;
          const a = points[vv * 2], o = points[vv * 2 + 1];
          if (a < mnLa) mnLa = a; if (a > mxLa) mxLa = a;
          if (o < mnLo) mnLo = o; if (o > mxLo) mxLo = o;
        }
        spanM = Math.max((mxLa - mnLa) * M_PER_DEG, (mxLo - mnLo) * M_PER_DEG * cam.cosLat);
      }
      const flatEle = spanM < 60;

      for (let i = 0; i < n; i++) {
        const v = b.startVert + i;
        const la = points[v * 2];
        const lo = points[v * 2 + 1];
        if (i < n - 1) {
          const vn = b.startVert + i + 1;
          signedArea2 += (lo - b.cLon) * (points[vn * 2] - b.cLat) - (points[vn * 2 + 1] - b.cLon) * (la - b.cLat);
        }
        // groundEle is already relative display relief, not an absolute DEM elevation.
        // NOTE: surfaceElevationAt returns null only when no DEM is cached; groundZ then
        // returns 0 (flat), so a missing tile can never strand vertEle as null.
        let vertEle = groundEle;
        if (!flatEle && cam.ground?.active) {
          const vertexDem = surfaceElevationAt(cam, la, lo);
          if (vertexDem !== null) vertEle = groundZ(cam, la, lo);
        }
        worldToCam(cam, la, lo, vertEle + baseHeight, SC_T);
        baseCam.push(SC_T[0], SC_T[1], SC_T[2]);
        camZ.push(SC_T[2]);
        if (extrudeNow) {
          worldToCam(cam, la, lo, vertEle + renderHeight, SC_T);
          roofCam.push(SC_T[0], SC_T[1], SC_T[2]);
        }
      }
      const baseCount = clipProjectPolygon(cam, baseCam, BUILDING_NEAR_M, basePts);
      const roofCount = extrudeNow ? clipProjectPolygon(cam, roofCam, BUILDING_NEAR_M, roofPts) : baseCount;
      if (baseCount < 3 && roofCount < 3) continue;
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const arr of extrudeNow ? [basePts, roofPts] : [basePts]) {
        for (let i = 0; i < arr.length; i += 2) {
          minX = Math.min(minX, arr[i]); maxX = Math.max(maxX, arr[i]);
          minY = Math.min(minY, arr[i + 1]); maxY = Math.max(maxY, arr[i + 1]);
        }
      }
      if (maxX < -40 || minX > w + 40 || maxY < -24 || minY > h + 40) continue;
      if (extrudeNow) ground3dStats.extrudedBuildings++;
      else ground3dStats.footprints++;
      // A mapped footprint does not prove roof shape or height. Keep approximations subdued over actual aerial photography.
      ctx.globalAlpha = distFade * (imageryTint && estimatedHeight ? (extrudeNow ? 0.66 : 0.30) : 1);

      // Ground-contact footprint shadow for crisp anchoring onto Satellite/Topo
      if (extrudeNow) {
        if (baseCount >= 3) {
          ctx.beginPath();
          ctx.moveTo(basePts[0], basePts[1] + 1.2);
          for (let i = 1; i < baseCount; i++) ctx.lineTo(basePts[i * 2], basePts[i * 2 + 1] + 1.2);
          ctx.closePath();
          ctx.fillStyle = 'rgba(0,0,0,0.22)';
          ctx.fill();
        }

        // Exact world-space front-face culling & painter-ordered wall extrusion (solid closed 3D models from all 360° angles)
        const ccw = signedArea2 >= 0;
        const camEyeE = -cam.camBackM * cam.sinYaw;
        const camEyeN = -cam.camBackM * cam.cosYaw;
        const frontWalls: Array<{ i: number; zMid: number; sunFactor: number }> = [];
        for (let i = 0; i < n - 1; i++) {
          const v0 = b.startVert + i;
          const v1 = b.startVert + i + 1;
          const la0 = points[v0 * 2], lo0 = points[v0 * 2 + 1];
          const la1 = points[v1 * 2], lo1 = points[v1 * 2 + 1];
          const de = (lo1 - lo0) * cam.cosLat;
          const dn = la1 - la0;
          const len = Math.hypot(de, dn);
          if (len <= 1e-9) continue;
          // Outward unit normal in world (east, north): CCW -> (dn, -de), CW -> (-dn, de)
          const ne = (ccw ? dn : -dn) / len;
          const nn = (ccw ? -de : de) / len;
          // Vector from wall midpoint to camera eye in world metres
          const midE = ((lo0 + lo1) * 0.5 - cam.lon) * M_PER_DEG * cam.cosLat;
          const midN = ((la0 + la1) * 0.5 - cam.lat) * M_PER_DEG;
          const toCamE = camEyeE - midE;
          const toCamN = camEyeN - midN;
          if (ne * toCamE + nn * toCamN <= 0) continue; // strictly back-facing wall
          const sunFactor = 0.44 + 0.52 * Math.max(0, Math.min(1, 0.5 + 0.5 * (ne * sunE + nn * sunN)));
          frontWalls.push({ i, zMid: (camZ[i] + camZ[i + 1]) * 0.5, sunFactor });
        }
        // Sort front walls far-to-near so concave / L-shaped buildings occlude cleanly without artifacts
        if (frontWalls.length > 2) frontWalls.sort((a, b2) => b2.zMid - a.zMid);
        ctx.strokeStyle = wallStroke;
        ctx.lineWidth = 0.55;
        for (let wi = 0; wi < frontWalls.length; wi++) {
          const { i, sunFactor } = frontWalls[wi];
          wallCam.length = 0;
          for (const [vertices, index] of [[baseCam, i], [baseCam, i + 1], [roofCam, i + 1], [roofCam, i]] as const) {
            wallCam.push(vertices[index * 3], vertices[index * 3 + 1], vertices[index * 3 + 2]);
          }
          const wallCount = clipProjectPolygon(cam, wallCam, BUILDING_NEAR_M, wallPts);
          if (wallCount < 3) continue;
          ctx.fillStyle = shadeRgb(baseColor[0], baseColor[1], baseColor[2], sunFactor);
          ctx.beginPath();
          ctx.moveTo(wallPts[0], wallPts[1]);
          for (let k = 1; k < wallCount; k++) ctx.lineTo(wallPts[k * 2], wallPts[k * 2 + 1]);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
      }

      const capPts = extrudeNow ? roofPts : basePts;
      const capCount = extrudeNow ? roofCount : baseCount;
      if (capCount >= 3) {
        ctx.beginPath();
        ctx.moveTo(capPts[0], capPts[1]);
        for (let i = 1; i < capCount; i++) ctx.lineTo(capPts[i * 2], capPts[i * 2 + 1]);
        ctx.closePath();
        ctx.fillStyle = shadeRgb(baseColor[0], baseColor[1], baseColor[2], isDay ? 1.06 : 0.94);
        ctx.fill();
        ctx.strokeStyle = isDay ? 'rgba(255,255,255,0.45)' : 'rgba(203,213,225,0.42)';
        ctx.lineWidth = 0.7;
        ctx.stroke();
      }
    }
    // Far-dot tier: honest "as far as the eye can see" — centroid markers past full range,
    // one memoized elevation + one projection each, batched into a single fill. Never extrusions.
    if (farDotRangeM > bldgRangeM && dotSources.length) {
      const dotNear2 = (glDrawn ? Math.max(bldgRangeM, glRadiusM) : bldgRangeM) ** 2;
      const dotFar2 = farDotRangeM * farDotRangeM;
      let dots = 0;
      ctx.fillStyle = isDay ? 'rgba(71,85,105,0.85)' : 'rgba(203,213,225,0.8)';
      ctx.beginPath();
      for (const s of dotSources) {
        if (dots >= farDotCap) break;
        const dE = (s.cLon - cam.lon) * M_PER_DEG * cam.cosLat;
        const dN = (s.cLat - cam.lat) * M_PER_DEG;
        const d2 = dE * dE + dN * dN;
        if (d2 <= dotNear2 || d2 > dotFar2) continue;
        if (dE * cam.sinYaw + dN * cam.cosYaw < 0) continue;
        const ele = groundZ(cam, s.cLat, s.cLon);
        worldToCam(cam, s.cLat, s.cLon, ele, SC_T);
        if (SC_T[2] < BUILDING_NEAR_M || SC_T[2] > farDotRangeM + cam.camBackM) continue;
        const sy = cam.centerY - (cam.focal * SC_T[1]) / Math.max(1, SC_T[2]);
        if (sy < hy - 12 || sy > h + 8) continue;
        const sx = w / 2 + (cam.focal * SC_T[0]) / Math.max(1, SC_T[2]);
        if (sx < -8 || sx > w + 8) continue;
        ctx.rect(sx - 1, sy - 1, 2, 2);
        dots++;
      }
      if (dots > 0) { ctx.fill(); ground3dStats.buildingDots += dots; }
    }
    const bldgMs = performance.now() - bldgT0;
    ground3dStats.buildingMs = Math.round(bldgMs * 100) / 100;

    ctx.globalAlpha = prevAlpha;
    ctx.restore();
  }

  // 5b. 3D landmark models (Sygic-style meshes, depth-sorted triangles)
  if (layers.buildings && !forcedAod) {
    const mTmp = SC_T;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();
    const modelFace: number[] = []; const modelProjected: number[] = [];
    for (const model of getAllModels3D()) {
      if (Math.abs(model.lat - cam.lat) * M_PER_DEG > cam.maxRangeM * 0.9) continue;
      if (Math.abs(model.lon - cam.lon) * M_PER_DEG * cam.cosLat > cam.maxRangeM * 0.9) continue;
      const dN = (model.lat - cam.lat) * M_PER_DEG;
      const dE = (model.lon - cam.lon) * M_PER_DEG * cam.cosLat;
      if (dE * cam.sinYaw + dN * cam.cosYaw + cam.camBackM < -model.scaleM * 2) continue;
      const modelEle = groundZ(cam, model.lat, model.lon);
      worldToCam(cam, model.lat, model.lon, modelEle, mTmp);
      if (mTmp[2] < -model.scaleM * 2 || mTmp[2] > cam.maxRangeM) continue;
      const cosY = Math.cos(model.yawDeg * D2R);
      const sinY = Math.sin(model.yawDeg * D2R);
      const verts = model.vertices;
      const projV: Array<[number, number, number, number]> = new Array(model.vertexCount);
      for (let vi = 0; vi < model.vertexCount; vi++) {
        const lx = verts[vi * 3] * model.scaleM;
        const ly = verts[vi * 3 + 1] * model.scaleM;
        const lz = verts[vi * 3 + 2] * model.scaleM;
        const rx = lx * cosY - ly * sinY;
        const ry = lx * sinY + ly * cosY;
        worldToCam(cam, model.lat + ry / M_PER_DEG, model.lon + rx / (M_PER_DEG * cam.cosLat), modelEle + lz, mTmp);
        projV[vi] = [mTmp[0], mTmp[1], mTmp[2], lz];
      }
      const triList: Array<{ a: number; b: number; c: number; z: number; zH: number }> = [];
      const faces = model.faces;
      for (let fi = 0; fi + 2 < faces.length; fi += 3) {
        const a = faces[fi], b = faces[fi + 1], c = faces[fi + 2];
        if (a >= projV.length || b >= projV.length || c >= projV.length) continue;
        const pa = projV[a], pb = projV[b], pc = projV[c];
        if (pa[2] < NEAR_M && pb[2] < NEAR_M && pc[2] < NEAR_M) continue;
        triList.push({ a, b, c, z: (pa[2] + pb[2] + pc[2]) / 3, zH: (pa[3] + pb[3] + pc[3]) / 3 });
      }
      triList.sort((u, v) => v.z - u.z);
      for (const tri of triList) {
        const pa = projV[tri.a], pb = projV[tri.b], pc = projV[tri.c];
        modelFace.length = 0;
        for (const v of [pa, pb, pc]) modelFace.push(v[0], v[1], v[2]);
        modelProjected.length = 0;
        const count = clipProjectPolygon(cam, modelFace, NEAR_M, modelProjected);
        if (count < 3) continue;
        ctx.beginPath();
        ctx.moveTo(modelProjected[0], modelProjected[1]);
        for (let i = 1; i < count; i++) ctx.lineTo(modelProjected[i * 2], modelProjected[i * 2 + 1]);
        ctx.closePath();
        ctx.fillStyle = tri.zH > model.scaleM * 0.68 ? model.accentColor : model.color;
        ctx.fill();
        ctx.strokeStyle = 'rgba(15,23,42,0.42)';
        ctx.lineWidth = 0.7;
        ctx.stroke();
      }
      if (layers.labels) {
        worldToCam(cam, model.lat, model.lon, modelEle + model.scaleM * 1.15, mTmp);
        if (mTmp[2] > NEAR_M && mTmp[2] < 950) {
          camToScreen(cam, mTmp[0], mTmp[1], mTmp[2], SC_S);
          ctx.font = fontStr(800, lblFontPx);
          ctx.textAlign = 'center';
          ctx.strokeStyle = isDay ? 'rgba(255,255,255,0.95)' : 'rgba(0,0,0,0.95)';
          ctx.lineWidth = 2.8;
          ctx.strokeText(`★ ${model.name}`, SC_S[0], SC_S[1] - 4);
          ctx.fillStyle = isDay ? '#b45309' : '#fde047';
          ctx.fillText(`★ ${model.name}`, SC_S[0], SC_S[1] - 4);
          ctx.textAlign = 'start';
        }
      }
    }
    ctx.restore();
  }

  ctx.textBaseline = 'alphabetic';
  // 6. Pins, waypoints, POIs, road labels
  const hits: Hit3d[] = [];
  const placed: Array<[number, number, number, number]> = [...labelAvoidRects];
  const boxFits = (x0: number, y0: number, x1: number, y1: number) => {
    if (x0 < 4 || x1 > w - 4 || y0 < hy + 2 || y1 > h - 18) return false;
    for (const r of placed) if (x0 < r[2] && x1 > r[0] && y0 < r[3] && y1 > r[1]) return false;
    placed.push([x0, y0, x1, y1]);
    return true;
  };

  for (const pin of savedPins) {
    worldToCam(cam, pin.lat, pin.lon, 16, SC_T);
    if (SC_T[2] < NEAR_M || SC_T[2] > cam.maxRangeM * 0.9) continue;
    camToScreen(cam, SC_T[0], SC_T[1], SC_T[2], SC_S);
    if (SC_S[0] < 0 || SC_S[0] > w || SC_S[1] < hy) continue;
    ctx.beginPath();
    ctx.arc(SC_S[0], SC_S[1], 6, 0, Math.PI * 2);
    ctx.fillStyle = '#06b6d4';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  for (const wp of trekWaypoints) {
    worldToCam(cam, wp.lat, wp.lon, 14, SC_T);
    if (SC_T[2] < NEAR_M || SC_T[2] > cam.maxRangeM * 0.85) continue;
    camToScreen(cam, SC_T[0], SC_T[1], SC_T[2], SC_S);
    if (SC_S[0] < 0 || SC_S[0] > w || SC_S[1] < hy) continue;
    ctx.beginPath();
    ctx.arc(SC_S[0], SC_S[1], 6, 0, Math.PI * 2);
    ctx.fillStyle = wp.checked ? '#10b981' : '#f59e0b';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  // Only the explicit Search around results get category logos. They do not turn into pseudo 3D buildings.
  if (!forcedAod && opts.nearbyPois?.length) {
    for (const poi of opts.nearbyPois.slice(0, isSeries6LowRam ? 12 : 22)) {
      if (Math.abs(poi.lat-cam.lat)*M_PER_DEG > cam.maxRangeM || Math.abs(poi.lon-cam.lon)*cam.cosLat*M_PER_DEG > cam.maxRangeM) continue;
      worldToCam(cam,poi.lat,poi.lon,groundZ(cam,poi.lat,poi.lon),SC_T);
      if (SC_T[2]<NEAR_M || SC_T[2]>cam.maxRangeM) continue;
      camToScreen(cam,SC_T[0],SC_T[1],SC_T[2],SC_S);
      const [x,y]=SC_S;
      if (!boxFits(x-10,y-24,x+10,y+3)) continue;
      drawNearbyMarker(ctx,poi.kind,x,y,poiMarkerScale(SC_T[2]),poi.glyph);
      if (layers.labels && SC_T[2] < 1300 && poi.name) {
        ctx.save();
        ctx.font = fontStr(700, lblFontPx * 0.86);
        const gasRef = poi.kind === 'fuel' ? opts.gasReference : null;
        const fuelSuffix =
          poi.kind === 'fuel' && gasRef && gasRef.priceUsdPerGallon !== null
            ? ` · ~$${gasRef.priceUsdPerGallon.toFixed(2)} avg${gasRef.regionalDeltaUsd != null ? (gasRef.regionalDeltaUsd <= -0.02 ? ' ▼' : gasRef.regionalDeltaUsd >= 0.02 ? ' ▲' : '') : ''}`
            : poi.kind === 'fuel'
              ? ' · pump n/a'
              : '';
        const tag = `${poi.name.slice(0, 16)}${fuelSuffix}`;
        const tw = ctx.measureText(tag).width + 6;
        const lx = Math.max(4, Math.min(w - tw - 4, x - tw * 0.5));
        const ly = y - 35;
        if (ly > hy + 8 && boxFits(lx, ly, lx + tw, ly + 11)) {
          ctx.fillStyle = poi.kind === 'fuel' ? 'rgba(8,47,73,0.92)' : isDay ? 'rgba(255,255,255,0.9)' : 'rgba(2,6,23,0.84)';
          ctx.beginPath(); ctx.roundRect(lx, ly, tw, 11, 3); ctx.fill();
          ctx.fillStyle = poi.kind === 'fuel' ? '#bae6fd' : isDay ? '#0f172a' : '#f8fafc';
          ctx.textBaseline = 'middle';
          ctx.fillText(tag, lx + 3, ly + 5.5);
        }
        ctx.restore();
      }
      hits.push({x,y:y-14,poi}); ground3dStats.nearbyMarkers++;
    }
  }

  if (layers.pois && !forcedAod) {
    let drawn = 0;
    for (const poi of getPoiIndex()) {
      if (drawn >= 18) break;
      if (Math.abs(poi.lat - cam.lat) * M_PER_DEG > cam.maxRangeM * 0.8) continue;
      if (Math.abs(poi.lon - cam.lon) * M_PER_DEG * cam.cosLat > cam.maxRangeM * 0.8) continue;
      worldToCam(cam, poi.lat, poi.lon, groundZ(cam, poi.lat, poi.lon), SC_T);
      if (SC_T[2] < NEAR_M + 10 || SC_T[2] > cam.maxRangeM * 0.8) continue;
      camToScreen(cam, SC_T[0], SC_T[1], SC_T[2], SC_S);
      const px = SC_S[0];
      const py = SC_S[1];
      if (!boxFits(px - 10, py - 24, px + 10, py + 3)) continue;
      // The same ground-anchored category glyph as explicit nearby results; cities/peaks keep the small dot/triangle language.
      if (poi.kind === 'city' || poi.kind === 'capital' || poi.kind === 'peak' || poi.kind === 'pass') {
        const pin = poi.kind === 'capital' ? '#dc2626' : poi.kind === 'peak' || poi.kind === 'pass' ? '#b45309' : '#e2e8f0';
        ctx.beginPath(); ctx.arc(px, py, 4.6, 0, Math.PI * 2); ctx.fillStyle = pin; ctx.fill();
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.4; ctx.stroke();
      } else {
        drawNearbyMarker(ctx, poi.kind, px, py, poiMarkerScale(SC_T[2]), poi.glyph);
      }
      hits.push({ x: px, y: py - 8, poi });
      drawn++;
      if (layers.labels && SC_T[2] < 650) {
        ctx.font = fontStr(700, lblFontPx);
        const tw = ctx.measureText(poi.name).width;
        if (boxFits(px + 6, py - 6, px + 8 + tw, py + 5)) {
          ctx.strokeStyle = isDay ? 'rgba(255,255,255,0.92)' : 'rgba(0,0,0,0.92)';
          ctx.lineWidth = 2.6;
          ctx.strokeText(poi.name, px + 7, py + 2.5);
          ctx.fillStyle = isDay ? '#0f172a' : '#f8fafc';
          ctx.fillText(poi.name, px + 7, py + 2.5);
        }
      }
    }
  }

  const labelBudget = frontierRoadLabelBudget(w, h, isSeries6LowRam);
  const drawnRouteRefs = new Set<string>();
  const shieldCenters: Array<[number, number]> = [];
  const shieldFits = (sx: number, sy: number, hw: number, hh: number): boolean => {
    for (const [cx, cy] of shieldCenters) {
      if (Math.hypot(sx - cx, sy - cy) < labelBudget.minShieldSepPx) return false;
    }
    if (!boxFits(sx - hw - 4, sy - hh - 4, sx + hw + 4, sy + hh + 4)) return false;
    shieldCenters.push([sx, sy]);
    return true;
  };

  if (layers.labels && !forcedAod && roadOverlay) {
    ctx.font = fontStr(800, lblFontPx * 0.95);
    for (const line of roadOverlay.lines) {
      if (shieldCenters.length >= labelBudget.maxRouteShields) break;
      const refKey = line.ref ? canonicalStreetKey(line.ref) : '';
      if (line.osmId < 0 || !line.ref || !refKey || drawnRouteRefs.has(refKey)) continue;
      const v = (line.points.length >> 2) * 2;
      worldToCam(cam, line.points[v], line.points[v + 1], groundZ(cam, line.points[v], line.points[v + 1]) + 2, SC_T);
      if (SC_T[2] < 95 || SC_T[2] > 1400) continue;
      camToScreen(cam, SC_T[0], SC_T[1], SC_T[2], SC_S);
      const badge = routeRefLayout(ctx, line.ref);
      if (!shieldFits(SC_S[0], SC_S[1], badge.width / 2, badge.height / 2)) continue;
      drawRouteRef(ctx, line.ref, SC_S[0], SC_S[1], badge.width);
      drawnRouteRefs.add(refKey);
    }
  }

  // NA route shields (I-40, US-117, NC-24 …) on the nearest visible signed roads.
  if (layers.labels && !forcedAod && naShieldCandidates.length) {
    ctx.font = fontStr(800, lblFontPx * 0.95);
    for (const r of naShieldCandidates) {
      if (shieldCenters.length >= labelBudget.maxRouteShields) break;
      const refKey = canonicalStreetKey(r.name);
      if (!refKey || drawnRouteRefs.has(refKey) || r.name === 'Ferry' || r.name.includes('(unnumbered)')) continue;
      for (let v = 0; v < r.pts.length; v += 2) {
        worldToCam(cam, r.pts[v], r.pts[v + 1], groundZ(cam, r.pts[v], r.pts[v + 1]) + 4, SC_T);
        if (SC_T[2] < 120 || SC_T[2] > 2600) continue;
        camToScreen(cam, SC_T[0], SC_T[1], SC_T[2], SC_S);
        const plaque = routeRefLayout(ctx, r.name);
        if (!shieldFits(SC_S[0], SC_S[1], plaque.width / 2, plaque.height / 2)) continue;
        drawRouteRef(ctx, r.name, SC_S[0], SC_S[1], plaque.width);
        drawnRouteRefs.add(refKey);
        break;
      }
    }
  }

  // Far-field landmarks: real natural features (USGS GNIS / Natural Earth) and towns (GeoNames ≥ 5k) out to the
  // horizon with true bearing and straight-line distance, so even an empty rural interstate shows what is around.
  if ((layers.pois || layers.labels) && !forcedAod && !minimalChrome) {
    const cands = landmarksNear(cam.lat, cam.lon, isSeries6LowRam ? 50 : 80);
    const scored: Array<{ l: Landmark; x: number; y: number; dKm: number; score: number }> = [];
    for (const l of cands) {
      worldToCam(cam, l.lat, l.lon, 0, SC_T);
      if (SC_T[2] < 60) continue;
      if (layers.pois && l.cat !== 'town' && SC_T[2] < cam.maxRangeM * 0.8) continue; // the POI pass draws these
      camToScreen(cam, SC_T[0], SC_T[1], SC_T[2], SC_S);
      if (SC_S[0] < 10 || SC_S[0] > w - 10) continue;
      const dKm = Math.hypot((l.lat - cam.lat) * 111.32, (l.lon - cam.lon) * 111.32 * cam.cosLat);
      scored.push({ l, x: SC_S[0], y: Math.max(hy + 1, Math.min(h - 20, SC_S[1])), dKm, score: l.imp * 2 - Math.log2(1 + dKm) });
    }
    scored.sort((a, b) => b.score - a.score);
    const maxLm = isSeries6LowRam ? 4 : 6;
    const tiers = [hy + 14, hy + 28, hy + 42]; // three tiers: fewer, better-spaced horizon labels
    let placedLm = 0;
    ctx.font = fontStr(700, lblFontPx * 0.9);
    for (const c of scored) {
      if (placedLm >= maxLm) break;
      const icon = c.l.cat === 'town' ? '●' : c.l.cat === 'peak' ? '▲' : c.l.cat === 'water' ? '≈' : c.l.cat === 'park' ? '♣' : c.l.cat === 'valley' ? '▼' : c.l.cat === 'ice' ? '❄' : '◆';
      const mi = c.dKm * 0.621371;
      const dist = units === 'metric' ? `${c.dKm < 10 ? c.dKm.toFixed(1) : Math.round(c.dKm)} km` : `${mi < 10 ? mi.toFixed(1) : Math.round(mi)} mi`;
      const ele = c.l.cat === 'peak' && c.l.ele > 0 ? (units === 'metric' ? ` ${Math.round(c.l.ele)} m` : ` ${Math.round(c.l.ele * 3.28084).toLocaleString()} ft`) : '';
      const text = `${icon} ${c.l.name}${ele} · ${dist}`;
      const tw = ctx.measureText(text).width + 8;
      const lx = Math.min(w - tw - 5, Math.max(5, c.x - tw / 2));
      let ly = -1;
      for (const ty of tiers) {
        if (boxFits(lx, ty - 7, lx + tw, ty + 5)) { ly = ty; break; }
      }
      if (ly < 0) continue;
      ctx.strokeStyle = isDay ? 'rgba(15,23,42,0.55)' : 'rgba(226,232,240,0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(c.x, c.y);
      ctx.lineTo(Math.min(lx + tw - 2, Math.max(lx + 2, c.x)), ly - 7);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(c.x, c.y, 2, 0, Math.PI * 2);
      ctx.fillStyle = c.l.cat === 'town' ? '#f8fafc' : c.l.cat === 'water' ? '#38bdf8' : c.l.cat === 'park' ? '#34d399' : '#fbbf24';
      ctx.fill();
      ctx.fillStyle = isDay ? 'rgba(255,255,255,0.88)' : 'rgba(2,6,23,0.78)';
      ctx.beginPath();
      ctx.roundRect(lx, ly - 7, tw, 12, 4);
      ctx.fill();
      ctx.fillStyle = c.l.cat === 'town' ? (isDay ? '#0f172a' : '#f8fafc') : c.l.cat === 'water' ? (isDay ? '#0369a1' : '#7dd3fc') : c.l.cat === 'park' ? (isDay ? '#166534' : '#6ee7b7') : (isDay ? '#92400e' : '#fcd34d');
      ctx.fillText(text, lx + 4, ly + 2.5);
      placedLm++;
    }
    ground3dStats.landmarks = placedLm;
  }

  // 5z. TOP 3 Tallest distinct summits in the current visible 3D horizon (▲1, ▲2, ▲3)
  ground3dStats.tallestHorizon3D = '';
  ground3dStats.tallestHorizon = '';
  if (!minimalChrome) {
    const top3 = findTop3HorizonPeaks3D(cam.lat, cam.lon, camState.headingDeg, w, h, hy, (la: number, lo: number, up: number) => {
      worldToCam(cam, la, lo, up, SC_T);
      if (SC_T[2] < NEAR_M) return null;
      camToScreen(cam, SC_T[0], SC_T[1], SC_T[2], SC_S);
      return [SC_S[0], SC_S[1], SC_T[2]];
    });
    if (top3.length > 0) {
      ground3dStats.tallestHorizon3D = formatTop3PeaksSummary(top3, units);
      ground3dStats.tallestHorizon = ground3dStats.tallestHorizon3D;
      let topClearY = Math.max(20, hy - 15);
      for (const r of labelAvoidRects) {
        if (r[1] < h * 0.42 && r[2] - r[0] > w * 0.35 && r[3] + 6 > topClearY && r[3] + 24 < h * 0.62) {
          topClearY = r[3] + 6;
        }
      }
      drawTop3HorizonBadges(ctx, w - 46, h, top3, units, isDay, forcedAod, topClearY);
    }
  }

  // 6a. Upcoming route street signs & highway shields right at maneuver intersections in 3D view
  if (layers.labels && !forcedAod && route && route.maneuvers.length > 0) {
    ctx.font = fontStr(800, 7 * typeScale());
    let routeSignsDrawn = 0;
    for (const m of route.maneuvers) {
      if (routeSignsDrawn >= 2) break;
      if (m.cumulativeDistanceKm < routeProgressKm - 0.02 || m.cumulativeDistanceKm > routeProgressKm + 1.8) continue;
      if (m.turnType === 'START') continue;
      const signText = (m.shieldRef || m.roadName || '').trim();
      const key = canonicalStreetKey(signText);
      if (!signText || signText.length < 2 || drawnRouteRefs.has(key)) continue;
      const shortSign = signText.length > 22 ? signText.slice(0, 21) + '…' : signText;
      worldToCam(cam, m.lat, m.lon, groundZ(cam, m.lat, m.lon) + 11, SC_T);
      if (SC_T[2] < NEAR_M + 10 || SC_T[2] > 1100) continue;
      camToScreen(cam, SC_T[0], SC_T[1], SC_T[2], SC_S);
      const plaque = routeRefLayout(ctx, shortSign);
      if (!shieldFits(SC_S[0], SC_S[1], plaque.width / 2, plaque.height / 2)) continue;
      drawRouteRef(ctx, shortSign, SC_S[0], SC_S[1], plaque.width);
      drawnRouteRefs.add(key);
      if (m.roadName) drawnRouteRefs.add(canonicalStreetKey(m.roadName));
      routeSignsDrawn++;
    }
  }

  // 6a'. Continuous shields for the road being driven, spaced cleanly and deduplicated with maneuver signs.
  if (layers.labels && !forcedAod && route && route.pointCount > 1 && route.maneuvers.length > 0) {
    ctx.font = fontStr(800, 7 * typeScale());
    let drawnShields = 0;
    for (const ahead of [0.65, 2.2, 4.8]) {
      if (drawnShields >= 2) break;
      const km = routeProgressKm + ahead, label = routeRoadLabelAt(route, km), pt = label ? routePointAt(route, km) : null;
      const key = label ? canonicalStreetKey(label) : '';
      if (!label || !pt || drawnRouteRefs.has(key)) continue;
      const text = label.length > 22 ? label.slice(0, 21) + '…' : label;
      worldToCam(cam, pt[0], pt[1], groundZ(cam, pt[0], pt[1]) + 6, SC_T);
      if (SC_T[2] < NEAR_M + 20 || SC_T[2] > Math.min(cam.maxRangeM * 0.7, 9000)) continue;
      camToScreen(cam, SC_T[0], SC_T[1], SC_T[2], SC_S);
      const plaque = routeRefLayout(ctx, text), x = SC_S[0] + plaque.width / 2 + 10, y = SC_S[1];
      if (!shieldFits(x, y, plaque.width / 2, plaque.height / 2)) continue;
      drawRouteRef(ctx, text, x, y, plaque.width);
      drawnRouteRefs.add(key);
      drawnShields++;
    }
  }

  // 6b. Unified Road-Parallel 3D Street Name Pills (Active Sectors + Road Overlay + TIGER Counties).
  // Every label is rotated to match its 3D screen-space road tangent vector (parallel to the road, never perpendicular)
  // and governed by the 2026-12-13 frontier glanceability budget.
  if (layers.labels && !forcedAod) {
    const streetFontPx = Math.max(8, Math.round(8.8 * typeScale()));
    ctx.font = `700 ${streetFontPx}px ${CANVAS_FONT_FAMILY}`;
    const streetCenters: Array<[number, number]> = [...shieldCenters];
    let streetLabelsDrawn = 0;

    const tryDrawParallelStreetLabel = (
      rawName: string,
      la0: number,
      lo0: number,
      la1: number,
      lo1: number,
      isPrimary: boolean,
      maxDepthM: number,
    ): boolean => {
      if (streetLabelsDrawn >= labelBudget.maxStreetLabels) return false;
      const clean = rawName.trim();
      if (!clean || clean.length < 3 || /^\d+$/.test(clean) || clean.includes('(unnumbered)')) return false;
      const key = canonicalStreetKey(clean);
      if (!key || drawnRouteRefs.has(key)) return false;

      const midLa = (la0 + la1) * 0.5, midLo = (lo0 + lo1) * 0.5;
      worldToCam(cam, la0, lo0, groundZ(cam, la0, lo0) + 0.35, SC_A);
      worldToCam(cam, la1, lo1, groundZ(cam, la1, lo1) + 0.35, SC_B);
      if (SC_A[2] < 48 || SC_B[2] < 48) return false;
      const depth = (SC_A[2] + SC_B[2]) * 0.5;
      if (depth > maxDepthM) return false;

      const s0 = [0, 0], s1 = [0, 0];
      camToScreen(cam, SC_A[0], SC_A[1], SC_A[2], s0);
      camToScreen(cam, SC_B[0], SC_B[1], SC_B[2], s1);
      const dx = s1[0] - s0[0], dy = s1[1] - s0[1];
      const segPx = Math.hypot(dx, dy);
      if (segPx < 9) return false; // skip foreshortened stub

      const sx = (s0[0] + s1[0]) * 0.5, sy = (s0[1] + s1[1]) * 0.5;
      const marginX = 36, marginY = 22;
      if (sx < marginX || sx > w - marginX || sy < hy + marginY || sy > h - 36) return false;

      for (const [cx, cy] of streetCenters) {
        if (Math.hypot(sx - cx, sy - cy) < labelBudget.minStreetSepPx) return false;
      }

      const text = clean.length > 20 ? clean.slice(0, 19) + '…' : clean;
      const tw = ctx.measureText(text).width;
      const hw = tw * 0.5 + 5, hh = 6.5;
      const theta = foldRoadTangentAngle(dx, dy);
      const cosT = Math.abs(Math.cos(theta)), sinT = Math.abs(Math.sin(theta));
      const aabbW = hw * cosT + hh * sinT + 4;
      const aabbH = hw * sinT + hh * cosT + 4;
      if (!boxFits(sx - aabbW, sy - aabbH, sx + aabbW, sy + aabbH)) return false;

      drawnRouteRefs.add(key);
      streetCenters.push([sx, sy]);
      streetLabelsDrawn++;

      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(theta);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const signStyle = streetSignStyle(midLa, midLo, clean);
      ctx.fillStyle = signStyle.background;
      ctx.strokeStyle = signStyle.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, hw * 2, hh * 2, 3);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = signStyle.foreground;
      ctx.fillText(text, 0, 0.5);
      ctx.restore();
      return true;
    };

    // 1. Active AdvOSM sectors (arterials first)
    for (const sec of activeSectors) {
      if (streetLabelsDrawn >= labelBudget.maxStreetLabels) break;
      for (const r of sec.roads) {
        if (streetLabelsDrawn >= labelBudget.maxStreetLabels) break;
        if (r.ptCount < 2 || (r.cls !== 'A' && r.cls !== 'B' && r.cls !== 'C' && r.cls !== 'D')) continue;
        if (r.ref && shieldCenters.length < labelBudget.maxRouteShields) {
          const refKey = canonicalStreetKey(r.ref);
          if (refKey && !drawnRouteRefs.has(refKey)) {
            const midV = r.startVert + (r.ptCount >> 1);
            const la = sec.roadLatLon[midV * 2], lo = sec.roadLatLon[midV * 2 + 1];
            worldToCam(cam, la, lo, groundZ(cam, la, lo) + 4, SC_T);
            if (SC_T[2] >= 75 && SC_T[2] <= 900) {
              camToScreen(cam, SC_T[0], SC_T[1], SC_T[2], SC_S);
              const plaque = routeRefLayout(ctx, r.ref);
              if (shieldFits(SC_S[0], SC_S[1], plaque.width / 2, plaque.height / 2)) {
                drawRouteRef(ctx, r.ref, SC_S[0], SC_S[1], plaque.width);
                drawnRouteRefs.add(refKey);
                streetCenters.push([SC_S[0], SC_S[1]]);
                if (r.name) drawnRouteRefs.add(canonicalStreetKey(r.name));
                continue;
              }
            }
          }
        }
        if (!r.name) continue;
        const midV = r.startVert + (r.ptCount >> 1);
        const v0 = Math.max(r.startVert, midV - 1);
        const v1 = Math.min(r.startVert + r.ptCount - 1, midV + 1);
        if (v1 <= v0) continue;
        tryDrawParallelStreetLabel(
          r.name,
          sec.roadLatLon[v0 * 2],
          sec.roadLatLon[v0 * 2 + 1],
          sec.roadLatLon[v1 * 2],
          sec.roadLatLon[v1 * 2 + 1],
          r.cls === 'A' || r.cls === 'B' || r.cls === 'C',
          r.cls === 'D' ? 620 : 1050,
        );
      }
    }

    // 2. Road overlay lines (OSM ways from prepared route / WNG5 shards)
    if (roadOverlay?.lines.length && streetLabelsDrawn < labelBudget.maxStreetLabels) {
      for (const line of roadOverlay.lines) {
        if (streetLabelsDrawn >= labelBudget.maxStreetLabels) break;
        const ptCount = line.points.length >> 1;
        if (line.osmId < 0 || ptCount < 2 || !line.label || line.label === line.ref) continue;
        if (line.cls !== 'A' && line.cls !== 'B' && line.cls !== 'C' && line.cls !== 'D' && line.cls !== 'E') continue;
        const mid = ptCount >> 1;
        const v0 = Math.max(0, mid - 1), v1 = Math.min(ptCount - 1, mid + 1);
        if (v1 <= v0) continue;
        tryDrawParallelStreetLabel(
          line.label,
          line.points[v0 * 2],
          line.points[v0 * 2 + 1],
          line.points[v1 * 2],
          line.points[v1 * 2 + 1],
          line.cls === 'A' || line.cls === 'B' || line.cls === 'C',
          line.cls === 'E' ? 480 : 950,
        );
      }
    }

    // 3. TIGER county street chunks (aligned parallel to the street segment)
    if (layers.roads && streetLabelsDrawn < labelBudget.maxStreetLabels) {
      for (const entry of tigerCountiesIntersecting(minLat, minLon, maxLat, maxLon)) {
        if (streetLabelsDrawn >= labelBudget.maxStreetLabels) break;
        const county = tigerCountySync(entry);
        if (!county) continue;
        const { stamp, value } = tigerStamp(county);
        const buckets: number[][] = [[], [], []];
        forEachTigerRoadInBox(county, minLat, minLon, maxLat, maxLon, (r) => {
          const c = county.cls[r];
          if (c <= 2 && buckets[c].length < 48) buckets[c].push(r);
        }, stamp, value);
        for (const c of [0, 1, 2]) {
          for (const r of buckets[c]) {
            if (streetLabelsDrawn >= labelBudget.maxStreetLabels) break;
            const raw = county.strings[county.nameIdx[r]];
            if (!raw || raw.length < 3) continue;
            const a = county.partStart[r], b = county.partStart[r + 1];
            if (b - a < 2) continue;
            const mid = (a + b) >> 1;
            const v0 = Math.max(a, mid - 1), v1 = Math.min(b - 1, mid + 1);
            if (v1 <= v0) continue;
            tryDrawParallelStreetLabel(
              raw,
              county.coords[v0 * 2] / 1e6,
              county.coords[v0 * 2 + 1] / 1e6,
              county.coords[v1 * 2] / 1e6,
              county.coords[v1 * 2 + 1] / 1e6,
              c <= 1,
              c <= 1 ? 1100 : 580,
            );
          }
        }
      }
    }
  }

  // Route forecast samples are explicitly marked advisories, never a weather tint or particles.
  if (layers.weather && !forcedAod && weatherProfileFresh(weatherProfile) && radarFrameTimeAt(cam.lat, cam.lon) !== null) {
    for (const cp of weatherProfile.checkpoints) {
      if (cp.risk !== 'High' && cp.risk !== 'Medium' && !cp.storm) continue;
      worldToCam(cam, cp.lat, cp.lon, groundZ(cam, cp.lat, cp.lon) + 12, SC_T);
      if (SC_T[2] < NEAR_M || SC_T[2] > cam.maxRangeM) continue;
      camToScreen(cam, SC_T[0], SC_T[1], SC_T[2], SC_S);
      if (SC_S[0] < 0 || SC_S[0] > w || SC_S[1] < hy || SC_S[1] > h - 20) continue;
      if (!cp.storm && (cp.risk === 'High' || cp.risk === 'Medium')) {
        // Roadside warning sign: size follows perspective (≈ 0.9 m face at distance), clamped to stay legible and never huge.
        const sizePx = Math.max(15, Math.min(40, (cam.focal * 2.4) / Math.max(40, SC_T[2])));
        const fade = Math.max(0.35, 1 - SC_T[2] / (cam.maxRangeM * 1.05));
        ctx.save(); ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 1.6; ctx.beginPath(); ctx.moveTo(SC_S[0], SC_S[1] + sizePx * 0.5); ctx.lineTo(SC_S[0], SC_S[1] + sizePx * 1.25); ctx.stroke(); ctx.restore();
        drawHydroplaneSign(ctx, SC_S[0], SC_S[1], sizePx, hydroSeverity(cp.risk), fade);
        continue;
      }
      ctx.save(); ctx.font = fontStr(800, lblFontPx); ctx.textAlign = 'center';
      ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 2.6;
      const label = cp.storm ? 'Storm sample' : `${cp.risk} hydroplaning`;
      ctx.strokeText(label, SC_S[0], SC_S[1]); ctx.fillStyle = cp.risk === 'High' ? '#fda4af' : '#fde68a'; ctx.fillText(label, SC_S[0], SC_S[1]); ctx.restore();
    }
  }

  // 6c. Road signage, signals, stops, yields, merges & exits in 3D view:
  // Clustered to 1 icon per crossroad (not 4), perspective-scaled, distance-capped, and collision-tested
  // against horizon labels & route shields so signs stay crisp and never pile over landmarks.
  if (layers.signage && (roadOverlay?.signs?.length || signagePoints.length)) {
    const maxWorldM = Math.min(cam.maxRangeM * 0.72, 1900);
    const localSigns = [];
    for (const group of [roadOverlay?.signs ?? [], signagePoints]) {
      for (const sg of group) {
        if (Math.abs(sg.lat - cam.lat) * M_PER_DEG > maxWorldM) continue;
        if (Math.abs(sg.lon - cam.lon) * M_PER_DEG * cam.cosLat > maxWorldM) continue;
        localSigns.push(sg);
      }
    }
    const deduped = dedupeRoadSigns(localSigns);
    const projected: Array<{ sg: (typeof deduped)[number]; sx: number; sy: number; z: number; scale: number; prio: number; nearRoute: boolean }> = [];
    for (const sg of deduped) {
      const nearRoute = routeProximityAhead(route, routeProgressKm, sg.lat, sg.lon);
      const isEmergencyMedian = sg.kind === 'EMERGENCY_TURNAROUND' || sg.kind === 'EMERGENCY_BAY';
      const rangeCap = isEmergencyMedian ? Math.min(maxWorldM, 1800)
        : nearRoute ? Math.min(maxWorldM, 1650)
          : sg.kind === 'HIGHWAY_EXIT' ? Math.min(maxWorldM, 880)
            : sg.kind === 'TRAFFIC_SIGNAL' || sg.kind === 'MERGE' ? Math.min(maxWorldM, 640)
              : Math.min(maxWorldM, 420);
      worldToCam(cam, sg.lat, sg.lon, groundZ(cam, sg.lat, sg.lon) + 6.5, SC_T);
      if (SC_T[2] < NEAR_M + 4 || SC_T[2] > rangeCap) continue;
      camToScreen(cam, SC_T[0], SC_T[1], SC_T[2], SC_S);
      const sx = SC_S[0], sy = SC_S[1];
      if (sx < 8 || sx > w - 8 || sy < 10 || sy > h - 16) continue;
      const scale = Math.max(0.6, Math.min(1.02, 230 / (SC_T[2] + 150)));
      const prio = sg.kind === 'TRAFFIC_SIGNAL' ? 0 : (sg.kind === 'HIGHWAY_EXIT' || isEmergencyMedian) ? 1 : sg.kind === 'MERGE' ? 2 : sg.kind === 'STOP' ? 3 : 4;
      projected.push({ sg, sx, sy, z: SC_T[2], scale, prio, nearRoute });
    }
    // Nearest intersections first, prioritizing signals & exits at equal distance
    projected.sort((a, b) => Number(b.nearRoute)-Number(a.nearRoute) || a.z - b.z || a.prio - b.prio);
    const maxSign = forcedAod || isSeries6LowRam ? 12 : 20;
    let drawnSign = 0;
    for (const item of projected) {
      if (drawnSign >= maxSign) break;
      const [hw, hh] = getSignHalfSize(item.sg, item.scale);
      if (!boxFits(item.sx - hw - 2, item.sy - hh - 2, item.sx + hw + 2, item.sy + hh + 2)) continue;
      drawRoadSign(ctx, item.sg, item.sx, item.sy, forcedAod, item.scale);
      drawnSign++;
      if (item.nearRoute) ground3dStats.routeSigns++;
    }
  }

  // 6d. Road cameras & Community hazard alerts in 3D view
  if (layers.traffic && !forcedAod && roadCameras.length > 0) {
    let drawnCam = 0;
    for (const rcam of roadCameras) {
      if (drawnCam >= 14) break;
      if (Math.abs(rcam.lat - cam.lat) * M_PER_DEG > cam.maxRangeM * 0.8) continue;
      if (Math.abs(rcam.lon - cam.lon) * M_PER_DEG * cam.cosLat > cam.maxRangeM * 0.8) continue;
      worldToCam(cam, rcam.lat, rcam.lon, 9, SC_T);
      if (SC_T[2] < NEAR_M + 6 || SC_T[2] > cam.maxRangeM * 0.8) continue;
      camToScreen(cam, SC_T[0], SC_T[1], SC_T[2], SC_S);
      if (SC_S[0] < 6 || SC_S[0] > w - 6 || SC_S[1] < hy) continue;
      drawnCam++;
      ctx.save();
      ctx.fillStyle = '#22d3ee';
      ctx.fillRect(SC_S[0] - 3.5, SC_S[1] - 2.5, 7, 5);
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 0.9;
      ctx.strokeRect(SC_S[0] - 3.5, SC_S[1] - 2.5, 7, 5);
      ctx.restore();
    }
  }

  if (layers.traffic && communityAlerts.length > 0) {
    for (const ca of communityAlerts.slice(0, 30)) {
      if (Math.abs(ca.lat - cam.lat) * M_PER_DEG > cam.maxRangeM * 0.9) continue;
      if (Math.abs(ca.lon - cam.lon) * M_PER_DEG * cam.cosLat > cam.maxRangeM * 0.9) continue;
      worldToCam(cam, ca.lat, ca.lon, 11, SC_T);
      if (SC_T[2] < NEAR_M + 4 || SC_T[2] > cam.maxRangeM * 0.9) continue;
      camToScreen(cam, SC_T[0], SC_T[1], SC_T[2], SC_S);
      if (SC_S[0] < 6 || SC_S[0] > w - 6 || SC_S[1] < hy) continue;
      ctx.save();
      ctx.beginPath();
      ctx.arc(SC_S[0], SC_S[1], 5.5, 0, Math.PI * 2);
      ctx.fillStyle = forcedAod ? '#f0abfc' : ca.severity === 'HIGH' ? '#ef4444' : '#f472b6';
      ctx.fill();
      ctx.strokeStyle = forcedAod ? '#000' : '#ffffff';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fillStyle = '#1e1030';
      ctx.font = fontStr(900, 7);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('!', SC_S[0], SC_S[1] + 0.4);
      ctx.textAlign = 'start';
      ctx.restore();
    }
  }

  // The flag is tied to the requested coordinate, never the screen centre or vehicle.
  if (opts.destination && !minimalChrome) {
    const { destLat, destLon } = opts.destination;
    worldToCam(cam, destLat, destLon, groundZ(cam, destLat, destLon), SC_T);
    if (SC_T[2] > NEAR_M && SC_T[2] < cam.maxRangeM) {
      camToScreen(cam, SC_T[0], SC_T[1], SC_T[2], SC_S);
      const [x,y] = SC_S;
      if (x > 0 && x < w && y > 0 && y < h) {
        ctx.save(); ctx.translate(x,y); ctx.fillStyle='rgba(4,22,18,.38)'; ctx.beginPath(); ctx.ellipse(0,0,7,2.5,0,0,2*Math.PI); ctx.fill();
        ctx.lineWidth=2; ctx.strokeStyle='#f5fff2'; ctx.beginPath(); ctx.moveTo(0,0); ctx.lineTo(0,-24); ctx.stroke();
        ctx.fillStyle='#8bffb3'; ctx.beginPath(); ctx.moveTo(1,-24); ctx.lineTo(17,-21); ctx.lineTo(12,-17); ctx.lineTo(17,-13); ctx.lineTo(1,-15); ctx.closePath(); ctx.fill();
        if(camState.orbit){const text=opts.destination.label.split(' (')[0].slice(0,30);ctx.font='bold 9px system-ui';const bw=Math.min(w-18,ctx.measureText(text).width+14);const bx=Math.max(6,Math.min(w-bw-6,x-bw/2))-x;
          ctx.fillStyle='rgba(11,29,22,.93)';ctx.beginPath();ctx.roundRect(bx,-43,bw,15,4);ctx.fill();ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle='#d2f5cd';ctx.fillText(text,bx+bw/2,-35,bw-6);}
        ctx.restore();
      }
    }
  }
  // 7. Ego vehicle silhouette sprite with accurate brake-responsive red taillights (anchored at projective origin)
  worldToCam(cam, cam.lat, cam.lon, 0, SC_T);
  if (!opts.hideVehicle && SC_T[2] >= NEAR_M) {
    camToScreen(cam, SC_T[0], SC_T[1], SC_T[2], SC_S);
    const vx = SC_S[0];
    const vy = SC_S[1];
    const wx = opts.weatherVisual;
    const sceneNight = wx && wx.kind !== 'OFF' ? !wx.isDay : !isDay;
    const sunShadow = wx && wx.kind === 'CLEAR_DAY' ? computeSunShadowOffset(activeSunCoord, camState.headingDeg) : null;
    const spec = opts.vehicleSpec ?? getVehicleSilhouette('chevron');
    const gradePct = sampleVehicleRoadGradePct(cam.lat, cam.lon, camState.headingDeg, route, routeProgressKm);
    drawVehicleSprite(ctx, spec, vx, vy, {
      scale: spec.body === 'CHEVRON' ? 1 : 1.18,
      viewMode: 'CHASE_3D',
      turnRateDegPerSec: camState.turnRateDegPerSec,
      arcDiameterM: camState.arcDiameterM,
      indicator: computeVehicleIndicator({ route, routeProgressKm, signagePoints }).side,
      gradePct,
      braking: Boolean(opts.braking),
      brakeIntensity: opts.brakeIntensity ?? (opts.braking ? 1 : 0),
      isNight: sceneNight,
      aod: forcedAod,
      speedMps: camState.speedMps,
      sunShadow,
    });
  }

  // 7b. Weather visual overlay: day/night/cloud veil plus severity-banded precipitation (0 cost in AOD).
  if (!forcedAod && layers.weather) {
    const wx = opts.weatherVisual;
    ctx.save();
    const loc = !opts.hideVehicle && wx?.location;
    const local = loc && Math.hypot((loc.lat - cam.lat) * M_PER_DEG, (loc.lon - cam.lon) * M_PER_DEG * cam.cosLat) <= 2400;
    drawPrecipitationFx(ctx, w, h, animPhase, local ? wx : null, radarNearLevel, isSeries6LowRam, camState.speedMps);
    ctx.restore();
  }

  // Single non-overlapping attribution bar at the bottom of the 3D scene
  if (!forcedAod && !minimalChrome && (groundImagery.length > 0 || realTerrainVisible)) {
    const parts: string[] = [];
    if (groundImagery.length) {
      const hasEsri = groundImagery.some(g => g.source === 'ESRI_SAT');
      const hasUsgsAir = groundImagery.some(g => g.source === 'USGS_IMAGERY');
      const hasSat = hasEsri || hasUsgsAir;
      const aerialCredit = hasEsri ? '© Esri' : 'USGS Aerial';
      const hasTopo = groundImagery.some(g => g.source !== 'ESRI_SAT' && g.source !== 'USGS_IMAGERY');
      const topoSrc = groundImagery.find(g => g.source !== 'ESRI_SAT' && g.source !== 'USGS_IMAGERY')?.source;
      const credit = hasSat && hasTopo
        ? topoSrc === 'OPENTOPOMAP' ? `${aerialCredit} + OpenTopoMap / OSM` : `${aerialCredit} + USGS Topo`
        : hasEsri ? '© Esri & contributors' : hasUsgsAir ? 'USGS / USDA NAIP Aerial' : topoSrc === 'OPENTOPOMAP' ? '© OpenTopoMap / OSM' : 'USGS The National Map';
      const real = ground3dStats.imageryRowsPainted > 0;
      if (!real) parts.push(`${credit} · unavailable`);
      else if (ground3dStats.primaryTiles > 0) parts.push(credit + (ground3dStats.rowsIntendedExact < ground3dStats.imageryRows ? ' · detail varies' : ''));
      else if (hasTopo) parts.push(topoSrc === 'OPENTOPOMAP' ? 'OpenTopoMap / OSM' : 'USGS Topo');
    }
    { const ia = opts.route?.diagnostics?.imageryAlignment; if (ia) parts.push(`route re-traced to imagery · ${ia.alignedKm} km`); }
    { const cr = cloudRepairStats(), dr = donorRepairStats();
      if (cr.repairedTiles > 0 && isCloudRepairEnabled()) {
        // Honest wording: replaced ground is another source's (older, usually coarser), not an observation of today.
        const donors = Object.entries(dr.sources).map(([k, v]) => `${k.replace(/_/g, ' ')} ×${v}`).join(', ');
        parts.push(dr.tiles > 0
          ? `clouds repaired ${cr.repairedTiles} tiles (${dr.tiles} with ground from ${donors}, ${dr.meanReplacedPct}% each — other source and date; rest in-painted)`
          : `clouds in-painted ${cr.repairedTiles} tiles · ${cr.meanRepairedPct}% each`);
      } }
    for (const b of ground3dStats.fallbackSources) parts.push(b === 'EOX_S2' ? 'backup: Sentinel-2 © EOX/Copernicus 2016' : b === 'NASA_GIBS' ? 'backup: NASA GIBS' : b === 'NASA_LANDSAT' ? 'backup: NASA Landsat c.2000' : b === 'NASA_HLS' ? `backup: NASA HLS ${hlsResolvedDates()[0] ?? ''}`.trim() : b === 'USGS_NAIP_PLUS' ? 'backup: USGS NAIP Plus' : b === 'USDA_NAIP' ? 'backup: USDA NAIP' : 'backup: USGS/NAIP');
    if(opts.nearbyStructures?.some(b=>b.id<0))parts.push('Buildings: FEMA/ORNL');
    if (ground3dStats.buildingOnRoadCulled > 0) parts.push(`${ground3dStats.buildingOnRoadCulled} footprints on mapped roads hidden`);
    if (radarStatus) parts.push(radarStatus);
    if (realTerrainVisible && (!groundImagery.length || w >= 280)) {
      parts.push(ground3dStats.terrainExag > 0 ? `Mapzen DEM ${ground3dStats.terrainExag}×` : 'Mapzen DEM');
    }
    const note = parts.join(' · ');
    ctx.save();
    ctx.font = fontStr(650, 6.8);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const maxW = w - 10;
    const tw = Math.min(maxW, ctx.measureText(note).width + 8);
    const x = Math.max(4, w - tw - 4);
    ctx.fillStyle = 'rgba(8,11,15,0.76)';
    ctx.beginPath();
    ctx.roundRect(x, h - 13, tw, 10, 3);
    ctx.fill();
    ctx.fillStyle = 'rgba(248,250,252,0.92)';
    ctx.fillText(note, x + 4, h - 8, tw - 8);
    ctx.restore();
  }
  ground3dStats.frameMs = Math.round((performance.now() - frameT0) * 100) / 100;
  return hits;
}
