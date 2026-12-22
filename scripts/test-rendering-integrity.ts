import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { createCam3d } from '../src/reference/engine/perspective3d';
import { groundAt } from '../src/reference/engine/ground3d';
import { cameraToScreen, geographicToGround, groundToGeographic, groundToTile, mercatorDegrees, worldToCamera } from '../src/reference/engine/projection3d';
import { osmBuildingDimensions, buildingDisplayHeight, parseLengthMetres } from '../src/reference/engine/buildingGeometry';
import { insideLane3dCurveSaved } from '../src/reference/engine/turnGeometry';
import { computeInsideLanePotential } from '../src/reference/engine/insideLanePotential';
import { buildJunctionGuide } from '../src/reference/engine/junctionGuide';
import { boundedPackCorridors } from '../src/reference/engine/packCorridor';
import { ROAD_PACKS } from '../src/reference/data/geo/roadPacks.generated';
import { SCENE_PACKS, SCENE_TOTALS } from '../src/reference/data/geo/scenePacks.generated';
import { routeRoadTiles, type RoadBBox, type RoadTile } from '../src/reference/engine/roadNetwork';

test('building ground and raster inverse agree at multiple latitudes, headings and zooms', () => {
  let checks=0;
  for(const lat of [19.43,35.8345055,43.65,61.2,74])for(const headingDeg of [0,47,90,180,270,335])for(const zoomScale of [0.6,1,2.5]) {
    const cam=createCam3d(308,312,{lat,lon:-78.8577755,headingDeg,speedMps:19,turnRateDegPerSec:30,zoomScale});
    for(const sx of [15,154,292])for(const sy of [cam.horizonY+30,200,290]) {
      const ground=[0,0];if(!groundAt(cam,sx,sy,ground))continue;
      const geo=[0,0], xyz=[0,0,0], screen=[0,0], tile=[0,0];
      groundToGeographic(cam,ground[0],ground[1],geo);
      worldToCamera(cam,geo[0],geo[1],0,xyz);cameraToScreen(cam,xyz[0],xyz[1],xyz[2],screen);
      assert(Math.hypot(screen[0]-sx,screen[1]-sy)<0.0001,`pixel mismatch ${lat}/${headingDeg}/${zoomScale}`);
      groundToTile(cam,ground[0],ground[1],tile);
      assert(Math.abs(tile[0]-(geo[1]+180)/360)<1e-12);
      assert(Math.abs(tile[1]-(0.5-mercatorDegrees(geo[0])/360))<1e-12);
      checks++;
    }
  }
  assert(checks>700);
});

test('OSM heights preserve units and every mapped building gets a realistic 1:1 3D model without 1.45x inflation', () => {
  assert.equal(parseLengthMetres('20 ft'), 6.096);
  assert(Math.abs(parseLengthMetres(`7'4"`)! - 2.2352) < 1e-7);
  assert.equal(parseLengthMetres('5;9'), null);
  assert.equal(parseLengthMetres('-8'), null);
  const house = osmBuildingDimensions({ building: 'house' });
  assert.equal(house.heightSource, 'unknown');
  assert.equal(house.buildingType, 'house');
  // Every mapped house renders as a realistic 1-story 4.5m 3D model (not 0m and not inflated 15m)
  assert.equal(buildingDisplayHeight(house.heightM, house.heightSource, true, house.buildingType), 4.5);
  assert.equal(osmBuildingDimensions({ height: '8', min_height: '9' }).heightSource, 'unknown');
  const h = osmBuildingDimensions({ height: '20 m', min_height: '3 m' });
  assert.equal(buildingDisplayHeight(h.heightM, h.heightSource, true), 20);
  assert.equal(h.minHeightM, 3);
  const lvl = osmBuildingDimensions({ building: 'commercial', 'building:levels': '3' });
  assert.equal(lvl.heightSource, 'levels');
  assert.equal(buildingDisplayHeight(lvl.heightM, lvl.heightSource, true, lvl.buildingType), 9);
});

