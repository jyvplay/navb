import { HorizonChip } from './HorizonChip';
import { nextWeatherNotices } from '../engine/routeWeather';
import { weatherEncounter } from './RouteWeatherReadout';
import { weatherProfileFresh, KM_PER_MILE } from '../engine/weatherRisk';
import { setAutoDownloadPosition, setAutoDownloadRoute } from '../engine/autoDownload';
import { routeOfflineGeofabrik, routeSavedCorridor } from '../engine/geofabrikGraph';
import { OFFLINE_CORRIDORS } from '../data/offlineCorridors';
import { routeDestination, type DestinationOrbit } from '../engine/destinationOrbit';
import { ambientNearbyPlaces, liveNearbyPlaces, localNearbyPlaces, nearbyResults, type NearbyCategory } from '../engine/nearbyPlaces';
import { fetchRouteSignage } from '../engine/signage';
import { corridorStations, rewindDemoKm, routePointAt } from '../engine/routeCorridor';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Battery,
  Box,
  Check,
  Compass,
  Crosshair,
  Footprints,
  Maximize2,
  Minimize2,
  Minus,
  Navigation2,
  Play,
  Plus,
  Route as RouteIcon,
  Settings2,
  Zap,
  CloudRain, CloudOff,
} from 'lucide-react';
import { ADVOSM_NODES, DEFAULT_OFFLINE_MAP_PACKS, DEFAULT_TREK_WAYPOINTS } from '../data/advosmContinentalData';
import {
  BUILTIN_DEMO_SCENARIOS,
  DEFAULT_JJ_LAB_ROUTING,
  ensureCitySectorsForBbox,
  findSectorContaining,
  hasMappedSectorAt,
  getAdvOsmSectorBytes,
} from '../engine/advosmSectorEngine';
import {
  computeUpAheadAlerts,
  DEFAULT_AVOID_OPTIONS,
  destinationPoint,
  getGraphByteFootprint,
  haversineKm,
  initialBearingDeg,
} from '../engine/continentalRouter';
import { naGraphStats, releaseNaGraph } from '../engine/naRoadGraph';
import { computeCruiseSupport, DEFAULT_VEHICLE, planRouteStops } from '../engine/cruiseSupport';
import {
  fetchFreeLiveTraffic,
  fetchLiveRoadCameras,
  restoreCachedCameras,
  restoreCachedTraffic,
} from '../engine/liveFeeds';
import { getDecodedGeoBytes } from '../engine/geoLayers';
import { inspectGarminImgFile, loadOfflineRecord, parseGpxFile, PersistedOfflineBundle, saveOfflineRecord } from '../engine/imgGpxParser';
import { applyLandmarkCheckInFix, InertialPdrSensor, propagateDeadReckoning } from '../engine/inertialPdr';
import {
  BreadcrumbTrail,
  buildCoordinateRoute,
  buildDirectRoute,
  buildTracBackRoute,
  computeEcoGlideAdvisory,
  computeNavProgress,
  fuzzySnapOnRoute,
  GuidanceAnnouncer,
  snapToRoute,
} from '../engine/liveNavigator';
import { getModel3DBytes, restoreCustomModels3D } from '../engine/model3dStore';
import {
  buildLiveOsmBboxUrl,
  deleteSavedOtaSector,
  downloadWirelessMapFromUrl,
  loadOtaSyncConfig,
  restoreSavedOtaSectors,
  saveOtaSyncConfig,
} from '../engine/otaMapSync';
import {
  acquireWatchWakeLock,
  get3dRefreshHz,
  getPowerSpecs,
  isAodPowerMode,
  isUltraTracMode,
  LruTopoTilePool,
  sampleOfflineElevationMeters,
  readDisplayFpsCap,
  writeDisplayFpsCap,
  type DisplayFpsCap,
} from '../engine/powerGovernor';
import { getRoadPackCacheBytes, inRoadBox, ROAD_PACKS } from '../engine/bundledRoadPacks';
import { getCityChunkCacheBytes } from '../engine/cityStore';
import { DEFAULT_GAS_SETTINGS, fetchGasReference, type GasPriceSettings, type GasReferencePrice } from '../engine/gasPrices';
import { getBuildingSceneCacheBytes } from '../engine/buildingScenes';
import { getGround3dWebGLBytes } from '../engine/ground3dWebGL';
import {
  loadCachedMedianCrossovers,
  mergeMedianCrossovers,
  scanRouteAheadForMedianCrossovers,
  syncMedianCrossoversWithServer,
  type MedianCrossoverRecord,
} from '../engine/medianCrossoverParser';
import { UturnChip } from './UturnChip';
import { AltitudeTrendTracker, DEFAULT_TREND_WINDOW_MI, readTrendWindowMi, writeTrendWindowMi } from '../engine/altitudeTrend';
import { rasterUpscalerStats } from '../engine/rasterRefinement';
import { getTerrainMemoryBytes, prefetchTerrainArea } from '../engine/terrainTiles';
import { loadLocalRoadRoute } from '../engine/roadNetwork';
import { guidanceLabel, isGuidableRoute } from '../engine/routingSupport';
import { checkGeometryIntegrity } from '../engine/routeIntegrity';
import { normalizeTerrainRelief, TERRAIN_RELIEF_KEY, TERRAIN_VERTICAL_EXAGGERATION } from '../engine/terrainPreferences';
import { HydroplaneSign } from './HydroplaneSign';
import { hydroSeverity } from '../engine/hazardSign';
import { useLiveLocation } from '../hooks/useLiveLocation';
import {
  ActionButtonBinding,
  ComputedRoute,
  CruiseDisplayMode,
  DemoScenario,
  GpsStatus,
  JcvSettings,
  JjLabConfig,
  LiveFix,
  LiveKinematics,
  MapLayerKey,
  MapTheme,
  NavMode,
  OfflineMapPack,
  OtaSyncState,
  PoiRecord,
  PowerMode,
  RamBatteryTelemetry,
  RoadCamera,
  RouteAvoidOptions,
  RouteObjective,
  RouteProfile,
  SavedLocationPin,
  SemiGpsState,
  AlertRelaySettings,
  CommunityAlert,
  SignagePoint,
  StrideCalibration,
  TextScale,
  TrafficIncident,
  TrekWaypoint,
  TripStatsSnapshot,
  CommunityHazardKind,
  UiAppearance,
  VehicleFuelConfig,
  ViewOrientationMode,
  WatchHardwareProfile,
} from '../types/navigation';
import { fmtDist, fmtDuration, Units } from '../utils/format';
import { addHgtTile, persistDemFile, restoreDemFiles } from '../engine/dem';
import { fetchSignageOverpass, loadCachedSignage, countIncidentsAhead, clearSignage, fetchOpenDataPoliceCrashes } from '../engine/signage';
import {
  DEFAULT_ALERT_RELAY_SETTINGS,
  clearCommunityAlerts,
  flushPendingAlerts,
  getPendingOutboxCount,
  loadCachedCommunityAlerts,
  pollCommunityAlerts,
  publishCommunityAlert,
  voteCommunityAlert,
} from '../engine/communityAlerts';
import { preloadGeocoderCache } from '../engine/geocoder';
import { preloadCachedOsmRoutes } from '../engine/onlineRoadRouter';
import { enrichRouteElevation, prefetchRouteDemTiles, routeDemCoverage, type RouteDemCoverage } from '../engine/elevationProfile';
import { IDLE_PREPARATION, isPreparing, loadRoutingPreferences, prepareRoadRoute } from '../engine/prepareRoadRoute';
import type { RoutePreparationState, RoutingPreferences } from '../engine/prepareRoadRoute';
import { enqueueForwardRouteCorridor } from '../engine/regionDownloader';
import {
  fetchForwardRouteWeather,
  fetchLiveWeatherVisual,
  readWeatherVisualMode,
  refreshRadarFramePath,
  radarFrameTimeAt,
  resolveActiveWeatherVisual,
  writeWeatherVisualMode,
  type ActiveWeatherVisual,
  type WeatherVisualMode,
} from '../engine/weatherRoadModel';
import {
  computeVehicleTelemetry,
  getVehicleSilhouette,
  readSelectedVehicleId,
  writeSelectedVehicleId,
} from '../data/vehicleSilhouettes';
import {
  getMemoryBudgetBytes,
  readMemoryBudgetProfile,
  setMemoryBudgetProfile,
  type MemoryBudgetProfile,
} from '../engine/memoryGovernor';
import { getTigerCacheBytes } from '../engine/tigerStreets';
import { AlertRelaySheet } from './AlertRelaySheet';
import { getDisplayedWeatherSeverityLevel, getRadarOverlayStatus, RADAR_SEVERITY_SCALE } from '../engine/weatherFx';
import { LabNavHud, readInsideLineScope, windowKmForScope } from './LabNavHud';
import { WristHud } from './WristHud';
import { ground3dStats } from '../engine/ground3d';
import { computeUpcomingCornerAdvisory } from '../engine/watchTelemetryLab';
import { conservativeCornerInputs } from '../engine/skidpadEvidence';
import { useVehicleEnvelope } from './VehicleEnvelopeSetup';
import { GlideEvidenceTracker, type GlideEvidenceSnapshot } from '../engine/glideEvidence';
import { computeInsideLanePotential, INSIDE_SCOPE_EVENT, type InsideLineScope } from '../engine/insideLanePotential';
import { countCachedTiles, getImageryMemoryBytes, prefetchTilesAround, clearTileCache, getTileCacheStats, planRegionPack, downloadRegionPack, type RegionPackPlan } from '../engine/imageryCache';
import { ForwardPrefetchStatus, WeatherRouteProfile } from '../types/navigation';
import { applyTypography, DEFAULT_TYPOGRAPHY, fontCssFor, TypographyPrefs, uiZoomFor } from '../engine/theme';

interface DisplayPrefs {
  mapTheme: MapTheme;
  uiAppearance: UiAppearance;
  typography: TypographyPrefs;
  forceAod: boolean;
  units: Units;
  showContours: boolean;
  uiOpacity?: number;
}
import { AdvOsmCanvas, MAX_SPAN, MIN_SPAN } from './AdvOsmCanvas';
import { GuideAndDiagnosticsSheet } from './GuideAndDiagnosticsSheet';
import { JunctionViewPanel } from './JunctionViewPanel';
import { useJunctionEvidence } from '../hooks/useJunctionEvidence';
import { useImageryAlignedRoute } from '../hooks/useImageryAlignedRoute';
import { jcvLaneLayout, laneCentreOffsetM, nearestLaneIndex, type LaneLayout } from '../engine/laneGeometry';
import { CompassBadge, CruiseSupportStrip, DataStrip, F1TelemetryHud, GpsChip, PoiCard, TurnBanner } from './NavHud';
import { PowerAndMapsSheet } from './PowerAndMapsSheet';
import { RouteAndSearchSheet } from './RouteAndSearchSheet';
import { StatsAndLabSheet } from './StatsAndLabSheet';
import { TrekkingAndCalibrationSheet } from './TrekkingAndCalibrationSheet';

export interface WatchExternalControls {
  prepareWorkspaceRoute: (from: { lat: number; lon: number; label: string }, to: { lat: number; lon: number; label: string }, profile: RouteProfile) => Promise<boolean>;
  glanceMode: boolean;
  setGlanceMode: (simple: boolean) => void;
  previewDestination:()=>void; orbiting:boolean; routeInfo:{label:string;origin:string;profile:string;km:number;minutes:number;turns:number;lat:number;lon:number}|null;
  structuresOn:boolean;reliefOn:boolean;toggleStructures:()=>void;toggleRelief:()=>void;openRoutePlanner:()=>void;
  triggerStepBurst: (steps: number) => void;
  adjustHeading: (headingDeg: number) => void;
  toggleAutoWalkPace: () => void;
  openCalibrationSheet: () => void;
  openOtaSheet: () => void;
  openStatsLabSheet: (tab?: 'STATS' | 'LAB' | 'MODELS') => void;
  openGuideToolsSheet: (tab?: 'GUIDE' | 'ACTION' | 'TEST') => void;
  toggleRouteSim: () => void;
  launchDemoScenario: (scenario: DemoScenario) => void;
  setSimSpeedMult: (mult: number) => void;
  simSpeedMult: number;
  scrubSimProgress: (frac: number) => void;
  simProgressFrac: number;
  triggerWrongTurn: () => void;
  viewOrientation: ViewOrientationMode;
  setViewOrientation: (v: ViewOrientationMode) => void;
  jcvPreviewOpen: boolean;
  toggleJcvPreview: () => void;
  jcvSettings: JcvSettings;
  setJcvSettings: (next: JcvSettings) => void;
  fullScreenMap: boolean;
  toggleFullScreenMap: () => void;
  forceAod: boolean;
  toggleForceAod: () => void;
  typography: TypographyPrefs;
  setTypography: (next: TypographyPrefs) => void;
  uiAppearance: UiAppearance;
  toggleUiAppearance: () => void;
  mapTheme: MapTheme;
  setMapTheme: (t: MapTheme) => void;
  textScale: TextScale;
  toggleTextScale: () => void;
  actionBinding: ActionButtonBinding;
  setActionBinding: (b: ActionButtonBinding) => void;
  triggerActionButton: () => void;
  jjLab: JjLabConfig;
  setJjLab: (next: JjLabConfig) => void;
  recomputeRouteWithLab: () => void;
  otaState: OtaSyncState;
  downloadOtaUrl: (url: string, label?: string) => Promise<void>;
  simActive: boolean;
  simPaused: boolean;
  gpsStatus: GpsStatus;
  navActive: boolean;
  terrainQa: boolean;
  jumpToPresetSector: (
    sector: 'NYC_LA_VIEW' | 'CRIPPLE_CREEK_TOPO' | 'NYC_START' | 'MOAB_S5' | 'GOLDEN_HD' | 'HOUSTON_HD' | 'SF_HD' | 'BLUEFIELD_I77'
  ) => void;
  semiGps: SemiGpsState;
  calibration: StrideCalibration;
  telemetry: RamBatteryTelemetry;
  stats: TripStatsSnapshot;
  navMode: NavMode;
  setNavMode: (m: NavMode) => void;
  powerMode: PowerMode;
  setPowerMode: (p: PowerMode) => void;
  toggleGpsBlackout: () => void;
  routeObjective: RouteObjective;
  setRouteObjective: (o: RouteObjective) => void;
  routeAvoid: RouteAvoidOptions;
  setRouteAvoid: (a: RouteAvoidOptions) => void;
  selectContinentalRoute: (fromId: number, toId: number, profile: RouteProfile) => void;
  cruiseEnabled: boolean;
  toggleCruiseEnabled: () => void;
  cruiseDisplayMode: CruiseDisplayMode;
  cycleCruiseDisplayMode: () => void;
  satelliteOn: boolean;
  toggleSatellite: () => void;
  weatherOn: boolean;
  toggleWeather: () => void;
  /** Radar overlay or precipitation/sky effect is showing. */
  weatherFxOn: boolean;
  /** Turns the radar overlay and the weather effect off (or back on) together. */
  toggleWeatherAll: () => void;
  /** 0–5 severity band currently drawn on the map. */
  weatherSeverityLevel: number;
  weatherRadarAt: number | null;
  weatherProfile: WeatherRouteProfile | null;
  weatherBusy: boolean;
  refreshWeather: () => Promise<void>;
  forwardStatus: ForwardPrefetchStatus;
  predownloadForwardNow: () => void;
  openAlertsSheet: () => void;
  routePlaces: (from: { lat: number; lon: number; label: string } | null, to: { lat: number; lon: number; label: string }, profile: RouteProfile) => Promise<void>;
  trafficStatusMsg: string;
  refreshLiveFeeds: () => Promise<void>;
}

interface WatchAppProps {
  hardwareProfile: WatchHardwareProfile;
  /** Compact working-set default; not an identification of the device or its RAM. */
  compactResources?: boolean;
  uiAppearanceOverride?: UiAppearance;
  onSyncUiAppearance?: (a: UiAppearance) => void;
  onExposeControls?: (controls: WatchExternalControls) => void;
}

const DEFAULT_LAYERS: Record<MapLayerKey, boolean> = {
  borders: true,
  states: true,
  water: true,
  parks: true,
  buildings: true,
  pois: true,
  labels: true,
  roads: true,
  satellite: true,
  traffic: true,
  signage: true,
  topo: false,
  weather: true,
};

const COLOR_CYCLE: MapTheme[] = ['NIGHT', 'DAY', 'SYGIC_VIBRANT', 'TOPO_ALPINE', 'HIGH_CONTRAST', 'NVG_RED'];
const GPS_FRESH_MS = 6000;
/** GPS-error accommodation for Start Navigation: distance from origin or path. */
const START_TOLERANCE_M = 500;
/** A real fix from this session stays usable as the origin for this long (dead reckoning carries it forward). */
const MEASURED_FIX_MAX_AGE_MS = 5 * 60_000;

class CanvasErrorBoundary extends React.Component<{ children: React.ReactNode }, { hasError: boolean }> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="w-full h-full bg-zinc-950 flex flex-col items-center justify-center p-3 text-center gap-2">
          <div className="text-xs font-bold text-amber-300">Map Renderer Reset</div>
          <button
            onClick={() => this.setState({ hasError: false })}
            className="px-3 py-1 rounded bg-amber-500 text-black text-xs font-bold"
          >
            Reload View
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

