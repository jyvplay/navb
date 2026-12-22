// Strict Domain Types for AdvOSM WatchNav 26 (watchOS 26+ Series 6 / Ultra 1+)

/**
 * Official AdvOSM Road Legend Classes (https://rex8475.wixsite.com/advosm)
 * A: Motorway (Paved)
 * B: Primary Road (Paved)
 * C: Secondary Road (Paved)
 * D: Tertiary Road (Paved)
 * E: Minor / Residential / Unclassified (Paved)
 * 1: Unpaved Road (seasonal, ice roads, unpaved highway segments)
 * 2: Track or unpaved service road (4x4 / Dual-Sport)
 * 3: Track or service road closed to motor vehicles
 * 4: Service Road, paved or untagged
 * 5: Trail or footpath (Walkers / Trekking only)
 * 6: Protected area boundary (National Park / Nature Reserve)
 * 7: Trans America / Trans Canada / Trans Australia Trail outline
 */
export type AdvOsmRoadClass = 'A' | 'B' | 'C' | 'D' | 'E' | '1' | '2' | '3' | '4' | '5' | '6' | '7';

/**
 * Official AdvOSM Surface & Hazard Warning Codes
 */
export type AdvOsmWarningCode =
  | 'S2'
  | 'S3'
  | 'S4'
  | 'S5'
  | 'G2'
  | 'G3'
  | 'G4'
  | 'G5'
  | 'N2'
  | 'N3'
  | 'N4'
  | 'Ford'
  | 'Weir'
  | 'Cattleguard'
  | 'Viewpoint'
  | 'Fuel';

export type AdvOsmRegionPackId =
  | 'USA_East'
  | 'USA_Central'
  | 'USA_West'
  | 'Canada'
  | 'Mexico'
  | 'USA_Alaska'
  | 'USA_Hawaii'
  | 'USA_Territories'
  | 'Custom_IMG'
  | 'Custom_GPX';

export interface GeoCoord {
  lat: number;
  lon: number;
  ele?: number; // Elevation in meters
}

export interface AdvOsmNode {
  id: number;
  code: string;
  name: string;
  state: string;
  lat: number;
  lon: number;
  ele: number; // meters
  region: AdvOsmRegionPackId;
  tier: 0 | 1 | 2; // 2 = Continental Hub, 1 = Regional Junction, 0 = Backcountry/Topo Node
  isGateway?: boolean; // Seamless inter-IMG boundary node (e.g. USA_East <-> USA_Central)
}

export interface AdvOsmEdge {
  id: number;
  from: number;
  to: number;
  roadName: string;
  roadClass: AdvOsmRoadClass;
  distanceKm: number;
  speedLimitKmh: number;
  warnings: AdvOsmWarningCode[];
  isTransAmericaTrail?: boolean;
  isToll?: boolean;
  isFerry?: boolean;
  evChargers?: number;
  fuelStations?: number;
  restAreas?: number;
  /** Optional intermediate geometry points [lat, lon, ele] for accurate highway curves */
  via?: Array<[number, number, number]>;
}

export interface AdvOsmSurfacePoi {
  id: string;
  code: AdvOsmWarningCode;
  label: string; // Searchable e.g. "S5: Black Bear Pass Deep Rock Steps"
  description: string;
  lat: number;
  lon: number;
  ele: number;
  region: AdvOsmRegionPackId;
}

export type NavMode = 'AUTO' | 'TOPO' | 'TREK';

export type RouteProfile = 'AUTO_FAST' | 'ADV_OVERLAND' | 'TOPO_TREK';

export type RouteObjective = 'FASTEST' | 'SHORTEST' | 'LOWEST_FUEL' | 'MOST_EV';

