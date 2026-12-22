import { drawPrecipitationFx, severityFromRadarRgba } from '../engine/weatherFx';
import type { RouteManeuver } from '../types/navigation';
import { routeRoadLabelAt } from '../engine/routeLabels';
import { setGroundMotion } from '../engine/groundFrame';
import { prefetchTerrainAhead } from '../engine/worldTerrainMesh';
import { terrainRenderRangeM as clipmapFarM } from '../engine/terrainHorizon';
import {cellAt,getResidentStructuresNear,loadNeighborhoodBuildings} from '../engine/neighborhoodBuildings';
import type {BuildingFootprint as NearbyFootprint} from '../engine/buildingGeometry';
import { orbitPose, routeDestination, type DestinationOrbit } from '../engine/destinationOrbit';
import { drawNearbyMarker } from '../engine/nearbyPlaces';
import React, { useEffect, useRef } from 'react';
import { ADVOSM_EDGES, ADVOSM_NODES, ADVOSM_PROTECTED_ZONES, ADVOSM_SURFACE_POIS } from '../data/advosmContinentalData';
import { CORRIDOR_BOUNDS } from '../data/geo/corridorBounds.generated';
import { ensureCitySectorsForBbox, findSectorContaining, getAdvOsmRegistryVersion, getAllAdvOsmSectors } from '../engine/advosmSectorEngine';
import { forEachTigerRoadInBox, onTigerReady, setTigerDecodedCap, tigerCountiesIntersecting, tigerCountySync, tigerStamp } from '../engine/tigerStreets';
import { destinationPoint } from '../engine/continentalRouter';
import { getCorridorGeometry } from '../engine/corridorGeometry';
import {
  COUNTRY_MAP_LABELS,
  CONTINENT_LABELS,
  DecodedLayer,
  getGeoLayer,
  getPoiIndex,
  LAKE_MAP_LABELS,
  MapLabel,
  STATE_MAP_LABELS,
  WATER_LABELS,
} from '../engine/geoLayers';
import { BreadcrumbTrail } from '../engine/liveNavigator';
import { buildingDisplayHeight, footprintKey } from '../engine/buildingGeometry';
import { sampleImageryRgbaAt, getTileOrAncestor, getTileEpoch, primeGoldenAerial, IMAGERY_SOURCE_META, isAerialImagerySource, setTileRepaintCallback, type ImagerySource } from '../engine/imageryCache';
import { loadRoadOverlay, type RoadOverlay } from '../engine/mapRoadOverlay';
import { routeHorizonBox, unionBox } from '../engine/routeHorizon';
import { dedupeRoadSigns, drawRoadSign, drawRouteRef, routeRefLayout, getSignHalfSize } from '../engine/roadSignSymbols';
import { countryAt, ground3dStats, prefetchGroundAhead, prefetchOrbitImagery } from '../engine/ground3d';
import { isUltraTracMode as isUltraTracPower } from '../engine/powerGovernor';
import { isNexradConus, radarEpoch, RADAR_VIEW_TILE_BUDGET, selectStableRadarZoom, type ActiveWeatherVisual } from '../engine/weatherRoadModel';
import { weatherProfileFresh } from '../engine/weatherRisk';
import { drawVehicleSprite, getVehicleSilhouette, type VehicleSilhouetteSpec } from '../data/vehicleSilhouettes';
import { aerial720Output } from '../engine/aerialBase720';
import { computeVehicleIndicator, sampleVehicleRoadGradePct } from '../engine/vehicleModel3d';
import { tigerCountyCacheCap } from '../engine/memoryGovernor';
import { computeDisplaySunPosition, computeSunShadowOffset } from '../engine/celestialSky';
import { routeDistanceIndex } from '../engine/routingSupport';

let lastStableRadarZoom: number | null = null;
let warmedOrbitKey = '';
let last2dHeadingDeg: number | null = null;
let last2dHeadingAt = 0;
let smooth2dTurnRate = 0;

/** Project (lat, lon) onto the nearest segment of a ComputedRoute near `approxKm` for exact path-locked animation. */
function snapPointToRoute(
  route: ComputedRoute,
  lat: number,
  lon: number,
  approxKm: number,
): { lat: number; lon: number; alongKm: number; distM: number; headingDeg: number } | null {
  const n = route.pointCount;
  if (n < 2) return null;
  const poly = route.polyline;
  const centerIdx = routeDistanceIndex(poly, n, Math.max(0, approxKm));
  // UI route progress is intentionally throttled; at Mach speed it can trail
  // the per-frame kinematic position by dozens of vertices. Search a bounded
  // forward corridor instead of spuriously dropping path-lock every 180 ms.
  const i0 = Math.max(0, centerIdx - 96);
  const i1 = Math.min(n - 2, centerIdx + 128);
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const mPerDeg = 111_320;

  let bestD2 = Infinity;
  let bestLat = lat;
  let bestLon = lon;
  let bestKm = approxKm;
  let bestSeg = i0;

  for (let i = i0; i <= i1; i++) {
    const aLat = poly[i * 4], aLon = poly[i * 4 + 1], aKm = poly[i * 4 + 3];
    const bLat = poly[(i + 1) * 4], bLon = poly[(i + 1) * 4 + 1], bKm = poly[(i + 1) * 4 + 3];
    const abx = (bLon - aLon) * mPerDeg * cosLat;
    const aby = (bLat - aLat) * mPerDeg;
    const apx = (lon - aLon) * mPerDeg * cosLat;
    const apy = (lat - aLat) * mPerDeg;
    const ab2 = abx * abx + aby * aby;
    const t = ab2 > 1e-6 ? Math.max(0, Math.min(1, (apx * abx + apy * aby) / ab2)) : 0;
    const px = abx * t;
    const py = aby * t;
    const d2 = (apx - px) * (apx - px) + (apy - py) * (apy - py);
    if (d2 < bestD2) {
      bestD2 = d2;
      bestLat = aLat + (bLat - aLat) * t;
      bestLon = aLon + (bLon - aLon) * t;
      bestKm = aKm + (bKm - aKm) * t;
      bestSeg = i;
    }
  }
  if (!Number.isFinite(bestD2)) return null;

  // Catch-up: the user started mid-route or GPS jumped ahead of the throttled
  // progress. Search the whole route coarsely (≤ ~2000 segments) then refine
  // locally, so the camera re-locks to the real position within one frame.
  if (bestD2 > 60 * 60 && n > i1 - i0 + 2) {
    const stride = Math.max(1, Math.floor(n / 2000));
    let coarseD2 = Infinity, coarseIdx = -1;
    for (let i = 0; i < n - 1; i += stride) {
      const dx = (poly[i * 4 + 1] - lon) * mPerDeg * cosLat, dy = (poly[i * 4] - lat) * mPerDeg;
      const d2 = dx * dx + dy * dy;
      if (d2 < coarseD2) { coarseD2 = d2; coarseIdx = i; }
    }
    if (coarseIdx >= 0) {
      const r0 = Math.max(0, coarseIdx - stride * 2), r1 = Math.min(n - 2, coarseIdx + stride * 2);
      for (let i = r0; i <= r1; i++) {
        const aLat = poly[i * 4], aLon = poly[i * 4 + 1], aKm = poly[i * 4 + 3];
        const bLat = poly[(i + 1) * 4], bLon = poly[(i + 1) * 4 + 1], bKm = poly[(i + 1) * 4 + 3];
        const abx = (bLon - aLon) * mPerDeg * cosLat, aby = (bLat - aLat) * mPerDeg;
        const apx = (lon - aLon) * mPerDeg * cosLat, apy = (lat - aLat) * mPerDeg;
        const ab2 = abx * abx + aby * aby;
        const t = ab2 > 1e-6 ? Math.max(0, Math.min(1, (apx * abx + apy * aby) / ab2)) : 0;
        const d2 = (apx - abx * t) ** 2 + (apy - aby * t) ** 2;
        if (d2 < bestD2) {
          bestD2 = d2; bestLat = aLat + (bLat - aLat) * t; bestLon = aLon + (bLon - aLon) * t;
          bestKm = aKm + (bKm - aKm) * t; bestSeg = i;
        }
      }
    }
  }

  // Smooth look-ahead chord (~18 m forward along route) for natural heading through turns
  const lookKm = Math.min(route.totalDistanceKm, bestKm + 0.018);
  const li = routeSegmentIndex(poly, n, lookKm);
  const la0 = poly[li * 4], lo0 = poly[li * 4 + 1], k0 = poly[li * 4 + 3];
  const la1 = poly[(li + 1) * 4], lo1 = poly[(li + 1) * 4 + 1], k1 = poly[(li + 1) * 4 + 3];
  const lt = k1 > k0 ? Math.max(0, Math.min(1, (lookKm - k0) / (k1 - k0))) : 0;
  const fwdLat = la0 + (la1 - la0) * lt;
  const fwdLon = lo0 + (lo1 - lo0) * lt;
  const dE = (fwdLon - bestLon) * mPerDeg * cosLat;
  const dN = (fwdLat - bestLat) * mPerDeg;
  const segE = (poly[(bestSeg + 1) * 4 + 1] - poly[bestSeg * 4 + 1]) * mPerDeg * cosLat;
  const segN = (poly[(bestSeg + 1) * 4] - poly[bestSeg * 4]) * mPerDeg;
  const headingDeg =
    Math.hypot(dE, dN) > 1.5
      ? ((Math.atan2(dE, dN) * 180) / Math.PI + 360) % 360
      : ((Math.atan2(segE, segN) * 180) / Math.PI + 360) % 360;

  return { lat: bestLat, lon: bestLon, alongKm: bestKm, distM: Math.sqrt(bestD2), headingDeg };
}

function routeSegmentIndex(poly: Float32Array, n: number, km: number): number {
  const nearest = routeDistanceIndex(poly, n, km);
  // routeDistanceIndex returns the nearest *vertex*. For interpolation we need
  // the containing segment, or the camera jumps forward before a vertex.
  return Math.max(0, Math.min(n - 2, nearest > 0 && poly[nearest * 4 + 3] > km ? nearest - 1 : nearest));
}

function interpolateRoutePointAtKm(poly: Float32Array, n: number, km: number): [number, number] {
  const i = routeSegmentIndex(poly, n, km);
  const aLat = poly[i * 4], aLon = poly[i * 4 + 1], aKm = poly[i * 4 + 3];
  const bLat = poly[(i + 1) * 4], bLon = poly[(i + 1) * 4 + 1], bKm = poly[(i + 1) * 4 + 3];
  const t = bKm > aKm ? Math.max(0, Math.min(1, (km - aKm) / (bKm - aKm))) : 0;
  return [aLat + (bLat - aLat) * t, aLon + (bLon - aLon) * t];
}

/**
 * Sample exact (lat, lon, headingDeg, signedCurvatureInvM, arcDiameterM) at `alongKm` along the route polyline.
 * Uses a speed-scaled symmetric arc window so the heading and curvature follow the true arc diameter D = 2R
 * smoothly across corners instead of snapping or drifting at individual polyline vertices.
 */
function sampleRouteExact(
  route: ComputedRoute,
  alongKm: number,
  speedMps = 0,
): { lat: number; lon: number; headingDeg: number; signedCurvatureInvM: number; arcDiameterM: number } {
  const n = route.pointCount;
  const poly = route.polyline;
  const clamped = Math.max(0, Math.min(route.totalDistanceKm, alongKm));
  const [lat, lon] = interpolateRoutePointAtKm(poly, n, clamped);
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));

  // Arc half-span scales with speed (24 m at low speed up to 85 m at highway/Mach speed)
  const halfKm = Math.max(0.024, Math.min(0.085, (Math.max(10, speedMps) * 0.65) / 1000));
  const backKm = Math.max(0, clamped - halfKm * 0.65);
  const fwdKm = Math.min(route.totalDistanceKm, clamped + halfKm);
  const [bLat, bLon] = interpolateRoutePointAtKm(poly, n, backKm);
  const [fLat, fLon] = interpolateRoutePointAtKm(poly, n, fwdKm);

  const dE = (fLon - bLon) * 111_320 * cosLat;
  const dN = (fLat - bLat) * 111_320;
  const i = routeSegmentIndex(poly, n, clamped);
  const segE = (poly[(i + 1) * 4 + 1] - poly[i * 4 + 1]) * 111_320 * cosLat;
  const segN = (poly[(i + 1) * 4] - poly[i * 4]) * 111_320;
  const headingDeg =
    Math.hypot(dE, dN) > 1.5
      ? ((Math.atan2(dE, dN) * 180) / Math.PI + 360) % 360
      : ((Math.atan2(segE, segN) * 180) / Math.PI + 360) % 360;

  // 3-point Menger signed curvature κ = 2 / D across (back, here, fwd)
  const ax = (lat - bLat) * 111_320, ay = (lon - bLon) * 111_320 * cosLat; // (N, E)
  const bx = (fLat - lat) * 111_320, by = (fLon - lon) * 111_320 * cosLat;
  const cx = ax + bx, cy = ay + by;
  const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by), lc = Math.hypot(cx, cy);
  let signedCurvatureInvM = 0;
  if (la > 4 && lb > 4 && lc > 4) {
    // In (N=x, E=y), right-turn cross product is ax * by - ay * bx
    const twiceSignedArea = ax * by - ay * bx;
    const invR = (2 * twiceSignedArea) / (la * lb * lc);
    if (Number.isFinite(invR)) signedCurvatureInvM = Math.max(-1 / 12, Math.min(1 / 12, invR * 0.5));
  }
  const arcDiameterM = Math.abs(signedCurvatureInvM) > 1e-4 ? 2 / signedCurvatureInvM : Infinity;
  return { lat, lon, headingDeg, signedCurvatureInvM, arcDiameterM };
}
import { drawTop3HorizonBadges, findTop3HorizonPeaks2D, formatTop3PeaksSummary } from '../engine/horizonPeak';
import { roadStyleFor } from '../engine/roadStyle';
import { CANVAS_FONT_FAMILY, typeScale } from '../engine/theme';
import { getAllModels3D, getModel3DVersion } from '../engine/model3dStore';
import { renderPerspective3dScene } from '../engine/perspective3d';
import { get3dRefreshHz, getBudgeted3dRefreshHz, isAodPowerMode, LruTopoTilePool, type DisplayFpsCap, DEFAULT_DISPLAY_FPS } from '../engine/powerGovernor';
import { FramePacer } from '../engine/framePacing';
import { advanceTerrainEye } from '../engine/terrainPreferences';
import { localGroundMedian } from '../engine/groundFrame';
import { cachedSceneElevation, getTerrainEpoch, paintTerrainRelief, requestTerrainTile, setTerrainRepaintCallback, terrainTileAt, terrainZoomForSpan, TERRAIN_ATTRIBUTION } from '../engine/terrainTiles';
import { createViewport, mercY, invMercY, panCenter, unproject, Viewport } from '../engine/viewport';
import {
  AdvOsmRoadClass,
  ComputedRoute,
  LiveKinematics,
  MapLayerKey,
  MapTheme,
  NavMode,
  OfflineMapPack,
  PoiRecord,
  PowerMode,
  SavedLocationPin,
  TextScale,
  TrafficIncident,
  TrekWaypoint,
  ViewOrientationMode,
} from '../types/navigation';

export interface AdvOsmCanvasProps {
  centerLat: number;
  centerLon: number;
  zoomDegSpan: number;
  rotationDeg: number;
  userLat: number;
  userLon: number;
  headingDeg: number;
  accuracyM: number;
  positionSource: 'GPS' | 'DR' | 'NONE';
  navMode: NavMode;
  mapTheme: MapTheme;
  powerMode: PowerMode;
  /** User paint cap (60/30/15/5/1). Default 60. AOD/UltraTrac still override lower. */
  fpsCap?: DisplayFpsCap;
  suspendRender?: boolean;
  minimalChrome?: boolean;
  /** distance units for 3D landmark labels */
  units?: 'imperial' | 'metric';
  isSeries6LowRam: boolean;
  showContours: boolean;
  showSurfaceWarnings: boolean;
  layers: Record<MapLayerKey, boolean>;
  route: ComputedRoute | null;
  routeProgressKm: number;
  laneManeuver?: RouteManeuver | null;
  trekWaypoints: TrekWaypoint[];
  breadcrumbs: BreadcrumbTrail;
  breadcrumbVersion: number;
  mapPacks: OfflineMapPack[];
  tilePool: LruTopoTilePool;
  tapToAddWaypointMode: boolean;
  aodOffset: { x: number; y: number };
  highlightPoi: PoiRecord | null;
  onViewChange: (lat: number, lon: number, zoomDegSpan?: number) => void;
  onMapTap: (lat: number, lon: number) => void;
  viewOrientation?: ViewOrientationMode;
  kinematicsRef?: React.RefObject<LiveKinematics>;
  sectorVersion?: number;
  model3dVersion?: number;
  savedPins?: SavedLocationPin[];
  textScale?: TextScale;
  /** 3D camera position override while the user pans in perspective mode (null = follow GPS/DR) */
  cam3dOverride?: { lat: number; lon: number; headingDeg?: number } | null;
  /** 3D camera yaw override in degrees (null = heading/route). Used by the start-navigation destination orbit. */
  destinationOrbit?: DestinationOrbit | null;
  trafficIncidents?: TrafficIncident[];
  /** Road signage / signals / emergency turnarounds (offline OSM Overpass store) */
  signagePoints?: import('../types/navigation').SignagePoint[];
  /** Mapped road cameras (Caltrans CCTV snapshots) */
  roadCameras?: import('../types/navigation').RoadCamera[];
  /** Community hazard reports (opt-in relay) */
  communityAlerts?: import('../types/navigation').CommunityAlert[];
  /** Selected vehicle silhouette for the current-location sprite (54 real models + classic chevron) */
  vehicleSpec?: VehicleSilhouetteSpec;
  /** Live braking state (0..1 intensity) so taillights flash vivid red when braking */
  brakeIntensity?: number;
  /** Resolved live or user-selected weather visual */
  weatherVisual?: ActiveWeatherVisual | null;
  weatherViewSeq?: number;
  /** Intentional lateral offset (metres right of centerline) used ONLY in manual WASD Drive mode */
  driveLaneOffsetM?: number;
  /** Preferred topo source for the TOPO layer */
  topoSource?: ImagerySource;
  terrainRelief?: number;
  demoPaused?: boolean;
  demoSeekVersion?: number;
  nearbyPois?: PoiRecord[];
  gasReference?: import('../engine/gasPrices').GasReferencePrice | null;
  /** Weather + road surface condition profile (historical + current + evaporation/precip model) */
  weatherProfile?: import('../types/navigation').WeatherRouteProfile | null;
  onPoiTap: (poi: PoiRecord) => void;
  onFrameRendered?: (ms: number) => void;
}

export const MIN_SPAN = 0.0018;
export const MAX_SPAN = 110;

const NODE_MAP_CONST = new Map(ADVOSM_NODES.map((n) => [n.id, n] as const));

// ---------------------------------------------------------------------------
// Cartographic palettes — "mature but colourful"
// ---------------------------------------------------------------------------
export interface Palette {
  oceanTop: string;
  oceanBottom: string;
  shelf: string;
  land: string;
  coast: string;
  park: string;
  parkEdge: string;
  lake: string;
  lakeEdge: string;
  river: string;
  border: string;
  borderCasing: string;
  state: string;
  graticule: string;
  contourMinor: string;
  contourMajor: string;
  motorway: [string, string];
  primary: [string, string];
  unpaved: string;
  track: string;
  trail: string;
  tat: string;
  route: [string, string];
  routeDone: string;
  crumb: string;
  label: string;
  halo: string;
  waterLabel: string;
  stateLabel: string;
  countryLabel: string;
  continentLabel: string;
  cityDot: string;
  peak: string;
  park2: string;
  airport: string;
  gpsBlue: string;
  drAmber: string;
}