const WatchAppInner: React.FC<WatchAppProps> = ({
  hardwareProfile,
  compactResources = false,
  uiAppearanceOverride,
  onSyncUiAppearance,
  onExposeControls,
}) => {
  const tilePoolRef = useRef(new LruTopoTilePool());
  const pdrRef = useRef(new InertialPdrSensor());
  const glideEvidenceRef = useRef(new GlideEvidenceTracker());
  const [glideEvidence, setGlideEvidence] = useState<GlideEvidenceSnapshot>(() => glideEvidenceRef.current.snapshot());
  const trailRef = useRef(new BreadcrumbTrail(4096));
  const announcerRef = useRef(new GuidanceAnnouncer());

  const defaultDemo = BUILTIN_DEMO_SCENARIOS[0];
  const kinematicsRef = useRef<LiveKinematics>({
    lat: defaultDemo.from.lat,
    lon: defaultDemo.from.lon,
    ele: 1845,
    headingDeg: 345,
    speedMps: 0,
    turnRateDegPerSec: 0,
    updatedAtMs: performance.now(),
  });

  // ---------------- display & appearance state ----------------
  const [navMode, setNavMode] = useState<NavMode>('AUTO');
  const [mapTheme, setMapTheme] = useState<MapTheme>('NIGHT');
  const [uiAppearance, setUiAppearance] = useState<UiAppearance>(uiAppearanceOverride ?? 'DARK');
  const [uiOpacity, setUiOpacity] = useState(100);
  const [terrainInfoOpen, setTerrainInfoOpen] = useState(false);
  const [textScale, setTextScale] = useState<TextScale>('STD');
  const [fullScreenMap, setFullScreenMap] = useState<boolean>(false);
  const [glanceMode, setGlanceModeState] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      const hudParam = new URLSearchParams(window.location.search).get('hud');
      if (hudParam === 'simple') return true;
      if (hudParam === 'full') return false;
      const saved = localStorage.getItem('watchnav.hud-mode.v1');
      if (saved === 'simple') return true;
      if (saved === 'full') return false;
      // Start with the clean glance display shown in the reference; the full instrument
      // remains one tap away and an explicit user choice always wins.
      return true;
    } catch {
      return true;
    }
  });
  const setGlanceMode = useCallback((next: boolean) => {
    setGlanceModeState(next);
    try { localStorage.setItem('watchnav.hud-mode.v1', next ? 'simple' : 'full'); } catch { /* ignore */ }
  }, []);
  const [glancePanelOpen, setGlancePanelOpen] = useState(false);
  const [forceAod, setForceAod] = useState<boolean>(false);
  const [typography, setTypography] = useState<TypographyPrefs>(DEFAULT_TYPOGRAPHY);
  const [pan3d, setPan3d] = useState<{ lat: number; lon: number; headingDeg?: number } | null>(null);
  const prefsLoadedRef = useRef(false);
  const bumpSectors = useCallback(() => setSectorVersion((v) => v + 1), []);
  const [powerMode, setPowerMode] = useState<PowerMode>('BALANCED');
  const [fpsCap, setFpsCap] = useState<DisplayFpsCap>(() => (typeof window === 'undefined' ? 60 : readDisplayFpsCap()));
  const compactBudget = compactResources || hardwareProfile === 'S6_40' || hardwareProfile === 'S6_44';
  const [gpsRequested, setGpsRequested] = useState(false);
  const [showContours, setShowContours] = useState(true);
  const [showSurfaceWarnings, setShowSurfaceWarnings] = useState(true);
  const [layers, setLayers] = useState(DEFAULT_LAYERS);
  const [units, setUnits] = useState<Units>('imperial');
  const [voiceOn, setVoiceOn] = useState(false);
  const [autoZoom, setAutoZoom] = useState(true);
  const [viewOrientation, setViewOrientation] = useState<ViewOrientationMode>('3D_DRIVE');
  const [followUser, setFollowUser] = useState(true);
  const [centerLat, setCenterLat] = useState(defaultDemo.from.lat);
  const [centerLon, setCenterLon] = useState(defaultDemo.from.lon);
  const [zoomDegSpan, setZoomDegSpan] = useState(0.016);
  const manualZoomAtRef = useRef(0);

  // ---------------- Action Button, JCV, JJ's Lab, Saved Pins, 3D Models ----------------
  const [actionBinding, setActionBinding] = useState<ActionButtonBinding>('COLOR_MODE');
  const [actionToast, setActionToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [jcvSettings, setJcvSettings] = useState<JcvSettings>({
    expanded: false,
    sizePct: 80,
    durationSec: 12,
    autoTrigger: true,
    triggerDistanceMi: 2,
    position: 'TOP',
  });
  const jcvPrefsLoadedRef = useRef(false);
  const [jcvOpen, setJcvOpen] = useState<boolean>(false);
  const [jcvPinned, setJcvPinned] = useState<boolean>(false);
  const [jcvRemainingSec, setJcvRemainingSec] = useState<number>(12);
  const lastAutoJcvStepRef = useRef<number>(-1);

  const [jjLab, setJjLab] = useState<JjLabConfig>({
    routing: { ...DEFAULT_JJ_LAB_ROUTING },
    ecoGlideEnabled: true,
    cornerWarnG: 0.35,
  });

  const [savedPins, setSavedPins] = useState<SavedLocationPin[]>([]);
  const [model3dVersion, setModel3dVersion] = useState<number>(1);

  // ---------------- data & route state ----------------
  const [mapPacks, setMapPacks] = useState<OfflineMapPack[]>(DEFAULT_OFFLINE_MAP_PACKS);
  const [sectorVersion, setSectorVersion] = useState(1);
  const [originId, setOriginId] = useState(1);
  const [destinationId, setDestinationId] = useState(55);
  const [routeProfile, setRouteProfile] = useState<RouteProfile>('AUTO_FAST');
  const [routeObjective, setRouteObjective] = useState<RouteObjective>('FASTEST');
  const [routeAvoid, setRouteAvoid] = useState<RouteAvoidOptions>(DEFAULT_AVOID_OPTIONS);
  const [vehicle, setVehicle] = useState<VehicleFuelConfig>(DEFAULT_VEHICLE);
  const [cruiseEnabled, setCruiseEnabled] = useState<boolean>(true);
  const [cruiseDisplayMode, setCruiseDisplayMode] = useState<CruiseDisplayMode>('ALL');
  const [trafficIncidents, setTrafficIncidents] = useState<TrafficIncident[]>([]);
  const [trafficStatusMsg, setTrafficStatusMsg] = useState<string>('Offline — tap Sync for NWS/DOT traffic');
  const [roadCameras, setRoadCameras] = useState<RoadCamera[]>([]);
  const [route, setRoute] = useState<ComputedRoute | null>(() =>
    buildCoordinateRoute(
      { lat: defaultDemo.from.lat, lon: defaultDemo.from.lon, headingDeg: 345 },
      defaultDemo.to,
      defaultDemo.profile,
      ['USA_East', 'USA_Central', 'USA_West'],
      DEFAULT_JJ_LAB_ROUTING
    )
  );
  const [navActive, setNavActive] = useState(false);
  const [terrainQa, setTerrainQa] = useState(false);
  useEffect(() => { if (route) setTerrainQa(false); }, [route]);
  const [routeConfirmPending, setRouteConfirmPending] = useState(false);
  const [rerouting, setRerouting] = useState(false);
  const [routePreparation, setRoutePreparation] = useState<RoutePreparationState>(IDLE_PREPARATION);
  // UltraTrac endurance: the decoded continent-wide road graph (~3.6 MB of typed arrays) is only
  // needed while planning or rerouting. Release it between requests; it is rebuilt lazily (~0.1–1 s).
  useEffect(() => {
    if (isUltraTracMode(powerMode) && !isPreparing(routePreparation)) releaseNaGraph();
  }, [powerMode, routePreparation]);
  const [routingPreferences, setRoutingPreferences] = useState<RoutingPreferences>(loadRoutingPreferences);
  const [arrivedMsg, setArrivedMsg] = useState<string | null>(null);
  const [trekWaypoints, setTrekWaypoints] = useState<TrekWaypoint[]>(DEFAULT_TREK_WAYPOINTS);
  const [tapToAddWaypointMode, setTapToAddWaypointMode] = useState(false);
  const [selectedPoi, setSelectedPoi] = useState<PoiRecord | null>(null);
  const [breadcrumbVersion, setBreadcrumbVersion] = useState(0);

  // ---------------- simulator ----------------
  const [simActive, setSimActive] = useState(false);
  const [simPaused, setSimPaused] = useState(false);
  const [demoPanelOpen, setDemoPanelOpen] = useState(false);
  const [demoSeekVersion, setDemoSeekVersion] = useState(0);
  const simSessionRef = useRef(false);
  simSessionRef.current = simActive;
  const [nearbyCategory, setNearbyCategory] = useState<NearbyCategory | null>(null);
  const [nearbyPois, setNearbyPois] = useState<PoiRecord[]>([]);
  const [ambientPois, setAmbientPois] = useState<PoiRecord[]>([]);
  const ambientKeyRef = useRef('');
  const ambientAbort = useRef<AbortController | null>(null);
  const [nearbyBusy, setNearbyBusy] = useState(false);
  const [nearbyMessage, setNearbyMessage] = useState('');
  const [gasSettings, setGasSettings] = useState<GasPriceSettings>(DEFAULT_GAS_SETTINGS);
  const [gasReference, setGasReference] = useState<GasReferencePrice | null>(null);
  const [gasBusy, setGasBusy] = useState(false);
  const nearbyAbort = useRef<AbortController | null>(null);
  const lastNearbyRequest = useRef(0);
  /** Demo speed setting in mph; 0 = follow the road's realistic speed profile. The camera moves at exactly this speed. */
  const [simSpeedMult, setSimSpeedMult] = useState<number>(0);
  // Drive mode (WASD): W accelerate, S brake, A/D lane change. Refs so the 20 Hz demo tick never re-subscribes.
  const [driveMode, setDriveMode] = useState(false);
  const driveModeRef = useRef(false);
  const driveKeysRef = useRef<Set<string>>(new Set());
  const driveSpeedRef = useRef(0);
  const driveLaneRef = useRef(0);
  const driveLaneOffsetRef = useRef(0);
  /** Same lane layout the JCV draws (null = OSM has no lane data); keeps the big view and JCV cohesive. */
  const driveLaneLayoutRef = useRef<LaneLayout | null>(null);
  const driveLaneIdxRef = useRef(0);
  const altitudeTrendRef = useRef(new AltitudeTrendTracker());
  const [trendWindowMi, setTrendWindowMi] = useState<number>(DEFAULT_TREND_WINDOW_MI);
  useEffect(() => { setTrendWindowMi(readTrendWindowMi()); }, []);

  // Selected vehicle silhouette (54 real 2006–2026 models + classic chevron), F1 HUD, Weather Visual Mode, & RAM Profile
  const [selectedVehicleId, setSelectedVehicleId] = useState<string>('porsche-911-992');
  const [showF1Hud, setShowF1Hud] = useState<boolean>(true);
  const [weatherVisualMode, setWeatherVisualMode] = useState<WeatherVisualMode>('AUTO');
  // One switch for everything weather-related on the map: live radar overlay + precipitation/sky effect.
  const weatherFxOn = layers.weather;
  const toggleWeatherAll = useCallback(() => {
    if (weatherFxOn) {
      setLayers((l) => ({ ...l, weather: false }));
      setWeatherVisualMode('OFF');
      writeWeatherVisualMode('OFF');
    } else {
      setLayers((l) => ({ ...l, weather: true }));
      setWeatherVisualMode('AUTO');
      writeWeatherVisualMode('AUTO');
    }
  }, [weatherFxOn, weatherVisualMode]);
  const [wxSeverity, setWxSeverity] = useState(0);
  const [radarNear, setRadarNear] = useState(0);
  useEffect(() => {
    if (!weatherFxOn) { setWxSeverity(0); setRadarNear(0); return; }
    const read = () => { if (!document.hidden) { setWxSeverity(getDisplayedWeatherSeverityLevel()); setRadarNear(getRadarOverlayStatus().near); } };
    read();
    const id = window.setInterval(read, 1000);
    return () => window.clearInterval(id);
  }, [weatherFxOn]);
  const [liveWeatherVisual, setLiveWeatherVisual] = useState<ActiveWeatherVisual | null>(null);
  const [memoryProfile, setMemoryProfile] = useState<MemoryBudgetProfile>(() => readMemoryBudgetProfile(compactBudget));
  const isSeries6LowRam = memoryProfile === 'S6_24M';
  const [liveThrottle, setLiveThrottle] = useState<number>(0);
  const [liveBrake, setLiveBrake] = useState<number>(0);
  const [liveGradePct, setLiveGradePct] = useState<number>(0);
  const prevDemoSpdRef = useRef<number>(0);

  useEffect(() => {
    setSelectedVehicleId(readSelectedVehicleId());
    const weatherMode = readWeatherVisualMode();
    setWeatherVisualMode(weatherMode);
    setLayers(l => ({ ...l, weather: weatherMode !== 'OFF' }));
    try {
      const f1 = localStorage.getItem('watchnav.f1-hud.v1');
      if (f1 === '0') setShowF1Hud(false);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    const sync = (event: Event) => {
      const profile = (event as CustomEvent<MemoryBudgetProfile>).detail;
      if (!['S6_24M', 'ULTRA_128M', 'ULTRA_512M'].includes(profile)) return;
      setMemoryProfile(profile);
    };
    window.addEventListener('watchnav-memory-profile', sync);
    return () => window.removeEventListener('watchnav-memory-profile', sync);
  }, []);

  const vehicleSpec = useMemo(() => getVehicleSilhouette(selectedVehicleId), [selectedVehicleId]);
  const vehicleEnvelope = useVehicleEnvelope(selectedVehicleId);
  const cornerInputs = useMemo(
    () => conservativeCornerInputs(selectedVehicleId, vehicleEnvelope),
    [selectedVehicleId, vehicleEnvelope.lateralG, vehicleEnvelope.topMph, vehicleEnvelope.skidpadTestId],
  );
  // Re-evaluate locality on EVERY rendered position update. A fast demo moves through cities
  // faster than the forecast poll; a cached forecast must never create rain at a new location.
  const activeWeatherVisual = (() => {
    const v = liveWeatherVisual;
    const here = kinematicsRef.current;
    const near = v?.location && haversineKm(here.lat, here.lon, v.location.lat, v.location.lon) < 2.4;
    return resolveActiveWeatherVisual(weatherVisualMode, near ? v : null);
  })();

  // Only poll while visible. Metadata expiry also triggers 2D repaint when a feed goes stale.
  const [weatherViewSeq, setWeatherViewSeq] = useState(0);
  const weatherMapPosition = useRef({ lat: centerLat, lon: centerLon, span: zoomDegSpan });
  weatherMapPosition.current = { lat: centerLat, lon: centerLon, span: zoomDegSpan };
  const wideRadarView = zoomDegSpan >= 8;
  useEffect(() => {
    let cancelled = false;
    if (!layers.weather) { setLiveWeatherVisual(null); return; }
    const pull = () => {
      if (document.hidden) return;
      const map = weatherMapPosition.current;
      const k = kinematicsRef.current;
      void refreshRadarFramePath(map.lat, map.lon, map.span).finally(() => { if (!cancelled) setWeatherViewSeq(v => v + 1); });
      if (weatherVisualMode === 'AUTO') void fetchLiveWeatherVisual(k.lat, k.lon).then(wx => { if (!cancelled) setLiveWeatherVisual(wx); });
    };
    const clear = () => { if (!cancelled) { setLiveWeatherVisual(null); setWeatherViewSeq(v => v + 1); } };
    pull();
    const timer = window.setInterval(pull, 60_000);
    document.addEventListener('visibilitychange', pull);
    window.addEventListener('online', pull); window.addEventListener('offline', clear);
    return () => { cancelled = true; window.clearInterval(timer); document.removeEventListener('visibilitychange', pull); window.removeEventListener('online', pull); window.removeEventListener('offline', clear); };
  }, [layers.weather, weatherVisualMode, route?.destLabel, wideRadarView]);
  useEffect(() => {
    driveModeRef.current = driveMode;
    if (!driveMode) { driveKeysRef.current.clear(); driveLaneRef.current = 0; driveLaneOffsetRef.current = 0; driveLaneIdxRef.current = driveLaneLayoutRef.current ? nearestLaneIndex(0, driveLaneLayoutRef.current) : 0; return; }
    driveSpeedRef.current = Math.max(driveSpeedRef.current, kinematicsRef.current.speedMps || 0);
    const down = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (!['w', 'a', 's', 'd'].includes(k)) return;
      e.preventDefault();
      const laneLayout = driveLaneLayoutRef.current;
      if (k === 'a' && !driveKeysRef.current.has('a')) {
        if (laneLayout) driveLaneIdxRef.current = Math.max(0, driveLaneIdxRef.current - 1);
        else driveLaneRef.current = Math.max(-2, driveLaneRef.current - 1);
      }
      if (k === 'd' && !driveKeysRef.current.has('d')) {
        if (laneLayout) driveLaneIdxRef.current = Math.min(laneLayout.count - 1, driveLaneIdxRef.current + 1);
        else driveLaneRef.current = Math.min(2, driveLaneRef.current + 1);
      }
      driveKeysRef.current.add(k);
    };
    const up = (e: KeyboardEvent) => { driveKeysRef.current.delete(e.key.toLowerCase()); };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, [driveMode]);
  const [simProgressFrac, setSimProgressFrac] = useState<number>(0);
  const simAlongKmRef = useRef<number>(0);
  const wrongTurnStepsRef = useRef<number>(0);

  // ---------------- wireless OTA ----------------
  const [otaState, setOtaState] = useState<OtaSyncState>({
    status: 'idle',
    bytesReceived: 0,
    message: '',
    autoSyncEnabled: true,
    configuredUrl: './samples/moab-arches-advosm.json',
    lastSyncedAt: null,
  });

  // ---------------- community hazard relay, auto street/imagery save, signage ----------------
  const [autoLoadStreets, setAutoLoadStreets] = useState<boolean>(true);
  const [autoSignage, setAutoSignage] = useState<boolean>(true);
  const [autoImagery, setAutoImagery] = useState<boolean>(false);
  const [lastAutoSaveAt, setLastAutoSaveAt] = useState<number | null>(null);
  const [autoSaveState, setAutoSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const lastAutoSavePosRef = useRef<{ lat: number; lon: number } | null>(null);
  const [alertRelay, setAlertRelay] = useState<AlertRelaySettings>({ ...DEFAULT_ALERT_RELAY_SETTINGS });
  const [alerts, setAlerts] = useState<CommunityAlert[]>([]);
  const [alertSyncMsg, setAlertSyncMsg] = useState<string>('Community relay off');
  const [alertFlashUntil, setAlertFlashUntil] = useState<number>(0);
  const lastAlertPollRef = useRef<number | null>(null);
  const [signagePoints, setSignagePoints] = useState<SignagePoint[]>([]);
  const [signageMsg, setSignageMsg] = useState<string>('Signage not downloaded yet');
  const [signageBusy, setSignageBusy] = useState(false);
  const [medianCrossovers, setMedianCrossovers] = useState<MedianCrossoverRecord[]>([]);
  const [medianScanBusy, setMedianScanBusy] = useState(false);
  const [imageryCount, setImageryCount] = useState(0);
  const [imageryBytes, setImageryBytes] = useState(0);
  const [regionPackBusy, setRegionPackBusy] = useState(false);
  const [regionPackPlan, setRegionPackPlan] = useState<RegionPackPlan | null>(null);
  const [prefetchBusy, setPrefetchBusy] = useState<string | null>(null);
  const [terrainRelief, setTerrainRelief] = useState(TERRAIN_VERTICAL_EXAGGERATION);
  useEffect(() => {
    try { const raw = localStorage.getItem(TERRAIN_RELIEF_KEY); if (raw != null) setTerrainRelief(normalizeTerrainRelief(Number(raw))); } catch { /* keep default */ }
  }, []);
  const changeTerrainRelief = useCallback((value: number) => {
    const normalized = normalizeTerrainRelief(value);
    setTerrainRelief(normalized);
    try { localStorage.setItem(TERRAIN_RELIEF_KEY, String(normalized)); } catch { /* session preference still works */ }
  }, []);
  const [topoSource, setTopoSource] = useState<'USGS_3DEP' | 'USGS_TOPO' | 'USGS_RELIEF' | 'OPENTOPOMAP'>('USGS_RELIEF');
  const [policeLookaheadMiles, setPoliceLookaheadMiles] = useState<number>(5);
  const [policeCrashCount, setPoliceCrashCount] = useState<number | null>(null);
  const [policeScanBusy, setPoliceScanBusy] = useState(false);
  const [forwardLookaheadMiles, setForwardLookaheadMiles] = useState<number>(5);
  // Start-navigation destination orbit: one full 360° camera rotation around the
  // destination at max 3D zoom before the camera returns to the current position.
  // Default 7 s, adjustable 3–20 s. 0 disables the orbit.
  const [navOrbitSec, setNavOrbitSec] = useState<number>(7);
  const [fuzzyNavEnabled, setFuzzyNavEnabled] = useState(true);
  const [fuzzyNavIntervalSec, setFuzzyNavIntervalSec] = useState(5);
  const [navOrbit, setNavOrbit] = useState<DestinationOrbit | null>(null);
  const orbitRestore = useRef<(() => void) | null>(null);
  const stopOrbit = useCallback(() => { setNavOrbit(null); orbitRestore.current?.(); orbitRestore.current = null; }, []);
  const [forwardStatus, setForwardStatus] = useState<ForwardPrefetchStatus>({
    enabled: false,
    lookaheadMiles: 5,
    active: false,
    tilesAheadCovered: 0,
    tilesAheadNeeded: 0,
    forwardReadyMiles: 0,
    lastForwardTarget: '',
    lastError: null,
  });
  const forwardTileCheckedRef = useRef<Set<string>>(new Set());
  const forwardRetryAtRef = useRef(0);
  const forwardBusyRef = useRef(false);
  const lastStreetRequest = useRef(0);
  const signSweep = useRef({ requestAfter: 0, busy: false, areas: new Map<string, number>() });
  const [weatherReading, setWeatherReading] = useState<{ key: ComputedRoute; profile: WeatherRouteProfile } | null>(null);
  const weatherProfile = route && weatherReading?.key === route && weatherProfileFresh(weatherReading.profile) ? weatherReading.profile : null;
  const weatherRequest = useRef<AbortController | null>(null);
  const lastWeatherKm = useRef(-Infinity);
  const [weatherBusy, setWeatherBusy] = useState(false);
  const lastWeatherFetchRef = useRef(0);
  const [pendingAlertsCount, setPendingAlertsCount] = useState(0);
  const alertedHazardIdsRef = useRef<Set<string>>(new Set());

  const [calibration, setCalibration] = useState<StrideCalibration>({
    isCalibrated: true,
    protocol: 'STEPS_20',
    strideLengthM: 0.76,
    calibratedSpeedMps: 1.38,
    cadenceSpm: 109,
    referenceSteps: 20,
    referenceDistanceM: 15.2,
    lastCalibratedAt: null,
    confidencePct: 86,
  });

  const [semiGps, setSemiGps] = useState<SemiGpsState>(() => {
    const startBrg = route?.maneuvers[0]?.departBearingDeg ?? 342;
    return {
      enabled: true,
      gpsBlackout: false,
      estLat: defaultDemo.from.lat,
      estLon: defaultDemo.from.lon,
      estEle: 1795,
      headingDeg: startBrg,
      headingSource: 'GPS_COG',
      speedMps: 0,
      sessionSteps: 0,
      stepsSinceLastFix: 0,
      distanceSinceLastFixM: 0,
      driftRadiusM: 8,
      imuPermission: 'PROMPT',
      paceAutoWalk: false,
    };
  });
  const semiRef = useRef(semiGps);
  semiRef.current = semiGps;
  useEffect(() => glideEvidenceRef.current.subscribe(setGlideEvidence), []);
  useEffect(() => () => glideEvidenceRef.current.dispose(), []);

  // ---------------- active sheet ----------------
  type SheetKind =
    | null
    | { type: 'ROUTE'; tab?: 'FIND' | 'ROUTE' | 'STOPS' | 'LIVE' | 'DEMO' | 'TURNS' }
    | { type: 'TREK'; tab: 'LANDMARKS' | 'CALIBRATE' }
    | { type: 'SYSTEM'; tab: 'POWER' | 'OTA' | 'MAPS' | 'LEGEND' | 'DISPLAY' }
    | { type: 'STATS_LAB'; tab: 'STATS' | 'LAB' | 'MODELS' }
    | { type: 'GUIDE_TOOLS'; tab: 'GUIDE' | 'ACTION' | 'TEST' }
    | { type: 'ALERTS' };
  const [openSheet, setOpenSheet] = useState<SheetKind>(null);

  // ---------------- telemetry & trip stats ----------------
  const [batteryPct, setBatteryPct] = useState(88);
  const [batteryMeasured, setBatteryMeasured] = useState(false);
  const [lastFrameMs, setLastFrameMs] = useState(0);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [aodOffset, setAodOffset] = useState({ x: 0, y: 0 });
  const [storageEst, setStorageEst] = useState<{ used: number | null; quota: number | null }>({
    used: null,
    quota: null,
  });

  const [tripAcc, setTripAcc] = useState({
    sessionSec: 0,
    movingSec: 0,
    stoppedSec: 0,
    distanceKm: 0,
    maxSpeedMps: 0,
    watchEnergyMwh: 0,
    vehicleTotalWh: 0,
  });

  const gpsFreshAtRef = useRef(0);
  const firstFixRef = useRef(false);
  const lastRealFixAtRef = useRef(0);
  const userInitiatedRouteRef = useRef(false);
  const autoCalRef = useRef<{ lat: number; lon: number; steps: number } | null>(null);
  const lastPosSaveRef = useRef(0);
  const hintSegRef = useRef(0);
  const offRouteCountRef = useRef(0);
  /** false while the user is still approaching the route (within START_TOLERANCE_M of it) after Start */
  const routeJoinedRef = useRef(true);
  const lastRerouteRef = useRef(0);
  const rerouteInFlightRef = useRef(false);
  const routeReqSeqRef = useRef(0);
  const routeAbortRef = useRef<AbortController | null>(null);
  useEffect(() => () => routeAbortRef.current?.abort(), []);
  useEffect(() => {
    try { localStorage.setItem('advosm_routing_preferences_v3', JSON.stringify(routingPreferences)); } catch { /* preferences can remain session-only */ }
  }, [routingPreferences]);

  const effectivePowerMode: PowerMode =
    forceAod && !isAodPowerMode(powerMode)
      ? powerMode === 'ULTRATRAC'
        ? 'ULTRATRAC_AOD'
        : 'FORCED_AOD'
      : powerMode;

  // IMG records are header inspections only; even an old persisted ON flag must
  // never imply the proprietary map was imported or provide routing coverage.
  const enabledRegions = useMemo(() => mapPacks.filter((p) => p.enabled && p.format !== 'IMG').map((p) => p.region), [mapPacks]);

  const showToast = useCallback((msg: string) => {
    setActionToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    // Long messages stay up long enough to read (about 45 ms per character, 2.2–8 s).
    toastTimerRef.current = window.setTimeout(() => setActionToast(null), Math.max(2200, Math.min(8000, 1200 + msg.length * 45)));
  }, []);
  /** Real DEM (Terrarium z11) tiles stored offline along the active route — the coasting/crest data source. */
  const [routeDem, setRouteDem] = useState<RouteDemCoverage | null>(null);
  const [routeDemBusy, setRouteDemBusy] = useState(false);
  const routeDemKeyRef = useRef('');
  const prefetchRouteDemNow = useCallback(async () => {
    if (!route || route.pointCount < 2) return;
    setRouteDemBusy(true);
    try {
      const res = await prefetchRouteDemTiles(route, { onProgress: (r) => setRouteDem({ needed: r.needed, cached: r.cached, capped: r.capped }) });
      setRouteDem({ needed: res.needed, cached: res.cached, capped: res.capped });
      if (res.fetched > 0 || res.failed > 0) showToast(`Elevation along route: ${res.cached}/${res.needed} DEM tiles offline${res.failed ? ` (${res.failed} failed)` : ''}`);
    } finally {
      setRouteDemBusy(false);
    }
  }, [route, showToast]);
  // When a road route becomes active: report real DEM coverage; when online, fetch the missing tiles automatically
  // (bounded) and upgrade estimate-only elevation to the real Terrarium/3DEP profile so Eco-Glide has honest data.
  useEffect(() => {
    if (!route || route.kind !== 'GRAPH' || route.pointCount < 2) { setRouteDem(null); return; }
    const key = `${route.destLabel}:${route.totalDistanceKm.toFixed(2)}:${route.pointCount}`;
    if (routeDemKeyRef.current === key) return;
    routeDemKeyRef.current = key;
    let cancelled = false;
    void routeDemCoverage(route).then(async (cov) => {
      if (cancelled) return;
      setRouteDem(cov);
      const online = typeof navigator === 'undefined' || navigator.onLine !== false;
      if (!online) return;
      if (cov.cached < cov.needed) {
        setRouteDemBusy(true);
        try {
          const res = await prefetchRouteDemTiles(route, { onProgress: (r) => { if (!cancelled) setRouteDem({ needed: r.needed, cached: r.cached, capped: r.capped }); } });
          if (!cancelled) setRouteDem({ needed: res.needed, cached: res.cached, capped: res.capped });
        } catch { /* best effort */ } finally { if (!cancelled) setRouteDemBusy(false); }
      }
      const src = route.diagnostics?.elevationSource;
      if (src !== 'USGS_3DEP_30M' && src !== 'TERRARIUM_DEM' && src !== 'SRTM_HGT') {
        try {
          const enriched = await enrichRouteElevation(route, { onlineAllowed: true });
          if (!cancelled && enriched.diagnostics?.elevationComplete) setRoute((cur) => (cur && cur.destLabel === route.destLabel && cur.pointCount === route.pointCount ? enriched : cur));
        } catch { /* keep the labelled estimate */ }
      }
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route]);

  // Sync external UI light/dark appearance override
  useEffect(() => {
    if (uiAppearanceOverride && uiAppearanceOverride !== uiAppearance) {
      setUiAppearance(uiAppearanceOverride);
    }
  }, [uiAppearanceOverride, uiAppearance]);

  const toggleUiAppearance = useCallback(() => {
    setUiAppearance((prev) => {
      const next: UiAppearance = prev === 'DARK' ? 'LIGHT' : 'DARK';
      onSyncUiAppearance?.(next);
      // Pair light UI nicely with Day/Sygic if switching from Night
      if (next === 'LIGHT' && mapTheme === 'NIGHT') setMapTheme('SYGIC_VIBRANT');
      if (next === 'DARK' && (mapTheme === 'DAY' || mapTheme === 'SYGIC_VIBRANT')) setMapTheme('NIGHT');
      return next;
    });
  }, [onSyncUiAppearance, mapTheme]);

  // Align initial kinematics
  useEffect(() => {
    const startHdg = route?.maneuvers[0]?.departBearingDeg ?? semiGps.headingDeg;
    kinematicsRef.current = {
      lat: semiGps.estLat,
      lon: semiGps.estLon,
      ele: semiGps.estEle,
      headingDeg: startHdg,
      speedMps: semiGps.speedMps,
      turnRateDegPerSec: 0,
      updatedAtMs: performance.now(),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { setMemoryProfile(readMemoryBudgetProfile(compactBudget)); }, [compactBudget]);
  useEffect(() => tilePoolRef.current.configureMaxTiles(isSeries6LowRam), [isSeries6LowRam]);

  // Storage quota polling
  useEffect(() => {
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      navigator.storage
        .estimate()
        .then((e) => setStorageEst({ used: e.usage ?? null, quota: e.quota ?? null }))
        .catch(() => undefined);
    }
  }, [sectorVersion, model3dVersion]);

  const handleDownloadOtaUrl = useCallback(async (url: string, label?: string, silent = false) => {
    if (!url) return;
    setOtaState((prev) => ({
      ...prev,
      status: 'downloading',
      bytesReceived: 0,
      configuredUrl: silent ? prev.configuredUrl : url,
      message: silent ? 'Auto-saving nearby streets…' : 'Connecting over Wi-Fi / LTE…',
    }));
    try {
      const sec = await downloadWirelessMapFromUrl(url, label, (bytes, stage) => {
        setOtaState((prev) => ({
          ...prev,
          status: stage,
          bytesReceived: bytes,
          message: stage === 'downloading' ? 'Downloading map pack…' : 'Indexing streets & structures…',
        }));
      });
      setSectorVersion((v) => v + 1);
      const now = Date.now();
      if (silent) {
        setLastAutoSaveAt(now);
        setAutoSaveState('saved');
      }
      setOtaState((prev) => {
        const next: OtaSyncState = {
          ...prev,
          status: 'saved',
          lastSyncedAt: now,
          message: `Synced ${sec.name} (${sec.roads.length} rds, ${sec.buildings.length} bldgs)`,
        };
        saveOtaSyncConfig({ autoSyncEnabled: next.autoSyncEnabled, url: next.configuredUrl, lastSyncedAt: now });
        return next;
      });
    } catch (err) {
      if (silent) setAutoSaveState('error');
      setOtaState((prev) => ({
        ...prev,
        status: 'error',
        message: silent ? 'Auto-save paused (offline or rate-limited)' : err instanceof Error ? err.message : 'Download failed',
      }));
    }
  }, [showToast]);

  // Restore offline waypoints, saved pins, custom 3D models, settings, and OTA maps
  useEffect(() => {
    loadOfflineRecord<PersistedOfflineBundle>('trek_bundle').then((saved) => {
      if (saved?.waypoints?.length) setTrekWaypoints(saved.waypoints);
      if (saved?.calibration) setCalibration(saved.calibration);
    });
    loadOfflineRecord<SavedLocationPin[]>('saved_pins_v1').then((pins) => {
      if (pins?.length) setSavedPins(pins);
    });
    loadOfflineRecord<ActionButtonBinding>('action_binding_v1').then((b) => {
      if (b) setActionBinding(b);
    });
    restoreCustomModels3D().then((restored) => {
      if (restored.length > 0) setModel3dVersion((v) => v + 1);
    });

    (async () => {
      const restored = await restoreSavedOtaSectors();
      if (restored.length > 0) setSectorVersion((v) => v + 1);
      const cfg = await loadOtaSyncConfig();
      setOtaState((prev) => ({
        ...prev,
        autoSyncEnabled: cfg.autoSyncEnabled,
        configuredUrl: cfg.url,
        lastSyncedAt: cfg.lastSyncedAt,
        message: restored.length > 0 ? `${restored.length} offline sector(s) ready` : '',
      }));
      if (cfg.autoSyncEnabled && cfg.url && typeof navigator !== 'undefined' && navigator.onLine !== false) {
        const alreadyHasMoab = restored.some((s) => s.id === 'moab_ota_pack');
        if (!alreadyHasMoab || cfg.url !== './samples/moab-arches-advosm.json') {
          await handleDownloadOtaUrl(cfg.url);
        }
      }
    })();
  }, [handleDownloadOtaUrl]);

  // Restore street/signage/alert/imagery preferences and offline caches
  useEffect(() => {
    loadOfflineRecord<boolean>('auto_load_streets_v1').then((v) => {
      if (v !== null) setAutoLoadStreets(Boolean(v));
    });
    loadOfflineRecord<boolean>('auto_signage_v1').then((v) => {
      if (v !== null) setAutoSignage(Boolean(v));
    });
    loadOfflineRecord<boolean>('auto_imagery_v1').then((v) => {
      if (v !== null) setAutoImagery(Boolean(v));
    });
    loadOfflineRecord<'USGS_3DEP' | 'USGS_TOPO' | 'USGS_RELIEF' | 'OPENTOPOMAP'>('topo_source_v1').then((v) => {
      if (v) setTopoSource(v);
    });
    loadOfflineRecord<JcvSettings>('jcv_settings_v1').then((v) => {
      if (v) setJcvSettings((current) => ({ ...current, ...v, triggerDistanceMi: Math.max(0.25, Math.min(5, v.triggerDistanceMi ?? 2)) }));
    }).finally(() => { jcvPrefsLoadedRef.current = true; });
    loadOfflineRecord<number>('police_lookahead_mi_v1').then((v) => {
      if (typeof v === 'number' && Number.isFinite(v)) setPoliceLookaheadMiles(Math.max(0, Math.min(50, v)));
    });
    loadOfflineRecord<AlertRelaySettings>('alert_relay_v1').then((v) => {
      if (v) setAlertRelay({ ...DEFAULT_ALERT_RELAY_SETTINGS, ...v });
    });
    loadCachedSignage().then((pts) => {
      setSignagePoints(pts);
      setSignageMsg(pts.length > 0 ? `${pts.length} signals / stops / turnarounds available offline` : 'Signage not downloaded yet');
    });
    void loadCachedMedianCrossovers().then((local) => {
      if (local.length) setMedianCrossovers(local);
      return syncMedianCrossoversWithServer([]).then((merged) => {
        if (merged.length) setMedianCrossovers(merged);
      });
    });
    loadCachedCommunityAlerts().then((a) => {
      setAlerts(a);
      if (a.length) setAlertSyncMsg(`${a.length} cached community report${a.length === 1 ? '' : 's'}`);
    });
    loadOfflineRecord<number>('forward_lookahead_mi_v1').then((v) => {
      if (typeof v === 'number' && Number.isFinite(v)) setForwardLookaheadMiles(Math.max(1, Math.min(30, v)));
    });
    loadOfflineRecord<number>('nav_orbit_sec_v1').then((v) => {
      if (typeof v === 'number' && Number.isFinite(v)) setNavOrbitSec(Math.max(0, Math.min(20, Math.round(v))));
    });
    loadOfflineRecord<{ enabled: boolean; intervalSec: number }>('fuzzy_nav_v1').then((v) => {
      if (v && typeof v.enabled === 'boolean') setFuzzyNavEnabled(v.enabled);
      if (v && typeof v.intervalSec === 'number' && Number.isFinite(v.intervalSec)) {
        setFuzzyNavIntervalSec(Math.max(5, Math.min(120, Math.round(v.intervalSec))));
      }
    });
    loadOfflineRecord<GasPriceSettings>('gas_settings_v1').then((v) => {
      if (v && v.grade && typeof v.radiusMi === 'number') setGasSettings(v);
    });
    void preloadGeocoderCache();
    void preloadCachedOsmRoutes();
    void getPendingOutboxCount().then(setPendingAlertsCount);
    countCachedTiles().then(setImageryCount).catch(() => undefined);

    const onOnline = () => {
      void flushPendingAlerts().then((r) => {
        setPendingAlertsCount(r.remaining);
        if (r.sent > 0) showToast(`Uploaded ${r.sent} queued hazard report(s)`);
      });
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist street/signage/imagery/relay/lookahead toggles
  useEffect(() => {
    void saveOfflineRecord('auto_load_streets_v1', autoLoadStreets);
  }, [autoLoadStreets]);
  useEffect(() => {
    void saveOfflineRecord('auto_signage_v1', autoSignage);
  }, [autoSignage]);
  useEffect(() => {
    void saveOfflineRecord('auto_imagery_v1', autoImagery);
  }, [autoImagery]);
  useEffect(() => {
    void saveOfflineRecord('topo_source_v1', topoSource);
  }, [topoSource]);
  useEffect(() => {
    if (!jcvPrefsLoadedRef.current) return;
    void saveOfflineRecord('jcv_settings_v1', jcvSettings);
  }, [jcvSettings]);
  useEffect(() => {
    void saveOfflineRecord('police_lookahead_mi_v1', policeLookaheadMiles);
  }, [policeLookaheadMiles]);
  useEffect(() => {
    void saveOfflineRecord('forward_lookahead_mi_v1', forwardLookaheadMiles);
  }, [forwardLookaheadMiles]);
  useEffect(() => {
    void saveOfflineRecord('nav_orbit_sec_v1', navOrbitSec);
  }, [navOrbitSec]);
  useEffect(() => {
    void saveOfflineRecord('fuzzy_nav_v1', { enabled: fuzzyNavEnabled, intervalSec: fuzzyNavIntervalSec });
  }, [fuzzyNavEnabled, fuzzyNavIntervalSec]);
  useEffect(() => {
    void saveOfflineRecord('alert_relay_v1', alertRelay);
  }, [alertRelay]);

  // Only the canvas clock animates the eye; the 4,000-line watch UI does not rerender per frame.
  useEffect(() => {
    if (!navOrbit) return;
    const timer = window.setTimeout(stopOrbit, Math.max(0, navOrbit.endsAt - performance.now()) + 70);
    return () => window.clearTimeout(timer);
  }, [navOrbit, stopOrbit]);
  const previewDestination = useCallback(() => {
    const target = routeDestination(route);
    if (!target) return;
    if (navOrbit) { stopOrbit(); return; }
    const previous = viewOrientation;
    orbitRestore.current = () => setViewOrientation(previous);
    setViewOrientation('3D_DRIVE');
    const now = performance.now();
    setNavOrbit({ ...target, startedAt: now, endsAt: now + (navOrbitSec || 7) * 1000 });
  }, [route, navOrbit, stopOrbit, viewOrientation, navOrbitSec]);
  useEffect(() => {const dest=routeDestination(route);if(navOrbit&&(!dest||dest.destLat!==navOrbit.destLat||dest.destLon!==navOrbit.destLon||viewOrientation!=='3D_DRIVE'))stopOrbit();},[route,navOrbit,viewOrientation,stopOrbit]);

  // Poll the community hazard relay at the user-chosen cadence (5s…120s). Off by default.
  useEffect(() => {
    if (!alertRelay.enabled) {
      setAlertSyncMsg('Community relay off');
      return;
    }
    let cancelled = false;
    const tick = async () => {
      const res = await pollCommunityAlerts(alertRelay, lastAlertPollRef.current);
      if (cancelled) return;
      lastAlertPollRef.current = Date.now();
      setAlerts((prev) => {
        const prevIds = new Set(prev.map((a) => a.id));
        const fresh = res.alerts.filter((a) => !prevIds.has(a.id));
        if (fresh.length > 0 && alertRelay.aodOverride) {
          setAlertFlashUntil(Date.now() + 20000);
          showToast(`⚠ ${fresh[0].title}${fresh.length > 1 ? ` +${fresh.length - 1} more` : ''}`);
        }
        return res.alerts;
      });
      setAlertSyncMsg(res.message);
    };
    void tick();
    // If any live community hazard is in the forward cone, bump cadence to 5s regardless of the configured interval;
    // otherwise poll at the user's chosen rate (5s…120s). This is the "override when something pops up" behavior.
    const p0 = semiRef.current;
    const hdgRad = (p0.headingDeg * Math.PI) / 180;
    const aheadNow = alerts.filter((a) => {
      const dLat = (a.lat - p0.estLat) * 111320;
      const dLon = (a.lon - p0.estLon) * 111320 * Math.cos((p0.estLat * Math.PI) / 180);
      const dist = Math.hypot(dLat, dLon);
      if (dist > 1600) return false;
      if (p0.speedMps < 3) return dist < 900;
      const brg = Math.atan2(dLon, dLat);
      return Math.abs(((brg - hdgRad + Math.PI * 3) % (Math.PI * 2)) - Math.PI) < Math.PI / 2.6;
    }).length;
    const effectivePollSec = aheadNow > 0 ? Math.min(alertRelay.pollIntervalSec, 5) : Math.max(5, alertRelay.pollIntervalSec);
    const id = window.setInterval(tick, effectivePollSec * 1000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alertRelay.enabled, alertRelay.pollIntervalSec, alertRelay.channel, alertRelay.stateCode, alertRelay.cityName, alertRelay.privateKey, alertRelay.aodOverride, alerts]);

  // Forecast bounded high-detail areas along the actual route to the visible horizon.
  // Navigation mode always runs (even if the manual toggle is off); the signed
  // overview remains visible at range; public map services are not a bulk CDN.
  useEffect(() => {
    const isRouting = navActive && !!route && route.pointCount > 1;
    if (!autoLoadStreets && !isRouting) return;
    let disposed = false;
    const covered = (lat: number, lon: number) => hasMappedSectorAt(lat, lon) || ROAD_PACKS.some(p => inRoadBox(p.bbox, lat, lon));
    const tick = async () => {
      const now = Date.now();
      if (disposed || document.hidden || navigator.onLine === false || semiRef.current.gpsBlackout || forwardBusyRef.current || now < forwardRetryAtRef.current) return;
      const s = semiRef.current, k = kinematicsRef.current;
      const focus = !followUser ? (pan3d ?? { lat: centerLat, lon: centerLon }) : k;
      if (followUser && !simActive && !firstFixRef.current && !isRouting) return;
      const lookKm = Math.min(isSeries6LowRam ? 18 : 36, Math.max(4, forwardLookaheadMiles * 1.60934,
        viewOrientation === '3D_DRIVE' ? (isSeries6LowRam ? 14 : 20) : 4, (simPaused ? 0 : (k.effectiveSpeedMps ?? k.speedMps)) * 26 / 1000));
      const along = simActive ? simAlongKmRef.current : route?.polyline[Math.max(0, Math.min(route.pointCount-1,hintSegRef.current))*4+3] ?? 0;
      const stations = isRouting && followUser ? corridorStations(route!, along, lookKm, isSeries6LowRam ? 21 : 39) : [
        { ...focus, aheadKm: 0 }, { ...destinationPoint(focus.lat, focus.lon, 650, s.headingDeg), aheadKm: 0.65 },
        { ...destinationPoint(focus.lat, focus.lon, 1600, s.headingDeg), aheadKm: 1.6 },
      ];
      const identity = (p: {lat: number; lon: number}) => `${Math.round(p.lat*80)}:${Math.round(p.lon*80)}`;
      const pending = stations.filter(p => !covered(p.lat,p.lon));
      const target = pending.find(p => !forwardTileCheckedRef.current.has(identity(p)));
      // Probes do not certify continuous coverage between sample points.
      setForwardStatus({ enabled: true, lookaheadMiles: lookKm * 0.621371, active: Boolean(target), tilesAheadCovered: stations.length-pending.length,
        tilesAheadNeeded: pending.length, forwardReadyMiles: (pending[0]?.aheadKm ?? stations.at(-1)?.aheadKm ?? 0)*0.621371,
        lastForwardTarget: target ? `Next sampled area +${(target.aheadKm*0.621371).toFixed(1)} mi` : 'Available route samples checked', lastError: null });
      // Force fast automatic horizon prefilling in navigation mode; wider ~5 km boxes on Ultra fill rural/highway horizons cleanly.
      const throttleMs = isRouting ? 4500 : 10000;
      if (!target || now - lastStreetRequest.current < throttleMs) return;
      forwardBusyRef.current = true; lastStreetRequest.current = now;
      setAutoSaveState('saving');
      try {
        const halfSpan = isSeries6LowRam ? 0.014 : 0.022;
        await handleDownloadOtaUrl(buildLiveOsmBboxUrl(target.lat,target.lon,halfSpan), `On route ${target.lat.toFixed(3)}, ${target.lon.toFixed(3)}`, true);
        if (covered(target.lat,target.lon)) {
          forwardTileCheckedRef.current.add(identity(target));
          if (forwardTileCheckedRef.current.size > 112) forwardTileCheckedRef.current.delete(forwardTileCheckedRef.current.values().next().value!);
        } else forwardRetryAtRef.current = Date.now() + 24_000;
      } finally { forwardBusyRef.current = false; }
    };
    const kick = window.setTimeout(() => void tick(), 650);
    const cadence = simActive && !simPaused ? 3000 : navActive ? 4000 : 6500;
    const timer = window.setInterval(() => void tick(), cadence);
    return () => { disposed = true; window.clearTimeout(kick); window.clearInterval(timer); };
  }, [autoLoadStreets, navActive, simActive, simPaused, route, followUser, pan3d, centerLat, centerLon, viewOrientation, isSeries6LowRam, forwardLookaheadMiles, handleDownloadOtaUrl]);

  // Sign freshness is independent of street coverage/download success. Cache mapped marks even
  // when the streets under them were present out of the box. At most one small corridor query per sweep.
  useEffect(() => {
    if (!autoSignage) return;
    const controller = new AbortController();
    const sweep = signSweep.current;
    const tick = async () => {
      const now = Date.now();
      if (controller.signal.aborted || sweep.busy || now < sweep.requestAfter || document.hidden || !navigator.onLine) return;
      if (!simActive && !firstFixRef.current && followUser && !navActive) return;
      const k = kinematicsRef.current;
      const focus = followUser ? {lat:k.lat,lon:k.lon} : (pan3d ?? {lat:centerLat,lon:centerLon});
      const along = simActive ? simAlongKmRef.current : route?.polyline[Math.max(0, Math.min(route.pointCount-1,hintSegRef.current))*4+3] ?? 0;
      const lead = simPaused ? 0 : Math.min(4, (k.effectiveSpeedMps ?? k.speedMps) * 13 / 1000);
      const centres = navActive && route && route.pointCount > 1 && followUser
        ? [focus, routePointAt(route, along + Math.max(2.1, lead)), routePointAt(route, along + Math.max(4.2, lead + 2.4))] : [focus];
      const selected = new Map<string, typeof focus>();
      for (const point of centres) {
        const key = `${Math.round(point.lat/0.021)}:${Math.round(point.lon/0.021)}`;
        if ((sweep.areas.get(key) ?? 0) < now) selected.set(key, point);
      }
      if (!selected.size) return;
      sweep.busy = true; sweep.requestAfter = now + 9_000;
      setSignageBusy(true);
      try {
        const result = await fetchRouteSignage([...selected.values()], 1850, controller.signal);
        if (controller.signal.aborted) return;
        for (const key of selected.keys()) sweep.areas.set(key, now + 4 * 60 * 60_000);
        while (sweep.areas.size > 96) sweep.areas.delete(sweep.areas.keys().next().value!);
        setSignagePoints(result.points);
        setSignageMsg(`${result.total} cached mapped signs · sampled route areas checked`);
      } catch { if (!controller.signal.aborted) setSignageMsg('Sign provider unavailable · showing cached and bundled markers'); }
      finally { sweep.busy = false; setSignageBusy(false); }
    };
    const kick = window.setTimeout(() => void tick(), 300);
    const timer = window.setInterval(() => void tick(), 5000);
    return () => { controller.abort(); window.clearTimeout(kick); window.clearInterval(timer); };
  }, [autoSignage, simActive, simPaused, navActive, route, followUser, pan3d, centerLat, centerLon]);

  // Optional public topo downloads have their own pace; never delay normal on-screen raster loads.
  useEffect(() => {
    if (!autoImagery) return;
    let busy = false, last: {lat:number;lon:number} | null = null;
    const timer = window.setInterval(() => {
      if (busy || document.hidden || !navigator.onLine) return;
      const k = kinematicsRef.current;
      if (last && haversineKm(last.lat,last.lon,k.lat,k.lon) < 1.5) return;
      last = {lat:k.lat,lon:k.lon}; busy = true;
      void prefetchTilesAround(topoSource === 'OPENTOPOMAP' ? 'USGS_RELIEF' : topoSource,k.lat,k.lon,0.006,isSeries6LowRam)
        .then(() => countCachedTiles().then(setImageryCount)).catch(() => undefined).finally(() => { busy = false; });
    }, 32_000);
    return () => window.clearInterval(timer);
  }, [autoImagery, topoSource, isSeries6LowRam]);

  useEffect(() => {
    pdrRef.current.setBaseStrideMeters(calibration.strideLengthM);
    saveOfflineRecord<PersistedOfflineBundle>('trek_bundle', { waypoints: trekWaypoints, calibration });
  }, [trekWaypoints, calibration]);

  useEffect(() => {
    saveOfflineRecord('saved_pins_v1', savedPins);
  }, [savedPins]);

  useEffect(() => {
    saveOfflineRecord('action_binding_v1', actionBinding);
  }, [actionBinding]);

  useEffect(() => {
    announcerRef.current.voiceEnabled = voiceOn;
  }, [voiceOn]);

  // Typography drives canvas labels; the sheet zoom uses the same value via CSS
  useEffect(() => {
    applyTypography(typography);
  }, [typography]);

  // Restore display preferences and terrain tiles, then persist changes (after load, so defaults never overwrite)
  useEffect(() => {
    loadOfflineRecord<DisplayPrefs>('display_prefs_v2')
      .then((p) => {
        if (!p) return;
        setMapTheme(p.mapTheme);
        setUiAppearance(p.uiAppearance);
        setTypography(p.typography);
        setForceAod(p.forceAod);
        setUnits(p.units);
        setShowContours(p.showContours);
        setUiOpacity(Math.max(30, Math.min(100, Number(p.uiOpacity ?? 100))));
      })
      .finally(() => {
        prefsLoadedRef.current = true;
      });
    void restoreDemFiles().then((n) => {
      if (n > 0) {
        tilePoolRef.current.clearAll();
        setSectorVersion((v) => v + 1);
      }
    });
    void restoreCachedTraffic().then((t) => {
      if (t.incidents.length) {
        setTrafficIncidents(t.incidents);
        setTrafficStatusMsg(t.statusMsg);
      }
    });
    void restoreCachedCameras().then((cams) => {
      if (cams.length) setRoadCameras(cams);
    });
  }, []);

  const refreshLiveFeeds = useCallback(async () => {
    setTrafficStatusMsg('Syncing NWS & DOT traffic / cameras…');
    const [tRes, cRes] = await Promise.all([fetchFreeLiveTraffic(), fetchLiveRoadCameras()]);
    setTrafficIncidents(tRes.incidents);
    setTrafficStatusMsg(tRes.statusMsg);
    if (cRes.cameras.length) setRoadCameras(cRes.cameras);
  }, []);

  useEffect(() => {
    if (!prefsLoadedRef.current) return;
    void saveOfflineRecord<DisplayPrefs>('display_prefs_v2', {
      mapTheme,
      uiAppearance,
      typography,
      forceAod,
      units,
      showContours,
      uiOpacity,
    });
  }, [mapTheme, uiAppearance, typography, forceAod, units, showContours, uiOpacity]);

  // Real Battery Status API (when exposed)
  useEffect(() => {
    const nav = navigator as unknown as {
      getBattery?: () => Promise<{ level: number; addEventListener: (e: string, cb: () => void) => void }>;
    };
    nav
      .getBattery?.()
      .then((b) => {
        setBatteryMeasured(true);
        setBatteryPct(Math.round(b.level * 100));
        b.addEventListener('levelchange', () => setBatteryPct(Math.round(b.level * 100)));
      })
      .catch(() => undefined);
  }, []);

  // WakeLock with automatic visibilitychange re-acquire + AOD burn-in shift
  useEffect(() => {
    let release: (() => Promise<void>) | null = null;
    const wantWake = navActive || isAodPowerMode(effectivePowerMode) || effectivePowerMode === 'ULTRATRAC';

    const acquire = () => {
      if (!wantWake) return;
      acquireWatchWakeLock().then((r) => {
        setWakeLockActive(r.active);
        release = r.release;
      });
    };

    if (wantWake) acquire();
    else setWakeLockActive(false);

    const onVis = () => {
      if (document.visibilityState === 'visible' && wantWake) acquire();
    };
    document.addEventListener('visibilitychange', onVis);

    let shiftId: number | undefined;
    if (isAodPowerMode(effectivePowerMode)) {
      let t = 0;
      shiftId = window.setInterval(() => {
        t++;
        setAodOffset({ x: Math.round(Math.sin(t * 0.9)), y: Math.round(Math.cos(t * 0.7)) });
      }, 10000);
    } else {
      setAodOffset({ x: 0, y: 0 });
    }

    return () => {
      document.removeEventListener('visibilitychange', onVis);
      release?.();
      if (shiftId) window.clearInterval(shiftId);
    };
  }, [effectivePowerMode, navActive]);

  // ---------------- LIVE WATCHOS LOCATION & KINEMATICS ----------------
  const pushLiveKinematics = useCallback(
    (lat: number, lon: number, ele: number, headingDeg: number, speedMps: number, effectiveSpeedMps?: number) => {
      const prevK = kinematicsRef.current;
      const dt = Math.max(0.02, (performance.now() - prevK.updatedAtMs) / 1000);
      const dH = ((headingDeg - prevK.headingDeg + 540) % 360) - 180;
      kinematicsRef.current = {
        lat,
        lon,
        ele,
        headingDeg,
        speedMps,
        effectiveSpeedMps: effectiveSpeedMps ?? speedMps,
        turnRateDegPerSec: Math.max(-60, Math.min(60, dH / dt)),
        updatedAtMs: performance.now(),
      };
    },
    []
  );

  // Fuzzy nav: every interval, map-match GPS onto the active route if the nearest
  // point is inside the GPS error diameter. Skips sim, orbit, Direct, and Trek.
  useEffect(() => {
    if (!fuzzyNavEnabled || !navActive || !route || route.kind === 'DIRECT' || simActive || navOrbit) return;
    if (route.profile === 'TOPO_TREK') return;
    const intervalMs = Math.max(5, Math.min(120, fuzzyNavIntervalSec)) * 1000;
    const tick = () => {
      const s = semiRef.current;
      const snap = fuzzySnapOnRoute(route, s.estLat, s.estLon, hintSegRef.current, s.driftRadiusM);
      if (!snap) return;
      hintSegRef.current = snap.segIdx;
      pushLiveKinematics(snap.lat, snap.lon, s.estEle, s.headingDeg, s.speedMps);
      setSemiGps((p) => ({ ...p, estLat: snap.lat, estLon: snap.lon }));
    };
    tick();
    const id = window.setInterval(tick, intervalMs);
    return () => window.clearInterval(id);
  }, [fuzzyNavEnabled, fuzzyNavIntervalSec, navActive, route, simActive, navOrbit, pushLiveKinematics]);

  const handleFix = useCallback(
    (fix: LiveFix, demo = false) => {
      if (!demo && simSessionRef.current) return;
      gpsFreshAtRef.current = Date.now();
      if (!demo) lastRealFixAtRef.current = Date.now();
      const prev = semiRef.current;
      if (!demo && typeof fix.altitudeM === 'number') altitudeTrendRef.current.push(fix.lat, fix.lon, fix.altitudeM);

      const ac = autoCalRef.current;
      if (fix.speedMps > 0.6 && fix.speedMps < 2.6 && fix.accuracyM <= 20) {
        if (!ac) autoCalRef.current = { lat: fix.lat, lon: fix.lon, steps: prev.sessionSteps };
        else {
          const dM = haversineKm(ac.lat, ac.lon, fix.lat, fix.lon) * 1000;
          const steps = prev.sessionSteps - ac.steps;
          if (dM >= 120 && steps >= 80) {
            const stride = dM / steps;
            if (stride > 0.4 && stride < 1.4) {
              setCalibration((c) => ({
                ...c,
                isCalibrated: true,
                strideLengthM: Math.round((c.strideLengthM * 0.7 + stride * 0.3) * 1000) / 1000,
                calibratedSpeedMps: Math.round((c.calibratedSpeedMps * 0.7 + fix.speedMps * 0.3) * 100) / 100,
                confidencePct: Math.min(96, c.confidencePct + 1),
                lastCalibratedAt: Date.now(),
              }));
            }
            autoCalRef.current = { lat: fix.lat, lon: fix.lon, steps: prev.sessionSteps };
          }
        }
      } else autoCalRef.current = null;

      const useCourse = fix.courseDeg !== null && fix.speedMps > 0.6;
      const nextHdg = useCourse ? Math.round(fix.courseDeg!) : prev.headingDeg;
      const nextEle = fix.altitudeM ?? sampleOfflineElevationMeters(fix.lat, fix.lon);
      pushLiveKinematics(fix.lat, fix.lon, nextEle, nextHdg, fix.speedMps);

      setSemiGps((p) => ({
        ...p,
        estLat: fix.lat,
        estLon: fix.lon,
        estEle: nextEle,
        headingDeg: nextHdg,
        headingSource: useCourse ? 'GPS_COG' : p.headingSource,
        speedMps: Math.round(fix.speedMps * 10) / 10,
        driftRadiusM: Math.max(3, fix.accuracyM),
        stepsSinceLastFix: 0,
        distanceSinceLastFixM: 0,
      }));

      if (trailRef.current.push(fix.lat, fix.lon, fix.speedMps)) setBreadcrumbVersion((v) => v + 1);
      if (!demo && !firstFixRef.current) {
        firstFixRef.current = true;
        setFollowUser(true);
        // If live GPS places user far from the initial Golden CO boot demo before they chose a route,
        // pause the boot demo banner and seed a local starting route right at their measured position
        // so the starting view has roads and a visible route path instead of a Golden banner 1,000+ mi away.
        if (!userInitiatedRouteRef.current && haversineKm(fix.lat, fix.lon, defaultDemo.from.lat, defaultDemo.from.lon) > 25) {
          setNavActive(false);
          const localAhead = destinationPoint(fix.lat, fix.lon, 4800, nextHdg);
          const localRoute = buildCoordinateRoute(
            { lat: fix.lat, lon: fix.lon, headingDeg: nextHdg },
            { lat: localAhead.lat, lon: localAhead.lon, label: 'Local Corridor Ahead' },
            'AUTO_FAST',
            ['USA_East', 'USA_Central', 'USA_West'],
            DEFAULT_JJ_LAB_ROUTING,
          );
          if (localRoute && localRoute.pointCount >= 2) setRoute(localRoute);
        }
      }
      if (!demo && Date.now() - lastPosSaveRef.current > 60000) {
        lastPosSaveRef.current = Date.now();
        saveOfflineRecord('last_pos', { lat: fix.lat, lon: fix.lon, ele: nextEle });
      }
    },
    [pushLiveKinematics, defaultDemo.from.lat, defaultDemo.from.lon]
  );

  const gps = useLiveLocation({ enabled: (gpsRequested || navActive) && !semiGps.gpsBlackout && !simActive, powerMode: effectivePowerMode, onFix: handleFix });
  const requestGps = useCallback(() => { setGpsRequested(true); gps.restart(); }, [gps.restart]);

  // AOD hazard flash expiry — cheap 2 Hz watchdog
  useEffect(() => {
    if (alertFlashUntil <= Date.now()) return;
    const id = window.setInterval(() => {
      setAlertFlashUntil((t) => (t > Date.now() ? t : 0));
    }, 2000);
    return () => window.clearInterval(id);
  }, [alertFlashUntil]);

  // ---------------- 1Hz Live Energy & Speed Stats Accumulator ----------------
  const powerSpecs = useMemo(
    () =>
      getPowerSpecs(
        effectivePowerMode,
        hardwareProfile,
        semiGps.gpsBlackout,
        batteryPct,
        viewOrientation === '3D_DRIVE'
      ),
    [effectivePowerMode, hardwareProfile, semiGps.gpsBlackout, batteryPct, viewOrientation]
  );

  useEffect(() => {
    const id = window.setInterval(() => {
      const spd = semiRef.current.speedMps;
      const isMoving = spd > 0.35;
      const distStepKm = isMoving ? (spd / 1000) : 0;
      const watchMwhStep = powerSpecs.estimatedPowerMw / 3600;
      // Realistic EV / Vehicle consumption model (Wh/mi scales with aero drag v^2)
      const mph = spd * 2.23694;
      const instWhPerMi = isMoving ? 215 + Math.max(0, mph - 35) * 2.4 : 0;
      const vehWhStep = distStepKm * 0.621371 * instWhPerMi;

      setTripAcc((prev) => ({
        sessionSec: prev.sessionSec + 1,
        movingSec: prev.movingSec + (isMoving ? 1 : 0),
        stoppedSec: prev.stoppedSec + (isMoving ? 0 : 1),
        distanceKm: prev.distanceKm + distStepKm,
        maxSpeedMps: Math.max(prev.maxSpeedMps, spd),
        watchEnergyMwh: prev.watchEnergyMwh + watchMwhStep,
        vehicleTotalWh: prev.vehicleTotalWh + vehWhStep,
      }));
    }, 1000);
    return () => window.clearInterval(id);
  }, [powerSpecs.estimatedPowerMw]);

  // ---------------- IMU dead reckoning ----------------
  useEffect(() => {
    const s = pdrRef.current;
    const offStep = s.onStep((ev) => {
      if (simSessionRef.current) return;
      const gpsFresh = Date.now() - gpsFreshAtRef.current < GPS_FRESH_MS;
      setSemiGps((prev) => {
        if (gpsFresh && !prev.gpsBlackout && !simActive) {
          return { ...prev, sessionSteps: prev.sessionSteps + 1 };
        }
        const pr = propagateDeadReckoning(prev.estLat, prev.estLon, ev.estimatedStepMeters, prev.headingDeg, prev.driftRadiusM, calibration.isCalibrated);
        const ele = sampleOfflineElevationMeters(pr.lat, pr.lon);
        const spd = Math.round((ev.instantCadenceSpm / 60) * ev.estimatedStepMeters * 100) / 100;
        pushLiveKinematics(pr.lat, pr.lon, ele, prev.headingDeg, spd);
        return {
          ...prev,
          estLat: pr.lat,
          estLon: pr.lon,
          estEle: ele,
          speedMps: spd,
          sessionSteps: prev.sessionSteps + 1,
          stepsSinceLastFix: prev.stepsSinceLastFix + 1,
          distanceSinceLastFixM: Math.round((prev.distanceSinceLastFixM + ev.estimatedStepMeters) * 10) / 10,
          driftRadiusM: pr.newDriftM,
        };
      });
    });
    const offHeading = s.onHeading((deg) => {
      if (simSessionRef.current) return;
      setSemiGps((prev) => {
        if (prev.headingSource === 'GPS_COG' && prev.speedMps > 1.2 && Date.now() - gpsFreshAtRef.current < GPS_FRESH_MS) return prev;
        if (Math.abs(((deg - prev.headingDeg + 540) % 360) - 180) < 1.5) return prev;
        pushLiveKinematics(prev.estLat, prev.estLon, prev.estEle, deg, prev.speedMps);
        return { ...prev, headingDeg: deg, headingSource: 'COMPASS_IMU' };
      });
    });
    return () => {
      offStep();
      offHeading();
    };
  }, [calibration.isCalibrated, simActive, pushLiveKinematics]);

  useEffect(() => {
    if (!semiGps.paceAutoWalk) return;
    const period = Math.max(340, Math.round((calibration.strideLengthM / Math.max(0.4, calibration.calibratedSpeedMps)) * 1000));
    const id = window.setInterval(() => pdrRef.current.injectSimulatedStep(2.2), period);
    return () => window.clearInterval(id);
  }, [semiGps.paceAutoWalk, calibration.strideLengthM, calibration.calibratedSpeedMps]);

  // ---------------- 20Hz Route Physics Demo Engine ----------------
  const sampleRouteAtKm = useCallback((r: ComputedRoute, alongKm: number) => {
    const poly = r.polyline;
    const n = r.pointCount;
    // Cumulative distance is monotone: a binary search avoids rescanning an
    // entire long itinerary on every animation frame (particularly at Mach 1).
    let lo = 1, hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (poly[mid * 4 + 3] < alongKm) lo = mid + 1;
      else hi = mid;
    }
    const i = Math.max(0, Math.min(n - 2, lo - 1));
    const a = poly[i * 4 + 3];
    const b = poly[(i + 1) * 4 + 3];
    const t = b > a ? Math.min(1, Math.max(0, (alongKm - a) / (b - a))) : 1;
    const lat = poly[i * 4] + (poly[(i + 1) * 4] - poly[i * 4]) * t;
    const lon = poly[i * 4 + 1] + (poly[(i + 1) * 4 + 1] - poly[i * 4 + 1]) * t;
    const rawPolyEle = poly[i * 4 + 2] + (poly[(i + 1) * 4 + 2] - poly[i * 4 + 2]) * t;
    const demEle = sampleOfflineElevationMeters(lat, lon);
    const ele = rawPolyEle > 0.5 ? rawPolyEle : demEle;
    const course = initialBearingDeg(poly[i * 4], poly[i * 4 + 1], poly[(i + 1) * 4], poly[(i + 1) * 4 + 1]);

    // Determine road-class speed limit from the active maneuver (Interstate vs US route vs State Route vs local street)
    let activeRoadTag = '';
    let nextTurnDistM = Infinity;
    let nextTurnSeverity = 0;
    for (let mIdx = 0; mIdx < r.maneuvers.length; mIdx++) {
      const m = r.maneuvers[mIdx];
      if (m.cumulativeDistanceKm <= alongKm + 0.01) {
        activeRoadTag = `${m.shieldRef ?? ''} ${m.roadName ?? ''}`.trim();
      } else {
        nextTurnDistM = (m.cumulativeDistanceKm - alongKm) * 1000;
        nextTurnSeverity =
          m.turnType === 'UTURN'
            ? 1.0
            : m.turnType === 'LEFT' || m.turnType === 'RIGHT' || m.turnType === 'ARRIVE'
              ? 0.85
              : m.turnType === 'SLIGHT_LEFT' || m.turnType === 'SLIGHT_RIGHT'
                ? 0.55
                : 0.2;
        break;
      }
    }

    let baseMps = 21.5; // ~48 mph default arterial
    if (r.profile === 'TOPO_TREK') baseMps = 1.5;
    else if (r.profile === 'ADV_OVERLAND') baseMps = 15.2;
    else if (/\bI[- ]?\d+\b/i.test(activeRoadTag)) baseMps = 32.6; // ~73 mph Interstate
    else if (/\bUS[- ]?\d+\b/i.test(activeRoadTag)) baseMps = 27.7; // ~62 mph US Highway
    else if (/\b(SR|SH|CO|OH|WV|VA|CA|TX|NY|PA|FL|NC|GA|MI|IL|HWY|RTE)[- ]?\d+\b/i.test(activeRoadTag)) baseMps = 22.8; // ~51 mph State Route
    else if (/\b(BLVD|BOULEVARD|PKWY|PARKWAY|AVE|AVENUE)\b/i.test(activeRoadTag)) baseMps = 18.8; // ~42 mph Boulevard
    else if (activeRoadTag.length > 0) baseMps = 15.6; // ~35 mph City Street
    else if (r.totalDistanceKm > 200) baseMps = 30.8;

    // Multi-horizon curve lookahead (45 m, 110 m, 200 m) + upcoming maneuver braking envelope
    let maxTurnAngle = 0;
    for (const stepAhead of [1, 2, 4]) {
      const lookIdx = Math.min(n - 2, i + stepAhead);
      const futureCourse = initialBearingDeg(
        poly[lookIdx * 4],
        poly[lookIdx * 4 + 1],
        poly[(lookIdx + 1) * 4],
        poly[(lookIdx + 1) * 4 + 1],
      );
      const ang = Math.abs(((futureCourse - course + 540) % 360) - 180);
      if (ang > maxTurnAngle) maxTurnAngle = ang;
    }
    const cornerFactor = maxTurnAngle > 55 ? 0.38 : maxTurnAngle > 32 ? 0.62 : maxTurnAngle > 16 ? 0.82 : 1.0;
    let targetMps = baseMps * cornerFactor;

    if (nextTurnDistM < 320 && nextTurnSeverity >= 0.5) {
      const cornerEntryMps = nextTurnSeverity >= 0.85 ? 9.4 : 14.5; // ~21 mph for 90-deg turn, ~32 mph for ramp
      const decelEnvelopeMps = Math.sqrt(cornerEntryMps * cornerEntryMps + 2 * 2.4 * Math.max(0, nextTurnDistM - 18));
      targetMps = Math.min(targetMps, decelEnvelopeMps);
    }

    // Measure local road grade (%) over a 60 m chord so speed, throttle, brake, and MPG respond to real hills
    const aheadPt = destinationPoint(lat, lon, 35, course);
    const behindPt = destinationPoint(lat, lon, 25, (course + 180) % 360);
    const eleAhead = sampleOfflineElevationMeters(aheadPt.lat, aheadPt.lon);
    const eleBehind = sampleOfflineElevationMeters(behindPt.lat, behindPt.lon);
    const gradePct = Math.max(-14, Math.min(14, ((eleAhead - eleBehind) / 60) * 100));

    // Natural cruise modulation from road grade + gentle traffic/terrain rhythm so speed & RPM are never frozen
    if (r.profile !== 'TOPO_TREK') {
      const gradeSpeedDelta = -gradePct * 0.28;
      const rhythmDelta = Math.sin(alongKm * 3.7) * 1.35 + Math.cos(alongKm * 1.4) * 0.85;
      targetMps = Math.max(6.5, targetMps + gradeSpeedDelta + rhythmDelta);
    }

    return { lat, lon, ele, course, realisticMps: targetMps, gradePct };
  }, []);

  useEffect(() => {
    if (!simActive || simPaused || !route || route.pointCount < 2) return;
    let lastTick = performance.now();
    let lastHudSync = lastTick;
    let lastPositionSync = lastTick;
    let lastWrongTurnSync = lastTick;
    let rafId = 0;

    const tick = (now: number) => {
      // Advance on the display clock; after a background tab or expensive frame,
      // cap catch-up to 50 ms instead of teleporting the scene across the map.
      const dt = Math.min(0.05, Math.max(0, (now - lastTick) / 1000));
      lastTick = now;
      if (document.hidden || dt <= 0) {
        rafId = window.requestAnimationFrame(tick);
        return;
      }

      if (wrongTurnStepsRef.current > 0) {
        if (now - lastWrongTurnSync < 50) {
          rafId = window.requestAnimationFrame(tick);
          return;
        }
        lastWrongTurnSync = now;
        wrongTurnStepsRef.current--;
        const cur = kinematicsRef.current;
        const veerBrg = (cur.headingDeg + 78) % 360;
        const deviated = destinationPoint(cur.lat, cur.lon, 28, veerBrg);
        pushLiveKinematics(deviated.lat, deviated.lon, cur.ele, veerBrg, 16);
        handleFix({
          lat: deviated.lat,
          lon: deviated.lon,
          rawLat: deviated.lat,
          rawLon: deviated.lon,
          accuracyM: 4,
          altitudeM: Math.round(cur.ele),
          speedMps: 16,
          courseDeg: veerBrg,
          timestamp: Date.now(),
        }, true);
        rafId = window.requestAnimationFrame(tick);
        return;
      }

      const sample0 = sampleRouteAtKm(route, simAlongKmRef.current);
      let effectiveSpeedMps = sample0.realisticMps;
      let tickThrottle = 0;
      let tickBrake = 0;
      if (driveModeRef.current) {
        // Drive mode (WASD): top speed 1000 mph (447.04 m/s); progressive accel so low speeds stay smooth and
        // holding W ramps cleanly through highway -> Mach 1 (343 m/s) -> 1000 mph! S brakes proportionally.
        const keys = driveKeysRef.current;
        const curV = driveSpeedRef.current;
        const maxV = 447.04; // 1000 mph
        const accel = keys.has('w')
          ? Math.max(5.5, curV * 0.55)
          : keys.has('s')
            ? -Math.max(12, curV * 0.95)
            : -Math.max(0.45, curV * 0.06);
        driveSpeedRef.current = Math.max(0, Math.min(maxV, curV + accel * dt));
        effectiveSpeedMps = driveSpeedRef.current;
        tickThrottle = keys.has('w') ? 1 : 0;
        tickBrake = keys.has('s') ? 1 : 0;
        const laneLayout = driveLaneLayoutRef.current;
        // Lanes come from the same OSM evidence as the JCV; legacy ±2 × 3.6 m only when no lane data exists.
        const laneTarget = laneLayout ? laneCentreOffsetM(driveLaneIdxRef.current, laneLayout) : driveLaneRef.current * 3.6;
        driveLaneOffsetRef.current += (laneTarget - driveLaneOffsetRef.current) * Math.min(1, dt * 3);
      } else {
        const desiredMps = simSpeedMult === -1
          ? cornerInputs.demoTopMph === null ? sample0.realisticMps : cornerInputs.demoTopMph * 0.44704
          : simSpeedMult <= 0 ? sample0.realisticMps : simSpeedMult * 0.44704;
        const prevV = prevDemoSpdRef.current > 0.2 ? prevDemoSpdRef.current : Math.min(desiredMps, 12);
        const maxAccel = simSpeedMult > 120 ? 85 : 3.6;
        const maxDecel = simSpeedMult > 120 ? 110 : 5.4;
        const deltaV = desiredMps - prevV;
        const stepV = deltaV >= 0 ? Math.min(deltaV, maxAccel * dt) : Math.max(deltaV, -maxDecel * dt);
        effectiveSpeedMps = Math.max(0, prevV + stepV);
        const dv = (effectiveSpeedMps - prevV) / Math.max(0.015, dt);
        const gradeLoad = sample0.gradePct * 0.042;
        if (dv < -0.35) {
          tickBrake = Math.min(1, Math.max(0.08, Math.abs(dv) / 4.2 - gradeLoad * 0.3));
          tickThrottle = 0;
        } else if (sample0.gradePct < -3.2 && dv <= 0.15) {
          // Steep downhill coasting / engine braking
          tickThrottle = Math.max(0, 0.06 + gradeLoad * 0.5);
          tickBrake = Math.min(0.45, Math.max(0, (-sample0.gradePct - 3.2) * 0.06));
        } else if (effectiveSpeedMps > 0.5) {
          const aeroCruise = 0.16 + Math.min(0.62, Math.pow(effectiveSpeedMps / 42, 1.35) * 0.28);
          const accelDemand = Math.max(0, dv) * 0.18;
          const wave = Math.sin(now * 0.0023 + simAlongKmRef.current * 4.1) * 0.04;
          tickThrottle = Math.max(0.06, Math.min(1, aeroCruise + accelDemand + gradeLoad + wave));
          tickBrake = 0;
        }
      }
      prevDemoSpdRef.current = effectiveSpeedMps;
      const stepKm = (effectiveSpeedMps / 1000) * dt;
      simAlongKmRef.current = Math.min(route.totalDistanceKm, simAlongKmRef.current + stepKm);

      const s0 = sampleRouteAtKm(route, simAlongKmRef.current);
      let s = s0;
      if (driveModeRef.current && Math.abs(driveLaneOffsetRef.current) > 0.05) {
        const th = (s0.course * Math.PI) / 180;
        const off = driveLaneOffsetRef.current; // metres to the right of the route centreline
        const cosLat = Math.max(0.2, Math.cos((s0.lat * Math.PI) / 180));
        s = { ...s0, lat: s0.lat - (off * Math.sin(th)) / 111_320, lon: s0.lon + (off * Math.cos(th)) / (111_320 * cosLat) };
      }
      s = { ...s, realisticMps: effectiveSpeedMps };
      pushLiveKinematics(s.lat, s.lon, s.ele, s.course, effectiveSpeedMps, effectiveSpeedMps);
      const arrived = simAlongKmRef.current >= route.totalDistanceKm;
      if (now - lastHudSync >= 100 || arrived) {
        lastHudSync = now;
        setLiveThrottle(tickThrottle);
        setLiveBrake(tickBrake);
        setLiveGradePct(s0.gradePct);
      }
      if (now - lastPositionSync >= 180 || arrived) {
        lastPositionSync = now;
        altitudeTrendRef.current.push(s.lat, s.lon, s.ele);
        setSimProgressFrac(route.totalDistanceKm > 0 ? simAlongKmRef.current / route.totalDistanceKm : 0);
        setSemiGps((p) => ({
          ...p,
          estLat: s.lat,
          estLon: s.lon,
          estEle: Math.round(s.ele),
          headingDeg: Math.round(s.course),
          headingSource: 'GPS_COG',
          speedMps: Math.round(s.realisticMps * 10) / 10,
          driftRadiusM: 4,
        }));
        if (trailRef.current.push(s.lat, s.lon, s.realisticMps)) setBreadcrumbVersion((v) => v + 1);
      }

      if (arrived) {
        setSimPaused(true);
        return;
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [simActive, simPaused, simSpeedMult, cornerInputs.demoTopMph, route, sampleRouteAtKm, pushLiveKinematics, handleFix]);

  const gpsFresh =
    !semiGps.gpsBlackout &&
    (simActive || (gps.status === 'tracking' && Date.now() - gpsFreshAtRef.current < Math.max(GPS_FRESH_MS, gps.intervalSec * 2500)));
  const positionSource: 'GPS' | 'DR' | 'NONE' = gpsFresh ? 'GPS' : firstFixRef.current || semiGps.sessionSteps > 0 ? 'DR' : 'NONE';

  const progress = useMemo(
    () => (route && navActive ? computeNavProgress(route, semiGps.estLat, semiGps.estLon, semiGps.speedMps, hintSegRef.current) : null),
    [route, navActive, semiGps.estLat, semiGps.estLon, semiGps.speedMps]
  );

  // JJ's Lab #2: Eco-Glide & Predictive Corner Advisor (real polyline curvature + grade physics)
  const ecoAdvisory = useMemo(
    () => (jjLab.ecoGlideEnabled ? computeEcoGlideAdvisory(progress, semiGps.speedMps, cornerInputs.effectiveG, route, units) : null),
    [jjLab.ecoGlideEnabled, cornerInputs.effectiveG, progress, semiGps.speedMps, route, units]
  );
  useEffect(() => {
    const fix = gps.lastFix;
    glideEvidenceRef.current.observeGps({
      fixTimestampMs: fix?.timestamp ?? 0,
      alongKm: progress?.alongKm ?? Number.NaN,
      speedMps: fix?.speedMps ?? 0,
      accuracyM: fix?.accuracyM ?? Number.POSITIVE_INFINITY,
      coastAdvisory: Boolean(navActive && ecoAdvisory?.coastNow),
      liveGps: Boolean(fix && gpsFresh && gps.status === 'tracking' && !semiGps.gpsBlackout),
      simulated: simActive || simSessionRef.current,
    });
  }, [gps.lastFix?.timestamp, gps.status, gpsFresh, navActive, ecoAdvisory?.coastNow, progress?.alongKm, semiGps.gpsBlackout, simActive]);
  // JJ's Lab on-map HUD inputs. Quantised so long routes are not re-analysed every frame:
  // corner advisory every 20 m / 1 m/s, inside-line potential every 500 m.
  const labCornerKm = Math.round((progress?.alongKm ?? 0) * 50) / 50;
  const labInsideKm = Math.floor((progress?.alongKm ?? 0) * 2) / 2;
  const labSpeedMps = Math.round(semiGps.speedMps);
  const labCorner = useMemo(
    () => (navActive && route && route.kind !== 'DIRECT' ? computeUpcomingCornerAdvisory(route, labCornerKm, labSpeedMps, cornerInputs.effectiveG, cornerInputs.demoTopMph === null ? undefined : cornerInputs.demoTopMph * 0.44704) : null),
    [navActive, route, labCornerKm, labSpeedMps, cornerInputs.effectiveG, cornerInputs.demoTopMph]
  );
  const [insideScope, setInsideScope] = useState<InsideLineScope>(() => readInsideLineScope());
  const [tallestHorizonLabel, setTallestHorizonLabel] = useState<string>('');
  useEffect(() => {
    const onScope = (e: Event) => { const d = (e as CustomEvent<InsideLineScope>).detail; if (d) setInsideScope(d); };
    window.addEventListener(INSIDE_SCOPE_EVENT, onScope);
    const poll = () => {
      if (document.hidden) return;
      const active = viewOrientation === '3D_DRIVE' ? ground3dStats.tallestHorizon3D : ground3dStats.tallestHorizon2D;
      setTallestHorizonLabel((prev) => prev === active ? prev : active);
    };
    poll();
    const id = window.setInterval(poll, 1000);
    return () => { window.removeEventListener(INSIDE_SCOPE_EVENT, onScope); window.clearInterval(id); };
  }, [viewOrientation]);
  const labInside = useMemo(
    () => (navActive && route && route.kind !== 'DIRECT' ? computeInsideLanePotential(route, labInsideKm, windowKmForScope(insideScope, units === 'metric' ? 'metric' : 'imperial')) : null),
    [navActive, route, labInsideKm, insideScope, units]
  );

  // Cruise Support: real-time elevation Peak (Coast/Neutral) & Valley (Accelerate) Advisor
  const cruiseSupport = useMemo(
    () => computeCruiseSupport(route, progress?.alongKm ?? 0, semiGps.speedMps, cruiseEnabled, units),
    [route, progress?.alongKm, semiGps.speedMps, cruiseEnabled, units]
  );

  const activatePreparedRoadRoute = useCallback(async (
    from: { lat: number; lon: number; headingDeg: number },
    to: { lat: number; lon: number; label: string },
    profile: RouteProfile,
    objective: RouteObjective,
    avoid: RouteAvoidOptions,
    startNavigation = true
  ): Promise<boolean> => {
    routeAbortRef.current?.abort();
    const controller = new AbortController();
    routeAbortRef.current = controller;
    const requestId = ++routeReqSeqRef.current;
    userInitiatedRouteRef.current = true;
    setSimActive(false);
    setNavActive(false);
    setRoute(null);
    setRerouting(true);
    setArrivedMsg(null);
    setRouteObjective(objective);
    setRouteAvoid(avoid);
    try {
      const prepared = await prepareRoadRoute({
        from, to, profile, objective, avoid,
        lab: jjLab.routing,
        vehicle,
        enabledRegions,
        liveTraffic: trafficIncidents,
        // Offline tiers (26.21): OSM city/HD street sectors → signed NA network with city-street access legs
        // (≤ 12 km access, disclosed in START/ARRIVE + diagnostics) → same-corridor slice → hub backbone with the
        // strict 2.5 km guard. Hidden hub jumps stay disabled. Online OSRM / downloaded packs still take precedence.
        allowOfflineBackbone: true,
        mode: routingPreferences.mode,
        routerUrl: profile === 'TOPO_TREK' ? routingPreferences.footRouterUrl : routingPreferences.routerUrl,
        roadUrl: routingPreferences.roadUrl,
        maxTiles: isSeries6LowRam ? 48 : 96,
        signal: controller.signal,
        onProgress: (state) => { if (routeReqSeqRef.current === requestId) setRoutePreparation(state); },
      });
      if (controller.signal.aborted || routeReqSeqRef.current !== requestId) return false;
      hintSegRef.current = 0;
      simAlongKmRef.current = 0;
      setSimProgressFrac(0);
      lastAutoJcvStepRef.current = -1;
      announcerRef.current.reset();
      lastRerouteRef.current = Date.now();
      // Geometry honesty gate: drawn length must match the claimed distance. Corner-cut or
      // spliced geometry (the line that leaves the road / crosses buildings) is demoted to a
      // planning preview instead of starting guidance on it.
      let finalRoute = prepared;
      if (isGuidableRoute(prepared)) {
        const integrity = checkGeometryIntegrity(prepared.polyline, prepared.pointCount, prepared.totalDistanceKm);
        if (!integrity.ok) {
          finalRoute = {
            ...prepared,
            diagnostics: {
              ...prepared.diagnostics!,
              guidanceLevel: 'PREVIEW',
              warnings: [...(prepared.diagnostics?.warnings ?? []), `Route geometry failed integrity check: ${integrity.problems.join(' ')} Shown as a planning preview only.`],
            },
          };
        }
      }
      setRoute(finalRoute);
      setRouteProfile(profile);
      setNavMode(profile === 'TOPO_TREK' ? 'TOPO' : 'AUTO');
      const canGuide = isGuidableRoute(finalRoute);
      const startNow = startNavigation && canGuide;
      setNavActive(startNow);
      setRouteConfirmPending(!startNow);
      if (!startNow) {
        let minLat = Infinity, minLon = Infinity, maxLat = -Infinity, maxLon = -Infinity;
        for (let i = 0; i < prepared.pointCount; i++) {
          minLat = Math.min(minLat, prepared.polyline[i * 4]);
          maxLat = Math.max(maxLat, prepared.polyline[i * 4]);
          minLon = Math.min(minLon, prepared.polyline[i * 4 + 1]);
          maxLon = Math.max(maxLon, prepared.polyline[i * 4 + 1]);
        }
        setFollowUser(false);
        setViewOrientation('2D_NORTH');
        setCenterLat((minLat + maxLat) / 2);
        setCenterLon((minLon + maxLon) / 2);
        setZoomDegSpan(Math.min(120, Math.max(0.012, Math.max(maxLat - minLat, (maxLon - minLon) * 0.8) * 1.45)));
      } else setFollowUser(true);
      lastWeatherFetchRef.current = 0;
      showToast(!canGuide ? 'Planning preview only. Detailed road coverage is unavailable for live guidance.' : startNow ? 'Mapped route saved. Navigation ready.' : 'Route overview ready — tap Start Nav.');
      return true;
    } catch (error) {
      if (routeReqSeqRef.current === requestId && !controller.signal.aborted) {
        showToast(error instanceof Error ? error.message : 'Road preparation failed.');
      }
      return false;
    } finally {
      if (routeReqSeqRef.current === requestId) setRerouting(false);
    }
  }, [routingPreferences, isSeries6LowRam, showToast, jjLab.routing, vehicle, enabledRegions, trafficIncidents]);

  const rerouteFromHere = useCallback(() => {
    if (!route || isPreparing(routePreparation) || rerouteInFlightRef.current) return;
    const s = semiRef.current;
    const node = ADVOSM_NODES.find(n => n.id === route.destinationId);
    const lat = route.destLat ?? node?.lat;
    const lon = route.destLon ?? node?.lon;
    if (lat === undefined || lon === undefined) return;
    const destLabel = route.destLabel ?? node?.name ?? 'Destination';
    const k = kinematicsRef.current;
    const originPt = navActive
      ? (simActive ? { lat: k.lat, lon: k.lon, headingDeg: k.headingDeg } : { lat: s.estLat, lon: s.estLon, headingDeg: s.headingDeg })
      : route.diagnostics?.requestedFrom
        ? { lat: route.diagnostics.requestedFrom.lat, lon: route.diagnostics.requestedFrom.lon, headingDeg: 0 }
        : { lat: route.polyline[0], lon: route.polyline[1], headingDeg: s.headingDeg };
    const dest = { lat, lon, label: destLabel };
    const held = route;
    const request = ++routeReqSeqRef.current;
    routeAbortRef.current?.abort();
    const controller = new AbortController();
    routeAbortRef.current = controller;
    rerouteInFlightRef.current = true;
    setRerouting(true);

    const commit = (prepared: ComputedRoute) => {
      if (controller.signal.aborted || request !== routeReqSeqRef.current) return;
      const now = semiRef.current;
      const snap = snapToRoute(prepared, now.estLat, now.estLon, 0);
      hintSegRef.current = snap?.segIdx ?? 0;
      if (simActive && snap) {
        simAlongKmRef.current = snap.alongKm;
        setSimProgressFrac(prepared.totalDistanceKm > 0 ? snap.alongKm / prepared.totalDistanceKm : 0);
      }
      lastAutoJcvStepRef.current = -1;
      announcerRef.current.reset();
      lastRerouteRef.current = Date.now();
      routeJoinedRef.current = !snap || snap.crossTrackM <= 60;
      setRoute(prepared);
      showToast('Rerouted — new path is ready');
    };

    void (async () => {
      try {
        if (held.diagnostics?.algorithm === 'OSM_TILE_ASTAR') {
          const rebuilt = await loadLocalRoadRoute(originPt, dest, held.profile, {
            objective: routeObjective, avoid: routeAvoid, lab: jjLab.routing, liveTraffic: trafficIncidents,
          }, controller.signal);
          if (!rebuilt) { if (request === routeReqSeqRef.current) showToast('No alternative detailed route found. Keeping current route.'); return; }
          const enriched = await enrichRouteElevation(rebuilt, {
            onlineAllowed: typeof navigator === 'undefined' || navigator.onLine !== false,
            signal: controller.signal,
          }).catch(() => rebuilt);
          commit(enriched);
          return;
        }
        if (held.diagnostics?.algorithm === 'EDGE_BASED_ASTAR' || held.diagnostics?.algorithm === 'HYBRID_STREET_HWY' || held.diagnostics?.algorithm === 'NA_ROADNET_ASTAR') {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
          if (controller.signal.aborted) return;
          commit(buildCoordinateRoute(originPt, dest, held.profile, enabledRegions, jjLab.routing, {
            objective: routeObjective, avoid: routeAvoid, vehicle, liveTraffic: trafficIncidents,
          }));
          return;
        }
        const prepared = await prepareRoadRoute({
          from: originPt, to: dest, profile: held.profile, objective: routeObjective, avoid: routeAvoid,
          lab: jjLab.routing, vehicle, enabledRegions, liveTraffic: trafficIncidents,
          allowOfflineBackbone: true, mode: routingPreferences.mode,
          routerUrl: held.profile === 'TOPO_TREK' ? routingPreferences.footRouterUrl : routingPreferences.routerUrl,
          roadUrl: routingPreferences.roadUrl, maxTiles: isSeries6LowRam ? 48 : 96,
          signal: controller.signal,
        });
        commit(prepared);
      } catch (error) {
        if (!controller.signal.aborted && request === routeReqSeqRef.current) {
          showToast(error instanceof Error ? error.message : 'Reroute failed — keeping current route.');
        }
      } finally {
        if (request === routeReqSeqRef.current) {
          rerouteInFlightRef.current = false;
          setRerouting(false);
        }
      }
    })();
  }, [route, routePreparation, navActive, simActive, enabledRegions, jjLab.routing, routeObjective, routeAvoid, vehicle, trafficIncidents, routingPreferences, isSeries6LowRam, showToast]);

  useEffect(() => {
    if (!progress || !route) return;
    hintSegRef.current = progress.segIdx;
    announcerRef.current.update(progress, route.profile);
    if (rerouteInFlightRef.current) return;
    if (progress.arrived) {
      setArrivedMsg(`Arrived: ${route.destLabel ?? route.maneuvers[route.maneuvers.length - 1].nodeName}`);
      setNavActive(false);
      if (simActive) setSimPaused(true);
      return;
    }
    // Approach phase: after a GPS-tolerant start the user may still be up to
    // START_TOLERANCE_M from the route. Do not reroute until they either join
    // the corridor or move beyond the tolerance.
    if (!routeJoinedRef.current) {
      if (!progress.offRoute) routeJoinedRef.current = true;
      else if (progress.crossTrackM <= START_TOLERANCE_M) { offRouteCountRef.current = 0; return; }
      else routeJoinedRef.current = true;
    }
    if (progress.offRoute && positionSource === 'GPS') {
      offRouteCountRef.current++;
      if (offRouteCountRef.current >= 2 && Date.now() - lastRerouteRef.current > 8000 && route.kind !== 'TRACBACK') {
        lastRerouteRef.current = Date.now();
        offRouteCountRef.current = 0;
        announcerRef.current.offRoute();
        rerouteFromHere();
      }
    } else offRouteCountRef.current = 0;
  }, [progress, route, positionSource, rerouteFromHere, simActive]);

  // 2D Auto-zoom by speed
  useEffect(() => {
    if (viewOrientation === '3D_DRIVE') return;
    if (!navActive || !autoZoom || !followUser || Date.now() - manualZoomAtRef.current < 15000) return;
    const v = semiGps.speedMps;
    let target = v < 2 ? 0.008 : v < 10 ? 0.016 : v < 22 ? 0.032 : 0.07;
    if (progress && progress.distToNextKm < 0.6 && route?.kind !== 'DIRECT') target *= 0.6;
    setZoomDegSpan((z) => (Math.abs(z - target) / target > 0.18 ? target : z));
  }, [viewOrientation, navActive, autoZoom, followUser, semiGps.speedMps, progress, route]);

  // ---------------- JCV Auto-Trigger + Configurable 5–30s Countdown Timer ----------------
  const activeManeuver = progress?.nextManeuver ?? route?.maneuvers[1] ?? null;
  const junctionManeuver = useJunctionEvidence(activeManeuver, jcvOpen);
  useEffect(() => {
    const layout = jcvLaneLayout(junctionManeuver ?? activeManeuver);
    const prev = driveLaneLayoutRef.current;
    driveLaneLayoutRef.current = layout;
    if (layout && (!prev || prev.count !== layout.count || prev.twoWayCentreline !== layout.twoWayCentreline)) {
      driveLaneIdxRef.current = nearestLaneIndex(driveLaneOffsetRef.current, layout);
    }
  }, [junctionManeuver, activeManeuver]);
  const jcvDistanceKm = progress?.distToNextKm ?? activeManeuver?.legDistanceKm ?? Infinity;
  const jcvInRange = Boolean(
    navActive &&
      route &&
      route.kind !== 'DIRECT' &&
      activeManeuver &&
      activeManeuver.turnType !== 'START' &&
      activeManeuver.turnType !== 'ARRIVE' &&
      jcvDistanceKm <= Math.max(0.25, Math.min(5, jcvSettings.triggerDistanceMi)) * 1.609344
  );
  const nextAfterManeuver = useMemo(() => {
    if (!route || !activeManeuver) return null;
    const idx = route.maneuvers.findIndex((m) => m.stepIndex === activeManeuver.stepIndex);
    if (idx >= 0 && idx + 1 < route.maneuvers.length) return route.maneuvers[idx + 1];
    return null;
  }, [route, activeManeuver]);

  const openJcvWithTimer = useCallback(() => {
    setJcvPinned(false);
    setJcvRemainingSec(Math.max(5, Math.min(30, jcvSettings.durationSec)));
    setJcvOpen(true);
  }, [jcvSettings.durationSec]);

  useEffect(() => {
    if (glanceMode || !jcvSettings.autoTrigger || !navActive || !route || route.kind === 'DIRECT' || !activeManeuver || !progress) {
      return;
    }
    if (!jcvInRange) return;
    const shouldTrigger = activeManeuver.turnType !== 'STRAIGHT' || Boolean(activeManeuver.isJunctionRamp);

    if (shouldTrigger && lastAutoJcvStepRef.current !== activeManeuver.stepIndex) {
      lastAutoJcvStepRef.current = activeManeuver.stepIndex;
      openJcvWithTimer();
    }
  }, [glanceMode, jcvSettings.autoTrigger, navActive, route, activeManeuver, progress, jcvInRange, openJcvWithTimer]);

  useEffect(() => {
    if (jcvOpen && !jcvInRange) {
      setJcvOpen(false);
      setJcvPinned(false);
    }
  }, [jcvOpen, jcvInRange]);

  useEffect(() => {
    if (!jcvOpen || jcvPinned || simActive && simPaused) return;
    const id = window.setInterval(() => {
      setJcvRemainingSec((rem) => {
        if (rem <= 0.25) {
          setJcvOpen(false);
          return 0;
        }
        return Math.round((rem - 0.25) * 100) / 100;
      });
    }, 250);
    return () => window.clearInterval(id);
  }, [jcvOpen, jcvPinned, simActive, simPaused]);

  // Reported (loaded) traffic incidents projected ahead on the active route, within user lookahead miles
  const incidentsAheadCount = useMemo(
    () =>
      countIncidentsAhead({
        incidents: trafficIncidents,
        routePolyline: route?.polyline ?? null,
        routePointCount: route?.pointCount ?? 0,
        progressKm: progress?.alongKm ?? 0,
        lookaheadMi: policeLookaheadMiles,
      }),
    [trafficIncidents, route, progress?.alongKm, policeLookaheadMiles]
  );

  // Community alerts ahead of the user (within 1.6 km in heading cone) — shown on the HUD & in AOD
  const alertsAhead = useMemo(() => {
    if (!alertRelay.enabled) return [];
    const lat0 = semiGps.estLat;
    const lon0 = semiGps.estLon;
    const hdg = (semiGps.headingDeg * Math.PI) / 180;
    return alerts.filter((a) => {
      const dLat = (a.lat - lat0) * 111320;
      const dLon = (a.lon - lon0) * 111320 * Math.cos((lat0 * Math.PI) / 180);
      const dist = Math.hypot(dLat, dLon);
      if (dist > 1600) return false;
      if (semiGps.speedMps < 3) return dist < 900; // standing still: show close ones
      const brg = Math.atan2(dLon, dLat);
      const rel = Math.abs(((brg - hdg + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
      return rel < Math.PI / 2.6; // ~69° cone ahead
    });
  }, [alertRelay.enabled, alerts, semiGps.estLat, semiGps.estLon, semiGps.headingDeg, semiGps.speedMps]);

  const aodFlashActive = alertFlashUntil > Date.now();

  const patchAlertRelay = useCallback((patch: Partial<AlertRelaySettings>) => {
    setAlertRelay((prev) => ({ ...prev, ...patch }));
  }, []);

  const downloadSignageNow = useCallback(async () => {
    const s = semiRef.current;
    setSignageBusy(true);
    setSignageMsg('Contacting Overpass (OSM)…');
    try {
      const res = await fetchSignageOverpass(s.estLat, s.estLon, 2600);
      setSignageMsg(res.message);
      if (res.added > 0) setSignagePoints(await loadCachedSignage());
      showToast(res.added > 0 ? `Signage saved (+${res.added})` : 'Signage already stored');
    } catch {
      setSignageMsg('Signage fetch failed — kept existing cache');
    } finally {
      setSignageBusy(false);
    }
  }, [showToast]);

  const clearSignageNow = useCallback(async () => {
    await clearSignage();
    setSignagePoints([]);
    setSignageMsg('Signage cache cleared');
    showToast('Signage cache cleared');
  }, [showToast]);

  const refreshImageryStats = useCallback(() => {
    getTileCacheStats().then((st) => { setImageryCount(st.tiles); setImageryBytes(st.bytes); }).catch(() => undefined);
  }, []);

  const prefetchRegionPackNow = useCallback(async () => {
    setRegionPackBusy(true);
    const s = semiRef.current;
    try {
      const plan = planRegionPack(topoSource, s.estLat, s.estLon, 0.03, isSeries6LowRam);
      setRegionPackPlan(plan);
      if (plan.source === 'OPENTOPOMAP') { showToast('Choose a USGS topo source for offline packs.'); return; }
      const res = await downloadRegionPack(plan);
      showToast(`Region pack: ${res.done}/${res.total} tiles saved offline${plan.clamped ? ' (area clamped to device budget)' : ''}`);
    } finally {
      setRegionPackBusy(false);
      refreshImageryStats();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSeries6LowRam, topoSource, showToast, refreshImageryStats]);

  const prefetchSatelliteNow = useCallback(async () => {
    setLayers(l => ({ ...l, satellite: true }));
    setPrefetchBusy('sat');
    const s = semiRef.current;
    try {
      // Esri World Imagery is online view-only. Download public-domain USGS/USDA aerial
      // (compressed JPEG in advosm_satcache_v1) + matching 3D Terrarium DEM tiles for offline 2D/3D nav.
      const [res, dem] = await Promise.all([
        prefetchTilesAround('USGS_IMAGERY', s.estLat, s.estLon, 0.012, isSeries6LowRam),
        prefetchTerrainArea(s.estLat, s.estLon, 0.03),
      ]);
      showToast(res.done > 0
        ? `Offline pack: ${res.done}/${res.total} USGS aerial (compr.) + ${dem.done}/${dem.total} 3D DEM saved`
        : dem.done > 0
          ? `3D DEM saved (${dem.done}/${dem.total}); no USGS aerial here (Esri is online-only)`
          : 'No USGS aerial or DEM tiles saved here. Esri satellite needs a connection.');
    } finally {
      setPrefetchBusy(null);
      refreshImageryStats();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSeries6LowRam, showToast, refreshImageryStats]);

  const scanMedianCrossoversNow = useCallback(async () => {
    setMedianScanBusy(true);
    try {
      const k = kinematicsRef.current;
      const along = simActive ? simAlongKmRef.current : route?.polyline[Math.max(0, Math.min(route.pointCount - 1, hintSegRef.current)) * 4 + 3] ?? 0;
      const hits = scanRouteAheadForMedianCrossovers(route, k.lat, k.lon, k.headingDeg, along);
      const bbox: [number, number, number, number] = [k.lon - 0.15, k.lat - 0.15, k.lon + 0.15, k.lat + 0.15];
      const merged = await syncMedianCrossoversWithServer(hits, bbox);
      setMedianCrossovers(merged);
      showToast(
        hits.length > 0
          ? `Found ${hits.length} emergency median candidate(s) (official use only)`
          : `Synced ${merged.length} stored median crossover(s) — none detected in current aerial patch`
      );
    } finally {
      setMedianScanBusy(false);
    }
  }, [route, simActive, showToast]);

  // Passive live emergency-median visual scan during active highway driving.
  // Runs whenever signage is on and navigation is active (satellite tiles are kicked on demand by the scanner).
  useEffect(() => {
    if (!layers.signage || !navActive || isAodPowerMode(effectivePowerMode)) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      const k = kinematicsRef.current;
      if (k.speedMps < 8 && !simActive) return;
      const along = simActive ? simAlongKmRef.current : route?.polyline[Math.max(0, Math.min(route.pointCount - 1, hintSegRef.current)) * 4 + 3] ?? 0;
      const hits = scanRouteAheadForMedianCrossovers(route, k.lat, k.lon, k.headingDeg, along);
      if (hits.length > 0) {
        setMedianCrossovers((prev) => mergeMedianCrossovers(prev, hits));
        void syncMedianCrossoversWithServer(hits).then(setMedianCrossovers).catch(() => undefined);
      }
    }, 7000);
    return () => window.clearInterval(timer);
  }, [layers.signage, navActive, effectivePowerMode, route, simActive]);

  const combinedSignagePoints = useMemo<SignagePoint[]>(() => {
    if (!medianCrossovers.length) return signagePoints;
    const extras: SignagePoint[] = medianCrossovers.map((mc, i) => ({
      id: `median-xover-${mc.id ?? i}-${mc.lat.toFixed(5)}-${mc.lon.toFixed(5)}`,
      kind: 'EMERGENCY_TURNAROUND',
      lat: mc.lat,
      lon: mc.lon,
      source: mc.source === 'OSM_TAGGED' ? 'OSM_DATA' : 'OSM_OVERPASS',
      ref: typeof mc.mileMarker === 'number' && Number.isFinite(mc.mileMarker) ? `${mc.highwayRef} MM ${mc.mileMarker.toFixed(1)}` : mc.highwayRef,
    }));
    return [...signagePoints, ...extras];
  }, [signagePoints, medianCrossovers]);

  const prefetchTopoNow = useCallback(async () => {
    setPrefetchBusy('topo');
    const s = semiRef.current;
    try {
      if (topoSource === 'OPENTOPOMAP') { showToast('Choose a USGS topo source for offline downloads.'); return; }
      const res = await prefetchTilesAround(topoSource, s.estLat, s.estLon, 0.012, isSeries6LowRam);
      showToast(`Topo: ${res.done}/${res.total} tiles saved offline`);
    } finally {
      setPrefetchBusy(null);
      refreshImageryStats();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSeries6LowRam, topoSource, showToast, refreshImageryStats]);

  const clearTileCacheNow = useCallback(async () => {
    await clearTileCache();
    setImageryCount(0);
    setImageryBytes(0);
    showToast('Imagery / topo tile cache purged');
  }, [showToast]);

  const publishAlert = useCallback(
    async (kind: CommunityHazardKind, note: string) => {
      const s = semiRef.current;
      const res = await publishCommunityAlert(alertRelay, kind, s.estLat, s.estLon, note);
      showToast(res.message);
      setPendingAlertsCount(await getPendingOutboxCount());
      if (res.ok) {
        setAlerts(await loadCachedCommunityAlerts());
        setAlertSyncMsg(res.message);
      }
    },
    [alertRelay, showToast]
  );

  const voteAlert = useCallback(
    async (alertId: string, vote: 'CONFIRM' | 'CLEAR') => {
      const res = await voteCommunityAlert(alertRelay, alertId, vote);
      setAlerts(res.alerts);
      showToast(res.message);
    },
    [alertRelay, showToast]
  );

  const refreshAlerts = useCallback(async () => {
    const res = await pollCommunityAlerts(alertRelay, lastAlertPollRef.current);
    lastAlertPollRef.current = Date.now();
    setAlerts(res.alerts);
    setAlertSyncMsg(res.message);
    setPendingAlertsCount(await getPendingOutboxCount());
    showToast(res.message);
  }, [alertRelay, showToast]);

  const clearAlerts = useCallback(async () => {
    setAlerts(await clearCommunityAlerts());
    setPendingAlertsCount(0);
    setAlertSyncMsg('Community reports cleared');
  }, []);

  const weatherProgress = useRef(0);
  weatherProgress.current = simActive ? simAlongKmRef.current : progress?.alongKm ?? 0;
  const refreshWeatherNow = useCallback(async () => {
    if (!route || route.kind === 'DIRECT' || document.hidden || navigator.onLine === false || weatherRequest.current) return;
    const controller = new AbortController();
    weatherRequest.current = controller;
    const alongKm = weatherProgress.current;
    setWeatherBusy(true);
    lastWeatherFetchRef.current = Date.now();
    lastWeatherKm.current = alongKm;
    try {
      const prof = await fetchForwardRouteWeather({ route, progressKm: alongKm, signal: controller.signal });
      if (!controller.signal.aborted) setWeatherReading(prof ? { key: route, profile: prof } : null);
    } catch {
      if (!controller.signal.aborted) setWeatherReading(null);
    } finally {
      if (weatherRequest.current === controller) { weatherRequest.current = null; setWeatherBusy(false); }
    }
  }, [route]);

  useEffect(() => {
    const sync = () => {
      if (!route || !layers.weather || !navActive || document.hidden || navigator.onLine === false) return;
      const age = Date.now() - lastWeatherFetchRef.current;
      if (age < 120_000 || (age < 5 * 60_000 && Math.abs(weatherProgress.current - lastWeatherKm.current) < 5 * KM_PER_MILE)) return;
      void refreshWeatherNow();
    };
    const offline = () => { weatherRequest.current?.abort(); setWeatherReading(null); };
    lastWeatherFetchRef.current = 0; sync();
    const timer = window.setInterval(sync, 45_000);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('online', sync); window.addEventListener('offline', offline);
    return () => {
      window.clearInterval(timer); document.removeEventListener('visibilitychange', sync); window.removeEventListener('online', sync); window.removeEventListener('offline', offline);
      weatherRequest.current?.abort(); weatherRequest.current = null; setWeatherBusy(false);
    };
  }, [route, layers.weather, navActive, refreshWeatherNow]);
  const weatherNotices = layers.weather && navActive ? nextWeatherNotices(weatherProfile, weatherProgress.current) : {};
  const weatherElapsed = weatherProfile && route ? Math.max(0, weatherProgress.current - weatherProfile.startKm) * route.totalDurationMin / Math.max(0.01, route.totalDistanceKm) : 0;
  const stormAhead = weatherNotices.storm;
  const wetAhead = weatherNotices.wet;
  // One haptic pulse when a new serious hazard (storm or High hydroplaning) first appears ahead.
  const hazardKey = stormAhead ? `s${stormAhead.alongKm.toFixed(1)}` : wetAhead?.risk === 'High' ? `w${wetAhead.alongKm.toFixed(1)}` : '';
  const lastHazardKey = useRef('');
  useEffect(() => {
    if (!hazardKey || hazardKey === lastHazardKey.current) return;
    lastHazardKey.current = hazardKey;
    try { navigator.vibrate?.([120, 80, 120]); } catch { /* unsupported */ }
  }, [hazardKey]);

  // Proximity audio/haptic alert when approaching any active community hazard within 800 m
  useEffect(() => {
    if (!alertRelay.enabled || alertsAhead.length === 0) return;
    const s = semiRef.current;
    for (const ha of alertsAhead) {
      if (alertedHazardIdsRef.current.has(ha.id)) continue;
      const distM = haversineKm(s.estLat, s.estLon, ha.lat, ha.lon) * 1000;
      if (distM <= 800) {
        alertedHazardIdsRef.current.add(ha.id);
        setAlertFlashUntil(Date.now() + 18000);
        try {
          navigator.vibrate?.([140, 60, 140]);
          if (voiceOn && typeof speechSynthesis !== 'undefined') {
            const u = new SpeechSynthesisUtterance(`${ha.title} ahead in ${Math.round(distM)} meters`);
            speechSynthesis.speak(u);
          }
        } catch {
          /* ignore */
        }
        break;
      }
    }
  }, [alertRelay.enabled, alertsAhead, voiceOn]);

  const scanPoliceCrashes = useCallback(async () => {
    if (!route || route.pointCount < 2) {
      showToast('Start navigation first — scans the active route');
      return;
    }
    setPoliceScanBusy(true);
    try {
      const midKm = Math.min(route.totalDistanceKm, (progress?.alongKm ?? 0) + policeLookaheadMiles * 0.8);
      const mid = sampleRouteAtKm(route, Math.max(0, midKm));
      const radiusM = Math.min(6500, Math.max(1200, policeLookaheadMiles * 0.5 * 1609));
      const crashes = await fetchOpenDataPoliceCrashes(mid.lat, mid.lon, radiusM, 80);
      const mapped: TrafficIncident[] = crashes.map((c) => ({
        id: c.id,
        title: `${c.city} reported crash — ${c.street}`,
        severity: 'MOD',
        routeName: c.street,
        lat: c.lat,
        lon: c.lon,
        delayMin: 0,
        source: 'SOCRATA',
      }));
      const n = countIncidentsAhead({
        incidents: mapped,
        routePolyline: route.polyline,
        routePointCount: route.pointCount,
        progressKm: progress?.alongKm ?? 0,
        lookaheadMi: policeLookaheadMiles,
      });
      setPoliceCrashCount(n);
      showToast(
        n > 0
          ? `${n} reported crash${n === 1 ? '' : 'es'} on the next ${policeLookaheadMiles} mi (NYPD/CPD open data)`
          : `No reported crashes found on the next ${policeLookaheadMiles} mi`
      );
    } catch {
      showToast('Open-data scan failed — check connection');
    } finally {
      setPoliceScanBusy(false);
    }
  }, [route, progress?.alongKm, policeLookaheadMiles, sampleRouteAtKm, showToast]);

  // Up Ahead Alerts
  const upAheadKey = `${semiGps.estLat.toFixed(2)},${semiGps.estLon.toFixed(2)},${Math.round(semiGps.headingDeg / 30)}`;
  const upAhead = useMemo(
    () =>
      computeUpAheadAlerts(semiGps.estLat, semiGps.estLon, semiGps.headingDeg, route?.maneuvers).filter(
        (a) => a.relativeDirection === 'AHEAD' && a.distanceKm < 40
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [upAheadKey, route]
  );

  // ---------------- Telemetry & Detailed Trip Stats Snapshot ----------------
  const telemetry: RamBatteryTelemetry = useMemo(() => {
    const ts = tilePoolRef.current.getStats();
    const gpxBytes = mapPacks.reduce((s, p) => s + (p.customTrackPoints?.byteLength ?? 0), 0);
    return {
      powerMode,
      isSeries6LowRamMode: isSeries6LowRam,
      typedArrayBytes:
        ts.bytes +
        gpxBytes +
        (route ? route.ramUsedBytes : getGraphByteFootprint() + naGraphStats().footprintBytes) +
        getDecodedGeoBytes() +
        getAdvOsmSectorBytes() +
        getCityChunkCacheBytes() +
        getRoadPackCacheBytes() +
        getBuildingSceneCacheBytes() +
        getModel3DBytes() +
        getImageryMemoryBytes() +
        getTerrainMemoryBytes() +
        getGround3dWebGLBytes() +
        getTigerCacheBytes() +
        rasterUpscalerStats.bytes +
        trailRef.current.capacity * 8,
      ramBudgetBytes: getMemoryBudgetBytes(isSeries6LowRam),
      activeTilesCached: ts.activeTiles,
      maxTilesAllowed: ts.maxTiles,
      evictedTilesCount: ts.evicted,
      lastFrameRenderMs: lastFrameMs,
      targetRefreshHz:
        viewOrientation === '3D_DRIVE' ? get3dRefreshHz(effectivePowerMode, isSeries6LowRam, fpsCap) : Math.min(powerSpecs.targetRefreshHz, fpsCap),
      gpsIntervalSec: powerSpecs.gpsIntervalSec,
      gpsNextFixInSec: gps.nextBurstInSec || gps.intervalSec,
      batteryPct,
      estimatedHoursRemaining: powerSpecs.estimatedHoursRemaining,
      wakeLockActive,
      aodPixelShiftOffset: aodOffset,
    };
  }, [
    mapPacks,
    route,
    powerMode,
    fpsCap,
    isSeries6LowRam,
    lastFrameMs,
    viewOrientation,
    powerSpecs,
    gps.nextBurstInSec,
    gps.intervalSec,
    batteryPct,
    wakeLockActive,
    aodOffset,
    sectorVersion,
    model3dVersion,
  ]);

  const stats: TripStatsSnapshot = useMemo(() => {
    const ts = tilePoolRef.current.getStats();
    const miles = tripAcc.distanceKm * 0.621371;
    const avgSpeedMps = tripAcc.movingSec > 0 ? (tripAcc.distanceKm * 1000) / tripAcc.movingSec : 0;
    const watchMwhPerMin = powerSpecs.estimatedPowerMw / 60;
    const watchMwhPerMile =
      miles > 0.02
        ? tripAcc.watchEnergyMwh / miles
        : semiGps.speedMps > 0.5
          ? powerSpecs.estimatedPowerMw / (semiGps.speedMps * 2.23694)
          : 0;
    const vehicleWhPerMile =
      miles > 0.02
        ? tripAcc.vehicleTotalWh / miles
        : semiGps.speedMps > 1
          ? 215 + Math.max(0, semiGps.speedMps * 2.23694 - 35) * 2.4
          : 0;

    const perfMem = (performance as unknown as { memory?: { usedJSHeapSize?: number } }).memory;
    return {
      sessionSec: tripAcc.sessionSec,
      movingSec: tripAcc.movingSec,
      stoppedSec: tripAcc.stoppedSec,
      distanceKm: tripAcc.distanceKm,
      avgSpeedMps,
      maxSpeedMps: tripAcc.maxSpeedMps,
      currentSpeedMps: semiGps.speedMps,
      watchPowerMw: powerSpecs.estimatedPowerMw,
      watchEnergyMwh: tripAcc.watchEnergyMwh,
      watchMwhPerMile,
      watchMwhPerMin,
      batteryMeasured,
      vehicleWhPerMile,
      vehicleTotalWh: tripAcc.vehicleTotalWh,
      trafficZonesAvoided: route?.analytics?.trafficSegmentsAvoided ?? 0,
      trafficMinutesSaved: route?.analytics?.trafficMinutesSaved ?? 0,
      totalGlideDistanceKm: glideEvidence.totalDistanceM / 1000,
      totalGlideTimeSec: glideEvidence.totalTimeSec,
      ramBreakdown: {
        basemapBytes: getDecodedGeoBytes() + getImageryMemoryBytes() + rasterUpscalerStats.bytes + getGround3dWebGLBytes(),
        sectorBytes: getAdvOsmSectorBytes() + getCityChunkCacheBytes() + getRoadPackCacheBytes(),
        contourBytes: ts.bytes + getTerrainMemoryBytes(),
        model3dBytes: getModel3DBytes() + getBuildingSceneCacheBytes(),
        routeBytes: route ? route.ramUsedBytes : getGraphByteFootprint() + naGraphStats().footprintBytes,
        breadcrumbBytes: trailRef.current.capacity * 8,
        jsHeapBytes: perfMem?.usedJSHeapSize ?? null,
        storageUsedBytes: storageEst.used,
        storageQuotaBytes: storageEst.quota,
      },
    };
  }, [tripAcc, powerSpecs.estimatedPowerMw, semiGps.speedMps, batteryMeasured, route, storageEst, sectorVersion, model3dVersion, glideEvidence.totalDistanceM, glideEvidence.totalTimeSec]);

  // ---------------- Actions ----------------
  const requireMeasuredOrigin = useCallback(() => {
    // Any real fix received in this session is a measured origin, whatever its reported accuracy: Wi-Fi and
    // indoor fixes are routinely ±100–300 m and a parked device stops sending updates. (The previous rule,
    // accuracy ≤ 100 m and age ≤ 20 s, refused navigation while the GPS chip showed a working fix.)
    const ageMs = Date.now() - lastRealFixAtRef.current;
    if (!simSessionRef.current && firstFixRef.current && ageMs <= MEASURED_FIX_MAX_AGE_MS) {
      if (ageMs > 30_000) requestGps();
      return true;
    }
    if (!simSessionRef.current) requestGps();
    routeAbortRef.current?.abort();
    ++routeReqSeqRef.current;
    setRerouting(false);
    setNavActive(false);
    const message = simSessionRef.current
      ? 'The demo drive is running. Stop the demo to navigate from your real position.'
      : gps.status === 'denied' || gps.status === 'insecure'
        ? 'Location access is blocked for this page. Allow it in the browser settings, or enter an explicit origin.'
        : firstFixRef.current
          ? 'Your last GPS fix is more than 5 minutes old. Getting a new one — try again in a moment.'
          : gps.status === 'requesting' || gps.status === 'idle'
            ? 'Waiting for the first GPS fix — try again in a moment, or enter an explicit origin.'
            : 'No measured current location. Enable location access or enter an explicit origin. The demo position is not your location.';
    setRoutePreparation({ ...IDLE_PREPARATION, stage: 'error', message });
    showToast(message);
    return false;
  }, [showToast, gps.status, requestGps]);

  const startPreparedNavigation = useCallback(() => {
    if (!route) return;
    if (route.kind === 'GRAPH' && !isGuidableRoute(route) || route.diagnostics?.prepared && !isGuidableRoute(route)) {
      showToast('Planning preview only. Replan with a detailed road pack or a connected route service.');
      return;
    }
    // GPS-error accommodation: start is allowed within START_TOLERANCE_M (500 m)
    // of the planned origin OR of any point on the planned path. A start already
    // on the path begins guidance at the user's real along-route position
    // (catch-up), not at the origin. Beyond 500 m the route is not yours: replan.
    let startHint = 0;
    let startJoined = false;
    if (isGuidableRoute(route)) {
      if (!requireMeasuredOrigin()) return;
      const current = semiRef.current;
      const originM = haversineKm(current.estLat, current.estLon, route.polyline[0], route.polyline[1]) * 1000;
      const onPath = snapToRoute(route, current.estLat, current.estLon, 0);
      const pathM = onPath ? onPath.crossTrackM : Infinity;
      // Highway-level routes begin on the nearest signed road, which can be kilometres from a driveway: accept
      // the measured, disclosed access distance (+500 m) instead of the 500 m street-route tolerance.
      const startTolM = route.diagnostics?.guidanceLevel === 'HIGHWAY' ? Math.max(START_TOLERANCE_M, Math.min(25_000, (route.diagnostics.startSnapM ?? 0) + 500)) : START_TOLERANCE_M;
      if (Math.min(originM, pathM) > startTolM) {
        // The planned route starts somewhere else (for example the built-in demo). Replan it from the measured
        // position instead of refusing: the overview shows the real distance before guidance starts.
        const dLat = route.destLat, dLon = route.destLon;
        if (typeof dLat === 'number' && typeof dLon === 'number' && Number.isFinite(dLat) && Number.isFinite(dLon)) {
          showToast(`You are ${fmtDist(Math.min(originM, pathM) / 1000, units)} from this route. Replanning from your GPS position…`);
          void activatePreparedRoadRoute(
            { lat: current.estLat, lon: current.estLon, headingDeg: current.headingDeg },
            { lat: dLat, lon: dLon, label: route.destLabel || 'Destination' },
            route.profile, routeObjective, routeAvoid, false,
          );
        } else showToast(`You are ${Math.round(Math.min(originM, pathM))} m from the planned route (limit ${startTolM} m). Replan from your live position before starting.`);
        return;
      }
      if (onPath && pathM <= startTolM) {
        startHint = onPath.segIdx;
        startJoined = pathM <= 60;
        if (onPath.alongKm > 0.05) {
          showToast(`Joining route ${fmtDist(onPath.alongKm, units)} along · ${fmtDist(Math.max(0, route.totalDistanceKm - onPath.alongKm), units)} remaining`);
        } else if (pathM > 60) {
          showToast(`Start ${Math.round(pathM)} m from route (GPS tolerance ${START_TOLERANCE_M} m). Proceed to the highlighted road.`);
        }
      } else if (originM > 60) {
        showToast(`Start ${Math.round(originM)} m from route origin (GPS tolerance ${START_TOLERANCE_M} m). Proceed to the highlighted road.`);
      }
    } else {
      const anyRoute = route as ComputedRoute;
      if (anyRoute.pointCount >= 2) {
        const current = semiRef.current;
        const onPath = snapToRoute(anyRoute, current.estLat, current.estLon, 0);
        if (onPath && onPath.crossTrackM <= START_TOLERANCE_M) {
          startHint = onPath.segIdx;
          startJoined = onPath.crossTrackM <= 60;
        }
      }
    }
    hintSegRef.current = startHint;
    routeJoinedRef.current = startJoined;
    offRouteCountRef.current = 0;
    setRouteConfirmPending(false);
    setArrivedMsg(null);
    setNavActive(true);
    if (isGuidableRoute(route) && gps.lastFix && gps.lastFix.accuracyM > 100) {
      showToast(`Navigation started. GPS accuracy is ±${Math.round(gps.lastFix.accuracyM)} m, so the position may sit on a neighbouring road until it improves.`);
    }
    announcerRef.current.reset();
    // Start in max zoom-in 3D perspective (TREK keeps its track view).
    if (route.profile !== 'TOPO_TREK') {
      setViewOrientation('3D_DRIVE');
      setZoomDegSpan(MIN_SPAN);
    } else {
      setViewOrientation('2D_TRACK');
      setFollowUser(true);
    }
    // Warm the world the camera is about to see: DEM tiles along the route,
    // terrain around the destination, and street/building sectors (residence 3D
    // models included) covering both ends. Best-effort, never blocks start.
    try {
      const s = semiRef.current;
      const dLat = route.destLat, dLon = route.destLon;
      const hasDest = typeof dLat === 'number' && typeof dLon === 'number' && Number.isFinite(dLat) && Number.isFinite(dLon);
      void prefetchRouteDemTiles(route).catch(() => undefined);
      if (hasDest) {
        void prefetchTerrainArea(dLat as number, dLon as number, 0.07, 0).catch(() => undefined);
        if (Number.isFinite(s.estLat) && Number.isFinite(s.estLon)) {
          ensureCitySectorsForBbox(s.estLat - 0.02, s.estLon - 0.02, s.estLat + 0.02, s.estLon + 0.02);
        }
        ensureCitySectorsForBbox((dLat as number) - 0.02, (dLon as number) - 0.02, (dLat as number) + 0.02, (dLon as number) + 0.02);
      }
    } catch { /* warm is best-effort */ }
    const target = routeDestination(route);
    setFollowUser(true);
    if (route.profile !== 'TOPO_TREK' && navOrbitSec > 0 && target) {
      const now = performance.now();
      orbitRestore.current = null;
      setNavOrbit({ ...target, startedAt: now, endsAt: now + navOrbitSec * 1000 });
    }
  }, [route, requireMeasuredOrigin, showToast, navOrbitSec, activatePreparedRoadRoute, routeObjective, routeAvoid, units, gps.lastFix]);

  const handleSelectRoute = useCallback(
    (o: number, d: number, prof: RouteProfile, objOverride?: RouteObjective, avoidOverride?: RouteAvoidOptions) => {
      const s = semiRef.current;
      if (o === 0 && !requireMeasuredOrigin()) return;
      const origin = ADVOSM_NODES.find(n => n.id === o);
      const destination = ADVOSM_NODES.find(n => n.id === d);
      if (!destination || (o !== 0 && !origin)) { showToast('Select valid origin and destination coordinates.'); return; }
      const from = origin ? { lat: origin.lat, lon: origin.lon, headingDeg: 0 } : { lat: s.estLat, lon: s.estLon, headingDeg: s.headingDeg };
      setOriginId(o);
      setDestinationId(d);
      void activatePreparedRoadRoute(from, { lat: destination.lat, lon: destination.lon, label: destination.name }, prof, objOverride ?? routeObjective, avoidOverride ?? routeAvoid, false);
    },
    [activatePreparedRoadRoute, routeObjective, routeAvoid, showToast, requireMeasuredOrigin]
  );

  const handleVehicleChange = useCallback(
    (nextV: VehicleFuelConfig) => {
      setVehicle(nextV);
      setRoute((prev) => {
        if (!prev) return prev;
        const plan = planRouteStops(prev, nextV);
        return { ...prev, plannedStops: plan.stops, estimatedFuelUsed: plan.totalFuelUsed };
      });
    },
    []
  );

  const cycleCruiseDisplayMode = useCallback(() => {
    const order: CruiseDisplayMode[] = ['ALL', 'TIME', 'DISTANCE', 'REMAINING'];
    setCruiseDisplayMode((m) => order[(order.indexOf(m) + 1) % order.length]);
  }, []);

  const handleRoutePlaces = useCallback(
    async (
      fromIn: { lat: number; lon: number; label: string } | null,
      to: { lat: number; lon: number; label: string },
      prof: RouteProfile,
      objOverride?: RouteObjective,
      avoidOverride?: RouteAvoidOptions
    ) => {
      if (!fromIn && !requireMeasuredOrigin()) return;
      const s = semiRef.current;
      const from = fromIn
        ? { lat: fromIn.lat, lon: fromIn.lon, headingDeg: initialBearingDeg(fromIn.lat, fromIn.lon, to.lat, to.lon) }
        : { lat: s.estLat, lon: s.estLon, headingDeg: s.headingDeg };
      await activatePreparedRoadRoute(from, to, prof, objOverride ?? routeObjective, avoidOverride ?? routeAvoid, false);
    },
    [activatePreparedRoadRoute, routeObjective, routeAvoid, requireMeasuredOrigin]
  );

  const navigateToPoi = useCallback(
    (poi: PoiRecord, mode: 'DIRECT' | 'ROAD', prof: RouteProfile) => {
      setSelectedPoi(null);
      if (mode === 'ROAD') {
        setOpenSheet({ type: 'ROUTE' });
        void handleRoutePlaces(null, { lat: poi.lat, lon: poi.lon, label: poi.name }, prof);
        return;
      }
      // Compass mode is an explicit user choice, never a road-routing fallback.
      routeAbortRef.current?.abort();
      ++routeReqSeqRef.current;
      setRoutePreparation(IDLE_PREPARATION);
      setRerouting(false);
      userInitiatedRouteRef.current = true;
      setSimActive(false);
      const s = semiRef.current;
      const r = buildDirectRoute({ lat: s.estLat, lon: s.estLon }, { lat: poi.lat, lon: poi.lon, label: poi.name }, prof);
      setRoute(r);
      setRouteProfile(prof);
      hintSegRef.current = 0;
      simAlongKmRef.current = 0;
      setSimProgressFrac(0);
      lastAutoJcvStepRef.current = -1;
      announcerRef.current.reset();
      setArrivedMsg(null);
      setNavActive(true);
      setFollowUser(true);
      setNavMode('TREK');
      manualZoomAtRef.current = 0;
      showToast('Compass bearing only. This is not a road route.');
    },
    [handleRoutePlaces, showToast]
  );

  const launchDemoScenario = useCallback(
    async (sc: DemoScenario) => {
      routeAbortRef.current?.abort();
      const requestId = ++routeReqSeqRef.current;
      setRoutePreparation(IDLE_PREPARATION);
      setRerouting(false);
      userInitiatedRouteRef.current = true;
      const corridor = sc.id.startsWith('corridor-') ? OFFLINE_CORRIDORS.find(c => `corridor-${c.id}` === sc.id) : undefined;
      const r = corridor ? await routeSavedCorridor(corridor).catch(() => null) : sc.id.startsWith('shard-') ? await routeOfflineGeofabrik(sc.from,sc.to,sc.profile).catch(()=>null) : sc.id.startsWith('detail-')
        ? await loadLocalRoadRoute(sc.from, sc.to, sc.profile, {}).catch(() => null)
        : buildCoordinateRoute({ lat: sc.from.lat, lon: sc.from.lon, headingDeg: 0 }, sc.to, sc.profile, enabledRegions, jjLab.routing);
      if (requestId !== routeReqSeqRef.current) return;
      if (!r) { showToast(corridor ? 'Save the complete corridor first; no approximate route was substituted.' : 'Detailed OSM pack unavailable. Open online once to prepare offline assets.'); return; }
      if (corridor && r.diagnostics?.guidanceLevel === 'PREVIEW') showToast('Planning simulation only. Border access and hours are not verified.');
      setRouteConfirmPending(false);
      setRoute(r);
      setRouteProfile(sc.profile);
      hintSegRef.current = 0;
      simAlongKmRef.current = 0;
      setSimProgressFrac(0);
      wrongTurnStepsRef.current = 0;
      lastAutoJcvStepRef.current = -1;
      trailRef.current.clear();
      setBreadcrumbVersion((v) => v + 1);
      announcerRef.current.reset();
      setArrivedMsg(null);
      setSelectedPoi(null);

      const startBrg = r.maneuvers[0]?.departBearingDeg ?? 0;
      const startEle = r.polyline[2] || sampleOfflineElevationMeters(sc.from.lat, sc.from.lon);
      pushLiveKinematics(r.polyline[0], r.polyline[1], startEle, startBrg, 12);
      setSemiGps((p) => ({
        ...p,
        estLat: r.polyline[0],
        estLon: r.polyline[1],
        estEle: Math.round(startEle),
        headingDeg: startBrg,
        headingSource: 'GPS_COG',
        speedMps: 12,
        driftRadiusM: 4,
      }));
      setCenterLat(r.polyline[0]);
      setCenterLon(r.polyline[1]);
      setZoomDegSpan(0.015);
      setNavMode(sc.profile === 'TOPO_TREK' ? 'TOPO' : 'AUTO');
      if (sc.default3d) setViewOrientation('3D_DRIVE');
      if (sc.id === 'detail-morrisville-scene') setLayers(p=>({...p, satellite:true, buildings:true}));
      setFollowUser(true);
      setNavActive(true);
      setDemoSeekVersion(v=>v+1);
      setSimPaused(false);
      setSimActive(true);
      if (r.diagnostics?.elevationSource === 'HYPSOMETRIC_MODEL') {
        void enrichRouteElevation(r, { onlineAllowed: typeof navigator === 'undefined' || navigator.onLine !== false }).then((enriched) => {
          if (enriched.diagnostics?.elevationComplete) setRoute((cur) => (cur && cur.destLabel === r.destLabel ? enriched : cur));
        }).catch(() => undefined);
      }
    },
    [enabledRegions, jjLab.routing, pushLiveKinematics, showToast]
  );

  useEffect(()=>{const onPreview=async(e:Event)=>{try{const id=(e as CustomEvent<string>).detail;const plans=await fetch('/neighborhood-demos.json').then(r=>r.json());const plan=plans.find((v:{id:string})=>v.id===id);if(!plan)return;setOpenSheet(null);await launchDemoScenario({id:'shard-'+id,title:id,subtitle:'OSM neighborhood excerpt',sectorId:id,from:plan.from,to:plan.to,profile:'AUTO_FAST',default3d:true});}catch{showToast('The neighborhood route is not available offline.');}};window.addEventListener('watchnav:preview-shard',onPreview);return()=>window.removeEventListener('watchnav:preview-shard',onPreview);},[launchDemoScenario,showToast]);
  useEffect(() => {
    const preview = (event: Event) => {
      const plan = OFFLINE_CORRIDORS.find(c => c.id === (event as CustomEvent<string>).detail);
      if (!plan) return;
      setOpenSheet(null);
      void launchDemoScenario({ id: `corridor-${plan.id}`, title: plan.title, subtitle: plan.place,
        sectorId: plan.shards[0], from: plan.from, to: plan.to, profile: 'AUTO_FAST', default3d: true });
    };
    window.addEventListener('watchnav:preview-corridor', preview);
    return () => window.removeEventListener('watchnav:preview-corridor', preview);
  }, [launchDemoScenario]);
  const scrubSimProgress = useCallback(
    (frac: number) => {
      if (!route || route.pointCount < 2) return;
      const clamped = Math.max(0, Math.min(0.995, frac));
      const km = clamped * route.totalDistanceKm;
      simAlongKmRef.current = km;
      setSimProgressFrac(clamped);
      setDemoSeekVersion(v=>v+1);
      setArrivedMsg(null);
      hintSegRef.current = 0;
      wrongTurnStepsRef.current = 0;
      const s = sampleRouteAtKm(route, km);
      pushLiveKinematics(s.lat, s.lon, s.ele, s.course, s.realisticMps);
      setSemiGps((p) => ({
        ...p,
        estLat: s.lat,
        estLon: s.lon,
        estEle: Math.round(s.ele),
        headingDeg: Math.round(s.course),
        speedMps: Math.round(s.realisticMps * 10) / 10,
      }));
      setFollowUser(true);
      setRouteConfirmPending(false);
      if (!simActive) setSimPaused(true);
      setSimActive(true);
      setNavActive(true);
    },
    [route, sampleRouteAtKm, pushLiveKinematics, simActive]
  );

  const rewindRouteSim = useCallback(() => {
    if (!route || route.totalDistanceKm <= 0 || !simActive) return;
    const km = rewindDemoKm(simAlongKmRef.current, route.totalDistanceKm, sampleRouteAtKm(route, simAlongKmRef.current).realisticMps, 15);
    scrubSimProgress(km / route.totalDistanceKm);
  }, [route, simActive, sampleRouteAtKm, scrubSimProgress]);

  const toggleRouteSim = useCallback(() => {
    if (!route || route.pointCount < 2) return;
    userInitiatedRouteRef.current = true;
    if (simActive) {
      if (!simPaused) { setSimProgressFrac(simAlongKmRef.current / route.totalDistanceKm); setSimPaused(true); return; }
      if (simAlongKmRef.current >= route.totalDistanceKm) scrubSimProgress(0);
      setNavActive(true); setSimPaused(false); return;
    }
    if (simAlongKmRef.current >= route.totalDistanceKm) simAlongKmRef.current = 0;
    scrubSimProgress(simAlongKmRef.current / route.totalDistanceKm);
    setSimPaused(false);
    if (zoomDegSpan > 0.25 && route.totalDistanceKm < 80) setZoomDegSpan(0.016);
    if (route.diagnostics?.elevationSource === 'HYPSOMETRIC_MODEL') {
      void enrichRouteElevation(route,{onlineAllowed:navigator.onLine}).then(enriched=>{
        if(enriched.diagnostics?.elevationComplete) setRoute(cur=>cur===route ? enriched : cur);
      }).catch(()=>undefined);
    }
  }, [route, scrubSimProgress, zoomDegSpan, simActive, simPaused]);

  const stopRouteSim = useCallback(() => {
    setSimActive(false);
    setDemoPanelOpen(false);
    setSimPaused(false);
    setNavActive(false);
    wrongTurnStepsRef.current = 0;
  }, []);

  const triggerWrongTurn = useCallback(() => {
    if (!route) return;
    if (!simActive) setSimActive(true);
    setSimPaused(false);
    setNavActive(true);
    setFollowUser(true);
    wrongTurnStepsRef.current = 5;
  }, [route, simActive]);

  const clearNearbyPlaces = useCallback(() => {
    nearbyAbort.current?.abort(); setNearbyPois([]); setNearbyCategory(null); setNearbyBusy(false); setNearbyMessage('');
  }, []);
  useEffect(() => () => nearbyAbort.current?.abort(), []);
  const searchAround = useCallback(async (category: NearbyCategory) => {
    nearbyAbort.current?.abort();
    const controller = new AbortController(); nearbyAbort.current = controller;
    const k = kinematicsRef.current;
    const point = followUser ? {lat:k.lat,lon:k.lon} : pan3d ?? {lat:centerLat,lon:centerLon};
    setNearbyCategory(category); setNearbyPois([]); setNearbyBusy(true); setNearbyMessage('Checking bundled places…');
    let cached: PoiRecord[] = [];
    try {
      cached = await localNearbyPlaces(point,category);
      if (controller.signal.aborted) return;
      setNearbyPois(cached);
      if (!navigator.onLine) {
        setNearbyMessage(cached.length ? `${cached.length} local places · offline` : 'No bundled places for this category here'); return;
      }
      if (Date.now() - lastNearbyRequest.current < 5000) {
        setNearbyMessage(cached.length ? `${cached.length} local places · live search cooling down` : 'Please allow a few seconds between live searches'); return;
      }
      lastNearbyRequest.current = Date.now();
      setNearbyMessage(cached.length ? `${cached.length} local places · checking OpenStreetMap…` : 'Checking OpenStreetMap…');
      const live = await liveNearbyPlaces(point,category,controller.signal);
      if (controller.signal.aborted) return;
      const combined = nearbyResults([...live,...cached],point,category);
      setNearbyPois(combined); setNearbyMessage(combined.length ? `${combined.length} mapped places · local and OpenStreetMap` : 'No mapped places found nearby');
    } catch { if (!controller.signal.aborted) setNearbyMessage(cached.length ? `${cached.length} local places · online provider unavailable` : 'No local places available · online provider unavailable'); }
    finally { if (!controller.signal.aborted) setNearbyBusy(false); }
  }, [followUser,pan3d,centerLat,centerLon]);

  // Ambient mapped places on the map itself (2D and 3D): bundled OSM + saved packs, refreshed only when the
  // camera crosses a ~1 km cell, so gas/restaurant/service icons are present without opening Search around.
  useEffect(() => {
    if (!layers.pois || glanceMode) { ambientAbort.current?.abort(); ambientKeyRef.current = ''; setAmbientPois(old => old.length ? [] : old); return; }
    const k = kinematicsRef.current;
    const point = followUser ? { lat: k.lat, lon: k.lon } : pan3d ?? { lat: centerLat, lon: centerLon };
    const key = `${Math.round(point.lat * 100)}:${Math.round(point.lon * 100)}`;
    if (ambientKeyRef.current === key) return;
    ambientKeyRef.current = key;
    const controller = new AbortController(); ambientAbort.current?.abort(); ambientAbort.current = controller;
    const timer = window.setTimeout(() => {
      void ambientNearbyPlaces(point, controller.signal).then((points) => { if (!controller.signal.aborted) setAmbientPois(points); }).catch(() => undefined);
    }, 650);
    return () => window.clearTimeout(timer);
  }, [layers.pois, glanceMode, followUser, pan3d, centerLat, centerLon, semiGps.estLat, semiGps.estLon]);
  useEffect(() => () => ambientAbort.current?.abort(), []);
  const displayPois = useMemo(() => {
    const seen = new Set<string>(), out: PoiRecord[] = [];
    for (const poi of [...nearbyPois, ...ambientPois]) {
      const nearKey = `${poi.kind}|${poi.name.toLowerCase()}|${Math.round(poi.lat * 5000)}|${Math.round(poi.lon * 5000)}`;
      if (seen.has(poi.id) || seen.has(nearKey)) continue;
      seen.add(poi.id); seen.add(nearKey); out.push(poi);
      if (out.length >= 28) break;
    }
    return out;
  }, [nearbyPois, ambientPois]);
  const handleCheckWaypoint = useCallback(
    (wpId: string) => {
      const sorted = [...trekWaypoints].sort((a, b) => a.order - b.order);
      const target = sorted.find((w) => w.id === wpId);
      if (!target) return;
      const checked = sorted.filter((w) => w.checked);
      const fix = applyLandmarkCheckInFix({
        checkedWaypoint: target,
        previousCheckedWaypoint: checked.length ? checked[checked.length - 1] : null,
        stepsSinceLastFix: semiGps.stepsSinceLastFix,
        currentCalibration: calibration,
      });
      setCalibration(fix.refinedCalibration);
      pushLiveKinematics(fix.snappedLat, fix.snappedLon, fix.snappedEle, semiGps.headingDeg, semiGps.speedMps);
      setSemiGps((p) => ({
        ...p,
        estLat: fix.snappedLat,
        estLon: fix.snappedLon,
        estEle: fix.snappedEle,
        driftRadiusM: fix.resetDriftM,
        stepsSinceLastFix: 0,
        distanceSinceLastFixM: 0,
      }));
      setCenterLat(fix.snappedLat);
      setCenterLon(fix.snappedLon);
      setTrekWaypoints((prev) =>
        prev.map((w) => (w.id === wpId ? { ...w, checked: true, checkedAt: Date.now(), stepsAtCheck: semiGps.sessionSteps } : w))
      );
    },
    [trekWaypoints, semiGps.stepsSinceLastFix, semiGps.sessionSteps, semiGps.headingDeg, semiGps.speedMps, calibration, pushLiveKinematics]
  );

  const handleAddWaypoint = useCallback((wp: Omit<TrekWaypoint, 'id' | 'order' | 'checked'>) => {
    setTrekWaypoints((prev) => [
      ...prev,
      { ...wp, id: `wp-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, order: prev.length + 1, checked: false },
    ]);
  }, []);

  // ---------------- Configurable Action Button Dispatcher ----------------
  const executeActionButton = useCallback(() => {
    switch (actionBinding) {
      case 'COLOR_MODE': {
        const idx = COLOR_CYCLE.indexOf(mapTheme);
        const next = COLOR_CYCLE[(idx + 1) % COLOR_CYCLE.length];
        setMapTheme(next);
        const isLightTheme = next === 'DAY' || next === 'SYGIC_VIBRANT' || next === 'TOPO_ALPINE' || next === 'HIGH_CONTRAST';
        setUiAppearance(isLightTheme ? 'LIGHT' : 'DARK');
        onSyncUiAppearance?.(isLightTheme ? 'LIGHT' : 'DARK');
        showToast(`Look: ${next.replace('_', ' ')}`);
        break;
      }
      case 'SAVE_LOCATION': {
        const s = semiRef.current;
        const pin: SavedLocationPin = {
          id: `pin-${Date.now()}`,
          name: `Saved Pin #${savedPins.length + 1}`,
          lat: Math.round(s.estLat * 100000) / 100000,
          lon: Math.round(s.estLon * 100000) / 100000,
          ele: s.estEle,
          savedAt: Date.now(),
        };
        setSavedPins((prev) => [pin, ...prev]);
        handleAddWaypoint({
          name: pin.name,
          category: 'MARKER',
          notes: 'Saved via Action Button',
          lat: pin.lat,
          lon: pin.lon,
          ele: pin.ele,
        });
        showToast(`Saved ${pin.name}`);
        break;
      }
      case 'TREK_CHECK': {
        const nextUnchecked = [...trekWaypoints].sort((a, b) => a.order - b.order).find((w) => !w.checked);
        if (nextUnchecked) {
          handleCheckWaypoint(nextUnchecked.id);
          showToast(`Checked #${nextUnchecked.order} ${nextUnchecked.name}`);
        } else {
          showToast('All landmarks checked');
        }
        break;
      }
      case 'TOGGLE_FULLSCREEN': {
        setFullScreenMap((v) => {
          showToast(!v ? 'Full Screen Map ON' : 'Dock Restored');
          return !v;
        });
        break;
      }
      case 'TOGGLE_3D': {
        setViewOrientation((prev) => {
          const next: ViewOrientationMode =
            prev === '2D_NORTH' ? '2D_TRACK' : prev === '2D_TRACK' ? '3D_DRIVE' : '2D_NORTH';
          if (next !== '2D_NORTH') setFollowUser(true);
          showToast(next === '3D_DRIVE' ? '3D Perspective' : next === '2D_TRACK' ? '2D Track-Up' : '2D North-Up');
          return next;
        });
        break;
      }
      case 'TOGGLE_JCV': {
        if (jcvOpen) {
          setJcvOpen(false);
          showToast('JCV Closed');
        } else {
          openJcvWithTimer();
          showToast(`JCV Open (${jcvSettings.durationSec}s)`);
        }
        break;
      }
      case 'TOGGLE_ULTRATRAC_AOD': {
        setPowerMode((prev) => {
          const next: PowerMode = prev === 'ULTRATRAC_AOD' ? 'BALANCED' : 'ULTRATRAC_AOD';
          if (next === 'ULTRATRAC_AOD') setMapTheme('AOD_PHOSPHOR');
          else if (mapTheme === 'AOD_PHOSPHOR') setMapTheme('NIGHT');
          showToast(next === 'ULTRATRAC_AOD' ? 'UltraTrac AOD ON' : 'Balanced Mode');
          return next;
        });
        break;
      }
      case 'MARK_STEP': {
        pdrRef.current.injectSimulatedStep(2.4);
        showToast(`Step #${semiRef.current.sessionSteps + 1}`);
        break;
      }
      case 'FORCE_AOD': {
        setForceAod((v) => {
          showToast(!v ? 'AOD display forced on' : 'AOD display off');
          return !v;
        });
        break;
      }
      case 'REROUTE': {
        rerouteFromHere();
        showToast('Recalculating Route…');
        break;
      }
    }
  }, [
    actionBinding,
    mapTheme,
    savedPins.length,
    trekWaypoints,
    jcvOpen,
    jcvSettings.durationSec,
    handleAddWaypoint,
    handleCheckWaypoint,
    openJcvWithTimer,
    rerouteFromHere,
    onSyncUiAppearance,
    showToast,
  ]);

  // Listen for watchOS Shortcuts URL trigger (?action=trigger) once on load
  const urlActionFiredRef = useRef(false);
  useEffect(() => {
    if (urlActionFiredRef.current || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('action') === 'trigger') {
      urlActionFiredRef.current = true;
      window.setTimeout(() => executeActionButton(), 250);
    }
  }, [executeActionButton]);

  // Session 9: feed the auto-downloader (route corridor + current position). It runs only when the user's
  // policy and the network allow it, and skips position runs at high speed (demo) to avoid lag.
  useEffect(() => { setAutoDownloadRoute(route && route.pointCount > 1 ? route : null); }, [route]);
  const autoPosKey = `${Math.round(semiGps.estLat * 40)}:${Math.round(semiGps.estLon * 40)}`;
  useEffect(() => { if ((semiGps.speedMps ?? 0) < 45) setAutoDownloadPosition(semiGps.estLat, semiGps.estLon); }, [autoPosKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleImportFiles = useCallback(
    async (files: FileList) => {
      for (const file of Array.from(files)) {
        const lower = file.name.toLowerCase();
        if (lower.endsWith('.hgt')) {
          const buf = await file.arrayBuffer();
          const res = addHgtTile(file.name, buf);
          if (res.ok) {
            await persistDemFile(file.name, buf);
            tilePoolRef.current.clearAll();
            setSectorVersion((v) => v + 1);
          }
          showToast(res.message);
          continue;
        }
        if (lower.endsWith('.gpx') || lower.endsWith('.xml')) {
          const { pack, waypoints } = await parseGpxFile(file, isSeries6LowRam ? 1200 : 3500);
          setMapPacks((prev) => [pack, ...prev]);
          if (waypoints.length) setTrekWaypoints((prev) => [...prev, ...waypoints.map((w, i) => ({ ...w, order: prev.length + i + 1 }))]);
          if (pack.customTrackPoints && pack.customTrackPoints.length >= 3) {
            setFollowUser(false);
            setViewOrientation('2D_NORTH');
            setCenterLat(pack.customTrackPoints[0]);
            setCenterLon(pack.customTrackPoints[1]);
            setZoomDegSpan(0.35);
          }
        } else {
          const img = await inspectGarminImgFile(file);
          setMapPacks((prev) => [img, ...prev]);
          showToast('IMG header inspected only. No routable road graph was imported.');
        }
      }
    },
    [isSeries6LowRam, showToast]
  );

  const requestImu = useCallback(async () => {
    const st = await pdrRef.current.requestAppleWatchSensorPermissions();
    setSemiGps((p) => ({ ...p, imuPermission: st }));
  }, []);

  const toggleGlideSensor = useCallback(async () => {
    const tracker = glideEvidenceRef.current;
    const status = tracker.snapshot().status;
    if (status === 'LISTENING' || status === 'ACTIVE' || status === 'MOTION_ONLY') { tracker.disable(); return; }
    const next = await tracker.enable();
    if (next === 'DENIED' || next === 'UNAVAILABLE') showToast(tracker.snapshot().message);
  }, [showToast]);

  const jumpTo = useCallback((lat: number, lon: number, span?: number) => {
    setFollowUser(false);
    setViewOrientation('2D_NORTH');
    setCenterLat(lat);
    setCenterLon(lon);
    if (span) setZoomDegSpan(span);
  }, []);

  const jumpToModel3D = useCallback(
    (lat: number, lon: number) => {
      // Position camera ~95m south looking north straight at the 3D landmark!
      const camLat = lat - 0.00085;
      const ele = sampleOfflineElevationMeters(camLat, lon);
      pushLiveKinematics(camLat, lon, ele, 0, 0);
      setSemiGps((p) => ({ ...p, estLat: camLat, estLon: lon, estEle: ele, headingDeg: 0, speedMps: 0 }));
      setFollowUser(true);
      setZoomDegSpan(0.014);
      setViewOrientation('3D_DRIVE');
    },
    [pushLiveKinematics]
  );

  // ---------------- Viewport & Interaction ----------------
  const viewLat = followUser ? semiGps.estLat : centerLat;
  const viewLon = followUser ? semiGps.estLon : centerLon;
  const rotationDeg = viewOrientation === '2D_TRACK' ? Math.round(semiGps.headingDeg / 2) * 2 : 0;

  const handleDownloadCurrentViewOta = useCallback(async () => {
    const url = buildLiveOsmBboxUrl(viewLat, viewLon, 0.011);
    await handleDownloadOtaUrl(url, `Local Area ${viewLat.toFixed(3)},${viewLon.toFixed(3)}`);
  }, [viewLat, viewLon, handleDownloadOtaUrl]);

  const onViewChange = useCallback(
    (lat: number, lon: number, zoom?: number) => {
      // A manual pan or zoom takes the camera: cancel the destination orbit.
      if (navOrbit) {
        setNavOrbit(null);
        orbitRestore.current = null;
      }
      if (Math.abs(lat - viewLat) > 1e-6 || Math.abs(lon - viewLon) > 1e-6) {
        // Dragging in 3D keeps the perspective: the camera pans instead of switching view modes
        if (viewOrientation === '3D_DRIVE') setPan3d({ lat, lon });
        setFollowUser(false);
        setCenterLat(lat);
        setCenterLon(lon);
      }
      if (zoom !== undefined) {
        setZoomDegSpan(zoom);
        manualZoomAtRef.current = Date.now();
      }
    },
    [viewOrientation, viewLat, viewLon, navOrbit]
  );

  const onMapTap = useCallback(
    (lat: number, lon: number) => {
      if (tapToAddWaypointMode) {
        handleAddWaypoint({
          name: `Visual Fix #${trekWaypoints.length + 1}`,
          category: 'MARKER',
          notes: 'Dropped on map',
          lat,
          lon,
          ele: sampleOfflineElevationMeters(lat, lon),
        });
        setTapToAddWaypointMode(false);
        setNavMode('TREK');
        return;
      }
      setSelectedPoi(null);
    },
    [tapToAddWaypointMode, trekWaypoints.length, handleAddWaypoint]
  );

  // Map modes do real work: TOPO shows contours and a topo look, AUTO is the driving view, TREK shows landmarks
  const applyNavMode = useCallback((m: NavMode) => {
    setNavMode(m);
    if (m === 'TOPO') {
      setShowContours(true);
      setMapTheme((t) => (t === 'NIGHT' || t === 'NVG_RED' || t === 'AOD_PHOSPHOR' ? 'TOPO_ALPINE' : t));
      setZoomDegSpan((z) => Math.max(z, 0.05));
    } else if (m === 'TREK') {
      setShowContours(true);
      setZoomDegSpan((z) => Math.min(Math.max(z, 0.02), 0.4));
    } else {
      setShowContours(false);
      setMapTheme((t) => (t === 'TOPO_ALPINE' ? 'NIGHT' : t));
    }
  }, []);

  const cycleViewOrientation = () => {
    if (navOrbit) stopOrbit();
    setViewOrientation((prev) => {
      if (prev === '2D_NORTH') {
        setFollowUser(true);
        return '2D_TRACK';
      }
      if (prev === '2D_TRACK') {
        setFollowUser(true);
        if (zoomDegSpan > 0.08) setZoomDegSpan(0.016);
        return '3D_DRIVE';
      }
      return '2D_NORTH';
    });
  };

  // ---------------- Expose controls for Desktop Hardware Shell ----------------
  useEffect(() => {
    const exposedControls: WatchExternalControls = ({
      glanceMode, setGlanceMode,
      previewDestination,orbiting:!!navOrbit,routeInfo:route?{label:route.destLabel||'Route destination',origin:route.diagnostics?.requestedFrom?.label||(route.destLabel===defaultDemo.to.label&&Math.abs(route.polyline[0]-defaultDemo.from.lat)<.001?defaultDemo.from.label:route.maneuvers[0]?.roadName)||'Route origin',profile:route.profile,km:route.totalDistanceKm,minutes:route.totalDurationMin,turns:route.maneuvers.length,lat:route.destLat??route.polyline[(route.pointCount-1)*4],lon:route.destLon??route.polyline[(route.pointCount-1)*4+1]}:null,
      structuresOn:layers.buildings,reliefOn:terrainRelief>0,toggleStructures:()=>setLayers(l=>({...l,buildings:!l.buildings})),toggleRelief:()=>setTerrainRelief(v=>v>0?0:1.5),openRoutePlanner:()=>setOpenSheet({type:'ROUTE',tab:'ROUTE'}),
      triggerStepBurst: (n) => {
        for (let i = 0; i < n; i++) window.setTimeout(() => pdrRef.current.injectSimulatedStep(2.4), i * 480);
      },
      adjustHeading: (deg) => {
        const clean = ((deg % 360) + 360) % 360;
        pushLiveKinematics(semiRef.current.estLat, semiRef.current.estLon, semiRef.current.estEle, clean, semiRef.current.speedMps);
        setSemiGps((p) => ({ ...p, headingDeg: clean, headingSource: 'MANUAL_BEZEL' }));
      },
      toggleAutoWalkPace: () => setSemiGps((p) => ({ ...p, paceAutoWalk: !p.paceAutoWalk })),
      openCalibrationSheet: () => {
        setNavMode('TREK');
        setOpenSheet({ type: 'TREK', tab: 'CALIBRATE' });
      },
      openOtaSheet: () => setOpenSheet({ type: 'SYSTEM', tab: 'OTA' }),
      openStatsLabSheet: (tab = 'STATS') => setOpenSheet({ type: 'STATS_LAB', tab }),
      openGuideToolsSheet: (tab = 'GUIDE') => setOpenSheet({ type: 'GUIDE_TOOLS', tab }),
      toggleRouteSim,
      launchDemoScenario,
      setSimSpeedMult,
      simSpeedMult,
      scrubSimProgress,
      simProgressFrac,
      triggerWrongTurn,
      viewOrientation,
      setViewOrientation,
      jcvPreviewOpen: jcvOpen,
      toggleJcvPreview: () => (jcvOpen ? setJcvOpen(false) : openJcvWithTimer()),
      jcvSettings,
      setJcvSettings,
      fullScreenMap,
      toggleFullScreenMap: () => setFullScreenMap((v) => !v),
      forceAod,
      toggleForceAod: () => setForceAod((v) => !v),
      typography,
      setTypography,
      uiAppearance,
      toggleUiAppearance,
      mapTheme,
      setMapTheme,
      textScale,
      toggleTextScale: () => setTextScale((t) => (t === 'STD' ? 'LARGE' : 'STD')),
      actionBinding,
      setActionBinding,
      triggerActionButton: executeActionButton,
      jjLab,
      setJjLab,
      recomputeRouteWithLab: rerouteFromHere,
      otaState,
      downloadOtaUrl: handleDownloadOtaUrl,
      simActive,
      simPaused,
      gpsStatus: gps.status,
      navActive,
      terrainQa,
      jumpToPresetSector: (sector) => {
        setSimActive(false);
        setTerrainQa(sector === 'BLUEFIELD_I77');
        if (sector === 'NYC_LA_VIEW') handleSelectRoute(1, 55, 'AUTO_FAST');
        else if (sector === 'CRIPPLE_CREEK_TOPO') {
          setNavMode('TREK');
          jumpTo(38.7468, -105.1782, 0.018);
        } else if (sector === 'GOLDEN_HD') launchDemoScenario(BUILTIN_DEMO_SCENARIOS[0]);
        else if (sector === 'HOUSTON_HD') launchDemoScenario(BUILTIN_DEMO_SCENARIOS[1]);
        else if (sector === 'SF_HD') launchDemoScenario(BUILTIN_DEMO_SCENARIOS[3]);
        else if (sector === 'NYC_START') {
          pushLiveKinematics(40.7128, -74.006, 10, 270, 0);
          setSemiGps((p) => ({ ...p, estLat: 40.7128, estLon: -74.006, estEle: 10, driftRadiusM: 5 }));
          jumpTo(40.7128, -74.006, 0.9);
        } else if (sector === 'MOAB_S5') {
          setNavMode('TOPO');
          jumpTo(38.5733, -109.5498, 0.022);
        } else if (sector === 'BLUEFIELD_I77') {
          // A visual terrain QA camera, NOT an invented route or GPS fix. Measured
          // Bluefield/US-52/I-77 Terrarium parent tiles are bundled for this location.
          const lat = 37.275, lon = -81.143;
          setRoute(null);
          setNavActive(false);
          setRouteConfirmPending(false);
          setNavMode('TOPO');
          setViewOrientation('3D_DRIVE');
          setMapTheme('DAY');
          setLayers((prev) => ({ ...prev, satellite: true, topo: true, buildings: true }));
          setPan3d({ lat, lon, headingDeg: 135 });
          setCenterLat(lat);
          setCenterLon(lon);
          setFollowUser(false);
          setZoomDegSpan(0.018);
          showToast('Bluefield terrain QA · preview camera only · no live GPS/route');
        }
      },
      semiGps,
      calibration,
      telemetry,
      stats,
      navMode,
      setNavMode: applyNavMode,
      powerMode,
      setPowerMode: (m) => {
        setPowerMode(m);
        if (isAodPowerMode(m)) setMapTheme('AOD_PHOSPHOR');
        else if (mapTheme === 'AOD_PHOSPHOR') setMapTheme('NIGHT');
      },
      toggleGpsBlackout: () => setSemiGps((p) => ({ ...p, gpsBlackout: !p.gpsBlackout })),
      routeObjective,
      setRouteObjective: (o) => {
        setRouteObjective(o);
        if (route && route.destinationId > 0) {
          handleSelectRoute(route.originId, route.destinationId, route.profile, o, routeAvoid);
        } else if (route && route.destLat !== undefined && route.destLon !== undefined) {
          void handleRoutePlaces(!navActive ? route.diagnostics?.requestedFrom ?? null : null, route.diagnostics?.requestedTo ?? { lat: route.destLat, lon: route.destLon, label: route.destLabel || 'Destination' }, route.profile, o, routeAvoid);
        }
      },
      routeAvoid,
      setRouteAvoid: (a) => {
        setRouteAvoid(a);
        if (route && route.destinationId > 0) {
          handleSelectRoute(route.originId, route.destinationId, route.profile, routeObjective, a);
        } else if (route && route.destLat !== undefined && route.destLon !== undefined) {
          void handleRoutePlaces(!navActive ? route.diagnostics?.requestedFrom ?? null : null, route.diagnostics?.requestedTo ?? { lat: route.destLat, lon: route.destLon, label: route.destLabel || 'Destination' }, route.profile, routeObjective, a);
        }
      },
      selectContinentalRoute: (fromId, toId, prof) => handleSelectRoute(fromId, toId, prof),
      cruiseEnabled,
      toggleCruiseEnabled: () => setCruiseEnabled((v) => !v),
      cruiseDisplayMode,
      cycleCruiseDisplayMode,
      satelliteOn: layers.satellite,
      toggleSatellite: () => setLayers((l) => ({ ...l, satellite: !l.satellite })),
      weatherOn: layers.weather,
      weatherFxOn,
      toggleWeatherAll,
      weatherSeverityLevel: wxSeverity,
      weatherRadarAt: layers.weather ? radarFrameTimeAt(weatherMapPosition.current.lat, weatherMapPosition.current.lon) : null,
      toggleWeather: toggleWeatherAll,
      weatherProfile,
      weatherBusy,
      refreshWeather: refreshWeatherNow,
      forwardStatus,
      predownloadForwardNow: () => {
        if (!route) return;
        const alongKm = progress?.alongKm ?? 0;
        const res = enqueueForwardRouteCorridor(route, alongKm, Math.max(4, forwardLookaheadMiles * 1.60934), `Fwd: ${route.destLabel || 'Route'}`);
        showToast(res.queuedTiles > 0 ? `Queued ${res.queuedTiles} forward tile(s)` : 'Forward route already cached!');
      },
      openAlertsSheet: () => setOpenSheet({ type: 'ALERTS' }),
      routePlaces: (f, t, prof) => handleRoutePlaces(f, t, prof),
      prepareWorkspaceRoute: (f, t, prof) => activatePreparedRoadRoute({ lat: f.lat, lon: f.lon, headingDeg: initialBearingDeg(f.lat, f.lon, t.lat, t.lon) }, t, prof, routeObjective, routeAvoid, false),
      trafficStatusMsg,
      refreshLiveFeeds,
    });
    onExposeControls?.(exposedControls);
    (window as unknown as { __watchnavControls?: WatchExternalControls }).__watchnavControls = exposedControls; // test hook (session 9)
  }, [
    onExposeControls,glanceMode,setGlanceMode,previewDestination,navOrbit,layers.buildings,terrainRelief,
    semiGps,
    calibration,
    telemetry,
    stats,
    navMode,
    applyNavMode,
    powerMode,
    handleSelectRoute,
    handleRoutePlaces,
    refreshWeatherNow,
    weatherProfile,
    weatherBusy,
    weatherViewSeq,
    forwardStatus,
    forwardLookaheadMiles,
    layers.satellite,
    layers.weather,
    weatherFxOn,
    toggleWeatherAll,
    wxSeverity,
    jumpTo,
    simActive,
    simSpeedMult,
    simProgressFrac,
    viewOrientation,
    jcvOpen,
    jcvSettings,
    fullScreenMap,
    uiAppearance,
    toggleUiAppearance,
    mapTheme,
    textScale,
    forceAod,
    typography,
    actionBinding,
    executeActionButton,
    jjLab,
    rerouteFromHere,
    otaState,
    handleDownloadOtaUrl,
    toggleRouteSim,
    launchDemoScenario,
    scrubSimProgress,
    triggerWrongTurn,
    openJcvWithTimer,
    gps.status,
    navActive,
    pushLiveKinematics,
  ]);

  const sortedWps = useMemo(() => [...trekWaypoints].sort((a, b) => a.order - b.order), [trekWaypoints]);
  const nextWp = sortedWps.find((w) => !w.checked);
  const nextWpStats = useMemo(() => {
    if (!nextWp) return null;
    return {
      distM: Math.round(haversineKm(semiGps.estLat, semiGps.estLon, nextWp.lat, nextWp.lon) * 1000),
      brng: Math.round(initialBearingDeg(semiGps.estLat, semiGps.estLon, nextWp.lat, nextWp.lon)),
    };
  }, [nextWp, semiGps.estLat, semiGps.estLon]);

  const scaleLabel = useMemo(() => fmtDist(zoomDegSpan * 111.32 * 0.22, units), [zoomDegSpan, units]);
  const aod = isAodPowerMode(effectivePowerMode);
  // The line the map draws: re-traced along the road in the aerial tiles for generalized routes (see imageryRouteAlign.ts).
  const mapRoute = useImageryAlignedRoute(route, layers.satellite && !aod, progress?.alongKm ?? 0, isSeries6LowRam);
  const renderPowerMode: PowerMode = effectivePowerMode;
  const isLight = uiAppearance === 'LIGHT' && !aod;
  const isRoundedBezel = hardwareProfile !== 'FULL_BLEED';
  const topBarInsetCls =
    hardwareProfile === 'ULTRA_49'
      ? 'top-2 left-4 right-4'
      : isRoundedBezel
        ? 'top-1.5 left-3.5 right-3.5'
        : 'top-1.5 left-2 right-2';
  const glass = aod
    ? 'bg-black border-emerald-600/50 text-emerald-400'
    : isLight
      ? 'bg-white/90 border-slate-300 text-slate-900 shadow-sm backdrop-blur'
      : 'bg-zinc-950/85 border-zinc-600/70 text-white backdrop-blur';

  // Local streets, buildings & signage auto-load natively via runForwardPredownload (no manual HUD button needed).

  // Subtle Eco-Glide perimeter edge tint (JJ's Lab #2)
  const ecoRingClass =
    jjLab.ecoGlideEnabled && navActive && !aod && ecoAdvisory
      ? ecoAdvisory.coastNow
        ? 'ring-2 ring-inset ring-amber-400/80'
        : ecoAdvisory.efficiencyScore >= 85
          ? 'ring-1 ring-inset ring-emerald-400/45'
          : ''
      : '';

  return (
    <div
      data-hud={glanceMode ? 'glance' : 'advanced'}
      className={`watch-ui relative min-w-0 max-w-full w-full h-full box-border overflow-hidden select-none flex flex-col ${
        isLight ? 'bg-slate-100 text-slate-900' : 'bg-black text-white'
      } ${ecoRingClass}`}
      style={
        {
            '--ui-zoom': String(uiZoomFor(typography)),
            '--watch-ui-opacity': String(uiOpacity / 100),
          fontFamily: fontCssFor(typography),
        } as React.CSSProperties
      }
    >
      <div className="relative flex-1 w-full min-h-0">
        {navOrbit && !glanceMode && <button className="orbit-caption" data-orbit-caption onClick={stopOrbit} aria-label={`Finish destination orbit of ${navOrbit.label}`}>
          <span className="orbit-eyebrow">DESTINATION · 360°</span><b>{navOrbit.label}</b><span className="orbit-dismiss">Return to map ↗</span>
        </button>}

        <CanvasErrorBoundary>
          <AdvOsmCanvas
            units={units}
            centerLat={viewLat}
            centerLon={viewLon}
            zoomDegSpan={zoomDegSpan}
            rotationDeg={rotationDeg}
            viewOrientation={viewOrientation}
            kinematicsRef={kinematicsRef}
            sectorVersion={sectorVersion}
            model3dVersion={model3dVersion}
            savedPins={savedPins}
            textScale={textScale}
            userLat={semiGps.estLat}
            userLon={semiGps.estLon}
            headingDeg={semiGps.headingDeg}
            accuracyM={semiGps.driftRadiusM}
            positionSource={positionSource}
            navMode={navMode}
            mapTheme={mapTheme}
            powerMode={renderPowerMode}
            fpsCap={fpsCap}
            minimalChrome={glanceMode}
            suspendRender={!!openSheet || (glanceMode && glancePanelOpen)}
            isSeries6LowRam={isSeries6LowRam}
            showContours={showContours}
            showSurfaceWarnings={showSurfaceWarnings}
            layers={layers}
            route={mapRoute}
            routeProgressKm={progress?.alongKm ?? 0}
            laneManeuver={junctionManeuver ?? activeManeuver}
            trekWaypoints={trekWaypoints}
            breadcrumbs={trailRef.current}
            breadcrumbVersion={breadcrumbVersion}
            mapPacks={mapPacks}
            tilePool={tilePoolRef.current}
            tapToAddWaypointMode={tapToAddWaypointMode}
            aodOffset={aodOffset}
            cam3dOverride={viewOrientation === '3D_DRIVE' && !followUser ? pan3d : null}
            destinationOrbit={navOrbit}
            trafficIncidents={trafficIncidents}
            signagePoints={combinedSignagePoints}
            roadCameras={roadCameras}
            communityAlerts={alertRelay.enabled && alertRelay.showOnMap ? alerts : []}
            topoSource={topoSource}
            terrainRelief={terrainRelief}
            demoPaused={simActive && simPaused}
            demoSeekVersion={demoSeekVersion}
            nearbyPois={displayPois}
            gasReference={gasReference}
            weatherProfile={weatherProfile}
            vehicleSpec={vehicleSpec}
            brakeIntensity={liveBrake}
            weatherVisual={activeWeatherVisual}
            weatherViewSeq={weatherViewSeq}
            driveLaneOffsetM={driveMode ? driveLaneOffsetRef.current : 0}
            highlightPoi={selectedPoi}
            onViewChange={onViewChange}
            onMapTap={onMapTap}
            onPoiTap={setSelectedPoi}
            onFrameRendered={setLastFrameMs}
          />
        </CanvasErrorBoundary>

        {/* Horizon peaks: a ~40 px chip in the empty top-centre gap; the ranked list opens on tap. */}
        {!glanceMode && !aod && !fullScreenMap && tallestHorizonLabel && <HorizonChip label={tallestHorizonLabel} />}
        {/* JJ's Lab dock — repositioned bottom-right to avoid blocking left DataStrip/Route banner */}
        {!glanceMode && !aod && !fullScreenMap && (navActive || (weatherFxOn && wxSeverity >= 2)) && (
          <LabNavHud
            ecoEnabled={jjLab.ecoGlideEnabled && navActive}
            eco={navActive ? ecoAdvisory : null}
            glideEvidence={glideEvidence}
            onToggleGlideSensor={toggleGlideSensor}
            corner={labCorner}
            cornerTargetG={cornerInputs.effectiveG}
            currentSpeedMps={semiGps.speedMps}
            cornerAudit={cornerInputs}
            onOpenVehicleSettings={() => setOpenSheet({ type: 'SYSTEM', tab: 'DISPLAY' })}
            inside={labInside}
            insideScope={insideScope}
            onChangeInsideScope={setInsideScope}
            horizonPeakLabel={undefined}
            radarLevel={wxSeverity}
            radarNear={radarNear}
            weatherOn={weatherFxOn}
            units={units === 'metric' ? 'metric' : 'imperial'}
            light={isLight}
          />
        )}

        {/* PURE FULL-SCREEN MAP MODE: Minimal Floating Restore Button only */}
        {fullScreenMap ? (
          <>
            <button
              onClick={() => setFullScreenMap(false)}
              title="Exit Full Screen Map"
              className={`absolute bottom-2 right-2 z-20 px-2 py-1 rounded-full border text-[9.5px] font-bold flex items-center gap-1 shadow-lg ${glass}`}
            >
              <Minimize2 className="w-3 h-3" />
              <span>HUD</span>
            </button>
            <div className="absolute left-2 bottom-2 z-20 pointer-events-none flex items-center gap-1 px-1.5 py-0.5 rounded border text-[9px] font-mono bg-black/75 border-zinc-700 text-zinc-200">
              <div className="w-5 h-1 border-b border-l border-r border-amber-400" />
              {scaleLabel}
            </div>
          </>
        ) : glanceMode ? (!openSheet && <WristHud
          route={route} progress={progress} maneuver={junctionManeuver ?? activeManeuver}
          speedMps={simActive || positionSource !== 'NONE' ? semiGps.speedMps : null}
          source={simActive ? 'Demo' : positionSource === 'GPS' ? 'GPS' : positionSource === 'DR' ? 'Estimated' : 'No GPS'}
          units={units} corner={labCorner} targetG={cornerInputs.effectiveG} fps={fpsCap}
          simulation={simActive} paused={simPaused} active={navActive} pending={routeConfirmPending}
          is3d={viewOrientation === '3D_DRIVE'} aod={aod}
          onFps={cap => { setFpsCap(cap); writeDisplayFpsCap(cap); }}
          onPlan={() => setOpenSheet({ type: 'ROUTE' })}
          onMaps={() => setOpenSheet({ type: 'SYSTEM', tab: 'MAPS' })}
          onTrek={() => { setNavMode('TREK'); setOpenSheet({ type: 'TREK', tab: 'LANDMARKS' }); }}
          onLab={() => setOpenSheet({ type: 'STATS_LAB', tab: 'LAB' })}
          onSettings={() => setOpenSheet({ type: 'SYSTEM', tab: 'DISPLAY' })}
          onLocate={() => { setFollowUser(true); if (!simActive) setGpsRequested(true); }}
          onView={() => setViewOrientation(v => v === '3D_DRIVE' ? '2D_NORTH' : '3D_DRIVE')}
          onZoom={factor => setZoomDegSpan(z => Math.max(MIN_SPAN, Math.min(MAX_SPAN, z * factor)))}
          onDemo={() => { if (route) toggleRouteSim(); else void launchDemoScenario(defaultDemo); }}
          onStop={() => { if (simActive) stopRouteSim(); else setNavActive(false); }}
          onNavigate={startPreparedNavigation} onAdvanced={() => setGlanceMode(false)} onPanel={setGlancePanelOpen}
          selectedPlace={selectedPoi?.name} onPlace={() => selectedPoi && navigateToPoi(selectedPoi, 'ROAD', navMode === 'AUTO' ? 'AUTO_FAST' : 'TOPO_TREK')}
        />) : (
          <>
            {/* Toggleable Demo Runtime Controls Popover (opens ONLY on click of the DEMO button, never overlaid on middle of map) */}
            {simActive && demoPanelOpen && !aod && (
              <div
                data-onscreen-demo-controller
                role="region"
                aria-label="Demo runtime controls"
                className="absolute top-8 left-2 right-2 z-30 rounded-xl border border-fuchsia-400/50 bg-zinc-950/95 p-2 shadow-2xl backdrop-blur-md space-y-1.5"
              >
                <div className="flex items-center justify-between gap-1 flex-wrap">
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={toggleRouteSim}
                      className={`h-6 px-2 rounded-md font-extrabold text-[8.5px] shrink-0 ${
                        simPaused ? 'bg-emerald-500 text-black' : 'bg-amber-400 text-black'
                      }`}
                    >
                      {simPaused ? '▶ RESUME' : '⏸ PAUSE'}
                    </button>
                    <button
                      type="button"
                      onClick={rewindRouteSim}
                      className="h-6 px-1.5 rounded-md bg-zinc-800 border border-zinc-700 text-white font-bold text-[8px] shrink-0"
                      title="Rewind demo 15 seconds"
                    >
                      ↶ 15s
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-0.5 shrink-0" title="Demo speed (up to Mach 1 / 1000 mph): camera & HUD match">
                    {[
                      { s: 0, label: 'Road', tip: 'Follow road speed profile' },
                      { s: 35, label: '35', tip: '35 mph' },
                      { s: 70, label: '70', tip: '70 mph' },
                      { s: 85, label: '85', tip: '85 mph' },
                      { s: -1, label: 'Max', tip: cornerInputs.demoTopMph === null ? 'Set an exact vehicle maximum in Vehicle model setup' : `Simulation-only maximum ${cornerInputs.demoTopMph} mph (${cornerInputs.matchedTest ? cornerInputs.matchedTest.topSpeedBasis : 'user-entered'}). Not a safe or legal road speed.` },
                      { s: 767, label: 'M1', tip: 'Mach 1 (767 mph / 343 m/s)' },
                      { s: 1000, label: '1k', tip: '1000 mph (447 m/s)' },
                    ].map(({ s, label, tip }) => (
                      <button
                        key={s}
                        type="button"
                        title={tip}
                        aria-pressed={simSpeedMult === s && !driveMode}
                        data-demo-speed={s === -1 ? 'max' : String(s)}
                        onClick={() => { if (s === -1 && cornerInputs.demoTopMph === null) { setOpenSheet({ type: 'SYSTEM', tab: 'DISPLAY' }); return; } setSimSpeedMult(s); setDriveMode(false); }}
                        className={`h-5 px-1.5 rounded text-[7.5px] font-black border ${
                          simSpeedMult === s && !driveMode
                            ? s >= 767 ? 'bg-fuchsia-500 text-white border-fuchsia-300' : 'bg-sky-500 text-black border-sky-300'
                            : s >= 767 ? 'bg-zinc-900 text-fuchsia-300 border-fuchsia-900/80' : 'bg-zinc-900 text-zinc-300 border-zinc-800'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setDriveMode((v) => !v)}
                      title="Drive mode (0–1000 mph): W accelerate · S brake (flashes taillights) · A/D change lane"
                      className={`h-5 px-1.5 rounded text-[7.5px] font-black border ${driveMode ? 'bg-amber-400 text-black border-amber-200' : 'bg-zinc-900 text-amber-300 border-zinc-800'}`}
                      data-drive-mode
                    >
                      DRIVE
                    </button>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={stopRouteSim}
                      className="h-6 px-2 rounded-md bg-rose-600/90 text-white font-extrabold text-[8px] shrink-0"
                      title="Stop demo"
                    >
                      ■
                    </button>
                    <button
                      type="button"
                      onClick={() => setDemoPanelOpen(false)}
                      aria-label="Close demo controls"
                      className="h-6 px-2 rounded-md bg-zinc-800 text-zinc-200 font-bold text-[8px] shrink-0"
                      title="Hide controls"
                    >
                      ✕
                    </button>
                  </div>
                </div>
                <div className="pt-1 border-t border-zinc-800/80">
                  <div className="flex justify-between text-[8px] text-zinc-400 tabular-nums">
                    <span className="font-black text-fuchsia-300">ROUTE PROGRESS</span>
                    <span data-demo-odometer={simProgressFrac.toFixed(6)}>{(simProgressFrac * 100).toFixed(1)}%</span>
                  </div>
                  <input
                    type="range"
                    aria-label="Demo progress"
                    min={0}
                    max={100}
                    value={Math.round(simProgressFrac * 100)}
                    onChange={(e) => scrubSimProgress(Number(e.target.value) / 100)}
                    className="w-full h-1.5 accent-fuchsia-500"
                  />
                </div>
                <div className="flex items-center gap-1 pt-1 border-t border-zinc-800/80">
                  <span className="text-[7.5px] font-black text-teal-300 shrink-0">FIND:</span>
                  {(['food', 'fuel', 'landmark', 'pharmacy24', 'service'] as NearbyCategory[]).map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => void searchAround(cat)}
                      className={`flex-1 h-5 rounded text-[7.5px] font-bold border ${
                        nearbyCategory === cat ? 'bg-teal-600 text-white border-teal-400' : 'bg-zinc-900 text-zinc-300 border-zinc-800'
                      }`}
                    >
                      {cat === 'food' ? 'Food' : cat === 'fuel' ? 'Fuel' : cat === 'landmark' ? 'Sights' : cat === 'pharmacy24' ? '24h Rx' : 'Service'}
                    </button>
                  ))}
                  {nearbyPois.length > 0 && (
                    <button
                      type="button"
                      onClick={clearNearbyPlaces}
                      className="h-5 px-1.5 rounded bg-zinc-800 text-[7px] text-zinc-300 shrink-0"
                      title="Clear search pins"
                    >
                      ✕
                    </button>
                  )}
                </div>
              </div>
            )}
            {/* Top status row (concentric safe-inset for Apple Watch rounded display corners) */}
            <div data-watch-hud-row data-map-occluder data-ui-opacity className={`absolute ${topBarInsetCls} z-10 flex items-center justify-between gap-1 pointer-events-none`}>
              <div data-watch-hud-left className="flex items-center gap-1 pointer-events-auto min-w-0">
                <button
                  onClick={() => applyNavMode(navMode === 'AUTO' ? 'TOPO' : navMode === 'TOPO' ? 'TREK' : 'AUTO')}
                  className={`h-[22px] px-2 rounded-full text-[8.5px] font-extrabold border shadow shrink-0 ${
                    aod
                      ? 'bg-black border-emerald-500/60 text-emerald-400'
                      : navMode === 'AUTO'
                        ? 'bg-sky-600/95 border-sky-300/60 text-white'
                        : navMode === 'TOPO'
                          ? 'bg-amber-600/95 border-amber-300/60 text-white'
                          : 'bg-emerald-600/95 border-emerald-300/60 text-white'
                  }`}
                >
                  {navMode}
                </button>
                {route && !aod && (
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        if (!simActive) {
                          toggleRouteSim();
                          setDemoPanelOpen(false);
                          return;
                        }
                        setDemoPanelOpen((v) => !v);
                      }}
                      aria-expanded={simActive ? demoPanelOpen : undefined}
                      aria-label={simActive ? 'Demo controls' : 'DEMO'}
                      disabled={!route || route.pointCount < 2}
                      aria-busy={!route}
                      className={`h-[22px] px-2 rounded-full text-[8.5px] font-extrabold border flex items-center gap-0.5 shadow shrink-0 ${
                        simActive
                          ? simPaused ? 'bg-amber-400 border-amber-100 text-zinc-950' : 'bg-fuchsia-600 border-fuchsia-300 text-white'
                          : isLight
                            ? 'bg-white/95 border-fuchsia-400 text-fuchsia-700'
                            : 'bg-zinc-900/90 border-fuchsia-500/60 text-fuchsia-200'
                      }`}
                    >
                      <Play className="w-2.5 h-2.5" />
                      <span className="watch-demo-full">{simActive && simPaused ? 'PAUSED' : 'DEMO'}{simActive ? (demoPanelOpen ? ' ▴' : ' ▾') : ''}</span>
                      <span className="watch-demo-short" aria-hidden="true">DEMO</span>
                    </button>
                    {simActive && (
                      <button
                        type="button"
                        onClick={toggleRouteSim}
                        aria-label={simPaused ? 'Resume demo' : 'Pause demo'}
                        title={simPaused ? 'Resume demo' : 'Pause demo'}
                        className={`h-[22px] px-1.5 rounded-full text-[8.5px] font-extrabold border shadow shrink-0 ${
                          simPaused ? 'bg-emerald-500 border-emerald-200 text-black' : 'bg-amber-400 border-amber-200 text-black'
                        }`}
                      >
                        {simPaused ? '▶' : '⏸'}
                      </button>
                    )}
                  </div>
                )}
                {!aod && (
                  <button
                    type="button"
                    data-hud-simple-toggle
                    onClick={() => setGlanceMode(true)}
                    title="Switch to Simple Glance watch HUD"
                    aria-label="Return to simple watch HUD"
                    className={`h-[22px] px-2 rounded-full text-[8px] font-bold border shadow shrink-0 ${glass}`}
                  >
                    Simple
                  </button>
                )}
              </div>

              <div data-watch-hud-right className="flex items-center gap-1 shrink-0">
                {!simActive && (effectivePowerMode === 'ULTRATRAC' || effectivePowerMode === 'ULTRATRAC_AOD') && (
                  <button
                    onClick={() => setOpenSheet({ type: 'SYSTEM', tab: 'POWER' })}
                    data-watch-burst
                    aria-label={`UltraTrac location burst in ${telemetry.gpsNextFixInSec} seconds`}
                    className="pointer-events-auto px-1.5 py-0.5 rounded-full bg-black/90 border border-lime-500/70 text-[8px] font-mono font-bold text-lime-400 tabular-nums"
                  >
                    UT <span>{telemetry.gpsNextFixInSec}s</span>
                  </button>
                )}
                <GpsChip
                  status={gps.status}
                  simulated={simActive}
                  accuracyM={gps.status === 'tracking' && !semiGps.gpsBlackout ? gps.lastFix?.accuracyM ?? semiGps.driftRadiusM : semiGps.driftRadiusM}
                  blackout={semiGps.gpsBlackout}
                  aod={aod}
                  onTap={() => {
                    if (!simActive && gps.status !== 'tracking') requestGps();
                    setOpenSheet({ type: 'SYSTEM', tab: 'POWER' });
                  }}
                />
                <button
                  onClick={() => setOpenSheet({ type: 'STATS_LAB', tab: 'STATS' })}
                  title="Estimated runtime from the selected power profile, not a watch battery measurement"
                  className={`pointer-events-auto px-1.5 py-0.5 rounded-full border text-[8.5px] font-mono tabular-nums flex items-center gap-0.5 ${glass}`}
                >
                  <Battery className="w-2.5 h-2.5 text-lime-500 shrink-0" />
                  <span>~{telemetry.estimatedHoursRemaining}h</span>
                </button>
              </div>
            </div>

            {/* Banner & Compact JCV Area */}
            <div data-map-occluder data-ui-opacity className="absolute top-9 left-2 right-12 z-10 space-y-1 min-w-0">
              {!aod && (stormAhead || wetAhead) && (
                <button type="button" data-weather-warning onClick={() => setOpenSheet({ type: 'ROUTE', tab: 'LIVE' })}
                  className={`w-full rounded-md border ${stormAhead || wetAhead?.risk === 'High' ? 'border-rose-500/90 text-rose-100' : 'border-amber-400/80 text-amber-100'} bg-zinc-950/95 px-2 py-1 text-left text-[8.5px] font-bold leading-tight`}>
                  {stormAhead && <span className="block">{stormAhead.storm === 'Official warning' ? 'NWS storm' : stormAhead.storm} · {weatherEncounter(stormAhead, weatherProgress.current, weatherElapsed)}</span>}
                  {wetAhead && <span className="flex items-center gap-1.5" aria-label={`${wetAhead.alert?.flood ? 'Flood warning' : `${wetAhead.risk} hydroplaning risk`} ${weatherEncounter(wetAhead, weatherProgress.current, weatherElapsed)}`}>
                    <HydroplaneSign severity={hydroSeverity(wetAhead.risk, Boolean(wetAhead.alert?.flood))} size={24} title={wetAhead.alert?.flood ? 'Flood warning' : `${wetAhead.risk} hydroplaning risk`} />
                    <span>{weatherEncounter(wetAhead, weatherProgress.current, weatherElapsed)}</span>
                  </span>}
                </button>
              )}
              {(alertsAhead.length > 0 || aodFlashActive) && (
                <button
                  onClick={() => setOpenSheet({ type: 'ALERTS' })}
                  title="Community hazard reports ahead — tap to open"
                  className={`w-full rounded-md px-2 py-0.5 text-[8.5px] font-extrabold flex items-center justify-center gap-1 border shadow ${
                    aod
                      ? 'bg-fuchsia-950 border-fuchsia-400 text-fuchsia-300 animate-pulse'
                      : 'bg-fuchsia-600/95 border-fuchsia-300 text-white'
                  } ${aodFlashActive ? 'ring-2 ring-fuchsia-300/70' : ''}`}
                >
                  <span>⚠</span>
                  <span className="no-trunc">
                    {alertsAhead.length > 0
                      ? `${alertsAhead[0].title}${alertsAhead.length > 1 ? ` +${alertsAhead.length - 1} more` : ''} ahead`
                      : 'Community hazard reported'}
                  </span>
                </button>
              )}
              {route && !navOrbit && !navActive && <button type="button" className="watch-orbit-action" onClick={previewDestination} aria-label="Orbit destination">⚑ Destination 360°</button>}
              {tapToAddWaypointMode ? (
                <div className="bg-amber-500 text-black rounded-md px-2 py-1 text-[10px] font-extrabold flex justify-between shadow">
                  <span>TAP MAP TO DROP LANDMARK</span>
                  <button onClick={() => setTapToAddWaypointMode(false)} className="underline text-[9.5px]">
                    Cancel
                  </button>
                </div>
              ) : arrivedMsg ? (
                <button
                  onClick={() => setArrivedMsg(null)}
                  className="w-full rounded-lg bg-gradient-to-r from-emerald-600 to-teal-600 border border-emerald-300/50 px-2 py-1.5 text-left text-white shadow-lg"
                >
                  <div className="text-[11px] font-extrabold">🏁 {arrivedMsg}</div>
                </button>
              ) : routeConfirmPending && route ? (
                <div className="rounded-lg border border-amber-400/75 bg-zinc-950/92 backdrop-blur px-2 py-1.5 space-y-1 shadow-xl">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[9.5px] font-black text-amber-300 uppercase tracking-wider">
                      {guidanceLabel(route)}
                    </span>
                    <span className="text-[8.5px] font-mono text-emerald-300 font-bold">
                      {route.diagnostics?.roadFollowPct ?? 100}%{' '}
                      {route.diagnostics?.algorithm === 'NA_ROADNET_ASTAR'
                        ? 'signed roads (NE)'
                        : route.diagnostics?.algorithm === 'HYBRID_STREET_HWY'
                          ? 'OSM streets + signed roads'
                          : route.diagnostics?.algorithm === 'BI_ALT_ASTAR'
                            ? 'OSM corridors'
                            : 'OSM roads'}
                    </span>
                  </div>
                  <div className="text-[10.5px] font-extrabold text-white no-trunc">
                    {route.destLabel || 'Destination'}
                  </div>
                  <div className="text-[9px] text-zinc-300 tabular-nums flex flex-wrap gap-x-2">
                    <span>{fmtDist(route.totalDistanceKm, units)}</span>
                    <span>{fmtDuration(route.totalDurationMin)}</span>
                    <span>{route.maneuvers.length} turns</span>
                    <span>
                      {route.diagnostics?.elevationSource === 'SRTM_HGT'
                        ? 'SRTM'
                        : route.diagnostics?.elevationSource === 'TERRARIUM_DEM'
                          ? `↑${route.totalAscentM}m SRTM/NED`
                          : route.diagnostics?.elevationSource === 'COPERNICUS_DEM_90M'
                            ? `↑${route.totalAscentM}m DEM`
                            : 'Est. Terrain'}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1 pt-0.5">
                    {isGuidableRoute(route) ? <button
                      onClick={startPreparedNavigation}
                      className="col-span-2 min-h-10 py-1 rounded bg-emerald-500 hover:bg-emerald-400 text-black font-black text-[10px]"
                    >
                      ▶ START NAV
                    </button> : <span className="col-span-2 flex items-center text-[9px] text-amber-300">Mapped street coverage needed for guidance</span>}
                    {route.diagnostics?.guidanceLevel === 'HIGHWAY' && isGuidableRoute(route) && (
                      <span data-highway-level-note className="col-span-3 text-[8.5px] leading-snug text-amber-200">Highway-level: signed-route changes on generalized lines. Ramps and lanes are not mapped; follow signs.</span>
                    )}
                    <button
                      onClick={() => setOpenSheet({ type: 'ROUTE', tab: 'TURNS' })}
                      className="min-h-10 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-white font-bold text-[9px]"
                    >
                      TURNS
                    </button>
                  </div>
                </div>
              ) : navActive && route ? (
                <>
                  <UturnChip crossovers={medianCrossovers} lat={kinematicsRef.current.lat} lon={kinematicsRef.current.lon} headingDeg={kinematicsRef.current.headingDeg} />
                  <TurnBanner
                    route={route}
                    progress={progress}
                    units={units}
                    aod={aod}
                    rerouting={rerouting}
                    jcvOpen={jcvOpen}
                    onToggleJcv={jcvInRange ? () => (jcvOpen ? setJcvOpen(false) : openJcvWithTimer()) : undefined}
                    onTap={() => {
                      if (progress?.offRoute && !rerouting) {
                        rerouteFromHere();
                        showToast('Recalculating Route…');
                      } else {
                        setOpenSheet({ type: 'ROUTE' });
                      }
                    }}
                  />
                  {/* Compact inline JCV (when expanded is OFF) */}
                  {jcvOpen && jcvInRange && !jcvSettings.expanded && activeManeuver && !aod && jcvSettings.position !== 'BOTTOM' && (
                    <JunctionViewPanel
                      maneuver={junctionManeuver ?? activeManeuver}
                      nextAfterManeuver={nextAfterManeuver}
                      route={route}
                      isSeries6LowRam={isSeries6LowRam}
                      distKm={progress ? progress.distToNextKm : activeManeuver.legDistanceKm}
                      units={units}
                      mapTheme={mapTheme}
                      expanded={false}
                      sizePct={jcvSettings.sizePct}
                      durationSec={jcvSettings.durationSec}
                      remainingSec={jcvRemainingSec}
                      pinned={jcvPinned}
                      onToggleExpand={() =>
                        setJcvSettings((s) => ({ ...s, expanded: !s.expanded }))
                      }
                      onTogglePin={() => setJcvPinned((p) => !p)}
                      onClose={() => setJcvOpen(false)}
                    />
                  )}
                  {!jcvSettings.expanded && !aod && (
                    <div data-watch-hud className="w-fit max-w-full">
                      <DataStrip
                        speedMps={semiGps.speedMps}
                        progress={progress}
                        eleM={semiGps.estEle}
                        units={units}
                        aod={aod}
                        isLight={isLight}
                        largeText={textScale === 'LARGE'}
                        orientation={jcvOpen ? 'HORIZONTAL' : 'VERTICAL'}
                        altTrend={{ ...altitudeTrendRef.current.trend(trendWindowMi * 1.609344), windowMi: trendWindowMi }}
                      />
                    </div>
                  )}
                  {!jcvSettings.expanded && !aod && (
                    showF1Hud ? (() => {
                      const effGrade = Math.abs(cruiseSupport.currentGradePct) > 0.05 ? cruiseSupport.currentGradePct : liveGradePct;
                      const f1 = computeVehicleTelemetry(vehicleSpec, semiGps.speedMps, liveThrottle, liveBrake, effGrade);
                      return (
                        <div className="pointer-events-auto relative w-fit">
                          <F1TelemetryHud
                            rpm={f1.rpm}
                            rpmFrac={f1.rpmFrac}
                            gearLabel={f1.gearLabel}
                            throttle={liveThrottle}
                            brake={liveBrake}
                            instMpg={f1.instMpg}
                            mpgUnit={f1.unit}
                            speedMps={semiGps.speedMps}
                            vehicleName={vehicleSpec.name}
                            aod={aod}
                            onTapVehicle={() => setOpenSheet({ type: 'SYSTEM', tab: 'DISPLAY' })}
                          />
                          <button
                            type="button"
                            onClick={() => {
                              setShowF1Hud(false);
                              try { localStorage.setItem('watchnav.f1-hud.v1', '0'); } catch { /* ignore */ }
                            }}
                            title="Minimize telemetry cluster"
                            aria-label="Minimize telemetry cluster"
                            className="absolute -top-1 -right-1 h-4 w-4 rounded-full bg-zinc-900 border border-zinc-700 text-[8px] font-bold text-zinc-400 hover:text-white grid place-items-center"
                          >
                            ×
                          </button>
                        </div>
                      );
                    })() : (
                      <button
                        type="button"
                        onClick={() => {
                          setShowF1Hud(true);
                          try { localStorage.setItem('watchnav.f1-hud.v1', '1'); } catch { /* ignore */ }
                        }}
                        title="Show vehicle RPM / MPG / Throttle telemetry"
                        className={`pointer-events-auto w-fit px-2 py-0.5 rounded-full border text-[8px] font-bold ${glass}`}
                      >
                        RPM · {vehicleSpec.name.split(' ').slice(0, 2).join(' ')}
                      </button>
                    )
                  )}
                  {!jcvOpen && upAhead[0] && !aod && (
                    <div className="rounded-md bg-amber-500/95 text-black px-1.5 py-0.5 text-[9px] font-bold no-trunc shadow">
                      ▲ {upAhead[0].code} in {fmtDist(upAhead[0].distanceKm, units)}
                    </div>
                  )}
                  {/* Demo runtime controls moved out of middle screen into toggleable top dropdown anchored to the DEMO button */}
                  {/* Local streets, buildings & signs load natively and automatically in the background (no manual HUD button required). */}
                </>
              ) : navMode === 'TREK' && nextWp && nextWpStats ? (
                <div className={`rounded-md px-1.5 py-1 border space-y-1 ${glass}`}>
                  <div className="flex justify-between text-[10px]">
                    <span className="font-bold no-trunc pr-1 text-emerald-500">
                      #{nextWp.order} {nextWp.name}
                    </span>
                    <span className="font-mono text-amber-500 shrink-0 tabular-nums">
                      {fmtDist(nextWpStats.distM / 1000, units)} • {nextWpStats.brng}°
                    </span>
                  </div>
                  <div className="flex gap-1">
                    <button
                      onClick={() => {
                        setSemiGps((p) => ({ ...p, headingDeg: nextWpStats.brng, headingSource: 'MANUAL_BEZEL' }));
                        pdrRef.current.injectSimulatedStep(2.35);
                      }}
                      className="flex-1 py-0.5 rounded bg-zinc-800 text-[9px] font-bold text-amber-200 flex items-center justify-center gap-0.5"
                    >
                      <Footprints className="w-2.5 h-2.5" /> STEP ({semiGps.sessionSteps})
                    </button>
                    <button
                      onClick={() => handleCheckWaypoint(nextWp.id)}
                      className="flex-1 py-0.5 rounded bg-emerald-500 text-black text-[9px] font-extrabold flex items-center justify-center gap-0.5"
                    >
                      <Check className="w-2.5 h-2.5" /> CHECK FIX
                    </button>
                  </div>
                </div>
              ) : route && !navActive ? (
                <button
                  onClick={isGuidableRoute(route) ? startPreparedNavigation : toggleRouteSim}
                  className={`rounded-md px-1.5 py-0.5 border text-[9.5px] font-bold flex items-center gap-1 ${glass}`}
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-fuchsia-500" />
                  <span className="no-trunc max-w-[120px]">
                    {!isGuidableRoute(route) && 'Demo · '}{route.destLabel ?? ADVOSM_NODES.find((n) => n.id === route.destinationId)?.name}
                  </span>
                  <span className="text-fuchsia-500 font-mono">{fmtDist(route.totalDistanceKm, units)}</span>
                  <span className="text-emerald-500">▶</span>
                </button>
              ) : null}
            </div>

            {/* Right-edge tactile Watch rail */}
            <div data-watch-map-rail data-map-occluder data-ui-opacity className="absolute right-1 top-8 z-10 flex flex-col gap-1">
              <button
                onClick={() => onViewChange(viewLat, viewLon, Math.max(MIN_SPAN, zoomDegSpan * 0.62))}
                aria-label="Zoom in"
                className={`w-7 h-7 rounded-full border flex items-center justify-center shadow ${glass}`}
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => onViewChange(viewLat, viewLon, Math.min(MAX_SPAN, zoomDegSpan * 1.62))}
                aria-label="Zoom out"
                className={`w-7 h-7 rounded-full border flex items-center justify-center shadow ${glass}`}
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={cycleViewOrientation}
                title={`View: ${viewOrientation}`}
                aria-label="Change map view"
                className={`w-7 h-7 rounded-full border flex items-center justify-center shadow text-[9.5px] font-black ${
                  viewOrientation === '3D_DRIVE'
                    ? 'bg-fuchsia-600 text-white border-fuchsia-300'
                    : viewOrientation === '2D_TRACK'
                      ? 'bg-amber-500 text-black border-amber-300'
                      : glass
                }`}
              >
                {viewOrientation === '3D_DRIVE' ? (
                  <span>3D</span>
                ) : viewOrientation === '2D_TRACK' ? (
                  <Navigation2 className="w-3.5 h-3.5" />
                ) : (
                  <Compass className="w-3.5 h-3.5" />
                )}
              </button>
              <button
                onClick={() => {
                  setFollowUser(true);
                  if (zoomDegSpan > 0.25) setZoomDegSpan(0.018);
                  setPan3d(null);
                  if (gps.status !== 'tracking' && !semiGps.gpsBlackout && !simActive) requestGps();
                }}
                aria-label="Center on user"
                className={`w-7 h-7 rounded-full border flex items-center justify-center shadow ${
                  followUser ? 'bg-sky-500 text-white border-sky-300' : glass
                }`}
              >
                {viewOrientation === '3D_DRIVE' ? <Box className="w-3.5 h-3.5" /> : <Crosshair className="w-3.5 h-3.5" />}
              </button>
              <button
                onClick={toggleWeatherAll}
                data-weather-toggle
                aria-pressed={weatherFxOn}
                aria-label={weatherFxOn ? 'Turn weather radar and effects off' : 'Turn weather radar and effects on'}
                title={weatherFxOn
                  ? `Weather on · ${wxSeverity > 0 ? `${RADAR_SEVERITY_SCALE[wxSeverity].label} (${RADAR_SEVERITY_SCALE[wxSeverity].dbz})` : 'no precipitation shown'} · tap to turn off`
                  : 'Weather radar and effects are off · tap to turn on'}
                className={`w-7 h-7 rounded-full border flex items-center justify-center shadow ${weatherFxOn ? 'bg-sky-950/90 border-sky-400/70 text-sky-100' : `${glass} opacity-75`}`}
                style={weatherFxOn && wxSeverity > 0 ? { borderColor: RADAR_SEVERITY_SCALE[wxSeverity].hex, boxShadow: `0 0 0 1.5px ${RADAR_SEVERITY_SCALE[wxSeverity].hex}`, color: RADAR_SEVERITY_SCALE[wxSeverity].hex } : undefined}
              >
                {weatherFxOn ? <CloudRain className="w-3.5 h-3.5" /> : <CloudOff className="w-3.5 h-3.5" />}
              </button>
              <button
                onClick={() => setOpenSheet({ type: 'ALERTS' })}
                aria-label="Report or view community hazards"
                title={alertRelay.enabled ? `Community hazard relay — ${alertSyncMsg}` : 'Tap to report or enable community hazards'}
                className={`w-7 h-7 rounded-full border flex items-center justify-center shadow text-[11px] font-black ${
                  alertsAhead.length > 0
                    ? 'bg-fuchsia-600 border-fuchsia-300 text-white animate-pulse'
                    : alertRelay.enabled
                      ? 'bg-fuchsia-950/85 border-fuchsia-600 text-fuchsia-300'
                      : glass
                }`}
              >
                !
              </button>
              <button
                onClick={() => setFullScreenMap(true)}
                aria-label="Full Screen Map"
                title="Full Screen Map (Hide Dock)"
                className={`w-7 h-7 rounded-full border flex items-center justify-center shadow ${glass}`}
              >
                <Maximize2 className="w-3 h-3" />
              </button>
              <CompassBadge headingDeg={semiGps.headingDeg} glass={glass} onTap={() => setFollowUser(true)} />
            </div>

            {/* Contextual actions can float; navigation metrics never cover the 3D map. */}
            <div data-ui-opacity data-critical-instruments className="absolute bottom-2 left-2 right-12 z-30 space-y-1">
              {navActive && route && navMode === 'AUTO' && cruiseEnabled && !aod && terrainInfoOpen && (
                <div className={`relative z-20 rounded-lg ${isLight ? 'bg-white' : 'bg-zinc-950'}`}>
                  <CruiseSupportStrip cruise={cruiseSupport} displayMode={cruiseDisplayMode} units={units} isLight={isLight} onCycleDisplayMode={cycleCruiseDisplayMode} />
                </div>
              )}
              {selectedPoi && (
                <PoiCard
                  poi={selectedPoi}
                  userLat={semiGps.estLat}
                  userLon={semiGps.estLon}
                  units={units}
                  isLight={isLight}
                  onGoTo={() => navigateToPoi(selectedPoi, 'DIRECT', navMode === 'AUTO' ? 'AUTO_FAST' : 'TOPO_TREK')}
                  onRoute={() =>
                    navigateToPoi(
                      selectedPoi,
                      'ROAD',
                      navMode === 'AUTO' ? 'AUTO_FAST' : navMode === 'TOPO' ? 'ADV_OVERLAND' : 'TOPO_TREK'
                    )
                  }
                  onClose={() => setSelectedPoi(null)}
                />
              )}
              {!selectedPoi && !navActive && navMode !== 'AUTO' && (
                <div className="flex items-end justify-between pointer-events-none">
                  <div className={`flex items-center gap-1 px-1.5 py-0.5 rounded border text-[9px] font-mono ${glass}`}>
                    <div className="w-6 h-1 border-b border-l border-r border-amber-400" />
                    {scaleLabel}
                  </div>
                  {aod && (
                    <button
                      onClick={() => {
                        setPowerMode('BALANCED');
                        if (mapTheme === 'AOD_PHOSPHOR') setMapTheme('NIGHT');
                      }}
                      className="pointer-events-auto px-1.5 py-0.5 rounded bg-black border border-emerald-500/60 text-[9px] font-mono text-emerald-400 flex items-center gap-0.5"
                    >
                      <Zap className="w-2.5 h-2.5" /> EXIT AOD
                    </button>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        {/* FULL/COMPACT GARMIN JUNCTION VIEW — BOTTOM DOCK POSITION (does not cover maneuver banner or route) */}
        {!glanceMode && !fullScreenMap && jcvOpen && jcvInRange && !jcvSettings.expanded && activeManeuver && !aod && jcvSettings.position === 'BOTTOM' && (
          <div className="absolute left-1.5 right-1.5 bottom-2 z-20">
            <JunctionViewPanel
              maneuver={junctionManeuver ?? activeManeuver}
              nextAfterManeuver={nextAfterManeuver}
              route={route}
              isSeries6LowRam={isSeries6LowRam}
              distKm={progress ? progress.distToNextKm : activeManeuver.legDistanceKm}
              units={units}
              mapTheme={mapTheme}
              expanded={false}
              sizePct={jcvSettings.sizePct}
              durationSec={jcvSettings.durationSec}
              remainingSec={jcvRemainingSec}
              pinned={jcvPinned}
              onToggleExpand={() => setJcvSettings((s) => ({ ...s, expanded: !s.expanded }))}
              onTogglePin={() => setJcvPinned((p) => !p)}
              onClose={() => setJcvOpen(false)}
            />
          </div>
        )}

        {/* EXPANDED 75%–85% GARMIN JUNCTION VIEW OVERLAY */}
        {!glanceMode && !fullScreenMap && jcvOpen && jcvInRange && jcvSettings.expanded && activeManeuver && !aod && (
          <div
            data-map-occluder
            data-jcv-expanded-overlay
            data-ui-opacity
            className={`absolute inset-x-1.5 top-9 bottom-14 z-20 flex flex-col pointer-events-none ${jcvSettings.position === 'BOTTOM' ? 'justify-end' : 'justify-start'}`}
          >
            <div className="pointer-events-auto flex h-[78%] max-h-[78%] min-h-0 w-full flex-col overflow-y-auto watch-scroll rounded-xl bg-black/45 backdrop-blur-[1px]">
            <JunctionViewPanel
              maneuver={junctionManeuver ?? activeManeuver}
              nextAfterManeuver={nextAfterManeuver}
              route={route}
              isSeries6LowRam={isSeries6LowRam}
              distKm={progress ? progress.distToNextKm : activeManeuver.legDistanceKm}
              units={units}
              mapTheme={mapTheme}
              expanded
              sizePct={jcvSettings.sizePct}
              durationSec={jcvSettings.durationSec}
              remainingSec={jcvRemainingSec}
              pinned={jcvPinned}
              onToggleExpand={() => setJcvSettings((s) => ({ ...s, expanded: false }))}
              onTogglePin={() => setJcvPinned((p) => !p)}
              onClose={() => setJcvOpen(false)}
            />
            </div>
          </div>
        )}

        {/* Simple HUD toggle lives cleanly in the top bar without obscuring the bottom NAV/TREK/MAPS dock */}
        {/* Action Button Confirmation Toast */}
        {actionToast && (
          <div data-watch-toast role="status" className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-40 w-max max-w-[86%] px-3 py-1.5 rounded-2xl bg-orange-500 text-black font-extrabold text-[10.5px] leading-snug text-center shadow-2xl border border-orange-200">
            {actionToast}
          </div>
        )}
      </div>

      {/* Map and instrument panel are separate flex rows; 3D perspective is never painted behind the HUD. */}
      {/* Consistent, large watch targets in all map views. The duplicate 2D shortcut is removed. */}
      {!glanceMode && !fullScreenMap && (
        <div data-ui-opacity
          data-watch-dock
          className={`grid grid-cols-3 gap-1.5 border-t shrink-0 ${
            isRoundedBezel ? 'px-3 pt-1 pb-3' : 'px-2 pt-1 pb-2'
          } ${
            aod
              ? 'bg-black border-emerald-900/60'
              : isLight
                ? 'bg-white border-slate-200'
                : 'bg-zinc-950 border-zinc-800'
          }`}
        >
          {[
            {
              k: 'ROUTE',
              label: 'NAV',
              icon: <RouteIcon className="w-4 h-4" />,
              c: isLight ? 'text-fuchsia-700' : 'text-fuchsia-300',
              on: () => setOpenSheet({ type: 'ROUTE' }),
            },
            {
              k: 'TREK',
              label: 'TREK',
              icon: <Footprints className="w-4 h-4" />,
              c: isLight ? 'text-emerald-700' : 'text-emerald-300',
              on: () => {
                setNavMode('TREK');
                setOpenSheet({ type: 'TREK', tab: 'LANDMARKS' });
              },
            },
            {
              k: 'SYS',
              label: 'MAPS',
              icon: <Settings2 className="w-4 h-4" />,
              c: isLight ? 'text-amber-700' : 'text-amber-300',
              on: () => setOpenSheet({ type: 'SYSTEM', tab: 'MAPS' }),
            },
          ].map((b) => (
            <button
              key={b.k}
              onClick={b.on}
              aria-label={b.label}
              className={`min-h-12 rounded-lg flex flex-col items-center justify-center gap-0.5 touch-manipulation focus-visible:outline-2 focus-visible:outline-sky-400 ${
                aod
                  ? 'text-emerald-400'
                  : isLight
                    ? `bg-slate-100 hover:bg-slate-200 ${b.c}`
                    : `bg-zinc-900 hover:bg-zinc-800 ${b.c}`
              }`}
            >
              {b.icon}
               <span className={`${textScale === 'LARGE' ? 'text-[11px]' : 'text-[10px]'} font-extrabold leading-none`}>
                {b.label}
              </span>
            </button>
          ))}
        </div>
      )}
      {isPreparing(routePreparation) && openSheet?.type !== 'ROUTE' && (
        <div role="status" className="absolute bottom-14 left-4 right-4 z-40 rounded-md border border-amber-500 bg-zinc-950 p-2 text-[10px] text-amber-200 shadow-xl">
          <button className="w-full text-left leading-relaxed" onClick={() => setOpenSheet({ type: 'ROUTE' })}>{routePreparation.message} Tap for details.</button>
          <button className="mt-2 min-h-8 w-full rounded bg-zinc-800 text-white" onClick={() => routeAbortRef.current?.abort()}>Cancel</button>
        </div>
      )}
      {/* Sheets */}
      {openSheet?.type === 'ROUTE' && (
        <RouteAndSearchSheet
          initialTab={openSheet.tab}
          routePreparation={routePreparation}
          routingPreferences={routingPreferences}
          onChangeRoutingPreferences={setRoutingPreferences}
          onCancelPreparation={() => routeAbortRef.current?.abort()}
          originId={originId}
          destinationId={destinationId}
          profile={routeProfile}
          objective={routeObjective}
          avoid={routeAvoid}
          vehicle={vehicle}
          cruiseEnabled={cruiseEnabled}
          cruiseDisplayMode={cruiseDisplayMode}
          satelliteOn={layers.satellite}
          trafficOn={layers.traffic}
          weatherOn={layers.weather}
          trafficIncidents={trafficIncidents}
          trafficStatusMsg={trafficStatusMsg}
          roadCameras={roadCameras}
          weatherProfile={weatherProfile}
          weatherBusy={weatherBusy}
          onToggleWeather={toggleWeatherAll}
          onRefreshWeather={refreshWeatherNow}
          savedPins={savedPins}
          trekWaypoints={trekWaypoints}
          forwardLookaheadMiles={forwardLookaheadMiles}
          onOpenAlerts={() => setOpenSheet({ type: 'ALERTS' })}
          alertsCount={alerts.length}
          route={route}
          units={units}
          navActive={navActive}
          simActive={simActive}
          simSpeedMult={simSpeedMult}
          simProgressFrac={simProgressFrac}
          userLat={semiGps.estLat}
          userLon={semiGps.estLon}
          breadcrumbCount={trailRef.current.length}
          onSelectRoute={handleSelectRoute}
          onRoutePlaces={handleRoutePlaces}
          onChangeObjective={(o) => {
            setRouteObjective(o);
            if (route && route.destinationId > 0) handleSelectRoute(route.originId, route.destinationId, route.profile, o, routeAvoid);
            else if (route && route.destLat !== undefined && route.destLon !== undefined) {
              void handleRoutePlaces(!navActive ? route.diagnostics?.requestedFrom ?? null : null, route.diagnostics?.requestedTo ?? { lat: route.destLat, lon: route.destLon, label: route.destLabel || 'Destination' }, route.profile, o, routeAvoid);
            }
          }}
          onChangeAvoid={(a) => {
            setRouteAvoid(a);
            if (route && route.destinationId > 0) handleSelectRoute(route.originId, route.destinationId, route.profile, routeObjective, a);
            else if (route && route.destLat !== undefined && route.destLon !== undefined) {
              void handleRoutePlaces(!navActive ? route.diagnostics?.requestedFrom ?? null : null, route.diagnostics?.requestedTo ?? { lat: route.destLat, lon: route.destLon, label: route.destLabel || 'Destination' }, route.profile, routeObjective, a);
            }
          }}
          onChangeVehicle={handleVehicleChange}
          onToggleCruiseEnabled={() => setCruiseEnabled((v) => !v)}
          onChangeCruiseDisplayMode={setCruiseDisplayMode}
          onToggleSatellite={() => setLayers((l) => ({ ...l, satellite: !l.satellite }))}
          onToggleTraffic={() => setLayers((l) => ({ ...l, traffic: !l.traffic }))}
          onRefreshLiveFeeds={refreshLiveFeeds}
          onNavigateToPoi={navigateToPoi}
          onLaunchDemoScenario={launchDemoScenario}
          simPaused={simPaused}
          onToggleSim={toggleRouteSim}
          onStopSim={stopRouteSim}
          onRewindSim={rewindRouteSim}
          nearbyPanel={{ category:nearbyCategory, points:nearbyPois, message:nearbyMessage, busy:nearbyBusy,
            onSearch: category => { void searchAround(category); }, onClear:clearNearbyPlaces,
            onShowMap:()=>setOpenSheet(null), onSelect:place=>{setSelectedPoi(place);setOpenSheet(null);},
            gasSettings, onChangeGasSettings: (next) => {
              setGasSettings(next);
              if (nearbyCategory === 'fuel') {
                const k = kinematicsRef.current;
                const point = followUser ? {lat:k.lat,lon:k.lon} : pan3d ?? {lat:centerLat,lon:centerLon};
                setGasBusy(true);
                void fetchGasReference(point.lat, point.lon, next).then(setGasReference).catch(() => setGasReference(null)).finally(() => setGasBusy(false));
              }
            },
            gasReference, gasBusy }}
          onChangeSimSpeed={setSimSpeedMult}
          onScrubSim={scrubSimProgress}
          onTriggerWrongTurn={triggerWrongTurn}
          onStartNav={startPreparedNavigation}
          onStopNav={() => {
            setNavActive(false);
            setRouteConfirmPending(false);
            setSimActive(false);
          }}
          onTracBack={() => {
            routeAbortRef.current?.abort();
            ++routeReqSeqRef.current;
            setRoutePreparation(IDLE_PREPARATION);
            setRerouting(false);
            const r = buildTracBackRoute(trailRef.current, routeProfile === 'AUTO_FAST' ? 'AUTO_FAST' : 'TOPO_TREK');
            if (!r) return;
            setRoute(r);
            hintSegRef.current = 0;
            announcerRef.current.reset();
            setNavActive(true);
            setFollowUser(true);
          }}
          onJumpToCoord={jumpTo}
          onClose={() => setOpenSheet(null)}
        />
      )}

      {openSheet?.type === 'TREK' && (
        <TrekkingAndCalibrationSheet
          initialTab={openSheet.tab}
          waypoints={trekWaypoints}
          semiGps={semiGps}
          calibration={calibration}
          pdrSensor={pdrRef.current}
          onCheckWaypoint={handleCheckWaypoint}
          onToggleWaypointUnchecked={(id) =>
            setTrekWaypoints((prev) => prev.map((w) => (w.id === id ? { ...w, checked: false } : w)))
          }
          onAddWaypoint={handleAddWaypoint}
          onDeleteWaypoint={(id) =>
            setTrekWaypoints((prev) => prev.filter((w) => w.id !== id).map((w, i) => ({ ...w, order: i + 1 })))
          }
          onArmMapTapWaypoint={() => setTapToAddWaypointMode(true)}
          onUpdateCalibration={setCalibration}
          onRequestImuPermission={requestImu}
          onJumpToCoord={jumpTo}
          onClose={() => setOpenSheet(null)}
        />
      )}

      {openSheet?.type === 'SYSTEM' && (
        <PowerAndMapsSheet
          initialTab={openSheet.tab}
          telemetry={telemetry}
          gpsBlackout={semiGps.gpsBlackout}
          mapTheme={mapTheme}
          uiAppearance={uiAppearance}
          textScale={textScale}
          fullScreenMap={fullScreenMap}
          jcvSettings={jcvSettings}
          showContours={showContours}
          showSurfaceWarnings={showSurfaceWarnings}
          mapPacks={mapPacks}
          onChangePowerMode={(m) => {
            setPowerMode(m);
            if (isAodPowerMode(m)) setMapTheme('AOD_PHOSPHOR');
            else if (mapTheme === 'AOD_PHOSPHOR') setMapTheme('NIGHT');
          }}
          displayFpsCap={fpsCap}
          onChangeDisplayFpsCap={(cap) => { setFpsCap(cap); writeDisplayFpsCap(cap); }}
          onToggleGpsBlackout={() => setSemiGps((p) => ({ ...p, gpsBlackout: !p.gpsBlackout }))}
          onToggleSeries6RamMode={() => {
            const next: MemoryBudgetProfile = memoryProfile === 'S6_24M' ? 'ULTRA_128M' : memoryProfile === 'ULTRA_128M' ? 'ULTRA_512M' : 'S6_24M';
            setMemoryProfile(next);
            setMemoryBudgetProfile(next);
          }}
          memoryProfile={memoryProfile}
          onChangeMemoryProfile={(prof) => {
            setMemoryProfile(prof);
            setMemoryBudgetProfile(prof);
          }}
          weatherVisualMode={weatherVisualMode}
          activeWeatherVisual={activeWeatherVisual}
          onChangeWeatherVisualMode={(m) => {
            setLayers(l => ({ ...l, weather: m !== 'OFF' }));
            setWeatherVisualMode(m);
            writeWeatherVisualMode(m);
          }}
          selectedVehicleId={selectedVehicleId}
          onSelectVehicleId={(id) => {
            setSelectedVehicleId(id);
            writeSelectedVehicleId(id);
          }}
          showF1Hud={showF1Hud}
          onToggleF1Hud={() => {
            setShowF1Hud((v) => {
              const next = !v;
              try { localStorage.setItem('watchnav.f1-hud.v1', next ? '1' : '0'); } catch { /* ignore */ }
              return next;
            });
          }}
          onPurgeTileCache={() => tilePoolRef.current.clearAll()}
          onChangeTheme={setMapTheme}
          onToggleUiAppearance={toggleUiAppearance}
          onToggleTextScale={() => setTextScale((t) => (t === 'STD' ? 'LARGE' : 'STD'))}
          onToggleFullScreenMap={() => setFullScreenMap((v) => !v)}
          typography={typography}
          onChangeTypography={setTypography}
          forceAod={forceAod}
          onToggleForceAod={() => setForceAod((v) => !v)}
          uiOpacity={uiOpacity}
          onChangeUiOpacity={(value) => setUiOpacity(Math.max(30, Math.min(100, value)))}
          onSectorsChanged={bumpSectors}
          hereLat={semiGps.estLat}
          hereLon={semiGps.estLon}
          onUpdateJcvSettings={setJcvSettings}
          onToggleContours={() => setShowContours((v) => !v)}
          onToggleSurfaceWarnings={() => setShowSurfaceWarnings((v) => !v)}
          onToggleMapPack={(id) =>
            setMapPacks((prev) => prev.map((p) => (p.id === id ? { ...p, enabled: !p.enabled } : p)))
          }
          onImportFiles={handleImportFiles}
          onClose={() => setOpenSheet(null)}
          layers={layers}
          onToggleLayer={(k) => k === 'weather' ? toggleWeatherAll() : setLayers((l) => ({ ...l, [k]: !l[k] }))}
          units={units}
          onToggleUnits={() => setUnits((u) => (u === 'metric' ? 'imperial' : 'metric'))}
          voiceOn={voiceOn}
          onToggleVoice={() => setVoiceOn((v) => !v)}
          autoZoom={autoZoom}
          onToggleAutoZoom={() => setAutoZoom((v) => !v)}
          gpsStatus={gps.status}
          gpsError={gps.errorMsg}
          gpsAccuracyM={semiGps.driftRadiusM}
          gpsFixAgeSec={gps.fixAgeSec}
          onRestartGps={() => {
            setSemiGps((p) => ({ ...p, gpsBlackout: false }));
            requestGps();
          }}
          otaState={otaState}
          onDownloadOtaUrl={handleDownloadOtaUrl}
          onDownloadCurrentViewOta={handleDownloadCurrentViewOta}
          onToggleOtaAutoSync={(enabled, url) => {
            setOtaState((prev) => {
              const next = { ...prev, autoSyncEnabled: enabled, configuredUrl: url || prev.configuredUrl };
              saveOtaSyncConfig({ autoSyncEnabled: next.autoSyncEnabled, url: next.configuredUrl, lastSyncedAt: next.lastSyncedAt });
              return next;
            });
          }}
          onDeleteOtaSector={async (id) => {
            await deleteSavedOtaSector(id);
            setSectorVersion((v) => v + 1);
          }}
          onJumpToSector={jumpTo}
          onOpenStatsLab={(tab) => setOpenSheet({ type: 'STATS_LAB', tab })}
          onOpenGuideTools={(tab) => setOpenSheet({ type: 'GUIDE_TOOLS', tab })}
          autoLoadStreets={autoLoadStreets}
          onToggleAutoLoadStreets={() => setAutoLoadStreets((v) => !v)}
          autoSignage={autoSignage}
          onToggleAutoSignage={() => setAutoSignage((v) => !v)}
          autoImagery={autoImagery}
          onToggleAutoImagery={() => setAutoImagery((v) => !v)}
          lastAutoSaveAt={lastAutoSaveAt}
          autoSaveState={autoSaveState}
          signageBusy={signageBusy}
          signageMsg={signageMsg}
          signageCount={signagePoints.length}
          onDownloadSignageNow={downloadSignageNow}
          onClearSignage={clearSignageNow}
          imageryCount={imageryCount}
          prefetchBusy={prefetchBusy}
          onPrefetchSatellite={prefetchSatelliteNow}
          onPrefetchTopo={prefetchTopoNow}
          onPrefetchRegionPack={prefetchRegionPackNow}
          routeDem={routeDem}
          routeDemBusy={routeDemBusy}
          onPrefetchRouteDem={prefetchRouteDemNow}
          regionPackBusy={regionPackBusy}
          regionPackPlan={regionPackPlan}
          imageryBytes={imageryBytes}
          onClearTileCache={clearTileCacheNow}
          topoSource={topoSource}
          onChangeTopoSource={setTopoSource}
          terrainRelief={terrainRelief}
          onChangeTerrainRelief={changeTerrainRelief}
          alertRelay={alertRelay}
          onPatchAlertRelay={patchAlertRelay}
          alertsCount={alerts.length}
          alertSyncMsg={alertSyncMsg}
          onOpenAlerts={() => setOpenSheet({ type: 'ALERTS' })}
          policeLookaheadMiles={policeLookaheadMiles}
          onChangePoliceLookaheadMiles={setPoliceLookaheadMiles}
          incidentsAheadCount={incidentsAheadCount}
          policeCrashCount={policeCrashCount}
          policeScanBusy={policeScanBusy}
          onScanPoliceCrashes={scanPoliceCrashes}
          forwardStatus={forwardStatus}
          forwardLookaheadMiles={forwardLookaheadMiles}
          onChangeForwardLookaheadMiles={setForwardLookaheadMiles}
          navOrbitSec={navOrbitSec}
          onChangeNavOrbitSec={(sec) => setNavOrbitSec(Math.max(0, Math.min(20, Math.round(sec))))}
          fuzzyNavEnabled={fuzzyNavEnabled}
          fuzzyNavIntervalSec={fuzzyNavIntervalSec}
          onChangeFuzzyNavEnabled={setFuzzyNavEnabled}
          onChangeFuzzyNavIntervalSec={(sec) => setFuzzyNavIntervalSec(Math.max(5, Math.min(120, Math.round(sec))))}
          onPredownloadRouteNow={() => {
            if (!route) return;
            const res = enqueueForwardRouteCorridor(
              route,
              progress?.alongKm ?? 0,
              Math.max(4, forwardLookaheadMiles * 1.60934),
              `Fwd: ${route.destLabel || 'Route'}`
            );
            showToast(res.queuedTiles > 0 ? `Queued ${res.queuedTiles} forward tile(s)` : 'Forward corridor already saved!');
          }}
          activeRoute={route}
          routeProgressKm={progress?.alongKm ?? 0}
          medianCrossovers={medianCrossovers}
          medianScanBusy={medianScanBusy}
          onScanMedianCrossovers={() => void scanMedianCrossoversNow()}
          trendWindowMi={trendWindowMi}
          onSetTrendWindowMi={(mi) => { setTrendWindowMi(mi); writeTrendWindowMi(mi); }}
          gasSettings={gasSettings}
          onChangeGasSettings={(next) => {
            setGasSettings(next);
            void saveOfflineRecord('gas_settings_v1', next);
            const k = kinematicsRef.current;
            const point = followUser ? { lat: k.lat, lon: k.lon } : pan3d ?? { lat: centerLat, lon: centerLon };
            setGasBusy(true);
            void fetchGasReference(point.lat, point.lon, next).then(setGasReference).catch(() => setGasReference(null)).finally(() => setGasBusy(false));
          }}
          gasReference={gasReference}
        />
      )}

      {openSheet?.type === 'STATS_LAB' && (
        <StatsAndLabSheet
          initialTab={openSheet.tab}
          stats={stats}
          route={route}
          units={units}
          uiAppearance={uiAppearance}
          jjLab={jjLab}
          selectedVehicleId={selectedVehicleId}
          userLat={semiGps.estLat}
          userLon={semiGps.estLon}
          routeProgressKm={progress?.alongKm ?? 0}
          onUpdateJjLab={setJjLab}
          onRecomputeWithLab={() => {
            rerouteFromHere();
            showToast("JJ's Lab Route Applied");
          }}
          onResetTripStats={() =>
            setTripAcc({
              sessionSec: 0,
              movingSec: 0,
              stoppedSec: 0,
              distanceKm: 0,
              maxSpeedMps: 0,
              watchEnergyMwh: 0,
              vehicleTotalWh: 0,
            })
          }
          medianCrossovers={medianCrossovers}
          medianScanBusy={medianScanBusy}
          onScanMedianCrossovers={() => void scanMedianCrossoversNow()}
          onModelsChanged={() => setModel3dVersion((v) => v + 1)}
          onJumpToModel3D={jumpToModel3D}
          onClose={() => setOpenSheet(null)}
        />
      )}

      {openSheet?.type === 'GUIDE_TOOLS' && (
        <GuideAndDiagnosticsSheet
          initialTab={openSheet.tab}
          uiAppearance={uiAppearance}
          actionBinding={actionBinding}
          jcvSettings={jcvSettings}
          onChangeActionBinding={setActionBinding}
          onTriggerActionButton={() => {
            setOpenSheet(null);
            executeActionButton();
          }}
          onClose={() => setOpenSheet(null)}
        />
      )}

      {openSheet?.type === 'ALERTS' && (
        <AlertRelaySheet
          userLat={semiGps.estLat}
          userLon={semiGps.estLon}
          settings={alertRelay}
          onPatch={patchAlertRelay}
          alerts={alerts}
          syncMsg={alertSyncMsg}
          pendingCount={pendingAlertsCount}
          onRefresh={refreshAlerts}
          onPublish={publishAlert}
          onVote={voteAlert}
          onClear={clearAlerts}
          onClose={() => setOpenSheet(null)}
        />
      )}
    </div>
  );
};

export const WatchApp = React.memo(WatchAppInner);
