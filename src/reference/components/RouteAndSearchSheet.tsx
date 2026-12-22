import { useRef as useHelpRef } from 'react';
import { useHelpCollapse } from './useHelpCollapse';
import { Clock as ClockGlyph, CornerUpRight, MapPin as PinIcon, Route as RouteGlyph } from 'lucide-react';
import { IconTabs } from './IconTabs';
import { NearbySearchPanel, type NearbyPanelProps } from './NearbySearchPanel';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  Camera,
  CloudDownload,
  CloudRain,
  Coffee,
  Fuel,
  Globe2,
  History,
  Navigation,
  Play,
  Radio,
  RefreshCw,
  Satellite,
  Search,
  ShieldAlert,
  Square,
  Video,
  X,
  Zap,
} from 'lucide-react';
import { ADVOSM_NODES } from '../data/advosmContinentalData';
import { isGuidableRoute } from '../engine/routingSupport';
import { BUILTIN_DEMO_SCENARIOS } from '../engine/advosmSectorEngine';
import { haversineKm, initialBearingDeg } from '../engine/continentalRouter';
import { VEHICLE_PRESETS } from '../engine/cruiseSupport';
import { parseAddressInput, searchPlacesEverywhere, searchOfflinePlaces } from '../engine/geocoder';
import { getPoiIndex, searchPois } from '../engine/geoLayers';
import { enqueueBBox, enqueueForwardRouteCorridor } from '../engine/regionDownloader';
import { RouteWeatherReadout } from './RouteWeatherReadout';
import { buildTopDownOverview } from '../engine/routeOverview';
import {
  ComputedRoute,
  CruiseDisplayMode,
  DemoScenario,
  GeocodedPlace,
  PoiKind,
  PoiRecord,
  RoadCamera,
  RouteAvoidOptions,
  RouteObjective,
  RouteProfile,
  SavedLocationPin,
  TrafficIncident,
  TrekWaypoint,
  VehicleFuelConfig,
  WeatherRouteProfile,
} from '../types/navigation';
import { cardinal, fmtDist, fmtDuration, Units } from '../utils/format';
import { RoutingPreparationPanel } from './RoutingPreparationPanel';
import { isPreparing } from '../engine/prepareRoadRoute';
import type { RoutePreparationState, RoutingPreferences } from '../engine/prepareRoadRoute';

export const CONTINENTAL_PRESETS: Array<{
  id: string;
  label: string;
  sub: string;
  fromId: number;
  toId: number;
  profile: RouteProfile;
}> = [
  { id: 'tor-key', label: 'Toronto, ON → Key West, FL', sub: 'Canada → US Overseas Hwy', fromId: 80, toId: 62, profile: 'AUTO_FAST' },
  { id: 'la-nyc', label: 'Los Angeles → New York City', sub: 'West to East Coast', fromId: 55, toId: 1, profile: 'AUTO_FAST' },
  { id: 'sea-sav', label: 'Seattle, WA → Savannah, GA', sub: 'NW to Atlantic Coast', fromId: 59, toId: 60, profile: 'AUTO_FAST' },
  { id: 'msp-elp', label: 'Minneapolis, MN → El Paso, TX', sub: 'North to SW Border', fromId: 71, toId: 75, profile: 'AUTO_FAST' },
  { id: 'van-mia', label: 'Vancouver, BC → Miami, FL', sub: 'Pacific Canada → South FL', fromId: 88, toId: 14, profile: 'AUTO_FAST' },
  { id: 'mtl-mex', label: 'Montreal, QC → Mexico City', sub: 'CA → US → MX Corridor', fromId: 82, toId: 98, profile: 'AUTO_FAST' },
  { id: 'chi-anc', label: 'Chicago, IL → Anchorage, AK', sub: 'Alcan Highway Corridor', fromId: 19, toId: 102, profile: 'AUTO_FAST' },
  { id: 'san-lap', label: 'San Diego, CA → Cabo / La Paz', sub: 'Baja MEX-1 Corridor', fromId: 79, toId: 93, profile: 'AUTO_FAST' },
  { id: 'nyc-hal', label: 'New York City → Halifax, NS', sub: 'US → Atlantic Canada', fromId: 1, toId: 83, profile: 'AUTO_FAST' },
  { id: 'dal-mex', label: 'Dallas, TX → Mexico City', sub: 'Laredo MEX-85D / 57D', fromId: 28, toId: 98, profile: 'AUTO_FAST' },
  { id: 'hnl-ito', label: 'Honolulu → Hilo (Hawaii)', sub: 'Separate islands: no continuous driving route', fromId: 104, toId: 107, profile: 'AUTO_FAST' },
  { id: 'sju-pse', label: 'San Juan → Ponce (Puerto Rico)', sub: 'PR-52 / Cordillera', fromId: 108, toId: 109, profile: 'AUTO_FAST' },
];

interface Props {
  routePreparation: RoutePreparationState;
  routingPreferences: RoutingPreferences;
  onChangeRoutingPreferences: (preferences: RoutingPreferences) => void;
  onCancelPreparation: () => void;
  initialTab?: 'FIND' | 'ROUTE' | 'STOPS' | 'LIVE' | 'DEMO' | 'TURNS';
  originId: number;
  destinationId: number;
  profile: RouteProfile;
  objective: RouteObjective;
  avoid: RouteAvoidOptions;
  vehicle: VehicleFuelConfig;
  cruiseEnabled: boolean;
  cruiseDisplayMode: CruiseDisplayMode;
  satelliteOn: boolean;
  trafficOn: boolean;
  weatherOn: boolean;
  trafficIncidents: TrafficIncident[];
  trafficStatusMsg: string;
  roadCameras: RoadCamera[];
  weatherProfile: WeatherRouteProfile | null;
  weatherBusy: boolean;
  onToggleWeather: () => void;
  onRefreshWeather: () => Promise<void>;
  savedPins: SavedLocationPin[];
  trekWaypoints: TrekWaypoint[];
  forwardLookaheadMiles: number;
  onOpenAlerts?: () => void;
  alertsCount?: number;
  route: ComputedRoute | null;
  units: Units;
  navActive: boolean;
  simActive?: boolean;
  simPaused?: boolean;
  simSpeedMult?: number;
  simProgressFrac?: number;
  userLat: number;
  userLon: number;
  breadcrumbCount: number;
  onSelectRoute: (originId: number, destinationId: number, profile: RouteProfile, objective?: RouteObjective, avoid?: RouteAvoidOptions) => void;
  onRoutePlaces: (
    from: { lat: number; lon: number; label: string } | null,
    to: { lat: number; lon: number; label: string },
    profile: RouteProfile,
    objective?: RouteObjective,
    avoid?: RouteAvoidOptions
  ) => Promise<void>;
  onChangeObjective: (obj: RouteObjective) => void;
  onChangeAvoid: (avoid: RouteAvoidOptions) => void;
  onChangeVehicle: (v: VehicleFuelConfig) => void;
  onToggleCruiseEnabled: () => void;
  onChangeCruiseDisplayMode: (m: CruiseDisplayMode) => void;
  onToggleSatellite: () => void;
  onToggleTraffic: () => void;
  onRefreshLiveFeeds: () => Promise<void>;
  onNavigateToPoi: (poi: PoiRecord, mode: 'DIRECT' | 'ROAD', profile: RouteProfile) => void;
  onLaunchDemoScenario?: (scenario: DemoScenario) => void;
  onToggleSim?: () => void;
  onStopSim?: () => void;
  onRewindSim?: () => void;
  nearbyPanel?: NearbyPanelProps;
  onChangeSimSpeed?: (mult: number) => void;
  onScrubSim?: (frac: number) => void;
  onTriggerWrongTurn?: () => void;
  onStartNav: () => void;
  onStopNav: () => void;
  onTracBack: () => void;
  onJumpToCoord: (lat: number, lon: number, zoomSpan?: number) => void;
  onShowTopDownOverview?: () => void;
  onClose: () => void;
}

