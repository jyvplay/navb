import { GraduationCap as CollegeIcon, Martini as BarIcon, Beer as PubIcon, Music as ClubIcon, Church as WorshipIcon, School as SchoolIcon, ShoppingBag as MallIcon, Caravan as RvParkIcon, Tent as CampsiteIcon, Wrench as AutoRepairIcon, Pill as Pharmacy24Icon, Landmark as CityHallIcon } from 'lucide-react';
import React from 'react';
import {
  ArrowUp,
  ArrowUpLeft,
  ArrowUpRight,
  CornerUpLeft,
  CornerUpRight,
  Flag,
  Layers,
  LocateFixed,
  LocateOff,
  Mountain,
  Navigation,
  Plane,
  Route as RouteIcon,
  Satellite,
  Building2,
  Eye,
  Fuel,
  HeartPulse,
  ParkingSquare,
  Trees,
  TriangleAlert,
  Utensils,
  Undo2,
  Wrench,
  X,
} from 'lucide-react';
import { haversineKm, initialBearingDeg } from '../engine/continentalRouter';
import { ComputedRoute, CruiseDisplayMode, CruiseSupportState, GpsStatus, NavProgress, PoiRecord, RouteManeuver } from '../types/navigation';
import { formatCruiseFeatureMetric } from '../engine/cruiseSupport';
import { cardinal, fmtArrivalClock, fmtDist, fmtDuration, fmtEle, fmtSpeed, speedUnit, Units } from '../utils/format';

const TURN_ICON: Record<RouteManeuver['turnType'], React.ComponentType<{ className?: string }>> = {
  START: Navigation,
  STRAIGHT: ArrowUp,
  SLIGHT_LEFT: ArrowUpLeft,
  LEFT: CornerUpLeft,
  SLIGHT_RIGHT: ArrowUpRight,
  RIGHT: CornerUpRight,
  UTURN: Undo2,
  ARRIVE: Flag,
  IMG_HANDOFF: Layers,
};

interface TurnBannerProps {
  route: ComputedRoute;
  progress: NavProgress | null;
  units: Units;
  aod: boolean;
  rerouting: boolean;
  jcvOpen?: boolean;
  onToggleJcv?: () => void;
  onTap: () => void;
}

