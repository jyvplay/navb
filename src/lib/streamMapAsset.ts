import {osmWindow,SourcePause} from './osmWindow';
import { readBounded } from './boundedFetch';
/**
 * Zero-disk, stream-to-cache map asset synthesizer for AdvOSM WatchNav 26.
 *
 * Permanent architecture directive:
 *   Never install/extract full binary map packs onto server disk. Instead, stream verified
 *   map payloads on demand directly into the browser/watch Service Worker Cache Storage
 *   (`watchnav-explicit-maps-v1` + `advosm-watchnav-shell-r28`), bounded strictly in memory.
 *
 * Supported live streams (pure in-memory, zero disk writes):
 *   1. `/tiger/<fips>.*.tgr.(bin|deflate)` → official US Census TIGER/Line 2024 ROADS shapefile
 *      parsed in memory and encoded to lossless TGR2 binary format.
 *   2. `/city/<cityId>.*.deflate` → OpenStreetMap Overpass arterial/main-street/building/signal
 *      extract for the city's cataloged bounding box, compiled and encoded to lossless City Codec v5.
 *   3. `/terrain/<z>/<x>/<y>.png` → Mapzen/Tilezen 16-bit Terrarium DEM elevation PNG stream.
 */
import crypto from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { CITY_SECTOR_INDEX } from "@/reference/data/geo/cityMainStreets.generated";
import { encodeCitySectorBytes } from "@/reference/engine/cityCodec";
import { compileOsmElementsOnDevice, type RawOsmElement } from "@/reference/engine/otaMapSync";
import { readPublicJson } from "@/db/bootstrap";

export interface StreamedAsset {
  bytes: Uint8Array;
  sha256: string;
  contentType: string;
  source: string;
  liveStream: boolean;
  sourceSha256?: string;
  sourceUrl?: string;
  sourceLastModified?: string;
  sourceYear?: number;
}

const OVERPASS_ENDPOINTS = [
  "https://overpass.private.coffee/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass-api.de/api/interpreter",
];

export class StreamBudgetError extends Error {constructor(public readonly status:number,msg:string){super(msg);}}
let activeCountyCompilers = 0, activeCityCompilers=0;
const MTFCC_CLASS: Record<string, number> = {
  S1100: 0,
  S1200: 1,
  S1400: 2,
  S1630: 3,
  S1640: 4,
  S1740: 4,
  S1780: 4,
  S1500: 5,
  S1710: 6,
  S1720: 6,
  S1730: 6,
  S1820: 6,
  S1830: 6,
};

// Strictly bounded in-memory LRU cache (max 4 entries, max 16 MiB total) so bursts never hit RAM limits.
const MEM_LRU = new Map<string, StreamedAsset>();
const MEM_LRU_MAX_ENTRIES = 4;
const MEM_LRU_MAX_BYTES = 16 * 1024 * 1024;
const INFLIGHT = new Map<string, Promise<StreamedAsset | null>>();

function getCached(key: string): StreamedAsset | null {
  const hit = MEM_LRU.get(key);
  if (!hit) return null;
  MEM_LRU.delete(key);
  MEM_LRU.set(key, hit);
  return hit;
}

function putCached(key: string, asset: StreamedAsset): void {
  if (asset.bytes.byteLength > 8 * 1024 * 1024) return; // never retain huge payloads in server RAM
  MEM_LRU.delete(key);
  MEM_LRU.set(key, asset);
  let total = 0;
  for (const v of MEM_LRU.values()) total += v.bytes.byteLength;
  while (MEM_LRU.size > MEM_LRU_MAX_ENTRIES || total > MEM_LRU_MAX_BYTES) {
    const oldest = MEM_LRU.keys().next().value;
    if (!oldest) break;
    total -= MEM_LRU.get(oldest)?.bytes.byteLength ?? 0;
    MEM_LRU.delete(oldest);
  }
}

function sha256Hex(bytes: Uint8Array): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

