import { prepareWorldTerrain, terrainCameraUniform, terrainClock, TERRAIN_FLOATS, MORPH_SECONDS } from './worldTerrainMesh';
import { EARTH_RADIUS_M } from './terrainHorizon';
import { RELIEF_NEAR_FLAT_M, RELIEF_BLEND_END_M, RELIEF_CAP_M, MAX_DISPLAY_GRADE } from './groundFrame';
import { getMemoryBudgetProfile } from './memoryGovernor';
import { terrainDisplayZoom, terrainRenderRangeM, terrainRingM } from './terrainHorizon';
import { EARTH_CIRCUMFERENCE_M, mercatorDegrees } from './projection3d';
import { sampleStableTerrainUv } from './terrainTiles';
import { computeDisplayReliefM, INACTIVE_GROUND, type GroundFrame } from './groundFrame';

export interface WebGLGroundCam {
  w: number;
  h: number;
  lat: number;
  lon: number;
  cosLat: number;
  mercatorY?: number;
  sinYaw: number;
  cosYaw: number;
  camBackM: number;
  camHeightM: number;
  sinPitch: number;
  cosPitch: number;
  sinRoll: number;
  cosRoll: number;
  focal: number;
  centerY: number;
  horizonY: number;
  maxRangeM?: number;
}

export interface WebGLGroundLod {
  level: number;
  z: number;
  n: number;
  tilePx: number;
  tx0: number;
  ty0: number;
  canvas: HTMLCanvasElement | null;
  missing: number;
  texVersion: number;
  /** Atlas-pixel rects [x,y,w,h,...] repainted since the last upload (WebGL2 sub-rectangle uploads). */
  dirty?: number[];
  fullDirty?: boolean;
}

interface TexSlot {
  tex: WebGLTexture | null;
  version: number;
  canvasRef: HTMLCanvasElement | null;
  side: number;
  potSide: number;
  texScale: number;
  lastMipAt: number;
  mipDirty: boolean;
  lastUploadAt: number;
}

interface CommonUniforms {
  uRes: WebGLUniformLocation | null;
  uCamA: WebGLUniformLocation | null;
  uCamB: WebGLUniformLocation | null;
  uCamC: WebGLUniformLocation | null;
  uHaze: WebGLUniformLocation | null;
  uLod0: WebGLUniformLocation | null;
  uLod1: WebGLUniformLocation | null;
  uLod2: WebGLUniformLocation | null;
  uLod3: WebGLUniformLocation | null;
  uTexScale: WebGLUniformLocation | null;
  uActive: WebGLUniformLocation | null;
  uTune: WebGLUniformLocation | null;
  uSamplers: [
    WebGLUniformLocation | null,
    WebGLUniformLocation | null,
    WebGLUniformLocation | null,
    WebGLUniformLocation | null,
  ];
}

interface GlState {
  canvas: HTMLCanvasElement;
  gl: WebGLRenderingContext | WebGL2RenderingContext;
  isWebGL2: boolean;
  planeProg: WebGLProgram;
  planeU: CommonUniforms;
  planeAPos: number;
  planeVbo: WebGLBuffer;
  meshProg: WebGLProgram;
  meshU: CommonUniforms;
  meshAttr: { a: number; b: number; c: number };
  meshX: { relief: WebGLUniformLocation | null; camD: WebGLUniformLocation | null; terrain: WebGLUniformLocation | null };
  terrainKey: string;
  bldgProg: WebGLProgram;
  bldgVbo: WebGLBuffer;
  bldgAttr: { p: number; h: number; col: number };
  bldgU: Record<'res' | 'camA' | 'camB' | 'camC' | 'relief' | 'off', WebGLUniformLocation | null>;
  bldgVersion: number;
  bldgBytes: number;
  lastDrape: { scene: number; w: number; h: number; dpr: number; frame: GroundFrame } | null;
  meshVbo: WebGLBuffer;
  meshIbo: WebGLBuffer;
  anisoExt: EXT_texture_filter_anisotropic | null;
  maxAniso: number;
  slots: [TexSlot, TexSlot, TexSlot, TexSlot];
  lost: boolean;
  vertexBytes: number;
  indexBytes: number;
  software: boolean;
}

let state: GlState | null = null;
let lastFar = 36000;
let sceneFrame = 0;
/** The same synchronous render must own ground color and building depth. */
export function beginGround3dFrame(): void { sceneFrame++; }
let unavailable = false;
let potScratch: HTMLCanvasElement | null = null;

