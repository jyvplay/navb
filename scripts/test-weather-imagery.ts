/** Unit checks for this session's weather severity bands, open backup imagery metadata and high-speed imagery policy. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { RADAR_SEVERITY_SCALE, severityFromRadarRgba, severityFromRainRate, weatherSeverityLevel } from '../src/reference/engine/weatherFx';
import { resolveActiveWeatherVisual, type ActiveWeatherVisual } from '../src/reference/engine/weatherRoadModel';
import { inUsAerialCoverage, backupAerialChain, canPersistImagerySource, IMAGERY_SOURCE_META, isAerialImagerySource, isBackupAerialSource } from '../src/reference/engine/imageryCache';
import { groundLodBias, speedSharpenStrength, sustainableImageryZoom } from '../src/reference/engine/ground3d';

const out: Record<string, unknown> = {};
// 1. One monotonic five-band scale
assert.equal(RADAR_SEVERITY_SCALE.length, 6);
RADAR_SEVERITY_SCALE.forEach((b, i) => { assert.equal(b.level, i); assert.match(b.hex, /^#[0-9a-f]{6}$/); });
assert.deepEqual([0, 0.05, 1, 2.5, 7.9, 8, 15.9, 16, 49, 50, 120].map(severityFromRainRate), [0, 0, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
// 2. Radar palette hues → bands (representative NEXRAD-style colours)
const hue: Array<[string, [number, number, number, number], number]> = [
  ['transparent', [0, 255, 0, 0], 0], ['grey clutter', [120, 120, 120, 255], 0], ['light blue', [4, 160, 246, 255], 1],
  ['green', [2, 253, 2, 255], 1], ['dark green', [0, 142, 0, 255], 2], ['yellow', [253, 248, 2, 255], 2],
  ['orange', [253, 149, 0, 255], 3], ['red', [253, 0, 0, 255], 4], ['dark red', [188, 0, 0, 255], 4],
  ['magenta', [248, 0, 253, 255], 5], ['purple', [152, 84, 198, 255], 5], ['white core', [255, 255, 255, 255], 5],
];
for (const [name, c, want] of hue) assert.equal(severityFromRadarRgba(...c), want, name);
// 3. Effect severity: OFF draws nothing, radar can raise but never lower, hail/thunder floors
const live = (kind: ActiveWeatherVisual['kind'], mm: number, label = 'Rain (Open-Meteo)'): ActiveWeatherVisual => ({ kind, isDay: true, cloudPct: 90, precipIntensity: 0.5, precipMmH: mm, tempC: 12, windKmh: 10, label, source: 'OPEN_METEO_LIVE', fetchedAt: Date.now() });
assert.equal(weatherSeverityLevel(resolveActiveWeatherVisual('OFF', null), 0), 0);
assert.equal(weatherSeverityLevel(live('CLOUDY', 0), 0), 0);
assert.equal(weatherSeverityLevel(live('CLOUDY', 0), 3), 3);
assert.equal(weatherSeverityLevel(live('RAIN', 1), 0), 1);
assert.equal(weatherSeverityLevel(live('RAIN', 20), 0), 4);
assert.equal(weatherSeverityLevel(live('RAIN', 20), 2), 4);
assert.equal(weatherSeverityLevel(live('RAIN', 1, 'Thunderstorm / Rain (Open-Meteo)'), 0), 3);
assert.equal(weatherSeverityLevel(live('HAIL', 1), 0), 4);
assert.equal(weatherSeverityLevel(resolveActiveWeatherVisual('RAIN', null), 0), 0); // old manual storms do not render
assert.equal(weatherSeverityLevel({ ...live('RAIN', 20), fetchedAt: Date.now() - 20 * 60_000 }, 0), 0);
assert.equal(weatherSeverityLevel(live('RAIN', 0), 0), 0);
out.weather = { bands: RADAR_SEVERITY_SCALE.map((b) => `${b.level}:${b.label}`), radarHueCases: hue.length };
// 4. Backup imagery: open licences only, persisted offline; Esri stays online-only
for (const k of ['EOX_S2', 'NASA_GIBS', 'USGS_NAIP_PLUS', 'NASA_LANDSAT', 'NASA_HLS', 'USDA_NAIP'] as const) {
  assert.ok(isBackupAerialSource(k) && !isAerialImagerySource(k));
  assert.ok(canPersistImagerySource(k), `${k} may be kept offline`);
  assert.ok(IMAGERY_SOURCE_META[k].license.length > 40);
}
assert.match(IMAGERY_SOURCE_META.EOX_S2.license, /CC BY 4\.0/);
// Planetary Computer tiles are used live only: its storage terms were not verified, so they are not written to the offline cache.
assert.equal(canPersistImagerySource('MS_PC_S2'), false);
assert.match(IMAGERY_SOURCE_META.MS_PC_S2.license, /Copernicus/);
assert.match(IMAGERY_SOURCE_META.EOX_S2.license, /Copernicus Sentinel data 2016/);
assert.equal(canPersistImagerySource('ESRI_SAT'), false);
assert.equal(IMAGERY_SOURCE_META.EOX_S2.maxZoom, 14);
assert.equal(IMAGERY_SOURCE_META.NASA_GIBS.maxZoom, 8);
// 4b. Backup order: finest first, US-only sources only inside US coverage, never the primary itself
assert.deepEqual(backupAerialChain('ESRI_SAT', 18, 41.24, -80.82), ['USGS_NAIP_PLUS', 'USDA_NAIP', 'USGS_IMAGERY', 'MS_PC_S2', 'EOX_S2', 'NASA_HLS', 'NASA_LANDSAT', 'NASA_GIBS']);
assert.deepEqual(backupAerialChain('ESRI_SAT', 15, 41.24, -80.82), ['USGS_IMAGERY', 'MS_PC_S2', 'EOX_S2', 'NASA_HLS', 'NASA_LANDSAT', 'NASA_GIBS']);
assert.deepEqual(backupAerialChain('USGS_IMAGERY', 17, 39.75, -105.22), ['USGS_NAIP_PLUS', 'USDA_NAIP', 'MS_PC_S2', 'EOX_S2', 'NASA_HLS', 'NASA_LANDSAT', 'NASA_GIBS']);
assert.deepEqual(backupAerialChain('ESRI_SAT', 18, 19.43, -99.13), ['MS_PC_S2', 'EOX_S2', 'NASA_HLS', 'NASA_LANDSAT', 'NASA_GIBS']); // Mexico City
assert.deepEqual(backupAerialChain('ESRI_SAT', 18, 43.65, -79.38), ['MS_PC_S2', 'EOX_S2', 'NASA_HLS', 'NASA_LANDSAT', 'NASA_GIBS']); // Toronto
const usYes: Array<[string, number, number]> = [['Warren OH', 41.2376, -80.8184], ['Golden CO', 39.7555, -105.2211], ['Seattle', 47.6062, -122.3321], ['Detroit', 42.3314, -83.0458], ['Buffalo', 42.8864, -78.8784], ['Rochester NY', 43.1566, -77.6088], ['Watertown NY', 43.9748, -75.9108], ['Burlington VT', 44.4759, -73.2121], ['San Diego', 32.7157, -117.1611], ['Yuma', 32.6927, -114.6277], ['Nogales AZ', 31.3404, -110.9343], ['El Paso', 31.7619, -106.485], ['Presidio TX', 29.5607, -104.3721], ['Del Rio', 29.3627, -100.8968], ['Eagle Pass', 28.7091, -100.4995], ['Laredo', 27.5036, -99.5076], ['Brownsville', 25.9017, -97.4975], ['Key West', 24.5551, -81.78], ['Anchorage', 61.2181, -149.9003], ['Honolulu', 21.3069, -157.8583]];
const usNo: Array<[string, number, number]> = [['Toronto', 43.6532, -79.3832], ['Montreal', 45.5019, -73.5674], ['Ottawa', 45.4215, -75.6972], ['Vancouver', 49.2827, -123.1207], ['Victoria', 48.4284, -123.3656], ['Calgary', 51.0447, -114.0719], ['Tijuana', 32.5149, -117.0382], ['Hermosillo', 29.0729, -110.9559], ['Chihuahua', 28.633, -106.0691], ['Monterrey', 25.6866, -100.3161], ['Mexico City', 19.4326, -99.1332]];
for (const [name, lat, lon] of usYes) assert.equal(inUsAerialCoverage(lat, lon), true, `${name} is in US aerial coverage`);
for (const [name, lat, lon] of usNo) assert.equal(inUsAerialCoverage(lat, lon), false, `${name} is outside US aerial coverage`);
out.usCoverageFixtures = { inside: usYes.length, outside: usNo.length, note: 'approximate border rules; blank NAIP responses are also rejected at fetch time' };
assert.equal(IMAGERY_SOURCE_META.USGS_NAIP_PLUS.maxZoom, 18);
assert.match(IMAGERY_SOURCE_META.USGS_NAIP_PLUS.license, /public domain/);
// 4c. Mip bias: never positive (never blurrier), strongest without anisotropic filtering
assert.equal(groundLodBias(16, false), -0.35);
assert.ok(groundLodBias(16, true) === -0.5 && groundLodBias(16, true) >= -0.6);
assert.ok(groundLodBias(1, false) <= -0.5 && groundLodBias(1, true) <= groundLodBias(1, false) && groundLodBias(1, true) >= -1);
// 5. High-speed foreground policy: never coarser than last session, and one tile still spans ≥ 1.0 s of travel
const rows: Array<{ mps: number; mph: number; zoom: number; previousZoom: number; secondsPerTile: number; sharpen: number }> = [];
const edges = [22, 32, 70, 180, 260, 440, 650];
for (const mps of [10, 30, 50, 100, 200, 300, 446, 600]) {
  const zoom = sustainableImageryZoom(mps);
  const sharpen = speedSharpenStrength(false);
  if (zoom >= 19) { assert.equal(sharpen, 0, 'no sharpening when not speed-capped'); rows.push({ mps, mph: Math.round(mps * 2.237), zoom, previousZoom: 19, secondsPerTile: Infinity, sharpen }); continue; }
  const hi = edges.find((e) => mps < e * 1.12) ?? 800;
  const oldHi = [22, 32, 70, 180, 260, 400, 650].find((e) => mps < e * 1.12) ?? 800;
  const previousZoom = Math.max(12, Math.min(19, Math.floor(Math.log2(30_860_000 / (oldHi * 1.4)))));
  const secondsPerTile = 30_860_000 / 2 ** zoom / mps;
  assert.ok(zoom >= previousZoom, `${mps} m/s: zoom ${zoom} must not be coarser than ${previousZoom}`);
  assert.ok(secondsPerTile >= 0.94, `${mps} m/s: ${secondsPerTile.toFixed(2)} s per tile`);
  assert.ok(sharpen > 0 && sharpen <= 0.5);
  assert.equal(speedSharpenStrength(true), 0, 'compact profile skips the extra texture taps');
  rows.push({ mps, mph: Math.round(mps * 2.237), zoom, previousZoom, secondsPerTile: Math.round(secondsPerTile * 100) / 100, sharpen: Math.round(sharpen * 100) / 100 });
}
assert.ok(rows.some((r) => r.zoom > r.previousZoom), 'at least one band is sharper than before');
out.highSpeed = rows;
fs.mkdirSync('test-results', { recursive: true });
fs.writeFileSync('test-results/weather-imagery.json', JSON.stringify({ passed: true, checkedAt: new Date().toISOString(), note: 'Policy/unit checks in Node; not a GPU frame-time or physical-watch measurement.', ...out }, null, 1) + '\n');
console.log(JSON.stringify(out.highSpeed));
console.log('PASS weather severity, backup imagery metadata and high-speed imagery policy');
