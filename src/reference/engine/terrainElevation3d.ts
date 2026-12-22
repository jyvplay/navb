import { buildWorldTerrainMesh } from './worldTerrainMesh';
import { cachedRealElevation, getTerrainEpoch, requestTerrainTile, terrainTileAt, sampleStableTerrainUv, setTerrainLowRam } from './terrainTiles';
import { terrainDisplayZoom, terrainRenderRangeM, terrainRingM, horizonZoom } from './terrainHorizon';
import { groundToTile, localToCamera, cameraToScreen, type CameraProjection } from './projection3d';
import { computeDisplayReliefM, makeGroundFrame } from './groundFrame';

export interface TerrainAtlas { z: number; n: number; tx0: number; ty0: number; ranks: Int16Array | number[]; }
export const SCREENSHOT_BASE_MAP_TERRAIN = 'USGS The National Map · USGSTopo raster · Terrarium DEM · 1× true-scale display relief (adjustable)';

/** Actual DEM only: missing tiles remain null. */
export function sampleTerrainZ(lat: number, lon: number): number | null { return cachedRealElevation(lat, lon); }

let lastWarm = '', lastWarmAt = -Infinity, warming = false;
/** Multi-octave horizon DEM warm queue:
 * 1) z7 continental parent (1 tile = ~240 km) + z9 horizon grid (3×3 = ~120 km) so the 36 km horizon is rock-solid in 360°;
 * 2) z10 mid-field forward tiles (~4–15 km) so mid-range ridges transition smoothly;
 * 3) z12 near-field tiles around the eye and along the heading. */
export function warmTerrain3d(lat: number, lon: number, headingDeg = 0, speedMps = 0, heightM = 98, lowRam = false): void {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || warming || typeof document === 'undefined' || document.hidden) return;
  setTerrainLowRam(lowRam);
  const now = performance.now();
  if (now - lastWarmAt < 1600) return;
  const far = terrainRenderRangeM(heightM), z = horizonZoom(lat, far), near = terrainTileAt(lat, lon, 12);
  const key = `${near.x}/${near.y}/${z}/${Math.floor(headingDeg / 45)}`;
  if (lastWarm === key && now - lastWarmAt < 25_000) return;
  lastWarmAt = now; lastWarm = key; warming = true;
  const cos = Math.max(0.07, Math.cos((lat * Math.PI) / 180));
  const rad = (headingDeg * Math.PI) / 180;
  const work: Array<[number, number, number]> = [];
  const add = (la: number, lo: number, level: number) => {
    const t = terrainTileAt(la, lo, level);
    work.push([level, t.x, t.y]);
  };
  // Base terrain FIRST: load the full 360° z7 horizon grid (plus z6 safety fallback) so distant
  // mountains appear at the horizon immediately instead of popping in midway through a drive.
  const margin = (far * 1.18) / 111_320;
  add(lat, lon, 4);
  add(lat, lon, 5);
  add(lat, lon, 6);
  add(lat, lon, z);
  for (const la of [-1, 0, 1]) {
    for (const lo of [-1, 0, 1]) add(lat + la * margin, lon + (lo * margin) / cos, z);
  }
  // Full forward-FOV z9 fan out to ~34 km so ridges glide smoothly toward the camera as perspective changes.
  add(lat, lon, 9);
  for (const d of [0.10, 0.21, 0.31]) {
    for (const ang of [0, -0.58, 0.58]) {
      add(lat + Math.cos(rad + ang) * d, lon + (Math.sin(rad + ang) * d) / cos, 9);
    }
  }
  // Mid-range z10 fan (~4..12 km) + near z12 tiles.
  add(lat, lon, 10);
  for (const ang of [0, -0.52, 0.52]) {
    add(lat + Math.cos(rad + ang) * 0.085, lon + (Math.sin(rad + ang) * 0.085) / cos, 10);
  }
  add(lat, lon, 12);
  const nearDist = Math.min(0.035, 0.016 + speedMps * 0.000025);
  for (const angle of [0, -1.0, 1.0]) {
    add(lat + Math.cos(rad + angle) * nearDist, lon + (Math.sin(rad + angle) * nearDist) / cos, 12);
  }
  const jobs = Array.from(new Map(work.map((k) => [k.join('/'), k])).values());
  void (async () => {
    try {
      for (let i = 0; i < jobs.length; i += 4) {
        if (document.hidden) break;
        await Promise.all(jobs.slice(i, i + 4).map((k) => requestTerrainTile(...k)));
      }
    } finally {
      warming = false;
    }
  })();
}