const SHARED_LOD_COMPOSITE_FN = `
uniform vec4 uCamC;      // x: sinYaw, y: cosYaw, z: farM, w: baseAlpha
uniform vec4 uHaze;      // rgb (0..1), w: horizonY
uniform vec4 uLod0;      // x: uOrigin, y: vOrigin, z: uvPerMeter, w: halfTexel
uniform vec4 uLod1;
uniform vec4 uLod2;
uniform vec4 uLod3;
uniform vec4 uTexScale;  // POT scale factor per LOD
uniform vec4 uActive;    // 1.0 if LOD has pixels, 0.0 otherwise
uniform vec4 uTune;      // x: L0 hand-over (m), y: mip bias, z: aerial L0 atlas columns (0 when off), w: Aerial720 bounded gain

uniform sampler2D uTex0;
uniform sampler2D uTex1;
uniform sampler2D uTex2;
uniform sampler2D uTex3;

float atlasEdgeMask(vec2 uv) {
  // Smooth circular+box feather so LOD atlas boundaries never cut diagonally across the left/right
  // edges of a widescreen 3D render as a visible shimmering wave while turning or moving.
  float bx = smoothstep(0.0, 0.14, uv.x) * (1.0 - smoothstep(0.86, 1.0, uv.x));
  float by = smoothstep(0.0, 0.14, uv.y) * (1.0 - smoothstep(0.86, 1.0, uv.y));
  float r = length(uv - vec2(0.5)) * 2.0;
  float radial = 1.0 - smoothstep(0.76, 1.02, r);
  return bx * by * radial;
}

vec4 sampleGroundLods(float east, float north, float dist) {
  vec2 uv0 = vec2(uLod0.x + east * uLod0.z, uLod0.y - north * uLod0.z);
  vec2 uv1 = vec2(uLod1.x + east * uLod1.z, uLod1.y - north * uLod1.z);
  vec2 uv2 = vec2(uLod2.x + east * uLod2.z, uLod2.y - north * uLod2.z);
  vec2 uv3 = vec2(uLod3.x + east * uLod3.z, uLod3.y - north * uLod3.z);

  vec2 s0 = clamp(uv0, vec2(0.0), vec2(1.0)) * uTexScale.x;
  vec2 s1 = clamp(uv1, vec2(0.0), vec2(1.0)) * uTexScale.y;
  vec2 s2 = clamp(uv2, vec2(0.0), vec2(1.0)) * uTexScale.z;
  vec2 s3 = clamp(uv3, vec2(0.0), vec2(1.0)) * uTexScale.w;

  vec4 c0 = texture2D(uTex0, clamp(s0, vec2(uLod0.w), vec2(max(uLod0.w, uTexScale.x - uLod0.w))), uTune.y);
  vec4 c1 = texture2D(uTex1, clamp(s1, vec2(uLod1.w), vec2(max(uLod1.w, uTexScale.y - uLod1.w))), uTune.y * 0.5);
  vec4 c2 = texture2D(uTex2, clamp(s2, vec2(uLod2.w), vec2(max(uLod2.w, uTexScale.z - uLod2.w))));
  vec4 c3 = texture2D(uTex3, clamp(s3, vec2(uLod3.w), vec2(max(uLod3.w, uTexScale.w - uLod3.w))));

  float f0 = clamp((uTune.x - dist) / (uTune.x * 0.45), 0.0, 1.0);
  float f1 = clamp((6500.0 - dist) / 2200.0, 0.0, 1.0);
  float f2 = clamp((16000.0 - dist) / 4500.0, 0.0, 1.0);

  float m0 = uActive.x * atlasEdgeMask(uv0) * f0;
  float m1 = uActive.y * atlasEdgeMask(uv1) * f1;
  float m2 = uActive.z * atlasEdgeMask(uv2) * f2;
  float m3 = uActive.w * atlasEdgeMask(uv3);

  vec3 rgb0 = c0.a > 0.004 ? clamp(c0.rgb / c0.a, 0.0, 1.0) : vec3(0.0);
  vec3 rgb1 = c1.a > 0.004 ? clamp(c1.rgb / c1.a, 0.0, 1.0) : vec3(0.0);
  vec3 rgb2 = c2.a > 0.004 ? clamp(c2.rgb / c2.a, 0.0, 1.0) : vec3(0.0);
  vec3 rgb3 = c3.a > 0.004 ? clamp(c3.rgb / c3.a, 0.0, 1.0) : vec3(0.0);

  vec3 acc = vec3(0.0);
  float accA = 0.0;

  float a3 = c3.a * m3;
  if (a3 > 0.004) { acc = rgb3; accA = a3; }

  float a2 = c2.a * m2;
  if (a2 > 0.004) { acc = accA > 0.004 ? mix(acc, rgb2, a2) : rgb2; accA = max(accA, a2); }

  float a1 = c1.a * m1;
  if (a1 > 0.004) { acc = accA > 0.004 ? mix(acc, rgb1, a1) : rgb1; accA = max(accA, a1); }

  float a0 = c0.a * m0;
  if (uTune.z > 0.5 && uTune.w > 0.001 && c0.a > 0.98 && a0 > 0.004) {
    // Aerial720 base-image reconstruction (ONE GPU pass, no extra texture/storage): neighbouring colour samples
    // are clamped inside the real atlas; if any source tile is missing, do not sharpen a transparent edge into a
    // stretched border. The local source RGB envelope prevents ringing/hallucinated road or building colours.
    vec2 boundLo = vec2(uLod0.w * 1.5);
    vec2 boundHi = vec2(max(uLod0.w * 1.5, uTexScale.x - uLod0.w * 1.5));
    vec2 cc = clamp(s0, boundLo, boundHi);
    float t = uLod0.w * 2.0;
    vec4 n1 = texture2D(uTex0, clamp(cc + vec2(t, 0.0), boundLo, boundHi), uTune.y * 0.5);
    vec4 n2 = texture2D(uTex0, clamp(cc - vec2(t, 0.0), boundLo, boundHi), uTune.y * 0.5);
    vec4 n3 = texture2D(uTex0, clamp(cc + vec2(0.0, t), boundLo, boundHi), uTune.y * 0.5);
    vec4 n4 = texture2D(uTex0, clamp(cc - vec2(0.0, t), boundLo, boundHi), uTune.y * 0.5);
    // Disable enhancement at each 256-pixel source tile boundary: adjacent captures/LOD may differ and a
    // high-speed atlas shift must never mix a missing or different-date tile into the source colour.
    vec2 cell = fract(uv0 * uTune.z);
    vec2 edgePx = min(cell, 1.0 - cell);
    float seamGuard = smoothstep(0.006, 0.025, min(edgePx.x, edgePx.y)) * atlasEdgeMask(uv0);
    if (min(min(n1.a, n2.a), min(n3.a, n4.a)) > 0.98 && seamGuard > 0.001) {
      vec3 p1 = n1.rgb / n1.a, p2 = n2.rgb / n2.a, p3 = n3.rgb / n3.a, p4 = n4.rgb / n4.a;
      float gx = abs(dot(p1 - p2, vec3(0.2126, 0.7152, 0.0722)));
      float gy = abs(dot(p3 - p4, vec3(0.2126, 0.7152, 0.0722)));
      vec3 normalBlur = gx > gy ? (p1 + p2) * 0.5 : (p3 + p4) * 0.5;
      vec3 tangentBlur = gx > gy ? (p3 + p4) * 0.5 : (p1 + p2) * 0.5;
      float edge = clamp(max(gx, gy) * 2.0, 0.0, 1.0);
      vec3 reb = rgb0 + (rgb0 - normalBlur) * uTune.w * (0.55 + 0.35 * edge) + (tangentBlur - rgb0) * uTune.w * 0.16;
      vec3 rgbLo = min(rgb0, min(min(p1, p2), min(p3, p4)));
      vec3 rgbHi = max(rgb0, max(max(p1, p2), max(p3, p4)));
      rgb0 = mix(rgb0, clamp(reb, rgbLo, rgbHi), seamGuard);
    }
  }
  if (a0 > 0.004) { acc = accA > 0.004 ? mix(acc, rgb0, a0) : rgb0; accA = max(accA, a0); }

  float farStart = uCamC.z * 0.54;
  float hazeT = clamp((dist - farStart) / max(1.0, uCamC.z - farStart), 0.0, 1.0);
  float horizonFade = dist > uCamC.z * 0.84 ? clamp(1.0 - (dist - uCamC.z * 0.84) / max(1.0, uCamC.z * 0.16), 0.0, 1.0) : 1.0;
  // Missing imagery falls back smoothly to atmospheric ground haze with the exact same horizon fade
  // (never flipping from faded alpha back to 1.0 opaque slabs at an atlas edge). Blending colour into
  // uHaze.rgb at the far range avoids a hard circular discard seam at outer mesh triangles.
  vec3 baseRgb = accA > 0.01 ? mix(uHaze.rgb, acc, accA) : uHaze.rgb;
  vec3 shaded = mix(baseRgb, uHaze.rgb, hazeT * hazeT * 0.58);
  vec3 horizonBlended = mix(uHaze.rgb, shaded, horizonFade);
  return vec4(horizonBlended, clamp(horizonFade * uCamC.w, 0.0, 1.0));
}
`;

