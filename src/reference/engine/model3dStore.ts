import { ImportedModel3D, SerializedModel3D } from '../types/navigation';
import { loadOfflineRecord, saveOfflineRecord } from './imgGpxParser';

const MODEL_DB_KEY = 'sygic_3d_models_v1';
const MAX_CUSTOM_FACES = 480; // Protects Apple Watch Series 6 frame times

// Helper: builds a triangulated box mesh (x0..x1, y0..y1, z0..z1)
function appendBox(
  verts: number[],
  faces: number[],
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number
): void {
  const base = verts.length / 3;
  verts.push(
    x0, y0, z0,
    x1, y0, z0,
    x1, y1, z0,
    x0, y1, z0,
    x0, y0, z1,
    x1, y0, z1,
    x1, y1, z1,
    x0, y1, z1
  );
  const q = (a: number, b: number, c: number, d: number) => {
    faces.push(base + a, base + b, base + c, base + a, base + c, base + d);
  };
  q(4, 5, 6, 7); // roof
  q(0, 1, 5, 4); // front
  q(1, 2, 6, 5); // right
  q(2, 3, 7, 6); // back
  q(3, 0, 4, 7); // left
}

function appendPyramid(
  verts: number[],
  faces: number[],
  cx: number,
  cy: number,
  z0: number,
  halfW: number,
  zTop: number
): void {
  const base = verts.length / 3;
  verts.push(
    cx - halfW, cy - halfW, z0,
    cx + halfW, cy - halfW, z0,
    cx + halfW, cy + halfW, z0,
    cx - halfW, cy + halfW, z0,
    cx, cy, zTop
  );
  faces.push(
    base + 0, base + 1, base + 4,
    base + 1, base + 2, base + 4,
    base + 2, base + 3, base + 4,
    base + 3, base + 0, base + 4
  );
}

function buildArchMesh(): { vertices: number[]; faces: number[] } {
  const v: number[] = [];
  const f: number[] = [];
  // Two stone pillars + overhead welcome arch beam + crest spire
  appendBox(v, f, -0.46, -0.14, 0, -0.26, 0.14, 0.68);
  appendBox(v, f, 0.26, -0.14, 0, 0.46, 0.14, 0.68);
  appendBox(v, f, -0.48, -0.12, 0.66, 0.48, 0.12, 0.86);
  appendPyramid(v, f, 0, 0, 0.86, 0.18, 1.0);
  return { vertices: v, faces: f };
}

function buildControlTowerMesh(): { vertices: number[]; faces: number[] } {
  const v: number[] = [];
  const f: number[] = [];
  appendBox(v, f, -0.24, -0.24, 0, 0.24, 0.24, 0.18);
  appendBox(v, f, -0.14, -0.14, 0.18, 0.14, 0.14, 0.68);
  appendBox(v, f, -0.32, -0.32, 0.68, 0.32, 0.32, 0.86);
  appendPyramid(v, f, 0, 0, 0.86, 0.24, 1.0);
  return { vertices: v, faces: f };
}

function buildHeadframeMesh(): { vertices: number[]; faces: number[] } {
  const v: number[] = [];
  const f: number[] = [];
  // Mining headframe legs + hoist house + sheave crown
  appendBox(v, f, -0.36, -0.26, 0, -0.12, 0.26, 0.34);
  appendBox(v, f, 0.04, -0.18, 0, 0.24, 0.18, 0.84);
  appendBox(v, f, -0.04, -0.22, 0.82, 0.32, 0.22, 0.96);
  appendPyramid(v, f, 0.14, 0, 0.96, 0.14, 1.05);
  return { vertices: v, faces: f };
}

function buildSpireTowerMesh(): { vertices: number[]; faces: number[] } {
  const v: number[] = [];
  const f: number[] = [];
  appendBox(v, f, -0.34, -0.34, 0, 0.34, 0.34, 0.32);
  appendBox(v, f, -0.22, -0.22, 0.32, 0.22, 0.22, 0.68);
  appendPyramid(v, f, 0, 0, 0.68, 0.22, 1.08);
  return { vertices: v, faces: f };
}

function hydrateModel(raw: SerializedModel3D): ImportedModel3D {
  const vertices = new Float32Array(raw.vertices);
  const faces = new Uint16Array(raw.faces);
  return {
    id: raw.id,
    name: raw.name,
    lat: raw.lat,
    lon: raw.lon,
    scaleM: raw.scaleM,
    yawDeg: raw.yawDeg,
    color: raw.color,
    accentColor: raw.accentColor,
    vertices,
    faces,
    vertexCount: Math.floor(vertices.length / 3),
    faceCount: Math.floor(faces.length / 3),
    bytes: vertices.byteLength + faces.byteLength,
    isBuiltin: raw.isBuiltin,
  };
}

