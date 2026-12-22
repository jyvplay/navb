/** Application cache targets, NOT reserved RAM or a watchOS process entitlement.
 * WebKit does not expose watch memory or Jetsam headroom; performance.memory (where
 * implemented) describes JS heap only, excluding native canvases/GPU allocations.
 * Larger profiles retain decoded assets/geometry instead of repeatedly fetching/decoding.
 * Explicit selection is respected at any viewport size; hardware is never inferred from CSS width.
 */
export type MemoryTier = 'low' | 'mid' | 'high';
export type MemoryBudgetProfile = 'S6_24M' | 'ULTRA_128M' | 'ULTRA_512M';

const PROFILE_KEY = 'watchnav.memory-profile.v1';

let activeProfile: MemoryBudgetProfile = 'ULTRA_128M';
let cachedTier: MemoryTier | null = null;
let cachedForLowRam: boolean | null = null;
let cachedAt = 0;

export function readMemoryBudgetProfile(compact = false): MemoryBudgetProfile {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(PROFILE_KEY) : null;
    if (raw === 'S6_24M' || raw === 'ULTRA_128M' || raw === 'ULTRA_512M') {
      activeProfile = raw;
      return raw;
    }
  } catch { /* ignore */ }
  activeProfile = compact ? 'S6_24M' : 'ULTRA_128M';
  cachedTier = null;
  return activeProfile;
}

export function setMemoryBudgetProfile(profile: MemoryBudgetProfile): void {
  activeProfile = profile;
  cachedTier = null;
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('watchnav-memory-profile', { detail: profile }));
  try { localStorage.setItem(PROFILE_KEY, profile); } catch { /* ignore */ }
}

export function getMemoryBudgetProfile(lowRam = false): MemoryBudgetProfile {
  if (lowRam) return 'S6_24M';
  return activeProfile;
}

export function getMemoryBudgetBytes(lowRam: boolean): number {
  const p = getMemoryBudgetProfile(lowRam);
  if (p === 'S6_24M') return 24 * 1024 * 1024;
  if (p === 'ULTRA_512M') return 512 * 1024 * 1024;
  return 128 * 1024 * 1024;
}

function deviceMemoryGB(): number | null {
  try {
    const v = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  } catch { return null; }
}

