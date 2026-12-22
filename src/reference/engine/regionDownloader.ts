import { RegionDef } from '../data/regionCatalog';
import { ComputedRoute } from '../types/navigation';
import { findSectorContaining, getAllAdvOsmSectors, hasMappedSectorAt, registerOtaSector } from './advosmSectorEngine';
import { loadOfflineRecord, saveOfflineRecord } from './imgGpxParser';
import {
  compileOsmElementsOnDevice,
  fetchOsmElementsForBbox,
  persistOtaSector,
  removePersistedOtaSector,
  RawOsmElement,
} from './otaMapSync';
import { extractAndPersistSignageFromElements } from './signage';

/**
 * Region download queue. A region is cut into tiles, each tile is fetched from the
 * OpenStreetMap API, compiled on the watch and saved on its own. Tiles already on the
 * watch are skipped, so an interrupted or paused download resumes where it stopped.
 */
export type BBox = [number, number, number, number];

export interface TileTask {
  key: string;
  bbox: BBox;
  state: 'todo' | 'done' | 'skip' | 'fail';
  depth: number;
  bytes: number;
}

export interface DownloadJob {
  id: string;
  name: string;
  regionId: string;
  bbox: BBox;
  tiles: TileTask[];
  status: 'queued' | 'running' | 'paused' | 'done' | 'cancelled';
  createdAt: number;
}

export interface DownloaderState {
  jobs: DownloadJob[];
  activeId: string | null;
  message: string;
  lastTileMs: number;
}

const TILE_DEG = 0.08;
const MAX_DEPTH = 3;
const JOBS_KEY = 'download_jobs_v1';
const BYTES_PER_TILE_ESTIMATE = 0.45 * 1024 * 1024;
const SECONDS_PER_TILE_ESTIMATE = 2.6;

export function splitBBox(bbox: BBox, step = TILE_DEG): TileTask[] {
  const [w, s, e, n] = bbox;
  const tiles: TileTask[] = [];
  for (let x = w; x < e - 1e-9; x += step) {
    for (let y = s; y < n - 1e-9; y += step) {
      const b: BBox = [x, y, Math.min(x + step, e), Math.min(y + step, n)];
      tiles.push({ key: tileKey(b), bbox: b, state: 'todo', depth: 0, bytes: 0 });
    }
  }
  return tiles;
}

function tileKey(b: BBox): string {
  return b.map((v) => v.toFixed(4)).join('_');
}

export function estimateBBox(bbox: BBox): { tiles: number; minutes: number; mb: number } {
  const tiles = splitBBox(bbox).length;
  return {
    tiles,
    minutes: Math.max(1, Math.round((tiles * SECONDS_PER_TILE_ESTIMATE) / 60)),
    mb: Math.max(1, Math.round((tiles * BYTES_PER_TILE_ESTIMATE) / (1024 * 1024))),
  };
}