const PLANE_VERT_SRC = `
attribute vec2 aPos;
void main() {
  gl_Position = vec4(aPos, 0.999, 1.0);
}
`;

const PLANE_FRAG_SRC = `
precision highp float;
uniform vec2 uRes;
uniform vec4 uCamA;      // x: focal, y: centerY, z: camBackM, w: camHeightM
uniform vec4 uCamB;      // x: sinPitch, y: cosPitch, z: sinRoll, w: cosRoll
${SHARED_LOD_COMPOSITE_FN}

void main() {
  float sy = uRes.y - gl_FragCoord.y;
  // Never overwrite the sky gradient, solar ephemeris, or constellations above horizonY!
  if (sy < uHaze.w) { discard; }
  float nx = (gl_FragCoord.x - uRes.x * 0.5) / uCamA.x;
  float ny = (uCamA.y - sy) / uCamA.x;
  float k = -nx * uCamB.z + ny * uCamB.w;
  float den = uCamB.x - k * uCamB.y;
  if (den <= 0.004) { gl_FragColor = vec4(uHaze.rgb, uCamC.w); return; }
  float dy = (uCamA.w * (uCamB.y + k * uCamB.x)) / den;
  float zDepth = dy * uCamB.y + uCamA.w * uCamB.x;
  if (zDepth <= 1.0) { gl_FragColor = vec4(uHaze.rgb, uCamC.w); return; }
  float right = zDepth * (nx * uCamB.w + ny * uCamB.z);
  float fwd = dy - uCamA.z;
  float east = right * uCamC.y + fwd * uCamC.x;
  float north = -right * uCamC.x + fwd * uCamC.y;
  float dist = length(vec2(east, north));
  if (dist > uCamC.z) { discard; }
  gl_FragColor = sampleGroundLods(east, north, dist);
}
`;

// True perspective-correct GPU heightfield mesh: uses hardware 1/w interpolation,
// trilinear mipmaps + anisotropic filtering, and depth-buffered occlusion (ZERO affine highway kinks!).
const RELIEF_GLSL = `
uniform vec4 uRelief; // x datum, y exaggeration, z farM, w = active ? 1 + nearFlat : 0 (mirrors groundFrame.reliefAttenuation)
float reliefAt(float h, float d) {
  if (uRelief.w < 0.5) return 0.0;
  float delta = h - uRelief.x - d * d / ${(2 * EARTH_RADIUS_M).toFixed(1)};
  // Exactly the CPU groundFrame contract: no camera-relative flattening bubble.
  float att = 1.0;
  float start = uRelief.z * 0.86;
  float u = clamp((uRelief.z - d) / max(1.0, uRelief.z - start), 0.0, 1.0);
  float taper = d <= start ? 1.0 : u * u * (3.0 - 2.0 * u);
  float rel = clamp(delta * uRelief.y * att * taper, -${RELIEF_CAP_M.toFixed(1)}, ${RELIEF_CAP_M.toFixed(1)});
  return clamp(rel, -${RELIEF_CAP_M.toFixed(1)}, ${RELIEF_CAP_M.toFixed(1)});
}`;
const PROJECT_GLSL = `
uniform vec2 uRes;
uniform vec4 uCamA;    // x: focal, y: centerY, z: camBackM, w: camHeightM
uniform vec4 uCamB;    // x: sinPitch, y: cosPitch, z: sinRoll, w: cosRoll
uniform vec4 uCamC;    // x: sinYaw, y: cosYaw, z: farM, w: baseAlpha
vec4 projectWorld(float east, float north, float up) {
  float right = east * uCamC.y - north * uCamC.x;
  float fwd = east * uCamC.x + north * uCamC.y;
  float dy = fwd + uCamA.z;
  float dz = up - uCamA.w;
  float cy = dy * uCamB.x + dz * uCamB.y;
  float camX = right * uCamB.w - cy * uCamB.z;
  float camY = right * uCamB.z + cy * uCamB.w;
  float camZ = dy * uCamB.y - dz * uCamB.x;
  float sx = uRes.x * 0.5 * camZ + uCamA.x * camX;
  float sy = uCamA.y * camZ - uCamA.x * camY;
  float zn = 18.0;
  float zf = max(4000.0, uCamC.z * 1.25);
  return vec4((2.0 * sx) / uRes.x - camZ, camZ - (2.0 * sy) / uRes.y, (camZ * (zf + zn) - 2.0 * zf * zn) / (zf - zn), camZ);
}`;

