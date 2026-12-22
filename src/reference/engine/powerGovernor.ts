import { PowerMode, WatchHardwareProfile } from '../types/navigation';
import { demElevation } from './dem';
import { contourTileCap } from './memoryGovernor';
import { cachedSceneElevation, cachedRealElevation } from './terrainTiles';

export interface CachedTopoTile {
  key: string;
  lastUsed: number;
  contourVertices: Float32Array; // [lat1, lon1, lat2, lon2, isIndex500m, elevationM, ...] stride 6
  byteLength: number;
}

/**
 * Coarse continental approximation for an explicitly labeled estimate ONLY.
 * Never use these values to draw surveyed contours or produce crest alerts.
 */
export function sampleOfflineElevationMeters(lat: number, lon: number): number {
  // Real SRTM terrain when a .hgt tile covers the point; otherwise the built-in approximation
  const dem = demElevation(lat, lon);
  if (dem !== null) return Math.round(dem);
  // Continental macro-profile (Rockies peak around -105.5..-107.8, Appalachians around -78..-82, Sierra/San Gabriel -117.5..-119.5)
  const rockies = 2550 * Math.exp(-Math.pow((lon + 106.2) / 3.6, 2) - Math.pow((lat - 38.8) / 5.5, 2));
  const plateau = 1280 * Math.exp(-Math.pow((lon + 110.8) / 4.8, 2) - Math.pow((lat - 38.0) / 5.2, 2));
  const sierra = 1450 * Math.exp(-Math.pow((lon + 118.2) / 2.2, 2) - Math.pow((lat - 36.2) / 4.0, 2));
  const appalachia = 680 * Math.exp(-Math.pow((lon + 79.2) / 2.8, 2) - Math.pow((lat - 38.5) / 5.8, 2));
  const plainsSlope = lon < -88 && lon > -105 ? ((-lon - 88) / 17) * 950 : 120;

  // Multi-octave local ridge, valley, and drainage gulch harmonics (deterministic spatial hash)
  const f1 = Math.sin(lat * 42.0) * Math.cos(lon * 38.0) * 185;
  const f2 = Math.sin(lat * 135.0 + lon * 95.0) * 95;
  const f3 = Math.cos(lat * 340.0 - lon * 290.0) * 48;

  const total = 45 + plainsSlope * 0.35 + rockies + plateau + sierra + appalachia + f1 + f2 + f3;
  return Math.max(2, Math.round(total));
}

/**
 * Strict LRU spatial pool for contours from real HGT or cached Terrarium DEM.
 * Prevents WebKit Jetsam OOM crashes on Apple Watch Series 6 (1GB total device RAM).
 */
export class LruTopoTilePool {
  private cache = new Map<string, CachedTopoTile>();
  private maxTiles = 16;
  private evictedCount = 0;
  private totalBytes = 0;

  configureMaxTiles(isSeries6LowRam: boolean): void {
    const target = contourTileCap(isSeries6LowRam);
    this.maxTiles = target;
    this.enforceLimit();
  }

  getStats(): { activeTiles: number; maxTiles: number; bytes: number; evicted: number } {
    return {
      activeTiles: this.cache.size,
      maxTiles: this.maxTiles,
      bytes: this.totalBytes,
      evicted: this.evictedCount,
    };
  }

  clearAll(): void {
    this.cache.clear();
    this.totalBytes = 0;
  }

  private enforceLimit(): void {
    while (this.cache.size > this.maxTiles) {
      let oldestKey: string | null = null;
      let oldestTs = Infinity;
      for (const [k, v] of this.cache.entries()) {
        if (v.lastUsed < oldestTs) {
          oldestTs = v.lastUsed;
          oldestKey = k;
        }
      }
      if (!oldestKey) break;
      const removed = this.cache.get(oldestKey);
      if (removed) {
        this.totalBytes = Math.max(0, this.totalBytes - removed.byteLength);
        this.cache.delete(oldestKey);
        this.evictedCount++;
      }
    }
  }