export interface RouteAvoidOptions {
  avoidTolls: boolean;
  avoidHighways: boolean;
  avoidFerries: boolean;
  avoidUnpaved: boolean;
  avoidBorders: boolean;
  avoidTraffic: boolean;
  /** Never use US Interstate-class roads (US/state/provincial/federal routes are allowed). Offline continental graph only. */
  avoidInterstates?: boolean;
  /** Never use state/provincial-class routes (combine with avoidInterstates for federal + regional/local non-state routing). */
  avoidStateRoutes?: boolean;
  /** Use only state/provincial/territorial routes. The measured network is highly fragmented, so most long routes fail honestly. */
  stateRoutesOnly?: boolean;
  /** Restrict to unnumbered, OSM-tagged local streets on verified detailed extracts. */
  localRoadsOnly?: boolean;
}

export interface VehicleFuelConfig {
  id: string;
  name: string;
  powertrain: 'ICE' | 'HYBRID' | 'EV';
  efficiency: number; // mpg for ICE/HYBRID, mi/kWh for EV
  capacity: number;   // gallons for ICE/HYBRID, kWh for EV
  startPct: number;   // 5..100
  reservePct: number; // 5..25
  restIntervalMin: number; // 60..300
}

export interface RoutePlannedStop {
  id: string;
  kind: 'FUEL' | 'EV_CHARGE' | 'REST';
  stopNumber: number;
  label: string;
  nearPlace: string;
  highwayName: string;
  lat: number;
  lon: number;
  ele: number;
  cumDistKm: number;
  etaMin: number;
  remainPctOnArrival: number;
  refillMinutes: number;
}

export type CruiseDisplayMode = 'TIME' | 'DISTANCE' | 'REMAINING' | 'ALL';

export interface CruiseFeaturePoint {
  distKm: number;
  etaSec: number;
  eleM: number;
  remainingSpanKm: number; // downhill distance left after peak, or uphill climb left after valley
}

export type ElevationSource = 'SRTM_HGT' | 'USGS_3DEP_30M' | 'SRTM_90M' | 'TERRARIUM_DEM' | 'COPERNICUS_DEM_90M' | 'HYPSOMETRIC_MODEL' | 'UNAVAILABLE';

export interface CruiseSupportState {
  enabled: boolean;
  phase: 'CRUISE_NOW_PEAK' | 'ACCEL_NOW_VALLEY' | 'APPROACHING_PEAK' | 'APPROACHING_VALLEY' | 'STEADY';
  currentGradePct: number;
  nextPeak: CruiseFeaturePoint | null;
  nextValley: CruiseFeaturePoint | null;
  headline: string;
  subline: string;
  elevationSource?: ElevationSource;
  gradeSpark?: number[];
  coastSavingsPct?: number;
}

export interface TrafficIncident {
  id: string;
  title: string;
  severity: 'LOW' | 'MOD' | 'HIGH';
  routeName: string;
  lat: number;
  lon: number;
  delayMin: number;
  source: 'NWS' | 'CALTRANS' | 'CACHED' | 'SOCRATA' | 'COMMUNITY';
  expiresAt?: string;
}

export interface RoadCamera {
  id: string;
  name: string;
  routeName: string;
  place: string;
  direction: string;
  lat: number;
  lon: number;
  imageUrl: string;
  streamUrl?: string;
  source: 'CALTRANS' | 'WATCH_CAM';
  updatedAt: string;
}

/** Community-reported hazard relayed over a free public ntfy.sh topic (opt-in). */
export type CommunityHazardKind =
  | 'SPEED_TRAP'
  | 'POLICE'
  | 'BLOCKED_LANE'
  | 'CONSTRUCTION'
  | 'POTHOLE'
  | 'ACCIDENT'
  | 'ROAD_OBJECT'
  | 'FLOOD'
  | 'WEATHER_ICE'
  | 'OTHER';

export interface CommunityAlert {
  id: string;
  kind: CommunityHazardKind;
  title: string;
  note: string;
  lat: number;
  lon: number;
  severity: 'LOW' | 'MOD' | 'HIGH';
  channel: AlertChannel;
  reportedAt: number;
  expiresAt: number;
  source: 'COMMUNITY';
  confirmations?: number;
  clearedVotes?: number;
  pendingSync?: boolean;
}

