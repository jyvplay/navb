/**
 * altitudeTrend.ts — moving-window climb/descent trend + last valley/crest excursion for the altimeter readout.
 *
 * Samples (distance travelled, elevation) are appended as the vehicle moves.
 * 1) The window trend is the net elevation change across the last `windowKm` of travel (not time).
 * 2) The extremum tracker maintains the last confirmed local valley (when climbing) or crest (when descending)
 *    using a 10 m reversal hysteresis so GPS/DEM jitter never resets a climb or descent.
 */
export type AltitudeTrend = 'UP' | 'DOWN' | 'FLAT';

export const TREND_WINDOW_KEY = 'watchnav.altitude-trend-window-mi.v1';
export const DEFAULT_TREND_WINDOW_MI = 2;
export const TREND_WINDOW_OPTIONS_MI = [0.5, 1, 2, 5, 10] as const;

const EXTREMUM_HYSTERESIS_M = 10;

export class AltitudeTrendTracker {
  private distKm: number[] = [];
  private eleM: number[] = [];
  private lastLat: number | null = null;
  private lastLon: number | null = null;
  private travelledKm = 0;
  private maxKeepKm = 20;

  // Valley/Crest state machine
  private phase: 'UNKNOWN' | 'CLIMBING' | 'DESCENDING' = 'UNKNOWN';
  private anchorEleM: number | null = null; // valley elevation when climbing, crest elevation when descending
  private extremeEleM: number | null = null; // running peak while climbing, running trough while descending

  reset(): void {
    this.distKm = [];
    this.eleM = [];
    this.lastLat = null;
    this.lastLon = null;
    this.travelledKm = 0;
    this.phase = 'UNKNOWN';
    this.anchorEleM = null;
    this.extremeEleM = null;
  }

  /** Append a fix. Elevation must be a real sample (DEM/GPS); NaN/undefined is ignored. */
  push(lat: number, lon: number, eleM: number): void {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(eleM)) return;
    if (this.lastLat !== null && this.lastLon !== null) {
      const cos = Math.cos((lat * Math.PI) / 180);
      const dKm = Math.hypot((lat - this.lastLat) * 111.32, (lon - this.lastLon) * 111.32 * cos);
      if (dKm > 5) {
        this.reset();
      } else {
        this.travelledKm += dKm;
      }
    }
    this.lastLat = lat;
    this.lastLon = lon;
    this.distKm.push(this.travelledKm);
    this.eleM.push(eleM);
    const cutoff = this.travelledKm - this.maxKeepKm;
    let drop = 0;
    while (drop < this.distKm.length - 1 && this.distKm[drop + 1] < cutoff) drop++;
    if (drop > 0) {
      this.distKm.splice(0, drop);
      this.eleM.splice(0, drop);
    }

    // Update local valley / crest tracker
    if (this.anchorEleM === null || this.extremeEleM === null) {
      this.anchorEleM = eleM;
      this.extremeEleM = eleM;
      this.phase = 'UNKNOWN';
      return;
    }

    if (this.phase === 'UNKNOWN') {
      const delta = eleM - this.anchorEleM;
      if (delta >= EXTREMUM_HYSTERESIS_M) {
        this.phase = 'CLIMBING';
        this.extremeEleM = eleM;
      } else if (delta <= -EXTREMUM_HYSTERESIS_M) {
        this.phase = 'DESCENDING';
        this.extremeEleM = eleM;
      } else {
        // Track slight extremes before confirming direction
        if (Math.abs(delta) > Math.abs(this.extremeEleM - this.anchorEleM)) {
          this.extremeEleM = eleM;
        }
      }
    } else if (this.phase === 'CLIMBING') {
      if (eleM > this.extremeEleM) {
        this.extremeEleM = eleM;
      } else if (this.extremeEleM - eleM >= EXTREMUM_HYSTERESIS_M) {
        // Confirmed crest reversal -> now descending from the peak
        this.anchorEleM = this.extremeEleM;
        this.extremeEleM = eleM;
        this.phase = 'DESCENDING';
      }
    } else if (this.phase === 'DESCENDING') {
      if (eleM < this.extremeEleM) {
        this.extremeEleM = eleM;
      } else if (eleM - this.extremeEleM >= EXTREMUM_HYSTERESIS_M) {
        // Confirmed valley reversal -> now climbing from the trough
        this.anchorEleM = this.extremeEleM;
        this.extremeEleM = eleM;
        this.phase = 'CLIMBING';
      }
    }
  }

  /**
   * Net change (m) over the last `windowKm`, classified trend, and signed ascent/descent since
   * the last confirmed valley (positive) or crest (negative).
   */
  trend(windowKm: number): {
    trend: AltitudeTrend;
    deltaM: number;
    coveredKm: number;
    sinceExtremumM: number;
    extremumKind: 'VALLEY' | 'CREST' | null;
  } {
    const n = this.distKm.length;
    if (n < 2) {
      return { trend: 'FLAT', deltaM: 0, coveredKm: 0, sinceExtremumM: 0, extremumKind: null };
    }
    const end = this.distKm[n - 1];
    const currentEle = this.eleM[n - 1];
    const startTarget = end - windowKm;
    let i = n - 1;
    while (i > 0 && this.distKm[i - 1] >= startTarget) i--;
    const coveredKm = end - this.distKm[i];
    const deltaM = currentEle - this.eleM[i];
    const threshold = Math.max(6, windowKm * 1000 * 0.004);
    const trend: AltitudeTrend = deltaM > threshold ? 'UP' : deltaM < -threshold ? 'DOWN' : 'FLAT';

    const sinceExtremumM = this.anchorEleM !== null ? Math.round(currentEle - this.anchorEleM) : Math.round(deltaM);
    const extremumKind: 'VALLEY' | 'CREST' | null =
      this.phase === 'CLIMBING' ? 'VALLEY'
        : this.phase === 'DESCENDING' ? 'CREST'
          : sinceExtremumM > 0 ? 'VALLEY'
            : sinceExtremumM < 0 ? 'CREST'
              : null;

    return {
      trend,
      deltaM: Math.round(deltaM),
      coveredKm: Math.round(coveredKm * 100) / 100,
      sinceExtremumM,
      extremumKind,
    };
  }
}

export function readTrendWindowMi(): number {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(TREND_WINDOW_KEY) : null;
    const v = raw ? Number(raw) : NaN;
    return (TREND_WINDOW_OPTIONS_MI as readonly number[]).includes(v) ? v : DEFAULT_TREND_WINDOW_MI;
  } catch { return DEFAULT_TREND_WINDOW_MI; }
}

export function writeTrendWindowMi(mi: number): void {
  try { localStorage.setItem(TREND_WINDOW_KEY, String(mi)); } catch { /* storage may be unavailable */ }
}