// ---------------------------------------------------------------------------
// 1. Minimal pure-JS ZIP + ESRI Shapefile + dBASE III + TGR2 encoder (in-memory)
// ---------------------------------------------------------------------------
function readZipInMemory(buf: Buffer, maxExpandedBytes = 32 * 1024 * 1024): Map<string, Buffer> {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70_000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("ZIP EOCD not found");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("Bad ZIP central directory header");
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const expandedSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    if (name.endsWith(".shp") || name.endsWith(".dbf")) {
      if (expandedSize > maxExpandedBytes) throw new StreamBudgetError(413, 'County member exceeds the expanded-source budget.');
      const lNameLen = buf.readUInt16LE(localOff + 26);
      const lExtraLen = buf.readUInt16LE(localOff + 28);
      const dataStart = localOff + 30 + lNameLen + lExtraLen;
      const data = buf.subarray(dataStart, dataStart + csize);
      if (method === 8) files.set(name, inflateRawSync(data,{maxOutputLength:maxExpandedBytes}));
      else if (method === 0) files.set(name, Buffer.from(data));
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

function readDbfFields(buf: Buffer, wanted: string[]): Array<Record<string, string>> {
  const records = buf.readUInt32LE(4);
  const headerLen = buf.readUInt16LE(8);
  const recordLen = buf.readUInt16LE(10);
  const fields: Array<{ name: string; off: number; len: number }> = [];
  let off = 1;
  for (let p = 32; p < headerLen - 1 && buf[p] !== 0x0d; p += 32) {
    const name = buf.toString("ascii", p, p + 11).replace(/\0.*$/, "");
    const len = buf[p + 16];
    fields.push({ name, off, len });
    off += len;
  }
  const picks = fields.filter((f) => wanted.includes(f.name));
  const out = new Array<Record<string, string>>(records);
  for (let r = 0; r < records; r++) {
    const base = headerLen + r * recordLen;
    const row: Record<string, string> = {};
    for (const f of picks) row[f.name] = buf.toString("latin1", base + f.off, base + f.off + f.len).trim();
    out[r] = row;
  }
  return out;
}

function readShpPolylines(buf: Buffer): Float64Array[][] {
  const shapes: Float64Array[][] = [];
  let p = 100;
  while (p + 8 <= buf.length) {
    const lenWords = buf.readInt32BE(p + 4);
    const start = p + 8;
    const type = buf.readInt32LE(start);
    const parts: Float64Array[] = [];
    if (type === 3 || type === 13 || type === 23) {
      const numParts = buf.readInt32LE(start + 36);
      const numPoints = buf.readInt32LE(start + 40);
      const partsOff = start + 44;
      const ptsOff = partsOff + numParts * 4;
      for (let k = 0; k < numParts; k++) {
        const a = buf.readInt32LE(partsOff + k * 4);
        const b = k + 1 < numParts ? buf.readInt32LE(partsOff + (k + 1) * 4) : numPoints;
        const flat = new Float64Array((b - a) * 2);
        for (let i = a, j = 0; i < b; i++, j += 2) {
          flat[j] = buf.readDoubleLE(ptsOff + i * 16);
          flat[j + 1] = buf.readDoubleLE(ptsOff + i * 16 + 8);
        }
        parts.push(flat);
      }
    }
    shapes.push(parts);
    p = start + lenWords * 2;
  }
  return shapes;
}

class TgrWriter {
  buf: Uint8Array;
  p = 0;
  constructor(size = 1 << 16) {
    this.buf = new Uint8Array(size);
  }
  ensure(n: number): void {
    if (this.p + n <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.p + n) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.p));
    this.buf = next;
  }
  byte(v: number): void {
    this.ensure(1);
    this.buf[this.p++] = v;
  }
  bytes(u8: Uint8Array): void {
    this.ensure(u8.length);
    this.buf.set(u8, this.p);
    this.p += u8.length;
  }
  u32(v: number): void {
    this.ensure(4);
    new DataView(this.buf.buffer).setUint32(this.p, v >>> 0, true);
    this.p += 4;
  }
  varint(v: number): void {
    this.ensure(10);
    let n = v;
    while (n >= 128) {
      this.buf[this.p++] = (n % 128) | 128;
      n = Math.floor(n / 128);
    }
    this.buf[this.p++] = n;
  }
  zz(v: number): void {
    this.varint(v >= 0 ? v * 2 : -v * 2 - 1);
  }
  result(): Uint8Array {
    return this.buf.slice(0, this.p);
  }
}