export type AlertChannel = 'PUBLIC_US' | 'PUBLIC_GLOBAL' | 'STATE' | 'CITY' | 'PRIVATE';
export type AlertPollIntervalSec = 5 | 10 | 15 | 30 | 60 | 120;

export interface AlertRelaySettings {
  enabled: boolean;        // master opt-in; OFF by default
  channel: AlertChannel;   // PUBLIC_US | PUBLIC_GLOBAL | STATE | CITY | PRIVATE
  stateCode: string;       // e.g. "CO" — used for STATE channel
  cityName: string;        // free-form city name — used for CITY channel
  privateKey: string;      // secret key for PRIVATE channel (topic suffix)
  pollIntervalSec: AlertPollIntervalSec;
  aodOverride: boolean;    // a fresh alert forces an immediate AOD redraw / wake flash
  showOnMap: boolean;      // draw community hazards on the map in all views
  includeOpenDataCrashes: boolean; // opt-in: NYC/Chicago open police crash reports (historical, not live dispatch)
}

/** Public road signage + emergency turnaround + speed/traffic camera geometry from Overpass (OSM). */
export interface SignagePoint {
  id: string;
  kind: 'TRAFFIC_SIGNAL' | 'STOP' | 'GIVE_WAY' | 'EMERGENCY_TURNAROUND' | 'EMERGENCY_BAY' | 'SPEED_CAMERA' | 'MERGE' | 'HIGHWAY_EXIT';
  lat: number;
  lon: number;
  source: 'OSM_OVERPASS' | 'OSM_DATA';
  /** Text recorded on a mapped sign, not an inferred name. */
  ref?: string;
}

export interface GeocodedPlace {
  id: string;
  name: string;
  subtitle: string;
  lat: number;
  lon: number;
  kind: string;
  source: 'OFFLINE_HUB' | 'OFFLINE_GAZETTEER' | 'GEOCODE_CACHE' | 'NOMINATIM' | 'PHOTON' | 'COORDS' | 'ADDRESS_PARSE' | 'OSM_ADDRESS';
  bbox?: [number, number, number, number]; // [w, s, e, n]
  /** Address components when parsed from a street address */
  streetName?: string;
  houseNumber?: string;
  city?: string;
  state?: string;
  zip?: string;
  /** When true, the lat/lon are placeholders and must be resolved online before routing */
  needsGeocode?: boolean;
}

export type RoadSurfaceCondition =
  | 'DRY'
  | 'DAMP'
  | 'WET'
  | 'STANDING_WATER'
  | 'SLUSH'
  | 'ICE_RISK'
  | 'SNOW_COVERED';

export type { WeatherCheckpoint, WeatherRouteProfile } from '../engine/weatherRisk';

export interface ForwardPrefetchStatus {
  enabled: boolean;
  lookaheadMiles: number;
  active: boolean;
  tilesAheadCovered: number;
  tilesAheadNeeded: number;
  forwardReadyMiles: number;
  lastForwardTarget: string;
  lastError: string | null;
}

export type MapTheme =
  | 'NIGHT'
  | 'DAY'
  | 'SYGIC_VIBRANT'
  | 'TOPO_ALPINE'
  | 'HIGH_CONTRAST'
  | 'NVG_RED'
  | 'AOD_PHOSPHOR';

export type UiAppearance = 'DARK' | 'LIGHT';

export type TextScale = 'STD' | 'LARGE';

export type PowerMode = 'MAX' | 'BALANCED' | 'ULTRATRAC' | 'ULTRATRAC_AOD' | 'FORCED_AOD';

export type WatchHardwareProfile = 'S6_40' | 'S6_44' | 'ULTRA_49' | 'FULL_BLEED';