// Static world clipmap: relief, fine/coarse boundary morph and DEM arrival morph are evaluated HERE,
// so the CPU uploads geometry only when the lattice shifts or a DEM tile lands (not every frame).
const MESH_VERT_SRC = `
attribute vec4 aA; // east, north (static origin metres), hFine, hCoarse
attribute vec4 aB; // prevFine, arriveFine, prevCoarse, arriveCoarse
attribute vec3 aC; // lattice x/y relative to origin (level pixels), level z
uniform vec4 uCamD;    // du, dv (camera uv - origin uv), camE, camN
uniform vec2 uTerrain; // seconds clock, half window cells
${PROJECT_GLSL}
${RELIEF_GLSL}
varying vec2 vWorldEN;
float morphH(float prev, float target, float arrive) {
  float t = clamp((uTerrain.x - arrive) / ${MORPH_SECONDS.toFixed(3)}, 0.0, 1.0);
  return prev + (target - prev) * t * t * (3.0 - 2.0 * t);
}
void main() {
  float n = exp2(aC.z) * 256.0;
  float cheb = max(abs(aC.x - uCamD.x * n), abs(aC.y - uCamD.y * n));
  float tw = clamp((uTerrain.y - 2.0 - cheb) / min(12.0, uTerrain.y * 0.5), 0.0, 1.0);
  float h = mix(morphH(aB.z, aA.w, aB.w), morphH(aB.x, aA.z, aB.y), tw * tw * (3.0 - 2.0 * tw));
  float east = aA.x - uCamD.z;
  float north = aA.y - uCamD.w;
  gl_Position = projectWorld(east, north, reliefAt(h, length(vec2(east, north))));
  vWorldEN = vec2(east, north);
}
`;

// GPU buildings share the terrain depth buffer: hills occlude structures behind them, buildings occlude each other.
const BLDG_VERT_SRC = `
attribute vec4 aP;   // east, north, relief-anchor east, relief-anchor north (static origin metres)
attribute vec2 aH;   // absolute DEM base height, metres above base
attribute vec4 aCol;
uniform vec4 uOff;   // camera east/north from origin, fade start, fade end
${PROJECT_GLSL}
${RELIEF_GLSL}
varying vec4 vCol;
void main() {
  float d = length(vec2(aP.z - uOff.x, aP.w - uOff.y));
  gl_Position = projectWorld(aP.x - uOff.x, aP.y - uOff.y, reliefAt(aH.x, d) + aH.y);
  vCol = vec4(aCol.rgb, aCol.a * (1.0 - clamp((d - uOff.z) / max(1.0, uOff.w - uOff.z), 0.0, 1.0)));
}
`;
const BLDG_FRAG_SRC = `
precision mediump float;
varying vec4 vCol;
void main() { if (vCol.a < 0.02) discard; gl_FragColor = vCol; }
`;

const MESH_FRAG_SRC = `
precision highp float;
varying vec2 vWorldEN;
${SHARED_LOD_COMPOSITE_FN}

void main() {
  float dist = length(vWorldEN);
  if (dist > uCamC.z) { discard; }
  vec4 outColor = sampleGroundLods(vWorldEN.x, vWorldEN.y, dist);
  if (outColor.a <= 0.005) { discard; }
  gl_FragColor = outColor;
}
`;

function nextPow2(v: number): number {
  let p = 1;
  while (p < v && p < 4096) p <<= 1;
  return p;
}

