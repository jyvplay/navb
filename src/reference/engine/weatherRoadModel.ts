import type { RoadSurfaceCondition } from '../types/navigation';
import { isAppOffline } from './offlineMode';
import { fetchBoundedJson } from './routingSupport';
export { fetchForwardRouteWeather } from './routeWeather';

export type WeatherVisualMode = 'AUTO' | 'CLEAR_DAY' | 'CLEAR_NIGHT' | 'CLOUDY' | 'RAIN' | 'SNOW' | 'HAIL' | 'OFF';

export interface ActiveWeatherVisual {
  kind: 'CLEAR_DAY' | 'CLEAR_NIGHT' | 'CLOUDY' | 'RAIN' | 'SNOW' | 'HAIL' | 'OFF';
  isDay: boolean;
  cloudPct: number;
  precipIntensity: number; // 0..1
  /** Open-Meteo precipitation converted to mm/h (model value for the current interval, not a gauge). */
  precipMmH?: number | null;
  tempC: number | null;
  windKmh: number;
  label: string;
  source: 'OPEN_METEO_LIVE' | 'USER_OVERRIDE' | 'OFF';
  fetchedAt?: number;
  validAt?: number;
  location?: { lat: number; lon: number };
}

export const WEATHER_MODE_KEY = 'watchnav.weather-visual-mode.v1';

export const WEATHER_MODE_OPTIONS: Array<{ id: WeatherVisualMode; label: string }> = [
  { id: 'AUTO', label: 'Live weather' },
  { id: 'OFF', label: 'Off' },
];

export function readWeatherVisualMode(): WeatherVisualMode {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(WEATHER_MODE_KEY) : null;
    if (raw === 'OFF') return 'OFF';
    // Retire old manual rain/snow/hail preferences; they were visual simulations, not observations.
    if (raw === 'AUTO') return 'AUTO';
  } catch { /* ignore */ }
  return 'AUTO';
}

export function writeWeatherVisualMode(mode: WeatherVisualMode): void {
  try { localStorage.setItem(WEATHER_MODE_KEY, mode === 'OFF' ? 'OFF' : 'AUTO'); } catch { /* ignore */ }
}

export function conditionMeta(condition: RoadSurfaceCondition): { label: string; short: string; color: string; detail: string } {
  switch (condition) {
    case 'DRY': return { label: 'Dry (forecast estimate)', short: 'DRY', color: '#22c55e', detail: 'Not a pavement sensor reading' };
    case 'DAMP': return { label: 'Damp (estimated)', short: 'DAMP', color: '#a3e635', detail: 'Estimated from weather data' };
    case 'WET': return { label: 'Wet risk (estimated)', short: 'WET', color: '#38bdf8', detail: 'Verify locally' };
    case 'STANDING_WATER': return { label: 'Standing-water risk', short: 'WATER', color: '#0ea5e9', detail: 'Model estimate; verify conditions' };
    case 'SLUSH': return { label: 'Slush risk', short: 'SLUSH', color: '#c4b5fd', detail: 'Model estimate; verify conditions' };
    case 'ICE_RISK': return { label: 'Ice risk (estimated)', short: 'ICE', color: '#93c5fd', detail: 'Not a road-surface measurement' };
    case 'SNOW_COVERED': return { label: 'Snow risk (estimated)', short: 'SNOW', color: '#e2e8f0', detail: 'Not a road-surface measurement' };
  }
}

export type RadarProvider = 'mrms' | 'rainviewer';
export const RADAR_EPOCH_MS = 5 * 60_000;
export const RADAR_MAX_AGE_MS = 18 * 60_000;
/** Native provider ceilings: IEM MRMS tile cache z≤9 (1 km product), RainViewer free tier z≤7. Deeper map zooms crop the ceiling tile. */
export const RADAR_PROVIDER_MAX_ZOOM: Readonly<Record<RadarProvider, number>> = { mrms: 9, rainviewer: 7 };
/** Radar tiles per 2D view. The radar memory pool must hold every visible tile twice (current + previous frame). */
export const RADAR_VIEW_TILE_BUDGET = { compact: 6, standard: 12 } as const;
type RadarFrame = { provider: RadarProvider; validAt: number; base: string };
const frames: Partial<Record<RadarProvider, RadarFrame>> = {};
/** Frame shown before the latest one. Its decoded tiles stay drawable until the newer tile decodes, so a frame
 *  change swaps tiles in place instead of blanking the overlay. Both frames still obey RADAR_MAX_AGE_MS. */
