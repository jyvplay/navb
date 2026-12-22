export const SCREENSHOT_BASE_MAP_NAME='USGS The National Map · USGSTopo raster · Terrarium DEM · 1× true-scale display relief (adjustable)';
export const SCREENSHOT_BASE_MAP_SATELLITE='© Esri & contributors · detail varies · Mapzen DEM 1×';
export function identifyBasemapFromAttribution(text:string):string{if(/esri/i.test(text))return SCREENSHOT_BASE_MAP_SATELLITE;if(/usgs|national map/i.test(text))return SCREENSHOT_BASE_MAP_NAME;return'Unverified raster source';}
export function topoRasterElevationBackupExplanation():string{return'Topo raster pixels may provide display-only contour cues, but cannot supply metric elevations, route grades, or crest alerts. Those require a real DEM sample.';}
const rgb=(p:Uint8ClampedArray,i:number)=>[p[i],p[i+1],p[i+2],p[i+3]] as const;
function brown(p:Uint8ClampedArray,i:number):boolean{const[r,g,b,a]=rgb(p,i);return a>80&&r>=90&&r<=220&&g>=35&&g<=155&&b<=110&&r>g*1.14;}
function blue(p:Uint8ClampedArray,i:number):boolean{const[r,g,b,a]=rgb(p,i);return a>80&&b>r*1.1&&g>r*.9&&b>55;}
function lum(p:Uint8ClampedArray,i:number):number{return .2126*p[i]+.7152*p[i+1]+.0722*p[i+2];}
export function topoContourPixelDensity(p:Uint8ClampedArray):number{if(!(p instanceof Uint8ClampedArray)||p.length<8||p.length%4)return 0;let n=0,e=0;for(let i=4;i<p.length;i+=4){if(!p[i+3]||!p[i-1])continue;n++;if(Math.abs(lum(p,i)-lum(p,i-4))>=16)e++;}return n?e/n:0;}
export function hasDrawnTopoContours(p:Uint8ClampedArray):boolean{return topoContourPixelDensity(p)>=.04;}
export function topoHydroPixelDensity(p:Uint8ClampedArray):number{if(!(p instanceof Uint8ClampedArray)||p.length<4)return 0;let n=0;for(let i=0;i<p.length;i+=4)if(blue(p,i))n++;return n/(p.length/4);}
export function topoInkConfidence(p:Uint8ClampedArray):{hasContours:boolean;hasHydro:boolean;confidence:number}{let ink=0;for(let i=0;i<p.length;i+=4)if(brown(p,i))ink++;const density=ink/Math.max(1,p.length/4),hydro=topoHydroPixelDensity(p)>=.2;return{hasContours:density>=.15,hasHydro:hydro,confidence:Math.max(0,Math.min(1,density*2))};}
export function buildTopoInkMask(p:Uint8ClampedArray):Uint8Array{const out=new Uint8Array(Math.floor(p.length/4));for(let i=0;i<out.length;i++)out[i]=brown(p,i*4)?1:0;return out;}
export function enhanceTopoInkLegibility(p:Uint8ClampedArray,factor=.2):number{let changed=0;for(let i=0;i+3<p.length;i+=4){if(!brown(p,i))continue;for(let c=0;c<3;c++)p[i+c]=Math.max(0,Math.round(p[i+c]*(1-Math.max(0,Math.min(.8,factor)))));changed++;}return changed;}
export function extractTopoContourPolylines(p:Uint8ClampedArray,width:number,height:number,_threshold=4):number[][]{if(width<1||height<1||p.length<width*height*4)return[];const mask=buildTopoInkMask(p),seen=new Uint8Array(mask.length),out:number[][]=[];for(let start=0;start<mask.length;start++){if(!mask[start]||seen[start])continue;const queue=[start],points:number[]=[];seen[start]=1;for(let q=0;q<queue.length;q++){const idx=queue[q],x=idx%width,y=Math.floor(idx/width);points.push(x,y);for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){if(!dx&&!dy)continue;const nx=x+dx,ny=y+dy;if(nx<0||ny<0||nx>=width||ny>=height)continue;const ni=ny*width+nx;if(mask[ni]&&!seen[ni]){seen[ni]=1;queue.push(ni);}}}if(points.length>=8)out.push(points);}return out;}
export function fuseDemWithContourConfidence(elevationM:number|null,confidence:number):{status:'DEM_PRIMARY'|'DEM_UNDER_RESOLVED'|'CONTOUR_QUALITATIVE_BACKUP';elevationM:number|null}{if(elevationM===null||!Number.isFinite(elevationM))return{status:'CONTOUR_QUALITATIVE_BACKUP',elevationM:null};if(!Number.isFinite(confidence)||confidence<.1)return{status:'DEM_UNDER_RESOLVED',elevationM};return{status:'DEM_PRIMARY',elevationM};}
export interface ContourSteepnessEstimate{metricElevationAvailable:false;crossings:number;medianSpacingM:number|null;steepnessIndex:number;reliefClass:'FLAT'|'ROLLING'|'HILLY'|'STEEP';}
export function estimateContourSteepnessIndex(p:Uint8ClampedArray,width:number,height:number,_lat:number,contourIntervalM:number):ContourSteepnessEstimate{const rows:number[]=[];for(let y=0;y<height;y++){let hits=0;for(let x=1;x<width-1;x++)if(brown(p,(y*width+x)*4))hits++;if(hits>=Math.max(4,width*.12))rows.push(y);}const gaps:number[]=[];for(let i=1;i<rows.length;i++){const d=rows[i]-rows[i-1];if(d>=2)gaps.push(d);}gaps.sort((a,b)=>a-b);const pixels=gaps.length?gaps[Math.floor(gaps.length/2)]:null,spacing=pixels===null?null:pixels*4,index=spacing?Math.max(0,Math.min(1,contourIntervalM/spacing)):0,reliefClass=index>=.7?'STEEP':index>=.45?'HILLY':index>=.2?'ROLLING':'FLAT';return{metricElevationAvailable:false,crossings:rows.length,medianSpacingM:spacing,steepnessIndex:index,reliefClass};}
export function anchorContourTrendToDem(demM:number|null,resolutionM:number|null,estimate:ContourSteepnessEstimate):{mode:'DEM_PRIMARY'|'CONTOUR_QUALITATIVE_BACKUP';allowCoastCues:boolean;elevationM:number|null;advisory:string}{if(demM!==null&&Number.isFinite(demM)&&resolutionM!==null&&Number.isFinite(resolutionM))return{mode:'DEM_PRIMARY',allowCoastCues:true,elevationM:demM,advisory:estimate.reliefClass==='STEEP'?'DEM shows local steep relief.':'Elevation from DEM; raster ink remains display-only.'};return{mode:'CONTOUR_QUALITATIVE_BACKUP',allowCoastCues:false,elevationM:null,advisory:'Qualitative contour trend only; no metric elevation is inferred from raster pixels.'};}

