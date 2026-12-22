import { readBounded } from '@/lib/boundedFetch';
import { assessWeatherPoint, MAX_ETA_MIN, MAX_WEATHER_POINTS, type AlertMatch, type HourlyModel, type WeatherSample } from '@/reference/engine/weatherRisk';

export const dynamic = 'force-dynamic';
const HEADERS = { 'Cache-Control': 'no-store' };
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: HEADERS });
const NWS_EVENTS = ['Flash Flood Warning', 'Flood Warning', 'Tornado Warning', 'Severe Thunderstorm Warning'];
const NWS_URL = 'https://api.weather.gov/alerts/active?' + new URLSearchParams({ event: NWS_EVENTS.join(','), status: 'actual' });
const approxUS = (p: WeatherSample) => (p.lat >= 24 && p.lat <= 50 && p.lon >= -125 && p.lon <= -66) || (p.lat >= 51 && p.lat <= 72 && p.lon <= -130) || (p.lat >= 18.5 && p.lat <= 23 && p.lon >= -161 && p.lon <= -154);

type XY = [number, number];
type Warning = AlertMatch & { start: number; polys: XY[][][] };
let nwsCache: { at: number; warnings: Warning[] } | null = null;
let nwsPending: Promise<Warning[] | null> | null = null;
let inflight = 0;

function valid(p: unknown): p is WeatherSample {
  if (!p || typeof p !== 'object') return false;
  const q = p as WeatherSample;
  return Number.isFinite(q.lat) && Math.abs(q.lat) <= 85 && Number.isFinite(q.lon) && Math.abs(q.lon) <= 180 &&
    Number.isFinite(q.etaMin) && q.etaMin >= 0 && q.etaMin <= MAX_ETA_MIN && Number.isFinite(q.alongKm) && q.alongKm >= 0 && q.alongKm <= 50_000 &&
    Number.isFinite(q.distanceKm) && q.distanceKm >= 0 && q.distanceKm <= 322;
}

