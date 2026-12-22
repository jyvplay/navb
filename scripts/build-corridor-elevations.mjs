#!/usr/bin/env node
/**
 * Builds REAL open-source terrain elevation profiles for every built-in land corridor
 * using Mapzen / AWS Open Terrain Tiles (SRTM + USGS NED + GMTED2010 Terrarium RGB).
 *
 * Output: src/reference/data/geo/corridorElevations.generated.ts
 *  - Format per corridor edge id: [sampleStepKm, ele0M, chainedInt8Or16DeltaB64]
 *  - Encoded as Int16 elevation values (in meters) sampled every ~0.35 km along short
 *    corridors and ~0.8 km along ultra-long corridors (exact real SRTM/NED elevations!).
 *  - Zero synthetic wave hills. Zero new npm dependencies (uses Node built-in zlib).
 */
import fs from 'node:fs';
import zlib from 'node:zlib';

const ZOOM = 9; // ~150-300m/px; 1 tile covers ~78x78 km across NA
const TILE_CACHE = new Map();
const SCALE = 10000;

function decodeB64Int16(b64) {
  const buf = Buffer.from(b64, 'base64');
  return new Int16Array(buf.buffer, buf.byteOffset, buf.byteLength >> 1);
}

function decodeCorridorLatLon(entry) {
  const [sLat, sLon, , , , b64] = entry;
  const deltas = decodeB64Int16(b64);
  const count = (deltas.length >> 1) + 1;
  const pts = new Array(count);
  let laQ = Math.round(sLat * SCALE);
  let loQ = Math.round(sLon * SCALE);
  pts[0] = [laQ / SCALE, loQ / SCALE];
  for (let i = 1; i < count; i++) {
    laQ += deltas[(i - 1) * 2];
    loQ += deltas[(i - 1) * 2 + 1];
    pts[i] = [laQ / SCALE, loQ / SCALE];
  }
  return pts;
}

function haversineKm(a, b) {
  const R = Math.PI / 180;
  const dLa = (b[0] - a[0]) * R;
  const dLo = (b[1] - a[1]) * R;
  const s = Math.sin(dLa / 2) ** 2 + Math.cos(a[0] * R) * Math.cos(b[0] * R) * Math.sin(dLo / 2) ** 2;
  return 12742.0176 * Math.atan2(Math.sqrt(s), Math.sqrt(Math.max(0, 1 - s)));
}

/** Minimal pure-Node PNG decoder (supports 8-bit RGB/RGBA with PNG scanline filters 0..4). */
function decodePngRgb(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('Not a PNG');
  let off = 8;
  let width = 0, height = 0, colorType = 2;
  const idats = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
    } else if (type === 'IDAT') {
      idats.push(data);
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idats));
  const stride = width * bpp;
  const out = new Uint8Array(width * height * bpp);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[rowIn + x];
      const a = x >= bpp ? out[rowOut + x - bpp] : 0;
      const b = y > 0 ? out[rowOut - stride + x] : 0;
      const c = x >= bpp && y > 0 ? out[rowOut - stride + x - bpp] : 0;
      let recon = val;
      if (filter === 1) recon = (val + a) & 0xff;
      else if (filter === 2) recon = (val + b) & 0xff;
      else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) recon = (val + paeth(a, b, c)) & 0xff;
      out[rowOut + x] = recon;
    }
  }
  return { width, height, bpp, data: out };
}

function latLonToTilePixel(lat, lon, z) {
  const n = 1 << z;
  const clampedLat = Math.max(-85.05, Math.min(85.05, lat));
  const fx = ((lon + 180) / 360) * n;
  const rad = (clampedLat * Math.PI) / 180;
  const fy = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
  const tx = Math.max(0, Math.min(n - 1, Math.floor(fx)));
  const ty = Math.max(0, Math.min(n - 1, Math.floor(fy)));
  const px = Math.max(0, Math.min(255, Math.floor((fx - tx) * 256)));
  const py = Math.max(0, Math.min(255, Math.floor((fy - ty) * 256)));
  return { tx, ty, px, py };
}