export type ActionButtonBinding =
  | 'COLOR_MODE'
  | 'SAVE_LOCATION'
  | 'TREK_CHECK'
  | 'TOGGLE_FULLSCREEN'
  | 'TOGGLE_3D'
  | 'TOGGLE_JCV'
  | 'TOGGLE_ULTRATRAC_AOD'
  | 'MARK_STEP'
  | 'REROUTE'
  | 'FORCE_AOD';

export interface JcvSettings {
  expanded: boolean;
  sizePct: number;     // 75 to 85% of screen when expanded
  durationSec: number; // 5 to 30 seconds
  autoTrigger: boolean;
  /** Only offer/paint junction detail when the next junction is within this many statute miles. */
  triggerDistanceMi: number;
  /** TOP (default) or BOTTOM — BOTTOM keeps the JCV from covering the maneuver banner & route. */
  position: 'TOP' | 'BOTTOM';
}

export interface JjLabRoutingOptions {
  maximizeRightTurns: boolean;
  minimizeLeftTurns: boolean;
  maximizeStopSigns: boolean;
  maximizeStopLights: boolean;
  avoidTraffic: boolean;
  avoidUnpaved: boolean;
  hugInsideLane: boolean;
}

export interface JjLabConfig {
  routing: JjLabRoutingOptions;
  ecoGlideEnabled: boolean;
  cornerWarnG: number;
}

export interface RouteAnalytics {
  rightTurns: number;
  leftTurns: number;
  stopSigns: number;
  stopLights: number;
  trafficSegmentsAvoided: number;
  trafficMinutesSaved: number;
  /** Estimated meters saved by hugging the inside lane/apex on turns */
  insideLaneSavedM?: number;
  /** true when stop/signal counts come from surveyed OSM nodes; false = the sector has no control survey (counts are 0, not "none") */
  controlsSurveyed?: boolean;
  /** Turns with explicit OSM turn-lane data used by the potential model. */
  insideLaneKnownTurns?: number;
  /** Turns omitted from the estimate because suitable lane data was absent. */
  insideLaneUnmeasuredTurns?: number;
  /** Honest traffic status disclosure (e.g. when 0 real incidents are loaded) */
  trafficNotice?: string;
}

export type RouteAlgorithmId =
  | 'EDGE_BASED_ASTAR'
  | 'BI_ALT_ASTAR'
  | 'NA_ROADNET_ASTAR'
  | 'WNG_EDGE_ASTAR'
  | 'HYBRID_STREET_HWY'
  | 'PRISEC_ASTAR'
  | 'OSRM_LIVE_OSM'
  | 'TRACBACK'
  | 'DIRECT_BEARING'
  | 'OSM_TILE_ASTAR';

export interface RouteDiagnostics {
  algorithm: RouteAlgorithmId;
  statesExpanded: number;
  roadFollowPct: number;       // 0..100 honest % of route on real road/trail geometry
  offRoadConnectorKm: number;  // Exact km of unpaved/off-network connector if any
  isOnlineFetched: boolean;
  sourceLabel: string;
  sourceUrl?: string;
  sourceShards?: string[];
  startSnapM?: number;
  endSnapM?: number;
  unrecordedNames?: number;
  elevationComplete?: boolean;
  elevationSource?: ElevationSource;
  /** Longest distance between independently sampled DEM points. Cues need <= 500 m. */
  elevationResolutionM?: number;
  warnings?: string[];
  dataTimestamp?: number;
  /** STREET: exact OSM geometry with represented turn restrictions. HIGHWAY: signed-route guidance on generalized
   *  centrelines (no ramps/lanes/one-ways). PREVIEW: never used for live guidance. Absent = decided by algorithm. */
  guidanceLevel?: 'STREET' | 'HIGHWAY' | 'PREVIEW';
  /** Present when the drawn line was re-traced along the road visible in aerial tiles (see imageryRouteAlign.ts).
   *  Guidance distances and manoeuvre km positions are unchanged; only the drawn line and the snapped car move. */
  imageryAlignment?: { alignedKm: number; windows: number; maxOffsetM: number; meanOffsetM: number; source: string };
  /** Present when the drawn line was Chaikin-smoothed for display (see routeSmoothing.ts). Points stay on the
   *  original segments; maneuver vertices are locked; km column preserved. Navigation math is unchanged. */
  routeSmoothing?: { method: 'CHAINKIN_DISPLAY_V1'; maxCutM: number; vertices: number };
  requestedFrom?: { lat: number; lon: number; label: string };
  requestedTo?: { lat: number; lon: number; label: string };
  prepared?: {
    savedAt: number;
    mode: 'ITINERARY' | 'CORRIDOR';
    roadTiles: number;
    bytes: number;
    geometry: 'FULL';
  };
}