async function getModel(points: WeatherSample[], signal: AbortSignal): Promise<HourlyModel[] | null> {
  try {
    const key = process.env.WATCHNAV_OPEN_METEO_KEY;
    const query = new URLSearchParams({
      latitude: points.map(p => p.lat.toFixed(4)).join(','), longitude: points.map(p => p.lon.toFixed(4)).join(','),
      hourly: 'rain,showers,temperature_2m,weather_code', timezone: 'GMT', timeformat: 'unixtime', past_days: '3', forecast_days: '2',
    });
    if (key) query.set('apikey', key);
    const host = key ? 'customer-api.open-meteo.com' : 'api.open-meteo.com';
    const res = await fetch(`https://${host}/v1/forecast?${query}`, { signal, cache: 'no-store', headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const parsed = JSON.parse(new TextDecoder().decode(await readBounded(res, 330_000))) as HourlyModel | HourlyModel[];
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    if (rows.length !== points.length) return null;
    return rows.map((r, i) => {
      const p = points[i], dx = Math.abs((Number(r?.longitude) - p.lon + 540) % 360 - 180);
      return Number.isFinite(r?.latitude) && Math.abs(r.latitude! - p.lat) < 0.7 && dx < 1.5 ? r : {};
    });
  } catch { return null; }
}

function inRing(x: number, y: number, ring: XY[]): boolean {
  let odd = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[j];
    const x1 = x + ((ax - x + 540) % 360 - 180), x2 = x + ((bx - x + 540) % 360 - 180);
    if ((ay > y) !== (by > y) && x < x1 + (x2 - x1) * (y - ay) / (by - ay)) odd = !odd;
  }
  return odd;
}

function warningMatches(w: Warning, p: WeatherSample, now: number) {
  const eta = now + p.etaMin * 60_000;
  return eta >= w.start && eta < w.expires && w.polys.some(rings => inRing(p.lon, p.lat, rings[0]) && !rings.slice(1).some(r => inRing(p.lon, p.lat, r)));
}

async function getWarnings(): Promise<Warning[] | null> {
  if (nwsCache && Date.now() - nwsCache.at < 120_000) return nwsCache.warnings;
  if (nwsPending) return nwsPending;
  nwsPending = (async () => {
    try {
      const res = await fetch(NWS_URL, { cache: 'no-store', signal: AbortSignal.timeout(6500), headers: {
        'User-Agent': process.env.WATCHNAV_WEATHER_USER_AGENT || 'WatchNavStudio/26 (route weather advisories)', Accept: 'application/geo+json',
      } });
      if (!res.ok) return null;
      const fc = JSON.parse(new TextDecoder().decode(await readBounded(res, 2_500_000)));
      if (!Array.isArray(fc.features) || fc.features.length > 200 || fc.pagination?.next) return null;
      const result: Warning[] = [];
      for (const f of fc.features) {
        const props = f?.properties, geo = f?.geometry;
        if (!props || props.status !== 'Actual' || !NWS_EVENTS.includes(props.event)) continue;
        const start = Date.parse(props.onset || props.effective), expires = Date.parse(props.ends || props.expires);
        if (!Number.isFinite(start) || !Number.isFinite(expires) || expires <= Date.now()) continue;
        const coords: unknown = geo?.type === 'Polygon' ? [geo.coordinates] : geo?.type === 'MultiPolygon' ? geo.coordinates : null;
        if (!Array.isArray(coords) || coords.length > 32) continue; // zonal alerts without polygons aren't assessed
        const polys = coords.filter((poly): poly is XY[][] => Array.isArray(poly) && poly.length > 0 && poly.length <= 32 && poly.every(ring =>
          Array.isArray(ring) && ring.length >= 4 && ring.length <= 3000 && ring.every(x => Array.isArray(x) && Number.isFinite(x[0]) && Number.isFinite(x[1]))));
        if (!polys.length) continue;
        const flood = props.event.includes('Flood');
        result.push({ id: String(props.id || f.id).slice(0, 220), event: props.event, flood, storm: !flood, polys, start, expires });
      }
      nwsCache = { warnings: result, at: Date.now() };
      return result;
    } catch { return null; }
  })();
  try { return await nwsPending; } finally { nwsPending = null; }
}

export async function POST(request: Request) {
  if (request.headers.get('sec-fetch-site') === 'cross-site') return reply({ error: 'Same-origin requests only' }, 403);
  if (!request.headers.get('content-type')?.startsWith('application/json')) return reply({ error: 'Expected JSON' }, 415);
  if (inflight >= 3) return reply({ error: 'Weather lookup busy. Try again shortly.' }, 429);
  inflight++;
  try {
    let body: unknown;
    try { body = JSON.parse(new TextDecoder().decode(await readBounded(new Response(request.body, { headers: request.headers }), 12_000))); }
    catch { return reply({ error: 'Invalid or oversized request' }, 400); }
    if (!Array.isArray(body) || body.length < 1 || body.length > MAX_WEATHER_POINTS || !body.every(valid) || body.some((p,i) => i > 0 && p.distanceKm < body[i - 1].distanceKm)) return reply({ error: 'Invalid route weather checkpoints' }, 400);
    const points: WeatherSample[] = body;
    const inUsWindow = points.some(approxUS);
    const [models, warnings] = await Promise.all([
      getModel(points, AbortSignal.any([request.signal, AbortSignal.timeout(9500)])),
      inUsWindow ? getWarnings() : null,
    ]);
    const now = Date.now();
    const checkpoints = points.map((p, i) => {
      const matched = warnings?.filter(w => warningMatches(w, p, now)) ?? [];
      const chosen = matched.find(w => w.flood) ?? matched[0];
      const alert = chosen ? { id: chosen.id, event: chosen.event, expires: chosen.expires, flood: matched.some(w => w.flood), storm: matched.some(w => w.storm) } : null;
      return assessWeatherPoint(p, models?.[i], alert, now);
    });
    const complete = checkpoints.filter(p => p.past72hMm !== null && p.arrivalHourMm !== null).length;
    return reply({ fetchedAt: now, checkpoints, modelStatus: complete === points.length ? 'available' : complete || checkpoints.some(p=>p.arrivalHourMm !== null) ? 'partial' : 'unavailable',
      officialStatus: !inUsWindow ? 'outside' : warnings ? 'checked' : 'unavailable', sourceLabel: 'Open-Meteo hourly model · US NWS active warning polygons (where available)' });
  } finally { inflight--; }
}