function compile(gl: WebGLRenderingContext | WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

function link(gl: WebGLRenderingContext | WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram | null {
  const vs = compile(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compile(gl, gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) return null;
  const p = gl.createProgram();
  if (!p) return null;
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.linkProgram(p);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    gl.deleteProgram(p);
    return null;
  }
  return p;
}

function queryUniforms(gl: WebGLRenderingContext | WebGL2RenderingContext, program: WebGLProgram): CommonUniforms {
  return {
    uRes: gl.getUniformLocation(program, 'uRes'),
    uCamA: gl.getUniformLocation(program, 'uCamA'),
    uCamB: gl.getUniformLocation(program, 'uCamB'),
    uCamC: gl.getUniformLocation(program, 'uCamC'),
    uHaze: gl.getUniformLocation(program, 'uHaze'),
    uLod0: gl.getUniformLocation(program, 'uLod0'),
    uLod1: gl.getUniformLocation(program, 'uLod1'),
    uLod2: gl.getUniformLocation(program, 'uLod2'),
    uLod3: gl.getUniformLocation(program, 'uLod3'),
    uTexScale: gl.getUniformLocation(program, 'uTexScale'),
    uActive: gl.getUniformLocation(program, 'uActive'),
    uTune: gl.getUniformLocation(program, 'uTune'),
    uSamplers: [
      gl.getUniformLocation(program, 'uTex0'),
      gl.getUniformLocation(program, 'uTex1'),
      gl.getUniformLocation(program, 'uTex2'),
      gl.getUniformLocation(program, 'uTex3'),
    ],
  };
}

function ensureGl(): GlState | null {
  if (unavailable || typeof document === 'undefined') return null;
  if (state && !state.lost) return state;
  try {
    const canvas = document.createElement('canvas');
    const opts: WebGLContextAttributes = {
      alpha: true,
      antialias: getMemoryBudgetProfile(false) !== 'S6_24M',
      depth: true,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      // Ask WebKit for its high-performance accelerated compositor. On Apple Watch
      // this remains a browser hint; the OS may choose a lower-power renderer.
      powerPreference: getMemoryBudgetProfile(false) === 'ULTRA_512M' ? 'high-performance' : 'default',
    };
    const gl2 = canvas.getContext('webgl2', opts) as WebGL2RenderingContext | null;
    const gl = gl2 ?? (canvas.getContext('webgl', opts) as WebGLRenderingContext | null);
    if (!gl) {
      unavailable = true;
      return null;
    }
    const info=gl.getExtension('WEBGL_debug_renderer_info');
    const software = Boolean(info && /swiftshader|llvmpipe|software rasterizer/i.test(String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL))));
    // ?glTest=1 lets automated tests exercise the GPU path on a software rasterizer; users never get emulation.
    const glTest = typeof location !== 'undefined' && new URLSearchParams(location.search).has('glTest');
    if (software && !glTest) { unavailable = true; gl.getExtension('WEBGL_lose_context')?.loseContext(); return null; }
    const planeProg = link(gl, PLANE_VERT_SRC, PLANE_FRAG_SRC);
    const meshProg = link(gl, MESH_VERT_SRC, MESH_FRAG_SRC);
    const bldgProg = link(gl, BLDG_VERT_SRC, BLDG_FRAG_SRC);
    const bldgVbo = gl.createBuffer();
    if (!planeProg || !meshProg || !bldgProg || !bldgVbo) {
      unavailable = true;
      return null;
    }
    const planeVbo = gl.createBuffer();
    const meshVbo = gl.createBuffer();
    const meshIbo = gl.createBuffer();
    if (!planeVbo || !meshVbo || !meshIbo) {
      unavailable = true;
      return null;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, planeVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);

    const anisoExt =
      (gl.getExtension('EXT_texture_filter_anisotropic') as EXT_texture_filter_anisotropic | null) ??
      (gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic') as EXT_texture_filter_anisotropic | null) ??
      (gl.getExtension('MOZ_EXT_texture_filter_anisotropic') as EXT_texture_filter_anisotropic | null);
    const testNoAniso = typeof location !== 'undefined' && new URLSearchParams(location.search).has('glTest'); // software rasterizer test only
    const maxAniso = testNoAniso ? 1 : anisoExt ? Math.min(16, Number(gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) || 1) : 1;

    const makeSlot = (): TexSlot => {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
      return { tex, version: -1, canvasRef: null, side: 1, potSide: 1, texScale: 1, lastMipAt: -1, mipDirty: false, lastUploadAt: -1 };
    };

    const st: GlState = {
      canvas,
      gl,
      isWebGL2: Boolean(gl2),
      planeProg,
      planeU: queryUniforms(gl, planeProg),
      planeAPos: gl.getAttribLocation(planeProg, 'aPos'),
      planeVbo,
      meshProg,
      meshU: queryUniforms(gl, meshProg),
      meshAttr: { a: gl.getAttribLocation(meshProg, 'aA'), b: gl.getAttribLocation(meshProg, 'aB'), c: gl.getAttribLocation(meshProg, 'aC') },
      meshX: { relief: gl.getUniformLocation(meshProg, 'uRelief'), camD: gl.getUniformLocation(meshProg, 'uCamD'), terrain: gl.getUniformLocation(meshProg, 'uTerrain') },
      terrainKey: '',
      bldgProg, bldgVbo,
      bldgAttr: { p: gl.getAttribLocation(bldgProg, 'aP'), h: gl.getAttribLocation(bldgProg, 'aH'), col: gl.getAttribLocation(bldgProg, 'aCol') },
      bldgU: { res: gl.getUniformLocation(bldgProg, 'uRes'), camA: gl.getUniformLocation(bldgProg, 'uCamA'), camB: gl.getUniformLocation(bldgProg, 'uCamB'), camC: gl.getUniformLocation(bldgProg, 'uCamC'), relief: gl.getUniformLocation(bldgProg, 'uRelief'), off: gl.getUniformLocation(bldgProg, 'uOff') },
      bldgVersion: -1, bldgBytes: 0, lastDrape: null,
      meshVbo,
      meshIbo,
      anisoExt,
      maxAniso,
      slots: [makeSlot(), makeSlot(), makeSlot(), makeSlot()],
      lost: false, vertexBytes: 0, indexBytes: 0, software,
    };

    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      st.lost = true;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      if(state===st)state = null;
    });
    state = st;
    return st;
  } catch {
    unavailable = true;
    return null;
  }
}

if (typeof window !== 'undefined') window.addEventListener('watchnav-memory-profile', () => {
  resetGround3dWebGL();
});

/** A geographic atlas shift changes the shader UV origin NOW. Its new pixels must upload in the same frame, or
 * the shader projects the previous texture at the new origin for up to two frames (a Mach 1.3 edge warp). Ordinary
 * tile arrivals keep the 33 ms coalescing budget. Pure so the render regression can prove the distinction. */
export function shouldDeferAtlasUpload(sameCanvas: boolean, allocated: boolean, elapsedMs: number, shiftedOrigin: boolean): boolean {
  return sameCanvas && allocated && !shiftedOrigin && elapsedMs < 33;
}
function uploadSlot(st: GlState, idx: number, lod: WebGLGroundLod | undefined, lowRam: boolean): void {
  const slot = st.slots[idx];
  if (!lod?.canvas || !slot.tex) return;
  if (slot.canvasRef === lod.canvas && slot.version === lod.texVersion) return;
  // Never defer a shifted geographic origin; only coalesce a tile that arrived inside an UNCHANGED atlas.
  if (shouldDeferAtlasUpload(slot.canvasRef === lod.canvas, slot.version >= 0, performance.now() - slot.lastUploadAt, Boolean(lod.fullDirty))) return;

  const gl = st.gl;
  const side = lod.canvas.width;
  const isPow2 = (side & (side - 1)) === 0;
  let uploadSource: HTMLCanvasElement = lod.canvas;
  let potSide = side;
  let texScale = 1;

  if (!st.isWebGL2 && !isPow2) {
    potSide = nextPow2(side);
    texScale = side / potSide;
    potScratch ??= document.createElement('canvas');
    if (potScratch.width !== potSide || potScratch.height !== potSide) {
      potScratch.width = potSide;
      potScratch.height = potSide;
    }
    const pctx = potScratch.getContext('2d');
    if (pctx) {
      pctx.clearRect(0, 0, potSide, potSide);
      pctx.drawImage(lod.canvas, 0, 0);
      pctx.drawImage(lod.canvas, side - 1, 0, 1, side, side, 0, Math.min(4, potSide - side), side);
      pctx.drawImage(lod.canvas, 0, side - 1, side, 1, 0, side, side, Math.min(4, potSide - side));
      uploadSource = potScratch;
    }
  }

  gl.activeTexture(gl.TEXTURE0 + idx);
  gl.bindTexture(gl.TEXTURE_2D, slot.tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
  // Same-size refresh: update the existing allocation in place (texSubImage2D) instead of re-allocating the texture
  // and its mip chain every time a tile lands. Allocation only happens when the atlas side changes.
  const allocated = !(slot.version >= 0 && slot.potSide === potSide);
  if (allocated) {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, uploadSource);
  } else {
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, uploadSource);
  }
  if (lod.dirty) lod.dirty.length = 0;
  lod.fullDirty = false;
  slot.lastUploadAt = performance.now();
  // Mip chains regenerate immediately on allocation; otherwise at most every 33 ms per slot via mipDirty,
  // so a stale-mip window is bounded (previously a skipped regeneration could stay stale indefinitely).
  const nowMs = performance.now();
  if (allocated || slot.lastMipAt < nowMs - 33) { gl.generateMipmap(gl.TEXTURE_2D); slot.lastMipAt = nowMs; slot.mipDirty = false; }
  else slot.mipDirty = true;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  if (st.anisoExt && st.maxAniso > 1) {
    const aniso = lowRam ? Math.min(8, st.maxAniso) : st.maxAniso;
    gl.texParameterf(gl.TEXTURE_2D, st.anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, aniso);
  }
  slot.version = lod.texVersion;
  slot.canvasRef = lod.canvas;
  slot.side = side;
  slot.potSide = potSide;
  slot.texScale = texScale;
}