export const TurnBanner: React.FC<TurnBannerProps> = ({
  route,
  progress,
  units,
  aod,
  rerouting,
  jcvOpen,
  onToggleJcv,
  onTap,
}) => {
  const m = progress?.nextManeuver ?? route.maneuvers[1] ?? route.maneuvers[0];
  const Icon = route.kind === 'DIRECT' ? Navigation : TURN_ICON[m.turnType];
  const off = progress?.offRoute;
  const bg = aod
    ? 'bg-black border-emerald-500/50 text-emerald-400'
    : rerouting || off
      ? 'bg-gradient-to-r from-amber-600 to-orange-600 border-amber-300/60 text-white'
      : 'bg-gradient-to-r from-emerald-700 to-teal-700 border-emerald-300/40 text-white';
  const dist = progress ? fmtDist(route.kind === 'DIRECT' ? progress.remainingKm : progress.distToNextKm, units) : fmtDist(m.legDistanceKm, units);
  const iconRot = route.kind === 'DIRECT' && progress ? progress.bearingToNextDeg : 0;

  return (
    <div className={`w-full rounded-lg border px-1.5 py-1 shadow-lg ${bg}`}>
      <div className="flex items-center gap-1.5">
        <button
          onClick={onTap}
          className={`shrink-0 w-7 h-7 rounded-md flex items-center justify-center ${aod ? '' : 'bg-black/25'}`}
        >
          {rerouting ? (
            <RouteIcon className="w-4 h-4 animate-pulse" />
          ) : (
            <span style={{ transform: `rotate(${iconRot}deg)` }} className="inline-flex">
              <Icon className="w-4 h-4" />
            </span>
          )}
        </button>
        <button onClick={onTap} className="min-w-0 flex-1 text-left">
          <div className="flex items-center gap-1 leading-none">
            <span className="text-[13.5px] font-extrabold tabular-nums">
              {rerouting ? 'Rerouting…' : dist}
            </span>
            {m.exitRef && !aod && (
              <span className="px-1 py-0.2 rounded bg-yellow-300 text-black text-[7.5px] font-black shrink-0">
                EX {m.exitRef}
              </span>
            )}
            {m.speedLimitKmh && !aod && route.kind !== 'DIRECT' && (
              <span className="ml-auto px-1 py-0.2 rounded bg-white text-black text-[7.5px] font-black border border-zinc-400 tabular-nums shrink-0">
                LIM {units === 'imperial' ? Math.round((m.speedLimitKmh * 0.621371) / 5) * 5 : m.speedLimitKmh}
              </span>
            )}
            {m.shieldRef && !aod && (
              <span className="px-1 py-0.2 rounded bg-blue-900/90 border border-white/60 text-white text-[7.5px] font-black no-trunc max-w-[44px]">
                {m.shieldRef}
              </span>
            )}
          </div>
          <div className="text-[9px] font-semibold leading-tight no-trunc opacity-95 mt-0.5">
            {rerouting
              ? 'Keeping current route until the new one is ready'
              : off
              ? `Off route ${fmtDist(progress!.crossTrackM / 1000, units)} — tap to reroute`
              : route.kind === 'DIRECT' && progress
                ? `${route.destLabel} • ${progress.bearingToNextDeg}° ${cardinal(progress.bearingToNextDeg)}`
                : m.turnType === 'ARRIVE'
                  ? `Arrive: ${m.nodeName}`
                  : m.signboardDest || m.roadName}
          </div>
        </button>
        {onToggleJcv && route.kind !== 'DIRECT' && !aod && (
          <button
            onClick={onToggleJcv}
            title="Toggle Garmin Junction View"
            className={`shrink-0 px-1.5 py-1 rounded text-[8px] font-black border ${
              jcvOpen
                ? 'bg-yellow-300 text-black border-yellow-200'
                : 'bg-black/35 text-emerald-100 border-white/30 hover:bg-black/50'
            }`}
          >
            JCV
          </button>
        )}
      </div>
    </div>
  );
};

interface DataStripProps {
  speedMps: number;
  progress: NavProgress | null;
  eleM: number;
  units: Units;
  aod: boolean;
  isLight?: boolean;
  largeText?: boolean;
  orientation?: 'HORIZONTAL' | 'VERTICAL';
  /** Altimeter trend over the configured window + ascent/descent since last confirmed valley/crest. */
  altTrend?: {
    trend: 'UP' | 'DOWN' | 'FLAT';
    deltaM: number;
    windowMi: number;
    sinceExtremumM?: number;
    extremumKind?: 'VALLEY' | 'CREST' | null;
  } | null;
}

