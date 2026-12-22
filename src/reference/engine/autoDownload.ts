/**
 * Auto-download of offline imagery + road map tiles (session 9).
 * Sources are public-domain USGS The National Map services only: USGSImageryOnly (satellite/NAIP) and
 * USGSTopo (road map with names). Esri imagery is never stored (license); OpenStreetMap raster tiles are
 * never bulk-fetched (tile usage policy). Tiles go to Cache Storage `watchnav-auto-tiles-v1`, keyed by the
 * exact tile URL, so the renderer's own fetch (and the service worker) finds them with no network.
 * Coverage is US-only and bounded by a user byte budget; not every zoom along a long route fits.
 */
import { tileUrl, type ImagerySource } from './imageryCache';
import { isAppOffline } from './offlineMode';

export const AUTO_TILE_CACHE = 'watchnav-auto-tiles-v1';
export const AUTO_DOWNLOAD_EVENT = 'watchnav-autodl';
export type AutoDownloadMode = 'off' | 'wifi' | 'always';
export interface AutoDownloadSettings { mode: AutoDownloadMode; budgetMB: number }
export interface AutoDownloadStatus {
  running: boolean; phase: string; planned: number; done: number; fetched: number; failed: number;
  storedTiles: number; storedBytes: number; lastRunAt: string | null; lastResult: string; network: string;
}
const KEY = 'watchnav.autodl.v1';
const SOURCES: ImagerySource[] = ['USGS_IMAGERY', 'USGS_TOPO'];
let settings: AutoDownloadSettings = { mode: 'wifi', budgetMB: 60 };
let status: AutoDownloadStatus = { running: false, phase: 'idle', planned: 0, done: 0, fetched: 0, failed: 0, storedTiles: 0, storedBytes: 0, lastRunAt: null, lastResult: 'Not run yet', network: '' };
let routePts: number[] = [], routeKey = '', here: [number, number] | null = null, lastHere: [number, number] | null = null;
let timer: ReturnType<typeof setTimeout> | null = null, abort: AbortController | null = null, loaded = false;

function emit(): void { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(AUTO_DOWNLOAD_EVENT, { detail: { ...status } })); }
function load(): void {
  if (loaded || typeof localStorage === 'undefined') return; loaded = true;
  try { const v = JSON.parse(localStorage.getItem(KEY) || 'null'); if (v && ['off', 'wifi', 'always'].includes(v.mode) && Number.isFinite(v.budgetMB)) settings = { mode: v.mode, budgetMB: Math.max(10, Math.min(2000, v.budgetMB)) }; } catch { /* defaults */ }
}
export function getAutoDownloadSettings(): AutoDownloadSettings { load(); return { ...settings }; }
export function getAutoDownloadStatus(): AutoDownloadStatus { return { ...status }; }
export function setAutoDownloadSettings(next: Partial<AutoDownloadSettings>): void {
  load(); settings = { ...settings, ...next };
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* session only */ }
  if (settings.mode === 'off') abort?.abort(); else schedule('settings', 1500);
  emit();
}

/** Whether policy + network allow a run now. Safari/watchOS expose no Wi-Fi/cellular type: stated honestly. */
export function networkAllowsAutoDownload(): { ok: boolean; reason: string } {
  load();
  if (settings.mode === 'off') return { ok: false, reason: 'Auto-download is off' };
  if (isAppOffline()) return { ok: false, reason: 'Offline (or offline mode on)' };
  const c = (typeof navigator !== 'undefined' ? (navigator as Navigator & { connection?: { type?: string; saveData?: boolean } }).connection : undefined);
  if (c?.saveData) return { ok: false, reason: 'Data Saver is on' };
  if (settings.mode === 'wifi') {
    if (c?.type) return c.type === 'wifi' || c.type === 'ethernet' ? { ok: true, reason: `Network: ${c.type}` } : { ok: false, reason: `Network: ${c.type} — waiting for Wi-Fi` };
    return { ok: true, reason: 'This browser does not report Wi-Fi vs cellular (Safari/watchOS); treated as Wi-Fi' };
  }
  return { ok: true, reason: 'Always (any network)' };
}

/** Route corridor input: sample the polyline (stride 4: lat, lon, ele, km) every ~1.5 km. */
export function setAutoDownloadRoute(route: { polyline: Float32Array; pointCount: number } | null): void {
  if (!route || route.pointCount < 2) { routePts = []; routeKey = ''; return; }
  const p = route.polyline, n = route.pointCount, key = `${n}:${p[0].toFixed(4)},${p[1].toFixed(4)}:${p[(n - 1) * 4].toFixed(4)},${p[(n - 1) * 4 + 1].toFixed(4)}`;
  if (key === routeKey) return;
  routeKey = key; routePts = [];
  let last = -Infinity;
  for (let i = 0; i < n; i++) { const km = p[i * 4 + 3]; if (km - last >= 1.5 || i === n - 1) { routePts.push(p[i * 4], p[i * 4 + 1]); last = km; } }
  schedule('route', 4000);
}
export function setAutoDownloadPosition(lat: number, lon: number): void {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
  here = [lat, lon];
  if (!lastHere || Math.hypot(lat - lastHere[0], (lon - lastHere[1]) * Math.cos(lat * Math.PI / 180)) * 111.32 > 4) schedule('position', 6000);
}
function schedule(reason: string, delay: number): void {
  if (typeof window === 'undefined') return;
  load();
  if (settings.mode === 'off') return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; void runAutoDownload(reason); }, delay);
}