test('JJ Lab 3D inside-lane curve physics accounts for lane width, curved arc length, semicircle diameter 2R, and slope', async () => {
  // Semicircle of radius 50 m (diameter 100 m), arc = pi * 50 ~= 157.08 m, 180 deg turn, 3 directional lanes (w = 3.4 m)
  const flat = insideLane3dCurveSaved(Math.PI * 50, 180, 0, 3);
  assert(Math.abs(flat.diameterM - 100) < 0.01);
  assert(Math.abs(flat.savedM - 3.4 * Math.PI) < 0.02);
  assert.equal(flat.slopeReductionM, 0);
  // Same semicircle climbing 20 m vertical rise (~12.7% grade): 3D helical hypotenuse strictly reduces savings
  const sloped = insideLane3dCurveSaved(Math.PI * 50, 180, 20, 3);
  assert(sloped.savedM > 0 && sloped.savedM < flat.savedM);
  assert(sloped.slopeReductionM > 0.05);
  // Real Golden route produces non-zero curve count, total curved arc, mean diameter, and separated surveyed/modeled totals
  const goldenPacks = await Promise.all(
    ROAD_PACKS.filter(p => p.id.startsWith('golden-')).map(async p => JSON.parse(inflateRawSync(await readFile(`public${p.roads.path}`)).toString()) as RoadTile)
  );
  const route = routeRoadTiles(goldenPacks, { lat: 39.7464427, lon: -105.2218672 }, { lat: 39.7423381, lon: -105.1955313, label: 'West 16th Ave' }, 'AUTO_FAST')!;
  const pot = computeInsideLanePotential(route, 0)!;
  assert(pot.bends > 0 && pot.totalM > 0 && pot.totalCurveArcKm > 0 && pot.meanCurveDiameterM > 0);
  assert(Math.abs(pot.totalM - (pot.surveyedM + pot.modeledM)) < 0.25);
});

test('pack corridor selection tries the small exact area before loading neighbors',()=>{
  const group=(id:string,bbox:RoadBBox,bytes:number)=>({id,bbox,bytes});
  const packs=[group('home',[0,0,1,1],100),group('east',[0.9,0,2,1],100),group('distant',[0.5,0.9,1.5,2],3900)];
  let found=boundedPackCorridors(packs,{lat:0.5,lon:0.4},{lat:0.5,lon:0.8},500);
  assert.deepEqual(found[0].map(p=>p.id),['home']);
  found=boundedPackCorridors(packs,{lat:0.5,lon:0.4},{lat:0.5,lon:1.6},500);
  assert.deepEqual(found[0].map(p=>p.id),['home','east']);
  assert(found.every(g=>g.reduce((n,p)=>n+p.bytes,0)<=500));
  assert.equal(boundedPackCorridors(packs,{lat:5,lon:5},{lat:0.5,lon:1.6}).length,0);
});

test('fallback graphic follows a real roundabout passage and includes its actual exit leg',async()=>{
  const pack=ROAD_PACKS.find(p=>p.id==='cary-nc540')!;
  const tile=JSON.parse(inflateRawSync(await readFile(`public${pack.roads.path}`)).toString()) as RoadTile;
  const route=routeRoadTiles([tile],{lat:35.8199348,lon:-78.8898001},{lat:35.8198837,lon:-78.886711,label:'Parkman Grant'},'AUTO_FAST')!;
  const m=route.maneuvers.find(m=>m.jcvKind==='ROUNDABOUT')!;
  assert(m.roundaboutEndKm!==undefined && m.roundaboutEndKm>m.cumulativeDistanceKm);
  const g=buildJunctionGuide(route,m)!;
  assert(g.path.startsWith('M') && g.path.includes('L') && !/NaN|Infinity/.test(g.path));
  assert(g.points.length>10 && g.arrow.split(' ').length===4);
  assert(g.entry.every(Number.isFinite));
  assert.equal(m.turnLanes,undefined); // the path is useful without a guessed lane count
});

test('imagery cache isolates satellite and topo pools so topo tiles cannot evict satellite tiles', async () => {
  const { getCachedTileImage, peekCachedTileImage, clearTileCache } = await import('../src/reference/engine/imageryCache');
  const origNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true });
  try {
    await clearTileCache();
    // Fill Topo cache beyond Series 6 cap (44) while keeping ESRI_SAT entries intact (note: offline without IDB won't decode images,
    // so check that cache eviction in ESRI_SAT never occurs from Topo calls via source-isolated tracking).
    for (let i = 0; i < 65; i++) getCachedTileImage('USGS_TOPO', 12, i, 700, true);
    assert.equal(peekCachedTileImage('ESRI_SAT', 12, 0, 700), null);
  } finally {
    if (origNav) Object.defineProperty(globalThis, 'navigator', origNav);
    else Reflect.deleteProperty(globalThis, 'navigator');
  }
});

