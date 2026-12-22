import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolveActiveWeatherVisual, WEATHER_MODE_OPTIONS, getWeatherRadarTileUrl, refreshRadarFramePath, type ActiveWeatherVisual } from '../src/reference/engine/weatherRoadModel';
import { drawPrecipitationFx, weatherSeverityLevel } from '../src/reference/engine/weatherFx';

async function main() {
  const renderer = fs.readFileSync('src/reference/engine/perspective3d.ts', 'utf8');
  const weatherBlock = renderer.indexOf('radar3dCells = 0; radarStatus');
  const ribbonBlock = renderer.indexOf('// 4. Route ribbon with animated direction chevrons');
  assert.ok(weatherBlock > 0 && weatherBlock < ribbonBlock && ribbonBlock < renderer.indexOf('// 7. Ego vehicle'));
  assert.ok(!renderer.includes('hereWx.forwardPrecipMm'), 'route-ahead forecasts never synthesize local rain');
  assert.equal(getWeatherRadarTileUrl(8,53,97),'', 'no frame URL without provider valid time');
  const rawFetch = globalThis.fetch;
  const at = Date.now() - 6 * 60_000;
  try {
    globalThis.fetch = async () => Response.json({meta:{product:'lcref',end_valid:new Date(at).toISOString()}});
    await refreshRadarFramePath(39.75,-105.2);
    assert.match(getWeatherRadarTileUrl(8,53,97),/mrms::lcref-\d{12}\/8\/53\/97\.png/);
    assert.equal(getWeatherRadarTileUrl(10,213,388),'');
  } finally { globalThis.fetch=rawFetch; }
  assert.deepEqual(WEATHER_MODE_OPTIONS.map(x => x.id), ['AUTO', 'OFF']);
  const off=resolveActiveWeatherVisual('RAIN',null);
  assert.equal(off.kind,'OFF');
  const dry: ActiveWeatherVisual={ kind:'RAIN',source:'OPEN_METEO_LIVE',precipIntensity:1,precipMmH:0,cloudPct:80,isDay:true,label:'Model says rain',tempC:17,windKmh:0,fetchedAt:Date.now(),validAt:at,location:{lat:39.75,lon:-105.2} };
  const wet={...dry,precipMmH:10};
  assert.equal(weatherSeverityLevel(dry, 5),0);
  assert.equal(weatherSeverityLevel(wet, 0),0);
  assert.equal(weatherSeverityLevel(wet, 2),3);
  assert.equal(weatherSeverityLevel({...wet,validAt:Date.now()-25*60_000}, 4),0);
  const calls:string[]=[];
  const ctx = { fillStyle:'', strokeStyle:'', lineWidth:1, beginPath(){calls.push('begin')}, fillRect(){calls.push('fill')}, moveTo(){calls.push('move')}, lineTo(){calls.push('line')}, stroke(){calls.push('stroke')} } as unknown as CanvasRenderingContext2D;
  assert.equal(drawPrecipitationFx(ctx,410,502,0,dry,4,true),0);
  assert.equal(drawPrecipitationFx(ctx,410,502,0,off,3,true),0);
  assert.equal(drawPrecipitationFx(ctx,410,502,0,wet,0,true),0);
  assert.equal(calls.length,0);
  assert.equal(drawPrecipitationFx(ctx,410,502,0,wet,3,true),3);
  assert(!calls.includes('fill'),'never covers the view with a yellow/red veil');
  fs.writeFileSync('test-results/live-weather-route-visibility.json',JSON.stringify({passed:true,testedAt:new Date().toISOString(),order:['radar','route','vehicle'],radarProduct:'Timestamped IEM MRMS lcref',note:'Synthetic provider fixtures; real-source probe separate.'},null,2)+'\n');
  console.log('PASS weather visuals require fresh local corroboration; no full-screen precipitation veil');
}
void main().catch(e=>{ console.error(e); process.exitCode=1; });
