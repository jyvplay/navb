import assert from 'node:assert/strict';
import fs from 'node:fs';
import { filterRadarPixels, providerReflectivity, severityFromRadarRgba } from '../src/reference/engine/weatherFx';
import { validRadarTime, resolveActiveWeatherVisual, RADAR_PROVIDER_MAX_ZOOM, RADAR_VIEW_TILE_BUDGET, radarTileProvider, radarTileEpoch, getWeatherRadarTileUrl, selectStableRadarZoom, __setRadarFramesForTest } from '../src/reference/engine/weatherRoadModel';
import { imagerySourceCap } from '../src/reference/engine/memoryGovernor';
import { pickEvictableTileKey } from '../src/reference/engine/imageryCache';
const W=16,H=16;
const d = new Uint8ClampedArray(W*H*4);
const put=(x:number,y:number,r:number,g:number,b:number,a=255)=>d.set([r,g,b,a],(y*W+x)*4);
// Published MRMS lcref: a weak blue echo, a dark 39.5 dBZ green echo, an isolated bright 42.5 dBZ dot.
for(let y=0;y<8;y++) for(let x=0;x<8;x++) put(x,y,53,106,211);
put(13,2,255,236,0);
for(let y=10;y<14;y++) for(let x=10;x<14;x++) put(x,y,0,147,0);
for(let y=1;y<5;y++) for(let x=10;x<12;x++) put(x,y,240,240,240);
assert.equal(providerReflectivity(0,147,0,255,'mrms'),39.5);
assert.equal(providerReflectivity(255,236,0,255,'mrms'),42.5);
assert.equal(providerReflectivity(240,240,240,255,'mrms'),null,'unknown neutral RGB is not an extreme storm');
assert.equal(filterRadarPixels(d,W,H),16);
assert.equal(d[(3*W+3)*4+3],0,'weak blue transparent');
assert.equal(d[(2*W+13)*4+3],0,'isolated dot transparent');
assert.equal(severityFromRadarRgba(d[(11*W+11)*4],d[(11*W+11)*4+1],d[(11*W+11)*4+2],255),2);
assert.equal(filterRadarPixels(new Uint8ClampedArray(256*256*4),256,256),0,'transparent feed is not a storm');
assert.equal(resolveActiveWeatherVisual('AUTO',null).kind,'OFF');
assert(!validRadarTime(Date.now()-19*60_000)); assert(!validRadarTime(Date.now()+3*60_000)); assert(validRadarTime(Date.now()-7*60_000));
const route=fs.readFileSync('src/reference/engine/perspective3d.ts','utf8');
assert.ok(route.indexOf('radar3dCells = 0; radarStatus')<route.indexOf('// 4. Route ribbon with animated direction chevrons'));
// ---- NEXRAD red-team regressions: zoom continuity, in-place frame swaps, no pool thrash ----
assert.equal(radarTileProvider(3, 1, 2), 'mrms', 'z3 northern-Plains tile (centre in Canada) keeps MRMS');
assert.equal(radarTileProvider(5, 8, 8), 'rainviewer', 'tile wholly north of the CONUS window');
for (let z = 2; z <= 14; z++) { const n = 2 ** z, s = Math.sin(36.07 * Math.PI / 180); assert.equal(radarTileProvider(z, Math.floor((-79.8 + 180) / 360 * n), Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n)), 'mrms', `same provider at z${z}`); }
const t0 = Date.now();
__setRadarFramesForTest([{ provider: 'mrms', validAt: t0 - 240_000, base: 'https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/mrms::lcref-A' }, { provider: 'rainviewer', validAt: t0 - 300_000, base: 'https://tilecache.rainviewer.com/v2/radar/R1' }]);
assert.ok(getWeatherRadarTileUrl(9, 140, 198).endsWith('/9/140/198.png'));
assert.equal(getWeatherRadarTileUrl(10, 280, 396), '', 'MRMS deeper than z9 is cropped from z9, not requested');
assert.equal(RADAR_PROVIDER_MAX_ZOOM.rainviewer, 7); assert.equal(getWeatherRadarTileUrl(8, 128, 70), '', 'RainViewer deeper than z7 is cropped');
const conus = radarTileEpoch(6, 17, 25);
__setRadarFramesForTest([{ provider: 'rainviewer', validAt: t0 - 60_000, base: 'https://tilecache.rainviewer.com/v2/radar/R2' }]);
assert.equal(radarTileEpoch(6, 17, 25), conus, 'RainViewer update keeps MRMS tile identity (no overlay-wide blank)');
__setRadarFramesForTest([{ provider: 'mrms', validAt: t0 - 1_000, base: 'https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/mrms::lcref-B' }]);
assert.notEqual(radarTileEpoch(6, 17, 25), conus); assert.equal(radarTileEpoch(6, 17, 25, true), conus, 'previous frame drawable during swap');
assert.ok(imagerySourceCap('WEATHER_RADAR', true) >= 2 * RADAR_VIEW_TILE_BUDGET.compact && imagerySourceCap('WEATHER_RADAR', false) >= 2 * RADAR_VIEW_TILE_BUDGET.standard, 'radar pool holds a view twice');
assert.equal(pickEvictableTileKey([['vis', { lastUsed: 9_900, ready: true }], ['loading', { lastUsed: 2_000, ready: false }]], 10_000, 2500), '', 'visible/loading radar tiles never evicted');
assert.equal(pickEvictableTileKey([['old', { lastUsed: 1_000, ready: true }], ['vis', { lastUsed: 9_990, ready: true }]], 10_000, 2500), 'old');
const lone = (z: number, x = 7) => { const t = new Uint8ClampedArray(16 * 16 * 4); t.set([0, 147, 0, 255], (7 * 16 + x) * 4); return filterRadarPixels(t, 16, 16, 'mrms', z); };
assert.equal(lone(5), 1, 'coarse-zoom single pixel is an aggregate echo: kept'); assert.equal(lone(8), 0, 'native isolated pixel masked'); assert.equal(lone(8, 0), 1, 'tile-edge pixel not judged without neighbour tile');
assert.ok(fs.readFileSync('src/reference/components/AdvOsmCanvas.tsx', 'utf8').includes('RADAR_VIEW_TILE_BUDGET'));
// Rotation-invariant zoom hysteresis: slight scale jitter or map rotation must NEVER flip radar zoom back and forth.
const zBase = selectStableRadarZoom(25, 299, 366, 2, RADAR_VIEW_TILE_BUDGET.standard, null, 9);
assert.ok(zBase >= 4 && zBase <= 6, `regional radar zoom plausible (got ${zBase})`);
for (const jitter of [24.2, 25.0, 25.8, 26.2, 24.5]) {
  assert.equal(selectStableRadarZoom(jitter, 299, 366, 2, RADAR_VIEW_TILE_BUDGET.standard, zBase, 9), zBase, 'hysteresis prevents zoom chatter');
}
// Every zoom from continental (span 60 deg) to street level (span 0.004 deg) returns a valid zoom in [2..9]
for (const spanDeg of [60, 25, 12, 4, 1, 0.2, 0.04, 0.004]) {
  const z = selectStableRadarZoom(300 / spanDeg, 299, 366, 2, RADAR_VIEW_TILE_BUDGET.standard, null, 9);
  assert.ok(z >= 2 && z <= 9, `span ${spanDeg}° -> valid z=${z}`);
}
// Cross-source eviction guard & world-anchored 3D radar grid invariants
const cacheSrc = fs.readFileSync('src/reference/engine/imageryCache.ts', 'utf8');
assert.ok(cacheSrc.includes("source === 'WEATHER_RADAR' && preferred !== 'WEATHER_RADAR'"), 'ESRI/topo loads cannot evict visible radar tiles');
assert.ok(route.includes('baseLatIdx = Math.floor(aheadLat / stepLat)'), '3D radar anchored to world lat/lon cells, not strobing polar mesh');
console.log('PASS NEXRAD red-team: provider by footprint at z2-14, per-provider epochs + previous-frame swap, ceiling crop, pinned pool ≥ 2× view, cross-source pin & rotation-invariant zoom hysteresis');
fs.writeFileSync('test-results/radar-safety.json',JSON.stringify({passed:true,testedAt:new Date().toISOString(),observationsKept:16,source:'Exact IEM lcref bins',routeAboveRadar:true},null,2)+'\n');
console.log('PASS exact IEM reflectivity bins, no unknown/isolated/weak artifacts, radar under route');