function parseRgbTriplet(hazeRgb: string): [number, number, number] {
  const parts = hazeRgb.split(',').map((s) => Number(s.trim()));
  if (parts.length >= 3 && parts.every(Number.isFinite)) {
    return [parts[0] / 255, parts[1] / 255, parts[2] / 255];
  }
  return [0.15, 0.3, 0.48];
}

function bindCommonUniforms(
  st: GlState,
  u: CommonUniforms,
  cam: WebGLGroundCam,
  lods: WebGLGroundLod[],
  activeFlags: number[],
  pw: number,
  ph: number,
  dpr: number,
  farM: number,
  baseAlpha: number,
  hr: number,
  hg: number,
  hb: number
): void {
  const gl = st.gl;
  for (let i = 0; i < 4; i++) {
    gl.activeTexture(gl.TEXTURE0 + i);
    gl.bindTexture(gl.TEXTURE_2D, st.slots[i].tex);
    gl.uniform1i(u.uSamplers[i], i);
  }
  const u0 = (cam.lon + 180) / 360;
  const v0 = 0.5 - (cam.mercatorY ?? mercatorDegrees(cam.lat)) / 360;
  const invCircumference = 1 / (EARTH_CIRCUMFERENCE_M * cam.cosLat);
  const lodUniforms = [u.uLod0, u.uLod1, u.uLod2, u.uLod3];
  for (let i = 0; i < 4; i++) {
    const lod = lods[i];
    if (lod && activeFlags[i]) {
      const scale = 2 ** lod.z;
      const uOrigin = (u0 * scale - lod.tx0) / lod.n;
      const vOrigin = (v0 * scale - lod.ty0) / lod.n;
      const uvPerMeter = (scale * invCircumference) / lod.n;
      const halfTexel = 0.5 / Math.max(1, st.slots[i].potSide);
      gl.uniform4f(lodUniforms[i], uOrigin, vOrigin, uvPerMeter, halfTexel);
    } else {
      gl.uniform4f(lodUniforms[i], 0, 0, 0, 0.5);
    }
  }
  gl.uniform2f(u.uRes, pw, ph);
  gl.uniform4f(u.uCamA, cam.focal * dpr, cam.centerY * dpr, cam.camBackM, cam.camHeightM);
  gl.uniform4f(u.uCamB, cam.sinPitch, cam.cosPitch, cam.sinRoll, cam.cosRoll);
  gl.uniform4f(u.uCamC, cam.sinYaw, cam.cosYaw, farM, baseAlpha);
  gl.uniform4f(u.uHaze, hr, hg, hb, cam.horizonY * dpr);
  gl.uniform4f(u.uTexScale, st.slots[0].texScale, st.slots[1].texScale, st.slots[2].texScale, st.slots[3].texScale);
  gl.uniform4f(u.uActive, activeFlags[0], activeFlags[1], activeFlags[2], activeFlags[3]);
  gl.uniform4f(u.uTune, drapeL0FarM, drapeLodBias, drapeAerialColumns, drapeSharpen);
}

/**
 * Builds the displaced terrain grid for this frame. Every vertex ALWAYS exists: missing DEM contributes zero relief
 * (flat) instead of dropping triangles, which removes the horizon ribbons and wedge holes seen during fast motion.
 * Ring spacing is logarithmic from the flat foreground to the far range, so the mid-distance relief (where the eye
 * actually reads ridges) gets the vertex density while the near-field stays exact. Relief uses the SAME function as
 * route, building and contour layers (groundFrame.reliefAttenuation), so every layer shares one surface.
 */
export interface WebGLDrapeResult {
  drawn: boolean;
  anisotropy: number;
  vramBytes: number;
  terrainTris: number;
  meshBuildMs?: number;
  sampleHits?: number;
  sampleMisses?: number;
  terrainCacheBytes?: number;
  software?: boolean;
}

/**
 * Render the 4-LOD perspective ground plane — AND true perspective-correct 3D GPU DEM mountain
 * elevation when measurable relief exists — in a single hardware-accelerated WebGL pass with
 * trilinear mipmapping + anisotropic filtering + Z-buffer occlusion.
 */