export interface RouteManeuver {
  stepIndex: number;
  nodeId: number;
  nodeName: string;
  instruction: string;
  turnType: 'START' | 'STRAIGHT' | 'SLIGHT_LEFT' | 'LEFT' | 'SLIGHT_RIGHT' | 'RIGHT' | 'UTURN' | 'ARRIVE' | 'IMG_HANDOFF';
  roadName: string;
  roadClass: AdvOsmRoadClass;
  legDistanceKm: number;
  cumulativeDistanceKm: number;
  etaMinutes: number;
  lat: number;
  lon: number;
  ele: number;
  warnings: AdvOsmWarningCode[];
  regionPack: AdvOsmRegionPackId;
  // Garmin Junction View & Lane Assist attributes
  jcvKind?: 'FREEWAY_EXIT' | 'HIGHWAY_SPLIT' | 'URBAN_TURN' | 'ROUNDABOUT' | 'UTURN' | 'STRAIGHT' | 'BORDER_HANDOFF';
  shieldRef?: string;
  exitRef?: string;
  /** Guide-sign text. Only ever populated from OSM `destination` / `destination:ref` tags (see signSource). */
  signboardDest?: string;
  /** Where the sign text came from. The JCV renders a sign plate only for OSM_DESTINATION / OSM_EXIT. */
  signSource?: 'OSM_DESTINATION' | 'OSM_EXIT' | 'NONE';
  /** Legacy "through" board text; populated only from an OSM `destination` tag of the continuing way. */
  throughSignDest?: string;
  /** Honest note about an undrawn access leg (e.g. "320 m access via local streets") — not a sign. */
  accessNote?: string;
  /** lanes in the travel direction, only when OSM records them */
  lanes?: number;
  /** OSM `lanes` total for both directions when only that is recorded */
  lanesTotal?: number;
  turnLanes?: string;
  /** Per-lane overhead destination text from OSM `destination:lanes(:forward|:backward)` when surveyed. */
  destinationLanes?: string;
  /** Real exit number counted along a mapped OSM roundabout loop or reported by a detailed provider. */
  roundaboutExit?: number;
  /** End of the mapped roundabout passage, for fitting the actual junction path. */
  roundaboutEndKm?: number;
  laneEvidence?: 'OSM_WAY' | 'OSM_CONFLICT';
  /** Last edit date of the live OSM way, not an on-the-ground verification date. */
  laneEvidenceUpdatedAt?: string;
  approachWayId?: number;
  approachDirection?: 1 | -1;
  /** Set only when a detailed router locates the maneuver on known road geometry. */
  junctionGeometry?: 'OSM_NODE' | 'PROVIDER_GEOMETRY';
  isJunctionRamp?: boolean;
  speedLimitKmh?: number;
  approachBearingDeg?: number;
  departBearingDeg?: number;
}

export interface UpAheadAlert {
  id: string;
  code: AdvOsmWarningCode;
  label: string;
  distanceKm: number;
  relativeDirection: 'AHEAD' | 'LEFT' | 'RIGHT';
  bearingDeg: number;
  lat: number;
  lon: number;
}