function tileOf(lat: number, lon: number, z: number): [number, number] {
  const n = 2 ** z, s = Math.sin(Math.max(-85, Math.min(85, lat)) * Math.PI / 180);
  return [Math.floor(((lon + 180) / 360) * n), Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n)];
}
const inUs = (lat: number, lon: number) => (lat >= 24 && lat <= 50 && lon >= -125 && lon <= -66) || (lat >= 51 && lat <= 72 && lon >= -170 && lon <= -129) || (lat >= 18.5 && lat <= 22.5 && lon >= -161 && lon <= -154);

/** Tile plan in priority order: around the user, then the corridor from coarse to fine (budget decides how far it gets). */
export function planAutoDownload(budgetMB: number, routeLatLon: number[], position: [number, number] | null): string[] {
  const out: string[] = [], seen = new Set<string>();
  const add = (lat: number, lon: number, z: number, ring: number) => {
    if (!inUs(lat, lon)) return;
    const [x, y] = tileOf(lat, lon, z);
    for (let dx = -ring; dx <= ring; dx++) for (let dy = -ring; dy <= ring; dy++) for (const s of SOURCES) {
      const u = tileUrl(s, z, x + dx, y + dy); if (!seen.has(u)) { seen.add(u); out.push(u); }
    }
  };
  if (position) { add(position[0], position[1], 13, 1); add(position[0], position[1], 14, 2); add(position[0], position[1], 15, 2); add(position[0], position[1], 16, 2); }
  const corridor: Array<[number, number]> = [[11, 1], [13, 0], [14, 0]];
  if (budgetMB >= 120) corridor.push([15, 0]);
  if (budgetMB >= 250) corridor.push([16, 0]);
  for (const [z, ring] of corridor) for (let i = 0; i + 1 < routeLatLon.length; i += 2) add(routeLatLon[i], routeLatLon[i + 1], z, ring);
  return out;
}

export async function refreshAutoDownloadStats(): Promise<AutoDownloadStatus> {
  if (typeof caches === 'undefined') return getAutoDownloadStatus();
  try {
    const c = await caches.open(AUTO_TILE_CACHE); let bytes = 0; const keys = await c.keys();
    for (const k of keys) { const r = await c.match(k); bytes += Number(r?.headers.get('X-WatchNav-Bytes') || 0); }
    status = { ...status, storedTiles: keys.length, storedBytes: bytes };
  } catch { /* unavailable */ }
  emit(); return getAutoDownloadStatus();
}

export async function runAutoDownload(reason: string, force = false): Promise<AutoDownloadStatus> {
  load();
  const gate = networkAllowsAutoDownload();
  status = { ...status, network: gate.reason };
  if ((!gate.ok && !(force && !isAppOffline())) || status.running || typeof caches === 'undefined') { emit(); return getAutoDownloadStatus(); }
  const run = new AbortController(); abort = run;
  const cache = await caches.open(AUTO_TILE_CACHE);
  await refreshAutoDownloadStats();
  const budget = settings.budgetMB * 1048576;
  const est = await navigator.storage?.estimate?.().catch(() => undefined);
  const room = est?.quota ? Math.max(0, est.quota * 0.8 - (est.usage || 0)) : Infinity;
  const plan = planAutoDownload(settings.budgetMB, routePts, here);
  status = { ...status, running: true, phase: `${reason}: checking ${plan.length} tiles`, planned: plan.length, done: 0, fetched: 0, failed: 0 };
  emit();
  let bytes = status.storedBytes, i = 0, stop = '';
  const worker = async () => {
    while (i < plan.length && !run.signal.aborted && !stop) {
      const url = plan[i++];
      try {
        if (await cache.match(url)) { status.done++; continue; }
        if (bytes >= budget) { stop = 'budget reached'; break; }
        if (bytes >= room) { stop = 'device storage limit'; break; }
        if (isAppOffline()) { stop = 'went offline'; break; }
        const res = await fetch(url, { mode: 'cors', signal: AbortSignal.any([run.signal, AbortSignal.timeout(12_000)]) });
        const type = res.headers.get('content-type') || '';
        if (!res.ok || !type.startsWith('image/')) { status.failed++; status.done++; continue; }
        const body = await res.arrayBuffer();
        if (body.byteLength < 200 || body.byteLength > 600_000) { status.failed++; status.done++; continue; }
        await cache.put(url, new Response(body, { headers: { 'Content-Type': type, 'Content-Length': String(body.byteLength), 'X-WatchNav-Bytes': String(body.byteLength), 'X-WatchNav-Fetched-At': new Date().toISOString() } }));
        bytes += body.byteLength; status.fetched++; status.done++;
        if (status.done % 12 === 0) { status = { ...status, phase: `${reason}: ${status.done}/${plan.length}`, storedBytes: bytes }; emit(); }
      } catch { if (run.signal.aborted) break; status.failed++; status.done++; }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  if (here) lastHere = here;
  status = { ...status, running: false, phase: 'idle', storedBytes: bytes, lastRunAt: new Date().toISOString(),
    lastResult: run.signal.aborted ? 'Stopped' : `${status.fetched} new tiles, ${status.failed} failed${stop ? ` · ${stop}` : ''}` };
  abort = null;
  await refreshAutoDownloadStats();
  return getAutoDownloadStatus();
}
export function stopAutoDownload(): void { abort?.abort(); }
export async function clearAutoDownloads(): Promise<void> {
  abort?.abort();
  if (typeof caches !== 'undefined') await caches.delete(AUTO_TILE_CACHE);
  status = { ...status, storedTiles: 0, storedBytes: 0, lastResult: 'Cleared' };
  emit();
}