  /**
   * Retrieves contours only in grid cells where all four corners have REAL DEM coverage.
   */
  getOrBuildTile(tileX: number, tileY: number, tileSpanDeg: number, lowDetail: boolean, sceneOnly = false): CachedTopoTile {
    const key = `${tileSpanDeg.toFixed(3)}:${tileX}:${tileY}:${lowDetail ? 'L' : 'H'}:${sceneOnly ? 'scene' : 'map'}`;
    const existing = this.cache.get(key);
    if (existing) {
      existing.lastUsed = performance.now();
      return existing;
    }

    const minLat = tileY * tileSpanDeg;
    const minLon = tileX * tileSpanDeg;
    const gridN = lowDetail ? 12 : 25;
    const step = tileSpanDeg / gridN;

    // Sample scalar elevation grid
    const grid = new Float32Array((gridN + 1) * (gridN + 1));
    let minE = Infinity;
    let maxE = -Infinity;
    for (let r = 0; r <= gridN; r++) {
      const lat = minLat + r * step;
      for (let c = 0; c <= gridN; c++) {
        const lon = minLon + c * step;
        const e = sceneOnly ? cachedSceneElevation(lat, lon) : cachedRealElevation(lat, lon);
        if (e === null) grid[r * (gridN + 1) + c] = NaN;
        else {
          grid[r * (gridN + 1) + c] = e;
          if (e < minE) minE = e;
          if (e > maxE) maxE = e;
        }
      }
    }

    // AdvOSM uses 100m contours at tactical zoom; scale interval automatically at wide continental zoom
    const contourStep = tileSpanDeg >= 2.0 ? 500 : tileSpanDeg >= 0.4 ? 200 : 100;
    const firstLevel = Math.ceil(minE / contourStep) * contourStep;
    const segments: number[] = [];

    for (let level = firstLevel; level <= maxE; level += contourStep) {
      const isIndex = level % (contourStep * 5) === 0 ? 1 : 0;
      for (let r = 0; r < gridN; r++) {
        const lat0 = minLat + r * step;
        const lat1 = lat0 + step;
        for (let c = 0; c < gridN; c++) {
          const lon0 = minLon + c * step;
          const lon1 = lon0 + step;

          const vBL = grid[r * (gridN + 1) + c];
          const vBR = grid[r * (gridN + 1) + (c + 1)];
          const vTR = grid[(r + 1) * (gridN + 1) + (c + 1)];
          const vTL = grid[(r + 1) * (gridN + 1) + c];
          if (![vBL, vBR, vTR, vTL].every(Number.isFinite)) continue;

          let mask = 0;
          if (vBL >= level) mask |= 1;
          if (vBR >= level) mask |= 2;
          if (vTR >= level) mask |= 4;
          if (vTL >= level) mask |= 8;
          if (mask === 0 || mask === 15) continue;

          const interp = (a: number, b: number) =>
            Math.abs(b - a) < 0.001 ? 0.5 : Math.max(0, Math.min(1, (level - a) / (b - a)));

          // Edges: 0=bottom, 1=right, 2=top, 3=left
          const ptEdge = (edgeId: number): [number, number] => {
            switch (edgeId) {
              case 0:
                return [lat0, lon0 + interp(vBL, vBR) * step];
              case 1:
                return [lat0 + interp(vBR, vTR) * step, lon1];
              case 2:
                return [lat1, lon0 + interp(vTL, vTR) * step];
              default:
                return [lat0 + interp(vBL, vTL) * step, lon0];
            }
          };

          const addSeg = (eA: number, eB: number) => {
            const [la1, lo1] = ptEdge(eA);
            const [la2, lo2] = ptEdge(eB);
            segments.push(la1, lo1, la2, lo2, isIndex, level);
          };

          switch (mask) {
            case 1:
            case 14:
              addSeg(3, 0);
              break;
            case 2:
            case 13:
              addSeg(0, 1);
              break;
            case 3:
            case 12:
              addSeg(3, 1);
              break;
            case 4:
            case 11:
              addSeg(1, 2);
              break;
            case 5:
              addSeg(3, 2);
              addSeg(0, 1);
              break;
            case 6:
            case 9:
              addSeg(0, 2);
              break;
            case 7:
            case 8:
              addSeg(3, 2);
              break;
            case 10:
              addSeg(3, 0);
              addSeg(1, 2);
              break;
          }
        }
      }
    }

    const arr = new Float32Array(segments);
    const tile: CachedTopoTile = {
      key,
      lastUsed: performance.now(),
      contourVertices: arr,
      byteLength: arr.byteLength,
    };

    this.cache.set(key, tile);
    this.totalBytes += tile.byteLength;
    this.enforceLimit();
    return tile;
  }
}

export function isAodPowerMode(mode: PowerMode): boolean {
  return mode === 'FORCED_AOD' || mode === 'ULTRATRAC_AOD';
}

export function isUltraTracMode(mode: PowerMode): boolean {
  return mode === 'ULTRATRAC' || mode === 'ULTRATRAC_AOD';
}

/** User-selected paint cap. 60 is the default usable target; 30/15/5/1 trade smoothness for battery. */
export type DisplayFpsCap = 60 | 30 | 15 | 5 | 1;
export const DISPLAY_FPS_CAPS: readonly DisplayFpsCap[] = [60, 30, 15, 5, 1];
export const DEFAULT_DISPLAY_FPS: DisplayFpsCap = 60;
const FPS_STORAGE_KEY = 'watchnav.display-fps.v1';

export function readDisplayFpsCap(): DisplayFpsCap {
  try {
    const v = Number(typeof localStorage !== 'undefined' ? localStorage.getItem(FPS_STORAGE_KEY) : NaN);
    if (v === 60 || v === 30 || v === 15 || v === 5 || v === 1) return v;
  } catch { /* ignore */ }
  return DEFAULT_DISPLAY_FPS;
}
export function writeDisplayFpsCap(cap: DisplayFpsCap): void {
  try { localStorage.setItem(FPS_STORAGE_KEY, String(cap)); } catch { /* ignore */ }
}