function encodeTgr2FromShpDbf(
  meta: { fips: string; county: string; metro: string; rank?: number },
  shpBuf: Buffer,
  dbfBuf: Buffer,
): Uint8Array {
  const CELL_DEG = 0.02;
  const shapes = readShpPolylines(shpBuf);
  const attrs = readDbfFields(dbfBuf, ["FULLNAME", "MTFCC"]);
  if (shapes.length !== attrs.length) throw new Error("SHP/DBF length mismatch");

  const strings = [""];
  const stringIdx = new Map<string, number>([["", 0]]);
  const intern = (s: string) => {
    let i = stringIdx.get(s);
    if (i === undefined) {
      i = strings.length;
      strings.push(s);
      stringIdx.set(s, i);
    }
    return i;
  };

  const nameIdx: number[] = [];
  const cls: number[] = [];
  const partStart: number[] = [0];
  const deltas: number[] = [];
  const roadBoxes: Array<[number, number, number, number]> = [];
  let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180, points = 0;

  for (let i = 0; i < shapes.length; i++) {
    const a = attrs[i];
    const c = MTFCC_CLASS[a.MTFCC] ?? 7;
    for (const part of shapes[i]) {
      const n = part.length / 2;
      if (n < 2) continue;
      nameIdx.push(intern(a.FULLNAME || ""));
      cls.push(c);
      let rMinLa = 90, rMaxLa = -90, rMinLo = 180, rMaxLo = -180;
      let prevLa = 0, prevLo = 0;
      for (let k = 0; k < n; k++) {
        const lo = part[k * 2];
        const la = part[k * 2 + 1];
        if (la < rMinLa) rMinLa = la;
        if (la > rMaxLa) rMaxLa = la;
        if (lo < rMinLo) rMinLo = lo;
        if (lo > rMaxLo) rMaxLo = lo;
        const qLa = Math.round(la * 1e6);
        const qLo = Math.round(lo * 1e6);
        if (k === 0) {
          deltas.push(qLa, qLo);
        } else {
          deltas.push(qLa - prevLa, qLo - prevLo);
        }
        prevLa = qLa;
        prevLo = qLo;
      }
      if (rMinLa < minLat) minLat = rMinLa;
      if (rMaxLa > maxLat) maxLat = rMaxLa;
      if (rMinLo < minLon) minLon = rMinLo;
      if (rMaxLo > maxLon) maxLon = rMaxLo;
      roadBoxes.push([rMinLa, rMinLo, rMaxLa, rMaxLo]);
      points += n;
      partStart.push(points);
    }
  }

  const R = nameIdx.length;
  const P = points;
  const cols = Math.max(1, Math.ceil((maxLon - minLon) / CELL_DEG));
  const rows = Math.max(1, Math.ceil((maxLat - minLat) / CELL_DEG));
  const C = cols * rows;
  const cells: number[][] = Array.from({ length: C }, () => []);
  for (let r = 0; r < R; r++) {
    const [bMinLa, bMinLo, bMaxLa, bMaxLo] = roadBoxes[r];
    const r0 = Math.max(0, Math.min(rows - 1, Math.floor((bMinLa - minLat) / CELL_DEG)));
    const r1 = Math.max(0, Math.min(rows - 1, Math.floor((bMaxLa - minLat) / CELL_DEG)));
    const c0 = Math.max(0, Math.min(cols - 1, Math.floor((bMinLo - minLon) / CELL_DEG)));
    const c1 = Math.max(0, Math.min(cols - 1, Math.floor((bMaxLo - minLon) / CELL_DEG)));
    for (let rr = r0; rr <= r1; rr++) {
      for (let cc = c0; cc <= c1; cc++) cells[rr * cols + cc].push(r);
    }
  }

  const cellStart = new Uint32Array(C + 1);
  let totalCellRoads = 0;
  for (let c = 0; c < C; c++) {
    cellStart[c] = totalCellRoads;
    totalCellRoads += cells[c].length;
  }
  cellStart[C] = totalCellRoads;
  const cellRoad = new Uint32Array(totalCellRoads);
  let cursor = 0;
  for (let c = 0; c < C; c++) {
    for (const r of cells[c]) cellRoad[cursor++] = r;
  }

  const headerObj = {
    fips: meta.fips,
    county: meta.county,
    metro: meta.metro,
    rank: meta.rank ?? 0,
    roads: R,
    points: P,
    bbox: [Number(minLat.toFixed(6)), Number(minLon.toFixed(6)), Number(maxLat.toFixed(6)), Number(maxLon.toFixed(6))],
    cellDeg: CELL_DEG,
    cols,
    rows,
    strings,
  };
  const headerBytes = new TextEncoder().encode(JSON.stringify(headerObj));

  const isStart = new Uint8Array(P);
  for (let r = 0; r < R; r++) if (partStart[r] < P) isStart[partStart[r]] = 1;
  const boundary = new Uint8Array(totalCellRoads + 1);
  for (let c = 0; c <= C; c++) if (cellStart[c] <= totalCellRoads) boundary[cellStart[c]] = 1;
  const clsBytes = Uint8Array.from(cls);

  const encodeModeRaw = (mode: number): Uint8Array => {
    const w = new TgrWriter(Math.max(1 << 16, P * 6));
    w.bytes(new Uint8Array([84, 71, 82, 50])); // "TGR2"
    w.u32(headerBytes.length);
    w.bytes(headerBytes);
    w.varint(R);
    w.varint(P);
    w.varint(C);
    w.varint(totalCellRoads);
    w.varint(1); // endedPadded
    w.varint(0); // tailLen
    w.varint(mode);
    for (let r = 0; r < R; r++) w.varint(nameIdx[r]);
    w.bytes(clsBytes);
    w.varint(partStart[0]);
    for (let r = 1; r <= R; r++) w.zz(partStart[r] - partStart[r - 1]);
    for (const axis of [0, 1]) {
      let prevStart = 0, lastAbs = 0, prevDelta = 0, inRoad = 0;
      for (let i = 0; i < P; i++) {
        const v = deltas[i * 2 + axis];
        if (isStart[i]) {
          w.zz(v - ((mode & 2) ? lastAbs : prevStart));
          prevStart = v;
          lastAbs = v;
          inRoad = 0;
        } else {
          w.zz((mode & 1) && inRoad >= 1 ? v - prevDelta : v);
          prevDelta = v;
          lastAbs += v;
          inRoad++;
        }
      }
    }
    w.varint(cellStart[0]);
    for (let c = 1; c <= C; c++) w.zz(cellStart[c] - cellStart[c - 1]);
    let prev = 0;
    for (let i = 0; i < totalCellRoads; i++) {
      if (boundary[i]) prev = 0;
      const v = cellRoad[i];
      w.zz(v - prev);
      prev = v;
    }
    return w.result();
  };

  // Pick shortest raw varint stream between mode 0 (1st-order) and mode 3 (2nd-order + road-end predictor), then deflate-9
  const raw0 = encodeModeRaw(0);
  const raw3 = encodeModeRaw(3);
  const bestRaw = raw3.byteLength <= raw0.byteLength ? raw3 : raw0;
  return new Uint8Array(deflateRawSync(bestRaw, { level: 9 }));
}