const previousFrames: Partial<Record<RadarProvider, RadarFrame>> = {};
function setFrame(next: RadarFrame): void {
  const cur = frames[next.provider];
  if (cur && cur.validAt === next.validAt && cur.base === next.base) return;
  if (cur) previousFrames[next.provider] = cur;
  frames[next.provider] = next;
}
const pending: Partial<Record<RadarProvider, Promise<RadarFrame | null>>> = {};
const attempted: Partial<Record<RadarProvider, number>> = {};

export function validRadarTime(at: number, now = Date.now()): boolean {
  return Number.isFinite(at) && at <= now + 120_000 && at >= now - RADAR_MAX_AGE_MS;
}

/** Generalized provider window, not proof of radar coverage inside the rectangle. */
export function isNexradConus(lat: number, lon: number): boolean {
  return lat >= 22 && lat <= 51 && lon >= -127 && lon <= -64;
}
const currentRadar = (provider: RadarProvider) => {
  const frame = frames[provider];
  return !isAppOffline() && frame && validRadarTime(frame.validAt) ? frame : null;
};
const previousRadar = (provider: RadarProvider) => {
  const frame = previousFrames[provider];
  return !isAppOffline() && frame && validRadarTime(frame.validAt) ? frame : null;
};
/** Test hook: install provider frames without network (keeps the same previous-frame semantics). */
export function __setRadarFramesForTest(next: RadarFrame[]): void { for (const frame of next) setFrame(frame); }
export function radarEpoch(): string {
  return `${currentRadar('mrms')?.validAt ?? 0}:${currentRadar('rainviewer')?.validAt ?? 0}`;
}

/** Refreshes the centre provider and, when the view can straddle the CONUS window, the other provider too, so an
 *  edge tile never asks for a provider without a frame. Returns the centre provider's frame. */
export async function refreshRadarFramePath(lat = 39.76, lon = -105.22, spanDeg = 0): Promise<RadarFrame | null> {
  const centre: RadarProvider = isNexradConus(lat, lon) ? 'mrms' : 'rainviewer';
  const margin = Math.max(6, Number.isFinite(spanDeg) ? spanDeg : 0);
  const nearWindow = lat >= 22 - margin && lat <= 51 + margin && lon >= -127 - margin && lon <= -64 + margin;
  const nearEdge = lat < 22 + margin || lat > 51 - margin || lon < -127 + margin || lon > -64 - margin;
  const other: RadarProvider | null = centre === 'mrms' ? (nearEdge ? 'rainviewer' : null) : (nearWindow ? 'mrms' : null);
  const [main] = await Promise.all([refreshProvider(centre), other ? refreshProvider(other) : Promise.resolve(null)]);
  return main;
}

async function refreshProvider(provider: RadarProvider): Promise<RadarFrame | null> {
  if (isAppOffline()) return null;
  if (pending[provider]) return pending[provider];
  if (Date.now() - (attempted[provider] ?? 0) < 90_000) return currentRadar(provider);
  attempted[provider] = Date.now();
  pending[provider] = (async () => {
    try {
      const signal = AbortSignal.timeout(8_000);
      if (provider === 'mrms') {
        const { data: m } = await fetchBoundedJson<{ meta?: { product?: string; end_valid?: string } }>(
          'https://mesonet.agron.iastate.edu/data/gis/images/4326/mrms/lcref.json', { signal, cache: 'no-store' }, 4096,
        );
        const validAt = Date.parse(m.meta?.end_valid ?? '');
        if (m.meta?.product === 'lcref' && validRadarTime(validAt)) {
          const utc = new Date(validAt).toISOString().slice(0, 16).replace(/[^0-9]/g, '');
          setFrame({ provider, validAt, base: `https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/mrms::lcref-${utc}` });
        }
      } else {
        const { data: r } = await fetchBoundedJson<{ host?: string; radar?: { past?: { time: number; path: string }[] } }>(
          'https://api.rainviewer.com/public/weather-maps.json', { signal, cache: 'no-store' }, 48_000,
        );
        const host = new URL(r.host ?? 'about:blank');
        const last = r.radar?.past?.at(-1);
        if (host.origin === 'https://tilecache.rainviewer.com' && last && /^\/v2\/radar\/[a-zA-Z0-9_-]+$/.test(last.path) && validRadarTime(last.time * 1000)) {
          setFrame({ provider, validAt: last.time * 1000, base: host.origin + last.path });
        }
      }
    } catch { /* retain only until the previous frame's provider timestamp expires */ }
    return currentRadar(provider);
  })();
  try { return await pending[provider]; } finally { delete pending[provider]; }
}