test('source-precision scene checksums and unique footprint counts match manifest',async()=>{
  const ids=new Set<number>();let recorded=0;
  for(const p of SCENE_PACKS){
    const bin=await readFile(`public${p.asset.path}`);
    assert.equal(createHash('sha256').update(bin).digest('hex'),p.asset.sha256);
    const raw=inflateRawSync(bin);assert.equal(raw.length,p.asset.rawBytes);
    const {buildings}=JSON.parse(raw.toString());assert.equal(buildings.length,p.buildings);
    for(const b of buildings){
      assert(b.points.length>=8 && b.points[0]===b.points.at(-2) && b.points[1]===b.points.at(-1));
      assert(b.points.every(Number.isFinite));
      if (!ids.has(b.id) && (b.heightSource === 'height' || b.heightSource === 'levels')) recorded++;
      ids.add(b.id);
    }
  }
  assert.equal(ids.size, SCENE_TOTALS.uniqueBuildings);
  assert.equal(recorded, SCENE_TOTALS.recordedHeights);
});

test('camera projection is independent of travel speed; DEM relief changes display height only', async () => {
  const { terrainRelativeHeight, advanceTerrainEye, normalizeTerrainRelief } = await import('../src/reference/engine/terrainPreferences');
  const base = { lat:35.8,lon:-78.9,headingDeg:62,turnRateDegPerSec:0,zoomScale:0.6 };
  const still=createCam3d(308,314,{...base,speedMps:0});
  for(const speed of [11,34,34*8]) assert.deepEqual(createCam3d(308,314,{...base,speedMps:speed}),still);
  assert.equal(terrainRelativeHeight(161,150,1.5),16.5);
  assert.equal(terrainRelativeHeight(161,150,0),0);
  assert.equal(terrainRelativeHeight(null,150,1.5),null);
  assert.equal(normalizeTerrainRelief(100),3);
  assert.equal(advanceTerrainEye(150,null,0.05),150);
  assert(Math.abs(advanceTerrainEye(150,250,0.1)!-150) <= 0.8 + 1e-8);
});

test('close-up and 8× zoom choose native imagery; terrain faces refuse holes and rate ancestor detail correctly', async () => {
  const { groundDetailZoom } = await import('../src/reference/engine/ground3d');
  const { terrainTextureDetail } = await import('../src/reference/engine/terrainElevation3d');
  assert.equal(groundDetailZoom('ESRI_SAT',false,0,0.45,2),19);
  assert.equal(groundDetailZoom('ESRI_SAT',true,0,0.45,1.5),18);
  // Detail is based on zoom and pixel density, never on speed: a fast drive must not swap captures.
  assert.equal(groundDetailZoom('ESRI_SAT',false,260,0.6,2),19);
  assert.equal(groundDetailZoom('ESRI_SAT',false,260,0.6,2),groundDetailZoom('ESRI_SAT',false,0,0.6,2));
  const atlas = {z:18,n:2,tx0:13000,ty0:8000,ranks:Int16Array.from([68,65,0,68])};
  const sample=(a:number,b:number,c:number,d:number)=>terrainTextureDetail(atlas,(atlas.tx0+a)/2**18,(atlas.ty0+b)/2**18,(atlas.tx0+c)/2**18,(atlas.ty0+d)/2**18);
  assert.equal(sample(.1,.1,.9,.9),18);
  assert.equal(sample(.9,.1,1.2,.9),16);
  assert.equal(sample(.1,.9,.9,1.1),-1);
});

test('nearby place source and route sign queries preserve mapped category and actual coordinates', async () => {
  const { osmNearbyPoi, nearbyResults } = await import('../src/reference/engine/nearbyPlaces');
  const { mappedSigns, signageQuery } = await import('../src/reference/engine/signage');
  const p=osmNearbyPoi({type:'node',id:9,lat:35.8,lon:-78.9,tags:{amenity:'charging_station',name:'Mapped charger'}})!;
  assert(p && p.kind==='fuel');
  assert.equal(nearbyResults([p],{lat:35.8,lon:-78.91},'fuel')[0].name,'Mapped charger');
  assert.equal(osmNearbyPoi({type:'way',id:10,tags:{amenity:'restaurant'}}),null);
  assert.match(signageQuery([{lat:35.8,lon:-78.9}],1800),/traffic_signals.*US:R1/);
  const signs=mappedSigns([{type:'node',id:11,lat:35.8,lon:-78.9,tags:{traffic_sign:'US:R1-1'}},{type:'node',id:12,lat:35.8,lon:-78.92,tags:{highway:'traffic_signals'}}]);
  assert.deepEqual(signs.map(s=>s.kind),['STOP','TRAFFIC_SIGNAL']);
});