export const PALETTES: Record<MapTheme, Palette> = {
  DAY: {
    oceanTop: '#a9d8f3',
    oceanBottom: '#7fbde6',
    shelf: 'rgba(206,236,252,0.95)',
    land: '#f4f0e4',
    coast: '#9fbfd3',
    park: '#d3e9bf',
    parkEdge: '#86b46b',
    lake: '#a6d8f4',
    lakeEdge: '#5ea9d8',
    river: '#5aa6d9',
    border: '#8e5fb4',
    borderCasing: 'rgba(255,255,255,0.75)',
    state: '#b79bd0',
    graticule: 'rgba(40,80,120,0.07)',
    contourMinor: 'rgba(160,112,62,0.26)',
    contourMajor: 'rgba(140,90,42,0.5)',
    motorway: ['#b4530a', '#f7a24b'],
    primary: ['#a16207', '#fde68a'],
    unpaved: '#a0522d',
    track: '#7c4a1e',
    trail: '#2f855a',
    tat: 'rgba(147,51,234,0.55)',
    route: ['#ffffff', '#d4249c'],
    routeDone: 'rgba(120,120,140,0.55)',
    crumb: '#0891b2',
    label: '#1f2937',
    halo: 'rgba(255,255,255,0.92)',
    waterLabel: '#2a6aa3',
    stateLabel: '#7a5a99',
    countryLabel: '#4b3a66',
    continentLabel: 'rgba(60,52,80,0.55)',
    cityDot: '#1f2937',
    peak: '#8a5a2b',
    park2: '#3f7f2f',
    airport: '#2563eb',
    gpsBlue: '#1d8cf8',
    drAmber: '#f59e0b',
  },
  NIGHT: {
    oceanTop: '#0c2340',
    oceanBottom: '#071629',
    shelf: 'rgba(30,86,138,0.55)',
    land: '#1c2533',
    coast: '#34506d',
    park: '#1e3a2e',
    parkEdge: '#2f6d4b',
    lake: '#133d63',
    lakeEdge: '#2f72aa',
    river: '#3b86c8',
    border: '#b197fc',
    borderCasing: 'rgba(8,12,20,0.7)',
    state: '#7e6ab0',
    graticule: 'rgba(148,163,184,0.06)',
    contourMinor: 'rgba(214,162,98,0.18)',
    contourMajor: 'rgba(232,178,112,0.4)',
    motorway: ['#7c2d12', '#fb923c'],
    primary: ['#713f12', '#facc15'],
    unpaved: '#d97706',
    track: '#b45309',
    trail: '#34d399',
    tat: 'rgba(168,85,247,0.55)',
    route: ['#2e0b3d', '#f472d0'],
    routeDone: 'rgba(148,163,184,0.45)',
    crumb: '#22d3ee',
    label: '#e8edf5',
    halo: 'rgba(7,12,20,0.92)',
    waterLabel: '#7cc4f2',
    stateLabel: '#b6a3e0',
    countryLabel: '#d8ccf5',
    continentLabel: 'rgba(200,190,230,0.45)',
    cityDot: '#f1f5f9',
    peak: '#e0a96d',
    park2: '#4ade80',
    airport: '#60a5fa',
    gpsBlue: '#3b9cff',
    drAmber: '#fbbf24',
  },
  SYGIC_VIBRANT: {
    oceanTop: '#7dd3fc',
    oceanBottom: '#38bdf8',
    shelf: 'rgba(224,242,254,0.95)',
    land: '#eef4ef',
    coast: '#7dd3fc',
    park: '#bbf7d0',
    parkEdge: '#22c55e',
    lake: '#67e8f9',
    lakeEdge: '#06b6d4',
    river: '#0ea5e9',
    border: '#7c3aed',
    borderCasing: 'rgba(255,255,255,0.85)',
    state: '#a78bfa',
    graticule: 'rgba(15,23,42,0.06)',
    contourMinor: 'rgba(14,116,144,0.18)',
    contourMajor: 'rgba(14,116,144,0.38)',
    motorway: ['#c2410c', '#fb923c'],
    primary: ['#ca8a04', '#fde047'],
    unpaved: '#b45309',
    track: '#92400e',
    trail: '#059669',
    tat: 'rgba(168,85,247,0.65)',
    route: ['#ffffff', '#2563eb'],
    routeDone: 'rgba(100,116,139,0.5)',
    crumb: '#0284c7',
    label: '#0f172a',
    halo: 'rgba(255,255,255,0.95)',
    waterLabel: '#0369a1',
    stateLabel: '#6d28d9',
    countryLabel: '#4c1d95',
    continentLabel: 'rgba(30,41,59,0.5)',
    cityDot: '#0f172a',
    peak: '#9a3412',
    park2: '#15803d',
    airport: '#1d4ed8',
    gpsBlue: '#2563eb',
    drAmber: '#ea580c',
  },
  TOPO_ALPINE: {
    oceanTop: '#99d5e8',
    oceanBottom: '#6cb7d1',
    shelf: 'rgba(210,240,248,0.95)',
    land: '#f5efe0',
    coast: '#5f9ea0',
    park: '#c6e4b5',
    parkEdge: '#4d7c0f',
    lake: '#89cff0',
    lakeEdge: '#0284c7',
    river: '#0369a1',
    border: '#9f1239',
    borderCasing: 'rgba(255,255,255,0.8)',
    state: '#be185d',
    graticule: 'rgba(120,53,15,0.08)',
    contourMinor: 'rgba(180,83,9,0.34)',
    contourMajor: 'rgba(146,64,14,0.68)',
    motorway: ['#991b1b', '#ef4444'],
    primary: ['#b45309', '#f59e0b'],
    unpaved: '#92400e',
    track: '#78350f',
    trail: '#15803d',
    tat: 'rgba(147,51,234,0.65)',
    route: ['#ffffff', '#be123c'],
    routeDone: 'rgba(120,113,108,0.5)',
    crumb: '#0f766e',
    label: '#1c1917',
    halo: 'rgba(255,251,235,0.95)',
    waterLabel: '#0369a1',
    stateLabel: '#9d174d',
    countryLabel: '#78350f',
    continentLabel: 'rgba(68,64,60,0.5)',
    cityDot: '#1c1917',
    peak: '#9a3412',
    park2: '#166534',
    airport: '#1d4ed8',
    gpsBlue: '#0284c7',
    drAmber: '#d97706',
  },
  HIGH_CONTRAST: {
    oceanTop: '#60a5fa',
    oceanBottom: '#3b82f6',
    shelf: 'rgba(255,255,255,0.9)',
    land: '#ffffff',
    coast: '#0f172a',
    park: '#dcfce7',
    parkEdge: '#15803d',
    lake: '#38bdf8',
    lakeEdge: '#0369a1',
    river: '#0284c7',
    border: '#000000',
    borderCasing: 'rgba(255,255,255,0.9)',
    state: '#334155',
    graticule: 'rgba(0,0,0,0.08)',
    contourMinor: 'rgba(71,85,105,0.25)',
    contourMajor: 'rgba(15,23,42,0.55)',
    motorway: ['#000000', '#f97316'],
    primary: ['#000000', '#facc15'],
    unpaved: '#7c2d12',
    track: '#451a03',
    trail: '#047857',
    tat: 'rgba(126,34,206,0.75)',
    route: ['#000000', '#d946ef'],
    routeDone: 'rgba(100,116,139,0.6)',
    crumb: '#0369a1',
    label: '#000000',
    halo: 'rgba(255,255,255,0.98)',
    waterLabel: '#1e3a8a',
    stateLabel: '#0f172a',
    countryLabel: '#000000',
    continentLabel: 'rgba(0,0,0,0.65)',
    cityDot: '#000000',
    peak: '#7c2d12',
    park2: '#14532d',
    airport: '#1d4ed8',
    gpsBlue: '#1d4ed8',
    drAmber: '#b45309',
  },
  NVG_RED: {
    oceanTop: '#0a0000',
    oceanBottom: '#050000',
    shelf: 'rgba(80,10,10,0.5)',
    land: '#160606',
    coast: '#5a1414',
    park: '#240a0a',
    parkEdge: '#6b1a1a',
    lake: '#1f0505',
    lakeEdge: '#7f1d1d',
    river: '#991b1b',
    border: '#ef4444',
    borderCasing: 'rgba(0,0,0,0.7)',
    state: '#b91c1c',
    graticule: 'rgba(239,68,68,0.06)',
    contourMinor: 'rgba(185,28,28,0.25)',
    contourMajor: 'rgba(239,68,68,0.45)',
    motorway: ['#450a0a', '#ef4444'],
    primary: ['#450a0a', '#dc2626'],
    unpaved: '#f97316',
    track: '#b91c1c',
    trail: '#fca5a5',
    tat: 'rgba(251,113,133,0.5)',
    route: ['#000000', '#ff453a'],
    routeDone: 'rgba(127,29,29,0.6)',
    crumb: '#fb7185',
    label: '#fecaca',
    halo: 'rgba(0,0,0,0.92)',
    waterLabel: '#f87171',
    stateLabel: '#f87171',
    countryLabel: '#fca5a5',
    continentLabel: 'rgba(252,165,165,0.4)',
    cityDot: '#fecaca',
    peak: '#f87171',
    park2: '#f87171',
    airport: '#f87171',
    gpsBlue: '#ff6b6b',
    drAmber: '#f97316',
  },
  AOD_PHOSPHOR: {
    oceanTop: '#000000',
    oceanBottom: '#000000',
    shelf: 'rgba(0,0,0,0)',
    land: '#000000',
    coast: 'rgba(0,230,118,0.45)',
    park: 'rgba(0,0,0,0)',
    parkEdge: 'rgba(0,230,118,0.18)',
    lake: '#000000',
    lakeEdge: 'rgba(0,180,216,0.45)',
    river: 'rgba(0,180,216,0.3)',
    border: 'rgba(0,230,118,0.35)',
    borderCasing: 'rgba(0,0,0,0)',
    state: 'rgba(0,230,118,0.22)',
    graticule: 'rgba(0,0,0,0)',
    contourMinor: 'rgba(0,230,118,0.1)',
    contourMajor: 'rgba(0,230,118,0.22)',
    motorway: ['#000000', 'rgba(0,230,118,0.55)'],
    primary: ['#000000', 'rgba(0,230,118,0.4)'],
    unpaved: 'rgba(163,230,53,0.45)',
    track: 'rgba(250,204,21,0.4)',
    trail: 'rgba(0,230,118,0.45)',
    tat: 'rgba(0,0,0,0)',
    route: ['#000000', '#00e676'],
    routeDone: 'rgba(0,230,118,0.25)',
    crumb: 'rgba(0,230,118,0.5)',
    label: '#00e676',
    halo: '#000000',
    waterLabel: 'rgba(0,180,216,0.7)',
    stateLabel: 'rgba(0,230,118,0.55)',
    countryLabel: 'rgba(0,230,118,0.7)',
    continentLabel: 'rgba(0,230,118,0.35)',
    cityDot: '#00e676',
    peak: '#00e676',
    park2: '#00e676',
    airport: '#00e676',
    gpsBlue: '#00e676',
    drAmber: '#00e676',
  },
};

// ---------------------------------------------------------------------------
// Greedy collision-free label placement
// ---------------------------------------------------------------------------
class LabelPlacer {
  private r: number[] = [];
  fits(x0: number, y0: number, x1: number, y1: number): boolean {
    const r = this.r;
    for (let i = 0; i < r.length; i += 4) {
      if (x0 < r[i + 2] && x1 > r[i] && y0 < r[i + 3] && y1 > r[i + 1]) return false;
    }
    return true;
  }
  add(x0: number, y0: number, x1: number, y1: number): void {
    this.r.push(x0, y0, x1, y1);
  }
}

interface HitItem {
  x: number;
  y: number;
  poi: PoiRecord;
}

/** Path builder with bbox culling + sub-pixel vertex decimation (automatic LOD) */
function addLayerToPath(path: Path2D, vp: Viewport, layer: DecodedLayer, closed: boolean, minPx: number): number {
  const { xy, ringStart, ringLen, bbox } = layer;
  const k = vp.k;
  const cl = vp.centerLon;
  const cm = vp.cMy;
  const cx = vp.cx;
  const cy = vp.cy;
  const rot = vp.rotated;
  const c = vp.cosR;
  const s = vp.sinR;
  const minPx2 = minPx * minPx;
  let drawn = 0;
  for (let r = 0; r < layer.ringCount; r++) {
    const b = r * 4;
    if (bbox[b + 2] < vp.minLon || bbox[b] > vp.maxLon || bbox[b + 3] < vp.minMy || bbox[b + 1] > vp.maxMy) continue;
    // Skip rings smaller than ~1.5 px on screen
    if (closed && (bbox[b + 2] - bbox[b]) * k < 1.5 && (bbox[b + 3] - bbox[b + 1]) * k < 1.5) continue;
    const start = ringStart[r];
    const len = ringLen[r];
    let lx = 0;
    let ly = 0;
    for (let i = 0; i < len; i++) {
      const j = (start + i) * 2;
      const dx = (xy[j] - cl) * k;
      const dy = (cm - xy[j + 1]) * k;
      const x = rot ? cx + dx * c + dy * s : cx + dx;
      const y = rot ? cy - dx * s + dy * c : cy + dy;
      if (i === 0) {
        path.moveTo(x, y);
        lx = x;
        ly = y;
      } else if (i === len - 1 || (x - lx) * (x - lx) + (y - ly) * (y - ly) >= minPx2) {
        path.lineTo(x, y);
        lx = x;
        ly = y;
        drawn++;
      }
    }
    if (closed) path.closePath();
  }
  return drawn;
}