export function terrainTextureDetail(atlas: TerrainAtlas, u0: number, v0: number, u1: number, v1: number): number {
  if (!atlas || atlas.n < 1 || atlas.ranks.length < atlas.n * atlas.n) return -1;
  const n = atlas.n, scale = 2 ** atlas.z;
  const x0 = Math.max(0, Math.min(n - 1, Math.floor(u0 * scale - atlas.tx0)));
  const x1 = Math.max(0, Math.min(n - 1, Math.floor(Math.max(u0, u1 - Number.EPSILON) * scale - atlas.tx0)));
  const y0 = Math.max(0, Math.min(n - 1, Math.floor(v0 * scale - atlas.ty0)));
  const y1 = Math.max(0, Math.min(n - 1, Math.floor(Math.max(v0, v1 - Number.EPSILON) * scale - atlas.ty0)));
  let best = Infinity;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const rank = Number(atlas.ranks[y * n + x]);
      if (!Number.isFinite(rank) || rank <= 0) return -1;
      best = Math.min(best, rank >= 68 ? 18 : rank >= 65 ? 16 : Math.floor(rank / 4));
    }
  }
  return Number.isFinite(best) ? best : -1;
}

interface Atlas extends TerrainAtlas { canvas: HTMLCanvasElement | null; tilePx: number; }
interface MeshPoint { x: number; y: number; u: number; v: number; h: number; depth: number; valid: boolean; }
const canvasMeshPoints: MeshPoint[] = [];
const canvasFaces: number[] = [];
let canvasMeshMetrics = { buildMs: 0, sampleHits: 0, sampleMisses: 0, cacheBytes: 0 };
export function canvasTerrainMetrics() { return canvasMeshMetrics; }

/** Bounded painter's-order Canvas fallback using the exact same Nyquist band-limited DEM,
 * physical Earth curvature drop, and horizon taper as the WebGL GPU mesh. */