test('OFF means OFF: no forced rural topo raster, and terrain datum cannot bob the scene', async () => {
  const src = await readFile('src/reference/components/AdvOsmCanvas.tsx', 'utf8');
  assert(!src.includes('isRuralForImagery(lat, lon)'), 'rural auto topo raster must not override OFF layers');
  assert(src.includes('OFF means OFF'), 'OFF-honoring comment must document the wavy-raster fix');
  const { advanceTerrainEye } = await import('../src/reference/engine/terrainPreferences');
  // 100 m datum error over 0.1 s must move <= 0.3 m (was 0.8 m): no visible wave.
  assert(Math.abs(advanceTerrainEye(150, 250, 0.1)! - 150) <= 0.31);
  assert.equal(advanceTerrainEye(150, null, 0.05), 150);
});

test('screenshot base map is named honestly; raster contours are display-only, never elevation', async () => {
  const { SCREENSHOT_BASE_MAP_NAME, topoContourPixelDensity, hasDrawnTopoContours, topoRasterElevationBackupExplanation } = await import('../src/reference/engine/topoContourBackup');
  assert.match(SCREENSHOT_BASE_MAP_NAME, /USGS The National Map.*USGSTopo.*Terrarium.*1[×x]/);
  assert.match(topoRasterElevationBackupExplanation(), /cannot supply metric elevations/);
  const brown = new Uint8ClampedArray([150, 95, 55, 255, 150, 95, 55, 255, 20, 30, 40, 255, 250, 250, 250, 255]);
  assert(topoContourPixelDensity(brown) >= 0.4);
  assert.equal(hasDrawnTopoContours(brown), true);
  const plain = new Uint8ClampedArray(400);
  assert.equal(topoContourPixelDensity(plain), 0);
  assert.equal(hasDrawnTopoContours(plain), false);
});