export function tileSectorId(regionId: string, key: string): string {
  return `tile-${regionId}-${key}`;
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------
type Listener = (s: DownloaderState) => void;
const listeners = new Set<Listener>();
let st: DownloaderState = { jobs: [], activeId: null, message: 'Ready', lastTileMs: 0 };
let running = false;
let abort: AbortController | null = null;
let onSectors: (() => void) | null = null;

function emit(): void {
  for (const l of listeners) l(st);
}

function setState(next: Partial<DownloaderState>): void {
  st = { ...st, ...next };
  emit();
}

function updateJob(jobId: string, fn: (j: DownloadJob) => DownloadJob): void {
  setState({ jobs: st.jobs.map((j) => (j.id === jobId ? fn(j) : j)) });
}

export function subscribeDownloads(l: Listener): () => void {
  listeners.add(l);
  l(st);
  return () => {
    listeners.delete(l);
  };
}

export function setSectorsChangedHandler(fn: () => void): void {
  onSectors = fn;
}

async function saveJobs(): Promise<void> {
  await saveOfflineRecord(JOBS_KEY, st.jobs);
}

export async function loadDownloadJobs(): Promise<void> {
  const saved = (await loadOfflineRecord<DownloadJob[]>(JOBS_KEY)) || [];
  // A job that was running when the app closed is restored as paused (resume to continue)
  setState({
    jobs: saved.map((j) => (j.status === 'running' ? { ...j, status: 'paused' as const } : j)),
    message: saved.length ? `${saved.length} saved download(s)` : 'Ready',
  });
}

export function enqueueBBox(regionId: string, name: string, bbox: BBox): string {
  const id = `${regionId}-${Date.now().toString(36)}`;
  const job: DownloadJob = {
    id,
    name,
    regionId,
    bbox,
    tiles: splitBBox(bbox),
    status: 'queued',
    createdAt: Date.now(),
  };
  setState({ jobs: [...st.jobs, job], message: `Queued ${name}` });
  void saveJobs();
  pump();
  return id;
}

export function enqueueRegion(region: RegionDef): string {
  return enqueueBBox(region.id, region.name, region.bbox);
}

/**
 * Queues ONLY the uncovered map tiles GOING FORWARD along an active route
 * from `fromKm` out to `fromKm + lookaheadKm` (never downloading roads behind the user).
 */
export function enqueueForwardRouteCorridor(
  route: ComputedRoute,
  fromKm: number,
  lookaheadKm: number,
  label?: string
): { jobId: string | null; queuedTiles: number } {
  const poly = route.polyline;
  const n = route.pointCount;
  if (n < 2) return { jobId: null, queuedTiles: 0 };
  const maxKm = Math.min(route.totalDistanceKm, fromKm + Math.max(1.5, lookaheadKm));
  const stepDeg = 0.04; // ~4.4 km forward tiles — crisp street+building coverage without bloat
  const tileMap = new Map<string, TileTask>();

  const sampleStepKm = 1.4;
  for (let d = fromKm; d <= maxKm + 0.01; d += sampleStepKm) {
    const km = Math.min(maxKm, d);
    let i = 0;
    while (i < n - 2 && poly[(i + 1) * 4 + 3] < km) i++;
    const a = poly[i * 4 + 3];
    const b = poly[(i + 1) * 4 + 3];
    const t = b > a ? Math.max(0, Math.min(1, (km - a) / (b - a))) : 0;
    const lat = poly[i * 4] + (poly[(i + 1) * 4] - poly[i * 4]) * t;
    const lon = poly[i * 4 + 1] + (poly[(i + 1) * 4 + 1] - poly[i * 4 + 1]) * t;

    // Bundled city chunks are lazy: consult the index first so an un-fetched bundled city is never re-downloaded OTA.
    if (hasMappedSectorAt(lat, lon) || findSectorContaining(lat, lon, 0.004)) continue; // already covered offline!

    const cos = Math.max(0.3, Math.cos((lat * Math.PI) / 180));
    const lonStep = stepDeg / cos;
    const gx = Math.floor(lon / lonStep);
    const gy = Math.floor(lat / stepDeg);
    const box: BBox = [
      Number((gx * lonStep).toFixed(4)),
      Number((gy * stepDeg).toFixed(4)),
      Number(((gx + 1) * lonStep).toFixed(4)),
      Number(((gy + 1) * stepDeg).toFixed(4)),
    ];
    const key = tileKey(box);
    if (!tileMap.has(key)) {
      tileMap.set(key, { key, bbox: box, state: 'todo', depth: 0, bytes: 0 });
    }
    if (tileMap.size >= 24) break; // bound single watch corridor batch
  }

  const tiles = Array.from(tileMap.values());
  if (tiles.length === 0) return { jobId: null, queuedTiles: 0 };

  const regionId = `fwd-${Date.now().toString(36)}`;
  const name = label || `Forward: ${route.destLabel || 'Route'}`;
  const job: DownloadJob = {
    id: regionId,
    name,
    regionId,
    bbox: tiles[0].bbox,
    tiles,
    status: 'queued',
    createdAt: Date.now(),
  };
  setState({ jobs: [...st.jobs, job], message: `Queued ${tiles.length} forward tile(s)` });
  void saveJobs();
  pump();
  return { jobId: regionId, queuedTiles: tiles.length };
}

export function pauseDownloads(): void {
  const active = st.jobs.find((j) => j.status === 'running');
  if (!active) return;
  updateJob(active.id, (j) => ({ ...j, status: 'paused' }));
  abort?.abort();
  setState({ message: 'Paused — tiles already saved are kept' });
  void saveJobs();
}

export function resumeDownloads(jobId?: string): void {
  const target = st.jobs.find((j) => (jobId ? j.id === jobId : j.status === 'paused'));
  if (!target) return;
  updateJob(target.id, (j) => ({ ...j, status: 'queued' }));
  setState({ message: `Resuming ${target.name}` });
  pump();
}

export function cancelJob(jobId: string): void {
  if (st.activeId === jobId) abort?.abort();
  updateJob(jobId, (j) => ({ ...j, status: 'cancelled' }));
  void saveJobs();
}

export async function deleteJob(jobId: string): Promise<void> {
  const job = st.jobs.find((j) => j.id === jobId);
  if (!job) return;
  if (st.activeId === jobId) abort?.abort();
  for (const t of job.tiles) {
    if (t.state === 'done') await removePersistedOtaSector(tileSectorId(job.regionId, t.key));
  }
  setState({ jobs: st.jobs.filter((j) => j.id !== jobId), message: `Removed ${job.name}` });
  await saveJobs();
  onSectors?.();
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------
function pump(): void {
  if (running) return;
  const next = st.jobs.find((j) => j.status === 'queued');
  if (!next) return;
  running = true;
  void runJob(next.id).finally(() => {
    running = false;
    pump();
  });
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = window.setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        window.clearTimeout(t);
        reject(new DOMException('aborted', 'AbortError'));
      },
      { once: true }
    );
  });
}