const BUILTIN_3D_LANDMARKS: SerializedModel3D[] = [
  {
    id: 'm3d-golden-arch',
    name: 'Golden Welcome Arch',
    lat: 39.7556,
    lon: -105.2211,
    scaleM: 34,
    yawDeg: 18,
    color: '#d97706',
    accentColor: '#fde047',
    ...buildArchMesh(),
    isBuiltin: true,
  },
  {
    id: 'm3d-golden-clock',
    name: 'US-6 Lookout Beacon',
    lat: 39.7298,
    lon: -105.2038,
    scaleM: 38,
    yawDeg: 0,
    color: '#0284c7',
    accentColor: '#bae6fd',
    ...buildControlTowerMesh(),
    isBuiltin: true,
  },
  {
    id: 'm3d-cripple-mine',
    name: 'Mollie Kathleen Headframe',
    lat: 38.7478,
    lon: -105.1758,
    scaleM: 32,
    yawDeg: 30,
    color: '#b45309',
    accentColor: '#fbbf24',
    ...buildHeadframeMesh(),
    isBuiltin: true,
  },
  {
    id: 'm3d-houston-tower',
    name: 'Hobby Control Tower',
    lat: 29.6285,
    lon: -95.2245,
    scaleM: 46,
    yawDeg: 15,
    color: '#2563eb',
    accentColor: '#93c5fd',
    ...buildControlTowerMesh(),
    isBuiltin: true,
  },
  {
    id: 'm3d-sf-spire',
    name: 'Potrero Bay Spire',
    lat: 37.7495,
    lon: -122.3885,
    scaleM: 52,
    yawDeg: 0,
    color: '#e11d48',
    accentColor: '#fda4af',
    ...buildSpireTowerMesh(),
    isBuiltin: true,
  },
  {
    id: 'm3d-us6-overpass',
    name: 'US-6 / C-470 Highway Overpass',
    lat: 39.7285,
    lon: -105.2012,
    scaleM: 42,
    yawDeg: 45,
    color: '#64748b',
    accentColor: '#e2e8f0',
    vertices: (() => {
      const v: number[] = [], f: number[] = [];
      const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => {
        const base = v.length / 3;
        for (const [x, y, z] of [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]) v.push(x / 42, y / 42, z / 42);
        for (const [a, b, c, d] of [[0, 1, 2, 3], [4, 7, 6, 5], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]]) f.push(base + a, base + b, base + c, base + a, base + c, base + d);
      };
      box(-22, -6, 5.4, 22, 6, 6.6);
      box(-22, -6.1, 6.6, 22, -5.6, 7.5);
      box(-22, 5.6, 6.6, 22, 6.1, 7.5);
      for (const x of [-14, 0, 14]) {
        box(x - 0.8, -4.5, 0, x + 0.8, -3.2, 5.4);
        box(x - 0.8, 3.2, 0, x + 0.8, 4.5, 5.4);
        box(x - 1.2, -4.8, 4.8, x + 1.2, 4.8, 5.4);
      }
      box(-25, -6.8, 0, -22, 6.8, 5.8);
      box(22, -6.8, 0, 25, 6.8, 5.8);
      return v;
    })(),
    faces: (() => {
      const v: number[] = [], f: number[] = [];
      const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => {
        const base = v.length / 3;
        for (const [x, y, z] of [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]) v.push(x / 42, y / 42, z / 42);
        for (const [a, b, c, d] of [[0, 1, 2, 3], [4, 7, 6, 5], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]]) f.push(base + a, base + b, base + c, base + a, base + c, base + d);
      };
      box(-22, -6, 5.4, 22, 6, 6.6);
      box(-22, -6.1, 6.6, 22, -5.6, 7.5);
      box(-22, 5.6, 6.6, 22, 6.1, 7.5);
      for (const x of [-14, 0, 14]) {
        box(x - 0.8, -4.5, 0, x + 0.8, -3.2, 5.4);
        box(x - 0.8, 3.2, 0, x + 0.8, 4.5, 5.4);
        box(x - 1.2, -4.8, 4.8, x + 1.2, 4.8, 5.4);
      }
      box(-25, -6.8, 0, -22, 6.8, 5.8);
      box(22, -6.8, 0, 25, 6.8, 5.8);
      return f;
    })(),
    isBuiltin: true,
  },
  {
    id: 'm3d-e470-toll',
    name: 'E-470 Highway Toll Plaza',
    lat: 39.6850,
    lon: -104.7210,
    scaleM: 36,
    yawDeg: 10,
    color: '#0284c7',
    accentColor: '#facc15',
    vertices: (() => {
      const v: number[] = [], f: number[] = [];
      const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => {
        const base = v.length / 3;
        for (const [x, y, z] of [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]) v.push(x / 36, y / 36, z / 36);
        for (const [a, b, c, d] of [[0, 1, 2, 3], [4, 7, 6, 5], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]]) f.push(base + a, base + b, base + c, base + a, base + c, base + d);
      };
      box(-16, -6, 5.2, 16, 6, 6.4);
      box(-16, -6.2, 6.4, 16, -5.6, 7.8);
      box(-16, 5.6, 6.4, 16, 6.2, 7.8);
      for (const x of [-10, -3.3, 3.3, 10]) {
        box(x - 0.9, -5.5, 0, x + 0.9, 5.5, 0.45);
        box(x - 0.75, -1.8, 0.45, x + 0.75, 1.8, 3.2);
        box(x - 0.35, -0.35, 3.2, x + 0.35, 0.35, 5.2);
      }
      return v;
    })(),
    faces: (() => {
      const v: number[] = [], f: number[] = [];
      const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => {
        const base = v.length / 3;
        for (const [x, y, z] of [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]) v.push(x / 36, y / 36, z / 36);
        for (const [a, b, c, d] of [[0, 1, 2, 3], [4, 7, 6, 5], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]]) f.push(base + a, base + b, base + c, base + a, base + c, base + d);
      };
      box(-16, -6, 5.2, 16, 6, 6.4);
      box(-16, -6.2, 6.4, 16, -5.6, 7.8);
      box(-16, 5.6, 6.4, 16, 6.2, 7.8);
      for (const x of [-10, -3.3, 3.3, 10]) {
        box(x - 0.9, -5.5, 0, x + 0.9, 5.5, 0.45);
        box(x - 0.75, -1.8, 0.45, x + 0.75, 1.8, 3.2);
        box(x - 0.35, -0.35, 3.2, x + 0.35, 0.35, 5.2);
      }
      return f;
    })(),
    isBuiltin: true,
  },
];