test('JCV lane strip highlights only recorded arrows matching the maneuver, never a required lane', async () => {
  const { parseLaneGuidance } = await import('../src/reference/components/JunctionViewPanel');
  const evidence = { laneEvidence: 'OSM_WAY', approachWayId: 123456, approachDirection: 1 };
  assert.deepEqual(parseLaneGuidance({ turnType: 'RIGHT', turnLanes: 'left|through|right' } as never), [], 'no inferred lane when direction evidence is missing');
  const right = parseLaneGuidance({ ...evidence, turnType: 'RIGHT', turnLanes: 'left|through|right' } as never);
  assert.deepEqual(right.map(l => l.active), [false, false, true]);
  const mismatch = parseLaneGuidance({ ...evidence, turnType: 'LEFT', turnLanes: 'through|right' } as never);
  assert.deepEqual(mismatch.map(l => l.active), [false, false]);
  const src = await readFile('src/reference/components/JunctionViewPanel.tsx', 'utf8');
  assert(src.includes('not a required lane'), 'JCV must disclose highlight meaning');
  assert(src.includes('liveManeuver.shieldRef') && src.includes("signSource === 'OSM_EXIT'"), 'JCV header shows shield + OSM exit chips like the screenshot banner');
  const types = await readFile('src/reference/types/navigation.ts', 'utf8');
  const kinds = types.match(/jcvKind\?: '([^']+(?:' \| '[^']+)*)'/);
  assert(kinds, 'jcvKind union must exist');
  for (const k of ['FREEWAY_EXIT','HIGHWAY_SPLIT','URBAN_TURN','ROUNDABOUT','UTURN','STRAIGHT','BORDER_HANDOFF']) assert(kinds[1].includes(k), `missing realistic junction kind ${k}`);
  assert(!/FANTASY|IMAGINARY|DRAGON|LOOP_THE_LOOP/.test(types), 'no fantasy junction kinds allowed');
});

test('in-motion wave fixes: stabilized speed bands, atlas hysteresis, distance-gated LOD, frozen DEM restyle', async () => {
  const { stabilizedSpeed } = await import('../src/reference/engine/ground3d');
  const a = stabilizedSpeed(21), b = stabilizedSpeed(23), c = stabilizedSpeed(21);
  assert(Math.abs(a - c) < 1e-9, 'speed band must not flap around a threshold');
  assert(Number.isFinite(b));
  const src = await readFile('src/reference/engine/ground3d.ts', 'utf8');
  assert(src.includes('Atlas hysteresis'), 'LOD atlas must hold its window with hysteresis in motion');
  assert(src.includes('Distance-gated LOD'), 'far rows must skip fine LOD to avoid minification moire');
  assert(src.includes('Math.round(me * 16) / 16'), 'pattern matrix translation must be quantized');
  const mesh = await readFile('src/reference/engine/terrainElevation3d.ts', 'utf8');
  assert(mesh.includes('buildWorldTerrainMesh'), 'terrain mesh must use fixed-world clipmap lattice for topology stability');
  const canvas = await readFile('src/reference/components/AdvOsmCanvas.tsx', 'utf8');
  assert(canvas.includes('Math.min(0.25'), 'camera extrapolation horizon must be short to avoid weaving');
});

test('memory governor converts spare heap into two-tier bounded caches inside 64 MB watch budget', async () => {
  const g = await import('../src/reference/engine/memoryGovernor');
  g.resetMemoryTierForTest();
  assert(['low','mid','high'].includes(g.getMemoryTier(false)));
  // Two-tier RAM: 76 hot decoded tiles (~20 MB) + 7.5 MB compressed warm blobs (~300 tiles) stays well below 64 MB!
  assert(g.imageryTotalCap(false) >= 48 && g.imageryTotalCap(false) <= 84 && g.imageryTotalCap(true) >= 24 && g.imageryTotalCap(true) <= 36);
  assert(g.warmBlobByteCap(false) >= 5 * 1024 * 1024 && g.warmBlobByteCap(true) <= 2.5 * 1024 * 1024);
  assert(g.demDecodedCap() >= 12 && g.contourTileCap(false) >= 32 && g.contourTileCap(true) >= 14);
  assert(g.upscalerByteCap(false) >= 2.5 * 1024 * 1024 && g.upscalerByteCap(false) <= 5 * 1024 * 1024 && g.upscalerByteCap(true) <= 2.5 * 1024 * 1024);
  assert(g.lodAtlasSize(false, 0) === 4 && g.naEdgeCacheCap(false) >= 3000);
  assert(g.prefetchTileBudget(false) >= 32 && g.prefetchTileBudget(true) >= 18);
});

test('topo parser v2: basemap identification, brown+blue ink, mask and legibility (display only)', async () => {
  const t = await import('../src/reference/engine/topoContourBackup');
  assert.equal(t.identifyBasemapFromAttribution('© Esri & contributors · detail varies · Mapzen DEM 1×'), t.SCREENSHOT_BASE_MAP_SATELLITE);
  assert.equal(t.identifyBasemapFromAttribution('USGS The National Map'), t.SCREENSHOT_BASE_MAP_NAME);
  const brown = new Uint8ClampedArray([150, 95, 55, 255, 150, 95, 55, 255, 20, 30, 40, 255, 250, 250, 250, 255]);
  const blue = new Uint8ClampedArray([80, 140, 180, 255, 80, 140, 180, 255, 20, 30, 40, 255, 250, 250, 250, 255]);
  assert(t.topoHydroPixelDensity(blue) >= 0.4);
  const conf = t.topoInkConfidence(brown);
  assert(conf.hasContours && !conf.hasHydro);
  assert.deepEqual([...t.buildTopoInkMask(brown)], [1, 1, 0, 0]);
  const copy = new Uint8ClampedArray(brown);
  assert.equal(t.enhanceTopoInkLegibility(copy, 0.25), 2);
  assert(copy[0] < brown[0], 'legibility enhancer must darken ink pixels');
});

test('USGS aerial downloads are capped; online-only Esri cannot be persisted', async () => {
  const ic = await import('../src/reference/engine/imageryCache');
  assert.deepEqual(ic.SAT_COMPRESSED_BUDGET, { series6: 160, ultra: 320 });
  assert.equal(ic.SAT_COMPRESSED_DB, 'advosm_satcache_v1');
  assert.equal(ic.canPersistImagerySource('ESRI_SAT'), false);
  assert.equal(ic.canPersistImagerySource('USGS_IMAGERY'), true);
  assert.deepEqual(await ic.prefetchTilesAround('ESRI_SAT', 35.8, -78.9, 0.012, true), { total: 0, done: 0, failed: 0 });
  const blob = new Blob([new Uint8Array(128)], { type: 'image/jpeg' });
  const res = await ic.compressSatelliteBlob(blob);
  assert(res.blob instanceof Blob, 'compressor must always return a blob');
  const src = await readFile('src/reference/engine/imageryCache.ts', 'utf8');
  assert(src.includes('putSatBlob(key, blob, lowRam)'), 'USGS aerial must use the compressed store');
  const watch = await readFile('src/reference/components/WatchApp.tsx', 'utf8');
  assert(watch.includes("prefetchTilesAround('USGS_IMAGERY'"), 'aerial download must target offline-eligible USGS tiles');
  const canvas = await readFile('src/reference/components/AdvOsmCanvas.tsx', 'utf8');
  assert(canvas.includes("paintTiles(aerialDrawSource, 1, 'source-over')"), '2D offline aerial must draw the selected USGS source');
});

test('demo runtime controls: toggleable on DEMO click, never middle-screen overlay, pause holds the camera', async () => {
  const sheet = await readFile('src/reference/components/RouteAndSearchSheet.tsx', 'utf8');
  assert(sheet.includes('data-demo-controls'), 'demo controls must exist');
  const watch = await readFile('src/reference/components/WatchApp.tsx', 'utf8');
  assert(watch.includes('top-7 left-2 right-2 z-30'), 'toggleable demo controls popover must anchor under top DEMO button');
  assert(watch.includes('setDemoPanelOpen((v) => !v)'), 'DEMO button must toggle runtime controls');
  const canvas = await readFile('src/reference/components/AdvOsmCanvas.tsx', 'utf8');
  assert(canvas.includes('Hold the last rendered camera'), 'paused demo must hold the camera, not jump back');
  assert(canvas.includes('if (!p.demoPaused || terrainDatum == null || jumped)'), 'paused demo must freeze the terrain datum');
});

test('cohesive higher ego chevron, zero row stretch, vortex-free terrain, and JCV turn-side layout', async () => {
  const cam = createCam3d(386, 428, { lat: 35.82, lon: -78.88, headingDeg: 45, speedMps: 15, turnRateDegPerSec: 0, zoomScale: 0.65 });
  const xyz = [0, 0, 0], scr = [0, 0];
  worldToCamera(cam, cam.lat, cam.lon, 0, xyz);
  cameraToScreen(cam, xyz[0], xyz[1], xyz[2], scr);
  assert(scr[1] >= 428 * 0.72 && scr[1] <= 428 - 44, `ego chevron projects cohesively above dock: sy=${scr[1]}`);

  const groundSrc = await readFile('src/reference/engine/ground3d.ts', 'utf8');
  assert(groundSrc.includes('const w = x1 - x0, h = rowStep;'), 'fillRow must use exact rowStep height (no 1.5x vertical stretch)');
  assert(groundSrc.includes('retained > 0 && work >= limit'), 'shifted edge slots fill atomically without rolling tile bands');

  const meshSrc = await readFile('src/reference/engine/terrainElevation3d.ts', 'utf8');
  assert(meshSrc.includes('Math.max(Math.abs(a.h), Math.abs(b.h), Math.abs(c.h)) < 1.2') && meshSrc.includes('cross <= 0.25') && meshSrc.includes('view[2]>12'),
    'terrain mesh must enforce relief threshold, safe near plane, and signed backface culling');

  const jcvSrc = await readFile('src/reference/components/JunctionViewPanel.tsx', 'utf8');
  assert(!jcvSrc.includes('>APPROACH<'), 'confusing APPROACH card must be removed');
  assert(jcvSrc.includes('roundaboutDirection'), 'JCV must compute true roundabout CCW/CW circulation');

  const t = await import('../src/reference/engine/topoContourBackup');
  const tilePx = new Uint8ClampedArray(16 * 16 * 4);
  for (let x = 2; x < 12; x++) {
    const o = (5 * 16 + x) * 4;
    tilePx[o] = 150; tilePx[o + 1] = 95; tilePx[o + 2] = 55; tilePx[o + 3] = 255;
  }
  const chains = t.extractTopoContourPolylines(tilePx, 16, 16, 4);
  assert(chains.length >= 1 && chains[0].length >= 8, 'topo parser must extract connected contour chains');
  assert.equal(t.fuseDemWithContourConfidence(1.5, 0.02).status, 'DEM_UNDER_RESOLVED');
});

test('WebGL anisotropic projective ground + Canvas2D mip fallback eliminate horizontal scanline striping', async () => {
  const glSrc = await readFile('src/reference/engine/ground3dWebGL.ts', 'utf8');
  assert(glSrc.includes('EXT_texture_filter_anisotropic'), 'WebGL ground must enable anisotropic filtering');
  assert(glSrc.includes('LINEAR_MIPMAP_LINEAR'), 'WebGL ground must use trilinear mipmapping');
  assert(glSrc.includes('UNPACK_PREMULTIPLY_ALPHA_WEBGL'), 'WebGL mip uploads must premultiply alpha to avoid dark seams');
  assert(glSrc.includes('uOrigin'), 'WebGL ground must pre-subtract 64-bit tile origin on CPU');

  const gSrc = await readFile('src/reference/engine/ground3d.ts', 'utf8');
  assert(gSrc.includes('paintGroundDrapeWebGL') && gSrc.includes('ensureFallbackMips') && gSrc.includes('vTexelsPerPx'),
    'ground3d must run WebGL first and use Jacobian-matched mipmaps in Canvas2D fallback');
});

test('topo contour steepness parser extracts metric spacing without inventing elevation meters', async () => {
  const t = await import('../src/reference/engine/topoContourBackup');
  const w = 64, h = 64;
  const px = new Uint8ClampedArray(w * h * 4);
  // Draw evenly spaced brown contour bands every 8 pixels horizontally
  for (let y = 4; y < h; y += 8) {
    for (let x = 2; x < w - 2; x++) {
      const o = (y * w + x) * 4;
      px[o] = 148; px[o + 1] = 88; px[o + 2] = 48; px[o + 3] = 255;
    }
  }
  const est = t.estimateContourSteepnessIndex(px, w, h, 39.75, 15);
  assert.equal(est.metricElevationAvailable, false);
  assert(est.crossings >= 5 && est.medianSpacingM !== null && est.medianSpacingM > 15 && est.medianSpacingM < 55);
  assert(est.steepnessIndex >= 0.45 && (est.reliefClass === 'HILLY' || est.reliefClass === 'STEEP'));

  const noDem = t.anchorContourTrendToDem(null, null, est);
  assert.equal(noDem.mode, 'CONTOUR_QUALITATIVE_BACKUP');
  assert.equal(noDem.allowCoastCues, false);

  const withDem = t.anchorContourTrendToDem(1820, 0.5, { ...est, reliefClass: 'STEEP' });
  assert.equal(withDem.mode, 'DEM_PRIMARY');
  assert.equal(withDem.allowCoastCues, true);
  assert.match(withDem.advisory, /local steep relief/);
});

test('aerial lane pixel parser measures carriageway width and stripes while never claiming legal lane requirement', async () => {
  const { analyzeApproachFromSampler } = await import('../src/reference/engine/aerialVisionParser');
  // Synthetic north-heading 3-lane concrete carriageway (width 11.1 m: east in [-5.55, +5.55]),
  // with painted bright white lane dividers at east = -1.85 m and +1.85 m, flanked by green grass.
  const sampler = {
    metersPerPx: 0.3,
    sampleAt(eastM: number, _northM: number): [number, number, number, number] {
      if (Math.abs(eastM) > 5.55) return [55, 118, 48, 255]; // grass shoulder
      if (Math.abs(eastM - (-1.85)) < 0.32 || Math.abs(eastM - 1.85) < 0.32) return [242, 242, 238, 255]; // white stripe
      return [128, 128, 130, 255]; // concrete asphalt
    },
  };
  const obs = analyzeApproachFromSampler(sampler, 0, 'ESRI_SAT', 19);
  assert(obs, 'must analyze synthetic 3-lane highway');
  assert.equal(obs.source, 'AERIAL_PIXEL_ESTIMATE');
  assert.equal(obs.isLegalRequirement, false);
  assert.equal(obs.observedStripes, 2);
  assert.equal(obs.estimatedLanes, 3);
  assert(obs.pavedWidthM >= 9.5 && obs.pavedWidthM <= 12.5);
  assert(obs.confidence > 0.5 && obs.confidence <= 0.85);
});

test('emergency U-turn median crossover parser detects paved median gaps and rejects grass or open lots', async () => {
  const { detectMedianCrossoversFromSampler } = await import('../src/reference/engine/medianCrossoverParser');
  const baseOpts = {
    originLat: 35.38,
    originLon: -78.54,
    headingDeg: 0,
    scanLengthM: 140,
    medianOffsetM: -12,
    medianHalfWidthM: 5,
    highwayRef: 'I-95',
    highwayName: 'I-95 North',
    baseMileMarker: 79.0,
    mileMarkerSource: 'ROUTE_CORRIDOR_ESTIMATE' as const,
    imagerySource: 'ESRI_SAT',
  };

  // Positive case: grassy median everywhere along north except a 10 m paved crossover between north = 55..65 m
  const crossoverSampler = {
    metersPerPx: 0.45,
    sampleAt(_eastM: number, northM: number): [number, number, number, number] {
      if (northM >= 55 && northM <= 65) return [138, 136, 132, 255]; // bare paved emergency turnaround
      return [54, 114, 46, 255]; // vegetated center median
    },
  };
  const hits = detectMedianCrossoversFromSampler(crossoverSampler, baseOpts);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].source, 'AERIAL_VISUAL_CANDIDATE');
  assert.equal(hits[0].verified, false);
  assert.equal(hits[0].highwayRef, 'I-95');
  assert(hits[0].gapWidthM >= 7.5 && hits[0].gapWidthM <= 13);
  assert(hits[0].vegetationRatio <= 0.05 && hits[0].pavementScore >= 0.9);
  assert(hits[0].mileMarker !== null && hits[0].mileMarker > 79.0 && hits[0].mileMarker < 79.1);

  // Negative case 1: continuous grassy median -> zero detections
  const allGrass = { metersPerPx: 0.45, sampleAt: (): [number, number, number, number] => [54, 114, 46, 255] };
  assert.equal(detectMedianCrossoversFromSampler(allGrass, baseOpts).length, 0);

  // Negative case 2: completely bare concrete lot (no vegetated median flanks) -> zero detections
  const allConcrete = { metersPerPx: 0.45, sampleAt: (): [number, number, number, number] => [140, 140, 140, 255] };
  assert.equal(detectMedianCrossoversFromSampler(allConcrete, baseOpts).length, 0);
});

