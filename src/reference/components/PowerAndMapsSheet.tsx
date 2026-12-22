import { useRef as useHelpRef } from 'react';
import { useHelpCollapse } from './useHelpCollapse';
import { BatteryMedium as PowerGlyph, BookOpen as KeyGlyph, Download as GetGlyph, Map as MapGlyph, Type as TextGlyph } from 'lucide-react';
import { IconTabs } from './IconTabs';
import { isImageryInferenceEnabled, isRouteAlignEnabled, setImageryInferenceEnabled, setRouteAlignEnabled } from '../engine/imageryRouteAlign';
import { isCloudRepairEnabled, setCloudRepairEnabled } from '../engine/imageryCache';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getGeofabrikCatalog, getTigerCatalog, onTigerReady } from '../engine/tigerStreets';
import { VEHICLE_SILHOUETTES } from '../data/vehicleSilhouettes';
import { VehicleEnvelopeSetup } from './VehicleEnvelopeSetup';
import { WEATHER_MODE_OPTIONS, type ActiveWeatherVisual, type WeatherVisualMode } from '../engine/weatherRoadModel';
import type { MemoryBudgetProfile } from '../engine/memoryGovernor';
import {
  Activity,
  BatteryCharging,
  BookOpen,
  Box,
  CloudDownload,
  Cpu,
  FlaskConical,
  FolderOpen,
  Layers,
  Maximize2,
  ShieldAlert,
  ShieldCheck,
  Radio,
  Sliders,
  Sun,
  Trash2,
  TriangleAlert,
  Wifi,
  X,
} from 'lucide-react';
import { TERRAIN_DISPLAY_STEPS } from '../engine/terrainPreferences';
import { formatGasPrice, GAS_GRADES, type GasPriceSettings, type GasReferencePrice } from '../engine/gasPrices';
import type { MedianCrossoverRecord } from '../engine/medianCrossoverParser';
import { getAllAdvOsmSectors } from '../engine/advosmSectorEngine';
import { FONT_FAMILIES, FONT_SIZES, TypographyPrefs } from '../engine/theme';
import { CoverageMap } from './CoverageMap';
import { RegionDownloadPanel } from './RegionDownloadPanel';
import { OfflineMapDownloads } from './OfflineMapDownloads';
import { PRESET_OTA_LINKS } from '../engine/otaMapSync';
import { ADVOSM_SOURCES } from '../engine/sources';
import {
  AlertRelaySettings,
  ComputedRoute,
  ForwardPrefetchStatus,
  GpsStatus,
  JcvSettings,
  MapLayerKey,
  MapTheme,
  OfflineMapPack,
  OtaSyncState,
  PowerMode,
  RamBatteryTelemetry,
  TextScale,
  UiAppearance,
} from '../types/navigation';

interface PowerAndMapsSheetProps {
  telemetry: RamBatteryTelemetry;
  gpsBlackout: boolean;
  mapTheme: MapTheme;
  uiAppearance: UiAppearance;
  textScale: TextScale;
  fullScreenMap: boolean;
  jcvSettings: JcvSettings;
  showContours: boolean;
  showSurfaceWarnings: boolean;
  mapPacks: OfflineMapPack[];
  onChangePowerMode: (mode: PowerMode) => void;
  displayFpsCap: 60 | 30 | 15 | 5 | 1;
  onChangeDisplayFpsCap: (cap: 60 | 30 | 15 | 5 | 1) => void;
  onToggleGpsBlackout: () => void;
  onToggleSeries6RamMode: () => void;
  onPurgeTileCache: () => void;
  onChangeTheme: (theme: MapTheme) => void;
  onToggleUiAppearance: () => void;
  onToggleTextScale: () => void;
  onToggleFullScreenMap: () => void;
  onUpdateJcvSettings: (next: JcvSettings) => void;
  onToggleContours: () => void;
  onToggleSurfaceWarnings: () => void;
  onToggleMapPack: (id: string) => void;
  onImportFiles: (files: FileList) => Promise<void>;
  onClose: () => void;
  layers: Record<MapLayerKey, boolean>;
  onToggleLayer: (k: MapLayerKey) => void;
  units: 'metric' | 'imperial';
  onToggleUnits: () => void;
  voiceOn: boolean;
  onToggleVoice: () => void;
  autoZoom: boolean;
  onToggleAutoZoom: () => void;
  gpsStatus: GpsStatus;
  gpsError: string;
  gpsAccuracyM: number;
  gpsFixAgeSec: number | null;
  onRestartGps: () => void;
  otaState: OtaSyncState;
  onDownloadOtaUrl: (url: string, label?: string) => Promise<void>;
  onDownloadCurrentViewOta: () => Promise<void>;
  onToggleOtaAutoSync: (enabled: boolean, url: string) => void;
  onDeleteOtaSector: (id: string) => Promise<void>;
  onJumpToSector: (lat: number, lon: number, spanDeg?: number) => void;
  onOpenStatsLab: (tab: 'STATS' | 'LAB' | 'MODELS') => void;
  onOpenGuideTools: (tab: 'GUIDE' | 'ACTION' | 'TEST') => void;
  autoLoadStreets: boolean;
  onToggleAutoLoadStreets: () => void;
  autoSignage: boolean;
  onToggleAutoSignage: () => void;
  autoImagery: boolean;
  onToggleAutoImagery: () => void;
  lastAutoSaveAt: number | null;
  autoSaveState: 'idle' | 'saving' | 'saved' | 'error';
  signageBusy: boolean;
  signageMsg: string;
  signageCount: number;
  onDownloadSignageNow: () => void;
  onClearSignage: () => void;
  imageryCount: number;
  imageryBytes: number;
  prefetchBusy: string | null;
  onPrefetchSatellite: () => void;
  onPrefetchTopo: () => void;
  onPrefetchRegionPack: () => void;
  regionPackBusy: boolean;
  regionPackPlan: { tiles: number; estBytes: number; clamped: boolean; z: number } | null;
  /** real DEM tiles stored offline along the active route (coasting / crest data) */
  routeDem: { needed: number; cached: number; capped: boolean } | null;
  routeDemBusy: boolean;
  onPrefetchRouteDem: () => void;
  onClearTileCache: () => void;
  terrainRelief: number;
  onChangeTerrainRelief: (value: number) => void;
  topoSource: 'USGS_3DEP' | 'USGS_TOPO' | 'USGS_RELIEF' | 'OPENTOPOMAP';
  onChangeTopoSource: (t: 'USGS_3DEP' | 'USGS_TOPO' | 'USGS_RELIEF' | 'OPENTOPOMAP') => void;
  alertRelay: AlertRelaySettings;
  onPatchAlertRelay: (patch: Partial<AlertRelaySettings>) => void;
  alertsCount: number;
  alertSyncMsg: string;
  onOpenAlerts: () => void;
  policeLookaheadMiles: number;
  onChangePoliceLookaheadMiles: (mi: number) => void;
  incidentsAheadCount: number;
  policeCrashCount: number | null;
  policeScanBusy: boolean;
  onScanPoliceCrashes: () => void;
  forwardStatus?: ForwardPrefetchStatus;
  forwardLookaheadMiles: number;
  onChangeForwardLookaheadMiles: (mi: number) => void;
  navOrbitSec: number;
  onChangeNavOrbitSec: (sec: number) => void;
  fuzzyNavEnabled: boolean;
  fuzzyNavIntervalSec: number;
  onChangeFuzzyNavEnabled: (on: boolean) => void;
  onChangeFuzzyNavIntervalSec: (sec: number) => void;
  onPredownloadRouteNow?: () => void;
  activeRoute?: ComputedRoute | null;
  routeProgressKm?: number;
  initialTab?: 'POWER' | 'OTA' | 'MAPS' | 'LEGEND' | 'DISPLAY';
  typography: TypographyPrefs;
  onChangeTypography: (next: TypographyPrefs) => void;
  forceAod: boolean;
  onToggleForceAod: () => void;
  uiOpacity: number;
  onChangeUiOpacity: (value: number) => void;
  onSectorsChanged: () => void;
  hereLat: number;
  hereLon: number;
  medianCrossovers?: MedianCrossoverRecord[];
  medianScanBusy?: boolean;
  onScanMedianCrossovers?: () => void;
  /** Altimeter trend window (miles) and setter; persisted by the parent. */
  trendWindowMi?: number;
  onSetTrendWindowMi?: (mi: number) => void;
  gasSettings?: GasPriceSettings;
  onChangeGasSettings?: (next: GasPriceSettings) => void;
  gasReference?: GasReferencePrice | null;
  weatherVisualMode?: WeatherVisualMode;
  activeWeatherVisual?: ActiveWeatherVisual | null;
  onChangeWeatherVisualMode?: (mode: WeatherVisualMode) => void;
  selectedVehicleId?: string;
  onSelectVehicleId?: (id: string) => void;
  showF1Hud?: boolean;
  onToggleF1Hud?: () => void;
  memoryProfile?: MemoryBudgetProfile;
  onChangeMemoryProfile?: (profile: MemoryBudgetProfile) => void;
}

const LAYER_LABELS: Array<[MapLayerKey, string]> = [
  ['roads', 'Roads'],
  ['buildings', '3D Bldg'],
  ['pois', 'POIs'],
  ['water', 'Water'],
  ['parks', 'Parks'],
  ['states', 'States'],
  ['borders', 'Borders'],
  ['labels', 'Labels'],
  ['satellite', 'Satellite'],
  ['topo', 'Topo'],
  ['weather', 'Weather'],
  ['traffic', 'Hazards'],
  ['signage', 'Signs'],
];

const MAP_LOOKS: Array<[MapTheme, string]> = [
  ['NIGHT', 'Night'],
  ['DAY', 'Day'],
  ['SYGIC_VIBRANT', 'Sygic'],
  ['TOPO_ALPINE', 'Alpine'],
  ['HIGH_CONTRAST', 'Contrast'],
  ['NVG_RED', 'Red NVG'],
  ['AOD_PHOSPHOR', 'AOD'],
];