export function get3dRefreshHz(mode: PowerMode, _lowRam: boolean, fpsCap: DisplayFpsCap = DEFAULT_DISPLAY_FPS): number {
  if (isAodPowerMode(mode)) return 0.15;
  if (mode === 'ULTRATRAC') return Math.min(1, fpsCap);
  // BALANCED previously capped at 18–30 Hz, which looked choppy. Paint rate is now the
  // user FPS cap (default 60). Scene-cost budgeting in getBudgeted3dRefreshHz still
  // drops the cadence when a frame cannot be finished in time — that is a measurement,
  // not a second hidden cap.
  return fpsCap;
}

/** Highest refresh the measured scene cost and actual display cadence can sustain. */
export function getBudgeted3dRefreshHz(targetHz: number, displayHz: number, renderCostMs: number): number {
  const target = Number.isFinite(targetHz) ? Math.max(0, targetHz) : 0;
  if (target < 1) return target;
  const display = Number.isFinite(displayHz) ? Math.max(1, displayHz) : 60;
  const cost = Number.isFinite(renderCostMs) && renderCostMs > 0 ? renderCostMs : 1;
  const costHz = 1000 / (cost * 1.15);
  // Never exceed the selected power mode or the actual draw budget, even if that means under 24 Hz.
  return Math.min(120, target, display, costHz);
}

export function getWatchBatteryCapacityMwh(hw: WatchHardwareProfile): number {
  if (hw === 'ULTRA_49') return 2100; // Apple Watch Ultra 1 (~2.10 Wh / 542 mAh)
  if (hw === 'S6_44') return 1170;    // Apple Watch Series 6 44mm (~1.17 Wh)
  return 1020;                        // Apple Watch Series 6 40mm (~1.02 Wh)
}

export function getPowerSpecs(
  powerMode: PowerMode,
  hw: WatchHardwareProfile,
  gpsBlackout: boolean,
  batteryPct: number,
  is3dActive = false
): {
  targetRefreshHz: number;
  gpsIntervalSec: number;
  estimatedHoursRemaining: number;
  estimatedPowerMw: number;
} {
  const capMwh = getWatchBatteryCapacityMwh(hw);
  const isUltra = hw === 'ULTRA_49';
  // Realistic hardware power draw estimates (OLED + SiP + GNSS radio) in milliwatts
  let powerMw = isUltra ? 135 : 165;
  let targetRefreshHz = 15;
  let gpsIntervalSec = 1;

  if (powerMode === 'BALANCED') {
    powerMw = isUltra ? 72 : 86;
    targetRefreshHz = 5;
    gpsIntervalSec = 2;
  } else if (powerMode === 'ULTRATRAC') {
    powerMw = isUltra ? 42 : 48;
    targetRefreshHz = 1;
    gpsIntervalSec = 60; // 60s GNSS sleep + wrist IMU dead reckoning
  } else if (powerMode === 'ULTRATRAC_AOD') {
    powerMw = isUltra ? 28 : 32;
    targetRefreshHz = 0.15; // OLED black wireframe + 60s GNSS burst + IMU fill
    gpsIntervalSec = 60;
  } else if (powerMode === 'FORCED_AOD') {
    powerMw = isUltra ? 24 : 28;
    targetRefreshHz = 0.1; // 1 redraw per 10s + 120s GNSS burst
    gpsIntervalSec = 120;
  }

  if (is3dActive && !isAodPowerMode(powerMode)) {
    powerMw *= 1.24;
  }
  if (gpsBlackout) {
    // GNSS radio off saves ~18–26% depending on duty cycle
    powerMw *= isUltraTracMode(powerMode) || powerMode === 'FORCED_AOD' ? 0.88 : 0.76;
    gpsIntervalSec = 0;
  }

  const fullHours = capMwh / Math.max(15, powerMw);

  return {
    targetRefreshHz,
    gpsIntervalSec,
    estimatedPowerMw: Math.round(powerMw),
    estimatedHoursRemaining: Math.max(0.2, Math.round(fullHours * (batteryPct / 100) * 10) / 10),
  };
}

export async function acquireWatchWakeLock(): Promise<{
  active: boolean;
  release: () => Promise<void>;
}> {
  try {
    const nav = navigator as unknown as {
      wakeLock?: {
        request: (type: 'screen') => Promise<{ release: () => Promise<void> }>;
      };
    };
    if (nav.wakeLock) {
      const sentinel = await nav.wakeLock.request('screen');
      return {
        active: true,
        release: () => sentinel.release().catch(() => undefined),
      };
    }
  } catch {
    // WakeLock denied or unsupported in framed context
  }
  return {
    active: false,
    release: async () => undefined,
  };
}