export const AdvOsmCanvas: React.FC<AdvOsmCanvasProps> = (props) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const baseRef = useRef<HTMLCanvasElement | null>(null);
  const baseSigRef = useRef('');
  const vpRef = useRef<Viewport | null>(null);
  const roadOverlayRef = useRef<RoadOverlay | null>(null);
  // Shared adaptive backing-store scale for the animation tick and base-layer render.
  const dprScaleRef = React.useRef(1);
  const hitRef = useRef<HitItem[]>([]);
  const lastAodRef = useRef(0);
  const last2dPaintRef = useRef(0);
  const propsRef = useRef(props);
  propsRef.current = props;

  const {
    centerLat,
    centerLon,
    zoomDegSpan,
    rotationDeg,
    userLat,
    userLon,
    headingDeg,
    accuracyM,
    positionSource,
    navMode,
    mapTheme,
    powerMode,
    isSeries6LowRam,
    showContours,
    showSurfaceWarnings,
    layers,
    route,
    routeProgressKm,
    trekWaypoints,
    breadcrumbs,
    breadcrumbVersion,
    mapPacks,
    tilePool,
    tapToAddWaypointMode,
    aodOffset,
    highlightPoi,
    viewOrientation = '2D_NORTH',
    kinematicsRef,
    sectorVersion = 0,
    model3dVersion = 0,
    savedPins = [],
    textScale = 'STD',
    onFrameRendered,
  } = props;

  // Track container resizes + satellite tile load arrivals
  const [sizeEpoch, setSizeEpoch] = React.useState(0);
  const [satEpoch, setSatEpoch] = React.useState(0);
  const nearbyStructures=React.useRef<NearbyFootprint[]>([]);
  const nearbyLat=viewOrientation==='3D_DRIVE' ? (props.destinationOrbit?.destLat ?? props.cam3dOverride?.lat ?? props.userLat) : centerLat;
  const nearbyLon=viewOrientation==='3D_DRIVE' ? (props.destinationOrbit?.destLon ?? props.cam3dOverride?.lon ?? props.userLon) : centerLon;
  // Session 9: above ~200 mph a 0.01° building cell is crossed in ~2 s; re-keying that often flooded the
  // network/decoder (part of the reported lag). Fast motion uses a coarse 0.05° key and fewer cells.
  const fastMotion = viewOrientation === '3D_DRIVE' && ((kinematicsRef?.current?.effectiveSpeedMps ?? kinematicsRef?.current?.speedMps ?? 0) > 90);
  const buildingCell=`${cellAt(nearbyLat,nearbyLon,fastMotion?0.05:undefined)}:${Math.round(headingDeg/(fastMotion?90:45))}:${Math.min(6,Math.ceil(zoomDegSpan/0.02))}:${fastMotion?'f':'n'}`;
  const showStructures=props.layers.buildings && !isAodPowerMode(props.powerMode) && (viewOrientation==='3D_DRIVE' || zoomDegSpan<=0.65);
  useEffect(()=>{
    if(!showStructures){nearbyStructures.current=[];return;}
    const zScale=Math.max(0.28,Math.min(6.0,zoomDegSpan/0.018));
    // Retain already-decoded resident cells immediately across cell boundaries (never flash empty).
    const radius = Math.max(0.035, Math.min(0.085, 0.02 * zScale));
    const cached = getResidentStructuresNear(nearbyLat, nearbyLon, radius);
    const abort=new AbortController();let timer:ReturnType<typeof setTimeout>;
    const footprintDistance = (fp: NearbyFootprint) => Math.hypot((fp.bbox[1] + fp.bbox[3]) * 0.5 - nearbyLat, ((fp.bbox[0] + fp.bbox[2]) * 0.5 - nearbyLon) * Math.cos(nearbyLat * Math.PI / 180));
    const commit=(footprints:NearbyFootprint[], source:string)=>{
      if(abort.signal.aborted)return;
      // A partial network result must not blank overlapping, previously mapped geometry. Keep a
      // bounded overlap, prioritize the nearest actual footprints and retain identity on identical updates.
      const previous = nearbyStructures.current;
      const merged = new Map(previous.filter(fp => footprintDistance(fp) < radius * 1.3).map(fp => [fp.id, fp]));
      for (const fp of footprints) if (!merged.has(fp.id)) merged.set(fp.id, fp);
      const next = Array.from(merged.values()).sort((a,b) => footprintDistance(a) - footprintDistance(b) || a.id - b.id).slice(0, isSeries6LowRam || fastMotion ? 1350 : 4400);
      if(canvasRef.current)canvasRef.current.dataset.buildings=`${next.length} mapped · ${source}`;
      if (next.length === previous.length && next.every((fp, i) => fp === previous[i])) return;
      nearbyStructures.current=next;
      baseSigRef.current='';
      setRoadEpoch(e=>e+1);
    };
    commit(cached.footprints, cached.sources.join(' + ') || 'retained map data');
    const load=()=>{if(document.hidden)return;void loadNeighborhoodBuildings(nearbyLat,nearbyLon,abort.signal,headingDeg,viewOrientation==='3D_DRIVE',commit,zScale,isSeries6LowRam||fastMotion).then(v=>{
      commit(v.footprints,v.source);
    }).catch(()=>{if(!abort.signal.aborted){if(canvasRef.current)canvasRef.current.dataset.buildings='Source unavailable';timer=setTimeout(load,30000);}});};
    timer=setTimeout(load,80);document.addEventListener('visibilitychange',load);
    return ()=>{abort.abort();clearTimeout(timer);document.removeEventListener('visibilitychange',load);};
  },[buildingCell,showStructures,isSeries6LowRam,fastMotion]);
  const [roadEpoch, setRoadEpoch] = React.useState(0);
  useEffect(() => {
    setTileRepaintCallback(() => setSatEpoch((e) => e + 1));
    return () => setTileRepaintCallback(null);
  }, []);
  const roadVectorSeqRef = useRef(0);
  useEffect(() => {
    setTigerDecodedCap(tigerCountyCacheCap(isSeries6LowRam));
    return onTigerReady(() => {
      roadVectorSeqRef.current++;
      setSatEpoch((e) => e + 1);
    });
  }, [isSeries6LowRam]);
  useEffect(() => {
    setTerrainRepaintCallback(() => {
      baseSigRef.current = '';
      setSatEpoch((e) => e + 1);
    });
    return () => setTerrainRepaintCallback(null);
  }, [tilePool]);
  const terrainZ = terrainZoomForSpan(zoomDegSpan);
  const terrainCenter = terrainTileAt(centerLat, centerLon, terrainZ);
  const horizonAnchor = terrainTileAt(centerLat, centerLon, 7);
  useEffect(() => {
    if (viewOrientation !== '3D_DRIVE' && (!showContours || zoomDegSpan >= 1.2)) return;
    // Warm horizon-anchor z7 + local terrain even before the first 3D mesh paint so terrain loads at the horizon first.
    requestTerrainTile(7, horizonAnchor.x, horizonAnchor.y);
    requestTerrainTile(terrainZ, terrainCenter.x, terrainCenter.y);
    requestTerrainTile(terrainZ, terrainCenter.x - 1, terrainCenter.y);
  }, [terrainZ, terrainCenter.x, terrainCenter.y, horizonAnchor.x, horizonAnchor.y, showContours, zoomDegSpan, viewOrientation]);
  const focusLat = viewOrientation === '3D_DRIVE' ? props.cam3dOverride?.lat ?? userLat : centerLat;
  const focusLon = viewOrientation === '3D_DRIVE' ? props.cam3dOverride?.lon ?? userLon : centerLon;
  const regVer = getAdvOsmRegistryVersion();
  const roadKeyStep = fastMotion ? 0.04 : 0.008; // overlay box already spans ≥15 km ahead in 3D
  const roadRegionKey = `${Math.floor(focusLat / roadKeyStep)}:${Math.floor(focusLon / roadKeyStep)}:${Math.ceil(zoomDegSpan * 100)}:${Math.round(headingDeg / 30)}:${route?.diagnostics?.prepared?.savedAt ?? 0}:${sectorVersion}:${regVer}:${viewOrientation}`;
  useEffect(() => {
    if (zoomDegSpan > 0.65 && viewOrientation !== '3D_DRIVE') {
      roadOverlayRef.current = null;
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    // In 3D, prefill streets/signals/buildings toward the visible horizon, not just
    // around the GPS dot: shift the overlay window forward along the camera heading
    // so navigation mode always has local detail where the driver is looking.
    let overlayLat = focusLat, overlayLon = focusLon;
    let latSpan = viewOrientation === '3D_DRIVE' ? Math.max(0.09, zoomDegSpan * 2.2) : Math.max(0.02, zoomDegSpan * 1.45);
    if (viewOrientation === '3D_DRIVE') {
      try {
        const ahead = destinationPoint(focusLat, focusLon, 3800, props.headingDeg);
        overlayLat = (focusLat + ahead.lat) / 2;
        overlayLon = (focusLon + ahead.lon) / 2;
        latSpan = Math.max(0.14, zoomDegSpan * 3.0);
      } catch { /* keep centered window */ }
    }
    const lonSpan = latSpan / Math.max(0.22, Math.cos(overlayLat * Math.PI / 180));
    // Navigation prefill: include the route window to the visible horizon; in 2D the window is wide enough
    // to prefill most of the current view, in 3D it extends far ahead along the route.
    let box: [number, number, number, number] = [overlayLon - lonSpan, overlayLat - latSpan, overlayLon + lonSpan, overlayLat + latSpan];
    if (route && route.kind !== 'DIRECT' && route.pointCount > 1) {
      try {
        // Always prefill to the horizon, including at route start (progress = 0).
        const aheadKm = viewOrientation === '3D_DRIVE' ? 26 : 30;
        const aheadBox = routeHorizonBox(route, Math.max(0, props.routeProgressKm), aheadKm);
        if (aheadBox) box = unionBox(box, aheadBox);
      } catch { /* keep camera window */ }
    }
    void loadRoadOverlay(box, isSeries6LowRam, true, controller.signal)
      .then(overlay => {
        if (cancelled) return;
        roadOverlayRef.current = overlay;
        roadVectorSeqRef.current++;
        baseSigRef.current = '';
        setRoadEpoch(v => v + 1);
      }).catch(() => undefined);
    return () => { cancelled = true; controller.abort(); };
    // The key advances when the watch enters a new local grid cell or a sector finishes loading.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roadRegionKey, isSeries6LowRam, viewOrientation]);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setSizeEpoch((e) => e + 1));
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);

  // ------------------------------------------------------------------
  // 60 FPS 3D Perspective Loop (mutates canvas directly; true low-Hz sleep in AOD/UltraTrac)
  // ------------------------------------------------------------------
  const isAod3d = isAodPowerMode(powerMode);
  useEffect(() => {
    if (viewOrientation !== '3D_DRIVE') return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    let rafId = 0;
    let sleepTimerId: number | null = null;
    let disposed = false;
    let lastTs = performance.now();
    let animPhase = 0;
    let lastPrefetchMs = 0;
    let lastTerrainPrefetchMs = 0;
    let lastReportMs = performance.now();
    let reportFrames = 0;
    const pacer = new FramePacer();
    let lastQualityAdjust = 0;
    let lastFrameMs = 0, lastHudCheck = -Infinity, renderedTileEpoch = -1, renderedRoadSeq = -1;
    let labelAvoidRects: Array<[number,number,number,number]> = [];
    // Observed rAF cadence plus moving scene-cost EMA. A 120 Hz target is used
    // only when real frame cost fits the budget; watch/Safari may expose 60 Hz
    // or software rendering, so this is an adaptive request, not a guarantee.
    let displayHzEma = 60;
    let renderCostEmaMs = 0;
    let lastRafMs = 0;
    // Adaptive backing-store scale: lowering pixels is the only visual quality knob that
    // directly reduces Canvas2D fill cost. Data, labels, routes and hit-testing stay unchanged.


    const initKin = kinematicsRef?.current;
    let smoothLat = initKin ? initKin.lat : propsRef.current.userLat;
    let smoothLon = initKin ? initKin.lon : propsRef.current.userLon;
    let smoothHdg = initKin ? initKin.headingDeg : propsRef.current.headingDeg;
    let smoothSpd = initKin ? initKin.speedMps : 0;
    let smoothTurnRate = 0;
    let smoothCurvature = 0;
    let terrainDatum: number | null = null;
    let lastTerrainEpoch = -1;
    let lastSeek = propsRef.current.demoSeekVersion;

    const tick = (now: number) => {
      if (disposed) return;
      if (document.hidden || canvas.offsetWidth === 0 || propsRef.current.suspendRender) { sleepTimerId = window.setTimeout(() => { if (!disposed) rafId = window.requestAnimationFrame(tick); }, 1200); return; }
      const p = propsRef.current;
      const forcedAod = isAodPowerMode(p.powerMode);
      const live = p.kinematicsRef?.current;
      const still = !p.destinationOrbit && !p.cam3dOverride && (live?.speedMps ?? 0) < 0.2 &&
        Math.abs(smoothLat - (live?.lat ?? p.userLat)) < 0.000001 && Math.abs(smoothLon - (live?.lon ?? p.userLon)) < 0.000001 &&
        Math.abs(((smoothHdg - (live?.headingDeg ?? p.headingDeg) + 540) % 360) - 180) < 0.15;
      const seeked = p.demoSeekVersion !== lastSeek;
      const tileEpoch = getTileEpoch();
      const terrainEpoch = getTerrainEpoch();
      const targetHz = get3dRefreshHz(p.powerMode, p.isSeries6LowRam, p.fpsCap ?? DEFAULT_DISPLAY_FPS);
      // Measure actual rAF cadence, not time since the last *rendered* frame.
      // Otherwise an intentionally skipped frame makes the inferred panel refresh
      // fall, which feeds back into another skip and produces visible judder.
      const rafDtMs = lastRafMs ? now - lastRafMs : 0;
      lastRafMs = now;
      if (rafDtMs > 1 && rafDtMs < 100) displayHzEma = displayHzEma * 0.9 + (1000 / rafDtMs) * 0.1;
      const displayHz = Math.max(1, Math.min(240, displayHzEma));
      // Respect display/power caps, but also stop attempting an unachievable
      // frame rate when vector projection + terrain render cost exceeds budget.
      // This avoids a backlog of stale frames: 60 coherent frames beat missed
      // 120 Hz callbacks that make a fast route appear to pause and jump.
      // Request the selected cadence; reduce pixels under pressure, not cadence twice.
      const renderHz = targetHz;
      const roadSeq = roadVectorSeqRef.current + getAdvOsmRegistryVersion();
      const idle = still && tileEpoch === renderedTileEpoch && lastTerrainEpoch === terrainEpoch && roadSeq === renderedRoadSeq;
      const effectiveHz = idle ? Math.min(4, renderHz) : renderHz;
      if (!pacer.ready(now, effectiveHz, seeked)) {
        const delay = pacer.delay(now);
        if (effectiveHz <= 15 && delay > 12) sleepTimerId = window.setTimeout(() => { if (!disposed) rafId = window.requestAnimationFrame(tick); }, delay);
        else rafId = window.requestAnimationFrame(tick);
        return;
      }
      lastFrameMs = now;
      renderedTileEpoch = tileEpoch;
      renderedRoadSeq = roadSeq;
      lastSeek = p.demoSeekVersion;
      lastTerrainEpoch = terrainEpoch;
      const dt = Math.min(0.1, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      const kin = p.kinematicsRef?.current;
      const targetHdg = p.demoPaused && !seeked ? smoothHdg : kin ? kin.headingDeg : p.headingDeg;
      const targetSpd = p.demoPaused ? 0 : kin ? kin.speedMps : 0;

      // Path-locked 60 FPS route tracking: when following a route, advance & snap directly along the
      // route centerline instead of cutting corners diagonally with linear (lat,lon) spring smoothing!
      let targetLat = kin ? kin.lat : p.userLat;
      let targetLon = kin ? kin.lon : p.userLon;
      let resolvedHdg = targetHdg;
      const ov = p.cam3dOverride;
      const laneOff = p.driveLaneOffsetM ?? 0;
      let lockedToRoute = false;

      let targetCurvature = 0;
      if (p.demoPaused && !ov && !seeked) {
        // Hold the last rendered camera when demo simulation is paused
        targetLat = smoothLat; targetLon = smoothLon;
      } else if (ov) {
        targetLat = ov.lat;
        targetLon = ov.lon;
        if (ov.headingDeg !== undefined && Number.isFinite(ov.headingDeg)) resolvedHdg = ov.headingDeg;
      } else if (p.route && p.route.pointCount >= 2 && p.route.kind !== 'DIRECT') {
        const snap = snapPointToRoute(p.route, targetLat, targetLon, p.routeProgressKm);
        // A route rail-locked to mapped TIGER/OSM roads can sit up to 125 m from the generalized line; keep the car locked to it.
        if (snap && snap.distM <= Math.max(p.route.diagnostics?.imageryAlignment ? 145 : 42, Math.abs(laneOff) + 18)) {
          const ageSec = kin && targetSpd > 0.4 ? Math.min(0.25, Math.max(0, (performance.now() - kin.updatedAtMs) / 1000)) : 0;
          const exact = sampleRouteExact(p.route, snap.alongKm + (targetSpd * ageSec) / 1000, targetSpd);
          targetLat = exact.lat;
          targetLon = exact.lon;
          resolvedHdg = exact.headingDeg;
          targetCurvature = exact.signedCurvatureInvM;
          if (Math.abs(laneOff) > 0.05) {
            const th = (exact.headingDeg * Math.PI) / 180;
            const cosLat = Math.max(0.2, Math.cos((exact.lat * Math.PI) / 180));
            targetLat -= (laneOff * Math.sin(th)) / 111_320;
            targetLon += (laneOff * Math.cos(th)) / (111_320 * cosLat);
          }
          lockedToRoute = true;
        }
      }

      // Start-navigation destination orbit: yaw comes from the orbit driver,
      // not from heading or route geometry. Smoothing below tracks it closely.
      const orbit = p.destinationOrbit ? orbitPose(p.destinationOrbit, now) : null;

      if (!lockedToRoute && !ov && !(p.demoPaused && !seeked) && kin && targetSpd > 0.4) {
        const ageSec = Math.min(0.25, Math.max(0, (performance.now() - kin.updatedAtMs) / 1000));
        if (ageSec > 0.004) {
          const extrap = destinationPoint(targetLat, targetLon, targetSpd * ageSec, targetHdg);
          targetLat = extrap.lat;
          targetLon = extrap.lon;
        }
      }

      const hdgRate = targetSpd > 30 ? 10 : 14;
      const posAlpha = lockedToRoute ? 1 : 1 - Math.exp(-dt * 14);
      const hdgAlpha = 1 - Math.exp(-dt * hdgRate);
      const spdAlpha = 1 - Math.exp(-dt * 8);

      const jumped = seeked || Math.abs(targetLat - smoothLat) > 0.02 || Math.abs(targetLon - smoothLon) > 0.02;
      if (jumped || lockedToRoute) {
        smoothLat = targetLat;
        smoothLon = targetLon;
        if (jumped) smoothHdg = resolvedHdg;
      } else {
        smoothLat += (targetLat - smoothLat) * posAlpha;
        smoothLon += (targetLon - smoothLon) * posAlpha;
      }

      const dHdg = ((resolvedHdg - smoothHdg + 540) % 360) - 180;
      // Smooth curvature κ = 2 / D along the route arc so both camera rotation and vehicle steering follow
      // the true arc diameter D = 2R without abrupt vertex snaps or sideways mini-drifts.
      const curvAlpha = 1 - Math.exp(-dt * 5.0);
      smoothCurvature += (targetCurvature - smoothCurvature) * curvAlpha;
      const arcRateDeg = ((smoothCurvature * Math.max(4, smoothSpd)) * 180) / Math.PI;
      const instTurnRate = lockedToRoute ? arcRateDeg : (dHdg / Math.max(0.016, dt)) * 0.22;
      smoothTurnRate += (Math.max(-32, Math.min(32, instTurnRate)) - smoothTurnRate) * (1 - Math.exp(-dt * 5));
      const smoothArcDiameterM = Math.abs(smoothCurvature) > 1e-4 ? 2 / smoothCurvature : Infinity;
      // When locked to a route arc, advance heading smoothly along the arc rate + gentle proportional correction
      // instead of abruptly snapping at 14 rad/s across sharp corners.
      if (lockedToRoute && !jumped && Math.abs(dHdg) < 110) {
        const arcStep = arcRateDeg * dt;
        const remain = dHdg - arcStep;
        const gentleAlpha = 1 - Math.exp(-dt * (targetSpd > 30 ? 5.5 : 7.5));
        smoothHdg = (smoothHdg + arcStep + remain * gentleAlpha + 360) % 360;
      } else {
        smoothHdg = (smoothHdg + dHdg * hdgAlpha + 360) % 360;
      }
      smoothSpd += (targetSpd - smoothSpd) * spdAlpha;

      if (!p.demoPaused) animPhase = (animPhase + dt * (0.6 + smoothSpd * 0.08)) % 1;
      // Speed-adaptive near-flat relief zone (shared by GPU + CPU terrain this paint); a paused demo holds it.
      if (!p.demoPaused) setGroundMotion(kin?.effectiveSpeedMps ?? smoothSpd, now);
      if (!p.demoPaused || terrainDatum == null || jumped) {
        // Camera datum MUST come from the very same measured parent→mid→near DEM
        // surface used by mesh, route ribbon and buildings. A route profile may
        // describe a tunnel, bridge or different datum and cannot anchor the
        // visible mountainside (Bluefield I-77 tunnel in particular).
        const sceneTarget = localGroundMedian(smoothLat, smoothLon);
        terrainDatum = advanceTerrainEye(terrainDatum, sceneTarget, dt, jumped || terrainDatum == null, targetSpd);
      }

      const tStart = performance.now();
      const rect = canvas.getBoundingClientRect();
      if (now - lastHudCheck > (p.demoPaused && labelAvoidRects.length ? 3000 : 1200)) {
        lastHudCheck = now;
        const chrome = canvas.closest('.watch-ui')?.querySelectorAll('[data-map-occluder]') ?? [];
        labelAvoidRects = [];
        for (const node of chrome) {
          const box = node.getBoundingClientRect();
          if (box.width < 1 || box.height < 1) continue;
          const x0 = Math.max(0,box.left-rect.left), x1=Math.min(rect.width,box.right-rect.left);
          const y0 = Math.max(0,box.top-rect.top), y1=Math.min(rect.height,box.bottom-rect.top);
          if(x0<x1 && y0<y1) labelAvoidRects.push([x0-3,y0-2,x1+3,y1+2]);
        }
      }
      const w = Math.max(100, rect.width);
      const h = Math.max(100, rect.height);
      // Apple Watch OLED panels are 2× Retina; render desktop previews at >=2× physical backing pixels so
      // enlarged Studio/Classic watch displays stay razor-sharp without blurry bitmap upscaling.
      const nativeDpr = window.devicePixelRatio || 1;
      const requestedDpr = (forcedAod || p.powerMode === 'ULTRATRAC' ? 1 : p.isSeries6LowRam ? Math.max(1, Math.min(2, nativeDpr)) : Math.max(1, Math.min(2, nativeDpr))) * dprScaleRef.current;
      const saveData = Boolean((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData);
      const output = aerial720Output(w, h, requestedDpr, p.isSeries6LowRam, forcedAod || p.powerMode === 'ULTRATRAC' || !p.layers.satellite, saveData);
      const { dpr, widthPx: pw, heightPx: ph } = output;
      canvas.dataset.aerialOutput = p.layers.satellite && !forcedAod ? `${pw}×${ph} output px${output.atLeast720pOutput ? ' · ≥720p pixel count' : ' · compact budget'}` : '';
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      // Keep vpRef updated in 3D mode so drag-pan / tap transitions cleanly to 2D
      vpRef.current = createViewport(w, h, smoothLat, smoothLon, p.zoomDegSpan, smoothHdg);
      const ctx = canvas.getContext('2d', { alpha: false });
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (forcedAod) ctx.translate(p.aodOffset.x, p.aodOffset.y);
        const zoomScale = Math.max(0.28, Math.min(6.0, p.zoomDegSpan / 0.018));
        const eyeLat = orbit?.lat ?? smoothLat, eyeLon = orbit?.lon ?? smoothLon;
        const groundImageryNow = forcedAod ? [] : buildGroundImagery(p, eyeLat, eyeLon);
        if (p.destinationOrbit && !forcedAod) {
          const wk = `${p.destinationOrbit.destLat.toFixed(5)},${p.destinationOrbit.destLon.toFixed(5)}:${p.isSeries6LowRam ? 1 : 0}`;
          if (wk !== warmedOrbitKey) { warmedOrbitKey = wk; prefetchOrbitImagery(groundImageryNow, p.destinationOrbit.destLat, p.destinationOrbit.destLon, p.isSeries6LowRam); }
        } else warmedOrbitKey = '';
        if (orbit) { canvas.dataset.orbitEye = `${eyeLat},${eyeLon}`; canvas.dataset.orbitProgress = String(orbit.progress); }
        else { delete canvas.dataset.orbitEye; delete canvas.dataset.orbitProgress; }
        hitRef.current = renderPerspective3dScene(ctx, w, h, {
          camState: {
            lat: eyeLat,
            lon: eyeLon,
            headingDeg: orbit?.headingDeg ?? smoothHdg,
            orbit: orbit ?? undefined,
            speedMps: smoothSpd,
            turnRateDegPerSec: smoothTurnRate,
            arcDiameterM: smoothArcDiameterM,
            zoomScale,
          },
          mapTheme: p.mapTheme,
          forcedAod,
          isSeries6LowRam: p.isSeries6LowRam,
          minimalChrome: p.minimalChrome,
          layers: p.layers,
          route: p.route,
          routeProgressKm: p.routeProgressKm,
          laneManeuver: p.laneManeuver,
          trekWaypoints: p.trekWaypoints,
          savedPins: p.savedPins,
          tilePool: p.tilePool,
          showContours: p.showContours,
          imageryTint: Boolean(p.layers.satellite) && !forcedAod,
          groundImagery: groundImageryNow,
          units: p.units ?? 'imperial',
          labelAvoidRects,
          allowNaDecode: !isUltraTracPower(p.powerMode),
          allowRefine: (p.powerMode === 'MAX' || p.powerMode === 'BALANCED') && (p.demoPaused || (kin?.effectiveSpeedMps ?? smoothSpd) < 85),
          effectiveSpeedMps: p.demoPaused ? 0 : kin?.effectiveSpeedMps ?? smoothSpd,
          terrainRelief: p.terrainRelief, terrainDatumM: p.destinationOrbit ? localGroundMedian(p.destinationOrbit.destLat, p.destinationOrbit.destLon) : terrainDatum,
          destination: p.destinationOrbit ?? routeDestination(p.route), hideVehicle: Boolean(orbit || ov),
          nearbyPois: p.nearbyPois,
          gasReference: p.gasReference,
          signagePoints: p.signagePoints,
          roadCameras: p.roadCameras,
          communityAlerts: p.communityAlerts,
          weatherProfile: p.weatherProfile,
          roadOverlay: roadOverlayRef.current, nearbyStructures: nearbyStructures.current,
          vehicleSpec: p.vehicleSpec,
          braking: (p.brakeIntensity ?? 0) > 0.08,
          brakeIntensity: p.brakeIntensity ?? 0,
          weatherVisual: p.weatherVisual ?? null,
          animPhase,
        });
        // Predictive imagery prefetch scaled by true camera speed (including 8x demo) so tiles stay ahead seamlessly.
        const effSpd = p.demoPaused ? 0 : kin?.effectiveSpeedMps ?? smoothSpd;
        const prefetchCadenceMs = effSpd > 70 ? 420 : 750;
        if (!orbit && (effSpd >= 0.3 || seeked) && groundImageryNow.length && !isUltraTracPower(p.powerMode) && now - lastPrefetchMs > prefetchCadenceMs) {
          lastPrefetchMs = now;
          prefetchGroundAhead(groundImageryNow, p.route, p.routeProgressKm, smoothLat, smoothLon, smoothHdg, effSpd, p.isSeries6LowRam, zoomScale, dpr);
        }
        // Clipmap DEM tiles for the next 0–45 s along the route/heading, coarse first. Independent of
        // imagery layers: terrain must be resident before the camera arrives at Mach-class demo speed.
        if (!orbit && !forcedAod && (effSpd >= 0.3 || seeked || lastTerrainPrefetchMs === 0) && (p.terrainRelief ?? 1) > 0 && now - lastTerrainPrefetchMs > 200) {
          lastTerrainPrefetchMs = now;
          const routeForPrefetch = p.route && p.route.kind !== 'DIRECT' && p.route.pointCount > 1 ? p.route : null;
          prefetchTerrainAhead(smoothLat, smoothLon, smoothHdg, effSpd, clipmapFarM(98), p.isSeries6LowRam, routeForPrefetch, p.routeProgressKm);
        }
      }
      const frameCostMs = Math.max(0.01, performance.now() - tStart);
      renderCostEmaMs = renderCostEmaMs === 0 ? frameCostMs : renderCostEmaMs * 0.82 + frameCostMs * 0.18;
      // Quantized backing-store changes no faster than once per 500 ms avoid reallocating
      // canvas/GL textures every frame. Use the selected frame budget rather than a 34 ms floor.
      const frameBudget = 1000 / Math.max(1, targetHz);
      if (now - lastQualityAdjust >= 750) {
        const old = dprScaleRef.current;
        // Quantize to coarse hysteresis steps so WebGL/2D backing buffers do not reallocate repeatedly.
        const next = renderCostEmaMs > frameBudget * 0.9 ? (old > 0.85 ? 0.8 : 0.65)
          : renderCostEmaMs < frameBudget * 0.45 ? (old < 0.75 ? 0.8 : 1.0) : old;
        dprScaleRef.current = next;
        lastQualityAdjust = now;
      }
      reportFrames++;
      if (now - lastReportMs >= 1000) {
        canvas.dataset.actualFps = (reportFrames * 1000 / (now - lastReportMs)).toFixed(1);
        canvas.dataset.fpsCap = String(targetHz);
        canvas.dataset.renderMs = renderCostEmaMs.toFixed(2);
        reportFrames = 0;
        lastReportMs = now;
        p.onFrameRendered?.(Math.round(frameCostMs * 100) / 100);
      }

      if (forcedAod) {
        sleepTimerId = window.setTimeout(() => {
          if (!disposed) rafId = window.requestAnimationFrame(tick);
        }, 6400);
      } else if (targetHz <= 15 || idle) {
        sleepTimerId = window.setTimeout(() => {
          if (!disposed) rafId = window.requestAnimationFrame(tick);
        }, Math.max(16, pacer.delay(performance.now())));
      } else {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      if (sleepTimerId !== null) window.clearTimeout(sleepTimerId);
    };
  }, [viewOrientation, kinematicsRef, isAod3d]);

  // Warm the destination's sharp imagery as soon as a route exists (blobs stay in the compressed warm cache), so the later
  // 360° orbit opens on detail instead of a blurry ring. Cheap: ≤ 32 low-priority tile requests per destination.
  const warmDest = routeDestination(props.route);
  const warmKey = warmDest ? `${warmDest.destLat.toFixed(5)},${warmDest.destLon.toFixed(5)}|${props.layers.satellite ? 1 : 0}|${props.isSeries6LowRam ? 1 : 0}` : '';
  useEffect(() => {
    if (!warmKey || !warmDest || isAodPowerMode(powerMode)) return;
    const timer = window.setTimeout(() => {
      const q = propsRef.current;
      prefetchOrbitImagery(buildGroundImagery(q, warmDest.destLat, warmDest.destLon), warmDest.destLat, warmDest.destLon, q.isSeries6LowRam);
    }, 700);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [warmKey]);

  useEffect(() => {
    if (viewOrientation === '3D_DRIVE') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const draw = () => {
    if (document.hidden || propsRef.current.suspendRender) return;
    const forcedAod = isAodPowerMode(powerMode);
    const now = performance.now();
    if (forcedAod && now - lastAodRef.current < 4000 && baseSigRef.current !== '') {
      // Forced AOD: passive redraws capped at 0.25 Hz
      return;
    }
    lastAodRef.current = now;

    last2dPaintRef.current = now;
    const t0 = performance.now();
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(100, rect.width);
    const h = Math.max(100, rect.height);
    const nativeDpr = window.devicePixelRatio || 1;
    const dpr = (forcedAod || powerMode === 'ULTRATRAC' ? 1 : isSeries6LowRam ? Math.max(1, Math.min(2, nativeDpr)) : Math.max(1, Math.min(2, nativeDpr))) * dprScaleRef.current;
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const theme: MapTheme = forcedAod ? 'AOD_PHOSPHOR' : mapTheme;
    const pal = PALETTES[theme];
    const vp = createViewport(w, h, centerLat, centerLon, zoomDegSpan, rotationDeg);
    vpRef.current = vp;

    // ------------------------------------------------------------------
    // STATIC BASE LAYER (cached; re-rendered only when the view changes)
    // ------------------------------------------------------------------
    const enabledPacks = mapPacks.filter((p) => p.enabled).map((p) => p.id + (p.customTrackPoints ? 'g' : '')).join(',');
    const sig = [pw, ph, centerLat.toFixed(6), centerLon.toFixed(6), zoomDegSpan.toFixed(5), rotationDeg.toFixed(1), theme, navMode, showContours, showSurfaceWarnings, JSON.stringify(layers), enabledPacks, aodOffset.x, aodOffset.y, isSeries6LowRam, sectorVersion, getAdvOsmRegistryVersion(), model3dVersion, getModel3DVersion(), textScale, satEpoch, roadEpoch, props.trafficIncidents?.length ?? 0, props.signagePoints?.length ?? 0, props.roadCameras?.length ?? 0, props.communityAlerts?.length ?? 0, props.topoSource ?? '', props.weatherProfile?.fetchedAt ?? 0, layers.weather ? radarEpoch() : ''].join('|');

    if (!baseRef.current) baseRef.current = document.createElement('canvas');
    const base = baseRef.current;
    if (sig !== baseSigRef.current) {
      baseSigRef.current = sig;
      if (base.width !== pw || base.height !== ph) {
        base.width = pw;
        base.height = ph;
      }
      const b = base.getContext('2d', { alpha: false });
      if (!b) return;
      b.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (forcedAod) b.translate(aodOffset.x, aodOffset.y);
      hitRef.current = renderBase(b, vp, pal, props, forcedAod, roadOverlayRef.current);
    }

    // ------------------------------------------------------------------
    // DYNAMIC LAYER (route, breadcrumbs, waypoints, user) — cheap per fix
    // ------------------------------------------------------------------
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(base, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (forcedAod) ctx.translate(aodOffset.x, aodOffset.y);
    renderDynamic(ctx, vp, pal, propsRef.current, forcedAod, roadOverlayRef.current);

    onFrameRendered?.(Math.round((performance.now() - t0) * 100) / 100);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    };
    const interval = 1000 / get3dRefreshHz(powerMode, isSeries6LowRam, props.fpsCap ?? DEFAULT_DISPLAY_FPS);
    const wait = Math.max(0, interval - (performance.now() - last2dPaintRef.current));
    if (wait <= 1) { draw(); return; }
    const scheduled = window.setTimeout(draw, wait);
    return () => window.clearTimeout(scheduled);
  }, [props.fpsCap, props.suspendRender, props.minimalChrome,
    centerLat,
    centerLon,
    zoomDegSpan,
    rotationDeg,
    userLat,
    userLon,
    headingDeg,
    accuracyM,
    positionSource,
    navMode,
    mapTheme,
    powerMode,
    isSeries6LowRam,
    showContours,
    showSurfaceWarnings,
    layers,
    route,
    routeProgressKm,
    trekWaypoints,
    breadcrumbVersion,
    mapPacks,
    tilePool,
    tapToAddWaypointMode,
    aodOffset,
    highlightPoi,
    props.nearbyPois,
    breadcrumbs,
    viewOrientation,
    sectorVersion,
    model3dVersion,
    savedPins,
    textScale,
    sizeEpoch,
    satEpoch,
    roadEpoch,
    props.trafficIncidents,
    props.signagePoints,
    props.roadCameras,
    props.communityAlerts,
    props.weatherProfile,
    props.weatherViewSeq,
  ]);

  // ------------------------------------------------------------------
  // Gestures: drag-pan, pinch-zoom, wheel/Digital-Crown zoom, double-tap, tap
  // ------------------------------------------------------------------
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef({ moved: 0, pinchDist: 0, lastTap: 0 });

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    gesture.current.moved = 0;
    if (pointers.current.size === 2) {
      const [a, b] = Array.from(pointers.current.values());
      gesture.current.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const prev = pointers.current.get(e.pointerId);
    const vp = vpRef.current;
    if (!prev || !vp) return;
    const p = propsRef.current;
    if (pointers.current.size >= 2) {
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const [a, b] = Array.from(pointers.current.values());
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (gesture.current.pinchDist > 0 && d > 0) {
        const next = Math.max(MIN_SPAN, Math.min(MAX_SPAN, p.zoomDegSpan * (gesture.current.pinchDist / d)));
        gesture.current.pinchDist = d;
        gesture.current.moved += 10;
        p.onViewChange(p.centerLat, p.centerLon, next);
      }
      return;
    }
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    gesture.current.moved += Math.hypot(dx, dy);
    if (gesture.current.moved < 4) return;
    const c = panCenter(vp, dx, dy);
    p.onViewChange(Math.max(-84, Math.min(84, c.lat)), c.lon);
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const wasSingle = pointers.current.size === 1;
    pointers.current.delete(e.pointerId);
    const vp = vpRef.current;
    if (!wasSingle || !vp || gesture.current.moved >= 6 || !canvasRef.current) return;
    const p = propsRef.current;
    const rect = canvasRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const nowT = performance.now();
    if (nowT - gesture.current.lastTap < 280) {
      gesture.current.lastTap = 0;
      const ll = unproject(vp, x, y);
      p.onViewChange(ll.lat, ll.lon, Math.max(MIN_SPAN, p.zoomDegSpan * 0.5));
      return;
    }
    gesture.current.lastTap = nowT;
    if (!p.tapToAddWaypointMode) {
      let best: HitItem | null = null;
      let bestD = 18;
      for (const it of hitRef.current) {
        const d = Math.hypot(it.x - x, it.y - y);
        if (d < bestD) {
          bestD = d;
          best = it;
        }
      }
      if (best) {
        p.onPoiTap(best.poi);
        return;
      }
    }
    const ll = unproject(vp, x, y);
    p.onMapTap(Math.round(ll.lat * 1e5) / 1e5, Math.round(ll.lon * 1e5) / 1e5);
  };

  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const p = propsRef.current;
    const f = e.deltaY > 0 ? 1.2 : 0.83;
    p.onViewChange(p.centerLat, p.centerLon, Math.max(MIN_SPAN, Math.min(MAX_SPAN, p.zoomDegSpan * f)));
  };

  return (
    <canvas
      ref={canvasRef}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onWheel={onWheel}
      className="w-full h-full block touch-none cursor-grab active:cursor-grabbing"
    />
  );
};

// ===========================================================================
// Base renderer
// ===========================================================================
const IMAGERY_CREDIT: Partial<Record<ImagerySource, string>> = {
  ESRI_SAT: '© Esri, Maxar, Earthstar · online',
  USGS_IMAGERY: 'USGS / USDA NAIP aerial · public-domain where available',
  USGS_3DEP: 'USGS 3DEP (public domain)',
  USGS_TOPO: 'USGS The National Map',
  USGS_RELIEF: 'USGS 3DEP Shaded Relief',
  OPENTOPOMAP: '© OpenTopoMap (CC-BY-SA) · © OSM',
  EOX_S2: 'Sentinel-2 cloudless © EOX (CC BY 4.0) · Copernicus 2016',
  NASA_GIBS: 'NASA GIBS Blue Marble',
  NASA_HLS: 'NASA GIBS HLS Sentinel-2 (dated)',
  NASA_LANDSAT: 'NASA GIBS Landsat c.2000',
  USGS_NAIP_PLUS: 'USGS NAIP Plus (public domain)',
  USDA_NAIP: 'USDA NAIP (public domain)',
  MS_PC_S2: 'Sentinel-2 © Copernicus / Planetary Computer',
};
/**
 * Required provider credit plus an honest coverage note: how many visible tiles are exact, shown from a
 * lower-zoom cached ancestor (upscaled), or not available at all (offline and never cached).
 */
function drawImageryAttribution(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  primary: ImagerySource,
  coverage: Partial<Record<ImagerySource, { exact: number; upscaled: number; missing: number; refined: number }>>,
  fallbacks: Set<ImagerySource>, primaryShown: boolean,
): void {
  const cov = coverage[primary];
  const credits = [...fallbacks].map(source=>IMAGERY_CREDIT[source]).filter(Boolean);
  if (primaryShown || !credits.length) credits.unshift(IMAGERY_CREDIT[primary] ?? '');
  let note = credits.filter(Boolean).join(' · ');
  if (cov && (cov.upscaled > 0 || cov.missing > 0)) {
    const total = cov.exact + cov.upscaled + cov.missing;
    note += cov.missing > 0
      ? ` · ${cov.missing}/${total} unavailable${typeof navigator !== 'undefined' && navigator.onLine === false ? ' (offline)' : ''}`
      : ` · ${cov.upscaled}/${total} lower zoom${cov.refined ? ' (resampled)' : ''}`;
  }
  if (!note) return;
  ctx.save();
  ctx.font = '600 7px ui-sans-serif, system-ui, sans-serif';
  const tw = Math.min(w - 8, ctx.measureText(note).width + 6);
  const x = w - tw - 3, y = h - 12;
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  ctx.fillRect(x, y, tw, 10);
  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.textBaseline = 'middle';
  ctx.fillText(note, x + 3, y + 5, tw - 6);
  ctx.restore();
}
/** Which real raster layers drape on the main 3D ground: satellite (user), topo (user) or automatic topo where roads are sparse. */
export function isSparseRoadArea(overlay: RoadOverlay | null, lat: number, lon: number): boolean {
  const sec = findSectorContaining(lat, lon, 0.012);
  if (sec && !sec.isOta && sec.roads.length >= 250) return false;
  return (overlay?.lines.filter(line => line.osmId > 0 && line.cls !== '5').length ?? 0) < 220;
}
const ruralCache = { key: '', rural: false };
/** True outside dense bundled city cores so rural highway OTA downloads never flash-disable rural topo. */
function isRuralForImagery(lat: number, lon: number): boolean {
  const key = `${Math.round(lat / 0.01)}:${Math.round(lon / 0.01)}`;
  if (ruralCache.key !== key) {
    ruralCache.key = key;
    const sec = findSectorContaining(lat, lon, 0.012);
    ruralCache.rural = !(sec && !sec.isOta && sec.roads.length >= 250);
  }
  return ruralCache.rural;
}
/**
 * Unified raster stack for 3D ground:
 *  • Satellite + Topo BOTH ON: Satellite renders as the full-opacity aerial base (`source-over`, alpha 1.0)
 *    and Topo renders embedded on top via `multiply` (white topo paper turns transparent; contours,
 *    hillshade relief, hydrography & trails blend realistically into the aerial image with ZERO white flash).
 *  • Satellite only: ESRI_SAT at alpha 1.0.
 *  • Topo only (or rural automatic topo): selected USGS / OpenTopo source at alpha 1.0.
 */
function buildGroundImagery(
  p: AdvOsmCanvasProps,
  lat: number,
  lon: number
): Array<{ source: ImagerySource; alpha: number; blend?: 'source-over' | 'multiply' }> {
  const out: Array<{ source: ImagerySource; alpha: number; blend?: 'source-over' | 'multiply' }> = [];
  const topoSrc: ImagerySource = p.topoSource ?? 'USGS_RELIEF';
  const online = typeof navigator === 'undefined' || navigator.onLine !== false;
  // Use the same real aerial base as 2D: Esri while online (view-only, never persisted), saved USGS/NAIP offline.
  // Golden previously forced a z16 USGS endpoint even online; when that endpoint was unavailable the entire 3D
  // ground fell back to a flat blue surface despite real z17–18 Esri tiles being available at the same location.
  const aerialSource: ImagerySource = online ? 'ESRI_SAT' : 'USGS_IMAGERY';
  if (p.layers.satellite) {
    out.push({ source: aerialSource, alpha: 1, blend: 'source-over' });
    if (p.layers.topo) {
      out.push({
        source: topoSrc,
        alpha: topoSrc === 'USGS_RELIEF' ? 0.62 : topoSrc === 'USGS_3DEP' ? 0.52 : 0.54,
        blend: 'multiply',
      });
    }
    return out;
  }
  if (p.layers.topo) {
    out.push({ source: topoSrc, alpha: 1, blend: 'source-over' });
    return out;
  }
  // OFF means OFF: when the user disables both Satellite and Topo, no raster is
  // injected (previous rural auto-topo forced USGS Topo and looked like "wavy"
  // lines that could not be turned off). Rural richness still comes from real
  // vector layers: DEM relief + contours, rivers/lakes/parks, NA signed roads,
  // trails/landmarks and route-horizon streets — all without a raster drape.
  void lat; void lon;
  return out;
}

export function renderBase(
  ctx: CanvasRenderingContext2D,
  vp: Viewport,
  pal: Palette,
  p: AdvOsmCanvasProps,
  aod: boolean,
  roadOverlay: RoadOverlay | null = null,
  extraStructures: NearbyFootprint[] = []
): HitItem[] {
  const { w, h } = vp;
  const span = p.zoomDegSpan;
  const L = p.layers;
  const out = [0, 0];
  const proj = (lat: number, lon: number) => {
    const dx = (lon - vp.centerLon) * vp.k;
    const dy = (vp.cMy - mercY(lat)) * vp.k;
    out[0] = vp.rotated ? vp.cx + dx * vp.cosR + dy * vp.sinR : vp.cx + dx;
    out[1] = vp.rotated ? vp.cy - dx * vp.sinR + dy * vp.cosR : vp.cy + dy;
    return out;
  };
  const projMy = (lon: number, my: number) => {
    const dx = (lon - vp.centerLon) * vp.k;
    const dy = (vp.cMy - my) * vp.k;
    out[0] = vp.rotated ? vp.cx + dx * vp.cosR + dy * vp.sinR : vp.cx + dx;
    out[1] = vp.rotated ? vp.cy - dx * vp.sinR + dy * vp.cosR : vp.cy + dy;
    return out;
  };

  // 1. Ocean (vertical gradient)
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, pal.oceanTop);
  g.addColorStop(1, pal.oceanBottom);
  ctx.fillStyle = g;
  ctx.fillRect(-4, -4, w + 8, h + 8);

  // 2. Land + coastal shelf halo OR Free Esri Satellite Imagery
  const minPx = span > 20 ? 1.4 : 0.9;
  const land = new Path2D();
  addLayerToPath(land, vp, getGeoLayer(span > 26 ? 'landLo' : 'landHi'), true, minPx);
  // Offline-capable tile painter (IndexedDB → network), shared by Satellite, USGS/OpenTopo & Weather Radar tiles
  const imageryCoverage: Partial<Record<ImagerySource, { exact: number; upscaled: number; missing: number; refined: number }>> = {};
  const paintSources = new Set<ImagerySource>();
  const paintFallbacks = new Set<ImagerySource>();
  const paintTiles = (
    source: ImagerySource,
    alpha: number,
    blend: 'source-over' | 'multiply' = 'source-over',
    opts: { budget?: number; zoomBias?: number } = {}
  ): { exact: number; upscaled: number; missing: number; refined: number } => {
    const cov = { exact: 0, upscaled: 0, missing: 0, refined: 0 };
    imageryCoverage[source] = cov;
    const maxZ = source === 'ESRI_SAT' && p.isSeries6LowRam ? 17 : IMAGERY_SOURCE_META[source].maxZoom;
    const dpr = ctx.canvas.width / vp.w;
    const budget = opts.budget ?? (p.isSeries6LowRam ? 14 : 26);
    let z: number;
    if (source === 'WEATHER_RADAR') {
      z = selectStableRadarZoom(vp.k, vp.w, vp.h, dpr, budget, lastStableRadarZoom, maxZ);
      lastStableRadarZoom = z;
    } else {
      z = Math.max(2, Math.min(maxZ, Math.round(Math.log2(vp.k * 360 * dpr / 256)) + (opts.zoomBias ?? 0)));
    }
    let nTiles = 1 << z;
    const bounds = () => {
      const dLon = vp.rotated ? vp.maxLon - vp.centerLon : vp.w / 2 / vp.k;
      const northMy = vp.rotated ? vp.maxMy : vp.cMy + vp.cy / vp.k;
      const southMy = vp.rotated ? vp.minMy : vp.cMy - (vp.h - vp.cy) / vp.k;
      return [Math.floor(((vp.centerLon - dLon + 180) / 360) * nTiles), Math.floor(((vp.centerLon + dLon + 180) / 360) * nTiles),
        Math.max(0, Math.floor((0.5 - northMy / 360) * nTiles)), Math.min(nTiles - 1, Math.floor((0.5 - southMy / 360) * nTiles))];
    };
    let [x0, x1, y0, y1] = bounds();
    // For WEATHER_RADAR, z is already locked by rotation-invariant diagonal hysteresis so heading changes never flip z.
    if (source !== 'WEATHER_RADAR') {
      while (z > 2 && (x1 - x0 + 1) * (y1 - y0 + 1) > budget) {
        nTiles = 1 << --z;
        [x0, x1, y0, y1] = bounds();
      }
    }
    ctx.save();
    if (vp.rotated) {
      ctx.translate(vp.cx, vp.cy);
      ctx.rotate(Math.atan2(-vp.sinR, vp.cosR));
      ctx.translate(-vp.cx, -vp.cy);
    }
    ctx.globalCompositeOperation = blend;
    ctx.globalAlpha = Math.max(0.15, Math.min(1, alpha));
    const tileSize = 360 * vp.k / nTiles;
    const originX = vp.cx + (-180 - vp.centerLon) * vp.k;
    const originY = vp.cy + (vp.cMy - 180) * vp.k;
    const coords: [number, number][] = [];
    const centerX = (vp.centerLon + 180) / 360 * nTiles, centerY = (0.5 - vp.cMy / 360) * nTiles;
    for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) coords.push([tx, ty]);
    const rank = ([x, y]: [number, number]) => Math.abs(x + 0.5 - centerX) + Math.abs(y + 0.5 - centerY);
    coords.sort((a, b) => rank(a) - rank(b));
    const snap = (v: number) => vp.rotated ? v : Math.round(v * dpr) / dpr;
    ctx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in ctx) (ctx as CanvasRenderingContext2D & { imageSmoothingQuality: string }).imageSmoothingQuality = p.isSeries6LowRam ? 'low' : 'high';
    for (const [tx, ty] of coords) {
      const x = snap(originX + tx * tileSize), y = snap(originY + ty * tileSize);
      const right = snap(originX + (tx + 1) * tileSize), bottom = snap(originY + (ty + 1) * tileSize);
      const refine = (p.powerMode === 'MAX' || p.powerMode === 'BALANCED') && alpha >= 0.5;
      const upscaleNative = p.powerMode === 'MAX' && !vp.rotated && tileSize * dpr >= 272;
      const t = getTileOrAncestor(source, z, tx, ty, p.isSeries6LowRam, refine, upscaleNative);
      if (!t) { cov.missing++; continue; }
      if (t.fallbackSource) paintFallbacks.add(t.fallbackSource); else paintSources.add(source);
      if (t.overzoom > 0) cov.upscaled++; else cov.exact++;
      if (t.refined) cov.refined++;
      // Integer shared edges in the north-up backing buffer. Do not alpha-blend neighboring tiles twice.
      const overlap = vp.rotated && alpha === 1 ? 0.45 : 0;
      ctx.drawImage(t.img, t.sx, t.sy, t.sw, t.sh, x, y, right - x + overlap, bottom - y + overlap);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.restore();
    return cov;
  };
  // OFF means OFF in 2D as well: no forced topo raster when both layers are off.
  // Sparse rural areas still get real DEM relief + contours + rivers/trails/NA roads/landmarks.
  const autoTopo = false;
  void isSparseRoadArea; void roadOverlay;
  let realReliefTiles = 0;
  const paintLocalRelief = () => {
    if (!p.showContours || aod || span >= 1.2) return;
    ctx.save();
    ctx.clip(land, 'evenodd');
    realReliefTiles = paintTerrainRelief(ctx, vp, ['DAY', 'TOPO_ALPINE', 'HIGH_CONTRAST', 'SYGIC_VIBRANT'].includes(p.mapTheme));
    ctx.restore();
  };
  const topoDrawSource: ImagerySource = (!p.topoSource || p.topoSource === 'USGS_3DEP' || p.topoSource === 'USGS_RELIEF') && autoTopo ? countryAt(p.centerLat, p.centerLon) === 'US' ? 'USGS_TOPO' : 'USGS_RELIEF' : p.topoSource ?? 'USGS_RELIEF';
  const aerialDrawSource: ImagerySource = typeof navigator !== 'undefined' && navigator.onLine === false ? 'USGS_IMAGERY' : 'ESRI_SAT';
  if ((L.satellite || L.topo || autoTopo) && !aod) {
    ctx.fillStyle = pal.land;
    ctx.fill(land, 'evenodd');
    if (navigator.onLine === false) paintLocalRelief();
    let satDrawn = 0;
    if (L.satellite) {
      // Esri is a live-view layer; offline rendering uses only explicitly saved USGS aerial tiles.
      // Keep the painted source and the attribution in agreement.
      primeGoldenAerial(p.centerLat, p.centerLon, p.isSeries6LowRam);
      const satCov = paintTiles(aerialDrawSource, 1, 'source-over');
      satDrawn = satCov.exact + satCov.upscaled;
    }
    if (L.topo || autoTopo) {
      if (L.satellite && satDrawn > 0) {
        paintTiles(
          topoDrawSource,
          topoDrawSource === 'USGS_RELIEF' ? 0.62 : topoDrawSource === 'USGS_3DEP' ? 0.52 : 0.54,
          'multiply'
        );
      } else {
        paintTiles(topoDrawSource, 1, 'source-over');
      }
    }
    if (L.topo && p.showContours && span < 1.2) paintLocalRelief();
    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.lineWidth = 0.8;
    ctx.stroke(land);
    const attributedSource = L.satellite ? aerialDrawSource : topoDrawSource;
    drawImageryAttribution(ctx, w, h, attributedSource, imageryCoverage, paintFallbacks, paintSources.has(attributedSource));
  } else {
    if (!aod) {
      ctx.strokeStyle = pal.shelf;
      ctx.lineWidth = span > 30 ? 5 : 9;
      ctx.lineJoin = 'round';
      ctx.stroke(land);
    }
    ctx.fillStyle = pal.land;
    ctx.fill(land, 'evenodd');
    ctx.strokeStyle = pal.coast;
    ctx.lineWidth = aod ? 1 : 0.8;
    ctx.stroke(land);
  }
  if (!L.satellite && !L.topo && !autoTopo) paintLocalRelief();
  if (L.weather && !aod) {
    // ~1 km radar: one zoom coarser than the basemap and a tile budget that always fits the radar pool twice.
    paintTiles('WEATHER_RADAR', 0.55, 'source-over', { budget: p.isSeries6LowRam ? RADAR_VIEW_TILE_BUDGET.compact : RADAR_VIEW_TILE_BUDGET.standard, zoomBias: -1 });
  }

  // 3. Graticule
  if (!aod) {
    const step = span > 50 ? 30 : span > 15 ? 10 : span > 4 ? 5 : span > 1 ? 1 : span > 0.25 ? 0.25 : 0.05;
    ctx.strokeStyle = pal.graticule;
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    const lat0 = Math.max(-80, Math.floor((vp.centerLat - span * 1.5) / step) * step);
    const lat1 = Math.min(80, vp.centerLat + span * 1.5);
    for (let la = lat0; la <= lat1; la += step) {
      proj(la, vp.minLon);
      ctx.moveTo(out[0], out[1]);
      proj(la, vp.maxLon);
      ctx.lineTo(out[0], out[1]);
    }
    for (let lo = Math.floor(vp.minLon / step) * step; lo <= vp.maxLon; lo += step) {
      proj(lat0, lo);
      ctx.moveTo(out[0], out[1]);
      proj(lat1, lo);
      ctx.lineTo(out[0], out[1]);
    }
    ctx.stroke();
  }

  // 4. Parks & protected areas
  if (L.parks && span < 30) {
    const parks = new Path2D();
    addLayerToPath(parks, vp, getGeoLayer('parks'), true, 0.8);
    ADVOSM_PROTECTED_ZONES.forEach((z) => {
      z.bounds.forEach(([la, lo], i) => {
        proj(la, lo);
        if (i === 0) parks.moveTo(out[0], out[1]);
        else parks.lineTo(out[0], out[1]);
      });
      parks.closePath();
    });
    ctx.fillStyle = pal.park;
    ctx.fill(parks);
    ctx.save();
    ctx.setLineDash([3, 2]);
    ctx.strokeStyle = pal.parkEdge;
    ctx.lineWidth = 0.9;
    ctx.stroke(parks);
    ctx.restore();
  }

  // 5. Real DEM contours only (HGT or loaded Terrarium). Missing tiles draw nothing.
  const contourPack = p.mapPacks.some((m) => m.enabled && m.hasContours);
  if (p.showContours && contourPack && span < (p.navMode === 'AUTO' ? 1.2 : p.navMode === 'TOPO' ? 6 : 3.2)) {
    ctx.save();
    ctx.clip(land, 'evenodd');
    const lowDetail = aod || p.powerMode === 'ULTRATRAC' || p.isSeries6LowRam;
    const tileSpan = span > 1.5 ? 0.8 : span > 0.35 ? 0.2 : 0.06;
    const latMin = vp.centerLat - span;
    const latMax = vp.centerLat + span;
    let tiles = 0;
    const maxTiles = lowDetail ? 9 : 16;
    for (let ty = Math.floor(latMin / tileSpan); ty <= Math.floor(latMax / tileSpan) && tiles < maxTiles; ty++) {
      for (let tx = Math.floor(vp.minLon / tileSpan); tx <= Math.floor(vp.maxLon / tileSpan) && tiles < maxTiles; tx++) {
        tiles++;
        const verts = p.tilePool.getOrBuildTile(tx, ty, tileSpan, lowDetail).contourVertices;
        for (const major of [0, 1]) {
          ctx.beginPath();
          ctx.strokeStyle = major ? pal.contourMajor : pal.contourMinor;
          ctx.lineWidth = major ? 1.1 : 0.6;
          for (let i = 0; i < verts.length; i += 6) {
            if ((verts[i + 4] === 1 ? 1 : 0) !== major) continue;
            proj(verts[i], verts[i + 1]);
            ctx.moveTo(out[0], out[1]);
            proj(verts[i + 2], verts[i + 3]);
            ctx.lineTo(out[0], out[1]);
          }
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  // 6. Water: lakes + rivers
  if (L.water) {
    if (span < 70) {
      const lakes = new Path2D();
      addLayerToPath(lakes, vp, getGeoLayer('lakes'), true, 0.8);
      ctx.fillStyle = pal.lake;
      ctx.fill(lakes, 'evenodd');
      ctx.strokeStyle = pal.lakeEdge;
      ctx.lineWidth = 0.7;
      ctx.stroke(lakes);
    }
    if (span < 40) {
      const rivers = new Path2D();
      addLayerToPath(rivers, vp, getGeoLayer('rivers'), false, 1);
      ctx.strokeStyle = pal.river;
      ctx.lineWidth = span < 3 ? 1.6 : span < 12 ? 1.1 : 0.7;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke(rivers);
    }
  }

  // 7. Administrative boundaries
  if (L.states && span < 45) {
    const st = new Path2D();
    addLayerToPath(st, vp, getGeoLayer('states'), false, 1);
    ctx.save();
    ctx.setLineDash(span < 6 ? [5, 3] : [3, 2]);
    ctx.strokeStyle = pal.state;
    ctx.lineWidth = span < 6 ? 1.1 : 0.8;
    ctx.stroke(st);
    ctx.restore();
  }
  if (L.borders) {
    const bd = new Path2D();
    addLayerToPath(bd, vp, getGeoLayer('borders'), false, 1);
    if (!aod) {
      ctx.strokeStyle = pal.borderCasing;
      ctx.lineWidth = 3;
      ctx.stroke(bd);
    }
    ctx.save();
    ctx.setLineDash([6, 2, 1.5, 2]);
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1.3;
    ctx.stroke(bd);
    ctx.restore();
  }

  // 8a. Continental AdvOSM road / trail network (batched Path2D buckets for 60fps on Series 6)
  if (span < 1.2) {
    ensureCitySectorsForBbox(invMercY(vp.maxMy), vp.minLon, invMercY(vp.minMy), vp.maxLon);
  }
  const allSectors = getAllAdvOsmSectors();
  const visibleSectors = span < 1.2
    ? allSectors.filter((s) => {
        const [sMinLat, sMinLon, sMaxLat, sMaxLon] = s.bbox;
        return !(
          sMaxLon < vp.minLon ||
          sMinLon > vp.maxLon ||
          mercY(sMaxLat) < vp.minMy ||
          mercY(sMinLat) > vp.maxMy
        );
      })
    : [];

  if (L.roads && span < 45 && (span >= 0.45 || visibleSectors.length === 0 || visibleSectors.every((s) => s.isOta))) {
    const nodeMap = NODE_MAP_CONST;
    const showTat = p.mapPacks.some((m) => m.enabled && m.hasTransTrailOverlay);
    const widthScale = span < 2 ? 1.35 : span < 8 ? 1 : 0.7;
    const pTat = new Path2D();
    const pCasA = new Path2D();
    const pCasB = new Path2D();
    const pFillA = new Path2D();
    const pFillB = new Path2D();
    const pFerry = new Path2D();
    const pUnpaved = new Path2D();
    const pTrack = new Path2D();
    const pTrail = new Path2D();
    let hasTat = false, hasCasA = false, hasCasB = false, hasFillA = false, hasFillB = false, hasFerry = false, hasUnp = false, hasTrk = false, hasTrl = false;

    const appendGeom = (target: Path2D, geom: NonNullable<ReturnType<typeof getCorridorGeometry>>) => {
      if (geom.pointCount >= 2) {
        const ll = geom.latLon;
        const mys = geom.mercYs;
        const step = span > 18 ? Math.max(1, Math.floor(geom.pointCount / 16)) : span > 6 ? Math.max(1, Math.floor(geom.pointCount / 36)) : 1;
        for (let k = 0; k < geom.pointCount; k += step) {
          projMy(ll[k * 2 + 1], mys[k]);
          if (k === 0) target.moveTo(out[0], out[1]);
          else target.lineTo(out[0], out[1]);
        }
        const last = geom.pointCount - 1;
        projMy(ll[last * 2 + 1], mys[last]);
        target.lineTo(out[0], out[1]);
      }
    };

    for (const e of ADVOSM_EDGES) {
      const u = nodeMap.get(e.from);
      const v = nodeMap.get(e.to);
      if (!u || !v) continue;
      const paved = e.roadClass === 'A' || e.roadClass === 'B' || e.roadClass === 'C' || e.roadClass === 'D' || e.roadClass === 'E';
      if (span > 20 && !paved) continue;
      // Live detailed navigation replaces the coarse corridor overlay (orange line) in the main UI; the magenta route is authoritative.
      if (!aod && p.route && p.route.pointCount > 1 && p.route.kind !== 'DIRECT' && !e.isFerry && !e.isTransAmericaTrail) continue;
      const bounds = CORRIDOR_BOUNDS[e.id];
      if (bounds && (bounds[3] < vp.minLon || bounds[1] > vp.maxLon || mercY(bounds[2]) < vp.minMy || mercY(bounds[0]) > vp.maxMy)) continue;
      const geom = getCorridorGeometry(e.id);
      // A missing geometry is not permission to draw a fake hub-to-hub road.
      if (!geom) continue;
      if (!e.isFerry && !geom.isRealRoad) continue;
      if (e.isFerry) {
        appendGeom(pFerry, geom);
        hasFerry = true;
        continue;
      }
      if (e.isTransAmericaTrail && showTat && !aod) {
        appendGeom(pTat, geom);
        hasTat = true;
      }
      if (paved) {
        if (e.roadClass === 'A') {
          if (!aod) { appendGeom(pCasA, geom); hasCasA = true; }
          appendGeom(pFillA, geom);
          hasFillA = true;
        } else {
          if (!aod) { appendGeom(pCasB, geom); hasCasB = true; }
          appendGeom(pFillB, geom);
          hasFillB = true;
        }
      } else if (e.roadClass === '1') {
        appendGeom(pUnpaved, geom);
        hasUnp = true;
      } else if (e.roadClass === '2' || e.roadClass === '3') {
        appendGeom(pTrack, geom);
        hasTrk = true;
      } else {
        appendGeom(pTrail, geom);
        hasTrl = true;
      }
    }

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (hasTat) { ctx.strokeStyle = pal.tat; ctx.lineWidth = 5 * widthScale; ctx.stroke(pTat); }
    if (hasCasB) { ctx.strokeStyle = pal.primary[0]; ctx.lineWidth = 2.8 * widthScale; ctx.stroke(pCasB); }
    if (hasCasA) { ctx.strokeStyle = pal.motorway[0]; ctx.lineWidth = 3.6 * widthScale; ctx.stroke(pCasA); }
    if (hasFillB) { ctx.strokeStyle = pal.primary[1]; ctx.lineWidth = 1.6 * widthScale; ctx.stroke(pFillB); }
    if (hasFillA) { ctx.strokeStyle = pal.motorway[1]; ctx.lineWidth = 2.2 * widthScale; ctx.stroke(pFillA); }
    if (hasFerry) { ctx.setLineDash([4, 4]); ctx.strokeStyle = aod ? 'rgba(0,180,216,0.45)' : 'rgba(56,189,248,0.65)'; ctx.lineWidth = 1.2 * widthScale; ctx.stroke(pFerry); }
    if (hasUnp) { ctx.setLineDash([5, 3]); ctx.strokeStyle = pal.unpaved; ctx.lineWidth = 1.6 * widthScale; ctx.stroke(pUnpaved); }
    if (hasTrk) { ctx.setLineDash([3, 3]); ctx.strokeStyle = pal.track; ctx.lineWidth = 1.4 * widthScale; ctx.stroke(pTrack); }
    if (hasTrl) { ctx.setLineDash([1.5, 2.5]); ctx.strokeStyle = pal.trail; ctx.lineWidth = 1.3 * widthScale; ctx.stroke(pTrail); }
    ctx.restore();
  }

  // 8b. HIGH-DETAIL ADVOSM STREET, TRACK, WATERWAY & BUILDING SECTORS
  for (const sec of visibleSectors) {
    // Local creeks & canals
    if (L.water && sec.waterways.length > 0) {
      ctx.beginPath();
      for (const ww of sec.waterways) {
        for (let i = 0; i < ww.ptCount; i++) {
          const v = ww.startVert + i;
          projMy(sec.waterLatLon[v * 2 + 1], sec.waterMercY[v]);
          if (i === 0) ctx.moveTo(out[0], out[1]);
          else ctx.lineTo(out[0], out[1]);
        }
      }
      ctx.strokeStyle = pal.river;
      ctx.lineWidth = span < 0.06 ? 2.4 : 1.4;
      ctx.stroke();
    }

    // AdvOSM road legend: each class has its own colour, casing, width and dash pattern
    if (L.roads) {
      const ws = span < 0.015 ? 1.6 : span < 0.04 ? 1.25 : span < 0.12 ? 1.0 : 0.8;
      const order = ['A', 'B', 'C', 'D', 'E', '4', '1', '2', '3', '5'];
      const wanted = (c: string): boolean => {
        if (c === '5') return span <= 0.6;
        if (c === 'E' || c === '3') return span <= 0.22;
        if (c === '4') return span <= 0.055;
        return true;
      };
      const pathFor = (cls: string) => {
        ctx.beginPath();
        for (const r of sec.roads) {
          if (r.cls !== cls) continue;
          if (r.maxLon < vp.minLon || r.minLon > vp.maxLon) continue;
          for (let i = 0; i < r.ptCount; i++) {
            const v = r.startVert + i;
            projMy(sec.roadLatLon[v * 2 + 1], sec.roadMercY[v]);
            if (i === 0) ctx.moveTo(out[0], out[1]);
            else ctx.lineTo(out[0], out[1]);
          }
        }
      };
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (!aod) {
        for (const c of order) {
          if (!wanted(c) || c === '5') continue;
          const st = roadStyleFor(c, p.mapTheme, ws);
          if (!st.casing) continue;
          pathFor(c);
          ctx.setLineDash([]);
          ctx.strokeStyle = st.casing;
          ctx.lineWidth = st.width + 1.6;
          ctx.stroke();
        }
      }
      for (const c of order) {
        if (!wanted(c)) continue;
        const st = roadStyleFor(c, p.mapTheme, ws);
        pathFor(c);
        ctx.setLineDash(c === '5' ? [3, 3] : st.dash ?? []);
        ctx.lineCap = c === '5' ? 'butt' : 'round';
        ctx.strokeStyle = st.fill;
        ctx.lineWidth = c === '5' ? (span < 0.04 ? 1.35 : 1.0) : st.width;
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
  }

  // Saved road-graph & detailed pack tiles (deduplicated) painted as real OSM ways.
  if (L.roads && roadOverlay?.lines.length && span < 0.4) {
    const buckets = new Map<string, Path2D>();
    for (const line of roadOverlay.lines) {
      if (line.bbox[2] < vp.minLon || line.bbox[0] > vp.maxLon || mercY(line.bbox[3]) < vp.minMy || mercY(line.bbox[1]) > vp.maxMy) continue;
      const cls = line.cls;
      const path = buckets.get(cls) ?? new Path2D();
      const points = line.points;
      for (let i = 0; i < points.length; i += 2) {
        proj(points[i], points[i + 1]);
        if (i === 0) path.moveTo(out[0], out[1]);
        else path.lineTo(out[0], out[1]);
      }
      buckets.set(cls, path);
    }
    ctx.save();
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const [cls, path] of buckets) {
      const style = roadStyleFor(cls as AdvOsmRoadClass, p.mapTheme, span < 0.05 ? 1.2 : 0.8);
      if (!aod && style.casing && cls !== '5') { ctx.setLineDash([]); ctx.strokeStyle = style.casing; ctx.lineWidth = style.width + 1.4; ctx.stroke(path); }
      ctx.setLineDash(cls === '5' ? [3, 3] : style.dash ?? []);
      ctx.lineCap = cls === '5' ? 'butt' : 'round';
      ctx.strokeStyle = style.fill;
      ctx.lineWidth = cls === '5' ? (span < 0.04 ? 1.35 : 1.0) : style.width;
      ctx.stroke(path);
    }
    ctx.restore();
  }

  // Unified 2D Building Footprints & Structures (merges scenePacks + sector buildings, deduplicated by OSM ID & footprint)
  // Renders across every metro/neighborhood zoom level (up to span <= 0.65) with 2.5D shadow/extrusion offset.
  const isLightMap = p.mapTheme === 'DAY' || p.mapTheme === 'SYGIC_VIBRANT' || p.mapTheme === 'TOPO_ALPINE' || p.mapTheme === 'HIGH_CONTRAST';
  if (L.buildings && !aod && span <= 0.65 && (visibleSectors.length > 0 || (roadOverlay?.buildings?.length ?? 0) > 0 || extraStructures.length > 0)) {
    const isDay = isLightMap;
    const satOn = L.satellite;
    const seenFootprints = new Set<string>();
    const bShadow = new Path2D();
    const bSolid = new Path2D();
    const bOutline = new Path2D();
    let hasSolid = false;
    let hasOutline = false;
    const shadowOff = span < 0.03 ? 2.2 : span < 0.14 ? 1.4 : 0.8;

    const addBuilding2d = (
      points: ArrayLike<number>,
      startVert: number,
      ptCount: number,
      heightM: number,
      heightSource: 'height' | 'levels' | 'estimate' | 'type_default' | 'unknown' | undefined,
      osmId?: number
    ) => {
      if (ptCount < 3) return;
      proj(points[startVert * 2], points[startVert * 2 + 1]);
      if (out[0] < -40 || out[0] > w + 40 || out[1] < -40 || out[1] > h + 40) return;
      const idKey = osmId ? `osm:${osmId}` : '';
      const geoKey = footprintKey(points, startVert, ptCount);
      if ((idKey && seenFootprints.has(idKey)) || seenFootprints.has(geoKey)) return;
      if (idKey) seenFootprints.add(idKey);
      seenFootprints.add(geoKey);

      const solidHeight = satOn ? buildingDisplayHeight(heightM, heightSource, true) : 1;
      if (solidHeight > 0) {
        hasSolid = true;
        for (let i = 0; i < ptCount; i++) {
          const v = startVert + i;
          proj(points[v * 2], points[v * 2 + 1]);
          if (i === 0) {
            bShadow.moveTo(out[0] + shadowOff, out[1] + shadowOff);
            bSolid.moveTo(out[0], out[1]);
          } else {
            bShadow.lineTo(out[0] + shadowOff, out[1] + shadowOff);
            bSolid.lineTo(out[0], out[1]);
          }
        }
        bShadow.closePath();
        bSolid.closePath();
      } else {
        hasOutline = true;
        for (let i = 0; i < ptCount; i++) {
          const v = startVert + i;
          proj(points[v * 2], points[v * 2 + 1]);
          if (i === 0) bOutline.moveTo(out[0], out[1]);
          else bOutline.lineTo(out[0], out[1]);
        }
        bOutline.closePath();
      }
    };

    for (const fp of [...(roadOverlay?.buildings ?? []), ...extraStructures]) {
      const box = fp.bbox;
      if (box[2] < vp.minLon || box[0] > vp.maxLon || mercY(box[3]) < vp.minMy || mercY(box[1]) > vp.maxMy) continue;
      addBuilding2d(fp.points, 0, fp.points.length / 2, fp.heightM, fp.heightSource, fp.id);
    }
    for (const sec of visibleSectors) {
      for (const b of sec.buildings) {
        addBuilding2d(sec.bldgLatLon, b.startVert, b.ptCount, b.heightM, b.heightSource, b.osmId);
      }
    }

    if (hasSolid) {
      ctx.fillStyle = satOn ? 'rgba(0,0,0,0.32)' : isDay ? 'rgba(100,116,139,0.28)' : 'rgba(0,0,0,0.5)';
      ctx.fill(bShadow);
      ctx.fillStyle = satOn
        ? 'rgba(30,41,59,0.52)'
        : isDay ? '#e5dec9' : p.mapTheme === 'NVG_RED' ? '#360c0c' : '#28364a';
      ctx.fill(bSolid);
      ctx.strokeStyle = satOn ? 'rgba(248,250,252,0.68)' : isDay ? '#b8ae96' : p.mapTheme === 'NVG_RED' ? '#7f1d1d' : '#3e526e';
      ctx.lineWidth = 0.75;
      ctx.stroke(bSolid);
    }
    if (hasOutline) {
      ctx.fillStyle = 'rgba(203,213,225,0.08)';
      ctx.fill(bOutline);
      ctx.strokeStyle = isDay ? 'rgba(15,23,42,0.48)' : 'rgba(248,250,252,0.52)';
      ctx.lineWidth = 0.85;
      ctx.stroke(bOutline);
    }
  }

  // 9. Imported GPX tracks
  for (const pack of p.mapPacks) {
    if (!pack.enabled || !pack.customTrackPoints || pack.customTrackPoints.length < 6) continue;
    const pts = pack.customTrackPoints;
    ctx.beginPath();
    for (let i = 0; i < pts.length; i += 3) {
      proj(pts[i], pts[i + 1]);
      if (i === 0) ctx.moveTo(out[0], out[1]);
      else ctx.lineTo(out[0], out[1]);
    }
    ctx.strokeStyle = aod ? pal.route[1] : '#0ea5e9';
    ctx.lineWidth = 2.2;
    ctx.stroke();
  }

  // ------------------------------------------------------------------
  // 10. Labels & POIs (priority order, collision-free)
  // ------------------------------------------------------------------
  const placer = new LabelPlacer();
  const hits: HitItem[] = [];
  const hasLS = 'letterSpacing' in ctx;
  const onScreen = (x: number, y: number, pad = 0) => x > -pad && x < w + pad && y > -pad && y < h + pad;

  const drawText = (text: string, x: number, y: number, font: string, fill: string, align: CanvasTextAlign, spacing = 0, haloW = 2.6): boolean => {
    const scaledFont =
      typeScale() !== 1
        ? font.replace(/(\d+(?:\.\d+)?)px/, (_, n) => `${Math.round(Number(n) * typeScale() * 10) / 10}px`)
        : font;
    ctx.font = scaledFont;
    if (hasLS) (ctx as unknown as { letterSpacing: string }).letterSpacing = `${spacing}px`;
    const tw = ctx.measureText(text).width + (hasLS ? 0 : spacing * text.length);
    const fs = parseFloat(scaledFont.split('px')[0].split(' ').pop() || '9');
    const x0 = align === 'center' ? x - tw / 2 : align === 'right' ? x - tw : x;
    if (!placer.fits(x0 - 2, y - fs, x0 + tw + 2, y + 3)) return false;
    if (x0 + tw < 0 || x0 > w || y < 0 || y - fs > h) return false;
    placer.add(x0 - 2, y - fs, x0 + tw + 2, y + 3);
    ctx.textAlign = align;
    ctx.lineJoin = 'round';
    if (haloW > 0) {
      ctx.strokeStyle = pal.halo;
      ctx.lineWidth = haloW;
      ctx.strokeText(text, x, y);
    }
    ctx.fillStyle = fill;
    ctx.fillText(text, x, y);
    return true;
  };

  const labelsOn = L.labels;
  const placeLabels = (list: MapLabel[], font: string, color: string, spacing: number, test: (l: MapLabel) => boolean, short = false) => {
    for (const l of list) {
      if (!test(l)) continue;
      projMy(l.lon, l.my);
      if (!onScreen(out[0], out[1], 40)) continue;
      drawText(short && l.short ? l.short : l.text, out[0], out[1], font, color, 'center', spacing);
    }
  };

  if (labelsOn) {
    if (span >= 40) {
      placeLabels(CONTINENT_LABELS, `700 11px ${CANVAS_FONT_FAMILY}`, pal.continentLabel, 2.5, () => true);
    }
    // Water bodies (italic)
    placeLabels(
      WATER_LABELS,
      `italic 600 9px ${CANVAS_FONT_FAMILY}`,
      pal.waterLabel,
      0.6,
      (l) => span <= l.minSpan && !(l.rank === 0 && span < 5) && !(l.rank === 1 && span < 1.2)
    );
    if (span >= 5) {
      placeLabels(COUNTRY_MAP_LABELS, `700 9px ${CANVAS_FONT_FAMILY}`, pal.countryLabel, 1.2, (l) => span <= l.minSpan);
    }
    if (L.states && span <= 32 && span >= 0.9) {
      placeLabels(
        STATE_MAP_LABELS,
        span > 13 ? `700 8px ${CANVAS_FONT_FAMILY}` : `600 9px ${CANVAS_FONT_FAMILY}`,
        pal.stateLabel,
        span > 13 ? 0.5 : 1.6,
        () => true,
        span > 13
      );
    }
  }

  // POIs with icons
  if (L.pois) {
    const pois = getPoiIndex();
    let drawnCount = 0;
    const maxPois = p.isSeries6LowRam ? 45 : 70;
    for (const poi of pois) {
      if (drawnCount >= maxPois) break;
      if (poi.kind === 'hazard') continue;
      if (span > poi.minSpan) continue;
      projMy(poi.lon, poi.my);
      const x = out[0];
      const y = out[1];
      if (!onScreen(x, y, 4)) continue;
      const isCity = poi.kind === 'city' || poi.kind === 'capital';
      const big = isCity && poi.priority < 3.9;
      const r = poi.kind === 'capital' ? 3.2 : big ? 3 : 2.3;
      // Icon footprint must be free
      if (!placer.fits(x - r - 1, y - r - 1, x + r + 1, y + r + 1)) continue;
      placer.add(x - r - 1, y - r - 1, x + r + 1, y + r + 1);
      drawPoiIcon(ctx, poi, x, y, r, pal, aod);
      hits.push({ x, y, poi });
      drawnCount++;
      if (!labelsOn) continue;
      const font = isCity
        ? big
          ? `700 10px ${CANVAS_FONT_FAMILY}`
          : `600 9px ${CANVAS_FONT_FAMILY}`
        : poi.kind === 'park'
          ? `italic 600 8.5px ${CANVAS_FONT_FAMILY}`
          : `600 8px ${CANVAS_FONT_FAMILY}`;
      const color = isCity ? pal.label : poi.kind === 'park' ? pal.park2 : poi.kind === 'airport' ? pal.airport : pal.peak;
      const text = poi.kind === 'peak' && span < 3 && poi.ele ? `${poi.name} ${poi.ele}m` : poi.name;
      // Try right, then left, then above
      if (!drawText(text, x + r + 3, y + 3, font, color, 'left')) {
        if (!drawText(text, x - r - 3, y + 3, font, color, 'right')) {
          drawText(text, x, y - r - 3, font, color, 'center');
        }
      }
    }
  }

  if (labelsOn && L.water) {
    placeLabels(LAKE_MAP_LABELS, `italic 600 8.5px ${CANVAS_FONT_FAMILY}`, pal.waterLabel, 0.3, (l) => span <= l.minSpan);
  }

  // Signed road refs from OSM packs or the Natural Earth signed network, independent of HD sectors.
  if (L.roads && labelsOn && !aod && span < 0.4 && roadOverlay) {
    const seen = new Set<string>();
    for (const line of roadOverlay.lines) {
      if (seen.size >= (p.isSeries6LowRam ? 5 : 9)) break;
      if (!line.ref || !['A', 'B', 'C'].includes(line.cls) || seen.has(line.ref)) continue;
      const mid = (line.points.length >> 2) * 2;
      proj(line.points[mid], line.points[mid + 1]);
      const x = out[0], y = out[1];
      if (!onScreen(x, y, -9)) continue;
      ctx.font = `800 7.5px ${CANVAS_FONT_FAMILY}`;
      const width = Math.min(60, ctx.measureText(line.ref).width + 8);
      if (!placer.fits(x - width / 2 - 2, y - 7, x + width / 2 + 2, y + 7)) continue;
      placer.add(x - width / 2 - 2, y - 7, x + width / 2 + 2, y + 7);
      drawRouteRef(ctx, line.ref, x, y, width); seen.add(line.ref);
    }
  }

  // Street names, Highway Shields & Surface Warnings inside visible AdvOSM HD Sectors
  if (visibleSectors.length > 0 && !aod) {
    for (const sec of visibleSectors) {
      let shieldCount = 0;
      let streetLabelCount = 0;
      for (const r of sec.roads) {
        const midV = r.startVert + (r.ptCount >> 1);
        projMy(sec.roadLatLon[midV * 2 + 1], sec.roadMercY[midV]);
        const rx = out[0];
        const ry = out[1];
        if (!onScreen(rx, ry, -8)) continue;

        // Road-level AdvOSM surface hazard badge (S2-S5, G2-G5, N2-N4, Ford, Weir)
        if (p.showSurfaceWarnings && r.warn && span <= 0.35) {
          ctx.font = `800 7px ${CANVAS_FONT_FAMILY}`;
          const tw = ctx.measureText(r.warn).width + 6;
          if (placer.fits(rx - tw / 2, ry - 6, rx + tw / 2, ry + 6)) {
            placer.add(rx - tw / 2, ry - 6, rx + tw / 2, ry + 6);
            const sev = r.warn === 'S5' || r.warn === 'S4';
            ctx.fillStyle = sev ? '#dc2626' : r.warn === 'Ford' || r.warn === 'Weir' ? '#0284c7' : '#d97706';
            ctx.beginPath();
            ctx.roundRect(rx - tw / 2, ry - 5.5, tw, 11, 2.5);
            ctx.fill();
            ctx.fillStyle = '#ffffff';
            ctx.textAlign = 'center';
            ctx.fillText(r.warn, rx, ry + 2.5);
          }
        }

        // Highway route shields (I-70, US-6, CO-67, I-45, US-101, I-280)
        if (labelsOn && r.ref && shieldCount < 10 && span <= 0.45) {
          ctx.font = `800 7.5px ${CANVAS_FONT_FAMILY}`;
          const badge = routeRefLayout(ctx, r.ref);
          const tw = badge.width, hh = badge.height / 2;
          if (placer.fits(rx - tw / 2 - 2, ry - hh - 2, rx + tw / 2 + 2, ry + hh + 2)) {
            placer.add(rx - tw / 2 - 2, ry - hh - 2, rx + tw / 2 + 2, ry + hh + 2);
            drawRouteRef(ctx, r.ref, rx, ry, tw);
            shieldCount++;
          }
        } else if (labelsOn && r.name && streetLabelCount < 16 && span <= 0.08 && r.ptCount >= 2) {
          if (drawText(r.name, rx, ry + 2, `600 8px ${CANVAS_FONT_FAMILY}`, pal.label, 'center', 0, 2.4)) {
            streetLabelCount++;
          }
        }
      }
    }
    ctx.textAlign = 'start';
  } else if (span >= 1.2 && span <= 26 && !aod && labelsOn) {
    // At regional zoom, mark loaded HD/OTA street sectors with subtle emerald rings
    for (const sec of allSectors) {
      proj(sec.cLat, sec.cLon);
      if (!onScreen(out[0], out[1], 10)) continue;
      ctx.beginPath();
      ctx.arc(out[0], out[1], 5.5, 0, Math.PI * 2);
      ctx.strokeStyle = sec.isOta ? '#22d3ee' : '#10b981';
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }
  }

  // AdvOSM backcountry junctions (tier 0/1) as amber diamonds
  if (L.roads && span < 7) {
    for (const n of ADVOSM_NODES) {
      if (n.tier === 2 && !n.isGateway) continue;
      proj(n.lat, n.lon);
      const x = out[0];
      const y = out[1];
      if (!onScreen(x, y, 4)) continue;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = n.isGateway ? '#f59e0b' : '#d97706';
      ctx.strokeStyle = pal.halo;
      ctx.lineWidth = 1.2;
      ctx.fillRect(-2.6, -2.6, 5.2, 5.2);
      ctx.strokeRect(-2.6, -2.6, 5.2, 5.2);
      ctx.restore();
      if (labelsOn && span < 3) drawText(n.name.split('/')[0].trim(), x + 5, y + 3, `600 8px ${CANVAS_FONT_FAMILY}`, pal.label, 'left');
    }
  }

  // AdvOSM hazard badges
  if (p.showSurfaceWarnings && !aod && span <= 9) {
    for (const hz of ADVOSM_SURFACE_POIS) {
      proj(hz.lat, hz.lon);
      const x = out[0];
      const y = out[1];
      if (!onScreen(x, y, 10)) continue;
      const sev = hz.code === 'S5' || hz.code === 'S4';
      const water = hz.code === 'Ford' || hz.code === 'Weir';
      const tag = hz.code.length > 4 ? hz.code.slice(0, 4).toUpperCase() : hz.code;
      ctx.font = `800 7.5px ${CANVAS_FONT_FAMILY}`;
      if (hasLS) (ctx as unknown as { letterSpacing: string }).letterSpacing = '0px';
      const tw = ctx.measureText(tag).width + 7;
      ctx.fillStyle = sev ? '#dc2626' : water ? '#0284c7' : '#d97706';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(x - tw / 2, y - 13, tw, 11, 3);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.fillText(tag, x, y - 5);
      const poi = getPoiIndex().find((q) => q.id === hz.id);
      if (poi) hits.push({ x, y: y - 7, poi });
    }
  }
  if (hasLS) (ctx as unknown as { letterSpacing: string }).letterSpacing = '0px';
  if (realReliefTiles > 0) {
    ctx.fillStyle = 'rgba(3,7,14,0.82)';
    ctx.fillRect(4, h - 16, Math.min(w - 8, 205), 13);
    ctx.fillStyle = '#e9d9ac';
    ctx.font = `700 7.5px ${CANVAS_FONT_FAMILY}`;
    ctx.fillText(TERRAIN_ATTRIBUTION, 8, h - 7);
  }
  ctx.textAlign = 'start';
  return hits;
}

function drawPoiIcon(ctx: CanvasRenderingContext2D, poi: PoiRecord, x: number, y: number, r: number, pal: Palette, aod: boolean): void {
  ctx.save();
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = pal.halo;
  switch (poi.kind) {
    case 'capital':
      ctx.beginPath();
      ctx.arc(x, y, r + 0.8, 0, Math.PI * 2);
      ctx.fillStyle = pal.halo;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.strokeStyle = pal.cityDot;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, r * 0.45, 0, Math.PI * 2);
      ctx.fillStyle = aod ? pal.cityDot : '#dc2626';
      ctx.fill();
      break;
    case 'city':
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = pal.cityDot;
      ctx.fill();
      ctx.stroke();
      break;
    case 'peak':
    case 'pass':
      ctx.beginPath();
      ctx.moveTo(x, y - r - 1);
      ctx.lineTo(x + r + 0.5, y + r * 0.8);
      ctx.lineTo(x - r - 0.5, y + r * 0.8);
      ctx.closePath();
      ctx.fillStyle = pal.peak;
      ctx.fill();
      ctx.stroke();
      break;
    case 'park':
      ctx.beginPath();
      ctx.roundRect(x - r - 0.5, y - r - 0.5, (r + 0.5) * 2, (r + 0.5) * 2, 1.5);
      ctx.fillStyle = pal.park2;
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x, y - r + 0.6);
      ctx.lineTo(x + r - 0.8, y + r - 1);
      ctx.lineTo(x - r + 0.8, y + r - 1);
      ctx.closePath();
      ctx.fillStyle = aod ? '#000' : '#ffffff';
      ctx.fill();
      break;
    case 'airport':
      ctx.beginPath();
      ctx.arc(x, y, r + 0.6, 0, Math.PI * 2);
      ctx.fillStyle = pal.airport;
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = aod ? '#000' : '#ffffff';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, y - r + 0.4);
      ctx.lineTo(x, y + r - 0.4);
      ctx.moveTo(x - r + 0.6, y);
      ctx.lineTo(x + r - 0.6, y);
      ctx.stroke();
      break;
    case 'fuel':
      ctx.beginPath();
      ctx.roundRect(x - 3.6, y - 3.6, 7.2, 7.2, 1.8);
      ctx.fillStyle = aod ? pal.cityDot : '#0284c7';
      ctx.fill();
      ctx.stroke();
      break;
    case 'emergency':
      ctx.beginPath();
      ctx.arc(x, y, 4.2, 0, Math.PI * 2);
      ctx.fillStyle = aod ? pal.cityDot : '#dc2626';
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x - 2.2, y);
      ctx.lineTo(x + 2.2, y);
      ctx.moveTo(x, y - 2.2);
      ctx.lineTo(x, y + 2.2);
      ctx.stroke();
      break;
    case 'food':
      ctx.beginPath();
      ctx.arc(x, y, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = aod ? pal.cityDot : '#f97316';
      ctx.fill();
      ctx.stroke();
      break;
    case 'service':
    case 'parking':
      ctx.beginPath();
      ctx.roundRect(x - 3.2, y - 3.2, 6.4, 6.4, 1.5);
      ctx.fillStyle = aod ? pal.cityDot : poi.kind === 'parking' ? '#2563eb' : '#6366f1';
      ctx.fill();
      ctx.stroke();
      break;
    case 'viewpoint':
    case 'trailhead':
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = aod ? pal.cityDot : '#10b981';
      ctx.fillRect(-3, -3, 6, 6);
      ctx.strokeRect(-3, -3, 6, 6);
      ctx.restore();
      break;
    case 'landmark':
      ctx.beginPath();
      ctx.arc(x, y, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = aod ? pal.cityDot : '#eab308';
      ctx.fill();
      ctx.stroke();
      break;
    default:
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = pal.label;
      ctx.fill();
  }
  ctx.restore();
}

// ===========================================================================
// Dynamic renderer
// ===========================================================================
export function renderDynamic(ctx: CanvasRenderingContext2D, vp: Viewport, pal: Palette, p: AdvOsmCanvasProps, aod: boolean, roadOverlay: RoadOverlay | null = null): void {
  const out = [0, 0];
  const proj = (lat: number, lon: number) => {
    const dx = (lon - vp.centerLon) * vp.k;
    const dy = (vp.cMy - mercY(lat)) * vp.k;
    out[0] = vp.rotated ? vp.cx + dx * vp.cosR + dy * vp.sinR : vp.cx + dx;
    out[1] = vp.rotated ? vp.cy - dx * vp.sinR + dy * vp.cosR : vp.cy + dy;
    return out;
  };

  // Breadcrumbs (break segment on coordinate jumps > 0.004° so sector switches never draw cross-map lines)
  if (p.breadcrumbs.length > 1) {
    ctx.save();
    ctx.beginPath();
    let prevLat = NaN;
    let prevLon = NaN;
    p.breadcrumbs.forEach((la, lo, i) => {
      proj(la, lo);
      if (i === 0 || Math.abs(la - prevLat) > 0.004 || Math.abs(lo - prevLon) > 0.004) {
        ctx.moveTo(out[0], out[1]);
      } else {
        ctx.lineTo(out[0], out[1]);
      }
      prevLat = la;
      prevLon = lo;
    });
    ctx.setLineDash([2, 3]);
    ctx.strokeStyle = pal.crumb;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();
  }

  // Route: traveled portion greyed, remaining in route colour with casing
  const route = p.route;
  if (route && route.pointCount > 1) {
    const poly = route.polyline;
    const done = new Path2D();
    const todo = new Path2D();
    let splitDone = false;
    for (let i = 0; i < route.pointCount; i++) {
      const cum = poly[i * 4 + 3];
      proj(poly[i * 4], poly[i * 4 + 1]);
      const x = out[0];
      const y = out[1];
      if (cum <= p.routeProgressKm) {
        if (i === 0) done.moveTo(x, y);
        else done.lineTo(x, y);
      } else {
        if (!splitDone) {
          splitDone = true;
          if (i > 0) {
            proj(poly[(i - 1) * 4], poly[(i - 1) * 4 + 1]);
            done.lineTo(out[0], out[1]);
            todo.moveTo(out[0], out[1]);
          } else {
            todo.moveTo(x, y);
          }
          todo.lineTo(x, y);
        } else {
          todo.lineTo(x, y);
        }
      }
    }
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = pal.routeDone;
    ctx.lineWidth = 3;
    ctx.stroke(done);
    if (route.kind === 'DIRECT') ctx.setLineDash([7, 4]);
    if (!aod) {
      ctx.strokeStyle = pal.route[0];
      ctx.lineWidth = 6;
      ctx.stroke(todo);
    }
    ctx.strokeStyle = pal.route[1];
    ctx.lineWidth = aod ? 2 : 3.6;
    ctx.stroke(todo);
    ctx.restore();

    // Session 9: road shields along the remaining route, ~210 px apart, from the route's own maneuvers
    // (offline-safe: no overlay or network data needed).
    if (!aod && route.maneuvers.length > 0) {
      ctx.save();
      const tr = ctx.getTransform(), cw = ctx.canvas.width / (tr.a || 1), ch = ctx.canvas.height / (tr.d || 1);
      ctx.font = '800 9px system-ui, sans-serif';
      let acc = 150, px = NaN, py = NaN, placed = 0;
      for (let i = 0; i < route.pointCount && placed < 6; i++) {
        const cum = poly[i * 4 + 3];
        if (cum <= p.routeProgressKm) continue;
        proj(poly[i * 4], poly[i * 4 + 1]);
        const x = out[0], y = out[1];
        if (Number.isFinite(px)) acc += Math.hypot(x - px, y - py);
        px = x; py = y;
        if (acc < 210 || !(x > 22 && y > 22 && x < cw - 22 && y < ch - 22)) continue;
        const label = routeRoadLabelAt(route, cum);
        if (!label) continue;
        const text = label.length > 18 ? label.slice(0, 17) + '…' : label;
        drawRouteRef(ctx, text, x, y, routeRefLayout(ctx, text).width);
        acc = 0; placed++;
      }
      ctx.restore();
    }

    // Planned Fuel, EV Charging & Rest Stop Pins along route
    if (route.plannedStops && !aod) {
      for (const st of route.plannedStops) {
        proj(st.lat, st.lon);
        const sx = out[0];
        const sy = out[1];
        if (sx < -16 || sx > vp.w + 16 || sy < -16 || sy > vp.h + 16) continue;
        ctx.save();
        ctx.beginPath();
        ctx.arc(sx, sy, 5.8, 0, Math.PI * 2);
        ctx.fillStyle = st.kind === 'EV_CHARGE' ? '#0ea5e9' : st.kind === 'FUEL' ? '#f97316' : '#8b5cf6';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.font = `800 7px ${CANVAS_FONT_FAMILY}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(st.kind === 'EV_CHARGE' ? '⚡' : st.kind === 'FUEL' ? 'F' : 'R', sx, sy + 0.4);
        ctx.restore();
      }
    }

    // Destination flag
    const last = route.pointCount - 1;
    proj(poly[last * 4], poly[last * 4 + 1]);
    ctx.save();
    ctx.translate(out[0], out[1]);
    ctx.fillStyle = pal.route[1];
    ctx.strokeStyle = aod ? '#000' : '#fff';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -13);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, -13);
    ctx.lineTo(9, -10);
    ctx.lineTo(0, -7);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // Live Free Traffic & Weather Road Hazards
  if (p.layers.traffic && !aod && p.trafficIncidents?.length) {
    for (const inc of p.trafficIncidents.slice(0, 60)) {
      proj(inc.lat, inc.lon);
      const ix = out[0];
      const iy = out[1];
      if (ix < -14 || ix > vp.w + 14 || iy < -14 || iy > vp.h + 14) continue;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(ix, iy - 6.5);
      ctx.lineTo(ix + 6, iy + 4.5);
      ctx.lineTo(ix - 6, iy + 4.5);
      ctx.closePath();
      ctx.fillStyle = inc.severity === 'HIGH' ? '#ef4444' : '#f59e0b';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();
    }
  }

  const viewSouth = invMercY(vp.minMy);
  const viewNorth = invMercY(vp.maxMy);

  // US Census TIGER/Line streets (public domain) for the built top-100 metro counties: the "every street" layer.
  // Only the 0.02° cells in view are touched; class-styled; capped per frame so a dense downtown stays smooth.
  if (p.layers.roads !== false && p.zoomDegSpan <= 0.16) {
    const counties = tigerCountiesIntersecting(viewSouth, vp.minLon, viewNorth, vp.maxLon);
    const maxRoads = p.isSeries6LowRam ? 2500 : 7000;
    const styles: Array<[string, number]> = aod
      ? [['rgba(16,185,129,0.9)', 1.6], ['rgba(16,185,129,0.75)', 1.2], ['rgba(16,185,129,0.45)', 0.8], ['rgba(16,185,129,0.6)', 1], ['rgba(16,185,129,0.3)', 0.6], ['rgba(16,185,129,0.3)', 0.6], ['rgba(16,185,129,0.25)', 0.5], ['rgba(16,185,129,0.25)', 0.5]]
      : [['rgba(251,191,36,0.95)', 2.4], ['rgba(253,224,71,0.9)', 1.8], ['rgba(255,255,255,0.78)', 1.1], ['rgba(251,191,36,0.8)', 1.2], ['rgba(226,232,240,0.45)', 0.7], ['rgba(180,160,120,0.6)', 0.8], ['rgba(134,239,172,0.5)', 0.6], ['rgba(148,163,184,0.4)', 0.6]];
    for (const entry of counties) {
      const county = tigerCountySync(entry);
      if (!county) continue;
      const { stamp, value } = tigerStamp(county);
      let drawn = 0;
      const buckets: number[][] = [[], [], [], [], [], [], [], []];
      forEachTigerRoadInBox(county, viewSouth, vp.minLon, viewNorth, vp.maxLon, (r) => {
        if (drawn >= maxRoads) return;
        if (p.zoomDegSpan > 0.06 && county.cls[r] >= 2 && county.cls[r] !== 3) return; // zoomed out: arterials + ramps only
        buckets[county.cls[r]].push(r); drawn++;
      }, stamp, value);
      ctx.save();
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      for (let c = 7; c >= 0; c--) {
        if (!buckets[c].length) continue;
        ctx.beginPath();
        for (const r of buckets[c]) {
          const a = county.partStart[r], b = county.partStart[r + 1];
          proj(county.coords[a * 2] / 1e6, county.coords[a * 2 + 1] / 1e6);
          ctx.moveTo(out[0], out[1]);
          for (let i = a + 1; i < b; i++) { proj(county.coords[i * 2] / 1e6, county.coords[i * 2 + 1] / 1e6); ctx.lineTo(out[0], out[1]); }
        }
        ctx.strokeStyle = styles[c][0]; ctx.lineWidth = styles[c][1]; ctx.stroke();
      }
      // Offline street names from TIGER/Line county chunks (deduplicated, collision-checked).
      if (p.layers.labels !== false && !aod && p.zoomDegSpan <= 0.055) {
        const usedNames = new Set<string>();
        const boxes: Array<[number, number, number, number]> = [];
        const maxLabels = p.isSeries6LowRam ? 8 : 16;
        ctx.font = `700 ${p.zoomDegSpan <= 0.015 ? 9.5 : 8.5}px ${CANVAS_FONT_FAMILY}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const c of [0, 1, 2]) {
          for (const r of buckets[c]) {
            if (boxes.length >= maxLabels) break;
            const raw = county.strings[county.nameIdx[r]];
            if (!raw || raw.length < 3 || usedNames.has(raw)) continue;
            const a = county.partStart[r], b = county.partStart[r + 1];
            if (b - a < 2) continue;
            const mid = (a + b) >> 1;
            proj(county.coords[mid * 2] / 1e6, county.coords[mid * 2 + 1] / 1e6);
            const sx = out[0], sy = out[1];
            if (sx < 24 || sx > vp.w - 24 || sy < 24 || sy > vp.h - 24) continue;
            const label = raw.length > 22 ? raw.slice(0, 21) + '…' : raw;
            const hw = ctx.measureText(label).width * 0.5 + 5, hh = 7;
            if (boxes.some(([x0, y0, x1, y1]) => sx - hw < x1 && sx + hw > x0 && sy - hh < y1 && sy + hh > y0)) continue;
            usedNames.add(raw);
            boxes.push([sx - hw - 4, sy - hh - 3, sx + hw + 4, sy + hh + 3]);
            ctx.lineWidth = 3;
            const dayMap = p.mapTheme === 'DAY' || p.mapTheme === 'HIGH_CONTRAST';
            ctx.strokeStyle = dayMap ? 'rgba(255,255,255,0.92)' : 'rgba(10,14,18,0.88)';
            ctx.strokeText(label, sx, sy);
            ctx.fillStyle = c === 0 ? '#fbbf24' : c === 1 ? '#fde68a' : dayMap ? '#0f172a' : '#f1f5f9';
            ctx.fillText(label, sx, sy);
          }
        }
      }
      ctx.restore();
    }
  }

  // Road signage, signals & emergency turnarounds (offline Overpass store) — all views
  if (p.layers.signage && p.zoomDegSpan <= 0.4) {
    const visibleRaw = [];
    for (const group of [roadOverlay?.signs, p.signagePoints]) {
      for (const sg of group ?? []) {
        if (sg.lat < viewSouth - 0.008 || sg.lat > viewNorth + 0.008 || sg.lon < vp.minLon - 0.008 || sg.lon > vp.maxLon + 0.008) continue;
        visibleRaw.push(sg);
      }
    }
    // 1 canonical sign per crossroad (never 4 stop signs or 4 lights at one intersection)
    const deduped = dedupeRoadSigns(visibleRaw);
    const maxDraw = aod || p.isSeries6LowRam ? 22 : 42;
    const scale = p.zoomDegSpan > 0.09 ? 0.72 : p.zoomDegSpan > 0.03 ? 0.85 : 0.96;
    const boxes: Array<[number, number, number, number]> = [];
    let drawn = 0;
    for (const sg of deduped) {
      if (drawn >= maxDraw) break;
      proj(sg.lat, sg.lon);
      const sx = out[0], sy = out[1];
      const [hw, hh] = getSignHalfSize(sg, scale);
      if (sx - hw < 2 || sx + hw > vp.w - 2 || sy - hh < 2 || sy + hh > vp.h - 2) continue;
      const x0 = sx - hw - 2, y0 = sy - hh - 2, x1 = sx + hw + 2, y1 = sy + hh + 2;
      let hit = false;
      for (let i = 0; i < boxes.length; i++) {
        const b = boxes[i];
        if (x0 < b[2] && x1 > b[0] && y0 < b[3] && y1 > b[1]) { hit = true; break; }
      }
      if (hit) continue;
      boxes.push([x0, y0, x1, y1]);
      drawRoadSign(ctx, sg, sx, sy, aod, scale);
      drawn++;
    }
  }

  // Emergency U-turn medians: always drawn when signage is on, at any zoom ≤ 0.4° span. They bypass the sign
  // de-duplication and the 42-sign cap, so an opening is never hidden by a nearby traffic signal.
  if (p.layers.signage && p.zoomDegSpan <= 0.4) {
    let shownU = 0;
    for (const sg of p.signagePoints ?? []) {
      if (shownU >= 60) break;
      if (sg.kind !== 'EMERGENCY_TURNAROUND' && sg.kind !== 'EMERGENCY_BAY') continue;
      if (sg.lat < viewSouth || sg.lat > viewNorth || sg.lon < vp.minLon || sg.lon > vp.maxLon) continue;
      proj(sg.lat, sg.lon);
      const ux = out[0], uy = out[1];
      if (ux < -20 || ux > vp.w + 20 || uy < -20 || uy > vp.h + 20) continue;
      ctx.save();
      ctx.beginPath();
      ctx.arc(ux, uy, 8.5, 0, Math.PI * 2);
      ctx.fillStyle = '#f59e0b';
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = '#111827';
      ctx.stroke();
      ctx.fillStyle = '#111827';
      ctx.font = '900 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('U', ux, uy + 0.5);
      if (sg.ref) {
        ctx.font = '700 9px system-ui, sans-serif';
        ctx.fillStyle = 'rgba(17,24,39,0.9)';
        ctx.fillRect(ux - 40, uy - 26, 80, 12);
        ctx.fillStyle = '#fde68a';
        ctx.fillText(sg.ref.slice(0, 22), ux, uy - 20);
      }
      ctx.restore();
      shownU++;
    }
  }
  // Community hazards (opt-in relay) + mapped road cameras — drawn under Hazards layer
  // Community hazards stay visible in AOD (phosphor styling) — a fresh hazard overrides the low-refresh look.
  if (p.layers.traffic && p.communityAlerts?.length) {
    for (const ca of p.communityAlerts.slice(0, 80)) {
      if (ca.lat < viewSouth - 0.01 || ca.lat > viewNorth + 0.01 || ca.lon < vp.minLon - 0.01 || ca.lon > vp.maxLon + 0.01) continue;
      proj(ca.lat, ca.lon);
      const ax = out[0];
      const ay = out[1];
      if (ax < -12 || ax > vp.w + 12 || ay < -12 || ay > vp.h + 12) continue;
      ctx.save();
      ctx.beginPath();
      ctx.arc(ax, ay, 4.6, 0, Math.PI * 2);
      ctx.fillStyle = aod ? 'rgba(240,171,252,0.98)' : ca.severity === 'HIGH' ? '#e879f9' : '#f472b6';
      ctx.fill();
      ctx.strokeStyle = aod ? '#000' : '#ffffff';
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.fillStyle = '#1e1030';
      ctx.font = '900 6.4px ' + CANVAS_FONT_FAMILY;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('!', ax, ay + 0.3);
      ctx.restore();
    }
  }
  // Forward weather & road surface condition badges along route/heading (when Weather layer ON)
  if (p.layers.weather && !aod && weatherProfileFresh(p.weatherProfile) && navigator.onLine) {
    for (const cp of p.weatherProfile.checkpoints) {
      if (cp.risk !== 'High' && cp.risk !== 'Medium' && !cp.storm) continue;
      proj(cp.lat, cp.lon);
      const wx = out[0];
      const wy = out[1];
      if (wx < -20 || wx > vp.w + 20 || wy < -20 || wy > vp.h + 20) continue;
      const color = cp.risk === 'High' ? '#fb7185' : '#fcd34d';
      ctx.save();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.roundRect(wx - 22, wy - 8, 44, 15, 4);
      ctx.fill();
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.fillStyle = '#0f172a';
      ctx.font = '800 6.5px ' + CANVAS_FONT_FAMILY;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const txt = cp.storm ? 'WX AHEAD' : `${cp.risk.toUpperCase()} WET`;
      ctx.fillText(txt, wx, wy - 0.3);
      ctx.restore();
    }
  }

  if (p.layers.traffic && !aod) {
    for (const cam of (p.roadCameras ?? []).slice(0, 200)) {
      if (cam.lat < viewSouth - 0.01 || cam.lat > viewNorth + 0.01 || cam.lon < vp.minLon - 0.01 || cam.lon > vp.maxLon + 0.01) continue;
      proj(cam.lat, cam.lon);
      const cx = out[0];
      const cy = out[1];
      if (cx < -12 || cx > vp.w + 12 || cy < -12 || cy > vp.h + 12) continue;
      ctx.save();
      ctx.fillStyle = '#22d3ee';
      ctx.beginPath();
      ctx.rect(cx - 3.4, cy - 2.2, 6.8, 4.4);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(cx + 3.4, cy - 1.6);
      ctx.lineTo(cx + 6, cy - 3);
      ctx.lineTo(cx + 6, cy + 3);
      ctx.lineTo(cx + 3.4, cy + 1.6);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.arc(cx - 0.6, cy, 1.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    for (const ca of (p.communityAlerts ?? []).slice(0, 80)) {
      if (ca.lat < viewSouth - 0.01 || ca.lat > viewNorth + 0.01 || ca.lon < vp.minLon - 0.01 || ca.lon > vp.maxLon + 0.01) continue;
      proj(ca.lat, ca.lon);
      const ax = out[0];
      const ay = out[1];
      if (ax < -12 || ax > vp.w + 12 || ay < -12 || ay > vp.h + 12) continue;
      ctx.save();
      ctx.beginPath();
      ctx.arc(ax, ay, 4.6, 0, Math.PI * 2);
      ctx.fillStyle = ca.severity === 'HIGH' ? '#e879f9' : '#f472b6';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.fillStyle = '#1e1030';
      ctx.font = '900 6.4px ' + CANVAS_FONT_FAMILY;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('!', ax, ay + 0.3);
      ctx.restore();
    }
  }

  // Trekking waypoint chain
  if (p.trekWaypoints.length > 0 && (p.navMode === 'TREK' || p.zoomDegSpan < 2)) {
    const sorted = [...p.trekWaypoints].sort((a, b) => a.order - b.order);
    ctx.save();
    ctx.beginPath();
    sorted.forEach((wp, i) => {
      proj(wp.lat, wp.lon);
      if (i === 0) ctx.moveTo(out[0], out[1]);
      else ctx.lineTo(out[0], out[1]);
    });
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = aod ? pal.route[1] : '#f59e0b';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.restore();
    const nextId = sorted.find((w) => !w.checked)?.id;
    for (const wp of sorted) {
      proj(wp.lat, wp.lon);
      const x = out[0];
      const y = out[1];
      if (x < -20 || x > vp.w + 20 || y < -20 || y > vp.h + 20) continue;
      const isNext = wp.id === nextId;
      ctx.beginPath();
      ctx.arc(x, y, isNext ? 6.5 : 5, 0, Math.PI * 2);
      ctx.fillStyle = wp.checked ? '#10b981' : isNext ? '#f59e0b' : '#334155';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#fff';
      ctx.stroke();
      ctx.font = `800 8px ${CANVAS_FONT_FAMILY}`;
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.fillText(wp.checked ? '✓' : String(wp.order), x, y + 2.8);
      if (!aod && p.zoomDegSpan < 0.4) {
        ctx.textAlign = 'left';
        ctx.font = `700 8.5px ${CANVAS_FONT_FAMILY}`;
        ctx.strokeStyle = pal.halo;
        ctx.lineWidth = 2.6;
        ctx.strokeText(wp.name, x + 8, y + 3);
        ctx.fillStyle = wp.checked ? '#059669' : '#b45309';
        if (p.mapTheme !== 'DAY') ctx.fillStyle = wp.checked ? '#6ee7b7' : '#fde68a';
        ctx.fillText(wp.name, x + 8, y + 3);
      }
    }
    ctx.textAlign = 'start';
  }

  // Sygic-style 3D Landmarks indicator stars (2D view)
  if (p.layers.buildings && p.zoomDegSpan < 1.2 && !aod) {
    for (const m of getAllModels3D()) {
      proj(m.lat, m.lon);
      if (out[0] < -16 || out[0] > vp.w + 16 || out[1] < -16 || out[1] > vp.h + 16) continue;
      ctx.beginPath();
      ctx.arc(out[0], out[1], 5.5, 0, Math.PI * 2);
      ctx.fillStyle = m.color;
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.font = `800 7.5px ${CANVAS_FONT_FAMILY}`;
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.fillText('★', out[0], out[1] + 2.5);
      ctx.textAlign = 'start';
    }
  }

  // Saved Location Pins
  if (p.savedPins && p.savedPins.length > 0) {
    for (const pin of p.savedPins) {
      proj(pin.lat, pin.lon);
      if (out[0] < -16 || out[0] > vp.w + 16 || out[1] < -16 || out[1] > vp.h + 16) continue;
      ctx.beginPath();
      ctx.arc(out[0], out[1], 5.5, 0, Math.PI * 2);
      ctx.fillStyle = aod ? '#00e676' : '#06b6d4';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  if (!aod && p.nearbyPois?.length) {
    const used: [number,number][] = [];
    for (const poi of p.nearbyPois.slice(0,14)) {
      proj(poi.lat,poi.lon);
      if (out[0]<10 || out[0]>vp.w-10 || out[1]<25 || out[1]>vp.h-5 || used.some(([x,y])=>Math.abs(x-out[0])<18&&Math.abs(y-out[1])<23)) continue;
      used.push([out[0],out[1]]); drawNearbyMarker(ctx,poi.kind,out[0],out[1],1,poi.glyph);
    }
  }

  // Highlighted POI (selected)
  if (p.highlightPoi) {
    proj(p.highlightPoi.lat, p.highlightPoi.lon);
    ctx.beginPath();
    ctx.arc(out[0], out[1], 9, 0, Math.PI * 2);
    ctx.strokeStyle = aod ? pal.route[1] : '#f43f5e';
    ctx.lineWidth = 2.2;
    ctx.stroke();
  }

  // User: accuracy circle, heading cone, chevron
  if (p.positionSource !== 'NONE') {
    proj(p.userLat, p.userLon);
    const ux = out[0];
    const uy = out[1];
    const accPx = Math.max(0, Math.min(vp.w * 0.45, (p.accuracyM / 111_320) * (vp.k / Math.cos((p.userLat * Math.PI) / 180))));
    const col = p.positionSource === 'GPS' ? pal.gpsBlue : pal.drAmber;
    if (accPx > 6) {
      ctx.beginPath();
      ctx.arc(ux, uy, accPx, 0, Math.PI * 2);
      if (!aod) {
        ctx.fillStyle = p.positionSource === 'GPS' ? 'rgba(29,140,248,0.13)' : 'rgba(245,158,11,0.14)';
        ctx.fill();
      }
      ctx.save();
      if (p.positionSource === 'DR') ctx.setLineDash([3, 3]);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.restore();
    }
    const screenHeading = ((p.headingDeg - p.rotationDeg) * Math.PI) / 180;
    if (!aod) {
      ctx.save();
      ctx.translate(ux, uy);
      ctx.rotate(screenHeading);
      const cone = ctx.createRadialGradient(0, 0, 2, 0, 0, 34);
      cone.addColorStop(0, p.positionSource === 'GPS' ? 'rgba(29,140,248,0.45)' : 'rgba(245,158,11,0.45)');
      cone.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = cone;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, 34, -Math.PI / 2 - 0.42, -Math.PI / 2 + 0.42);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    const spec2d = p.vehicleSpec ?? getVehicleSilhouette('chevron');
    const sun2d =
      !aod && p.weatherVisual && p.weatherVisual.kind === 'CLEAR_DAY'
        ? computeSunShadowOffset(
            computeDisplaySunPosition(p.userLat, p.userLon, p.weatherVisual.source === 'USER_OVERRIDE'),
            p.headingDeg,
          )
        : null;
    const nowMs = performance.now();
    if (last2dHeadingDeg !== null && nowMs > last2dHeadingAt) {
      const dtS = Math.max(0.016, Math.min(0.5, (nowMs - last2dHeadingAt) / 1000));
      const dHdg = ((p.headingDeg - last2dHeadingDeg + 540) % 360) - 180;
      const inst = Math.max(-55, Math.min(55, (dHdg / dtS) * 0.35));
      smooth2dTurnRate += (inst - smooth2dTurnRate) * (1 - Math.exp(-dtS * 6));
    }
    last2dHeadingDeg = p.headingDeg;
    last2dHeadingAt = nowMs;
    const grade2d = sampleVehicleRoadGradePct(p.userLat, p.userLon, p.headingDeg, p.route, p.routeProgressKm);
    const spd2d = p.kinematicsRef?.current?.speedMps ?? 0;
    const arc2d = p.route && p.route.pointCount >= 2 && p.route.kind !== 'DIRECT'
      ? sampleRouteExact(p.route, p.routeProgressKm, spd2d).arcDiameterM
      : Infinity;
    drawVehicleSprite(ctx, spec2d, ux, uy, {
      scale: spec2d.body === 'CHEVRON' ? 0.85 : 0.92,
      viewMode: 'MAP_2D',
      rotationRad: screenHeading,
      turnRateDegPerSec: smooth2dTurnRate,
      arcDiameterM: arc2d,
      indicator: computeVehicleIndicator({ route: p.route, routeProgressKm: p.routeProgressKm, signagePoints: p.signagePoints }).side,
      gradePct: grade2d,
      braking: (p.brakeIntensity ?? 0) > 0.08,
      brakeIntensity: p.brakeIntensity ?? 0,
      isNight: p.weatherVisual && p.weatherVisual.kind !== 'OFF' ? !p.weatherVisual.isDay : p.mapTheme === 'NIGHT',
      aod,
      speedMps: p.kinematicsRef?.current?.speedMps ?? 0,
      sunShadow: sun2d,
    });
  }

  // TOP 3 Tallest points in the current visible 2D map / horizon (▲1, ▲2, ▲3 in all 2D modes)
  if (p.layers.labels !== false && !p.minimalChrome) {
    const units2d = p.units === 'metric' ? 'metric' : 'imperial';
    const day2d = p.mapTheme === 'DAY' || p.mapTheme === 'HIGH_CONTRAST';
    const top3_2d = findTop3HorizonPeaks2D(viewSouth, vp.minLon, viewNorth, vp.maxLon, vp.centerLat, vp.centerLon, vp.w, vp.h, (la, lo) => {
      proj(la, lo);
      return [out[0], out[1]];
    });
    if (top3_2d.length > 0) {
      ground3dStats.tallestHorizon2D = formatTop3PeaksSummary(top3_2d, units2d);
      drawTop3HorizonBadges(ctx, vp.w - 44, vp.h, top3_2d, units2d, day2d, aod);
    } else {
      ground3dStats.tallestHorizon2D = '';
    }
  }

  // Local FX never use future route weather or nearby pixels. No effect while inspecting a remote map.
  if (!aod && p.layers.weather) {
    const wx = p.weatherVisual;
    const local = wx?.location && Math.hypot(p.userLat - wx.location.lat, (p.userLon - wx.location.lon) * Math.cos(p.userLat * Math.PI / 180)) <= 0.02
      && Math.hypot(vp.centerLat - p.userLat, vp.centerLon - p.userLon) <= 0.025;
    const rc = sampleImageryRgbaAt('WEATHER_RADAR', p.userLat, p.userLon, isNexradConus(p.userLat, p.userLon) ? [8,7,6] : [7,6,5]);
    ctx.save();
    drawPrecipitationFx(ctx, vp.w, vp.h, (performance.now() * 0.001) % 60, local ? wx : null, rc ? severityFromRadarRgba(rc[0], rc[1], rc[2], rc[3]) : 0, p.isSeries6LowRam, 0);
    ctx.restore();
  }

  if (p.tapToAddWaypointMode) {
    ctx.save();
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(vp.cx - 12, vp.cy);
    ctx.lineTo(vp.cx + 12, vp.cy);
    ctx.moveTo(vp.cx, vp.cy - 12);
    ctx.lineTo(vp.cx, vp.cy + 12);
    ctx.stroke();
    ctx.restore();
  }
}