export const PowerAndMapsSheet: React.FC<PowerAndMapsSheetProps> = ({
  telemetry,
  gpsBlackout,
  mapTheme,
  uiAppearance,
  textScale,
  fullScreenMap,
  jcvSettings,
  showContours,
  showSurfaceWarnings,
  mapPacks,
  onChangePowerMode,
  displayFpsCap,
  onChangeDisplayFpsCap,
  onToggleGpsBlackout,
  onToggleSeries6RamMode,
  onPurgeTileCache,
  onChangeTheme,
  onToggleUiAppearance,
  onToggleTextScale,
  onToggleFullScreenMap,
  onUpdateJcvSettings,
  onToggleContours,
  onToggleSurfaceWarnings,
  onToggleMapPack,
  onImportFiles,
  onClose,
  layers,
  onToggleLayer,
  units,
  onToggleUnits,
  voiceOn,
  onToggleVoice,
  autoZoom,
  onToggleAutoZoom,
  gpsStatus,
  gpsError,
  gpsAccuracyM,
  gpsFixAgeSec,
  onRestartGps,
  otaState,
  onDownloadOtaUrl,
  onDownloadCurrentViewOta,
  onToggleOtaAutoSync,
  onDeleteOtaSector,
  onJumpToSector,
  onOpenStatsLab,
  onOpenGuideTools,
  autoLoadStreets,
  onToggleAutoLoadStreets,
  autoSignage,
  onToggleAutoSignage,
  autoImagery,
  onToggleAutoImagery,
  lastAutoSaveAt,
  autoSaveState,
  signageBusy,
  signageMsg,
  signageCount,
  onDownloadSignageNow,
  onClearSignage,
  imageryCount,
  imageryBytes,
  prefetchBusy,
  onPrefetchSatellite,
  onPrefetchTopo,
  onPrefetchRegionPack,
  regionPackBusy,
  regionPackPlan,
  routeDem,
  routeDemBusy,
  onPrefetchRouteDem,
  onClearTileCache,
  terrainRelief, onChangeTerrainRelief,
  topoSource,
  onChangeTopoSource,
  alertRelay,
  onPatchAlertRelay,
  alertsCount,
  alertSyncMsg,
  onOpenAlerts,
  policeLookaheadMiles,
  onChangePoliceLookaheadMiles,
  incidentsAheadCount,
  policeCrashCount,
  policeScanBusy,
  onScanPoliceCrashes,
  forwardStatus,
  forwardLookaheadMiles,
  onChangeForwardLookaheadMiles,
  navOrbitSec,
  onChangeNavOrbitSec,
  fuzzyNavEnabled,
  fuzzyNavIntervalSec,
  onChangeFuzzyNavEnabled,
  onChangeFuzzyNavIntervalSec,
  onPredownloadRouteNow,
  activeRoute = null,
  routeProgressKm = 0,
  initialTab = 'MAPS',
  typography,
  onChangeTypography,
  forceAod,
  onToggleForceAod,
  uiOpacity,
  onChangeUiOpacity,
  onSectorsChanged,
  hereLat,
  hereLon,
  medianCrossovers = [],
  medianScanBusy = false,
  onScanMedianCrossovers,
  trendWindowMi = 2,
  onSetTrendWindowMi,
  gasSettings,
  onChangeGasSettings,
  gasReference,
  weatherVisualMode = 'AUTO',
  activeWeatherVisual = null,
  onChangeWeatherVisualMode,
  selectedVehicleId = 'porsche-911-992',
  onSelectVehicleId,
  showF1Hud = true,
  onToggleF1Hud,
  memoryProfile = 'ULTRA_128M',
  onChangeMemoryProfile,
}) => {
  const [cloudRepairOn, setCloudRepairOn] = useState<boolean>(() => isCloudRepairEnabled());
  const [routeAlignOn, setRouteAlignOn] = useState<boolean>(() => isRouteAlignEnabled());
  const [imageryInferenceOn, setImageryInferenceOn] = useState<boolean>(() => isImageryInferenceEnabled());
  const [tab, setTab] = useState<'POWER' | 'OTA' | 'MAPS' | 'LEGEND' | 'DISPLAY'>(initialTab);
  const helpRef = useHelpRef<HTMLDivElement>(null);
  const helpClick = useHelpCollapse(helpRef);
  const [urlInput, setUrlInput] = useState<string>(otaState.configuredUrl);
  const [importBusy, setImportBusy] = useState(false);
  const [metroFilter, setMetroFilter] = useState('');
  const [vehicleFilter, setVehicleFilter] = useState('');
  const [catalogTick, setCatalogTick] = useState(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const sectors = getAllAdvOsmSectors();
  useEffect(() => onTigerReady(() => setCatalogTick((t) => t + 1)), []);
  const tigerCounties = useMemo(() => { void catalogTick; return getTigerCatalog().filter(c => c.installed === true); }, [catalogTick]);
  const geofabrikRegions = useMemo(() => { void catalogTick; return getGeofabrikCatalog().filter(c => c.installed === true); }, [catalogTick]);
  const filteredMetros = useMemo(() => {
    const q = metroFilter.trim().toLowerCase();
    const list = q ? tigerCounties.filter((c) => c.metro.toLowerCase().includes(q) || c.county.toLowerCase().includes(q)) : tigerCounties;
    return list.slice(0, 60);
  }, [tigerCounties, metroFilter]);
  const filteredVehicles = useMemo(() => {
    const q = vehicleFilter.trim().toLowerCase();
    return q ? VEHICLE_SILHOUETTES.filter((v) => v.name.toLowerCase().includes(q) || v.make.toLowerCase().includes(q) || v.body.toLowerCase().includes(q)) : VEHICLE_SILHOUETTES;
  }, [vehicleFilter]);

  const isLight = uiAppearance === 'LIGHT';
  const shell = isLight ? 'bg-slate-50 text-slate-900' : 'bg-zinc-950 text-zinc-100';
  const hdrBg = isLight ? 'bg-white border-slate-200' : 'bg-zinc-950 border-zinc-800';
  const card = isLight
    ? 'bg-white border-slate-200 text-slate-900'
    : 'bg-zinc-900/80 border-zinc-800 text-zinc-100';
  const muted = isLight ? 'text-slate-500' : 'text-zinc-400';

  const handleFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || e.target.files.length === 0) return;
    setImportBusy(true);
    try {
      await onImportFiles(e.target.files);
    } finally {
      setImportBusy(false);
      e.target.value = '';
    }
  };

  const ramPct = Math.min(
    100,
    Math.round((telemetry.typedArrayBytes / telemetry.ramBudgetBytes) * 1000) / 10
  );

  return (
    <div className={`absolute inset-0 z-30 watch-sheet flex flex-col text-[11px] leading-snug ${shell}`}>
      {/* Header */}
      <div className={`flex items-center justify-between px-4 pt-2.5 pb-1.5 border-b shrink-0 ${hdrBg}`}>
        <div className="flex items-center gap-1 font-extrabold text-lime-500">
          <BatteryCharging className="w-4 h-4" />
          <span>MAPS &amp; MENU</span>
        </div>
        <button
          onClick={onClose}
          aria-label="Close"
          className={`w-6 h-6 rounded-full flex items-center justify-center ${
            isLight ? 'bg-slate-200 text-slate-800' : 'bg-zinc-800 text-zinc-200'
          }`}
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Quick Watch Navigation Hubs */}
      <div className={`grid grid-cols-6 gap-0.5 px-1 py-0.5 border-b shrink-0 text-[7px] font-bold ${hdrBg}`}>
        <button
          onClick={() => onOpenStatsLab('STATS')}
          className={`h-9 min-w-0 rounded flex flex-col items-center justify-center gap-0.5 leading-none ${
            isLight ? 'bg-sky-100 text-sky-800' : 'bg-sky-950/70 text-sky-300'
          }`}
        >
          <Activity className="w-4 h-4" /> Stats
        </button>
        <button
          onClick={() => onOpenStatsLab('LAB')}
          className={`h-9 min-w-0 rounded flex flex-col items-center justify-center gap-0.5 leading-none ${
            isLight ? 'bg-fuchsia-100 text-fuchsia-800' : 'bg-fuchsia-950/70 text-fuchsia-300'
          }`}
        >
          <FlaskConical className="w-4 h-4" /> Lab
        </button>
        <button
          onClick={() => onOpenStatsLab('MODELS')}
          className={`h-9 min-w-0 rounded flex flex-col items-center justify-center gap-0.5 leading-none ${
            isLight ? 'bg-amber-100 text-amber-800' : 'bg-amber-950/70 text-amber-300'
          }`}
        >
          <Box className="w-4 h-4" /> 3D
        </button>
        <button
          onClick={() => onOpenGuideTools('GUIDE')}
          className={`h-9 min-w-0 rounded flex flex-col items-center justify-center gap-0.5 leading-none ${
            isLight ? 'bg-slate-200 text-slate-800' : 'bg-zinc-900 text-zinc-200'
          }`}
        >
          <BookOpen className="w-4 h-4" /> Guide
        </button>
        <button
          onClick={() => onOpenGuideTools('ACTION')}
          className={`h-9 min-w-0 rounded flex flex-col items-center justify-center gap-0.5 leading-none ${
            isLight ? 'bg-orange-100 text-orange-800' : 'bg-orange-950/70 text-orange-300'
          }`}
        >
          <Sliders className="w-4 h-4" /> Action
        </button>
        <button
          onClick={() => onOpenGuideTools('TEST')}
          className={`h-9 min-w-0 rounded flex flex-col items-center justify-center gap-0.5 leading-none ${
            isLight ? 'bg-emerald-100 text-emerald-800' : 'bg-emerald-950/70 text-emerald-300'
          }`}
        >
          <ShieldCheck className="w-4 h-4" /> Test
        </button>
      </div>

      {/* Sub-Tabs */}
      <IconTabs
        active={tab}
        onChange={setTab}
        className={hdrBg}
        accent="bg-lime-500 text-black"
        idle={isLight ? 'bg-slate-100 text-slate-600' : 'bg-zinc-900 text-zinc-400'}
        tabs={[
          { id: 'MAPS', label: 'Maps', icon: <MapGlyph /> },
          { id: 'DISPLAY', label: 'Text', icon: <TextGlyph /> },
          { id: 'POWER', label: 'Power', icon: <PowerGlyph /> },
          { id: 'OTA', label: 'Get', icon: <GetGlyph /> },
          { id: 'LEGEND', label: 'Key', icon: <KeyGlyph /> },
        ]}
      />

      <div ref={helpRef} onClick={helpClick} className="flex-1 overflow-y-auto watch-scroll p-2 space-y-2">
        {tab === 'DISPLAY' && (
          <div className="space-y-2">
            <VehicleEnvelopeSetup key={selectedVehicleId} vehicleId={selectedVehicleId} />
            <p className="rounded border border-emerald-700/50 p-2 text-[9px] text-emerald-100">Street labels follow the road tangent and use conventional green/white signs. City-specific colors and physical sign placement are unverified unless dated, street-specific evidence is available. These are map labels, not a live sign survey.</p>
            <div className={`p-2 rounded-lg border space-y-2 ${card}`}>
              <div className="text-[10px] font-extrabold text-sky-500">FONT FAMILY</div>
              <div className="grid grid-cols-2 gap-1">
                {FONT_FAMILIES.map((f) => {
                  const active = typography.family === f.id;
                  return (
                    <button
                      key={f.id}
                      onClick={() => onChangeTypography({ ...typography, family: f.id })}
                      style={{ fontFamily: f.css }}
                      className={`py-1.5 px-2 rounded-md border text-left ${
                        active
                          ? 'bg-sky-600 text-white border-sky-400'
                          : isLight
                            ? 'bg-slate-100 border-slate-300 text-slate-800'
                            : 'bg-zinc-950 border-zinc-700 text-zinc-200'
                      }`}
                    >
                      <span className="block text-[10px] font-bold">{f.label}</span>
                      <span className="block text-[12px] leading-tight">Route 12 • Exit 259</span>
                    </button>
                  );
                })}
              </div>
              <div className="text-[10px] font-extrabold text-sky-500">TEXT SIZE</div>
              <div className="grid grid-cols-4 gap-1">
                {FONT_SIZES.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => onChangeTypography({ ...typography, size: s.id })}
                    className={`py-1.5 rounded-md border text-[10px] font-bold ${
                      typography.size === s.id
                        ? 'bg-amber-500 text-black border-amber-400'
                        : isLight
                          ? 'bg-slate-100 border-slate-300 text-slate-700'
                          : 'bg-zinc-950 border-zinc-700 text-zinc-300'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
              <div className="pt-1">
                <div className={`flex justify-between text-[9px] tabular-nums ${muted}`}>
                  <span>All HUD, controls &amp; sheet opacity</span>
                  <span className="font-bold text-sky-500">{uiOpacity}%</span>
                </div>
                <input
                  aria-label="UI opacity"
                  type="range"
                  min={30}
                  max={100}
                  step={5}
                  value={uiOpacity}
                  onChange={(e) => onChangeUiOpacity(Number(e.target.value))}
                  className="w-full accent-sky-500"
                />
                <div className={`text-[8px] ${muted}`}>Map imagery stays opaque; text and controls fade together.</div>
              </div>
              <div
                className={`p-2 rounded border text-[12px] leading-snug ${isLight ? 'bg-white border-slate-200' : 'bg-black border-zinc-800'}`}
                style={{ fontFamily: FONT_FAMILIES.find((f) => f.id === typography.family)?.css }}
              >
                <div className="font-extrabold">Golden · US-6 East</div>
                <div className={muted}>In 0.4 mi, take Exit 259 toward Downtown</div>
              </div>
            </div>

            {/* VEHICLE SILHOUETTE (54 real 2006–2026 models + taillights) & F1 TELEMETRY HUD */}
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`} data-vehicle-selector>
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10px] font-extrabold text-rose-400">VEHICLE SPRITE ({VEHICLE_SILHOUETTES.length - 1} MODELS)</span>
                {onToggleF1Hud && (
                  <button
                    type="button"
                    onClick={onToggleF1Hud}
                    className={`px-1.5 py-0.5 rounded text-[8px] font-black border ${showF1Hud ? 'bg-emerald-500 text-black border-emerald-300' : 'bg-zinc-900 text-zinc-400 border-zinc-700'}`}
                  >
                    F1 HUD {showF1Hud ? 'ON' : 'OFF'}
                  </button>
                )}
              </div>
              <div className={`text-[8px] leading-snug ${muted}`}>
                Original vector silhouettes (2006–2026) with model-accurate red taillights that flash when braking. F1 HUD shows modeled RPM, gear, MPG &amp; throttle/brake bars.
              </div>
              <input
                type="text"
                value={vehicleFilter}
                onChange={(e) => setVehicleFilter(e.target.value)}
                placeholder="Filter 54 vehicles (Porsche, F-150, Cybertruck, GT-R...)"
                className={`w-full rounded px-1.5 py-1 text-[9px] border ${isLight ? 'bg-slate-100 border-slate-300 text-slate-900' : 'bg-zinc-950 border-zinc-700 text-white'}`}
              />
              <div className="max-h-36 overflow-y-auto watch-scroll space-y-1">
                {filteredVehicles.map((v) => {
                  const active = selectedVehicleId === v.id;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => onSelectVehicleId?.(v.id)}
                      className={`w-full text-left px-2 py-1 rounded border flex items-center justify-between gap-1 ${
                        active
                          ? 'bg-rose-600/25 border-rose-400 text-white'
                          : isLight
                            ? 'bg-slate-100 border-slate-300 text-slate-800'
                            : 'bg-zinc-950 border-zinc-800 text-zinc-200'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-[9.5px] font-bold truncate">{v.name}</div>
                        <div className={`text-[7.5px] font-mono ${muted}`}>{v.years} · {v.powertrain} · {v.epaMpg} {v.powertrain === 'EV' ? 'MPGe' : 'MPG'} · {v.taillights.replace('_', ' ')}</div>
                      </div>
                      <span className="w-3 h-3 rounded-full shrink-0 border border-white/60" style={{ backgroundColor: v.color }} />
                    </button>
                  );
                })}
              </div>
            </div>

            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`}>
              <div className="text-[10px] font-extrabold text-fuchsia-500">FORCE AOD DISPLAY</div>
              <div className={`text-[9.5px] leading-snug ${muted}`}>
                Shows the black low-power AOD screen right away, without changing GPS or power mode. Can also be assigned to
                the Action Button (GUIDE → ACTION → Force AOD Display).
              </div>
              <button
                onClick={onToggleForceAod}
                className={`w-full py-2 rounded-md border font-extrabold text-[11px] ${
                  forceAod
                    ? 'bg-emerald-500 text-black border-emerald-300'
                    : isLight
                      ? 'bg-slate-100 border-slate-300 text-slate-800'
                      : 'bg-zinc-950 border-zinc-700 text-zinc-200'
                }`}
              >
                {forceAod ? 'AOD FORCED ON — tap to turn off' : 'Force AOD display: OFF — tap to turn on'}
              </button>
            </div>
          </div>
        )}

        {tab === 'MAPS' && (
          <div className="space-y-2">
            {/* Screen, Light Mode & Legibility */}
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`}>
              <div className={`text-[9.5px] font-bold uppercase flex items-center gap-1 ${muted}`}>
                <Sun className="w-3 h-3 text-amber-500" />
                <span>Screen</span>
              </div>
              <div className="grid grid-cols-3 gap-1 text-[9.5px] font-bold">
                <button
                  onClick={onToggleUiAppearance}
                  className={`py-1.5 rounded border ${
                    isLight
                      ? 'bg-amber-400 text-black border-amber-500'
                      : 'bg-zinc-950 text-zinc-200 border-zinc-700'
                  }`}
                >
                  {isLight ? 'Light UI' : 'Dark UI'}
                </button>
                <button
                  onClick={onToggleTextScale}
                  className={`py-1.5 rounded border ${
                    textScale === 'LARGE'
                      ? 'bg-sky-600 text-white border-sky-400'
                      : isLight
                        ? 'bg-slate-100 text-slate-700 border-slate-300'
                        : 'bg-zinc-950 text-zinc-300 border-zinc-700'
                  }`}
                >
                  Text: {textScale === 'LARGE' ? 'Large' : 'Std'}
                </button>
                <button
                  onClick={() => {
                    onToggleFullScreenMap();
                    onClose();
                  }}
                  className={`py-1.5 rounded border flex items-center justify-center gap-0.5 ${
                    fullScreenMap
                      ? 'bg-emerald-500 text-black border-emerald-400'
                      : isLight
                        ? 'bg-slate-100 text-slate-700 border-slate-300'
                        : 'bg-zinc-950 text-zinc-300 border-zinc-700'
                  }`}
                >
                  <Maximize2 className="w-2.5 h-2.5" />
                  <span>Full Map</span>
                </button>
              </div>
            </div>

            {/* Map Looks / Color Swapper */}
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`}>
              <div className={`text-[9.5px] font-bold uppercase flex items-center gap-1 ${muted}`}>
                <Layers className="w-3 h-3" />
                <span>Layers</span>
              </div>
              <div className="grid grid-cols-4 gap-1 text-[9.5px] font-bold">
                {MAP_LOOKS.map(([th, lbl]) => (
                  <button
                    key={th}
                    onClick={() => onChangeTheme(th)}
                    className={`py-1 rounded border ${
                      mapTheme === th
                        ? 'bg-amber-500 text-black border-amber-400 font-extrabold'
                        : isLight
                          ? 'bg-slate-100 text-slate-700 border-slate-300'
                          : 'bg-zinc-950 text-zinc-400 border-zinc-800'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-4 gap-1 text-[9px] font-bold">
                {LAYER_LABELS.map(([k, label]) => (
                  <button
                    key={k}
                    onClick={() => onToggleLayer(k)}
                    title={k === 'buildings' ? 'Mapped footprints only. Recorded heights are used when available; unrecorded heights use a conservative type estimate. Aerial capture date and roof parallax can differ.' : undefined}
                    className={`py-1 rounded border ${
                      layers[k]
                        ? 'bg-sky-600/20 border-sky-500 text-sky-500'
                        : isLight
                          ? 'bg-slate-100 border-slate-300 text-slate-400'
                          : 'bg-zinc-950 border-zinc-800 text-zinc-500'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {!layers.satellite && !layers.topo && (
                <p className={`text-[8px] leading-snug ${muted}`}>Satellite + Topo are OFF: no raster is drawn. Rural areas still show real DEM relief + contours, rivers, NA signed roads, trails and landmarks.</p>
              )}
              <div className="grid grid-cols-2 gap-1 text-[9.5px]">
                <button
                  onClick={onToggleContours}
                  className={`py-1 rounded border font-bold ${
                    showContours
                      ? 'bg-amber-500/20 border-amber-500 text-amber-500'
                      : isLight
                        ? 'bg-slate-100 border-slate-300 text-slate-400'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-500'
                  }`}
                >
                  Real DEM Relief: {showContours ? 'ON' : 'OFF'}
                </button>
                <button
                  onClick={onToggleSurfaceWarnings}
                  className={`py-1 rounded border font-bold ${
                    showSurfaceWarnings
                      ? 'bg-rose-500/20 border-rose-500 text-rose-500'
                      : isLight
                        ? 'bg-slate-100 border-slate-300 text-slate-400'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-500'
                  }`}
                >
                  Hazards: {showSurfaceWarnings ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>

            {/* Junction View (JCV) visibility, size, and duration */}
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`}>
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-extrabold text-emerald-500">
                  JUNCTION VIEW (JCV)
                </span>
                <button
                  onClick={() =>
                    onUpdateJcvSettings({ ...jcvSettings, expanded: !jcvSettings.expanded })
                  }
                  className={`px-2 py-0.5 rounded text-[9px] font-extrabold ${
                    jcvSettings.expanded
                      ? 'bg-emerald-500 text-black'
                      : 'bg-zinc-800 text-zinc-300'
                  }`}
                >
                  {jcvSettings.expanded ? `Large (${jcvSettings.sizePct}%)` : 'Compact'}
                </button>
              </div>
              <div>
                <div className={`flex justify-between text-[9.5px] tabular-nums ${muted}`}>
                  <span>Show JCV only within</span>
                  <span className="font-bold text-emerald-500">{jcvSettings.triggerDistanceMi.toFixed(2).replace(/0$/, '')} mi</span>
                </div>
                <input
                  aria-label="JCV trigger distance in miles"
                  type="range"
                  min={0.25}
                  max={5}
                  step={0.25}
                  value={jcvSettings.triggerDistanceMi}
                  onChange={(e) => onUpdateJcvSettings({ ...jcvSettings, triggerDistanceMi: Number(e.target.value) })}
                  className="w-full accent-emerald-500"
                />
                <div className={`text-[8px] ${muted}`}>Default 2 mi. The JCV panel and its close control stay hidden beyond this distance.</div>
              </div>
              <button
                onClick={() => onUpdateJcvSettings({ ...jcvSettings, autoTrigger: !jcvSettings.autoTrigger })}
                className={`w-full py-1 rounded border text-[9px] font-bold ${jcvSettings.autoTrigger ? 'bg-emerald-500 text-black border-emerald-400' : isLight ? 'bg-slate-100 border-slate-300 text-slate-600' : 'bg-zinc-950 border-zinc-800 text-zinc-400'}`}
              >
                Auto-open within range: {jcvSettings.autoTrigger ? 'ON' : 'OFF'}
              </button>
              <div>
                <div className={`flex justify-between text-[9.5px] tabular-nums ${muted}`}>
                  <span>Large JCV Screen Size</span>
                  <span className="font-bold text-emerald-500">{jcvSettings.sizePct}%</span>
                </div>
                <input
                  type="range"
                  min={75}
                  max={85}
                  step={1}
                  value={jcvSettings.sizePct}
                  onChange={(e) =>
                    onUpdateJcvSettings({
                      ...jcvSettings,
                      expanded: true,
                      sizePct: Number(e.target.value),
                    })
                  }
                  className="w-full accent-emerald-500"
                />
              </div>
              <div>
                <div className={`flex justify-between text-[9.5px] tabular-nums ${muted}`}>
                  <span>JCV Position</span>
                  <span className="font-bold text-emerald-500">{jcvSettings.position === 'BOTTOM' ? 'Bottom dock' : 'Below banner'}</span>
                </div>
                <div className="grid grid-cols-2 gap-1 mt-0.5 text-[9.5px] font-bold">
                  <button
                    onClick={() => onUpdateJcvSettings({ ...jcvSettings, position: 'TOP' })}
                    className={`py-1 rounded border ${
                      jcvSettings.position !== 'BOTTOM'
                        ? 'bg-emerald-500 text-black border-emerald-400'
                        : isLight
                          ? 'bg-slate-100 text-slate-600 border-slate-300'
                          : 'bg-zinc-950 text-zinc-400 border-zinc-800'
                    }`}
                  >
                    TOP (below banner)
                  </button>
                  <button
                    onClick={() => onUpdateJcvSettings({ ...jcvSettings, position: 'BOTTOM' })}
                    className={`py-1 rounded border ${
                      jcvSettings.position === 'BOTTOM'
                        ? 'bg-emerald-500 text-black border-emerald-400'
                        : isLight
                          ? 'bg-slate-100 text-slate-600 border-slate-300'
                          : 'bg-zinc-950 text-zinc-400 border-zinc-800'
                    }`}
                  >
                    BOTTOM (above dock)
                  </button>
                </div>
              </div>
              <div>
                <div className={`flex justify-between text-[9.5px] tabular-nums ${muted}`}>
                  <span>Display Duration (5–30s)</span>
                  <span className="font-bold text-amber-500">{jcvSettings.durationSec}s</span>
                </div>
                <input
                  type="range"
                  min={5}
                  max={30}
                  step={1}
                  value={jcvSettings.durationSec}
                  onChange={(e) =>
                    onUpdateJcvSettings({
                      ...jcvSettings,
                      durationSec: Number(e.target.value),
                    })
                  }
                  className="w-full accent-amber-500"
                />
              </div>
            </div>

            {/* Opt-in and paced: public OSM services cannot feed a whole 8x drive. */}
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`}>
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-extrabold text-cyan-500 flex items-center gap-1">
                  <CloudDownload className="w-3 h-3" />
                  FORWARD ROAD PREDOWNLOAD
                </span>
                <span className={`text-[8px] font-mono uppercase ${autoSaveState === 'error' ? 'text-rose-400' : 'text-emerald-500'}`}>
                  {autoSaveState === 'saving' ? 'saving ahead…' : lastAutoSaveAt ? `saved ${new Date(lastAutoSaveAt).toLocaleTimeString()}` : autoSaveState}
                </span>
              </div>
              <div className={`text-[8px] leading-snug ${muted}`}>
                Opt-in small-area forward downloads, at most one request per minute on public OSM. Only successfully saved sectors count as ready. The 8x demo uses embedded sectors and saved itinerary geometry; public services cannot guarantee all surrounding roads at 8x speed.
              </div>
              <div className="grid grid-cols-3 gap-1 text-[9px] font-bold">
                <button onClick={onToggleAutoLoadStreets} className={`py-1.5 rounded border ${autoLoadStreets ? 'bg-cyan-600/25 border-cyan-500 text-cyan-400' : 'bg-zinc-950 border-zinc-800 text-zinc-500'}`}>
                  Fwd Roads: {autoLoadStreets ? 'ON' : 'OFF'}
                </button>
                <button onClick={onToggleAutoSignage} className={`py-1.5 rounded border ${autoSignage ? 'bg-cyan-600/25 border-cyan-500 text-cyan-400' : 'bg-zinc-950 border-zinc-800 text-zinc-500'}`}>
                  Signs/Signals: {autoSignage ? 'ON' : 'OFF'}
                </button>
                <button onClick={onToggleAutoImagery} className={`py-1.5 rounded border ${autoImagery ? 'bg-cyan-600/25 border-cyan-500 text-cyan-400' : 'bg-zinc-950 border-zinc-800 text-zinc-500'}`}>
                  Save topo ahead: {autoImagery ? 'ON' : 'OFF'}
                </button>
              </div>
              <div className="grid grid-cols-4 gap-1 text-[8.5px] font-bold">
                {[2, 5, 10, 20].map((mi) => (
                  <button
                    key={mi}
                    onClick={() => onChangeForwardLookaheadMiles(mi)}
                    className={`py-1 rounded border ${forwardLookaheadMiles === mi ? 'bg-cyan-500 text-black border-cyan-400' : 'bg-zinc-950 text-zinc-400 border-zinc-800'}`}
                  >
                    +{mi} mi
                  </button>
                ))}
              </div>
              <div className="space-y-0.5" data-nav-orbit-setting>
                <div className="flex items-center justify-between text-[8.5px] font-bold">
                  <span className={muted}>Start-nav destination orbit (360°)</span>
                  <span className="text-fuchsia-400 tabular-nums">{navOrbitSec === 0 ? 'OFF' : `${navOrbitSec} s`}</span>
                </div>
                <input
                  type="range"
                  min={3}
                  max={20}
                  step={1}
                  value={navOrbitSec === 0 ? 7 : navOrbitSec}
                  disabled={navOrbitSec === 0}
                  onChange={(e) => onChangeNavOrbitSec(Number(e.target.value))}
                  className="w-full accent-fuchsia-500 disabled:opacity-40"
                  aria-label="Destination orbit duration in seconds"
                />
                <button
                  onClick={() => onChangeNavOrbitSec(navOrbitSec === 0 ? 7 : 0)}
                  className={`w-full py-1 rounded border text-[8.5px] font-bold ${navOrbitSec === 0 ? 'bg-zinc-950 border-zinc-800 text-zinc-500' : 'bg-fuchsia-600/25 border-fuchsia-500 text-fuchsia-300'}`}
                >
                  Orbit on Start Navigation: {navOrbitSec === 0 ? 'OFF' : 'ON'}
                </button>
              </div>
              <div className="space-y-0.5" data-fuzzy-nav-setting>
                <div className="flex items-center justify-between text-[8.5px] font-bold">
                  <span className={muted}>Fuzzy nav (snap GPS to route)</span>
                  <span className="text-cyan-400 tabular-nums">{fuzzyNavEnabled ? `${fuzzyNavIntervalSec} s` : 'OFF'}</span>
                </div>
                <input
                  type="range"
                  min={5}
                  max={120}
                  step={5}
                  value={fuzzyNavIntervalSec}
                  disabled={!fuzzyNavEnabled}
                  onChange={(e) => onChangeFuzzyNavIntervalSec(Number(e.target.value))}
                  className="w-full accent-cyan-500 disabled:opacity-40"
                  aria-label="Fuzzy nav interval in seconds"
                />
                <button
                  onClick={() => onChangeFuzzyNavEnabled(!fuzzyNavEnabled)}
                  className={`w-full py-1 rounded border text-[8.5px] font-bold ${fuzzyNavEnabled ? 'bg-cyan-600/25 border-cyan-500 text-cyan-300' : 'bg-zinc-950 border-zinc-800 text-zinc-500'}`}
                >
                  Fuzzy nav: {fuzzyNavEnabled ? 'ON' : 'OFF'}
                </button>
                <p className={`text-[8px] leading-snug ${muted}`}>
                  Every interval, takes the current GPS fix and finds the closest point on the active Auto route within the GPS error diameter (2× reported accuracy). Outside that circle the raw GPS is kept. Default 5 s; 5–120 s for UltraTrac.
                </p>
              </div>
              {forwardStatus && (
                <div className="text-[8px] font-mono text-cyan-400">
                  Ahead covered: {forwardStatus.tilesAheadCovered}/{forwardStatus.tilesAheadCovered + forwardStatus.tilesAheadNeeded} segs
                  {forwardStatus.lastForwardTarget ? ` · ${forwardStatus.lastForwardTarget}` : ''}
                </div>
              )}
              {activeRoute && onPredownloadRouteNow && (
                <button
                  onClick={onPredownloadRouteNow}
                  className="w-full py-1 rounded bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-500/60 text-cyan-300 text-[9px] font-extrabold"
                >
                  ⬇ Predownload Next +{forwardLookaheadMiles} mi Now
                </button>
              )}
              <div className="flex items-center justify-between gap-1">
                <span className={`text-[8.5px] no-trunc ${muted}`}>{signageMsg}</span>
                <button onClick={onDownloadSignageNow} disabled={signageBusy} className="px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700 text-[8.5px] font-bold text-amber-300 shrink-0">
                  {signageBusy ? 'Fetching…' : 'Fetch signs now'}
                </button>
              </div>
              <button onClick={onClearSignage} className={`text-[8px] underline ${muted}`}>Clear signage cache ({signageCount})</button>
            </div>

            {/* SATELLITE & TOPO — downloadable, embedded in 3D (imagery-shaded structures) */}
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`}>
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-extrabold text-sky-500 flex items-center gap-1">
                  <Layers className="w-3 h-3" />
                  SATELLITE &amp; TOPO (OFFLINE)
                </span>
                <span className="text-[8px] font-mono text-sky-400">{imageryCount} tiles · {(imageryBytes / 1048576).toFixed(1)} MiB cached</span>
              </div>
              <div className="grid grid-cols-2 gap-1 text-[9px] font-bold">
                <button onClick={onPrefetchSatellite} disabled={Boolean(prefetchBusy)} className="py-1.5 rounded border border-sky-600/60 bg-sky-600/20 text-sky-400 disabled:opacity-50">
                  {prefetchBusy === 'sat' ? 'Downloading…' : '⬇ Aerial + 3D DEM (compr.)'}
                </button>
                <button onClick={onPrefetchTopo} disabled={Boolean(prefetchBusy)} className="py-1.5 rounded border border-amber-600/60 bg-amber-600/20 text-amber-400 disabled:opacity-50">
                  {prefetchBusy === 'topo' ? 'Downloading…' : '⬇ Topo (view)'}
                </button>
              </div>
              <button onClick={onPrefetchRegionPack} disabled={regionPackBusy || Boolean(prefetchBusy)} className="w-full py-1.5 rounded border border-emerald-600/60 bg-emerald-600/20 text-emerald-300 disabled:opacity-50 text-[9px] font-bold">
                {regionPackBusy ? 'Downloading region pack…' : regionPackPlan ? `⬇ Region pack (z${regionPackPlan.z} · ${regionPackPlan.tiles} tiles · ~${(regionPackPlan.estBytes / 1048576).toFixed(1)} MiB${regionPackPlan.clamped ? ' · clamped to budget' : ''})` : '⬇ Region pack (view)'}
              </button>
              <button onClick={onPrefetchRouteDem} disabled={routeDemBusy || !routeDem} className="w-full py-1.5 rounded border border-amber-600/60 bg-amber-600/15 text-amber-200 disabled:opacity-50 text-[9px] font-bold" title="Mapzen/AWS Terrarium DEM (SRTM/NED/3DEP, 75 m) tiles along the active route, stored in IndexedDB for offline Eco-Glide / crest cues">
                {routeDem
                  ? routeDemBusy
                    ? `Downloading elevation along route… ${routeDem.cached}/${routeDem.needed}`
                    : `⬇ Elevation along route · ${routeDem.cached}/${routeDem.needed} DEM tiles offline${routeDem.capped ? ' · route exceeds 240-tile cap' : ''}`
                  : '⬇ Elevation along route (no active road route)'}
              </button>
              <label className="block rounded border border-teal-700/55 bg-teal-950/30 p-2">
                <span className="flex items-center justify-between gap-2 font-bold text-teal-200">
                  <span>3D TERRAIN RELIEF</span>
                  <select aria-label="Terrain relief multiplier" value={terrainRelief} onChange={e => onChangeTerrainRelief(Number(e.target.value))} className="rounded bg-zinc-900 px-2 py-1.5 text-white">
                    {TERRAIN_DISPLAY_STEPS.map(v => <option key={v} value={v}>{v === 0 ? 'Flat (0×)' : v === 1 ? '1× (true scale)' : `${v}×`}</option>)}
                  </select>
                </span>
                <span className="mt-1 block text-[8px] text-zinc-400">Display only · Mapzen/Terrarium measured DEM where available. Does not change route grade. Missing elevation stays flat.</span>
              </label>
              <div className="grid grid-cols-3 gap-1 text-[8px] font-bold">
                <button onClick={() => onChangeTopoSource('USGS_RELIEF')} className={`py-1 rounded border ${topoSource === 'USGS_RELIEF' ? 'border-amber-400 bg-amber-500/20 text-amber-300' : 'border-zinc-800 text-zinc-500'}`}>
                  USGS Shaded Relief
                </button>
                <button onClick={() => onChangeTopoSource('USGS_3DEP')} className={`py-1 rounded border ${topoSource === 'USGS_3DEP' ? 'border-amber-400 bg-amber-500/20 text-amber-300' : 'border-zinc-800 text-zinc-500'}`}>
                  USGS 3DEP (NA · PD)
                </button>
                <button onClick={() => onChangeTopoSource('USGS_TOPO')} className={`py-1 rounded border ${topoSource === 'USGS_TOPO' ? 'border-amber-400 bg-amber-500/20 text-amber-300' : 'border-zinc-800 text-zinc-500'}`}>
                  USGS Topo (US · PD)
                </button>
                <button onClick={() => onChangeTopoSource('OPENTOPOMAP')} className={`py-1 rounded border ${topoSource === 'OPENTOPOMAP' ? 'border-amber-400 bg-amber-500/20 text-amber-300' : 'border-zinc-800 text-zinc-500'}`}>
                  OpenTopoMap (global)
                </button>
              </div>
              <div className="flex items-center justify-between gap-1">
                <span className={`text-[8px] ${muted}`}>Esri World Imagery is online view-only and is never archived. The aerial download saves USGS/USDA imagery where available (primarily the US), compressed and capped for this device; offline satellite switches to those saved USGS tiles or honestly falls back to cached topo. USGS 3DEP is measured bare-earth terrain with varying coverage and resolution. OpenTopoMap remains view-only (volunteer servers). Max-power resampling does not add surveyed detail. No full-continent raster is bundled. Region packs are resumable and clamped to the device tile budget.</span>
                <button onClick={onClearTileCache} className={`shrink-0 text-[8.5px] underline ${muted}`}>Clear tiles</button>
              </div>
            </div>

            {/* ROUTE ↔ IMAGERY ALIGNMENT (generalized offline routes only) */}
            <div className={`p-2 rounded-lg border space-y-1 ${card}`} data-maps-route-align>
              <div className="flex items-center justify-between gap-1">
                <span className="text-[9.5px] font-black text-fuchsia-300">ROUTE FOLLOWS IMAGERY</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={routeAlignOn}
                  aria-label="Re-trace the route along the road in satellite imagery"
                  onClick={() => { const next = !routeAlignOn; setRouteAlignOn(next); setRouteAlignEnabled(next); }}
                  className={`px-2 py-0.5 rounded-full text-[9px] font-black border ${routeAlignOn ? 'bg-fuchsia-500 text-black border-fuchsia-300' : 'bg-zinc-900 text-zinc-400 border-zinc-700'}`}
                >
                  {routeAlignOn ? 'ON' : 'OFF'}
                </button>
              </div>
              <div className={`text-[8px] leading-snug ${muted}`}>
                Offline highway-level routes come from generalized geometry (about 100 m), so the line can cut across curves. The drawn line first snaps to OpenStreetMap centrelines stored from earlier online routes (exact). Guidance distances and turns are unchanged.
              </div>
              <div className="flex items-center justify-between gap-1">
                <span className={`text-[8px] ${muted}`}>Pixel re-trace (experimental): infer pavement from aerial tiles where no stored centreline exists. Can mistake parallel tracks or service roads — off by default.</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={imageryInferenceOn}
                  aria-label="Re-trace the route from satellite pixels where no mapped centreline exists"
                  onClick={() => { const next = !imageryInferenceOn; setImageryInferenceOn(next); setImageryInferenceEnabled(next); }}
                  className={`px-2 py-0.5 rounded-full text-[9px] font-black border shrink-0 ${imageryInferenceOn ? 'bg-amber-500 text-black border-amber-300' : 'bg-zinc-900 text-zinc-400 border-zinc-700'}`}
                >
                  {imageryInferenceOn ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>

            {/* CLOUD REPAIR for aerial tiles (display-only in-painting; originals stay cached) */}
            <div className={`p-2 rounded-lg border space-y-1 ${card}`} data-maps-cloud-repair>
              <div className="flex items-center justify-between gap-1">
                <span className="text-[9.5px] font-black text-sky-300">CLOUD REPAIR (AERIAL)</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={cloudRepairOn}
                  aria-label="Cloud repair for aerial imagery"
                  onClick={() => { const next = !cloudRepairOn; setCloudRepairOn(next); setCloudRepairEnabled(next); }}
                  className={`px-2 py-0.5 rounded-full text-[9px] font-black border ${cloudRepairOn ? 'bg-sky-500 text-black border-sky-300' : 'bg-zinc-900 text-zinc-400 border-zinc-700'}`}
                >
                  {cloudRepairOn ? 'ON' : 'OFF'}
                </button>
              </div>
              <div className={`text-[8px] leading-snug ${muted}`}>
                Optional, experimental reconstruction fills suspected cloud patches using neighbouring pixels. Bright roads, roofs or snow can be mistaken for clouds; the result is not an observation. Original tiles remain cached. New repairs are skipped at high simulation speeds to reduce stalls.
              </div>
            </div>

            {/* WEATHER VISUAL MODE (Live Open-Meteo route weather or manual override) */}
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`} data-maps-weather-mode>
              <div className="flex items-center justify-between gap-1">
                <span className="text-[9.5px] font-black text-sky-400">WEATHER VISUAL MODE</span>
                <span className={`text-[8px] font-mono ${muted}`}>{activeWeatherVisual?.kind ?? weatherVisualMode}</span>
              </div>
              <div className={`text-[8px] leading-snug ${muted}`}>
                {activeWeatherVisual
                  ? `${activeWeatherVisual.label}${activeWeatherVisual.tempC !== null ? ` · ${Math.round(activeWeatherVisual.tempC)}°C` : ''}`
                  : 'Live radar only. Subtle particles require current local radar and model agreement; there is no manual storm preset.'}
              </div>
              <div className="grid grid-cols-4 gap-1 text-[8px] font-bold">
                {WEATHER_MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onChangeWeatherVisualMode?.(opt.id)}
                    className={`py-1 px-0.5 rounded border ${weatherVisualMode === opt.id ? 'bg-sky-500 text-black border-sky-300' : 'bg-zinc-950 text-zinc-300 border-zinc-800'}`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* ALTIMETER TREND WINDOW */}
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`} data-maps-altimeter-trend>
              <div className="flex items-center justify-between gap-1">
                <span className="text-[9.5px] font-black">Altimeter trend window</span>
                <span className={`text-[8px] ${muted}`}>{trendWindowMi} mi</span>
              </div>
              <span className={`text-[8px] ${muted}`}>The ↗ / ↘ / → arrow beside the altitude is the net climb or descent over the last N miles travelled (distance, not time).</span>
              <div className="flex gap-1">
                {[0.5, 1, 2, 5, 10].map((mi) => (
                  <button
                    key={mi}
                    type="button"
                    onClick={() => onSetTrendWindowMi?.(mi)}
                    className={`px-1.5 py-0.5 rounded text-[8.5px] font-black border ${trendWindowMi === mi ? 'bg-emerald-500 text-black border-emerald-300' : 'bg-zinc-900 text-zinc-300 border-zinc-700'}`}
                  >
                    {mi} mi
                  </button>
                ))}
              </div>
            </div>

            {/* EMERGENCY U-TURN MEDIANS (Live Visual Parser + GPS & Mile-Marker DB) */}
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`} data-maps-median-crossovers>
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10px] font-extrabold text-amber-500">
                  EMERGENCY U-TURN MEDIANS
                </span>
                <span className="text-[8.5px] font-mono text-amber-400 tabular-nums">
                  {medianCrossovers.length} in DB
                </span>
              </div>
              <div className={`text-[8px] leading-snug ${muted}`}>
                Live aerial parser scans divided-highway medians for bare/paved vehicle crossovers (&ge;4.5 m, grass-flanked) and stores GPS + highway mile marker in PostgreSQL &amp; offline IndexedDB. Shown on main map as amber U-turn badges (requires Signs ON).
              </div>
              <div className="rounded border border-rose-600/50 bg-rose-950/40 px-1.5 py-1 text-[7.5px] font-bold text-rose-200 leading-snug">
                OFFICIAL / EMERGENCY VEHICLES ONLY — visual candidates are unverified; obey all posted signage.
              </div>
              {onScanMedianCrossovers && (
                <button
                  onClick={onScanMedianCrossovers}
                  disabled={medianScanBusy}
                  className="w-full py-1.5 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-black text-[9.5px] font-extrabold"
                >
                  {medianScanBusy ? 'Scanning aerial median tiles…' : 'Scan Highway Medians Now'}
                </button>
              )}
              {medianCrossovers.length > 0 && (
                <div className="max-h-24 overflow-y-auto watch-scroll space-y-1">
                  {medianCrossovers.slice(0, 6).map((mc, i) => (
                    <div key={`${mc.lat}-${mc.lon}-${i}`} className="rounded border border-zinc-800 bg-zinc-950/70 px-1.5 py-1 text-[8px] font-mono">
                      <span className="font-bold text-amber-300">{mc.highwayRef} {mc.direction}{typeof mc.mileMarker === 'number' && Number.isFinite(mc.mileMarker) ? ` · MM ${mc.mileMarker.toFixed(1)}` : ''}</span>
                      <span className={`block ${muted}`}>GPS {mc.lat.toFixed(5)}, {mc.lon.toFixed(5)} · {Number.isFinite(mc.gapWidthM)?`${mc.gapWidthM} m gap`:'Width not surveyed'}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* FUEL GRADE & AREA COMPARISON SETTINGS (Search Around) */}
            {gasSettings && onChangeGasSettings && (
              <div className={`p-2 rounded-lg border space-y-1.5 ${card}`} data-maps-gas-settings>
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[10px] font-extrabold text-cyan-400">
                    ⛽ FUEL GRADE &amp; COMPARISON
                  </span>
                  <span className="text-[8px] font-mono text-cyan-300">
                    {gasSettings.grade.toUpperCase()} · {gasSettings.radiusMi} mi
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-1 text-[8.5px] font-bold">
                  {GAS_GRADES.map((g) => (
                    <button
                      key={g.id}
                      onClick={() => onChangeGasSettings({ ...gasSettings, grade: g.id })}
                      className={`py-1 rounded border ${gasSettings.grade === g.id ? 'bg-cyan-600 text-white border-cyan-400' : 'bg-zinc-950 text-zinc-400 border-zinc-800'}`}
                    >
                      {g.label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center justify-between gap-1 text-[8.5px]">
                  <span className={muted}>Compare area radius:</span>
                  <div className="flex gap-1">
                    {[5, 10, 20, 50].map((mi) => (
                      <button
                        key={mi}
                        onClick={() => onChangeGasSettings({ ...gasSettings, radiusMi: mi })}
                        className={`px-1.5 py-0.5 rounded border font-bold ${gasSettings.radiusMi === mi ? 'bg-cyan-600 text-white border-cyan-400' : 'bg-zinc-950 text-zinc-400 border-zinc-800'}`}
                      >
                        {mi} mi
                      </button>
                    ))}
                  </div>
                </div>
                <div className={`text-[8px] leading-snug ${muted}`}>
                  {gasReference && gasReference.priceUsdPerGallon !== null
                    ? `${gasReference.regionLabel ?? 'EIA'}: ${formatGasPrice(gasReference.priceUsdPerGallon)}${gasReference.regionalDeltaUsd !== null && gasReference.regionalDeltaUsd !== undefined ? ` (${gasReference.regionalDeltaUsd <= 0 ? `▼ $${Math.abs(gasReference.regionalDeltaUsd).toFixed(2)} below` : `▲ $${gasReference.regionalDeltaUsd.toFixed(2)} above`} US avg)` : ''}${gasReference.weekEnding ? ` · wk ${gasReference.weekEnding}` : ''}. Individual station pump prices require a licensed OPIS/GasBuddy feed and are never fabricated.`
                    : 'Uses official EIA weekly regional/US survey averages (Regular & Diesel). Individual station pump prices require a licensed feed and are never fabricated.'}
                </div>
              </div>
            )}

            {/* COMMUNITY HAZARDS (opt-in, off by default) */}
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`}>
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-extrabold text-fuchsia-400 flex items-center gap-1">
                  <Radio className="w-3 h-3" />
                  COMMUNITY HAZARDS
                </span>
                <button
                  onClick={() => onPatchAlertRelay({ enabled: !alertRelay.enabled })}
                  className={`px-2 py-0.5 rounded text-[9px] font-extrabold ${alertRelay.enabled ? 'bg-fuchsia-600 text-white' : 'bg-zinc-800 text-zinc-400'}`}
                >
                  {alertRelay.enabled ? 'ON' : 'OFF'}
                </button>
              </div>
              <div className={`text-[8px] leading-snug ${muted}`}>
                Anonymous reports via free ntfy.sh topics — {alertRelay.channel === 'PRIVATE' ? 'private key channel' : alertRelay.channel === 'STATE' ? `state ${alertRelay.stateCode}` : alertRelay.channel === 'CITY' ? `city ${alertRelay.cityName}` : alertRelay.channel === 'PUBLIC_GLOBAL' ? 'global public feed' : 'US public feed'}. Update every {alertRelay.pollIntervalSec}s. Off by default; not an emergency service.
              </div>
              <div className="flex items-center justify-between gap-1">
                <span className="text-[8.5px] text-fuchsia-300/90 no-trunc">{alertSyncMsg}</span>
                <button onClick={onOpenAlerts} className="px-2 py-1 rounded bg-fuchsia-600 hover:bg-fuchsia-500 text-white text-[9px] font-extrabold shrink-0">
                  {alertsCount > 0 ? `OPEN (${alertsCount})` : 'OPEN'}
                </button>
              </div>
            </div>

            {/* INCIDENTS AHEAD + OPEN POLICE REPORTS (opt-in) */}
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`}>
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-extrabold text-amber-500 flex items-center gap-1">
                  <TriangleAlert className="w-3 h-3" />
                  INCIDENTS AHEAD
                </span>
                <span className="text-[9.5px] font-mono text-amber-400 tabular-nums">{incidentsAheadCount} loaded</span>
              </div>
              <div className={`text-[8px] ${muted}`}>Loaded NWS / Caltrans / community reports within the next X miles of the active route:</div>
              <div className="grid grid-cols-4 gap-1 text-[9px] font-bold">
                {[1, 5, 10, 25].map((mi) => (
                  <button
                    key={mi}
                    onClick={() => onChangePoliceLookaheadMiles(mi)}
                    className={`py-1 rounded border ${policeLookaheadMiles === mi ? 'bg-amber-500 text-black border-amber-400' : 'bg-zinc-950 text-zinc-400 border-zinc-800'}`}
                  >
                    {mi} mi
                  </button>
                ))}
              </div>
              <div className="flex items-center justify-between gap-1">
                <span className={`text-[8.5px] ${muted}`}>
                  {policeCrashCount === null ? 'NYPD/CPD open reports: not scanned' : `NYPD/CPD reported crashes ahead: ${policeCrashCount}`}
                </span>
                <button
                  onClick={onScanPoliceCrashes}
                  disabled={policeScanBusy || !alertRelay.includeOpenDataCrashes}
                  className="px-2 py-1 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-black text-[8.5px] font-extrabold shrink-0"
                >
                  {policeScanBusy ? 'Scanning…' : 'Scan open data'}
                </button>
              </div>
              <label className="flex items-start gap-1.5 text-[8.5px] leading-snug cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={alertRelay.includeOpenDataCrashes}
                  onChange={(e) => onPatchAlertRelay({ includeOpenDataCrashes: e.target.checked })}
                  className="mt-0.5 accent-amber-500"
                />
                <span className={muted}>Enable NYC (NYPD) &amp; Chicago open police crash reports. Historical reported crashes — NOT live dispatch. NYC &amp; Chicago feeds only.</span>
              </label>
            </div>

            {/* AUTHORITATIVE SOURCES (real links) */}
            <div className={`p-2 rounded-lg border space-y-1 ${card}`}>
              <div className={`text-[9.5px] font-bold uppercase flex items-center gap-1 ${muted}`}>
                <Wifi className="w-3 h-3" />
                <span>AUTHORITATIVE SOURCES</span>
              </div>
              <div className="max-h-36 overflow-y-auto watch-scroll space-y-1">
                {ADVOSM_SOURCES.map((src) => (
                  <a
                    key={src.id}
                    href={src.url}
                    target="_blank"
                    rel="noreferrer"
                    className="block p-1 rounded border border-zinc-800 hover:border-sky-600/60 bg-zinc-950"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[8.5px] font-bold text-sky-400 leading-tight">{src.name}</span>
                      <span className="text-[6.5px] font-mono text-zinc-500 shrink-0">{src.onlineOnly ? 'LINK' : 'FILE'}</span>
                    </div>
                    <div className="text-[7.5px] text-zinc-500 leading-snug mt-0.5">{src.detail}</div>
                  </a>
                ))}
              </div>
              <div className={`text-[7px] leading-snug ${muted}`}>
                Saved data uses browser-managed Cache Storage or IndexedDB where supported. Actual watchOS storage, full-screen operation and retention remain unverified.
              </div>
            </div>

            {/* Local .IMG / .GPX File Loader */}
            <div>
              <input
                ref={fileInputRef}
                type="file"
                accept=".img,.IMG,.gpx,.GPX,.xml,.hgt,.HGT"
                multiple
                onChange={handleFilePicked}
                className="hidden"
              />
              <button
                disabled={importBusy}
                onClick={() => fileInputRef.current?.click()}
                className="w-full py-1.5 px-2 rounded-md bg-amber-500 hover:bg-amber-400 text-black font-extrabold flex items-center justify-center gap-1 text-[10.5px]"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>{importBusy ? 'READING FILE…' : 'INSPECT IMG / IMPORT GPX OR HGT'}</span>
              </button>
              <div className={`text-[9px] mt-0.5 text-center ${muted}`}>
                IMG: header inspection only, no map rendering or routing. GPX/HGT: locally imported.
              </div>
            </div>

            {/* Installed AdvOSM Regional Packs */}
            <div className="space-y-1">
              {mapPacks.map((pack) => (
                <div key={pack.id} className={`p-1.5 rounded-lg border space-y-0.5 ${card}`}>
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-bold text-[10px] no-trunc">{pack.fileName}</span>
                    {pack.format === 'IMG' ? <span className="text-[9px] text-amber-400">HEADER ONLY</span> : <button
                      onClick={() => onToggleMapPack(pack.id)}
                      className={`px-1.5 py-0.5 rounded text-[9px] font-bold shrink-0 ${
                        pack.enabled ? 'bg-emerald-500 text-black' : 'bg-zinc-800 text-zinc-400'
                      }`}
                    >
                      {pack.enabled ? 'ON' : 'OFF'}
                    </button>}
                  </div>
                  <div className={`text-[9px] ${muted}`}>{pack.mapDescription}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'POWER' && (
          <>
            {/* Live GNSS diagnostics */}
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`}>
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-extrabold text-sky-500">LIVE LOCATION (watchOS)</span>
                <span className="text-[9.5px] font-mono uppercase">{gpsBlackout ? 'off' : gpsStatus}</span>
              </div>
              <div className={`text-[9.5px] tabular-nums ${muted}`}>
                {gpsStatus === 'tracking' || gpsStatus === 'stale'
                  ? `±${Math.round(gpsAccuracyM)} m • last fix ${gpsFixAgeSec ?? '–'} s ago`
                  : gpsError || 'Tap below to request watchOS location access.'}
              </div>
              <button
                onClick={onRestartGps}
                className="w-full py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white text-[10px] font-bold"
              >
                {gpsStatus === 'tracking' ? 'RE-ACQUIRE FIX' : 'ENABLE / RETRY GPS'}
              </button>
              <div className="grid grid-cols-3 gap-1 pt-0.5 text-[9.5px] font-bold">
                <button
                  onClick={onToggleUnits}
                  className={`py-1 rounded border ${
                    isLight
                      ? 'bg-slate-100 border-slate-300 text-slate-800'
                      : 'bg-zinc-950 border-zinc-700 text-zinc-200'
                  }`}
                >
                  {units === 'metric' ? 'km / m' : 'mi / ft'}
                </button>
                <button
                  onClick={onToggleVoice}
                  className={`py-1 rounded border ${
                    voiceOn
                      ? 'bg-emerald-500/20 border-emerald-500 text-emerald-500'
                      : isLight
                        ? 'bg-slate-100 border-slate-300 text-slate-500'
                        : 'bg-zinc-950 border-zinc-700 text-zinc-400'
                  }`}
                >
                  Voice {voiceOn ? 'ON' : 'OFF'}
                </button>
                <button
                  onClick={onToggleAutoZoom}
                  className={`py-1 rounded border ${
                    autoZoom
                      ? 'bg-emerald-500/20 border-emerald-500 text-emerald-500'
                      : isLight
                        ? 'bg-slate-100 border-slate-300 text-slate-500'
                        : 'bg-zinc-950 border-zinc-700 text-zinc-400'
                  }`}
                >
                  AutoZoom
                </button>
              </div>
            </div>

            {/* Endurance & Battery Summary */}
            <div className={`p-2 rounded-lg border space-y-1 ${card}`}>
              <div className="flex items-center justify-between">
                <span className={`text-[9.5px] font-bold ${muted}`}>EST. WATCH ENDURANCE</span>
                <span className="font-extrabold text-lime-500 text-[12px] tabular-nums">
                  ~{telemetry.estimatedHoursRemaining} hrs ({telemetry.batteryPct}%)
                </span>
              </div>
              <div className={`flex items-center justify-between text-[9.5px] tabular-nums ${muted}`}>
                <span>Refresh: {telemetry.targetRefreshHz} Hz</span>
                <span>
                  GNSS: {gpsBlackout ? 'OFF (IMU)' : `${telemetry.gpsIntervalSec}s Cycle`}
                </span>
              </div>
            </div>

            {/* 5 Endurance Profiles including UltraTrac AOD */}
            <div className="space-y-1">
              {(
                [
                  { id: 'MAX', title: 'MAX ACCURACY (1Hz GNSS)', desc: 'Continuous GPS + full contours' },
                  { id: 'BALANCED', title: 'BALANCED', desc: '2s GPS poll · paint uses FPS cap' },
                  { id: 'ULTRATRAC', title: 'ULTRATRAC', desc: '60s GNSS burst + wrist IMU fill' },
                  {
                    id: 'ULTRATRAC_AOD',
                    title: 'ULTRATRAC + POWER-SAVE AOD',
                    desc: '60s GNSS burst + wrist IMU + 0.15Hz black OLED AOD',
                  },
                  { id: 'FORCED_AOD', title: 'MAX ENDURANCE AOD', desc: '120s GNSS + 0.1Hz OLED + pixel shift' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  onClick={() => onChangePowerMode(m.id)}
                  className={`w-full text-left p-2 rounded-lg border transition-colors ${
                    telemetry.powerMode === m.id
                      ? 'bg-lime-500/15 border-lime-500'
                      : card
                  }`}
                >
                  <div className="font-bold text-[10.5px] flex items-center justify-between">
                    <span>{m.title}</span>
                    {telemetry.powerMode === m.id && (
                      <span className="text-[9px] text-lime-500 font-mono font-extrabold">ACTIVE</span>
                    )}
                  </div>
                  <div className={`text-[9px] ${muted}`}>{m.desc}</div>
                </button>
              ))}
            </div>

            <div className={`p-2 rounded-lg border space-y-1 ${card}`} data-fps-cap>
              <div className="flex items-center justify-between text-[9.5px] font-bold">
                <span>Paint FPS</span>
                <span className="font-mono tabular-nums text-lime-400">{displayFpsCap}</span>
              </div>
              <div className="flex gap-1">
                {([60, 30, 15, 5, 1] as const).map((cap) => (
                  <button
                    key={cap}
                    type="button"
                    onClick={() => onChangeDisplayFpsCap(cap)}
                    className={`flex-1 rounded border py-1 text-[9px] font-black ${displayFpsCap === cap ? 'bg-lime-500 text-black border-lime-300' : 'border-zinc-600 opacity-70'}`}
                  >
                    {cap}
                  </button>
                ))}
              </div>
              <div className={`text-[8px] ${muted}`}>Default 60. Lower saves battery. AOD/UltraTrac still cap below this.</div>
            </div>

            {/* Dead Reckoning (GPS OFF) Toggle */}
            <button
              onClick={onToggleGpsBlackout}
              className={`w-full p-2 rounded-lg border text-left space-y-0.5 ${
                gpsBlackout
                  ? 'bg-rose-600/20 border-rose-500'
                  : card
              }`}
            >
              <div className="flex items-center justify-between font-bold text-[10.5px]">
                <span className="flex items-center gap-1">
                  <ShieldAlert className="w-3.5 h-3.5 text-rose-500" />
                  <span>DEAD RECKONING (GPS OFF)</span>
                </span>
                <span className="font-mono text-[9.5px]">{gpsBlackout ? 'ON' : 'OFF'}</span>
              </div>
              <div className={`text-[9px] ${muted}`}>
                Disables GNSS polling and navigates using stored maps, compass, and step pace.
              </div>
            </button>

            <div className={`p-2 rounded-lg border space-y-1 ${card}`}>
              <div className="flex items-center justify-between text-[9.5px] font-bold">
                <span>Fuzzy Nav Auto Cadence (UltraTrac)</span>
                <span className="text-cyan-400 font-mono tabular-nums">{fuzzyNavEnabled ? `${fuzzyNavIntervalSec} s` : 'OFF'}</span>
              </div>
              <input
                type="range"
                min={5}
                max={120}
                step={5}
                value={fuzzyNavIntervalSec}
                disabled={!fuzzyNavEnabled}
                onChange={(e) => onChangeFuzzyNavIntervalSec(Number(e.target.value))}
                className="w-full accent-cyan-500 disabled:opacity-40"
                aria-label="UltraTrac fuzzy nav interval in seconds"
              />
              <div className="flex items-center justify-between gap-2">
                <span className={`text-[8px] ${muted}`}>Snaps GPS to route within error diameter every {fuzzyNavIntervalSec}s (5–120s).</span>
                <button
                  type="button"
                  onClick={() => onChangeFuzzyNavEnabled(!fuzzyNavEnabled)}
                  className={`px-2 py-0.5 rounded border text-[8.5px] font-bold shrink-0 ${fuzzyNavEnabled ? 'bg-cyan-600/25 border-cyan-500 text-cyan-300' : 'bg-zinc-950 border-zinc-800 text-zinc-500'}`}
                >
                  {fuzzyNavEnabled ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>

            {/* Memory & Tile Cache */}
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`}>
              <div className="flex items-center justify-between">
                <span className="font-bold text-sky-500 text-[10px] flex items-center gap-1">
                  <Cpu className="w-3.5 h-3.5" />
                  <span>MEMORY BUDGET</span>
                </span>
                <button
                  onClick={onToggleSeries6RamMode}
                  className={`px-1.5 py-0.5 rounded text-[8.5px] font-bold ${
                    telemetry.isSeries6LowRamMode
                      ? 'bg-sky-500 text-black'
                      : 'bg-zinc-800 text-zinc-300'
                  }`}
                >
                  {memoryProfile === 'S6_24M' ? 'S6 (24MB)' : memoryProfile === 'ULTRA_512M' ? 'ULTRA MAX (512MB)' : 'ULTRA (128MB)'}
                </button>
              </div>
              {onChangeMemoryProfile && (
                <div className="grid grid-cols-3 gap-1 text-[8px] font-black">
                  {([
                    ['S6_24M', 'S6 · 24 MB'],
                    ['ULTRA_128M', 'Ultra · 128 MB'],
                    ['ULTRA_512M', 'Max · 512 MB'],
                  ] as const).map(([id, lbl]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => onChangeMemoryProfile(id)}
                      className={`py-1 rounded border ${memoryProfile === id ? 'bg-sky-500 text-black border-sky-300' : 'bg-zinc-950 text-zinc-400 border-zinc-800'}`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              )}
              <div className={`text-[7.5px] leading-snug ${muted}`}>
                Cache targets, not reserved RAM. Max retains more native textures and geometry; it requests the performance GPU when available. watchOS may terminate a page below 512 MB, and Safari exposes no reliable memory-pressure meter. Heap protection is best effort; GPU/native memory is separate.
              </div>
              <div className={`grid grid-cols-2 gap-1 text-[9.5px] tabular-nums ${muted}`}>
                <div>Tracked buffers: {(telemetry.typedArrayBytes / 1048576).toFixed(1)} MB ({ramPct}%)</div>
                <div>Draw: {telemetry.lastFrameRenderMs} ms</div>
                <div>Tiles: {telemetry.activeTilesCached}/{telemetry.maxTilesAllowed}</div>
                <div>Evicted: {telemetry.evictedTilesCount}</div>
              </div>
              <button
                onClick={onPurgeTileCache}
                className={`w-full py-1 rounded border text-[9.5px] font-bold flex items-center justify-center gap-1 ${
                  isLight
                    ? 'bg-slate-100 border-slate-300 text-slate-700'
                    : 'bg-zinc-950 border-zinc-700 text-zinc-300'
                }`}
              >
                <Trash2 className="w-3 h-3" />
                <span>Clear Contour Cache</span>
              </button>
            </div>
          </>
        )}

        {tab === 'OTA' && (
          <div className="space-y-2">
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`}>
              <div className="text-[10px] font-extrabold text-cyan-500">HOSTED MAP COVERAGE</div>
              <CoverageMap
                sectors={sectors}
                tigerCounties={tigerCounties}
                geofabrikRegions={geofabrikRegions}
                userLat={hereLat}
                userLon={hereLon}
                isLight={isLight}
                version={telemetry.activeTilesCached + telemetry.typedArrayBytes + catalogTick}
              />
              <div className={`text-[8.5px] font-mono leading-snug ${muted}`} data-coverage-summary>
                {tigerCounties.length} hosted TIGER/metro chunks (<code>/public/tiger/*.tgr.bin</code>) · {geofabrikRegions.length} hosted Geofabrik shards + address packs (<code>/public/routing/*.bin</code>) · {sectors.length} loaded HD/OTA sectors · red = you. Save below to pin into persistent browser storage.
              </div>
            </div>

            {/* BUILT-IN OFFLINE METROS & GEOFABRIK SHARDS */}
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`} data-offline-metros-panel>
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10px] font-extrabold text-emerald-400">
                  HOSTED COUNTIES ({tigerCounties.length}/237) + GRAPHS ({geofabrikRegions.length}/30)
                </span>
                <span className={`text-[8px] font-mono ${muted}`}>
                  {tigerCounties.reduce((n, c) => n + c.roads, 0).toLocaleString()} rds · {geofabrikRegions.reduce((n, g) => n + (g.addrCount ?? 0), 0).toLocaleString()} addr
                </span>
              </div>
              {geofabrikRegions.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {geofabrikRegions.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => {
                        onJumpToSector((g.bbox[0] + g.bbox[2]) / 2, (g.bbox[1] + g.bbox[3]) / 2, 1.4);
                        onClose();
                      }}
                      className="px-1.5 py-0.5 rounded bg-violet-950/80 border border-violet-500/60 text-violet-200 text-[8px] font-bold"
                    >
                      ⛨ {g.id.toUpperCase()} ({(g.edges / 1000).toFixed(0)}k edges)
                    </button>
                  ))}
                </div>
              )}
              <input
                type="text"
                value={metroFilter}
                onChange={(e) => setMetroFilter(e.target.value)}
                placeholder="Find a hosted county or metro"
                className={`w-full rounded px-1.5 py-1 text-[9px] border ${isLight ? 'bg-slate-100 border-slate-300 text-slate-900' : 'bg-zinc-950 border-zinc-700 text-white'}`}
              />
              <div className="max-h-36 overflow-y-auto watch-scroll space-y-1">
                {filteredMetros.map((c) => (
                  <button
                    key={c.fips}
                    type="button"
                    onClick={() => {
                      onJumpToSector((c.bbox[0] + c.bbox[2]) / 2, (c.bbox[1] + c.bbox[3]) / 2, 0.045);
                      onClose();
                    }}
                    className={`w-full text-left px-1.5 py-1 rounded border flex items-center justify-between gap-1 ${isLight ? 'bg-slate-100 border-slate-300' : 'bg-zinc-950 border-zinc-800'}`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[9px] font-bold truncate">
                        {c.country && c.country !== 'US' ? `🌎 ${c.metro}` : `${c.rank ?? '•'}. ${c.metro}`}
                      </div>
                      <div className={`text-[7.5px] font-mono truncate ${muted}`}>
                        {c.county} · {c.roads.toLocaleString()} rds · {(c.bytes / 1048576).toFixed(2)} MiB
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
            <OfflineMapDownloads graphs={geofabrikRegions} counties={tigerCounties} isLight={isLight} />
            <RegionDownloadPanel
              isLight={isLight}
              here={hereLat && hereLon ? { lat: hereLat, lon: hereLon } : null}
              activeRoute={activeRoute}
              progressKm={routeProgressKm}
              lookaheadMiles={forwardLookaheadMiles}
              onDownloadCustomUrl={onDownloadOtaUrl}
              onSectorsChanged={onSectorsChanged}
            />
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`}>
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-extrabold text-cyan-500 flex items-center gap-1">
                  <Wifi className="w-3.5 h-3.5" />
                  <span>MAP DOWNLOADS</span>
                </span>
                <span className="text-[9px] font-mono text-emerald-500 uppercase">
                  {otaState.status}
                </span>
              </div>
              <div className={`text-[9.5px] leading-snug ${muted}`}>
                Download AdvOSM, OSM, or GeoJSON packs over Wi-Fi or LTE for offline storage on the watch.
              </div>

              <input
                type="url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://.../sector-advosm.json"
                className={`w-full rounded px-1.5 py-1 text-[10px] font-mono border ${
                  isLight
                    ? 'bg-slate-100 border-slate-300 text-slate-900'
                    : 'bg-zinc-950 border-zinc-700 text-white'
                }`}
              />

              <div className="grid grid-cols-2 gap-1">
                <button
                  disabled={otaState.status === 'downloading' || otaState.status === 'compiling'}
                  onClick={() => onDownloadOtaUrl(urlInput.trim())}
                  className="py-1.5 rounded bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-black font-extrabold text-[10px] flex items-center justify-center gap-1"
                >
                  <CloudDownload className="w-3.5 h-3.5" />
                  <span>SYNC LINK</span>
                </button>
                <button
                  onClick={() => onToggleOtaAutoSync(!otaState.autoSyncEnabled, urlInput.trim())}
                  className={`py-1.5 rounded border text-[9.5px] font-bold ${
                    otaState.autoSyncEnabled
                      ? 'bg-emerald-500/20 border-emerald-500 text-emerald-500'
                      : isLight
                        ? 'bg-slate-100 border-slate-300 text-slate-600'
                        : 'bg-zinc-950 border-zinc-700 text-zinc-400'
                  }`}
                >
                  Auto-Sync: {otaState.autoSyncEnabled ? 'ON' : 'OFF'}
                </button>
              </div>

              <button
                disabled={otaState.status === 'downloading' || otaState.status === 'compiling'}
                onClick={() => onDownloadCurrentViewOta()}
                className="w-full py-1.5 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-black font-extrabold text-[10px]"
              >
                ⬇ DOWNLOAD CURRENT MAP AREA
              </button>

              {otaState.message && (
                <div className="text-[9px] font-mono text-cyan-500">
                  {otaState.message}
                  {otaState.bytesReceived > 0 && ` (${(otaState.bytesReceived / 1024).toFixed(1)} KB)`}
                </div>
              )}
            </div>

            <div className="space-y-1">
              <div className={`text-[9.5px] font-bold uppercase ${muted}`}>Downloadable Regions</div>
              {PRESET_OTA_LINKS.map((lk) => (
                <button
                  key={lk.url}
                  onClick={() => {
                    setUrlInput(lk.url);
                    onDownloadOtaUrl(lk.url, lk.label);
                  }}
                  className={`w-full text-left p-2 rounded-lg border space-y-0.5 ${card}`}
                >
                  <div className="font-bold text-cyan-500 text-[10px] flex items-center justify-between">
                    <span className="no-trunc pr-1">{lk.label}</span>
                    <CloudDownload className="w-3.5 h-3.5 shrink-0" />
                  </div>
                  <div className={`text-[9px] ${muted}`}>{lk.sub}</div>
                </button>
              ))}
            </div>

            <div className="space-y-1">
              <div className={`text-[9.5px] font-bold uppercase ${muted}`}>
                Indexed Street Sectors ({sectors.length})
              </div>
              {sectors.map((sec) => (
                <div
                  key={sec.id}
                  className={`p-1.5 rounded-lg border flex items-center justify-between gap-1 ${card}`}
                >
                  <button
                    onClick={() => {
                      onJumpToSector(sec.cLat, sec.cLon, 0.022);
                      onClose();
                    }}
                    className="text-left min-w-0 flex-1"
                  >
                    <div className="font-bold text-[10px] no-trunc">
                      {sec.isOta ? '☁ ' : '★ '}
                      {sec.name}
                    </div>
                    <div className={`text-[9px] font-mono no-trunc ${muted}`}>
                      {sec.roads.length} rds • {sec.buildings.length} bldgs • {sec.pois.length} POIs
                    </div>
                  </button>
                  {sec.isOta && (
                    <button
                      onClick={() => onDeleteOtaSector(sec.id)}
                      className="px-2 py-1 rounded bg-rose-600/20 text-rose-500 hover:bg-rose-600 hover:text-white text-[9px] font-bold"
                    >
                      Del
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'LEGEND' && (
          <div className="space-y-2 text-[10px]">
            <div className={`p-2 rounded-lg border space-y-1 ${card}`}>
              <div className="font-bold text-amber-500 uppercase text-[9.5px]">
                AdvOSM Road Classes
              </div>
              <div><b className="text-sky-500">A / B / C</b>: Motorway / Primary / Secondary Paved</div>
              <div><b className="text-amber-500">1 (Dashed)</b>: Unpaved Road, Ice/Seasonal Highway</div>
              <div><b className="text-orange-500">2 (Short Dash)</b>: 4x4 Track / Unpaved Service</div>
              <div><b className="text-emerald-500">5 (Dotted)</b>: Footpath / Trekking Trail Only</div>
              <div><b className="text-emerald-600">6</b>: Protected Area (National Park / Reserve)</div>
              <div><b className="text-purple-500">7 (Purple)</b>: Trans-America Trail Reference</div>
            </div>

            <div className={`p-2 rounded-lg border space-y-1 ${card}`}>
              <div className="font-bold text-rose-500 uppercase text-[9.5px]">
                Surface &amp; Crossing Warnings
              </div>
              <div><b className="text-amber-500">S2 / S3</b>: Cracks, shallow/rough ruts (&gt;1–2km)</div>
              <div><b className="text-rose-500">S4 / S5</b>: Deep ruts, boulders, impassable (&gt;500m)</div>
              <div><b className="text-amber-500">G2–G5</b>: Gravel/sand/clay to soft unimproved grass</div>
              <div><b className="text-orange-500">N2 / N3 / N4</b>: Narrow road &lt;=3m / &lt;=2m / &lt;=1m</div>
              <div><b className="text-sky-500">Ford / Weir</b>: Stream ford or underwater concrete weir</div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