export interface ComputedRoute {
  originId: number;
  destinationId: number;
  profile: RouteProfile;
  kind?: 'GRAPH' | 'DIRECT' | 'TRACBACK';
  destLabel?: string;
  destLat?: number;
  destLon?: number;
  totalDistanceKm: number;
  totalDurationMin: number;
  totalAscentM: number;
  totalDescentM: number;
  computeTimeMs: number;
  ramUsedBytes: number;
  crossedRegions: AdvOsmRegionPackId[];
  polyline: Float32Array; // Interleaved [lat0, lon0, ele0, cumDistKm0, ...] zero-overhead TypedArray
  /**
   * Dense, evenly spaced real DEM profile along the route (USGS 3DEP). Independent of polyline vertex
   * spacing, so Eco Cruise can find crests/valleys on routes whose vertices are kilometres apart.
   */
  terrain?: { stepKm: number; eles: Float32Array; source: ElevationSource };
  pointCount: number;
  maneuvers: RouteManeuver[];
  /** Distance ranges where bare-earth terrain cannot represent road grade (mapped bridges/tunnels). */
  terrainExclusions?: [number, number][];
  upAhead: UpAheadAlert[];
  analytics?: RouteAnalytics;
  objective?: RouteObjective;
  avoid?: RouteAvoidOptions;
  plannedStops?: RoutePlannedStop[];
  estimatedFuelUsed?: number;
  evChargersCount?: number;
  tollSegmentsCount?: number;
  ferrySegmentsCount?: number;
  diagnostics?: RouteDiagnostics;
}

/**
 * Offline Trekking Landmark Categories (Natural & Man-Made POIs)
 */
export type TrekLandmarkCategory =
  | 'RIVER'      // River, stream, ford, creek confluence
  | 'VALLEY'     // Valley floor, saddle, canyon mouth, couloir
  | 'PEAK'       // Visible peak, butte, ridgeline spire
  | 'MARKER'     // Cairn, blaze, trail post, survey marker
  | 'STRUCTURE'  // Fire tower, cabin, bridge, ruin, windmill
  | 'WATER';     // Spring, tank, alpine tarn

export interface TrekWaypoint {
  id: string;
  order: number;
  name: string;
  category: TrekLandmarkCategory;
  notes: string;
  lat: number;
  lon: number;
  ele: number;
  checked: boolean;
  checkedAt?: number; // epoch ms
  stepsAtCheck?: number;
}

/**
 * Semi-GPS Accelerometer + Compass Calibration & Dead Reckoning State
 */
export type CalibrationProtocol = 'STEPS_20' | 'KNOWN_DISTANCE';

export interface StrideCalibration {
  isCalibrated: boolean;
  protocol: CalibrationProtocol;
  strideLengthM: number;       // Meters per step (default ~0.74m, refined by calibration)
  calibratedSpeedMps: number;  // Rough walking speed in m/s (used in ETA + pace dead-reckoning)
  cadenceSpm: number;          // Steps per minute
  referenceSteps: number;      // e.g. 20 steps
  referenceDistanceM: number;  // e.g. 15.2m or 50m known marker segment
  lastCalibratedAt: number | null;
  confidencePct: number;       // 50% uncalibrated -> 92%+ calibrated & landmark-verified
}

export interface SemiGpsState {
  enabled: boolean;            // True when operating on inertial dead reckoning / GPS lost
  gpsBlackout: boolean;        // Emergency "All Systems Lost" mode (no GNSS, no iPhone, no network)
  estLat: number;
  estLon: number;
  estEle: number;
  headingDeg: number;          // 0 = True/Mag North, 90 = East
  headingSource: 'COMPASS_IMU' | 'MANUAL_BEZEL' | 'GPS_COG';
  speedMps: number;
  sessionSteps: number;
  stepsSinceLastFix: number;
  distanceSinceLastFixM: number;
  driftRadiusM: number;        // Circular Error Probable (~4% of unverified distance)
  imuPermission: 'PROMPT' | 'GRANTED' | 'UNAVAILABLE' | 'SIMULATED';
  paceAutoWalk: boolean;       // Optional steady pace advancement using calibrated speed when hands-busy
}