function heapHeadroom(): number | null {
  try {
    const m = (performance as unknown as { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
    if (!m || !Number.isFinite(m.usedJSHeapSize) || !Number.isFinite(m.jsHeapSizeLimit) || m.jsHeapSizeLimit <= 0) return null;
    return 1 - m.usedJSHeapSize / m.jsHeapSizeLimit;
  } catch { return null; }
}

export function getMemoryTier(lowRam: boolean): MemoryTier {
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (cachedTier && cachedForLowRam === lowRam && now - cachedAt < 10_000) return cachedTier;
  if (getMemoryBudgetProfile(lowRam) === 'S6_24M') return 'low';
  const dm = deviceMemoryGB();
  const head = heapHeadroom();
  let tier: MemoryTier;
  if (!lowRam && (dm == null || dm >= 3) && (head == null || head > 0.45)) tier = 'high';
  else if (!lowRam || (head != null && head > 0.6) || (dm != null && dm >= 2)) tier = 'mid';
  else tier = 'low';
  if (lowRam && tier === 'high') tier = 'mid';
  // Automatic heap-pressure protection: step down before OOM/Jetsam.
  if (head != null && head < 0.25) tier = lowRam ? 'low' : 'mid';
  else if (head != null && head < 0.4 && tier === 'high') tier = 'mid';
  cachedTier = tier; cachedForLowRam = lowRam; cachedAt = now;
  return tier;
}

export function resetMemoryTierForTest(): void { cachedTier = null; cachedForLowRam = null; cachedAt = 0; }

function isMax512(lowRam: boolean): boolean {
  return !lowRam && getMemoryBudgetProfile(lowRam) === 'ULTRA_512M' && getMemoryTier(false) === 'high';
}

export function imageryTotalCap(lowRam: boolean): number {
  const t = getMemoryTier(lowRam);
  if (isMax512(lowRam)) return 320; // ≈80 MiB RGBA at 256px; target, not a whole-process guarantee
  // Four LOD levels require 4×4×4 = 64 slots (3×3×4 = 36 on Series 6); keep cap strictly above
  // one full 4-level pyramid so L0–L3 never evict each other's in-flight tiles.
  if (t === 'high') return 120;
  if (t === 'mid') return lowRam ? 44 : 96;
  return lowRam ? 40 : 72;
}

export function warmBlobByteCap(lowRam: boolean): number {
  const t = getMemoryTier(lowRam);
  // Compressed tile blobs (~20 KB each): 96 MB in 512M profile holds ~4,800 instant-decode tiles with ZERO extra radio wakeups!
  if (isMax512(lowRam)) return 96 * 1024 * 1024;
  if (t === 'high') return 8 * 1024 * 1024; // default compressed cache; protect headroom for GPU/Canvas
  if (t === 'mid') return lowRam ? 2 * 1024 * 1024 : 8 * 1024 * 1024;
  return lowRam ? 1.5 * 1024 * 1024 : 4 * 1024 * 1024;
}

export function imagerySourceCap(source: string, lowRam: boolean): number {
  const t = getMemoryTier(lowRam);
  if (isMax512(lowRam)) {
    if (source === 'ESRI_SAT' || source === 'USGS_IMAGERY') return 240;
    if (source === 'WEATHER_RADAR') return 72;
    return 96;
  }
  if (source === 'ESRI_SAT' || source === 'USGS_IMAGERY') return t === 'high' ? 96 : t === 'mid' ? (lowRam ? 38 : 76) : lowRam ? 36 : 64;
  // ≥ 2 × the radar view budget (6 compact / 12 standard) + 3D look-around: current and previous frames both fit.
  // The former 6–12 tile pool was smaller than one view, so visible tiles evicted each other every paint.
  if (source === 'WEATHER_RADAR') return t === 'high' ? 40 : lowRam ? 16 : 30;
  return t === 'high' ? 40 : t === 'mid' ? (lowRam ? 16 : 28) : lowRam ? 14 : 24;
}

export function demDecodedCap(): number {
  if (isMax512(false)) return 96; // ~12 MB decoded DEM (huge multi-state 3D relief warmth)
  const t = getMemoryTier(false);
  return t === 'high' ? 36 : t === 'mid' ? 24 : 12;
}

export function contourTileCap(lowRam: boolean): number {
  if (isMax512(lowRam)) return 128;
  const t = getMemoryTier(lowRam);
  if (t === 'high') return 56;
  if (t === 'mid') return lowRam ? 20 : 40;
  return lowRam ? 14 : 32;
}

export function upscalerByteCap(lowRam: boolean): number {
  if (isMax512(lowRam)) return 24 * 1024 * 1024;
  const t = getMemoryTier(lowRam);
  if (t === 'high') return 5 * 1024 * 1024;
  if (t === 'mid') return lowRam ? 2 * 1024 * 1024 : 3.5 * 1024 * 1024;
  return lowRam ? 1.5 * 1024 * 1024 : 2.5 * 1024 * 1024;
}

export function upscalerQueueCap(lowRam: boolean): number {
  if (isMax512(lowRam)) return 20;
  const t = getMemoryTier(lowRam);
  if (t === 'high') return 12;
  if (t === 'mid') return lowRam ? 6 : 10;
  return lowRam ? 4 : 8;
}

export function lodAtlasSize(lowRam: boolean, level: number): number {
  const t = getMemoryTier(lowRam);
  if (isMax512(lowRam)) return level <= 1 ? 8 : 4;
  if (level <= 1) {
    if (t === 'high') return 4;
    if (t === 'mid') return 4;
    return lowRam ? 3 : 4;
  }
  return t === 'low' && lowRam ? 3 : 4;
}

export function lodWorkLimit(lowRam: boolean, level: number): number {
  const t = getMemoryTier(lowRam);
  const base = level === 3 ? (lowRam ? 4 : 7) : lowRam ? 3 : 5;
  // L0 carries the visible foreground: let exact-tile upgrades land faster so ancestor
  // (blurry) slots are replaced sooner after the camera moves.
  const l0Boost = level === 0 && !lowRam ? 4 : 0;
  if (isMax512(lowRam)) return base + 4 + l0Boost;
  if (t === 'high') return base + 2 + l0Boost;
  if (t === 'mid') return base + 1 + l0Boost;
  return base + l0Boost;
}

export function naEdgeCacheCap(lowRam: boolean): number {
  if (isMax512(lowRam)) return 18000;
  const t = getMemoryTier(lowRam);
  return t === 'high' ? 6000 : t === 'mid' ? 4500 : 2500;
}

export function pixelSampleCacheCap(lowRam: boolean): number {
  if (isMax512(lowRam)) return 384;
  const t = getMemoryTier(lowRam);
  return t === 'high' ? 128 : t === 'mid' ? 96 : 64;
}

export function prefetchTileBudget(lowRam: boolean): number {
  if (isMax512(lowRam)) return 240;
  const t = getMemoryTier(lowRam);
  return t === 'high' ? 96 : t === 'mid' ? (lowRam ? 24 : 40) : lowRam ? 18 : 32;
}

export function roadPackCacheCap(lowRam: boolean): number {
  if (isMax512(lowRam)) return 12;
  const t = getMemoryTier(lowRam);
  if (lowRam) return 2;
  return t === 'high' ? 4 : t === 'mid' ? 3 : 2;
}

export function sceneCacheByteCap(lowRam: boolean): number {
  if (isMax512(lowRam)) return 16 * 1024 * 1024;
  const t = getMemoryTier(lowRam);
  if (lowRam) return 1536 * 1024;
  return t === 'high' ? 4 * 1024 * 1024 : 2 * 1024 * 1024;
}

export function terrainMemTileCap(lowRam: boolean): number {
  if (isMax512(lowRam)) return 112;
  const t = getMemoryTier(lowRam);
  if (lowRam) return 16;
  return t === 'high' ? 48 : 32;
}

export function tigerCountyCacheCap(lowRam: boolean): number {
  if (isMax512(lowRam)) return 8;
  const t = getMemoryTier(lowRam);
  if (lowRam) return 1;
  return t === 'high' ? 3 : 2;
}

export function memoryGovernorStats(lowRam: boolean) {
  return {
    profile: getMemoryBudgetProfile(lowRam),
    budgetBytes: getMemoryBudgetBytes(lowRam),
    tier: getMemoryTier(lowRam),
    imageryTotal: imageryTotalCap(lowRam),
    warmBlobBytes: warmBlobByteCap(lowRam),
    demDecoded: demDecodedCap(),
    contours: contourTileCap(lowRam),
    upscalerBytes: upscalerByteCap(lowRam),
    roadPacks: roadPackCacheCap(lowRam),
    sceneBytes: sceneCacheByteCap(lowRam),
    tigerCounties: tigerCountyCacheCap(lowRam),
  };
}

export function buildingCellCap(lowRam = false): number {
  if (isMax512(lowRam)) return 128;
  return getMemoryTier(lowRam) === 'low' ? 24 : 64;
}
export function buildingSceneByteCap(lowRam = false): number {
  return (isMax512(lowRam) ? 48 : getMemoryTier(lowRam) === 'low' ? 6 : 20) * 1048576;
}