const tileLatDeg = (y: number, n: number) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180 / Math.PI;
/** MRMS for every tile that touches the CONUS window (IEM serves transparency outside its domain). Choosing by tile
 *  centre switched CONUS tiles to RainViewer at low zooms whenever the centre fell over Canada, Mexico or water. */
/**
 * Rotation-invariant radar zoom with hysteresis so slight heading/rotation changes on a heading-up 2D map
 * NEVER flip radar zoom back and forth across a tile-budget boundary (a primary cause of high-rate flashing).
 */
export function selectStableRadarZoom(
  pxPerDeg: number,
  viewportW: number,
  viewportH: number,
  dpr: number,
  tileBudget: number,
  prevZ: number | null,
  maxZ = 9,
): number {
  const ideal = Math.log2(Math.max(1e-4, pxPerDeg * 360 * dpr / 256)) - 1;
  let z = prevZ !== null && Math.abs(ideal - prevZ) < 0.35
    ? prevZ
    : Math.round(ideal);
  z = Math.max(2, Math.min(maxZ, z));
  // Rotation-invariant worst-case tile footprint from the viewport diagonal (independent of rotationDeg).
  const diagDeg = Math.hypot(viewportW, viewportH) / Math.max(1e-4, pxPerDeg);
  while (z > 2) {
    const tileDeg = 360 / (1 << z);
    const side = Math.ceil(diagDeg / tileDeg) + 1;
    if (side * side <= tileBudget) break;
    z--;
  }
  return z;
}

export function radarTileProvider(z: number, x: number, y: number): RadarProvider {
  const n = 2 ** z, west = (x / n) * 360 - 180, east = ((x + 1) / n) * 360 - 180;
  const north = tileLatDeg(y, n), south = tileLatDeg(y + 1, n);
  return east > -127 && west < -64 && north > 22 && south < 51 ? 'mrms' : 'rainviewer';
}
export function radarMaxZoomForTile(z: number, x: number, y: number): number {
  return RADAR_PROVIDER_MAX_ZOOM[radarTileProvider(z, x, y)];
}
/** Memory identity = tile provider + that provider's frame time. One provider updating never invalidates the other
 *  provider's tiles; `previous` names the frame drawn while the newer tile decodes. Null when no valid frame. */
export function radarTileEpoch(z: number, x: number, y: number, previous = false): string | null {
  const provider = radarTileProvider(z, x, y), frame = previous ? previousRadar(provider) : currentRadar(provider);
  return frame ? `${provider}:${frame.validAt}` : null;
}
export function radarFrameTimeAt(lat: number, lon: number): number | null {
  return currentRadar(isNexradConus(lat, lon) ? 'mrms' : 'rainviewer')?.validAt ?? null;
}
export function getWeatherRadarTileUrl(z: number, x: number, y: number): string {
  const provider = radarTileProvider(z, x, y), current = currentRadar(provider);
  if (!current || z > RADAR_PROVIDER_MAX_ZOOM[provider]) return '';
  return provider === 'mrms' ? `${current.base}/${z}/${x}/${y}.png` : `${current.base}/256/${z}/${x}/${y}/2/0_0.png`;
}

/** Map standard WMO weather code + is_day into an honest visual category. */
function classifyWmo(code: number, isDay: boolean, cloudPct: number, precipMm: number): { kind: ActiveWeatherVisual['kind']; label: string; intensity: number } {
  if (precipMm < 0.1) return cloudPct >= 65 || code === 3 || code === 45 || code === 48
    ? { kind: 'CLOUDY', label: 'Cloudy; no current precipitation (Open-Meteo)', intensity: 0 }
    : { kind: isDay ? 'CLEAR_DAY' : 'CLEAR_NIGHT', label: 'No current precipitation reported (Open-Meteo)', intensity: 0 };
  if (code === 96 || code === 99) return { kind: 'HAIL', label: 'Model: thunderstorm with hail (Open-Meteo)', intensity: 0.9 };
  if ((code >= 71 && code <= 75) || code === 77 || code === 85 || code === 86) return { kind: 'SNOW', label: 'Snow (Open-Meteo)', intensity: code >= 75 ? 0.95 : 0.6 };
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code === 95 || precipMm >= 0.1) {
    return { kind: 'RAIN', label: code >= 95 ? 'Thunderstorm / Rain (Open-Meteo)' : 'Rain (Open-Meteo)', intensity: Math.max(0.35, Math.min(1, precipMm * 0.35 + (code >= 63 ? 0.55 : 0.35))) };
  }
  if (code === 3 || code === 45 || code === 48 || cloudPct >= 65) return { kind: 'CLOUDY', label: isDay ? 'Cloudy Day (Open-Meteo)' : 'Cloudy Night (Open-Meteo)', intensity: 0 };
  return { kind: isDay ? 'CLEAR_DAY' : 'CLEAR_NIGHT', label: isDay ? 'Sunny / Clear Day (Open-Meteo)' : 'Clear Night (Open-Meteo)', intensity: 0 };
}