/**
 * Loaded AdvOSM .IMG / .GPX Offline Map Pack Metadata
 */
export interface OfflineMapPack {
  id: string;
  fileName: string;
  format: 'IMG' | 'GPX' | 'BUILTIN_ADVOSM' | 'OTA_SECTOR';
  sectorId?: string;
  sourceUrl?: string;
  region: AdvOsmRegionPackId;
  sizeMB: number;
  hasContours: boolean;        // _withContour vs _noContour
  isHdAutomotive: boolean;     // _HD vs Handheld Montana standard
  hasTransTrailOverlay: boolean;
  dskimgSignatureValid?: boolean;
  mapDescription: string;
  subfiles: string[];          // e.g. ['TRE', 'RGN', 'LBL', 'NET', 'NOD']
  customWaypointsCount: number;
  customTrackPoints: Float32Array | null; // Optional imported GPX polyline [lat, lon, ele]
  enabled: boolean;
}

export interface RamBatteryTelemetry {
  powerMode: PowerMode;
  isSeries6LowRamMode: boolean;
  typedArrayBytes: number;
  ramBudgetBytes: number;      // 24 MB strict S6 cap vs 64 MB Ultra 1 cap
  activeTilesCached: number;
  maxTilesAllowed: number;
  evictedTilesCount: number;
  lastFrameRenderMs: number;
  targetRefreshHz: number;
  gpsIntervalSec: number;      // 1s MAX, 5s BALANCED, 60s ULTRATRAC, 0s BLACKOUT
  gpsNextFixInSec: number;
  batteryPct: number;
  estimatedHoursRemaining: number;
  wakeLockActive: boolean;
  aodPixelShiftOffset: { x: number; y: number };
}

// ===================== v2 & v3: Basemap, HD AdvOSM Sectors, 3D & Junction View =====================

export type MapLayerKey =
  | 'borders'
  | 'states'
  | 'water'
  | 'parks'
  | 'buildings'
  | 'pois'
  | 'labels'
  | 'roads'
  | 'satellite'
  | 'traffic'
  | 'signage'
  | 'topo'
  | 'weather';

export type PoiKind =
  | 'city'
  | 'capital'
  | 'peak'
  | 'pass'
  | 'airport'
  | 'park'
  | 'hazard'
  | 'trek'
  | 'fuel'
  | 'food'
  | 'emergency'
  | 'service'
  | 'viewpoint'
  | 'trailhead'
  | 'landmark'
  | 'parking'
  | 'college'
  | 'bar'
  | 'pub'
  | 'nightclub'
  | 'worship'
  | 'school'
  | 'mall'
  | 'rvpark'
  | 'campsite'
  | 'autorepair'
  | 'pharmacy24'
  | 'cityhall';

export type ViewOrientationMode = '2D_NORTH' | '2D_TRACK' | '3D_DRIVE';

export interface LiveKinematics {
  lat: number;
  lon: number;
  ele: number;
  headingDeg: number;
  speedMps: number;
  /** True camera travel speed in m/s (including demo multiplier) for predictive tile & street prefetching. */
  effectiveSpeedMps?: number;
  turnRateDegPerSec: number;
  updatedAtMs: number;
}

export interface OtaSyncState {
  status: 'idle' | 'downloading' | 'compiling' | 'saved' | 'error';
  bytesReceived: number;
  message: string;
  autoSyncEnabled: boolean;
  configuredUrl: string;
  lastSyncedAt: number | null;
}

export interface DemoScenario {
  id: string;
  title: string;
  subtitle: string;
  sectorId: string;
  profile: RouteProfile;
  from: { lat: number; lon: number; label: string };
  to: { lat: number; lon: number; label: string };
  default3d: boolean;
}