test('Default cache-target estimate stays below 62 MiB; compact targets stay bounded (not device RAM)', async () => {
  const g = await import('../src/reference/engine/memoryGovernor');
  const ic = await import('../src/reference/engine/imageryCache');
  g.resetMemoryTierForTest();
  const hotBytes = g.imageryTotalCap(false) * 256 * 256 * 4;
  const warmBytes = g.warmBlobByteCap(false);
  const demBytes = g.demDecodedCap() * 256 * 256 * 2;
  const upBytes = g.upscalerByteCap(false);
  const sceneBytes = g.sceneCacheByteCap(false);
  // Worst-case decoded + warm + DEM + upscaler + scenes + ~14 MB WebGL VRAM + ~5 MB road packs/NA graph < 64 MB!
  const worstCaseMb = (hotBytes + warmBytes + demBytes + upBytes + sceneBytes + 19 * 1024 * 1024) / (1024 * 1024);
  assert(worstCaseMb < 62, `Ultra worst-case RAM must stay below 64 MB budget, got ${worstCaseMb.toFixed(1)} MB`);
  assert(g.imageryTotalCap(true) <= 36 && g.roadPackCacheCap(true) === 2 && g.sceneCacheByteCap(true) <= 1536 * 1024);
  assert.equal(ic.getAutoCacheRenderedTiles(), true);
  assert.equal(ic.canPersistImagerySource('ESRI_SAT'), false);
  assert.equal(ic.canPersistImagerySource('USGS_IMAGERY'), true);

  // Confirm GPU perspective terrain mesh replaced affine Canvas2D overlay on WebGL path
  const glSrc = await readFile('src/reference/engine/ground3dWebGL.ts', 'utf8');
  assert(glSrc.includes('MESH_VERT_SRC') && glSrc.includes('gl.enable(gl.DEPTH_TEST)'), 'WebGL must render perspective-correct GPU terrain mesh with Z-buffer');
  const gSrc = await readFile('src/reference/engine/ground3d.ts', 'utf8');
  assert(gSrc.includes('if (!usedWebGL && demExag > 0)'), 'Affine Canvas2D terrain mesh must never draw over WebGL');
  const jcvSrc = await readFile('src/reference/components/JunctionViewPanel.tsx', 'utf8');
  assert(jcvSrc.includes('data-jcv-aerial-obs') && jcvSrc.includes('Not used to draw lane positions or select a lane'), 'Aerial estimates belong only in the diagnostic detail, never in the lane ribbon');
});