async function fetchTile(
  bbox: BBox,
  signal: AbortSignal
): Promise<{ tooBig: boolean; elements: RawOsmElement[]; bytes: number }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchOsmElementsForBbox(bbox, signal, attempt > 0);
      if (res.tooBig) return { tooBig: true, elements: [], bytes: 0 };
      return { tooBig: false, elements: res.elements, bytes: res.bytes };
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
      if (attempt === 0) await sleep(2500, signal);
    }
  }
  throw new Error('OSM & Overpass busy — retry shortly');
}

function splitTile(jobId: string, task: TileTask): void {
  const [w, s, e, n] = task.bbox;
  const mw = (w + e) / 2;
  const ms = (s + n) / 2;
  const kids: BBox[] = [
    [w, s, mw, ms],
    [mw, s, e, ms],
    [w, ms, mw, n],
    [mw, ms, e, n],
  ];
  updateJob(jobId, (j) => ({
    ...j,
    tiles: [
      ...j.tiles.filter((t) => t.key !== task.key),
      ...kids.map((b) => ({ key: tileKey(b), bbox: b, state: 'todo' as const, depth: task.depth + 1, bytes: 0 })),
    ],
  }));
}

function setTile(jobId: string, key: string, state: TileTask['state'], bytes = 0): void {
  updateJob(jobId, (j) => ({
    ...j,
    tiles: j.tiles.map((t) => (t.key === key ? { ...t, state, bytes } : t)),
  }));
}

async function runJob(jobId: string): Promise<void> {
  updateJob(jobId, (j) => ({ ...j, status: 'running' }));
  setState({ activeId: jobId });
  const ctl = new AbortController();
  abort = ctl;
  let processed = 0;

  for (;;) {
    const job = st.jobs.find((j) => j.id === jobId);
    if (!job || job.status !== 'running') break;
    const task = job.tiles.find((t) => t.state === 'todo');
    if (!task) {
      updateJob(jobId, (j) => ({ ...j, status: 'done' }));
      setState({ message: `${job.name}: complete` });
      break;
    }
    const sid = tileSectorId(job.regionId, task.key);
    if (getAllAdvOsmSectors().some((s) => s.id === sid)) {
      setTile(jobId, task.key, 'done');
      continue;
    }

    const t0 = performance.now();
    try {
      const res = await fetchTile(task.bbox, ctl.signal);
      if (res.tooBig) {
        if (task.depth >= MAX_DEPTH) setTile(jobId, task.key, 'fail');
        else splitTile(jobId, task);
        continue;
      }
      if (res.elements.length === 0) {
        setTile(jobId, task.key, 'skip');
      } else {
        try {
          const enc = compileOsmElementsOnDevice(res.elements, sid, `${job.name} · tile`, 'OSM tile');
          registerOtaSector(enc);
          await persistOtaSector(enc);
          void extractAndPersistSignageFromElements(res.elements);
          setTile(jobId, task.key, 'done', res.bytes);
          onSectors?.();
        } catch {
          // Tile contained only water/boundaries etc. with no routable coordinates
          setTile(jobId, task.key, 'skip');
        }
      }
    } catch (err) {
      if (ctl.signal.aborted) break;
      setTile(jobId, task.key, 'fail');
      setState({ message: err instanceof Error ? err.message : 'Tile failed' });
    }
    setState({ lastTileMs: Math.round(performance.now() - t0) });
    processed++;
    if (processed % 4 === 0) await saveJobs();
    try {
      await sleep(350, ctl.signal); // polite pacing for the OSM API
    } catch {
      break;
    }
  }

  abort = null;
  setState({ activeId: null });
  await saveJobs();
}