export const DataStrip: React.FC<DataStripProps> = ({
  speedMps,
  progress,
  eleM,
  units,
  aod,
  isLight = false,
  largeText = false,
  orientation = 'HORIZONTAL',
  altTrend = null,
}) => {
  const trendGlyph = altTrend?.trend === 'UP' ? '↗' : altTrend?.trend === 'DOWN' ? '↘' : '→';
  const trendColor = altTrend?.trend === 'UP' ? 'text-emerald-400' : altTrend?.trend === 'DOWN' ? 'text-sky-400' : aod ? 'text-emerald-600' : 'text-zinc-400';
  const excM = altTrend?.sinceExtremumM ?? 0;
  const excVal = units === 'metric' ? Math.round(excM) : Math.round(excM * 3.28084);
  const excUnit = units === 'metric' ? 'm' : 'ft';
  const excSign = excVal > 0 ? '+' : '';
  const excLabel = altTrend?.extremumKind === 'VALLEY' ? 'vly' : altTrend?.extremumKind === 'CREST' ? 'crst' : 'net';
  const altimeter = (
    <div
      className="flex flex-col items-center justify-center py-1 leading-none"
      aria-label={`Altitude ${fmtEle(eleM, units)}, trend ${altTrend?.trend ?? 'unknown'} over ${altTrend?.windowMi ?? 2} miles, ${excSign}${excVal} ${excUnit} from last ${excLabel}`}
      data-altimeter
    >
      <span className={`${largeText ? 'text-[8.5px]' : 'text-[7.5px]'} font-bold tracking-wider ${aod ? 'text-emerald-600' : isLight ? 'text-slate-500' : 'text-zinc-400'}`}>ALT {altTrend ? `${altTrend.windowMi}mi` : ''}</span>
      <span className={`${largeText ? 'text-[11px]' : 'text-[9.5px]'} font-extrabold tabular-nums whitespace-nowrap ${aod ? 'text-emerald-400' : isLight ? 'text-slate-900' : 'text-white'}`}>
        {fmtEle(eleM, units)} <span className={trendColor}>{trendGlyph}</span>
      </span>
      <span
        data-alt-extremum
        className={`mt-0.5 text-[7px] font-bold tabular-nums whitespace-nowrap ${
          excVal > 0 ? 'text-emerald-400' : excVal < 0 ? 'text-sky-400' : aod ? 'text-emerald-700' : 'text-zinc-400'
        }`}
      >
        {excSign}{excVal} {excUnit} {excLabel}
      </span>
    </div>
  );
  const cell = 'flex flex-col items-center justify-center leading-none';
  const lbl = `${largeText ? 'text-[8.5px]' : 'text-[7.5px]'} font-bold tracking-wider ${
    aod ? 'text-emerald-600' : isLight ? 'text-slate-500' : 'text-zinc-400'
  }`;
  const val = `${largeText ? 'text-[13px]' : 'text-[11.5px]'} font-extrabold tabular-nums ${
    aod ? 'text-emerald-400' : isLight ? 'text-slate-900' : 'text-white'
  }`;
  const containerCls = aod
    ? 'bg-black border-emerald-900'
    : isLight
      ? 'bg-white/95 border-slate-300 shadow-md backdrop-blur'
      : 'bg-zinc-950/90 border-zinc-700/80 backdrop-blur';
  const divBorder = isLight && !aod ? 'border-slate-200' : 'border-zinc-700/60';
  const values = [
    { label: speedUnit(units).toUpperCase(), value: fmtSpeed(speedMps, units) },
    { label: progress ? 'TO DEST' : 'ELEV', value: progress ? fmtDist(progress.remainingKm, units) : fmtEle(eleM, units) },
    { label: progress ? 'ARRIVE' : 'ETE', value: progress ? (progress.etaMin > 1440 ? fmtDuration(progress.etaMin) : fmtArrivalClock(progress.etaMin)) : '--' },
  ];
  if (orientation === 'VERTICAL') {
    return (
      <div className={`w-[68px] rounded-lg border px-1 py-1 ${containerCls}`} aria-label="Navigation metrics">
        {values.map((item, index) => (
          <div key={item.label} className={`flex flex-col items-center justify-center py-1 leading-none ${index > 0 ? `border-t ${divBorder}` : ''}`}>
            <span className={lbl}>{item.label}</span>
            <span className={`${val} ${largeText ? 'text-[11px]' : 'text-[9.5px]'} whitespace-nowrap`}>{item.value}</span>
          </div>
        ))}
        <div className={`border-t ${divBorder}`}>{altimeter}</div>
      </div>
    );
  }
  return (
    <div className={`grid grid-cols-3 rounded-lg border py-1 ${containerCls}`}>
      <div className={cell}>
        <span className={lbl}>{speedUnit(units).toUpperCase()}</span>
        <span className={val}>{fmtSpeed(speedMps, units)}</span>
      </div>
      <div className={`${cell} border-x ${divBorder}`}>
        <span className={lbl}>{progress ? 'TO DEST' : 'ELEV'}</span>
        <span className={val}>{progress ? fmtDist(progress.remainingKm, units) : fmtEle(eleM, units)}</span>
      </div>
      <div className={cell}>
        <span className={lbl}>{progress ? 'ARRIVE' : 'ETE'}</span>
        <span className={val}>{progress ? (progress.etaMin > 1440 ? fmtDuration(progress.etaMin) : fmtArrivalClock(progress.etaMin)) : '--'}</span>
      </div>
      <div className={`col-span-3 border-t ${divBorder}`}>{altimeter}</div>
    </div>
  );
};

