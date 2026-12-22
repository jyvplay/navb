import { loadOfflineRecord, saveOfflineRecord } from './imgGpxParser';

/**
 * Real terrain: SRTM .HGT tiles (USGS / NASA public domain).
 * File names encode the SW corner, e.g. N39W105.hgt covers lat 39–40, lon -105 to -104.
 * Samples are big-endian signed 16-bit metres; -32768 marks voids.
 * Supports 1-arc-second (3601²) and 3-arc-second (1201²) tiles.
 */
const NODATA = -32768;
const NAME_RE = /([NS])(\d{2})([EW])(\d{3})/i;
const DEM_DB_KEY = 'dem_tiles_v1';

interface DemTile {
  name: string;
  lat0: number;
  lon0: number;
  n: number;
  data: Int16Array;
}

const tiles: DemTile[] = [];

export function parseHgtName(name: string): { lat0: number; lon0: number } | null {
  const m = NAME_RE.exec(name);
  if (!m) return null;
  const lat0 = (m[1].toUpperCase() === 'S' ? -1 : 1) * Number(m[2]);
  const lon0 = (m[3].toUpperCase() === 'W' ? -1 : 1) * Number(m[4]);
  return { lat0, lon0 };
}

export function addHgtTile(name: string, buf: ArrayBuffer): { ok: boolean; message: string } {
  const pos = parseHgtName(name);
  if (!pos) return { ok: false, message: 'Name must look like N39W105.hgt' };
  const n = Math.round(Math.sqrt(buf.byteLength / 2));
  if (n * n * 2 !== buf.byteLength || (n !== 1201 && n !== 3601)) {
    return { ok: false, message: 'Not an SRTM .hgt tile (1201² or 3601² samples)' };
  }
  const dv = new DataView(buf);
  const data = new Int16Array(n * n);
  for (let i = 0; i < n * n; i++) data[i] = dv.getInt16(i * 2, false);
  const tile: DemTile = { name, lat0: pos.lat0, lon0: pos.lon0, n, data };
  const idx = tiles.findIndex((t) => t.lat0 === pos.lat0 && t.lon0 === pos.lon0);
  if (idx >= 0) tiles[idx] = tile;
  else tiles.push(tile);
  return { ok: true, message: `${name} loaded (${n}×${n} samples)` };
}

/** Bilinear elevation in metres from loaded DEM tiles, or null when no tile covers the point. */
export function demElevation(lat: number, lon: number): number | null {
  if (tiles.length === 0) return null;
  for (const t of tiles) {
    if (lat < t.lat0 || lat > t.lat0 + 1 || lon < t.lon0 || lon > t.lon0 + 1) continue;
    const span = t.n - 1;
    const row = (t.lat0 + 1 - lat) * span;
    const col = (lon - t.lon0) * span;
    const r0 = Math.floor(row);
    const c0 = Math.floor(col);
    const r1 = Math.min(span, r0 + 1);
    const c1 = Math.min(span, c0 + 1);
    const fr = row - r0;
    const fc = col - c0;
    const v00 = t.data[r0 * t.n + c0];
    const v01 = t.data[r0 * t.n + c1];
    const v10 = t.data[r1 * t.n + c0];
    const v11 = t.data[r1 * t.n + c1];
    if (v00 === NODATA || v01 === NODATA || v10 === NODATA || v11 === NODATA) return null;
    return (v00 * (1 - fc) + v01 * fc) * (1 - fr) + (v10 * (1 - fc) + v11 * fc) * fr;
  }
  return null;
}

export function demStats(): { tiles: number; bytes: number; names: string[] } {
  let bytes = 0;
  for (const t of tiles) bytes += t.data.byteLength;
  return { tiles: tiles.length, bytes, names: tiles.map((t) => t.name) };
}

export function clearDem(): void {
  tiles.length = 0;
}

/** Persist raw .hgt bytes to IndexedDB so terrain survives watch restarts. */
export async function persistDemFile(name: string, buf: ArrayBuffer): Promise<void> {
  const saved = (await loadOfflineRecord<Array<{ name: string; buf: ArrayBuffer }>>(DEM_DB_KEY)) || [];
  const next = [{ name, buf }, ...saved.filter((s) => s.name !== name)].slice(0, 6);
  await saveOfflineRecord(DEM_DB_KEY, next);
}

export async function restoreDemFiles(): Promise<number> {
  const saved = (await loadOfflineRecord<Array<{ name: string; buf: ArrayBuffer }>>(DEM_DB_KEY)) || [];
  let ok = 0;
  for (const s of saved) if (addHgtTile(s.name, s.buf).ok) ok++;
  return ok;
}