const modelRegistry = new Map<string, ImportedModel3D>();
let modelVersion = 1;

function ensureBuiltinModels(): void {
  if (modelRegistry.size > 0) return;
  for (const raw of BUILTIN_3D_LANDMARKS) {
    modelRegistry.set(raw.id, hydrateModel(raw));
  }
}

let modelListCache: ImportedModel3D[] = [];
let modelListVersion = -1;

/** Cached per model-registry version (called every 3D frame). */
export function getAllModels3D(): ImportedModel3D[] {
  ensureBuiltinModels();
  if (modelListVersion !== modelVersion) {
    modelListCache = Array.from(modelRegistry.values());
    modelListVersion = modelVersion;
  }
  return modelListCache;
}

export function getModel3DVersion(): number {
  return modelVersion;
}

export function getModel3DBytes(): number {
  ensureBuiltinModels();
  let sum = 0;
  modelRegistry.forEach((m) => (sum += m.bytes));
  return sum;
}

/**
 * Parses a Wavefront .OBJ text file or compact JSON mesh into normalized Z-up coordinates.
 * Automatically converts Y-up OBJ convention when Y span exceeds Z span, grounds base at z=0,
 * centers X/Y around origin, and enforces MAX_CUSTOM_FACES for Series 6 smoothness.
 */