const CATS: Array<{ key: PoiKind | 'all'; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'fuel', label: 'Fuel/EV' },
  { key: 'food', label: 'Food' },
  { key: 'emergency', label: 'Medical' },
  { key: 'landmark', label: 'Structures' },
  { key: 'viewpoint', label: 'Views' },
  { key: 'city', label: 'Cities' },
  { key: 'peak', label: 'Peaks' },
  { key: 'park', label: 'Parks' },
  { key: 'hazard', label: 'Hazards' },
];

const KIND_COLOR: Record<PoiKind, string> = {
  city: 'bg-slate-200 text-slate-900',
  capital: 'bg-rose-500 text-white',
  peak: 'bg-amber-700 text-white',
  pass: 'bg-amber-600 text-white',
  airport: 'bg-blue-600 text-white',
  park: 'bg-green-600 text-white',
  hazard: 'bg-red-600 text-white',
  trek: 'bg-emerald-600 text-white',
  fuel: 'bg-sky-600 text-white',
  food: 'bg-orange-600 text-white',
  emergency: 'bg-red-600 text-white',
  service: 'bg-indigo-600 text-white',
  viewpoint: 'bg-emerald-600 text-white',
  trailhead: 'bg-teal-600 text-white',
  landmark: 'bg-yellow-500 text-black',
  parking: 'bg-blue-700 text-white',
  college: 'bg-indigo-700 text-white',
  bar: 'bg-pink-700 text-white',
  pub: 'bg-amber-700 text-white',
  nightclub: 'bg-purple-700 text-white',
  worship: 'bg-teal-700 text-white',
  school: 'bg-cyan-700 text-white',
  mall: 'bg-fuchsia-700 text-white',
  rvpark: 'bg-orange-700 text-white',
  campsite: 'bg-lime-700 text-white',
  autorepair: 'bg-zinc-700 text-white',
  pharmacy24: 'bg-emerald-700 text-white',
  cityhall: 'bg-slate-700 text-white',
};

