import { upscalerByteCap, upscalerQueueCap } from './memoryGovernor';

export type UpscaleMode = 'sat' | 'aerial720' | 'topo' | 'map';
interface Entry { image: ImageBitmap; bytes: number }
interface QueuedJob {
  key: string;
  cacheKey: string;
  img: ImageBitmap | HTMLImageElement;
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  mode: UpscaleMode;
  lowRam: boolean;
  onReady: () => void;
  touchedAt: number;
}
const hot = new Map<string, Entry>();
const queued = new Map<string, QueuedJob>();
const sourceIds = new WeakMap<object, number>();
let sourceId = 0, bytes = 0, worker: Worker | null = null, unsupported = false;
let generation = 0, active = false, lastWork = -Infinity;
let watchdog: ReturnType<typeof setTimeout> | undefined, shutdown: ReturnType<typeof setTimeout> | undefined;
let drainScheduled = false;
export const rasterUpscalerStats = { refinedCount: 0, aerialBaseRefinedCount: 0, cachedBitmaps: 0, bytes: 0, byteLimit: 4 * 1024 * 1024, lastMs: 0, timeouts: 0 };

function trim(limit: number) {
  rasterUpscalerStats.byteLimit = limit;
  while (bytes > limit && hot.size) {
    const key = hot.keys().next().value!, entry = hot.get(key)!;
    bytes -= entry.bytes; hot.delete(key); entry.image.close();
  }
  rasterUpscalerStats.bytes = bytes; rasterUpscalerStats.cachedBitmaps = hot.size;
}
function stopWorker() {
  worker?.terminate(); worker = null; active = false; drainScheduled = false;
  clearTimeout(watchdog); clearTimeout(shutdown); queued.clear(); generation++;
}

function scheduleDrain(lowRam: boolean) {
  if (drainScheduled || active || queued.size === 0 || unsupported || typeof document === 'undefined' || document.hidden) return;
  drainScheduled = true;
  const run = () => {
    drainScheduled = false;
    if (active || queued.size === 0 || unsupported || document.hidden) return;
    const minGap = lowRam ? 70 : 6;
    const elapsed = performance.now() - lastWork;
    if (elapsed < minGap) {
      setTimeout(() => scheduleDrain(lowRam), Math.ceil(minGap - elapsed));
      return;
    }
    const nextKey = queued.keys().next().value;
    if (!nextKey) return;
    const job = queued.get(nextKey)!;
    queued.delete(nextKey);
    if (performance.now() - job.touchedAt > (job.mode === 'aerial720' ? 2800 : 900)) { scheduleDrain(lowRam); return; }
    void dispatchJob(job);
  };
  if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: lowRam ? 100 : 40 });
  else setTimeout(run, lowRam ? 16 : 5);
}

async function dispatchJob(job: QueuedJob) {
  const { cacheKey, img, sx, sy, sw, sh, mode, lowRam, onReady } = job;
  const limit = upscalerByteCap(lowRam);
  if (hot.has(cacheKey)) { scheduleDrain(lowRam); return; }
  active = true; lastWork = performance.now(); clearTimeout(shutdown);
  const token = generation;
  const isCurrent = () => token === generation && !document.hidden;
  const release = () => {
    if (token === generation) { active = false; clearTimeout(watchdog); scheduleDrain(lowRam); }
  };
  const fail = () => { if (token === generation) { unsupported = true; stopWorker(); } };
  try {
    const image = await createImageBitmap(img, sx, sy, sw, sh);
    if (!isCurrent()) { image.close(); release(); return; }
    const current = worker ??= new Worker('/raster-refine.worker.js');
    const started = performance.now();
    current.onerror = fail;
    current.onmessage = ({ data }: MessageEvent<ImageBitmap | null>) => {
      if (!isCurrent() || current !== worker) { data?.close(); release(); return; }
      if (data && data.width === sw * 2 && data.height === sh * 2) {
        const size = data.width * data.height * 4;
        const previous = hot.get(cacheKey);
        if (previous) { previous.image.close(); bytes -= previous.bytes; }
        hot.set(cacheKey, { image: data, bytes: size }); bytes += size; trim(limit);
        rasterUpscalerStats.refinedCount++;
        if (mode === 'aerial720') rasterUpscalerStats.aerialBaseRefinedCount++;
        rasterUpscalerStats.lastMs = Math.round((performance.now() - started) * 10) / 10;
        onReady();
      } else data?.close();
      release();
      shutdown = setTimeout(() => { if (current === worker && !active && queued.size === 0) stopWorker(); }, 15000);
    };
    watchdog = setTimeout(() => { if (token === generation) { rasterUpscalerStats.timeouts++; stopWorker(); } }, 4500);
    current.postMessage({ bitmap: image, mode }, [image]);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'InvalidStateError') { release(); return; }
    fail();
  }
}

/** Display resampling only, not new imagery detail. Retains original tiles; never used for terrain/routing. */
export function getRefinedRaster(
  key: string, img: CanvasImageSource, sx: number, sy: number, onReady: () => void,
  opts?: { sw?: number; sh?: number; mode?: UpscaleMode; lowRam?: boolean }
): ImageBitmap | null {
  const lowRam = Boolean(opts?.lowRam), sw = opts?.sw ?? 128, sh = opts?.sh ?? 128;
  const limit = upscalerByteCap(lowRam);
  trim(limit);
  if ((sw !== 128 && sw !== 256) || sw !== sh || (lowRam && sw > 128)) return null;
  if (typeof document === 'undefined' || document.hidden || unsupported || typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap !== 'function') return null;
  if (!(typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap) && !(typeof HTMLImageElement !== 'undefined' && img instanceof HTMLImageElement)) return null;
  const object = img as object;
  let id = sourceIds.get(object);
  if (id === undefined) { id = ++sourceId; sourceIds.set(object, id); }
  const mode: UpscaleMode = opts?.mode ?? 'sat';
  const cacheKey = `${key}:${id}:${sw}:${sx}:${sy}:${mode}`;
  const hit = hot.get(cacheKey);
  if (hit) { hot.delete(cacheKey); hot.set(cacheKey, hit); return hit.image; }
  if ((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData || window.matchMedia?.('(prefers-reduced-data: reduce)').matches) return null;
  const existing = queued.get(cacheKey);
  if (existing) existing.touchedAt = performance.now();
  else {
    const maxQueue = upscalerQueueCap(lowRam);
    if (queued.size >= maxQueue) queued.delete(queued.keys().next().value!);
    queued.set(cacheKey, { key, cacheKey, img, sx, sy, sw, sh, mode, lowRam, onReady, touchedAt: performance.now() });
  }
  scheduleDrain(lowRam);
  return null;
}
/** True once the worker has delivered at least one refined bitmap (512 px atlas slots are gated on this:
 * unrefined 256 px sources in 512 px slots render as a sharp/blurry checkerboard until refinement lands). */
export function rasterRefinementProven(): boolean {
  return !unsupported && rasterUpscalerStats.refinedCount > 0;
}
/** True when the worker path has failed and refinement will not arrive (caller must stay on native slots). */
export function rasterRefinementBroken(): boolean {
  return unsupported;
}
export function clearRefinedRasters() {
  stopWorker();
  for (const entry of hot.values()) entry.image.close();
  hot.clear(); bytes = 0; trim(rasterUpscalerStats.byteLimit);
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (document.hidden) clearRefinedRasters(); });
}