export interface PoiRecord {
  id: string;
  kind: PoiKind;
  name: string;
  sub: string;      // e.g. "Colorado • 715k", "4,401 m", "IATA DEN"
  lat: number;
  lon: number;
  my: number;       // pre-computed Web-Mercator Y (degrees) for zero-trig projection
  priority: number; // lower = drawn/labelled first
  minSpan: number;  // only shown when zoomDegSpan <= minSpan
  ele?: number;
  /** Optional marker variant, e.g. a tagged religion for a place of worship. Never inferred. */
  glyph?: string;
}

export type GpsStatus =
  | 'idle'
  | 'requesting'
  | 'tracking'
  | 'stale'
  | 'denied'
  | 'unavailable'
  | 'insecure'
  | 'error';

export interface LiveFix {
  lat: number;          // Kalman-smoothed
  lon: number;
  rawLat: number;
  rawLon: number;
  accuracyM: number;
  altitudeM: number | null;
  speedMps: number;     // fused (device speed or Kalman velocity)
  courseDeg: number | null;
  timestamp: number;
}

export interface NavProgress {
  alongKm: number;
  remainingKm: number;
  crossTrackM: number;
  corridorM: number;
  offRoute: boolean;
  segIdx: number;
  nextManeuver: RouteManeuver | null;
  distToNextKm: number;
  etaMin: number;
  arrived: boolean;
  bearingToNextDeg: number;
}

export type RouteKind = 'GRAPH' | 'DIRECT' | 'TRACBACK';

export interface SavedLocationPin {
  id: string;
  name: string;
  lat: number;
  lon: number;
  ele: number;
  savedAt: number;
}

export interface SerializedModel3D {
  id: string;
  name: string;
  lat: number;
  lon: number;
  scaleM: number;
  yawDeg: number;
  color: string;
  accentColor: string;
  vertices: number[]; // flat [x, y, z, ...] normalized units
  faces: number[];    // flat [i, j, k, ...] triangle indices
  isBuiltin: boolean;
}

export interface ImportedModel3D {
  id: string;
  name: string;
  lat: number;
  lon: number;
  scaleM: number;
  yawDeg: number;
  color: string;
  accentColor: string;
  vertices: Float32Array;
  faces: Uint16Array;
  vertexCount: number;
  faceCount: number;
  bytes: number;
  isBuiltin: boolean;
}

export interface EcoGlideSavings {
  totalGlideSavedM: number;
  sessionGlideSavedM: number;
  lastCoastM: number;
}

export interface EcoGlideAdvisory {
  active: boolean;
  coastNow: boolean;
  distToTurnM: number;
  recommendedKmh: number;
  turnSeverity: 'MILD' | 'MODERATE' | 'SHARP';
  efficiencyScore: number; // 0-100
  label: string;
  measuredCurveRadiusM?: number;
  upcomingGradePct?: number;
  coastDistM?: number;
}

export interface TripStatsSnapshot {
  sessionSec: number;
  movingSec: number;
  stoppedSec: number;
  distanceKm: number;
  avgSpeedMps: number;
  maxSpeedMps: number;
  currentSpeedMps: number;
  watchPowerMw: number;
  watchEnergyMwh: number;
  watchMwhPerMile: number;
  watchMwhPerMin: number;
  batteryMeasured: boolean;
  vehicleWhPerMile: number;
  vehicleTotalWh: number;
  trafficZonesAvoided: number;
  trafficMinutesSaved: number;
  /** GPS route distance measured inside sensor-confirmed low-acceleration windows; not fuel saved. */
  totalGlideDistanceKm: number;
  totalGlideTimeSec: number;
  ramBreakdown: {
    basemapBytes: number;
    sectorBytes: number;
    contourBytes: number;
    model3dBytes: number;
    routeBytes: number;
    breadcrumbBytes: number;
    jsHeapBytes: number | null;
    storageUsedBytes: number | null;
    storageQuotaBytes: number | null;
  };
}