export const RouteAndSearchSheet: React.FC<Props> = (p) => {
  const [tab, setTab] = useState<'FIND' | 'ROUTE' | 'STOPS' | 'LIVE' | 'DEMO' | 'TURNS'>(p.initialTab ?? 'ROUTE');
  const helpRef = useHelpRef<HTMLDivElement>(null);
  const helpClick = useHelpCollapse(helpRef);
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState<PoiKind | 'all'>('all');
  const [goProfile, setGoProfile] = useState<RouteProfile>(p.profile);
  const [locProfile, setLocProfile] = useState<RouteProfile>(p.profile);
  const [fromQuery, setFromQuery] = useState('');
  const [fromPicked, setFromPicked] = useState<GeocodedPlace | null>(null);
  const [fromMatches, setFromMatches] = useState<GeocodedPlace[]>([]);
  const [toQuery, setToQuery] = useState('');
  const [toPicked, setToPicked] = useState<GeocodedPlace | null>(null);
  const [toMatches, setToMatches] = useState<GeocodedPlace[]>([]);
  const [routingBusy, setRoutingBusy] = useState(false);
  const [routeErr, setRouteErr] = useState('');
  const [fwdQueueMsg, setFwdQueueMsg] = useState('');
  const [findOnline, setFindOnline] = useState<GeocodedPlace[]>([]);
  const [findSearching, setFindSearching] = useState(false);
  const [feedBusy, setFeedBusy] = useState(false);
  const [selectedCam, setSelectedCam] = useState<RoadCamera | null>(null);
  const [dashcamActive, setDashcamActive] = useState(false);
  const [dashcamErr, setDashcamErr] = useState('');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // Keystrokes search local data only. Network geocoding requires an explicit submit.
  useEffect(() => {
    setFromMatches(fromPicked ? [] : searchOfflinePlaces(fromQuery, { savedPins: p.savedPins, trekWaypoints: p.trekWaypoints, limit: 6 }));
  }, [fromQuery, fromPicked, p.savedPins, p.trekWaypoints]);
  useEffect(() => {
    setToMatches(toPicked ? [] : searchOfflinePlaces(toQuery, { savedPins: p.savedPins, trekWaypoints: p.trekWaypoints, limit: 6 }));
  }, [toQuery, toPicked, p.savedPins, p.trekWaypoints]);
  useEffect(() => { setFindOnline([]); }, [query]);
  const findRequestRef = useRef(0);
  const findPlaces = async () => {
    if (query.trim().length < 2) return;
    const request = ++findRequestRef.current;
    setFindSearching(true);
    try {
      const places = await searchPlacesEverywhere(query, { biasLat: p.userLat, biasLon: p.userLon, savedPins: p.savedPins, trekWaypoints: p.trekWaypoints, limit: 10 });
      if (request === findRequestRef.current) setFindOnline(places);
    } finally { if (request === findRequestRef.current) setFindSearching(false); }
  };

  const results = useMemo(() => {
    const matchCat = (x: PoiRecord) => cat === 'all' || x.kind === cat || (cat === 'city' && x.kind === 'capital') || (cat === 'peak' && x.kind === 'pass');
    if (query.trim().length >= 2) return searchPois(query, 35).filter(matchCat).slice(0, 20);
    return getPoiIndex()
      .filter(matchCat)
      .map((x) => ({ x, d: haversineKm(p.userLat, p.userLon, x.lat, x.lon) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, 20)
      .map((r) => r.x);
  }, [query, cat, p.userLat, p.userLon]);

  const handleComputeAnyCityRoute = async () => {
    if (routingBusy || isPreparing(p.routePreparation)) return;
    setRouteErr('');
    setRoutingBusy(true);
    try {
      let resolvedFrom: { lat: number; lon: number; label: string } | null = null;
      if (fromPicked) {
        resolvedFrom = { lat: fromPicked.lat, lon: fromPicked.lon, label: fromPicked.name };
      } else if (fromQuery.trim().length >= 2) {
        const hits = await searchPlacesEverywhere(fromQuery.trim(), { biasLat: p.userLat, biasLon: p.userLon, limit: 5 });
        if (!hits.length) {
          setRouteErr(parseAddressInput(fromQuery) ? 'Exact origin address not verified. Enter its coordinates or choose a surveyed address result.' : `Could not find start "${fromQuery.trim()}"`);
          return;
        }
        if (hits.length > 1) { setFromMatches(hits); setRouteErr('Choose the correct origin from the results before routing.'); return; }
        setFromPicked(hits[0]);
        setFromQuery(hits[0].name);
        resolvedFrom = { lat: hits[0].lat, lon: hits[0].lon, label: hits[0].name };
      }

      let resolvedTo: { lat: number; lon: number; label: string } | null = null;
      if (toPicked) {
        resolvedTo = { lat: toPicked.lat, lon: toPicked.lon, label: toPicked.name };
      } else if (toQuery.trim().length >= 2) {
        const hits = await searchPlacesEverywhere(toQuery.trim(), { biasLat: p.userLat, biasLon: p.userLon, limit: 5 });
        if (!hits.length) {
          setRouteErr(parseAddressInput(toQuery) ? 'Exact destination address not verified. Enter its coordinates or choose a surveyed address result.' : `Could not find destination "${toQuery.trim()}"`);
          return;
        }
        if (hits.length > 1) { setToMatches(hits); setRouteErr('Choose the correct destination from the results before routing.'); return; }
        setToPicked(hits[0]);
        setToQuery(hits[0].name);
        resolvedTo = { lat: hits[0].lat, lon: hits[0].lon, label: hits[0].name };
      } else {
        setRouteErr('Enter any city, town, address, or lat,lon');
        return;
      }

      await p.onRoutePlaces(resolvedFrom, resolvedTo, locProfile, p.objective, p.avoid);
      setToMatches([]);
      setFromMatches([]);
    } catch (error) {
      setRouteErr(error instanceof Error ? error.message : 'Route preparation failed.');
    } finally {
      setRoutingBusy(false);
    }
  };

  const sortedCameras = useMemo(() => {
    return [...p.roadCameras]
      .map((c) => ({ c, d: haversineKm(p.userLat, p.userLon, c.lat, c.lon) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, 12);
  }, [p.roadCameras, p.userLat, p.userLon]);

  const elevationPath = useMemo(() => {
    const r = p.route;
    if (!r || r.pointCount < 2) return '';
    let minEle = Infinity, maxEle = -Infinity;
    for (let i = 0; i < r.pointCount; i++) {
      minEle = Math.min(minEle, r.polyline[i * 4 + 2]);
      maxEle = Math.max(maxEle, r.polyline[i * 4 + 2]);
    }
    const pts: string[] = [];
    const step = Math.max(1, Math.ceil(r.pointCount / 240));
    for (let i = 0; i < r.pointCount; i += step) {
      const x = (r.polyline[i * 4 + 3] / r.totalDistanceKm) * 160;
      const y = 32 - ((r.polyline[i * 4 + 2] - minEle) / Math.max(1, maxEle - minEle)) * 27;
      pts.push(`${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`);
    }
    const last = (r.pointCount - 1) * 4;
    pts.push(`L160,${(32 - (r.polyline[last + 2] - minEle) / Math.max(1, maxEle - minEle) * 27).toFixed(1)}`);
    return pts.join(' ');
  }, [p.route]);

  const topDownSvg = useMemo(() => p.route ? buildTopDownOverview(p.route) : null, [p.route]);

  const toggleDashcam = async () => {
    if (dashcamActive) {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      setDashcamActive(false);
      return;
    }
    setDashcamErr('');
    if (!navigator.mediaDevices?.getUserMedia) {
      setDashcamErr('Camera hardware API not exposed by this browser.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      streamRef.current = stream;
      setDashcamActive(true);
      window.setTimeout(() => {
        if (videoRef.current) videoRef.current.srcObject = stream;
      }, 40);
    } catch (e) {
      setDashcamErr(e instanceof Error ? e.message : 'Camera permission denied or unavailable.');
    }
  };

  const profileButtons = (val: RouteProfile, set: (v: RouteProfile) => void) => (
    <div className="grid grid-cols-3 gap-1">
      {(
        [
          ['AUTO_FAST', 'Drive'],
          ['ADV_OVERLAND', '4x4/TAT'],
          ['TOPO_TREK', 'Foot'],
        ] as const
      ).map(([k, l]) => (
        <button
          key={k}
          onClick={() => set(k)}
          className={`py-1 rounded-md text-[9.5px] font-bold border ${val === k ? 'bg-fuchsia-500/20 border-fuchsia-400 text-fuchsia-200' : 'bg-zinc-900 border-zinc-800 text-zinc-400'}`}
        >
          {l}
        </button>
      ))}
    </div>
  );

  const stops = p.route?.plannedStops ?? [];

  return (
    <div data-ui-opacity className="absolute inset-0 z-30 watch-sheet min-w-0 max-w-full bg-zinc-950/97 flex flex-col text-[11px] leading-tight backdrop-blur">
      <div className="relative flex w-full min-w-0 items-center px-3 pr-10 pt-2.5 pb-1.5 border-b border-zinc-800 shrink-0">
        <div className="flex items-center gap-1 font-extrabold text-fuchsia-300 tracking-tight">
          <Navigation className="w-3.5 h-3.5" />
          <span>AUTO NAV</span>
        </div>
        <button
          onClick={() => {
            streamRef.current?.getTracks().forEach((t) => t.stop());
            p.onClose();
          }}
          aria-label="Close"
          className="absolute top-1.5 right-2 z-20 grid h-7 w-7 shrink-0 place-items-center rounded-full border border-zinc-600 bg-zinc-800 text-white shadow-md"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <IconTabs
        active={tab}
        onChange={setTab}
        accent="bg-fuchsia-500 text-white"
        tabs={[
          { id: 'ROUTE', label: 'Route', icon: <RouteGlyph /> },
          { id: 'STOPS', label: 'Stops', icon: <PinIcon /> },
          { id: 'LIVE', label: 'Live', icon: <Radio /> },
          { id: 'FIND', label: 'Find', icon: <Search /> },
          { id: 'TURNS', label: 'Turns', icon: <CornerUpRight /> },
          { id: 'DEMO', label: 'Demo', icon: <Play /> },
        ]}
      />

      {/* Active navigation controls */}
      {p.route && (
        <div className="px-2 pt-1.5 shrink-0">
          <div className="grid grid-cols-2 gap-1">
            {p.navActive ? (
              <button onClick={p.onStopNav} className="py-1.5 rounded-md bg-red-600 text-white font-extrabold text-[10px] flex items-center justify-center gap-1">
                <Square className="w-3 h-3" /> STOP NAV
              </button>
            ) : p.route.kind === 'GRAPH' && !isGuidableRoute(p.route) ? (
              <span className="py-1.5 rounded border border-amber-600/40 px-1.5 text-[9px] font-bold text-amber-300 text-center">PREVIEW / DEMO ONLY</span>
            ) : (
              <button
                onClick={() => {
                  p.onStartNav();
                  p.onClose();
                }}
                className="py-1.5 rounded-md bg-emerald-500 text-black font-extrabold text-[10px] flex items-center justify-center gap-1"
              >
                <Play className="w-3 h-3" /> START NAV
              </button>
            )}
            <button
              disabled={p.breadcrumbCount < 2}
              onClick={() => {
                p.onTracBack();
                p.onClose();
              }}
              className="py-1.5 rounded-md bg-cyan-700 disabled:opacity-40 text-white font-extrabold text-[10px] flex items-center justify-center gap-1"
            >
              <History className="w-3 h-3" /> TRACBACK
            </button>
          </div>
          <div className="mt-1 truncate text-[8.5px] text-zinc-400" title={p.route.destLabel ?? undefined}>
            {p.route.destLabel ?? ADVOSM_NODES.find((n) => n.id === p.route!.destinationId)?.name}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[9.5px] font-bold text-zinc-200 tabular-nums">
            <span className="flex items-center gap-0.5" aria-label="Distance"><RouteGlyph className="h-3 w-3 text-fuchsia-300" aria-hidden />{fmtDist(p.route.totalDistanceKm, p.units)}</span>
            <span className="flex items-center gap-0.5" aria-label="Time"><ClockGlyph className="h-3 w-3 text-sky-300" aria-hidden />{fmtDuration(p.route.totalDurationMin)}</span>
            {p.route.estimatedFuelUsed !== undefined && (
              <span className="flex items-center gap-0.5" aria-label="Estimated energy"><Fuel className="h-3 w-3 text-amber-300" aria-hidden />~{p.route.estimatedFuelUsed}{p.vehicle.powertrain === 'EV' ? 'kWh' : 'gal'}</span>
            )}
            {p.route.estimatedFuelUsed !== undefined && stops.length > 0 && (
              <span className="flex items-center gap-0.5" aria-label="Range and rest checks"><Coffee className="h-3 w-3 text-emerald-300" aria-hidden />{stops.length}</span>
            )}
          </div>
        </div>
      )}

      <div ref={helpRef} onClick={helpClick} className="flex-1 overflow-y-auto watch-scroll p-2 space-y-2">
        {tab === 'ROUTE' && (
          <>
            <RoutingPreparationPanel state={p.routePreparation} preferences={p.routingPreferences} onChange={p.onChangeRoutingPreferences} onCancel={p.onCancelPreparation} onOpenSaved={saved => {
              const from = saved.diagnostics!.requestedFrom!;
              const to = saved.diagnostics!.requestedTo!;
              setFromQuery(from.label); setToQuery(to.label);
              setFromPicked({ ...from, name: from.label, id: 'saved-origin', kind: 'coords', source: 'GEOCODE_CACHE', subtitle: 'Saved itinerary origin' });
              setToPicked({ ...to, name: to.label, id: 'saved-destination', kind: 'coords', source: 'GEOCODE_CACHE', subtitle: 'Saved itinerary destination' });
              setLocProfile(saved.profile);
              void p.onRoutePlaces(from, to, saved.profile, saved.objective, saved.avoid);
            }} />
            {/* Route Objective */}
            <div className="p-1.5 rounded-md bg-zinc-900/70 border border-zinc-800 space-y-1">
              <div className="text-[9px] uppercase tracking-wider text-zinc-400 font-bold">Route Mode</div>
              <div className="grid grid-cols-4 gap-1 text-[8.5px] font-bold">
                {(
                  [
                    ['FASTEST', 'Fastest'],
                    ['SHORTEST', 'Shortest'],
                    ['LOWEST_FUEL', 'Low Fuel'],
                    ['MOST_EV', 'Most EV'],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    onClick={() => p.onChangeObjective(k)}
                    className={`py-1 rounded border ${
                      p.objective === k ? 'bg-sky-500 text-black border-sky-300' : 'bg-zinc-950 text-zinc-400 border-zinc-800'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>

              <div className="text-[9px] uppercase tracking-wider text-zinc-400 font-bold pt-1">Avoid Options</div>
              <div className="grid grid-cols-3 gap-1 text-[8.5px] font-bold">
                {(
                  [
                    ['avoidTolls', 'Tolls'],
                    ['avoidHighways', 'Highways'],
                    ['avoidInterstates', 'Interstates'],
                    ['avoidStateRoutes', 'State / prov. rts'],
                    ['stateRoutesOnly', 'State / prov. only'],
                    ['localRoadsOnly', 'Local roads only'],
                    ['avoidFerries', 'Ferries'],
                    ['avoidUnpaved', 'Unpaved'],
                    ['avoidBorders', 'Borders'],
                    ['avoidTraffic', 'Traffic'],
                  ] as const
                ).map(([key, lbl]) => (
                  <button
                    key={key}
                    onClick={() => p.onChangeAvoid({
                      ...p.avoid,
                      ...(key === 'stateRoutesOnly' ? { localRoadsOnly: false, avoidStateRoutes: false }
                        : key === 'avoidStateRoutes' ? { stateRoutesOnly: false }
                        : key === 'localRoadsOnly' ? { stateRoutesOnly: false } : {}),
                      [key]: !p.avoid[key],
                    })}
                    aria-pressed={!!p.avoid[key]}
                    className={`py-1 rounded border ${
                      p.avoid[key]
                        ? 'bg-amber-500/25 border-amber-400 text-amber-200'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-400'
                    }`}
                  >
                    {p.avoid[key] ? '✓ ' : ''}{lbl}
                  </button>
                ))}
              </div>
            </div>

            {/* Any City / Town / Address / Coord Origin -> Destination */}
            <div className="space-y-1.5 bg-zinc-900/60 p-1.5 rounded-md border border-zinc-800">
              <div className="flex items-center justify-between">
                <span className="text-[9px] text-zinc-400 uppercase font-bold flex items-center gap-1">
                  <Globe2 className="w-3 h-3 text-sky-400" /> Any City, Address or Coord
                </span>
                <button
                  onClick={() => {
                    const prevFrom = fromPicked ?? {
                      id: 'live',
                      name: 'My Position',
                      subtitle: `${p.userLat.toFixed(4)}, ${p.userLon.toFixed(4)}`,
                      lat: p.userLat,
                      lon: p.userLon,
                      kind: 'coords',
                      source: 'COORDS' as const,
                    };
                    setFromPicked(toPicked);
                    setFromQuery(toPicked ? toPicked.name : toQuery);
                    setToPicked(prevFrom);
                    setToQuery(prevFrom.name);
                  }}
                  title="Swap From and To"
                  className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300 text-[8.5px] font-bold flex items-center gap-0.5"
                >
                  <ArrowLeftRight className="w-2.5 h-2.5" /> Swap
                </button>
              </div>

              {/* FROM */}
              <div className="space-y-0.5">
                <div className="flex items-center justify-between">
                  <span className="text-[8.5px] text-zinc-400 uppercase">From</span>
                  {(fromPicked || fromQuery) && (
                    <button
                      onClick={() => {
                        setFromPicked(null);
                        setFromQuery('');
                        setFromMatches([]);
                      }}
                      className="text-[8px] text-sky-400 underline"
                    >
                      Use Live Position
                    </button>
                  )}
                </div>
                <input
                  value={fromQuery}
                  onChange={(e) => {
                    setFromPicked(null);
                    setFromQuery(e.target.value);
                  }}
                  placeholder="My Position (live) — or type any city/address"
                  className="w-full bg-zinc-950 border border-zinc-700 rounded px-2 py-1 text-[10.5px] text-white placeholder:text-zinc-500"
                />
                {fromMatches.length > 0 && !fromPicked && (
                  <div className="max-h-28 overflow-y-auto watch-scroll rounded border border-zinc-700 bg-black divide-y divide-zinc-800">
                    {fromMatches.map((pl) => (
                      <button
                        key={pl.id}
                        onClick={() => {
                          setFromPicked(pl);
                          setFromQuery(pl.name);
                          setFromMatches([]);
                        }}
                        className="w-full text-left px-2 py-1 hover:bg-zinc-900"
                      >
                        <div className="text-[9.5px] font-bold text-white no-trunc">{pl.name}</div>
                        <div className="text-[8px] text-zinc-400 no-trunc">{pl.subtitle} • {pl.source}</div>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* TO */}
              <div className="space-y-0.5">
                <span className="text-[8.5px] text-zinc-400 uppercase">To</span>
                <input
                  value={toQuery}
                  onChange={(e) => {
                    setToPicked(null);
                    setToQuery(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleComputeAnyCityRoute();
                  }}
                  placeholder="Any city, town, street, park, or lat,lon…"
                  className="w-full bg-zinc-950 border border-zinc-700 rounded px-2 py-1 text-[10.5px] text-white placeholder:text-zinc-500"
                />
                {toMatches.length > 0 && !toPicked && (
                  <div className="max-h-32 overflow-y-auto watch-scroll rounded border border-zinc-700 bg-black divide-y divide-zinc-800">
                    {toMatches.map((pl) => (
                      <button
                        key={pl.id}
                        onClick={() => {
                          setToPicked(pl);
                          setToQuery(pl.name);
                          setToMatches([]);
                        }}
                        className="w-full text-left px-2 py-1 hover:bg-zinc-900"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[9.5px] font-bold text-white no-trunc">{pl.name}</span>
                          <span className="text-[7px] font-mono text-sky-400 shrink-0">{pl.source === 'NOMINATIM' || pl.source === 'PHOTON' ? 'OSM' : 'OFFLINE'}</span>
                        </div>
                        <div className="text-[8px] text-zinc-400 no-trunc">{pl.subtitle}</div>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {profileButtons(locProfile, setLocProfile)}
              {routeErr && <div className="text-[9px] text-rose-400 font-bold">{routeErr}</div>}
              <button
                disabled={routingBusy || isPreparing(p.routePreparation)}
                onClick={() => void handleComputeAnyCityRoute()}
                className="w-full py-1.5 rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-black font-extrabold flex items-center justify-center gap-1"
              >
                <span>{routingBusy || isPreparing(p.routePreparation) ? 'PREPARING ROAD ROUTE...' : 'DOWNLOAD & PREPARE ROUTE'}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>

              {p.route && p.route.pointCount >= 2 && (
                <button
                  onClick={() => {
                    const res = enqueueForwardRouteCorridor(
                      p.route!,
                      0,
                      Math.max(5, p.forwardLookaheadMiles * 1.60934),
                      `Fwd: ${p.route!.destLabel || 'Route'}`
                    );
                    setFwdQueueMsg(
                      res.queuedTiles > 0
                        ? `Queued ${res.queuedTiles} forward tile(s) ahead on route`
                        : 'Forward corridor already saved offline!'
                    );
                  }}
                  className="w-full py-1 rounded bg-cyan-600/25 hover:bg-cyan-600/40 border border-cyan-500/50 text-cyan-300 text-[9px] font-extrabold flex items-center justify-center gap-1"
                >
                  <CloudDownload className="w-3 h-3" />
                  <span>Predownload Roads Ahead (+{p.forwardLookaheadMiles} mi)</span>
                </button>
              )}
              {fwdQueueMsg && <div className="text-[8px] text-cyan-300 font-mono text-center">{fwdQueueMsg}</div>}
            </div>

            {p.route && (
              <div className="bg-zinc-900/60 border border-zinc-800 rounded-md p-2 space-y-1">
                <div className="flex justify-between text-[10px]">
                  <span className="font-bold text-fuchsia-300 tabular-nums">{fmtDist(p.route.totalDistanceKm, p.units)}</span>
                  <span className="text-emerald-400 font-mono text-[9px]">
                    {p.route.computeTimeMs}ms • {(p.route.ramUsedBytes / 1024).toFixed(1)}KB
                  </span>
                </div>
                <div className="text-[9px] text-zinc-400 tabular-nums">
                  {fmtDuration(p.route.totalDurationMin)} / {p.route.diagnostics?.elevationComplete === false ? 'Elevation unavailable' : `Ascent ${p.route.totalAscentM} m / descent ${p.route.totalDescentM} m`} / {p.route.evChargersCount === undefined ? 'EV locations not supplied' : `EV ${p.route.evChargersCount}`}
                </div>
                {p.route.diagnostics && (
                  <div className="flex flex-wrap items-center gap-1 text-[8.5px] font-mono">
                    <span
                      className={`px-1 py-0.2 rounded font-bold ${
                        p.route.diagnostics.roadFollowPct >= 95
                          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                          : p.route.diagnostics.roadFollowPct >= 50
                            ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                            : 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                      }`}
                    >
                      {p.route.diagnostics.sourceLabel}
                    </span>
                    <span className="text-zinc-500">
                      {p.route.diagnostics.statesExpanded} search states (0 = server not reported)
                      {p.route.diagnostics.offRoadConnectorKm > 0.2
                        ? ` • ${p.route.diagnostics.offRoadConnectorKm}km off-road`
                        : ''}
                    </span>
                  </div>
                )}
                {p.route.diagnostics?.prepared && <p className="text-[9px] text-emerald-300">Saved offline: itinerary or preview / {p.route.diagnostics.prepared.mode === 'CORRIDOR' ? `${p.route.diagnostics.prepared.roadTiles} corridor road tiles` : 'itinerary only, not arbitrary detours'}</p>}
                {p.route.diagnostics?.warnings?.map(warning => <p key={warning} className="text-[9px] leading-relaxed text-amber-300">{warning}</p>)}
                {!!p.route.diagnostics?.unrecordedNames && <p className="text-[9px] text-amber-300">{p.route.diagnostics.unrecordedNames} segments have no name/ref. Local OSM packs show the OSM way ID; OSRM supplies only a segment number, not a way ID.</p>}
                {p.route.crossedRegions.length > 0 && <div className="text-[9px] text-amber-300/90">Regions: {p.route.crossedRegions.join(' → ')}</div>}
                {topDownSvg && (
                  <div className="space-y-1">
                    <svg viewBox="0 0 160 64" className="w-full h-14 bg-black rounded border border-zinc-800" aria-label="Top-down route overview">
                      <text x="6" y="10" fill="#71717a" fontSize="6.5" fontWeight="700">TOP-DOWN OVERVIEW (N↑)</text>
                      <path d={topDownSvg.path} fill="none" stroke="#e11d9a" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                      <circle cx={topDownSvg.sx} cy={topDownSvg.sy} r="3" fill="#22c55e" stroke="#fff" strokeWidth="0.9" />
                      <circle cx={topDownSvg.ex} cy={topDownSvg.ey} r="3" fill="#f59e0b" stroke="#fff" strokeWidth="0.9" />
                    </svg>
                    {p.onShowTopDownOverview && (
                      <button
                        onClick={p.onShowTopDownOverview}
                        className="w-full py-1 rounded bg-sky-600/25 hover:bg-sky-600/40 border border-sky-500/50 text-sky-300 text-[9px] font-extrabold"
                      >
                        OPEN FULL-SCREEN TOP-DOWN OVERVIEW
                      </button>
                    )}
                  </div>
                )}
                {elevationPath && (
                  <svg viewBox="0 0 160 36" className="w-full h-8 bg-black rounded border border-zinc-800">
                    <path d={`${elevationPath} L160,36 L0,36 Z`} fill="rgba(16,185,129,0.18)" />
                    <path d={elevationPath} fill="none" stroke="#10b981" strokeWidth="1.5" />
                  </svg>
                )}
              </div>
            )}

            {/* 12 Coast-to-Coast, Canada, Mexico & Territory Routes */}
            <div className="space-y-1">
              <div className="text-[9px] uppercase tracking-wider text-zinc-400 font-bold">
                Coast-to-Coast, Canada, Mexico &amp; Territories
              </div>
              {CONTINENTAL_PRESETS.map((pr) => (
                <button
                  key={pr.id}
                  onClick={() => {
                    const fNode = ADVOSM_NODES.find((n) => n.id === pr.fromId);
                    const tNode = ADVOSM_NODES.find((n) => n.id === pr.toId);
                    setFromPicked(null); setToPicked(null);
                    if (fNode) setFromQuery(`${fNode.name}, ${fNode.state}`);
                    if (tNode) setToQuery(`${tNode.name}, ${tNode.state}`);
                    p.onSelectRoute(pr.fromId, pr.toId, pr.profile, p.objective, p.avoid);
                  }}
                  className="w-full text-left px-2 py-1.5 rounded-md bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 flex items-center justify-between gap-1"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-bold text-sky-300 text-[10px] no-trunc">{pr.label}</span>
                    <span className="block text-[8.5px] text-zinc-500 no-trunc">{pr.sub}</span>
                  </span>
                  <ArrowRight className="w-3 h-3 text-zinc-500 shrink-0" />
                </button>
              ))}
            </div>
          </>
        )}

        {tab === 'STOPS' && (
          <div className="space-y-2">
            {/* Vehicle & Starting Gas / Battery Config */}
            <div className="p-2 rounded-md bg-zinc-900/80 border border-zinc-800 space-y-1.5">
              <div className="text-[9.5px] font-extrabold text-amber-300 flex items-center gap-1">
                <Fuel className="w-3.5 h-3.5" />
                <span>CAR, STARTING GAS &amp; REST INTERVAL</span>
              </div>
              <select
                value={p.vehicle.id}
                onChange={(e) => {
                  const found = VEHICLE_PRESETS.find((v) => v.id === e.target.value);
                  if (found) p.onChangeVehicle({ ...found, startPct: p.vehicle.startPct, restIntervalMin: p.vehicle.restIntervalMin });
                }}
                className="w-full bg-zinc-950 border border-zinc-700 rounded px-1.5 py-1 text-white text-[10px]"
              >
                {VEHICLE_PRESETS.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name} ({v.capacity} {v.powertrain === 'EV' ? 'kWh' : 'gal'})
                  </option>
                ))}
              </select>

              <div className="grid grid-cols-2 gap-1.5 text-[9.5px]">
                <label className="block">
                  <span className="text-zinc-400">
                    Start {p.vehicle.powertrain === 'EV' ? 'Charge' : 'Gas'}: <b className="text-white">{p.vehicle.startPct}%</b>
                  </span>
                  <input
                    type="range"
                    min={10}
                    max={100}
                    step={5}
                    value={p.vehicle.startPct}
                    onChange={(e) => p.onChangeVehicle({ ...p.vehicle, startPct: Number(e.target.value) })}
                    className="w-full accent-amber-400"
                  />
                </label>
                <label className="block">
                  <span className="text-zinc-400">
                    Rest Every: <b className="text-white">{Math.round(p.vehicle.restIntervalMin / 60 * 10) / 10}h</b>
                  </span>
                  <input
                    type="range"
                    min={60}
                    max={270}
                    step={30}
                    value={p.vehicle.restIntervalMin}
                    onChange={(e) => p.onChangeVehicle({ ...p.vehicle, restIntervalMin: Number(e.target.value) })}
                    className="w-full accent-violet-400"
                  />
                </label>
              </div>
            </div>

            {/* Planned Fuel / EV & Rest Stops */}
            <div className="text-[9px] uppercase tracking-wider text-zinc-400 font-bold">
              Planned Route Stops ({stops.length})
            </div>
            {stops.length === 0 ? (
              <div className="p-2 rounded bg-zinc-900/50 border border-zinc-800 text-[9.5px] text-zinc-400">
                No fuel/EV or rest stops needed along this route!
              </div>
            ) : (
              <div className="space-y-1">
                {stops.map((st) => (
                  <button
                    key={st.id}
                    onClick={() => {
                      p.onJumpToCoord(st.lat, st.lon, 0.4);
                      p.onClose();
                    }}
                    className="w-full text-left p-1.5 rounded-md bg-zinc-900/80 border border-zinc-800 flex items-center gap-1.5"
                  >
                    <div
                      className={`w-6 h-6 rounded flex items-center justify-center shrink-0 ${
                        st.kind === 'EV_CHARGE'
                          ? 'bg-sky-600 text-white'
                          : st.kind === 'FUEL'
                            ? 'bg-orange-600 text-white'
                            : 'bg-violet-600 text-white'
                      }`}
                    >
                      {st.kind === 'EV_CHARGE' ? <Zap className="w-3.5 h-3.5" /> : st.kind === 'FUEL' ? <Fuel className="w-3.5 h-3.5" /> : <Coffee className="w-3.5 h-3.5" />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="font-bold text-white text-[10px] no-trunc">
                        {st.label} — {st.nearPlace}
                      </div>
                      <div className="text-[8.5px] text-zinc-400 no-trunc">
                        {st.highwayName} • @ {fmtDist(st.cumDistKm, p.units)} ({fmtDuration(st.etaMin)}) • {st.remainPctOnArrival}% left
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'LIVE' && (
          <div className="space-y-2">
            {/* Cruise Support Peak & Valley Settings */}
            <div className="p-2 rounded-md bg-zinc-900/80 border border-emerald-500/40 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[9.5px] font-extrabold text-emerald-300">CRUISE SUPPORT (PEAK / VALLEY)</span>
                <button
                  onClick={p.onToggleCruiseEnabled}
                  className={`px-2 py-0.5 rounded text-[9px] font-extrabold ${
                    p.cruiseEnabled ? 'bg-emerald-500 text-black' : 'bg-zinc-800 text-zinc-400'
                  }`}
                >
                  {p.cruiseEnabled ? 'ON' : 'OFF'}
                </button>
              </div>
              <div className="text-[8.5px] text-zinc-400">
                Alerts at crests to coast in neutral and at valleys to accelerate.
              </div>
              <div className="grid grid-cols-4 gap-1 text-[8.5px] font-bold">
                {(
                  [
                    ['TIME', 'Time'],
                    ['DISTANCE', 'Dist To'],
                    ['REMAINING', 'Left'],
                    ['ALL', 'All'],
                  ] as const
                ).map(([m, lbl]) => (
                  <button
                    key={m}
                    onClick={() => p.onChangeCruiseDisplayMode(m)}
                    className={`py-1 rounded border ${
                      p.cruiseDisplayMode === m ? 'bg-emerald-500 text-black border-emerald-300' : 'bg-zinc-950 text-zinc-400 border-zinc-800'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            {/* Live weather and modeled route exposure */}
            <div className="p-2 rounded-md bg-zinc-900/80 border border-cyan-500/40 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[9.5px] font-extrabold text-cyan-300 flex items-center gap-1">
                  <CloudRain className="w-3.5 h-3.5" /> WEATHER &amp; ROAD CONDITIONS
                </span>
                <div className="flex items-center gap-1">
                  <button
                    onClick={p.onToggleWeather}
                    className={`px-1.5 py-0.5 rounded text-[8.5px] font-extrabold border ${
                      p.weatherOn ? 'bg-cyan-500 text-black border-cyan-300' : 'bg-zinc-950 text-zinc-400 border-zinc-700'
                    }`}
                  >
                    Map: {p.weatherOn ? 'ON' : 'OFF'}
                  </button>
                  <button
                    disabled={p.weatherBusy}
                    onClick={() => void p.onRefreshWeather()}
                    className="px-1.5 py-0.5 rounded bg-sky-600 text-white text-[8.5px] font-bold flex items-center gap-0.5"
                  >
                    <RefreshCw className={`w-2.5 h-2.5 ${p.weatherBusy ? 'animate-spin' : ''}`} />
                    <span>Sync</span>
                  </button>
                </div>
              </div>

              <RouteWeatherReadout profile={p.weatherProfile} busy={p.weatherBusy} showVehicle />
            </div>

            {p.onOpenAlerts && (
              <button
                onClick={() => p.onOpenAlerts?.()}
                className="w-full py-1.5 px-2 rounded-md bg-fuchsia-950/50 hover:bg-fuchsia-900/50 border border-fuchsia-600/60 text-fuchsia-200 text-[9.5px] font-extrabold flex items-center justify-between"
              >
                <span className="flex items-center gap-1">
                  <ShieldAlert className="w-3.5 h-3.5 text-fuchsia-400" />
                  <span>Report Speed Trap / Police / Hazard</span>
                </span>
                <span className="font-mono text-[8.5px] text-fuchsia-300">{p.alertsCount ?? 0} active →</span>
              </button>
            )}

            {/* Satellite + Free Live Traffic */}
            <div className="p-2 rounded-md bg-zinc-900/80 border border-sky-500/40 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[9.5px] font-extrabold text-sky-300 flex items-center gap-1">
                  <Radio className="w-3.5 h-3.5" /> SATELLITE &amp; FREE LIVE TRAFFIC
                </span>
                <button
                  disabled={feedBusy}
                  onClick={async () => {
                    setFeedBusy(true);
                    await p.onRefreshLiveFeeds();
                    setFeedBusy(false);
                  }}
                  className="px-1.5 py-0.5 rounded bg-sky-600 text-white text-[8.5px] font-bold flex items-center gap-0.5"
                >
                  <RefreshCw className={`w-2.5 h-2.5 ${feedBusy ? 'animate-spin' : ''}`} />
                  <span>Sync</span>
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1 text-[9.5px] font-bold">
                <button
                  onClick={p.onToggleSatellite}
                  className={`py-1.5 rounded border flex items-center justify-center gap-1 ${
                    p.satelliteOn ? 'bg-sky-500/25 border-sky-400 text-sky-200' : 'bg-zinc-950 border-zinc-800 text-zinc-400'
                  }`}
                >
                  <Satellite className="w-3 h-3" /> Satellite: {p.satelliteOn ? 'ON' : 'OFF'}
                </button>
                <button
                  onClick={p.onToggleTraffic}
                  className={`py-1.5 rounded border flex items-center justify-center gap-1 ${
                    p.trafficOn ? 'bg-amber-500/25 border-amber-400 text-amber-200' : 'bg-zinc-950 border-zinc-800 text-zinc-400'
                  }`}
                >
                  <AlertTriangle className="w-3 h-3" /> Traffic: {p.trafficOn ? 'ON' : 'OFF'}
                </button>
              </div>
              <div className="text-[8.5px] font-mono text-zinc-400 no-trunc">{p.trafficStatusMsg}</div>
              {p.trafficIncidents.slice(0, 6).map((inc) => (
                <button
                  key={inc.id}
                  onClick={() => {
                    p.onJumpToCoord(inc.lat, inc.lon, 0.25);
                    p.onClose();
                  }}
                  className="w-full text-left p-1 rounded bg-zinc-950 border border-zinc-800 text-[8.5px] flex items-start gap-1"
                >
                  <span className={`px-1 rounded font-extrabold shrink-0 ${inc.severity === 'HIGH' ? 'bg-red-600 text-white' : 'bg-amber-500 text-black'}`}>
                    {inc.source}
                  </span>
                  <span className="no-trunc text-zinc-200">{inc.title}</span>
                </button>
              ))}
            </div>

            {/* On-Road Camera + Public DOT Traffic Cams */}
            <div className="p-2 rounded-md bg-zinc-900/80 border border-zinc-800 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[9.5px] font-extrabold text-cyan-300 flex items-center gap-1">
                  <Camera className="w-3.5 h-3.5" /> ON-ROAD &amp; DOT CAMERAS
                </span>
                <button
                  onClick={toggleDashcam}
                  className={`px-2 py-0.5 rounded text-[8.5px] font-extrabold flex items-center gap-1 ${
                    dashcamActive ? 'bg-rose-600 text-white' : 'bg-cyan-500 text-black'
                  }`}
                >
                  <Video className="w-2.5 h-2.5" />
                  <span>{dashcamActive ? 'Stop Cam' : 'Device Cam'}</span>
                </button>
              </div>
              {dashcamErr && <div className="text-[8.5px] text-rose-400">{dashcamErr}</div>}
              {dashcamActive && (
                <video ref={videoRef} autoPlay playsInline muted className="w-full h-28 rounded bg-black object-cover border border-cyan-500/40" />
              )}
              {selectedCam && (
                <div className="p-1 rounded bg-black border border-zinc-700 space-y-1">
                  <div className="flex justify-between text-[8.5px]">
                    <span className="font-bold text-cyan-200 no-trunc">{selectedCam.name}</span>
                    <button onClick={() => setSelectedCam(null)} className="text-zinc-400">Close</button>
                  </div>
                  <img src={selectedCam.imageUrl} alt={selectedCam.name} className="w-full h-28 object-cover rounded" />
                  <div className="text-[8px] font-mono text-zinc-500">{selectedCam.place} • {selectedCam.updatedAt}</div>
                </div>
              )}
              <div className="space-y-1">
                {sortedCameras.length === 0 ? (
                  <div className="text-[8.5px] text-zinc-500">Tap Sync above to fetch live public Caltrans D4/D7 highway cameras.</div>
                ) : (
                  sortedCameras.map(({ c, d }) => (
                    <button
                      key={c.id}
                      onClick={() => setSelectedCam(c)}
                      className="w-full text-left p-1 rounded bg-zinc-950 border border-zinc-800 flex justify-between gap-1 text-[8.5px]"
                    >
                      <span className="no-trunc text-zinc-200">{c.name}</span>
                      <span className="shrink-0 font-mono text-cyan-400">{fmtDist(d, p.units)}</span>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {tab === 'FIND' && (
          <>
            <div className="relative">
              <Search className="w-3 h-3 text-zinc-400 absolute left-2 top-2" />
              <input
                value={query}
                onChange={(e) => { ++findRequestRef.current; setQuery(e.target.value); }}
                onKeyDown={e => { if (e.key === 'Enter') void findPlaces(); }}
                placeholder="ANY city, address, peak, park, or lat,lon…"
                className="w-full bg-zinc-900 border border-zinc-700 rounded-md pl-6 pr-2 py-1 text-[11px] text-white placeholder:text-zinc-500"
              />
            </div>
            <button disabled={findSearching || query.trim().length < 2} onClick={() => void findPlaces()} className="min-h-9 w-full rounded border border-sky-700 bg-sky-950 text-[10px] font-bold text-sky-200 disabled:opacity-40">Search online places</button>
            <div className="flex gap-1 overflow-x-auto watch-scroll pb-0.5">
              {CATS.map((c) => (
                <button
                  key={c.key}
                  onClick={() => setCat(c.key)}
                  className={`shrink-0 px-1.5 py-0.5 rounded-full text-[9px] font-bold border ${cat === c.key ? 'bg-amber-400 text-black border-amber-300' : 'bg-zinc-900 text-zinc-300 border-zinc-700'}`}
                >
                  {c.label}
                </button>
              ))}
            </div>
            {profileButtons(goProfile, setGoProfile)}
            <div className="text-[8.5px] uppercase tracking-wider text-zinc-500 font-bold flex items-center justify-between">
              <span>{query.trim().length >= 2 ? 'Global + Offline Results' : 'Nearby'}</span>
              {findSearching && <span className="text-sky-400">Searching OSM…</span>}
            </div>
            <div className="space-y-1">
              {findOnline.map((pl) => {
                const poi: PoiRecord = {
                  id: pl.id,
                  kind: 'city',
                  name: pl.name,
                  sub: pl.subtitle,
                  lat: pl.lat,
                  lon: pl.lon,
                  my: 0,
                  priority: 1,
                  minSpan: 1,
                };
                const d = haversineKm(p.userLat, p.userLon, pl.lat, pl.lon);
                const b = Math.round(initialBearingDeg(p.userLat, p.userLon, pl.lat, pl.lon));
                const box: [number, number, number, number] = pl.bbox &&
                  Math.abs(pl.bbox[2] - pl.bbox[0]) < 0.35 &&
                  Math.abs(pl.bbox[3] - pl.bbox[1]) < 0.35
                  ? pl.bbox
                  : [pl.lon - 0.055, pl.lat - 0.045, pl.lon + 0.055, pl.lat + 0.045];
                return (
                  <div key={`geo-${pl.id}`} className="p-1.5 rounded-md bg-zinc-900/90 border border-sky-800/50 space-y-1">
                    <button
                      onClick={() => {
                        p.onJumpToCoord(pl.lat, pl.lon, 0.25);
                        p.onClose();
                      }}
                      className="w-full text-left flex items-center gap-1.5"
                    >
                      <span className="shrink-0 px-1 rounded text-[7px] font-extrabold uppercase bg-sky-600 text-white">
                        {pl.source === 'NOMINATIM' || pl.source === 'PHOTON' ? 'OSM' : pl.source === 'COORDS' ? 'GPS' : 'SAVED'}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block font-bold text-white no-trunc">{pl.name}</span>
                        <span className="block text-[8.5px] text-zinc-400 no-trunc">{pl.subtitle}</span>
                      </span>
                      <span className="shrink-0 text-right text-[8.5px] font-mono text-amber-300 tabular-nums">
                        {fmtDist(d, p.units)}
                        <br />
                        {cardinal(b)}
                      </span>
                    </button>
                    <div className="grid grid-cols-3 gap-1">
                      <button
                        onClick={() => {
                          p.onNavigateToPoi(poi, 'DIRECT', goProfile);
                          p.onClose();
                        }}
                        className="py-0.5 rounded bg-sky-700 hover:bg-sky-600 text-white text-[9px] font-extrabold"
                      >
                        GO TO
                      </button>
                      <button
                        onClick={() => {
                          p.onNavigateToPoi(poi, 'ROAD', goProfile);
                          p.onClose();
                        }}
                        className="py-0.5 rounded bg-fuchsia-700 hover:bg-fuchsia-600 text-white text-[9px] font-extrabold"
                      >
                        ROUTE
                      </button>
                      <button
                        onClick={() => enqueueBBox(`city-${pl.id}`, pl.name, box)}
                        className="py-0.5 rounded bg-cyan-700 hover:bg-cyan-600 text-white text-[9px] font-extrabold"
                      >
                        GET MAP
                      </button>
                    </div>
                  </div>
                );
              })}
              {results.map((poi) => {
                const d = haversineKm(p.userLat, p.userLon, poi.lat, poi.lon);
                const b = Math.round(initialBearingDeg(p.userLat, p.userLon, poi.lat, poi.lon));
                return (
                  <div key={poi.id} className="p-1.5 rounded-md bg-zinc-900/80 border border-zinc-800 space-y-1">
                    <button
                      onClick={() => {
                        p.onJumpToCoord(poi.lat, poi.lon, poi.kind === 'city' || poi.kind === 'capital' ? 0.6 : 0.25);
                        p.onClose();
                      }}
                      className="w-full text-left flex items-center gap-1.5"
                    >
                      <span className={`shrink-0 px-1 rounded text-[7.5px] font-extrabold uppercase ${KIND_COLOR[poi.kind]}`}>{poi.kind}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block font-bold text-white no-trunc">{poi.name}</span>
                        <span className="block text-[8.5px] text-zinc-400 no-trunc">{poi.sub}</span>
                      </span>
                      <span className="shrink-0 text-right text-[8.5px] font-mono text-amber-300 tabular-nums">
                        {fmtDist(d, p.units)}
                        <br />
                        {cardinal(b)}
                      </span>
                    </button>
                    <div className="grid grid-cols-2 gap-1">
                      <button
                        onClick={() => {
                          p.onNavigateToPoi(poi, 'DIRECT', goProfile);
                          p.onClose();
                        }}
                        className="py-0.5 rounded bg-sky-700 hover:bg-sky-600 text-white text-[9px] font-extrabold"
                      >
                        GO TO
                      </button>
                      <button
                        onClick={() => {
                          p.onNavigateToPoi(poi, 'ROAD', goProfile);
                          p.onClose();
                        }}
                        className="py-0.5 rounded bg-fuchsia-700 hover:bg-fuchsia-600 text-white text-[9px] font-extrabold"
                      >
                        ROUTE
                      </button>
                    </div>
                  </div>
                );
              })}
              {results.length === 0 && <div className="text-center text-zinc-500 py-3">No offline matches</div>}
            </div>
          </>
        )}

        {tab === 'DEMO' && (
          <div className="space-y-2" data-demo-controls>
            <div className="p-2 rounded-md bg-zinc-900/90 border border-fuchsia-500/40 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[9.5px] font-extrabold text-fuchsia-300 uppercase">Route Simulator</span>
                <span className="text-[8.5px] font-mono text-emerald-400">{p.simActive ? (p.simPaused ? 'PAUSED — view held' : 'ACTIVE') : 'STANDBY'}</span>
              </div>
              <div className="grid grid-cols-3 gap-1">
                <button
                  onClick={() => p.onToggleSim?.()}
                  className={`py-1.5 rounded font-extrabold text-[9.5px] ${p.simActive && !p.simPaused ? 'bg-amber-500 text-black' : 'bg-emerald-500 text-black'}`}
                >
                  {p.simActive ? (p.simPaused ? '▶ RESUME' : '⏸ PAUSE') : '▶ SIMULATE'}
                </button>
                <button
                  onClick={() => p.onStopSim?.()}
                  disabled={!p.simActive}
                  className="py-1.5 rounded font-extrabold text-[9.5px] bg-zinc-800 text-zinc-300 disabled:opacity-40"
                >
                  ■ STOP
                </button>
                <button
                  onClick={() => {
                    p.onTriggerWrongTurn?.();
                    p.onClose();
                  }}
                  className="py-1.5 rounded bg-rose-600 hover:bg-rose-500 text-white font-extrabold text-[9px]"
                >
                  ↪ OFF-ROUTE
                </button>
              </div>
              <button type="button" aria-label="Rewind demo 15 seconds" disabled={!p.simActive} onClick={() => p.onRewindSim?.()} className="w-full rounded border border-zinc-700 bg-zinc-900 py-1.5 text-[9px] font-extrabold text-white disabled:opacity-40">↶ REWIND 15s</button>
              <div className="grid grid-cols-4 gap-1 text-[9px] font-bold">
                {[1, 2, 3, 8].map((spd) => (
                  <button
                    key={spd}
                    aria-pressed={(p.simSpeedMult ?? 1) === spd}
                    onClick={() => p.onChangeSimSpeed?.(spd)}
                    className={`py-1 rounded border ${
                      (p.simSpeedMult ?? 1) === spd ? 'bg-sky-500 text-black border-sky-300' : 'bg-zinc-950 text-zinc-400 border-zinc-800'
                    }`}
                  >
                    {spd}×
                  </button>
                ))}
              </div>
              {p.route && (
                <div>
                  <div className="flex justify-between text-[8.5px] text-zinc-400 mb-0.5 tabular-nums">
                    <span>Position</span>
                    <span data-demo-odometer={(p.simProgressFrac ?? 0).toFixed(6)}>{((p.simProgressFrac ?? 0) * 100).toFixed(1)}%</span>
                  </div>
                  <input
                    type="range"
                    aria-label="Demo progress"
                    min={0}
                    max={100}
                    value={Math.round((p.simProgressFrac ?? 0) * 100)}
                    onChange={(e) => p.onScrubSim?.(Number(e.target.value) / 100)}
                    className="w-full accent-fuchsia-500"
                  />
                </div>
              )}
            </div>
            {p.nearbyPanel && <NearbySearchPanel {...p.nearbyPanel} />}
            <div className="text-[9px] uppercase tracking-wider text-zinc-400 font-bold">Demo Routes</div>
            <div className="space-y-1">
              {BUILTIN_DEMO_SCENARIOS.map((sc) => (
                <button
                  key={sc.id}
                  onClick={() => {
                    p.onLaunchDemoScenario?.(sc);
                    p.onClose();
                  }}
                  className="w-full text-left p-1.5 rounded-md bg-zinc-900 hover:bg-zinc-800 border border-zinc-700/80 space-y-0.5"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-extrabold text-amber-300 text-[10px] no-trunc">▶ {sc.title}</span>
                    <span className="px-1 rounded bg-fuchsia-500/20 text-fuchsia-300 text-[8px] font-bold shrink-0">3D+JCV</span>
                  </div>
                  <div className="text-[8.5px] text-zinc-400 leading-snug">{sc.subtitle}</div>
                </button>
              ))}
            </div>
          </div>
        )}

        {tab === 'TURNS' && (
          <div className="space-y-1">
            {!p.route ? (
              <div className="text-zinc-400 text-center py-4">No active route</div>
            ) : (
              <>
                {p.route.upAhead.length > 0 && (
                  <div className="bg-amber-950/40 border border-amber-600/40 rounded-md p-1.5">
                    <div className="text-[9px] font-bold text-amber-300 uppercase mb-1 flex items-center gap-1">
                      <AlertTriangle className="w-3 h-3" /> Up Ahead
                    </div>
                    {p.route.upAhead.slice(0, 4).map((al) => (
                      <button
                        key={al.id}
                        onClick={() => {
                          p.onJumpToCoord(al.lat, al.lon, 0.35);
                          p.onClose();
                        }}
                        className="w-full text-left flex justify-between text-[9px] bg-black/50 px-1.5 py-1 rounded mb-0.5"
                      >
                        <span className="no-trunc pr-1">{al.label}</span>
                        <span className="shrink-0 text-amber-400 font-mono">
                          {fmtDist(al.distanceKm, p.units)} {al.relativeDirection[0]}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
                {p.route.maneuvers.map((m) => (
                  <button
                    key={`${m.stepIndex}-${m.nodeName}`}
                    onClick={() => {
                      p.onJumpToCoord(m.lat, m.lon, 0.8);
                      p.onClose();
                    }}
                    className="w-full text-left p-1.5 rounded-md bg-zinc-900/70 border border-zinc-800"
                  >
                    <div className="font-bold text-white text-[10px] no-trunc">
                      {m.stepIndex + 1}. {m.instruction}
                    </div>
                    <div className="flex justify-between text-[8.5px] text-zinc-500 tabular-nums">
                      <span>@ {fmtDist(m.cumulativeDistanceKm, p.units)}</span>
                      <span>{m.warnings.join(' • ')}</span>
                    </div>
                  </button>
                ))}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
