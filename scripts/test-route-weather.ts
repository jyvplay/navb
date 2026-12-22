import assert from 'node:assert/strict';
import test from 'node:test';
import { assessWeatherPoint, illustrateSheetFlowMm, KM_PER_MILE, summarizeWeather, type WeatherSample } from '../src/reference/engine/weatherRisk';
import { buildWeatherSamples } from '../src/reference/engine/routeWeather';
import type { ComputedRoute } from '../src/reference/types/navigation';

const hr = 3600, base = Date.UTC(2026, 11, 8, 12) / 1_000;
const now = base * 1_000 + 30 * 60_000;
const sample: WeatherSample = { lat: 39.75, lon: -105.2, alongKm: 28, distanceKm: 10 * KM_PER_MILE, etaMin: 27 };
const time = Array.from({length: 80}, (_, i) => base + (i - 72) * hr);
const scenario = (arriving: number, history: number, code = 0) => ({ hourly: { time, rain: time.map(t => t <= base && t > base - 6 * hr ? history : t === base + hr ? arriving : 0), showers: time.map(() => 0), weather_code: time.map(t => t === base + hr ? code : 0) } });

test('rolling 72 hours, future hour and cloud-only dry conditions use distinct samples', () => {
  const dry = assessWeatherPoint(sample, scenario(0,0), null, now);
  assert.equal(dry.past72hMm, 0); assert.equal(dry.risk, 'Low'); assert.equal(dry.storm, null);
  const moderate = assessWeatherPoint(sample, scenario(3,2), null, now);
  assert.equal(moderate.past6hMm, 12); assert.equal(moderate.past72hMm, 12); assert.equal(moderate.arrivalHourMm, 3); assert.equal(moderate.risk, 'Medium');
  const storm = assessWeatherPoint(sample, scenario(18,5, 95), null, now);
  assert.equal(storm.risk, 'High'); assert.equal(storm.storm, 'Model thunderstorm');
  assert.equal(assessWeatherPoint(sample, scenario(0,0), {id:'a', event:'Flash Flood Warning', expires:now+60*60_000, flood:true, storm:false}, now).risk, 'High');
});

test('missing history cannot become low and no zeros are invented', () => {
  const w = scenario(0,0);
  w.hourly.time = w.hourly.time.slice(2);
  assert.equal(assessWeatherPoint(sample, w, null, now).past72hMm, null);
  assert.equal(assessWeatherPoint(sample, w, null, now).risk, 'Unknown');
  assert.equal(assessWeatherPoint(sample, undefined, null, now).arrivalHourMm, null);
  assert.equal(summarizeWeather([], 0)[0].risk, 'Unknown');
});

test('distance samples traverse the actual bend, use ETA and stop at 200 miles', () => {
  const route = { kind: 'GRAPH', polyline: Float32Array.from([36,-95,0,0,36,-94.5,0,50,38,-94.5,0,280,39,-94.5,0,425]), pointCount:4,totalDurationMin:300,totalDistanceKm:425,
    maneuvers: [{cumulativeDistanceKm:0,etaMinutes:0},{cumulativeDistanceKm:50,etaMinutes:60},{cumulativeDistanceKm:425,etaMinutes:300}] } as unknown as ComputedRoute;
  const points = buildWeatherSamples(route, 5);
  const mi = (km: number) => Math.round(km / KM_PER_MILE);
  assert.ok(points.length <= 30);
  for (const n of [10,25,50,100,200]) assert(points.some(p => mi(p.distanceKm) === n));
  assert.equal(mi(points.at(-1)!.distanceKm), 200);
  assert.equal(points[1].lat, 36);
  assert(points[1].lon > -95 && points[1].lon < -94.5);
  assert(Math.abs(points[2].etaMin - 10 * KM_PER_MILE * 1.2) < 0.001);
  assert.equal(buildWeatherSamples({ ...route, kind: 'DIRECT' }, 0).length, 0);
});

test('Manning illustration is dimensional, monotonic, and rejects unsupported slope', () => {
  const a = illustrateSheetFlowMm(10, 4, 2, 0.015)!;
  assert(a > 0 && a < 1);
  assert.equal(illustrateSheetFlowMm(0,4,2,0.015),0);
  assert.equal(illustrateSheetFlowMm(20,4,0,0.015),null);
  assert(Math.abs(illustrateSheetFlowMm(20,4,2,0.015)! / a - 2 ** 0.6) < 0.00001);
});