export function parseObjOrJsonModel(
  text: string,
  meta: { name: string; lat: number; lon: number; scaleM?: number; color?: string; accentColor?: string; yawDeg?: number }
): SerializedModel3D {
  let rawVerts: Array<[number, number, number]> = [];
  let rawFaces: Array<[number, number, number]> = [];

  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    const j = JSON.parse(trimmed);
    if (Array.isArray(j.vertices) && Array.isArray(j.faces)) {
      for (let i = 0; i + 2 < j.vertices.length; i += 3) {
        rawVerts.push([Number(j.vertices[i]), Number(j.vertices[i + 1]), Number(j.vertices[i + 2])]);
      }
      for (let i = 0; i + 2 < j.faces.length; i += 3) {
        rawFaces.push([Number(j.faces[i]), Number(j.faces[i + 1]), Number(j.faces[i + 2])]);
      }
    } else {
      throw new Error('JSON model must include numeric "vertices" and "faces" arrays.');
    }
  } else {
    // Wavefront .OBJ parser
    const lines = trimmed.split(/\r?\n/);
    for (const line of lines) {
      const s = line.trim();
      if (!s || s.startsWith('#')) continue;
      if (s.startsWith('v ')) {
        const parts = s.split(/\s+/);
        if (parts.length >= 4) {
          const x = parseFloat(parts[1]);
          const y = parseFloat(parts[2]);
          const z = parseFloat(parts[3]);
          if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
            rawVerts.push([x, y, z]);
          }
        }
      } else if (s.startsWith('f ')) {
        const parts = s.split(/\s+/).slice(1);
        const idxs: number[] = [];
        for (const tok of parts) {
          const vStr = tok.split('/')[0];
          const parsed = parseInt(vStr, 10);
          if (!Number.isFinite(parsed)) continue;
          const idx = parsed < 0 ? rawVerts.length + parsed : parsed - 1;
          if (idx >= 0 && idx < rawVerts.length) idxs.push(idx);
        }
        // Fan triangulate quads and n-gons
        for (let k = 1; k + 1 < idxs.length; k++) {
          rawFaces.push([idxs[0], idxs[k], idxs[k + 1]]);
        }
      }
    }
  }

  if (rawVerts.length < 3 || rawFaces.length < 1) {
    throw new Error('3D model contains no valid vertices or triangle faces.');
  }

  // Detect Y-up (standard Blender/OBJ) vs Z-up: convert Y-up -> Z-up if Y has the dominant vertical span
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, y, z] of rawVerts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const spanY = maxY - minY;
  const spanZ = maxZ - minZ;
  const isYUp = !trimmed.startsWith('{') && spanY > spanZ * 1.15;

  const converted: Array<[number, number, number]> = rawVerts.map(([x, y, z]) =>
    isYUp ? [x, -z, y] : [x, y, z]
  );

  // Recompute bounds after axis conversion, center XY, ground Z=0, normalize max dimension to 1.0
  minX = Infinity; maxX = -Infinity; minY = Infinity; maxY = -Infinity; minZ = Infinity; maxZ = -Infinity;
  for (const [x, y, z] of converted) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const norm = Math.max(0.0001, maxX - minX, maxY - minY, maxZ - minZ);

  const flatVerts: number[] = [];
  for (const [x, y, z] of converted) {
    flatVerts.push(
      Math.round(((x - cx) / norm) * 1000) / 1000,
      Math.round(((y - cy) / norm) * 1000) / 1000,
      Math.round(((z - minZ) / norm) * 1000) / 1000
    );
  }

  // Uniform face stride decimation if mesh exceeds Series 6 safe budget
  const stride = Math.max(1, Math.ceil(rawFaces.length / MAX_CUSTOM_FACES));
  const flatFaces: number[] = [];
  for (let i = 0; i < rawFaces.length; i += stride) {
    const [a, b, c] = rawFaces[i];
    flatFaces.push(a, b, c);
  }

  return {
    id: `m3d-custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    name: meta.name.trim().slice(0, 34) || 'Custom 3D Landmark',
    lat: meta.lat,
    lon: meta.lon,
    scaleM: Math.max(8, Math.min(240, meta.scaleM ?? 36)),
    yawDeg: meta.yawDeg ?? 0,
    color: meta.color ?? '#0ea5e9',
    accentColor: meta.accentColor ?? '#e0f2fe',
    vertices: flatVerts,
    faces: flatFaces,
    isBuiltin: false,
  };
}

export async function addAndPersistModel3D(raw: SerializedModel3D): Promise<ImportedModel3D> {
  ensureBuiltinModels();
  const hydrated = hydrateModel(raw);
  modelRegistry.set(hydrated.id, hydrated);
  modelVersion++;

  const saved = (await loadOfflineRecord<SerializedModel3D[]>(MODEL_DB_KEY)) || [];
  const next = [raw, ...saved.filter((m) => m.id !== raw.id)].slice(0, 24);
  await saveOfflineRecord(MODEL_DB_KEY, next);
  return hydrated;
}

export async function restoreCustomModels3D(): Promise<ImportedModel3D[]> {
  ensureBuiltinModels();
  const saved = await loadOfflineRecord<SerializedModel3D[]>(MODEL_DB_KEY);
  if (!saved || !Array.isArray(saved)) return [];
  const hydrated = saved.map((raw) => {
    const h = hydrateModel(raw);
    modelRegistry.set(h.id, h);
    return h;
  });
  if (hydrated.length > 0) modelVersion++;
  return hydrated;
}

export async function deleteCustomModel3D(id: string): Promise<void> {
  if (modelRegistry.get(id)?.isBuiltin) return;
  modelRegistry.delete(id);
  modelVersion++;
  const saved = (await loadOfflineRecord<SerializedModel3D[]>(MODEL_DB_KEY)) || [];
  await saveOfflineRecord(
    MODEL_DB_KEY,
    saved.filter((m) => m.id !== id)
  );
}

export function createSampleObjTemplate(): string {
  return `# Sample 3D Watch Tower (.OBJ) for AdvOSM Watch
# Y-up standard Wavefront OBJ
v -0.35 0.0 -0.35
v  0.35 0.0 -0.35
v  0.35 0.0  0.35
v -0.35 0.0  0.35
v -0.22 0.75 -0.22
v  0.22 0.75 -0.22
v  0.22 0.75  0.22
v -0.22 0.75  0.22
v  0.0  1.15  0.0
f 1 2 6 5
f 2 3 7 6
f 3 4 8 7
f 4 1 5 8
f 5 6 9
f 6 7 9
f 7 8 9
f 8 5 9
`;
}