async function getTile(tx, ty) {
  const key = `${ZOOM}/${tx}/${ty}`;
  if (TILE_CACHE.has(key)) return TILE_CACHE.get(key);
  const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${ZOOM}/${tx}/${ty}.png`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) {
        if (attempt === 2) { TILE_CACHE.set(key, null); return null; }
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      const ab = await res.arrayBuffer();
      const png = decodePngRgb(Buffer.from(ab));
      TILE_CACHE.set(key, png);
      return png;
    } catch {
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  TILE_CACHE.set(key, null);
  return null;
}

async function sampleTerrariumM(lat, lon) {
  const { tx, ty, px, py } = latLonToTilePixel(lat, lon, ZOOM);
  const png = await getTile(tx, ty);
  if (!png) return null;
  const idx = (py * png.width + px) * png.bpp;
  const r = png.data[idx];
  const g = png.data[idx + 1];
  const b = png.data[idx + 2];
  return Math.round(r * 256 + g + b / 256 - 32768);
}

// Incremental mode: node scripts/build-corridor-elevations.mjs --only=1201,1202
// Fetches REAL Terrarium elevation only for the requested edge ids and merges them
// into the existing generated file. Used when adding new corridors.
const onlyArg = process.argv.find((a) => a.startsWith('--only='));
const ONLY = onlyArg ? new Set(onlyArg.slice('--only='.length).split(',').map((t) => Number(t.trim())).filter(Boolean)) : null;

// Load existing corridorGeometries.generated.ts
const geomSrc = fs.readFileSync('src/reference/data/geo/corridorGeometries.generated.ts', 'utf8');
const geomMap = JSON.parse(geomSrc.match(/=\s*(\{[\s\S]*\});?\s*$/)[1]);

let existing = {};
if (ONLY) {
  try {
    const src2 = fs.readFileSync('src/reference/data/geo/corridorElevations.generated.ts', 'utf8');
    existing = JSON.parse(src2.match(/=\s*(\{[\s\S]*\});?\s*$/)[1]);
    console.log(`Incremental build: ${Object.keys(existing).length} existing elevation profiles loaded; fetching ${ONLY.size} requested corridor(s)`);
  } catch (e) {
    console.warn('Could not parse existing corridorElevations.generated.ts — output will contain only fetched corridors:', e.message);
  }
}

const outMap = { ...existing };
const ids = Object.keys(geomMap).map(Number).sort((a, b) => a - b).filter((id) => (ONLY ? ONLY.has(id) : true));
let done = 0;

for (const id of ids) {
  const entry = geomMap[id];
  const isRealRoad = entry[4] === 1;
  if (!isRealRoad) continue; // skip ferries
  const pts = decodeCorridorLatLon(entry);
  if (pts.length < 2) continue;

  // Compute cumulative distances
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + haversineKm(pts[i - 1], pts[i]));
  const totalKm = cum[cum.length - 1];
  if (totalKm < 0.1) continue;

  // Sample every ~0.35 km for short/med corridors, capped at 180 samples per corridor for compactness
  const targetStepKm = Math.max(0.35, totalKm / 180);
  const count = Math.max(2, Math.min(181, Math.ceil(totalKm / targetStepKm) + 1));
  const stepKm = Number((totalKm / (count - 1)).toFixed(4));

  const eles = [];
  let seg = 0;
  for (let k = 0; k < count; k++) {
    const target = k === count - 1 ? totalKm : k * stepKm;
    while (seg + 1 < cum.length - 1 && cum[seg + 1] < target) seg++;
    const d0 = cum[seg];
    const d1 = cum[seg + 1] ?? d0;
    const t = d1 > d0 ? Math.max(0, Math.min(1, (target - d0) / (d1 - d0))) : 0;
    const la = pts[seg][0] + (pts[seg + 1][0] - pts[seg][0]) * t;
    const lo = pts[seg][1] + (pts[seg + 1][1] - pts[seg][1]) * t;
    const e = await sampleTerrariumM(la, lo);
    eles.push(e !== null ? Math.max(-100, Math.min(6500, e)) : eles[eles.length - 1] ?? 0);
  }

  outMap[id] = [stepKm, Buffer.from(new Int16Array(eles).buffer).toString('base64')];
  done++;
  if (done % 50 === 0) console.log(`Progress: ${done}/${ids.length} corridors (cached terrain tiles=${TILE_CACHE.size})`);
}

const ts = `/* eslint-disable */
// AUTO-GENERATED by scripts/build-corridor-elevations.mjs from Mapzen/AWS Open Terrain Tiles (SRTM + NED + GMTED2010).
// Format per edge id: [stepKm, Int16 elevation samples in meters (base64)]
export const CORRIDOR_ELEVATIONS: Record<number, [number, string]> = ${JSON.stringify(outMap)};
`;
fs.writeFileSync('src/reference/data/geo/corridorElevations.generated.ts', ts);
const kb = (fs.statSync('src/reference/data/geo/corridorElevations.generated.ts').size / 1024).toFixed(1);
console.log(`DONE! Wrote src/reference/data/geo/corridorElevations.generated.ts (${kb} KB, ${Object.keys(outMap).length} corridors, ${TILE_CACHE.size} Terrarium tiles)`);