export type TerrainGradeClass = 'FLAT' | 'GENTLE' | 'MODERATE' | 'STEEP' | 'EXTREME';

export interface DemSlopeAspectReport {
  available: boolean;
  reason?: string;
  elevationM: number | null;
  slopePct: number | null;
  slopeDeg: number | null;
  aspectDeg: number | null;
  aspectCompass: string | null;
  gradeClass: TerrainGradeClass | null;
  localRelief300mM: number | null;
  sourceNote: string;
}

const COMPASS_8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

/**
 * Exact 3×3 Horn finite-difference slope, compass aspect, and 300 m local relief span
 * computed strictly from real loaded DEM samples (Terrarium or SRTM .HGT).
 * Never synthesizes elevations when DEM tiles are absent.
 */
export function computeDemSlopeAspect(
  lat: number,
  lon: number,
  sampleElevationM: (la: number, lo: number) => number | null,
  stepM = 30,
): DemSlopeAspectReport {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 85) {
    return { available: false, reason: 'Coordinates outside DEM bounds', elevationM: null, slopePct: null, slopeDeg: null, aspectDeg: null, aspectCompass: null, gradeClass: null, localRelief300mM: null, sourceNote: 'No DEM sample' };
  }
  const cosLat = Math.max(0.15, Math.cos((lat * Math.PI) / 180));
  const dLat = stepM / 111_320;
  const dLon = stepM / (111_320 * cosLat);
  const grid: number[] = [];
  for (let row = -1; row <= 1; row++) {
    for (let col = -1; col <= 1; col++) {
      const v = sampleElevationM(lat - row * dLat, lon + col * dLon);
      if (v === null || !Number.isFinite(v)) {
        return {
          available: false,
          reason: 'No cached Terrarium/SRTM DEM tile covers this position yet.',
          elevationM: null, slopePct: null, slopeDeg: null, aspectDeg: null, aspectCompass: null, gradeClass: null, localRelief300mM: null,
          sourceNote: 'DEM tile uncached (no synthetic elevation substituted)',
        };
      }
      grid.push(v);
    }
  }
  // Horn's 3×3 weighted finite difference: [nw, n, ne, w, c, e, sw, s, se]
  const [nw, n, ne, w, c, e, sw, s, se] = grid;
  const dzdx = ((ne + 2 * e + se) - (nw + 2 * w + sw)) / (8 * stepM);
  const dzdy = ((nw + 2 * n + ne) - (sw + 2 * s + se)) / (8 * stepM);
  const riseRun = Math.hypot(dzdx, dzdy);
  const slopePct = Math.round(riseRun * 1000) / 10;
  const slopeDeg = Math.round((Math.atan(riseRun) * 180 / Math.PI) * 10) / 10;
  // Downhill aspect azimuth clockwise from North (0=N, 90=E, 180=S, 270=W)
  let aspectDeg: number | null = null;
  let aspectCompass: string | null = null;
  if (riseRun >= 0.005) {
    aspectDeg = Math.round(((Math.atan2(-dzdx, -dzdy) * 180 / Math.PI) + 360) % 360);
    aspectCompass = COMPASS_8[Math.round(aspectDeg / 45) % 8];
  }
  const gradeClass: TerrainGradeClass =
    slopePct < 3 ? 'FLAT' : slopePct < 8 ? 'GENTLE' : slopePct < 15 ? 'MODERATE' : slopePct < 30 ? 'STEEP' : 'EXTREME';

  // Local 300 m neighbourhood relief span (8 cardinal/diagonal probes at 150 m radius)
  const rLat = 150 / 111_320;
  const rLon = 150 / (111_320 * cosLat);
  let minE = c, maxE = c;
  for (const [dy, dx] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-0.71, -0.71], [-0.71, 0.71], [0.71, -0.71], [0.71, 0.71]]) {
    const v = sampleElevationM(lat + dy * rLat, lon + dx * rLon);
    if (v !== null && Number.isFinite(v)) {
      if (v < minE) minE = v;
      if (v > maxE) maxE = v;
    }
  }
  return {
    available: true,
    elevationM: Math.round(c * 10) / 10,
    slopePct,
    slopeDeg,
    aspectDeg,
    aspectCompass,
    gradeClass,
    localRelief300mM: Math.round((maxE - minE) * 10) / 10,
    sourceNote: 'Real cached DEM (3×3 Horn gradient; not a ground survey)',
  };
}