let drapeL0FarM = 1500, drapeSharpen = 0, drapeLodBias = 0, drapeAerialColumns = 0;
/** Per-frame drape tuning from ground3d (kept out of the paint signature so the Canvas fallback is untouched). */
export function setGroundDrapeTuning(l0FarM: number, sharpen: number, lodBias = 0, aerialColumns = 0): void {
  drapeLodBias = Number.isFinite(lodBias) ? Math.max(-1, Math.min(0, lodBias)) : 0;
  drapeL0FarM = Number.isFinite(l0FarM) ? Math.max(600, l0FarM) : 1500;
  drapeSharpen = Number.isFinite(sharpen) ? Math.max(0, Math.min(0.34, sharpen)) : 0;
  drapeAerialColumns = Number.isInteger(aerialColumns) && aerialColumns >= 3 && aerialColumns <= 8 ? aerialColumns : 0;
}
export function paintGroundDrapeWebGL(
  ctx: CanvasRenderingContext2D,
  cam: WebGLGroundCam,
  lods: WebGLGroundLod[],
  dpr: number,
  farM: number,
  baseAlpha: number,
  hazeRgb: string,
  lowRam: boolean,
  ground: GroundFrame = INACTIVE_GROUND
): WebGLDrapeResult {
  const st = ensureGl();
  if (!st || st.lost) return { drawn: false, anisotropy: 0, vramBytes: 0, terrainTris: 0 };

  const gl = st.gl;
  const pw = Math.max(2, Math.round(cam.w * dpr));
  const ph = Math.max(2, Math.round(cam.h * dpr));
  // A wide perspective shader on a known software GPU can stall the compositor.
  // Keep the real raster and projected geometry via the existing mipmapped Canvas fallback.
  if (st.software && pw * ph > 1_500_000) {
    st.lastDrape = null;
    return { drawn:false, anisotropy:0, vramBytes:0, terrainTris:0, software:true };
  }
  if (st.canvas.width !== pw || st.canvas.height !== ph) {
    st.canvas.width = pw;
    st.canvas.height = ph;
  }

  let anyActive = false;
  const activeFlags = [0, 0, 0, 0];
  let vramBytes = pw * ph * 4;
  for (let i = 0; i < 4; i++) {
    const lod = lods[i];
    if (lod && lod.canvas && lod.missing < lod.n * lod.n) {
      uploadSlot(st, i, lod, lowRam);
      activeFlags[i] = 1;
      anyActive = true;
      const s = st.slots[i].potSide;
      vramBytes += Math.round(s * s * 4 * 1.33);
    }
  }
  // No imagery yet (offline / layer still loading): still draw the GPU terrain with haze-shaded ground.
  // Previously this returned early and the whole 3D relief silently fell back to the slow Canvas path.
  if (!anyActive && !ground.active) return { drawn: false, anisotropy: 0, vramBytes, terrainTris: 0 };

  const [hr, hg, hb] = parseRgbTriplet(hazeRgb);
  gl.viewport(0, 0, pw, ph);
  gl.clearColor(0, 0, 0, 0);
  gl.clearDepth(1.0);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  // Pass 1: exact per-pixel projective flat ground plane (depth write disabled so elevated mountains sit cleanly on top)
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.CULL_FACE);
  gl.useProgram(st.planeProg);
  gl.bindBuffer(gl.ARRAY_BUFFER, st.planeVbo);
  gl.enableVertexAttribArray(st.planeAPos);
  gl.vertexAttribPointer(st.planeAPos, 2, gl.FLOAT, false, 0, 0);
  bindCommonUniforms(st, st.planeU, cam, lods, activeFlags, pw, ph, dpr, farM, baseAlpha, hr, hg, hb);
  gl.drawArrays(gl.TRIANGLES, 0, 6);

  // Pass 2: perspective-correct GPU terrain mesh whenever the frame's datum is known (flat vertices cost nothing)
  let terrainTris = 0;
  let meshBuildMs = 0, sampleHits = 0, sampleMisses = 0, terrainCacheBytes = 0;
  for (let i = 0; i < 4; i++) {
    const slot = st.slots[i];
    if (slot.mipDirty && performance.now() - slot.lastMipAt >= 33) {
      gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, slot.tex); gl.generateMipmap(gl.TEXTURE_2D);
      slot.lastMipAt = performance.now(); slot.mipDirty = false;
    }
  }
  if (ground.active) {
    const prep = prepareWorldTerrain(cam, lowRam, farM);
    meshBuildMs = prep.buildMs; sampleHits = prep.sampleHits; sampleMisses = prep.sampleMisses; terrainCacheBytes = prep.vertCount * TERRAIN_FLOATS * 4;
    if (prep.indexCount > 0) {
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.useProgram(st.meshProg);
      gl.bindBuffer(gl.ARRAY_BUFFER, st.meshVbo);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, st.meshIbo);
      if (st.terrainKey !== prep.key) {
        const vb = prep.vertices.subarray(0, prep.vertCount * TERRAIN_FLOATS), ib = prep.indices.subarray(0, prep.indexCount);
        if (st.vertexBytes < prep.vertices.byteLength) { gl.bufferData(gl.ARRAY_BUFFER, prep.vertices.byteLength, gl.DYNAMIC_DRAW); st.vertexBytes = prep.vertices.byteLength; }
        if (st.indexBytes < prep.indices.byteLength) { gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, prep.indices.byteLength, gl.DYNAMIC_DRAW); st.indexBytes = prep.indices.byteLength; }
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, vb); gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, ib);
        st.terrainKey = prep.key;
      }
      const stride = TERRAIN_FLOATS * 4, A = st.meshAttr;
      gl.enableVertexAttribArray(A.a); gl.vertexAttribPointer(A.a, 4, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(A.b); gl.vertexAttribPointer(A.b, 4, gl.FLOAT, false, stride, 16);
      gl.enableVertexAttribArray(A.c); gl.vertexAttribPointer(A.c, 3, gl.FLOAT, false, stride, 32);
      bindCommonUniforms(st, st.meshU, cam, lods, activeFlags, pw, ph, dpr, farM, baseAlpha, hr, hg, hb);
      const cd = terrainCameraUniform(prep, cam);
      gl.uniform4f(st.meshX.relief, ground.datumM, ground.exag, farM, 1 + Math.max(0, Math.min(1, ground.nearFlat ?? 1)));
      gl.uniform4f(st.meshX.camD, cd[0], cd[1], cd[2], cd[3]);
      gl.uniform2f(st.meshX.terrain, terrainClock(), prep.half);
      gl.drawElements(gl.TRIANGLES, prep.indexCount, gl.UNSIGNED_SHORT, 0);
      gl.disableVertexAttribArray(A.b); gl.disableVertexAttribArray(A.c);
      terrainTris = prep.indexCount / 3;
      gl.disable(gl.DEPTH_TEST);
    }
  }
  st.lastDrape = { scene: sceneFrame, w: cam.w, h: cam.h, dpr, frame: ground };
  lastFar = farM;

  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(st.canvas, 0, 0, pw, ph, 0, 0, cam.w, cam.h);
  ctx.restore();

  return {
    drawn: true,
    anisotropy: lowRam ? Math.min(8, st.maxAniso) : st.maxAniso,
    vramBytes,
    terrainTris, meshBuildMs, sampleHits, sampleMisses, terrainCacheBytes, software: st.software,
  };
}