interface GpsChipProps {
  status: GpsStatus;
  simulated?: boolean;
  accuracyM: number;
  blackout: boolean;
  aod: boolean;
  onTap: () => void;
}

export const GpsChip: React.FC<GpsChipProps> = ({ status, simulated, accuracyM, blackout, aod, onTap }) => {
  let text = 'GPS';
  let cls = 'bg-zinc-900/90 border-zinc-600 text-zinc-300';
  let Icon: React.ComponentType<{ className?: string }> = Satellite;
  if (simulated) {
    text = 'SIM';
    cls = 'bg-fuchsia-950/90 border-fuchsia-500/70 text-fuchsia-200';
  } else if (blackout) {
    text = `DR ±${Math.round(accuracyM)}m`;
    cls = 'bg-orange-950/90 border-orange-500/70 text-orange-300';
    Icon = LocateOff;
  } else if (status === 'tracking') {
    text = `±${Math.round(accuracyM)}m`;
    cls = accuracyM <= 15 ? 'bg-emerald-950/90 border-emerald-500/70 text-emerald-300' : 'bg-lime-950/90 border-lime-500/70 text-lime-300';
    Icon = LocateFixed;
  } else if (status === 'requesting') {
    text = 'GPS…';
    cls = 'bg-sky-950/90 border-sky-500/70 text-sky-300 animate-pulse';
  } else if (status === 'stale') {
    text = `DR ±${Math.round(accuracyM)}m`;
    cls = 'bg-amber-950/90 border-amber-500/70 text-amber-300';
    Icon = LocateOff;
  } else if (status === 'denied' || status === 'insecure' || status === 'unavailable' || status === 'error') {
    text = 'NO GPS';
    cls = 'bg-red-950/90 border-red-500/70 text-red-300';
    Icon = LocateOff;
  }
  if (aod) cls = 'bg-black border-emerald-600/60 text-emerald-400';
  return (
    <button onClick={onTap} aria-label={simulated ? 'Simulated location (not GPS)' : 'Location controls'} className={`pointer-events-auto px-1.5 py-0.5 rounded-full border text-[9px] font-mono font-bold flex items-center gap-0.5 ${cls}`}>
      <Icon className="w-2.5 h-2.5" />
      <span>{text}</span>
    </button>
  );
};

interface PoiCardProps {
  poi: PoiRecord;
  userLat: number;
  userLon: number;
  units: Units;
  isLight?: boolean;
  onGoTo: () => void;
  onRoute: () => void;
  onClose: () => void;
}

const POI_ICON: Record<PoiRecord['kind'], React.ComponentType<{ className?: string }>> = {
  city: Navigation,
  capital: Flag,
  peak: Mountain,
  pass: Mountain,
  airport: Plane,
  park: Trees,
  hazard: TriangleAlert,
  trek: Flag,
  fuel: Fuel,
  food: Utensils,
  emergency: HeartPulse,
  service: Wrench,
  viewpoint: Eye,
  trailhead: Trees,
  landmark: Building2,
  parking: ParkingSquare,
  college: CollegeIcon,
  bar: BarIcon,
  pub: PubIcon,
  nightclub: ClubIcon,
  worship: WorshipIcon,
  school: SchoolIcon,
  mall: MallIcon,
  rvpark: RvParkIcon,
  campsite: CampsiteIcon,
  autorepair: AutoRepairIcon,
  pharmacy24: Pharmacy24Icon,
  cityhall: CityHallIcon,
};