export function paintElevatedTerrainMesh(
  ctx: CanvasRenderingContext2D,
  cam: CameraProjection,
  lods: Atlas[],
  datum: number | null,
  exag: number,
  lowRam: boolean,
  detail: { sharp: number }
): number {
  const frame = makeGroundFrame(datum, exag);
  if (!frame.active) return 0;
  // The software fallback uses the SAME world lattice/stitching as the GPU, with a
  // bounded 17×17 grid per octave (still 5× the old moving-grid vertex count).
  const far=terrainRenderRangeM(cam.camHeightM);
  const mesh=buildWorldTerrainMesh(cam,frame,lowRam,far,undefined,undefined,16);
  canvasMeshMetrics={buildMs:mesh.buildMs,sampleHits:mesh.sampleHits,sampleMisses:mesh.sampleMisses,cacheBytes:mesh.cacheBytes};
  const uv=[0,0],view=[0,0,0],sc=[0,0];
  for(let i=0;i<mesh.vertCount;i++) {
    const o=i*3,east=mesh.vertices[o],north=mesh.vertices[o+1],up=mesh.vertices[o+2];
    groundToTile(cam,east,north,uv); localToCamera(cam,east,north,up,view);
    cameraToScreen(cam,view[0],view[1],Math.max(12,view[2]),sc);
    const point=canvasMeshPoints[i]??(canvasMeshPoints[i]={x:0,y:0,u:0,v:0,h:0,depth:0,valid:false});
    point.x=sc[0];point.y=sc[1];point.u=uv[0];point.v=uv[1];point.h=up;point.depth=view[2];point.valid=view[2]>12;
  }
  canvasFaces.length=0;
  for(let i=0;i<mesh.indexCount;i+=3) {
    const a=canvasMeshPoints[mesh.indices[i]],b=canvasMeshPoints[mesh.indices[i+1]],c=canvasMeshPoints[mesh.indices[i+2]];
    if(!a.valid||!b.valid||!c.valid)continue;
    if(Math.max(a.x,b.x,c.x)<0||Math.min(a.x,b.x,c.x)>cam.w||Math.max(a.y,b.y,c.y)<0||Math.min(a.y,b.y,c.y)>cam.h)continue;
    canvasFaces.push(i);
  }
  canvasFaces.sort((i,j)=>{
    const d=(k:number)=>canvasMeshPoints[mesh.indices[k]].depth+canvasMeshPoints[mesh.indices[k+1]].depth+canvasMeshPoints[mesh.indices[k+2]].depth;
    return d(j)-d(i);
  });
  let count = 0;
  ctx.save();
  const face = (a: MeshPoint, b: MeshPoint, c: MeshPoint, t: number) => {
    if (!a.valid || !b.valid || !c.valid || Math.max(Math.abs(a.h), Math.abs(b.h), Math.abs(c.h)) < 1.2) return;
    if (Math.max(a.x, b.x, c.x) < 0 || Math.min(a.x, b.x, c.x) > cam.w || Math.max(a.y, b.y, c.y) < 0 || Math.min(a.y, b.y, c.y) > cam.h) return;
    // Back-face cull screen-inverted triangles so steep ridges never fold into weird positions
    const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    if (cross <= 0.25) return;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineTo(c.x, c.y);
    ctx.closePath();
    const atlas = lods.find((l) =>
      l.canvas &&
      [a, b, c].every((p) => {
        const x = Math.floor(p.u * 2 ** l.z) - l.tx0;
        const y = Math.floor(p.v * 2 ** l.z) - l.ty0;
        return x >= 0 && x < l.n && y >= 0 && y < l.n && l.ranks[y * l.n + x] > 0;
      })
    );
    if (atlas?.canvas) {
      const k = 2 ** atlas.z * atlas.tilePx;
      const u = a.u * k - atlas.tx0 * atlas.tilePx;
      const v = a.v * k - atlas.ty0 * atlas.tilePx;
      const x1 = (b.u - a.u) * k, y1 = (b.v - a.v) * k;
      const x2 = (c.u - a.u) * k, y2 = (c.v - a.v) * k;
      const det = x1 * y2 - x2 * y1;
      if (Math.abs(det) > 0.00001) {
        const m = ((b.x - a.x) * y2 - (c.x - a.x) * y1) / det;
        const n = ((b.y - a.y) * y2 - (c.y - a.y) * y1) / det;
        const o = (x1 * (c.x - a.x) - x2 * (b.x - a.x)) / det;
        const p = (x1 * (c.y - a.y) - x2 * (b.y - a.y)) / det;
        ctx.globalAlpha = 1; // no flat-plane ghosting through textured hills
        ctx.clip();
        ctx.transform(m, n, o, p, a.x - m * u - o * v, a.y - n * u - p * v);
        ctx.drawImage(atlas.canvas, 0, 0);
        detail.sharp++;
      }
    } else {
      const light = Math.max(24, Math.min(62, 42 + (b.h - a.h) * 0.025));
      ctx.globalAlpha = Math.max(0.22, 0.85 - t * 0.6);
      ctx.fillStyle = `hsl(${198 + t * 18} 18% ${light + t * 6}%)`;
      ctx.fill();
    }
    ctx.restore();
    count++;
  };
  for(const i of canvasFaces) {
    const a=canvasMeshPoints[mesh.indices[i]],b=canvasMeshPoints[mesh.indices[i+1]],c=canvasMeshPoints[mesh.indices[i+2]];
    face(a,b,c,Math.min(1,(a.depth+b.depth+c.depth)/(3*far)));
  }
  ctx.restore();
  return count;
}

export function applyDemEmbossToComposite(..._args: unknown[]): boolean { return false; }
export function terrainDataEpoch(): number { return getTerrainEpoch(); }
