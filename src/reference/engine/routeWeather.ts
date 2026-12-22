import type { ComputedRoute } from '../types/navigation';
import { fetchBoundedJson, routeDistanceIndex } from './routingSupport';
import { isAppOffline } from './offlineMode';
import { KM_PER_MILE, MAX_ETA_MIN, WEATHER_HORIZONS, summarizeWeather, weatherProfileFresh, type WeatherCheckpoint, type WeatherSample, type WeatherRouteProfile } from './weatherRisk';

function etaAt(route: ComputedRoute, km: number): number {
  const steps = route.maneuvers;
  let lo = 0, hi = steps.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (steps[mid].cumulativeDistanceKm <= km) lo = mid; else hi = mid;
  }
  const a = steps[lo], b = steps[hi];
  if (a && b && a.etaMinutes >= 0 && b.etaMinutes >= a.etaMinutes && b.etaMinutes > 0 && b.cumulativeDistanceKm > a.cumulativeDistanceKm && km >= a.cumulativeDistanceKm && km <= b.cumulativeDistanceKm) {
    return a.etaMinutes + (b.etaMinutes - a.etaMinutes) * (km - a.cumulativeDistanceKm) / (b.cumulativeDistanceKm - a.cumulativeDistanceKm);
  }
  return Math.max(0, route.totalDurationMin) * km / route.totalDistanceKm;
}

/** Bounded check points on the actual selected polyline, not a cone or a straight line to the destination. */
export function buildWeatherSamples(route: ComputedRoute, progressKm: number): WeatherSample[] {
  const last = (route.pointCount - 1) * 4;
  const length = Math.min(route.totalDistanceKm, route.polyline[last + 3]);
  if (route.kind === 'DIRECT' || route.pointCount < 2 || !Number.isFinite(length) || length <= 0 || !Number.isFinite(progressKm)) return [];
  const start = Math.min(length, Math.max(0, progressKm));
  const lengthMi = Math.min(200, (length - start) / KM_PER_MILE);
  const dist = new Set<number>([0, lengthMi]);
  for (let j = 5; j < lengthMi; j += j < 50 ? 5 : 10) dist.add(j);
  for (const j of WEATHER_HORIZONS) if (j <= lengthMi) dist.add(j);
  const initialEta = etaAt(route, start);
  return [...dist].sort((a,b) => a-b).map(mi => {
    const km = start + mi * KM_PER_MILE;
    let i = routeDistanceIndex(route.polyline, route.pointCount, km);
    if (route.polyline[i * 4 + 3] < km && i + 1 < route.pointCount) i++;
    const a = Math.max(0, i - 1) * 4, b = Math.min(route.pointCount - 1, i) * 4;
    const u = route.polyline[b + 3] <= route.polyline[a + 3] ? 0 : Math.max(0, Math.min(1, (km - route.polyline[a + 3]) / (route.polyline[b + 3] - route.polyline[a + 3])));
    const dLon = ((route.polyline[b + 1] - route.polyline[a + 1] + 540) % 360) - 180;
    return {
      lat: route.polyline[a] + u * (route.polyline[b] - route.polyline[a]),
      lon: ((route.polyline[a + 1] + u * dLon + 540) % 360) - 180,
      alongKm: km, distanceKm: km - start, etaMin: Math.max(0, etaAt(route, km) - initialEta),
    };
  }).filter(p => Number.isFinite(p.etaMin) && p.etaMin <= MAX_ETA_MIN);
}

export async function fetchForwardRouteWeather(request: { route: ComputedRoute; progressKm: number; signal?: AbortSignal }): Promise<WeatherRouteProfile | null> {
  if (isAppOffline()) return null;
  const { route, signal } = request;
  const samples = buildWeatherSamples(route, request.progressKm);
  if (!samples.length) return null;
  const { data } = await fetchBoundedJson<Omit<WeatherRouteProfile, 'startKm' | 'endKm' | 'horizons'>>('/api/route-weather', {
    method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(samples), signal,
  }, 48_000, 15_000);
  const startKm = samples[0].alongKm;
  return { ...data, startKm, endKm: samples.at(-1)!.alongKm, horizons: summarizeWeather(data.checkpoints, route.totalDistanceKm - startKm) };
}

export function nextWeatherNotices(profile: WeatherRouteProfile | null, progressKm = 0): { storm?: WeatherCheckpoint; wet?: WeatherCheckpoint } {
  if (isAppOffline() || !weatherProfileFresh(profile)) return {};
  const valid = profile.checkpoints.filter(p => p.alongKm + 0.25 >= progressKm);
  // Serious storm = official warning or modeled thunderstorm/heavy rain; hydroplaning prefers the first High point.
  return { storm: valid.find(p => p.storm), wet: valid.find(p => p.risk === 'High') ?? valid.find(p => p.risk === 'Medium') };
}