export async function streamTigerCountyTgr2(fips: string, maxZipBytes = 8 * 1024 * 1024, buildOptions: { maxExpandedBytes?: number; diagnostics?: boolean; sourceYear?: number } = {}): Promise<StreamedAsset | null> {
  if (!/^\d{5}$/.test(fips)) return null;
  const cacheKey = `tiger:${fips}`;
  const hit = getCached(cacheKey);
  if (hit) return hit;
  const existing = INFLIGHT.get(cacheKey);
  if (existing) return existing;

  if(activeCountyCompilers>=1)throw new StreamBudgetError(429,'A county is being compiled. Retry when the current stream finishes.');
  activeCountyCompilers++;
  const task = (async (): Promise<StreamedAsset | null> => {
    try {
      const index = await readPublicJson<{ counties: Array<{ fips: string; county: string; metro: string; rank?: number; country?: string; tigerYear?: number }> }>("tiger/index.json");
      const entry = index?.counties?.find((c) => c.fips === fips);
      if (!entry || (entry.country && entry.country !== "US")) return null;

      const year = buildOptions.sourceYear ?? entry.tigerYear ?? 2024;
      if (!Number.isInteger(year) || year < 2007 || year > new Date().getUTCFullYear()) throw Error('Unsupported Census vintage.');
      const url = `https://www2.census.gov/geo/tiger/TIGER${year}/ROADS/tl_${year}_${fips}_roads.zip`;
      const res = await fetch(url, {
        cache: "no-store", headers: { "User-Agent": "AdvOSM-WatchNav/26 (stream-to-cache)" },
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) { if(buildOptions.diagnostics) throw Error(`Census source HTTP ${res.status} for ${fips}`); return null; }
      const contentLen = Number(res.headers.get("content-length") ?? 0);
      if (contentLen > maxZipBytes) {await res.body?.cancel();throw new StreamBudgetError(413,'County archive exceeds the source budget. Use a neighborhood excerpt or precompiled mirror.');}

      const zipBuf = Buffer.from(await readBounded(res, maxZipBytes));
      if (zipBuf.byteLength > maxZipBytes) return null;
      const files = readZipInMemory(zipBuf, Math.min(256 * 1048576, buildOptions.maxExpandedBytes ?? 32 * 1048576));
      const shp = [...files.entries()].find(([k]) => k.endsWith(".shp"))?.[1];
      const dbf = [...files.entries()].find(([k]) => k.endsWith(".dbf"))?.[1];
      if (!shp || !dbf) return null;

      const packed = encodeTgr2FromShpDbf(entry, shp, dbf);
      const asset: StreamedAsset = {
        bytes: packed,
        sha256: sha256Hex(packed),
        contentType: "application/octet-stream",
        source: "census-tiger-stream",
        sourceSha256: sha256Hex(zipBuf), sourceUrl: url, sourceYear: year, sourceLastModified: res.headers.get("last-modified") || undefined,
        liveStream: true,
      };
      putCached(cacheKey, asset);
      return asset;
    } catch (err) {
      if(buildOptions.diagnostics)throw err;
      if(err instanceof StreamBudgetError)throw err;
      if(err instanceof Error&&/exceeds memory|larger than|exceed/i.test(err.message))throw new StreamBudgetError(413,'County exceeds the live compiler budget.');
      return null;
    } finally {
      activeCountyCompilers--; INFLIGHT.delete(cacheKey);
    }
  })();

  INFLIGHT.set(cacheKey, task);
  return task;
}

// ---------------------------------------------------------------------------
// 2. Live City Main-Street Sector streamer (Overpass → City Codec v5 .deflate)
// ---------------------------------------------------------------------------
export async function streamCitySectorDeflate(cityId: string): Promise<StreamedAsset | null> {
  const entry = CITY_SECTOR_INDEX.find((c) => c.id === cityId);
  if (!entry) return null;
  const cacheKey = `city:${cityId}`;
  const hit = getCached(cacheKey);
  if (hit) return hit;
  const existing = INFLIGHT.get(cacheKey);
  if (existing) return existing;

  if(activeCityCompilers>=1)throw new StreamBudgetError(429,'A city cell is being compiled. Retry shortly.');
  activeCityCompilers++;
  const task = (async (): Promise<StreamedAsset | null> => {
    try {
      const [minLat, minLon, maxLat, maxLon] = entry.bbox;
      // Catalog windows are already downtown-sized. Use the whole window (capped) so main streets
      // match the published bbox instead of a smaller core that disagrees with the index.
      const cLat = (minLat + maxLat) / 2;
      const cLon = (minLon + maxLon) / 2;
      const halfLat = Math.min(0.06, Math.max(0.004, (maxLat - minLat) / 2));
      const halfLon = Math.min(0.08, Math.max(0.004, (maxLon - minLon) / 2));
      const ovBox = `${(cLat - halfLat).toFixed(5)},${(cLon - halfLon).toFixed(5)},${(cLat + halfLat).toFixed(5)},${(cLon + halfLon).toFixed(5)}`;
      const query =
        `[out:json][timeout:25];(` +
        `way["highway"~"^(motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|residential|living_street|unclassified)$"](${ovBox});` +
        `node["highway"~"^(motorway_junction|traffic_signals|stop|give_way)$"](${ovBox});` +
        `way["building"](${ovBox});way["building:part"](${ovBox});` +
        `node["amenity"~"^(fuel|charging_station|hospital)$"](${ovBox});` +
        `);(._;>;);out body;`;

      let elements: RawOsmElement[] | null = null;
      try {
        const bb=[cLon-halfLon,cLat-halfLat,cLon+halfLon,cLat+halfLat].map(v=>v.toFixed(6)).join(',');
        const json=await osmWindow(bb);if(Array.isArray(json.elements))elements=json.elements;
      }catch(err){if(err instanceof SourcePause)throw new StreamBudgetError(429,err.message);/* other sources may be unavailable */}
      for (const ep of (elements?[]:OVERPASS_ENDPOINTS.slice(0,1))) {
        try {
          const res = await fetch(ep, {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              Accept: "application/json",
              "User-Agent": "AdvOSM-WatchNav/26 (city-stream)",
            },
            body: `data=${encodeURIComponent(query)}`,
            signal: AbortSignal.timeout(22_000),
            cache: "no-store",
          });
          if (!res.ok) continue;
          const text = new TextDecoder().decode(await readBounded(res, 14*1024*1024));
          if (text.length > 14 * 1024 * 1024) continue;
          const parsed = JSON.parse(text) as { elements?: RawOsmElement[] };
          if (Array.isArray(parsed.elements) && parsed.elements.length > 0) {
            elements = parsed.elements;
            break;
          }
        } catch {
          // try next Overpass mirror
        }
      }
      if (!elements || elements.length === 0) return null;

      const compiled = compileOsmElementsOnDevice(elements, entry.id, entry.name, "OSM main-street window; not every street in the city", { controlsSurveyed: true });
      const packed = encodeCitySectorBytes(compiled, 5);
      const asset: StreamedAsset = {
        bytes: packed,
        sha256: sha256Hex(packed),
        contentType: "application/octet-stream",
        source: "osm-city-viewport",
        liveStream: true,
      };
      putCached(cacheKey, asset);
      return asset;
    } catch(err) {
      if(err instanceof StreamBudgetError)throw err;return null;
    } finally {
      activeCityCompilers--;INFLIGHT.delete(cacheKey);
    }
  })();

  INFLIGHT.set(cacheKey, task);
  return task;
}

// ---------------------------------------------------------------------------
// 3. Mapzen / Tilezen Terrarium 16-bit DEM elevation tile streamer
// ---------------------------------------------------------------------------
export async function streamTerrainTile(z: number, x: number, y: number): Promise<StreamedAsset | null> {
  if (!Number.isInteger(z) || z < 0 || z > 15) return null;
  const max = 1 << z;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= max || y >= max) return null;
  const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "AdvOSM-WatchNav/26 (terrarium-stream)" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    return {
      bytes,
      sha256: sha256Hex(bytes),
      contentType: "image/png",
      source: "terrarium-stream",
      liveStream: true,
    };
  } catch {
    return null;
  }
}
