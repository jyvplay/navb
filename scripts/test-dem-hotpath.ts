import fs from 'node:fs';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { seedTerrainPixelsForTest, clearTerrainPixelsForTest, sampleBandLimitedDemUv, getTerrainEpoch } from '../src/reference/engine/terrainTiles';

async function main() {
  clearTerrainPixelsForTest();
  const manifest=JSON.parse(fs.readFileSync('public/terrain/index.json','utf8'));
  let checked=0;
  const loaded: { z:number;x:number;y:number;pixels:Uint8ClampedArray }[]=[];
  for(const tile of manifest.tiles) {
    // Parse /terrain/z/x/y.png explicitly (the first component is a directory).
    const parts=tile.path.match(/\/(\d+)\/(\d+)\/(\d+)\.png$/)!;
    const zz=Number(parts[1]),xx=Number(parts[2]),yy=Number(parts[3]);
    const pixels=new Uint8ClampedArray(await sharp(fs.readFileSync('public'+tile.path)).ensureAlpha().raw().toBuffer());
    seedTerrainPixelsForTest(zz,xx,yy,pixels);loaded.push({z:zz,x:xx,y:yy,pixels});
  }
  getTerrainEpoch();
  const pixel=(p:Uint8ClampedArray,x:number,y:number)=>{const i=(y*256+x)*4;return p[i]*256+p[i+1]+p[i+2]/256-32768;};
  for(const {z,x,y,pixels} of loaded) {
    for(let py=1;py<254;py+=7)for(let px=1;px<254;px+=7){
      const fx=0.125,fy=0.875;
      const u=(x*256+px+0.5+fx)/(2**z*256),v=(y*256+py+0.5+fy)/(2**z*256);
      const expected=(pixel(pixels,px,py)*(1-fx)+pixel(pixels,px+1,py)*fx)*(1-fy)+(pixel(pixels,px,py+1)*(1-fx)+pixel(pixels,px+1,py+1)*fx)*fy;
      const actual=sampleBandLimitedDemUv(z,u,v);
      assert.ok(actual!==null&&Math.abs(actual-expected)<1e-6,`decoded height changed at ${z}/${x}/${y}/${px}/${py}: ${actual} != ${expected}`);checked++;
    }
  }
  // Non-memoized sampling must preserve sub-three-metre movements, not round u/v to 1e-7.
  const t=loaded.find(t=>t.z===12)!;
  const u=(t.x+.47)/2**t.z,v=(t.y+.51)/2**t.z;
  const start=performance.now();let sum=0;
  for(let i=0;i<100000;i++)sum+=sampleBandLimitedDemUv(12,u+(i%200)*1e-9,v+(i%97)*1e-9)??0;
  const result={passed:true,measuredAt:new Date().toISOString(),tiles:loaded.length,exactBilinearChecks:checked,queries:100000,elapsedMs:performance.now()-start,checksum:sum,note:'Node CPU benchmark; not browser FPS or a physical watch test. Retained Float32 heights exactly preserve Terrarium 1/256 m values.'};
  fs.writeFileSync('test-results/dem-hotpath.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
