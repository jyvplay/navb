import { assessHydroplaningPoint, type HydroAssessment } from './hydroplaning';
export const KM_PER_MILE = 1.609344;
export const WEATHER_HORIZONS = [10, 25, 50, 100, 200] as const;
export const WEATHER_PROFILE_TTL_MS = 12 * 60_000;
export const MAX_WEATHER_POINTS = 30;
export const MAX_ETA_MIN = 18 * 60;
const HOUR = 3600;

export type WetRisk = 'Low' | 'Medium' | 'High' | 'Unknown';
export interface WeatherSample { lat: number; lon: number; alongKm: number; distanceKm: number; etaMin: number }
export interface AlertMatch { id: string; event: string; expires: number; flood: boolean; storm: boolean }
export interface HourlyModel {
  latitude?: number;
  longitude?: number;
  hourly?: { time?: unknown[]; rain?: unknown[]; showers?: unknown[]; temperature_2m?: unknown[]; weather_code?: unknown[] };
}
export interface WeatherCheckpoint extends WeatherSample {
  risk: WetRisk;
  past72hMm: number | null;
  past6hMm: number | null;
  recentRainIndexMm: number | null;
  arrivalHourMm: number | null;
  airTempC: number | null;
  storm: 'Official warning' | 'Model thunderstorm' | 'Model heavy rain' | null;
  alert: AlertMatch | null;
  /** Physics tier (Gallaway film + API ponding); null when model hours are incomplete. */
  hydro: HydroAssessment | null;
}
export interface WeatherHorizon { miles: typeof WEATHER_HORIZONS[number]; samples: number; modeled: number; risk: WetRisk | 'Beyond route' }
export interface WeatherRouteProfile {
  fetchedAt: number;
  startKm: number;
  endKm: number;
  checkpoints: WeatherCheckpoint[];
  horizons: WeatherHorizon[];
  officialStatus: 'checked' | 'unavailable' | 'outside';
  modelStatus: 'available' | 'partial' | 'unavailable';
  sourceLabel: string;
}

function number(value: unknown, lo: number, hi: number): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= lo && value <= hi ? value : null;
}
const rounded = (n: number | null) => n === null ? null : Math.round(n * 10) / 10;

/** Hourly amounts are for the PRECEDING hour. No missing record is interpreted as zero. */
export function assessWeatherPoint(p: WeatherSample, model: HourlyModel | undefined, alert: AlertMatch | null, nowMs: number): WeatherCheckpoint {
  const h = model?.hourly;
  const now = nowMs / 1000;
  const ref = Math.floor(now / HOUR) * HOUR;
  const encounter = now + p.etaMin * 60;
  const forecastHour = Math.ceil(encounter / HOUR) * HOUR;
  let count72 = 0, count6 = 0, total72 = 0, total6 = 0, recent = 0, past1h: number | null = null;
  const apiHours: Array<[number, number]> = [];
  let arrivalHourMm: number | null = null, airTempC: number | null = null, weatherCode: number | null = null;
  const times = new Set<number>();
  if (h && Array.isArray(h.time) && h.time.length <= 168) for (let i = 0; i < h.time.length; i++) {
    const t = number(h.time[i], ref - 4 * 86400, ref + 3 * 86400);
    if (t === null || t % HOUR || times.has(t)) continue;
    times.add(t);
    const rain = number(h.rain?.[i], 0, 500), showers = number(h.showers?.[i], 0, 500);
    const mm = rain === null || showers === null ? null : rain + showers;
    if (t === forecastHour) {
      arrivalHourMm = mm;
      airTempC = number(h.temperature_2m?.[i], -85, 65);
      weatherCode = number(h.weather_code?.[i], 0, 99);
    }
    if (mm !== null && t > ref - 72 * HOUR && t <= ref) {
      count72++; total72 += mm;
      // Recency-weighted antecedent rain. This is an exposure index, not a pavement water balance.
      recent += mm * Math.exp(-(ref - t) / (8 * HOUR));
      apiHours.push([(ref - t) / HOUR, mm]);
      if (t === ref) past1h = mm;
      if (t > ref - 6 * HOUR) { count6++; total6 += mm; }
    }
  }
  const complete = count72 === 72 && arrivalHourMm !== null;
  const stormy = Boolean(alert?.storm) || (weatherCode !== null && weatherCode >= 95);
  // Physics replaces the old exposure heuristic, which kept 'Medium' for days after rain had stopped.
  const hydro = complete ? assessHydroplaningPoint({ arrivalMmH: arrivalHourMm!, past1hMm: past1h ?? 0, apiMm: apiHours.reduce((a, [age, mm]) => a + mm * Math.pow(0.85, age / 24), 0), flood: alert?.flood, storm: stormy }) : null;
  const risk: WetRisk = alert?.flood ? 'High' : hydro ? hydro.risk : 'Unknown';
  const storm = alert?.storm ? 'Official warning' : weatherCode !== null && weatherCode >= 95 ? 'Model thunderstorm' : (arrivalHourMm ?? 0) >= 16 ? 'Model heavy rain' : null;
  return { ...p, risk, past72hMm: rounded(count72 === 72 ? total72 : null), past6hMm: rounded(count6 === 6 ? total6 : null),
    recentRainIndexMm: rounded(count72 === 72 ? recent : null), arrivalHourMm: rounded(arrivalHourMm), airTempC: rounded(airTempC), storm, alert, hydro };
}

export function summarizeWeather(points: WeatherCheckpoint[], remainingKm: number): WeatherHorizon[] {
  return WEATHER_HORIZONS.map(miles => {
    const eligible = points.filter(p => p.distanceKm <= miles * KM_PER_MILE + 0.01);
    const modeled = eligible.filter(p => p.past72hMm !== null && p.arrivalHourMm !== null).length;
    const reaches = (eligible.at(-1)?.distanceKm ?? -1) >= Math.min(remainingKm, miles * KM_PER_MILE) - 0.01;
    const risk = eligible.some(p => p.risk === 'High') ? 'High' : eligible.some(p => p.risk === 'Medium') ? 'Medium' :
      eligible.length && modeled === eligible.length && reaches ? 'Low' : 'Unknown';
    return { miles, samples: eligible.length, modeled, risk };
  });
}

/**
 * Illustration only: steady uniform sheet flow over an ideal wide pavement strip.
 * Unit discharge q=i·L, Manning q=(1/n)·h^(5/3)·sqrt(S), SI units. No ponding, rutting,
 * inlet blockage, gutters, splash, infiltration, stormwater inflow or transient storage.
 * Use only measured scenario inputs; not actual road depth or a speed calculator.
 */
export function illustrateSheetFlowMm(rainMmH: number, flowLengthM: number, crossSlopePct: number, roughness: number): number | null {
  if (number(rainMmH, 0, 250) === null || number(flowLengthM, 0.5, 100) === null || number(crossSlopePct, 0.2, 15) === null || number(roughness, 0.008, 0.15) === null) return null;
  const q = rainMmH / 3_600_000 * flowLengthM;
  return 1000 * Math.pow(q * roughness / Math.sqrt(crossSlopePct / 100), 3 / 5);
}

export function weatherProfileFresh(profile: WeatherRouteProfile | null | undefined, now = Date.now()): profile is WeatherRouteProfile {
  return Boolean(profile && profile.fetchedAt <= now + 120_000 && now - profile.fetchedAt < WEATHER_PROFILE_TTL_MS);
}