let cachedLiveWeather: { key: string; at: number; visual: ActiveWeatherVisual } | null = null;

/** Fetch real live route/location weather from Open-Meteo (free, no API key, honest WMO classification). */
export async function fetchLiveWeatherVisual(lat: number, lon: number): Promise<ActiveWeatherVisual | null> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (isAppOffline()) return null;
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  if (cachedLiveWeather && cachedLiveWeather.key === key && Date.now() - cachedLiveWeather.at < 3 * 60_000) {
    return cachedLiveWeather.visual;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&current=temperature_2m,precipitation,weather_code,cloud_cover,wind_speed_10m,is_day&timezone=GMT&timeformat=unixtime`;
    const { data } = await fetchBoundedJson<{
      current?: { time?: number; temperature_2m?: number; precipitation?: number; weather_code?: number; cloud_cover?: number; wind_speed_10m?: number; is_day?: number; interval?: number };
    }>(url, { signal: AbortSignal.timeout(7000), cache: 'no-store' }, 24_000);
    const cur = data.current;
    const validAt = (cur?.time ?? NaN) * 1000;
    if (!cur || typeof cur.weather_code !== 'number' || typeof cur.precipitation !== 'number' || !Number.isFinite(cur.precipitation) || cur.precipitation < 0 || !isRecentWeatherTime(validAt)) return null;
    const isDay = cur.is_day !== 0;
    const cloudPct = Number.isFinite(cur.cloud_cover) ? cur.cloud_cover! : 0;
    const precip = Number.isFinite(cur.precipitation) ? cur.precipitation! : 0;
    const cls = classifyWmo(cur.weather_code, isDay, cloudPct, precip);
    const visual: ActiveWeatherVisual = {
      kind: cls.kind,
      isDay,
      cloudPct,
      precipIntensity: cls.intensity,
      precipMmH: precip * (3600 / (typeof cur.interval === 'number' && cur.interval >= 300 ? cur.interval : 900)),
      tempC: Number.isFinite(cur.temperature_2m) ? cur.temperature_2m! : null,
      windKmh: Number.isFinite(cur.wind_speed_10m) ? cur.wind_speed_10m! : 0,
      label: cls.label,
      source: 'OPEN_METEO_LIVE',
      fetchedAt: Date.now(),
      validAt,
      location: { lat, lon },
    };
    cachedLiveWeather = { key, at: Date.now(), visual };
    return visual;
  } catch {
    return null;
  }
}

export function isRecentWeatherTime(at: number, now = Date.now()): boolean {
  return Number.isFinite(at) && at <= now + 120_000 && at >= now - 20 * 60_000;
}

/** Resolve active weather visual from user selection + optional live Open-Meteo reading. */
export function resolveActiveWeatherVisual(mode: WeatherVisualMode, live: ActiveWeatherVisual | null): ActiveWeatherVisual {
  if (mode === 'OFF') {
    return { kind: 'OFF', isDay: true, cloudPct: 0, precipIntensity: 0, tempC: null, windKmh: 0, label: 'Weather FX off', source: 'OFF' };
  }
  // Never manufacture precipitation, cloudiness, or even a day/night observation when the live
  // forecast is absent or stale. The map itself remains visible; there is simply no weather FX.
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { kind: 'OFF', isDay: true, cloudPct: 0, precipIntensity: 0, tempC: null, windKmh: 0, label: 'Offline: live weather unavailable', source: 'OFF' };
  if (live?.source === 'OPEN_METEO_LIVE' && live.fetchedAt && isRecentWeatherTime(live.validAt ?? NaN)) return live;
  return { kind: 'OFF', isDay: true, cloudPct: 0, precipIntensity: 0, tempC: null, windKmh: 0, label: 'Live weather unavailable', source: 'OFF' };
}