export const PoiCard: React.FC<PoiCardProps> = ({ poi, userLat, userLon, units, isLight = false, onGoTo, onRoute, onClose }) => {
  const d = haversineKm(userLat, userLon, poi.lat, poi.lon);
  const b = Math.round(initialBearingDeg(userLat, userLon, poi.lat, poi.lon));
  const Icon = POI_ICON[poi.kind];
  return (
    <div
      className={`rounded-lg border shadow-2xl p-1.5 space-y-1 backdrop-blur ${
        isLight ? 'bg-white/95 border-slate-300 text-slate-900' : 'bg-zinc-950/95 border-zinc-600/80 text-white'
      }`}
    >
      <div className="flex items-start gap-1.5">
        <div className="w-6 h-6 rounded-md bg-gradient-to-br from-fuchsia-500 to-rose-500 flex items-center justify-center shrink-0">
          <Icon className="w-3.5 h-3.5 text-white" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[11.5px] font-extrabold leading-tight no-trunc">{poi.name}</div>
          <div className={`text-[9px] leading-tight no-trunc ${isLight ? 'text-slate-500' : 'text-zinc-400'}`}>{poi.sub}</div>
        </div>
        <button
          onClick={onClose}
          aria-label="Close"
          className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${
            isLight ? 'bg-slate-200 text-slate-800' : 'bg-zinc-800 text-zinc-300'
          }`}
        >
          <X className="w-3 h-3" />
        </button>
      </div>
      <div className="text-[9.5px] font-mono text-amber-500 font-bold tabular-nums">
        {fmtDist(d, units)} • {b}° {cardinal(b)}
      </div>
      <div className="grid grid-cols-2 gap-1">
        <button onClick={onGoTo} className="py-1 rounded-md bg-sky-600 hover:bg-sky-500 text-white text-[9.5px] font-extrabold">
          GO TO
        </button>
        <button onClick={onRoute} className="py-1 rounded-md bg-fuchsia-600 hover:bg-fuchsia-500 text-white text-[9.5px] font-extrabold">
          ROUTE
        </button>
      </div>
    </div>
  );
};

interface CruiseSupportStripProps {
  cruise: CruiseSupportState;
  displayMode: CruiseDisplayMode;
  units: Units;
  isLight?: boolean;
  onCycleDisplayMode: () => void;
}

/** Heading compass: needle shows north relative to travel direction; tap to re-center / follow. */
export const CompassBadge: React.FC<{ headingDeg: number; glass: string; onTap: () => void }> = ({ headingDeg, glass, onTap }) => {
  const h = ((Math.round(headingDeg) % 360) + 360) % 360;
  return (
    <button onClick={onTap} aria-label={`Compass heading ${h} degrees ${cardinal(h)}`} title={`${h}° ${cardinal(h)} — tap to re-center`}
      className={`relative w-7 h-7 rounded-full border flex items-center justify-center shadow ${glass}`}>
      <svg viewBox="0 0 28 28" className="absolute inset-0 w-full h-full" style={{ transform: `rotate(${-h}deg)`, transition: 'transform 120ms linear' }}>
        <polygon points="14,3 17.2,14 14,12.2 10.8,14" fill="#ef4444" />
        <polygon points="14,25 17.2,14 14,15.8 10.8,14" fill="#cbd5e1" />
        <text x="14" y="8.2" fontSize="4.2" fontWeight="800" textAnchor="middle" fill="#fff" style={{ pointerEvents: 'none' }}>N</text>
      </svg>
      <span className="relative text-[6.5px] font-black tabular-nums leading-none mt-[15px]">{cardinal(h)}</span>
    </button>
  );
};

/** Terrain/Eco-cruise status: minimized "i" by default. The full card is a bottom overlay (see WatchApp) so it can never push the HUD off-screen. */
export const TerrainInfoTip: React.FC<{
  cruise: CruiseSupportState; isLight?: boolean; open: boolean; onToggle: () => void;
}> = ({ cruise, isLight = false, open, onToggle }) => {
  if (!cruise.enabled) return null;
  const cue = cruise.phase === 'CRUISE_NOW_PEAK' ? 'CREST' : cruise.phase === 'ACCEL_NOW_VALLEY' ? 'VALLEY' : null;
  const tone = cue === 'CREST' ? 'bg-emerald-600 border-emerald-300 text-white animate-pulse' : cue === 'VALLEY' ? 'bg-sky-600 border-sky-300 text-white animate-pulse'
    : isLight ? 'bg-white/95 border-slate-300 text-slate-700' : 'bg-zinc-950/90 border-zinc-600 text-zinc-200';
  return (
    <div className="space-y-1 min-w-0">
      <button onClick={onToggle} aria-expanded={open} aria-label="Terrain and Eco Cruise info" title="Terrain / Eco Cruise status"
        className={`h-6 min-w-6 px-1.5 rounded-full border text-[10px] font-black italic flex items-center justify-center gap-1 shadow ${tone}`}>
        <span>i</span>{cue && <span className="not-italic text-[7.5px] tracking-wide">{cue}</span>}
      </button>
    </div>
  );
};

export const CruiseSupportStrip: React.FC<CruiseSupportStripProps> = ({
  cruise,
  displayMode,
  units,
  isLight = false,
  onCycleDisplayMode,
}) => {
  if (!cruise.enabled) return null;
  const isPeakNow = cruise.phase === 'CRUISE_NOW_PEAK';
  const isValleyNow = cruise.phase === 'ACCEL_NOW_VALLEY';
  const cls = isPeakNow
    ? 'bg-emerald-600 border-emerald-300 text-white animate-pulse'
    : isValleyNow
      ? 'bg-sky-600 border-sky-300 text-white animate-pulse'
      : isLight
        ? 'bg-white/95 border-slate-300 text-slate-900 shadow'
        : 'bg-zinc-950/90 border-zinc-700/80 text-zinc-100 backdrop-blur';

  const target =
    cruise.phase === 'CRUISE_NOW_PEAK' || cruise.phase === 'APPROACHING_PEAK'
      ? cruise.nextPeak
        ? formatCruiseFeatureMetric(cruise.nextPeak, 'PEAK', displayMode, units)
        : cruise.subline
      : cruise.phase === 'ACCEL_NOW_VALLEY' || cruise.phase === 'APPROACHING_VALLEY'
        ? cruise.nextValley
          ? formatCruiseFeatureMetric(cruise.nextValley, 'VALLEY', displayMode, units)
          : cruise.subline
        : cruise.subline;

  const secondary =
    cruise.nextPeak && cruise.nextValley
      ? cruise.phase === 'APPROACHING_PEAK' || cruise.phase === 'CRUISE_NOW_PEAK'
        ? `Next ${formatCruiseFeatureMetric(cruise.nextValley, 'VALLEY', displayMode === 'ALL' ? 'TIME' : displayMode, units)}`
        : `Next ${formatCruiseFeatureMetric(cruise.nextPeak, 'PEAK', displayMode === 'ALL' ? 'TIME' : displayMode, units)}`
      : null;

  const eleBadge =
    cruise.elevationSource === 'USGS_3DEP_30M'
      ? 'USGS 3DEP'
      : cruise.elevationSource === 'SRTM_HGT'
      ? 'SRTM'
      : cruise.elevationSource === 'TERRARIUM_DEM'
        ? 'SRTM/NED'
        : cruise.elevationSource === 'COPERNICUS_DEM_90M'
          ? 'DEM 90m'
          : cruise.elevationSource === 'HYPSOMETRIC_MODEL'
            ? 'EST ONLY'
            : 'NO DEM';

  return (
    <button
      onClick={onCycleDisplayMode}
      title="Tap to cycle Time / Distance To / Remaining Distance / All"
      className={`w-full text-left rounded-lg border px-2 py-0.5 space-y-0.5 ${cls}`}
    >
      <div className="flex items-center justify-between gap-1 text-[8.5px] font-extrabold leading-tight">
        <span className="no-trunc">{cruise.headline}</span>
        <span className="shrink-0 font-mono px-1 py-0.2 rounded bg-black/25 text-[7.5px]">
          {cruise.currentGradePct >= 0 ? '+' : ''}
          {cruise.currentGradePct}% • {eleBadge}
        </span>
      </div>
      <div className="flex items-center justify-between gap-1.5">
        <div className="min-w-0 flex-1">
          <div className="text-[9px] font-bold tabular-nums leading-tight truncate">
            {target}
          </div>
          {secondary && (
            <div className="text-[8px] opacity-80 tabular-nums leading-tight no-trunc">
              {secondary} • {displayMode}
            </div>
          )}
        </div>
        {cruise.gradeSpark && cruise.gradeSpark.length >= 4 && (
          <svg
            viewBox="0 0 48 16"
            className="w-12 h-4 shrink-0 rounded bg-black/25 border border-white/15"
            aria-label="Upcoming elevation profile"
          >
            <polyline
              fill="none"
              stroke={isPeakNow ? '#fde047' : isValleyNow ? '#bae6fd' : '#34d399'}
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={cruise.gradeSpark
                .map((v, i) => `${((i / (cruise.gradeSpark!.length - 1)) * 44 + 2).toFixed(1)},${(14 - v * 11).toFixed(1)}`)
                .join(' ')}
            />
          </svg>
        )}
      </div>
    </button>
  );
};

interface F1TelemetryHudProps {
  rpm: number;
  rpmFrac: number;
  gearLabel: string;
  throttle: number; // 0..1
  brake: number; // 0..1
  instMpg: number;
  mpgUnit: 'MPG' | 'MPGe';
  speedMps: number;
  vehicleName: string;
  aod: boolean;
  onTapVehicle?: () => void;
}

/**
 * Formula 1 TV-broadcast-style compact telemetry halo for the main watch screen:
 * curved RPM tachometer arc + shift LEDs, gear, animated green THROTTLE / red BRAKE bars,
 * and animated instantaneous MPG/MPGe (modeled from vehicle EPA specs, speed & grade).
 */
export const F1TelemetryHud: React.FC<F1TelemetryHudProps> = ({
  rpm,
  rpmFrac,
  gearLabel,
  throttle,
  brake,
  instMpg,
  mpgUnit,
  speedMps,
  vehicleName,
  aod,
  onTapVehicle,
}) => {
  if (aod) return null;
  const clampedRpm = Math.max(0, Math.min(1, rpmFrac));
  const thrPct = Math.round(Math.max(0, Math.min(1, throttle)) * 100);
  const brkPct = Math.round(Math.max(0, Math.min(1, brake)) * 100);
  const mach = speedMps / 343;
  // Semi-circular arc (radius 22, circumference half-arc ≈ 69.1)
  const arcLen = 69.1;
  const dashOffset = arcLen * (1 - clampedRpm);
  const rpmStroke = clampedRpm > 0.88 ? '#d946ef' : clampedRpm > 0.72 ? '#ef4444' : clampedRpm > 0.5 ? '#f59e0b' : '#22c55e';
  const mpgBarPct = Math.min(100, Math.max(4, Math.round((instMpg / (mpgUnit === 'MPGe' ? 150 : 60)) * 100)));

  return (
    <div
      data-f1-telemetry
      title={`${vehicleName} · Modeled F1-style telemetry (not an OBD-II sensor)`}
      className="rounded-lg border border-zinc-700/90 bg-zinc-950/90 px-1.5 py-1 shadow-xl backdrop-blur-md text-white select-none"
      style={{ width: 118 }}
    >
      {/* Top row: F1 curved RPM arc + shift LEDs + Gear */}
      <div className="flex items-center gap-1.5">
        <div className="relative w-[52px] h-[30px] shrink-0">
          <svg viewBox="0 0 56 32" className="w-full h-full overflow-visible" aria-label={`RPM ${rpm}, Gear ${gearLabel}`}>
            <path d="M 6 28 A 22 22 0 0 1 50 28" fill="none" stroke="rgba(63,63,70,0.8)" strokeWidth="4.5" strokeLinecap="round" />
            <path
              d="M 6 28 A 22 22 0 0 1 50 28"
              fill="none"
              stroke={rpmStroke}
              strokeWidth="4.5"
              strokeLinecap="round"
              strokeDasharray={arcLen}
              strokeDashoffset={dashOffset}
              style={{ transition: 'stroke-dashoffset 80ms linear, stroke 120ms ease' }}
            />
            {/* 9 F1 Shift LEDs along upper bezel */}
            {Array.from({ length: 9 }, (_, i) => {
              const frac = (i + 1) / 9;
              const lit = clampedRpm >= frac - 0.04;
              const ledColor = i < 3 ? '#22c55e' : i < 6 ? '#ef4444' : '#c084fc';
              return (
                <circle
                  key={i}
                  cx={12 + i * 4}
                  cy={3.2}
                  r={1.35}
                  fill={lit ? ledColor : 'rgba(63,63,70,0.75)'}
                />
              );
            })}
            <text x="28" y="21" textAnchor="middle" fill="#ffffff" fontSize="11" fontWeight="900" fontFamily="ui-monospace, monospace">
              {gearLabel}
            </text>
            <text x="28" y="29.5" textAnchor="middle" fill="#a1a1aa" fontSize="5.4" fontWeight="800" fontFamily="ui-monospace, monospace">
              {rpm >= 1000 ? `${(rpm / 1000).toFixed(1)}k` : `${rpm}`}
            </text>
          </svg>
        </div>

        {/* Right column: MPG + Mach / Vehicle trigger */}
        <div className="min-w-0 flex-1 space-y-0.5 leading-none">
          <div className="flex items-baseline justify-between gap-0.5 tabular-nums">
            <span className="text-[6.5px] font-black tracking-wider text-zinc-400">{mpgUnit}</span>
            <span className="text-[10.5px] font-black text-cyan-300">{instMpg}</span>
          </div>
          <div className="h-1 w-full rounded-full bg-zinc-800 overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-amber-500 via-emerald-400 to-cyan-400"
              style={{ width: `${mpgBarPct}%`, transition: 'width 120ms linear' }}
            />
          </div>
          {mach >= 0.45 ? (
            <div className="text-[7px] font-black tracking-wider text-fuchsia-300 tabular-nums">
              MACH {mach.toFixed(2)}
            </div>
          ) : (
            <button
              type="button"
              onClick={onTapVehicle}
              className="block w-full truncate text-left text-[6.5px] font-bold text-zinc-400 hover:text-white"
              title="Tap to change vehicle silhouette"
            >
              {vehicleName}
            </button>
          )}
        </div>
      </div>

      {/* Bottom: F1 TV Broadcast THROTTLE (green) & BRAKE (red) bars */}
      <div className="mt-1 grid grid-cols-2 gap-1 text-[6.5px] font-black tracking-wider tabular-nums">
        <div>
          <div className="flex justify-between text-emerald-400">
            <span>THR</span>
            <span>{thrPct}%</span>
          </div>
          <div className="h-1.5 rounded-sm bg-zinc-800 overflow-hidden border border-zinc-700/60">
            <div
              className="h-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.85)]"
              style={{ width: `${thrPct}%`, transition: 'width 70ms linear' }}
            />
          </div>
        </div>
        <div>
          <div className="flex justify-between text-rose-400">
            <span>BRK</span>
            <span>{brkPct}%</span>
          </div>
          <div className="h-1.5 rounded-sm bg-zinc-800 overflow-hidden border border-zinc-700/60">
            <div
              className="h-full bg-rose-500 shadow-[0_0_6px_rgba(244,63,94,0.9)]"
              style={{ width: `${brkPct}%`, transition: 'width 70ms linear' }}
            />
          </div>
        </div>
      </div>
    </div>
  );
};