export function getGround3dWebGLBytes(): number {
  if (!state || state.lost) return 0;
  let bytes = state.canvas.width * state.canvas.height * 8 + state.vertexBytes + state.indexBytes + state.bldgBytes;
  for (const s of state.slots) {
    if (s.version >= 0) bytes += Math.round(s.potSide * s.potSide * 4 * 1.33);
  }
  return bytes;
}

export function resetGround3dWebGL(): void {
  unavailable = false;
  if (!state) return;
  try {
    const gl = state.gl;
    for (const s of state.slots) if (s.tex) gl.deleteTexture(s.tex);
    gl.deleteBuffer(state.planeVbo);
    gl.deleteBuffer(state.meshVbo);
    gl.deleteBuffer(state.meshIbo);
    gl.deleteProgram(state.planeProg);
    gl.deleteProgram(state.meshProg);
    gl.deleteProgram(state.bldgProg);
    gl.deleteBuffer(state.bldgVbo);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  } catch { /* ignore */ }
  state = null;
}

/** True only when THIS frame's hardware drape ran (depth buffer holds this frame's terrain). */
export function webglGroundReady(w: number, h: number): boolean {
  const d = state?.lastDrape;
  return Boolean(state && !state.lost && d && d.scene === sceneFrame && d.w === w && d.h === h);
}
export const BUILDING_FLOATS = 10;
/** Draws static building geometry (triangles, then outline lines) with terrain depth occlusion and composites it. */
export function drawBuildingsWebGL(
  ctx: CanvasRenderingContext2D, cam: WebGLGroundCam, verts: Float32Array, triVerts: number, lineVerts: number,
  version: number, offE: number, offN: number, fadeStart: number, fadeEnd: number, maxBufferBytes = 4 * 1024 * 1024,
): boolean {
  const st = state, d = st?.lastDrape;
  if (!st || st.lost || !d || d.scene !== sceneFrame || d.w !== cam.w || d.h !== cam.h || triVerts + lineVerts === 0) return false;
  const gl = st.gl, pw = st.canvas.width, ph = st.canvas.height;
  gl.viewport(0, 0, pw, ph);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT); // keep this frame's terrain depth
  gl.useProgram(st.bldgProg);
  gl.bindBuffer(gl.ARRAY_BUFFER, st.bldgVbo);
  if (st.bldgVersion !== version) {
    const data = verts.subarray(0, (triVerts + lineVerts) * BUILDING_FLOATS);
    if (data.byteLength > maxBufferBytes) return false;
    if (st.bldgBytes < data.byteLength || st.bldgBytes > maxBufferBytes) {
      const limit = Math.min(maxBufferBytes, Math.max(data.byteLength, Math.floor(st.bldgBytes * 1.5)));
      gl.bufferData(gl.ARRAY_BUFFER, limit, gl.DYNAMIC_DRAW); st.bldgBytes = limit;
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    st.bldgVersion = version;
  }
  const stride = BUILDING_FLOATS * 4, A = st.bldgAttr, U = st.bldgU;
  gl.enableVertexAttribArray(A.p); gl.vertexAttribPointer(A.p, 4, gl.FLOAT, false, stride, 0);
  gl.enableVertexAttribArray(A.h); gl.vertexAttribPointer(A.h, 2, gl.FLOAT, false, stride, 16);
  gl.enableVertexAttribArray(A.col); gl.vertexAttribPointer(A.col, 4, gl.FLOAT, false, stride, 24);
  gl.uniform2f(U.res, pw, ph);
  gl.uniform4f(U.camA, cam.focal * d.dpr, cam.centerY * d.dpr, cam.camBackM, cam.camHeightM);
  gl.uniform4f(U.camB, cam.sinPitch, cam.cosPitch, cam.sinRoll, cam.cosRoll);
  gl.uniform4f(U.camC, cam.sinYaw, cam.cosYaw, lastFar, 1);
  gl.uniform4f(U.relief, d.frame.datumM, d.frame.exag, lastFar, d.frame.active ? 1 + Math.max(0, Math.min(1, d.frame.nearFlat ?? 1)) : 0);
  gl.uniform4f(U.off, offE, offN, fadeStart, fadeEnd);
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.BLEND);
  gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1, 1);
  gl.drawArrays(gl.TRIANGLES, 0, triVerts);
  gl.disable(gl.POLYGON_OFFSET_FILL);
  if (lineVerts) gl.drawArrays(gl.LINES, triVerts, lineVerts);
  gl.disable(gl.DEPTH_TEST);
  gl.disableVertexAttribArray(A.h); gl.disableVertexAttribArray(A.col);
  ctx.save();
  // Same CSS-space destination and transform as the terrain pass, even at fractional DPR.
  ctx.imageSmoothingEnabled = false;
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  ctx.drawImage(st.canvas, 0, 0, pw, ph, 0, 0, cam.w, cam.h);
  ctx.restore();
  return true;
}

/** Test seam: fully evaluated shader sources (constants interpolated) for compile/link regression. */
export const __groundShaderSources = { plane: [PLANE_VERT_SRC, PLANE_FRAG_SRC], mesh: [MESH_VERT_SRC, MESH_FRAG_SRC], bldg: [BLDG_VERT_SRC, BLDG_FRAG_SRC] } as const;
