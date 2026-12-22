/** Stable, world-anchored summit badges for the 2D and 3D watch renderers. */
import { landmarksNear, type Landmark } from './ground3d';
import { cachedRealElevation } from './terrainTiles';

const D2R = Math.PI / 180;
type PeakSource = 'SURVEYED_PEAK' | 'DEM_CREST';
type RawPeak = {
  id: string;
  name: string;
  lat: number;
  lon: number;
  eleM: number;
  distKm: number;
  brg: number;
  source: PeakSource;
  sx: number;
  sy: number;
};

export interface VisibleHorizonPeak {
  rank: 1 | 2 | 3;
  id: string;
  name: string;
  lat: number;
  lon: number;
  eleM: number;
  distKm: number;
  bearingDeg: number;
  cardinal: string;
  source: PeakSource;
  sx: number;
  sy: number;
  /** A confirmed, higher tagged summit waiting to replace this rank. */
  nextSx?: number;
  nextSy?: number;
  nextRank?: 1 | 2 | 3;
  nextName?: string;
}

const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
export function bearingToCardinal(deg: number): string {
  const n = ((deg % 360) + 360) % 360;
  return CARDINALS[Math.round(n / 45) % 8];
}

export function trueBearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const d = (lon2 - lon1) * D2R;
  const y = Math.sin(d) * Math.cos(lat2 * D2R);
  const x = Math.cos(lat1 * D2R) * Math.sin(lat2 * D2R) - Math.sin(lat1 * D2R) * Math.cos(lat2 * D2R) * Math.cos(d);
  return ((Math.atan2(y, x) / D2R) + 360) % 360;
}

export function formatHorizonPeakLabel(p: VisibleHorizonPeak, units: 'imperial' | 'metric'): string {
  const ele = units === 'metric' ? `${Math.round(p.eleM).toLocaleString()} m` : `${Math.round(p.eleM * 3.28084).toLocaleString()} ft`;
  const dist = units === 'metric'
    ? `${p.distKm < 10 ? p.distKm.toFixed(1) : Math.round(p.distKm)} km`
    : `${p.distKm * 0.621371 < 10 ? (p.distKm * 0.621371).toFixed(1) : Math.round(p.distKm * 0.621371)} mi`;
  return `▲${p.rank} · ${p.name} · ${ele} · ${dist} ${p.cardinal}`;
}

/** Stable labels intentionally omit changing distance; exact range remains in the map badge. */
export function formatTop3PeaksSummary(peaks: VisibleHorizonPeak[], units: 'imperial' | 'metric'): string {
  return peaks.slice(0, 3).map((p) => {
    const ele = units === 'metric' ? `${Math.round(p.eleM)}m` : `${Math.round(p.eleM * 3.28084).toLocaleString()}ft`;
    const name = p.name.length > 16 ? p.name.slice(0, 15) + '…' : p.name;
    return `▲${p.rank} ${name} ${ele}${p.rank === 1 ? ` ${p.cardinal}` : ''}`;
  }).join(' · ');
}

interface TrackedPeak extends RawPeak {
  firstSeenMs: number;
  lastSeenMs: number;
  lastProjectedMs: number;
  screenX: number;
  screenY: number;
  rank: 1 | 2 | 3 | null;
  missingSinceMs: number | null;
}
interface CameraSample { lat: number; lon: number; at: number; heading: number | null }
interface PeakTracker {
  peaks: Map<string, TrackedPeak>;
  selected: string[];
  pendingId: string | null;
  pendingSinceMs: number;
  everSelected: boolean;
  lastCamera: CameraSample | null;
  lastHeading: number | null;
  lastHeadingDelta: number;
  lastHeadingChangeAt: number;
}
const makeTracker = (): PeakTracker => ({
  peaks: new Map(), selected: [], pendingId: null, pendingSinceMs: 0, everSelected: false,
  lastCamera: null, lastHeading: null, lastHeadingDelta: 0, lastHeadingChangeAt: 0,
});
const tracker3D = makeTracker();
const tracker2D = makeTracker();

export function resetHorizonTrackingForTest(): void {
  for (const tracker of [tracker3D, tracker2D]) {
    tracker.peaks.clear();
    tracker.selected = [];
    tracker.pendingId = null;
    tracker.pendingSinceMs = 0;
    tracker.everSelected = false;
    tracker.lastCamera = null;
    tracker.lastHeading = null;
    tracker.lastHeadingDelta = 0;
    tracker.lastHeadingChangeAt = 0;
  }
}

const TRACK_RANGE_KM = 83;
const STALE_CANDIDATE_MS = 30_000;
const BASE_RANK_GRACE_MS = 4_000;
const MAX_RANK_GRACE_MS = 14_000;
const RANK_GRACE_MS_PER_MPS = 20;
const PROMOTION_STABLE_MS = 2_000;
const PROMOTION_MARGIN_M = 120;
const SCREEN_EDGE_GRACE_PX = 24;
const angularDelta = (a: number, b: number) => ((a - b + 540) % 360) - 180;

function peakId(l: Landmark): string {
  return `peak:${l.lat.toFixed(5)}:${l.lon.toFixed(5)}:${l.name.trim().toLowerCase()}`;
}

function localDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const cos = Math.max(0.15, Math.cos(((lat1 + lat2) * 0.5) * D2R));
  return Math.hypot((lat2 - lat1) * 111.32, (lon2 - lon1) * 111.32 * cos);
}

function updateCameraSample(tracker: PeakTracker, lat: number, lon: number, now: number, heading: number | null): number {
  const previous = tracker.lastCamera;
  let speedMps = 0;
  if (previous && now > previous.at) {
    const dt = (now - previous.at) / 1000;
    const movedM = localDistanceKm(previous.lat, previous.lon, lat, lon) * 1000;
    // A drag/recenter or route restart is not physical travel. Reset only on a
    // clearly discontinuous reposition; 447 m/s demo travel stays in the valid range.
    if (movedM > 20_000) {
      tracker.peaks.clear();
      tracker.selected = [];
      tracker.pendingId = null;
      tracker.pendingSinceMs = 0;
      tracker.everSelected = false;
    } else if (dt <= 1.5 && movedM <= dt * 900 + 40) {
      speedMps = Math.min(800, movedM / Math.max(0.01, dt));
    }
  }
  if (heading !== null && tracker.lastHeading !== null) {
    const turn = angularDelta(heading, tracker.lastHeading);
    const abs = Math.abs(turn);
    if (abs > 0.35) {
      tracker.lastHeadingDelta = turn;
      tracker.lastHeadingChangeAt = now;
    }
  }
  tracker.lastCamera = { lat, lon, at: now, heading };
  if (heading !== null) tracker.lastHeading = heading;
  return speedMps;
}

function stableVisiblePeaks(
  tracker: PeakTracker,
  observations: RawPeak[],
  lat: number,
  lon: number,
  now: number,
  heading: number | null,
  w: number,
  h: number,
  minY: number,
  project: (lat: number, lon: number) => [number, number, number] | null,
): VisibleHorizonPeak[] {
  const previousHeading = tracker.lastHeading;
  const previousHeadingDelta = tracker.lastHeadingDelta;
  const previousHeadingChangeAt = tracker.lastHeadingChangeAt;
  const cameraSpeedMps = updateCameraSample(tracker, lat, lon, now, heading);
  const rankGraceMs = Math.min(MAX_RANK_GRACE_MS, BASE_RANK_GRACE_MS + cameraSpeedMps * RANK_GRACE_MS_PER_MPS);
  const headingTurn = heading !== null && previousHeading !== null ? angularDelta(heading, previousHeading) : 0;
  const headingJitter = Math.abs(headingTurn) > 0.35 && Math.abs(headingTurn) < 4
    && Math.sign(headingTurn) !== Math.sign(previousHeadingDelta)
    && now - previousHeadingChangeAt < 1_400;

  for (const item of observations) {
    const existing = tracker.peaks.get(item.id);
    if (existing) {
      existing.lastSeenMs = now;
      existing.name = item.name;
      // Duplicate source records (Natural Earth + GNIS) share one id; never let a
      // zero-elevation duplicate erase a real surveyed elevation.
      existing.eleM = Math.max(existing.eleM, item.eleM);
      existing.distKm = item.distKm;
      existing.brg = item.brg;
      existing.source = item.source;
      existing.missingSinceMs = null;
    } else {
      tracker.peaks.set(item.id, {
        ...item,
        firstSeenMs: now,
        lastSeenMs: now,
        lastProjectedMs: now,
        screenX: item.sx,
        screenY: item.sy,
        rank: null,
        missingSinceMs: null,
      });
    }
  }

  const projected = new Map<string, { record: TrackedPeak; point: VisibleHorizonPeak }>();
  for (const [id, record] of tracker.peaks) {
    if (now - record.lastSeenMs > STALE_CANDIDATE_MS) {
      tracker.peaks.delete(id);
      continue;
    }
    const distance = localDistanceKm(lat, lon, record.lat, record.lon);
    record.distKm = distance;
    if (distance > TRACK_RANGE_KM) {
      record.missingSinceMs ??= now;
      continue;
    }
    const point = project(record.lat, record.lon);
    if (!point) {
      record.missingSinceMs ??= now;
      continue;
    }
    const [rawX, rawY, depth] = point;
    if (![rawX, rawY, depth].every(Number.isFinite) || depth < 120
      || rawX < -SCREEN_EDGE_GRACE_PX || rawX > w + SCREEN_EDGE_GRACE_PX
      || rawY < minY - SCREEN_EDGE_GRACE_PX || rawY > h + SCREEN_EDGE_GRACE_PX) {
      record.missingSinceMs ??= now;
      continue;
    }

    const x = Math.max(12, Math.min(w - 12, rawX));
    const y = Math.max(minY, Math.min(h - 18, rawY));
    const dt = Math.max(0, (now - record.lastProjectedMs) / 1000);
    // Time-constant smoothing gives the same behavior at 30/60/120 Hz. At high
    // speed we use a short 120 ms constant so badges follow their real projection
    // without the old per-frame 0.34 factor causing cadence-dependent lurches.
    const tau = headingJitter ? 0.24 : cameraSpeedMps > 90 ? 0.12 : 0.16;
    const alpha = dt >= 1 ? 1 : 1 - Math.exp(-dt / tau);
    record.screenX += (x - record.screenX) * alpha;
    record.screenY += (y - record.screenY) * alpha;
    record.lastProjectedMs = now;
    record.missingSinceMs = null;

    const bearing = trueBearingDeg(lat, lon, record.lat, record.lon);
    projected.set(id, {
      record,
      point: {
        rank: 1,
        id,
        name: record.name,
        lat: record.lat,
        lon: record.lon,
        eleM: record.eleM,
        distKm: distance,
        bearingDeg: bearing,
        cardinal: bearingToCardinal(bearing),
        source: record.source,
        sx: record.screenX,
        sy: record.screenY,
      },
    });
  }

  // Retain rank identity during brief/off-screen projection gaps. The grace grows
  // with actual camera motion (at Mach 1.3 it is ~13 s / 5.8 km), so one missing
  // frame or a viewport edge cannot instantly replace a summit with another.
  tracker.selected = tracker.selected.filter((id) => {
    const record = tracker.peaks.get(id);
    if (!record || now - record.lastSeenMs > STALE_CANDIDATE_MS) return false;
    const distance = localDistanceKm(lat, lon, record.lat, record.lon);
    if (distance > TRACK_RANGE_KM) return false;
    if (projected.has(id)) return true;
    record.missingSinceMs ??= now;
    return now - record.missingSinceMs <= rankGraceMs;
  }).slice(0, 3);

  const best = [...projected.entries()].sort((a, b) =>
    b[1].record.eleM - a[1].record.eleM || a[0].localeCompare(b[0]));

  // Choose one challenger for the complete 2 s confirmation window. A tagged
  // elevation must beat the slot it would occupy by 120 m before any rank moves.
  let challenger: { id: string; rankIndex: number } | null = null;
  if (tracker.selected.length === 0 && !tracker.everSelected) {
    tracker.selected = best.slice(0, 3).map(([id]) => id);
    tracker.everSelected = tracker.selected.length > 0;
  } else if (tracker.selected.length < 3) {
    const selectedRecords = tracker.selected
      .map((id) => tracker.peaks.get(id))
      .filter((value): value is TrackedPeak => Boolean(value));
    for (const [id, entry] of best) {
      if (tracker.selected.includes(id)) continue;
      const merged = [...selectedRecords, entry.record].sort((a, b) => b.eleM - a.eleM || a.id.localeCompare(b.id));
      const rankIndex = merged.findIndex((peak) => peak.id === id);
      if (rankIndex < 3) {
        challenger = { id, rankIndex };
        break;
      }
    }
  } else {
    const selectedSorted = tracker.selected
      .map((id) => tracker.peaks.get(id))
      .filter((value): value is TrackedPeak => Boolean(value))
      .sort((a, b) => b.eleM - a.eleM || a.id.localeCompare(b.id));
    for (const [id, entry] of best) {
      if (tracker.selected.includes(id)) continue;
      const merged = [...selectedSorted, entry.record].sort((a, b) => b.eleM - a.eleM || a.id.localeCompare(b.id));
      const rankIndex = merged.findIndex((peak) => peak.id === id);
      if (rankIndex < 3 && entry.record.eleM >= (selectedSorted[rankIndex]?.eleM ?? -Infinity) + PROMOTION_MARGIN_M) {
        challenger = { id, rankIndex };
        break;
      }
    }
  }

  let pendingEntry: { id: string; rankIndex: number } | null = null;
  if (challenger) {
    if (tracker.pendingId !== challenger.id) {
      tracker.pendingId = challenger.id;
      tracker.pendingSinceMs = now;
    }
    pendingEntry = challenger;
    if (now - tracker.pendingSinceMs >= PROMOTION_STABLE_MS) {
      const incoming = tracker.peaks.get(challenger.id);
      if (incoming) {
        tracker.selected = [...tracker.selected, incoming.id]
          .map((id) => tracker.peaks.get(id))
          .filter((value): value is TrackedPeak => Boolean(value))
          .sort((a, b) => b.eleM - a.eleM || a.id.localeCompare(b.id))
          .slice(0, 3)
          .map((peak) => peak.id);
        tracker.everSelected = true;
      }
      tracker.pendingId = null;
      tracker.pendingSinceMs = 0;
      pendingEntry = null;
    }
  } else {
    tracker.pendingId = null;
    tracker.pendingSinceMs = 0;
  }

  const result = tracker.selected.flatMap((id, index) => {
    const entry = projected.get(id);
    const record = tracker.peaks.get(id);
    if (!entry || !record) return [];
    const rank = (index + 1) as 1 | 2 | 3;
    record.rank = rank;
    entry.point.rank = rank;
    return [entry.point];
  });

  // A real, stable incoming candidate gets a rank-coloured outline arrow from
  // the current peak's screen position. No arrow is drawn from noisy velocity.
  if (pendingEntry) {
    const incoming = projected.get(pendingEntry.id);
    const anchorId = tracker.selected[pendingEntry.rankIndex] ?? tracker.selected.at(-1);
    const anchor = anchorId ? result.find((peak) => peak.id === anchorId) : undefined;
    if (incoming && anchor) {
      anchor.nextSx = incoming.point.sx;
      anchor.nextSy = incoming.point.sy;
      anchor.nextRank = (pendingEntry.rankIndex + 1) as 1 | 2 | 3;
      anchor.nextName = incoming.record.name;
    }
  }
  return result;
}

/** One summit must not occupy two ranks: merge same-name records within ~2 km, keeping the highest elevation. */
function dedupePeakObservations(observations: RawPeak[]): RawPeak[] {
  const byKey = new Map<string, RawPeak>();
  for (const o of observations) {
    const key = `${o.name.trim().toLowerCase()}|${Math.round(o.lat / 0.02)}|${Math.round(o.lon / 0.02)}`;
    const prev = byKey.get(key);
    if (!prev || o.eleM > prev.eleM) byKey.set(key, o);
  }
  return [...byKey.values()];
}

/** Recorded summit elevation wins; otherwise sample the real DEM at the summit. Null = cannot honestly rank. */
function resolvePeakElevation(landmark: Landmark, demSampler: (lat: number, lon: number) => number | null): number | null {
  if (landmark.ele > 0 && Number.isFinite(landmark.ele)) return landmark.ele;
  const dem = demSampler(landmark.lat, landmark.lon);
  return dem !== null && Number.isFinite(dem) && dem > 0 ? dem : null;
}

export function findTop3HorizonPeaks3D(
  camLat: number,
  camLon: number,
  camHeadingDeg: number,
  w: number,
  h: number,
  horizonY: number,
  projectFn: (lat: number, lon: number, upM: number) => [number, number, number] | null,
  demSampler: (lat: number, lon: number) => number | null = cachedRealElevation,
  landmarkFinder: (lat: number, lon: number, radiusKm: number) => Landmark[] = landmarksNear,
  nowMs?: number,
): VisibleHorizonPeak[] {
  const observations: RawPeak[] = [];
  for (const landmark of landmarkFinder(camLat, camLon, 80)) {
    if (landmark.cat !== 'peak') continue;
    const eleM = resolvePeakElevation(landmark, demSampler);
    if (eleM === null) continue;
    const distance = localDistanceKm(camLat, camLon, landmark.lat, landmark.lon);
    if (distance < 0.25 || distance > 82) continue;
    const point = projectFn(landmark.lat, landmark.lon, 0);
    if (!point) continue;
    const [sx, sy, depth] = point;
    if (![sx, sy, depth].every(Number.isFinite) || depth < 120
      || sx < -SCREEN_EDGE_GRACE_PX || sx > w + SCREEN_EDGE_GRACE_PX
      || sy < horizonY - SCREEN_EDGE_GRACE_PX || sy > h + SCREEN_EDGE_GRACE_PX) continue;
    observations.push({
      id: peakId(landmark),
      name: landmark.name,
      lat: landmark.lat,
      lon: landmark.lon,
      eleM,
      distKm: distance,
      brg: trueBearingDeg(camLat, camLon, landmark.lat, landmark.lon),
      source: 'SURVEYED_PEAK',
      sx: Math.max(12, Math.min(w - 12, sx)),
      sy: Math.max(horizonY - 4, Math.min(h - 24, sy)),
    });
  }
  const now = nowMs ?? (typeof performance !== 'undefined' ? performance.now() : Date.now());
  return stableVisiblePeaks(
    tracker3D, dedupePeakObservations(observations), camLat, camLon, now, camHeadingDeg, w, h, Math.max(12, horizonY - 4),
    (lat, lon) => projectFn(lat, lon, 0),
  );
}

export function findTallestHorizon3D(
  camLat: number,
  camLon: number,
  heading: number,
  w: number,
  h: number,
  horizonY: number,
  project: (lat: number, lon: number, up: number) => [number, number, number] | null,
  dem: (lat: number, lon: number) => number | null = cachedRealElevation,
  landmarks: (lat: number, lon: number, radius: number) => Landmark[] = landmarksNear,
): VisibleHorizonPeak | null {
  return findTop3HorizonPeaks3D(camLat, camLon, heading, w, h, horizonY, project, dem, landmarks)[0] ?? null;
}

export function findTop3HorizonPeaks2D(
  south: number,
  west: number,
  north: number,
  east: number,
  centerLat: number,
  centerLon: number,
  w: number,
  h: number,
  project2d: (lat: number, lon: number) => [number, number],
  demSampler: (lat: number, lon: number) => number | null = cachedRealElevation,
  landmarkFinder: (lat: number, lon: number, radiusKm: number) => Landmark[] = landmarksNear,
  nowMs?: number,
): VisibleHorizonPeak[] {
  const cos = Math.max(0.15, Math.cos(centerLat * D2R));
  const span = Math.max(15, Math.hypot((north - south) * 111.32, (east - west) * 111.32 * cos) * 0.65);
  const observations: RawPeak[] = [];
  for (const landmark of landmarkFinder(centerLat, centerLon, Math.min(85, Math.max(45, span)))) {
    if (landmark.cat !== 'peak') continue;
    const eleM = resolvePeakElevation(landmark, demSampler);
    if (eleM === null) continue;
    const distance = localDistanceKm(centerLat, centerLon, landmark.lat, landmark.lon);
    const [sx, sy] = project2d(landmark.lat, landmark.lon);
    const inBox = landmark.lat >= south && landmark.lat <= north && landmark.lon >= west && landmark.lon <= east
      && sx >= -SCREEN_EDGE_GRACE_PX && sx <= w + SCREEN_EDGE_GRACE_PX
      && sy >= -SCREEN_EDGE_GRACE_PX && sy <= h + SCREEN_EDGE_GRACE_PX;
    if (!inBox && distance > span) continue;
    observations.push({
      id: peakId(landmark),
      name: landmark.name,
      lat: landmark.lat,
      lon: landmark.lon,
      eleM,
      distKm: distance,
      brg: trueBearingDeg(centerLat, centerLon, landmark.lat, landmark.lon),
      source: 'SURVEYED_PEAK',
      sx: Math.max(14, Math.min(w - 14, sx)),
      sy: Math.max(14, Math.min(h - 14, sy)),
    });
  }
  const now = nowMs ?? (typeof performance !== 'undefined' ? performance.now() : Date.now());
  return stableVisiblePeaks(
    tracker2D, dedupePeakObservations(observations), centerLat, centerLon, now, null, w, h, 14,
    (lat, lon) => {
      const point = project2d(lat, lon);
      return [point[0], point[1], 1000];
    },
  );
}

export function findTallestHorizon2D(
  south: number,
  west: number,
  north: number,
  east: number,
  centerLat: number,
  centerLon: number,
  w: number,
  h: number,
  project: (lat: number, lon: number) => [number, number],
  dem: (lat: number, lon: number) => number | null = cachedRealElevation,
  landmarks: (lat: number, lon: number, radius: number) => Landmark[] = landmarksNear,
): VisibleHorizonPeak | null {
  return findTop3HorizonPeaks2D(south, west, north, east, centerLat, centerLon, w, h, project, dem, landmarks)[0] ?? null;
}

function rankColor(rank: 1 | 2 | 3, aod: boolean): string {
  return aod ? '#10b981' : rank === 1 ? '#fbbf24' : rank === 2 ? '#34d399' : '#38bdf8';
}

function drawForewarningArrow(ctx: CanvasRenderingContext2D, fromX: number, fromY: number, toX: number, toY: number, color: string): void {
  const dx = toX - fromX;
  const dy = toY - fromY;
  const length = Math.hypot(dx, dy);
  if (length < 10) return;
  const ux = dx / length;
  const uy = dy / length;
  const nx = -uy;
  const ny = ux;
  const tipX = toX;
  const tipY = toY;
  const shaftX = tipX - ux * 7;
  const shaftY = tipY - uy * 7;
  ctx.save();
  ctx.globalAlpha = 0.48;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.25;
  ctx.setLineDash([2, 2]);
  ctx.beginPath();
  ctx.moveTo(fromX, fromY);
  ctx.lineTo(shaftX, shaftY);
  ctx.stroke();
  ctx.setLineDash([]);
  // Outline-only arrowhead: the underlying mapped peak remains visible.
  ctx.beginPath();
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(tipX - ux * 7 + nx * 3.2, tipY - uy * 7 + ny * 3.2);
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(tipX - ux * 7 - nx * 3.2, tipY - uy * 7 - ny * 3.2);
  ctx.stroke();
  ctx.restore();
}

export function drawTop3HorizonBadges(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  peaks: VisibleHorizonPeak[],
  units: 'imperial' | 'metric',
  isDay: boolean,
  aod: boolean,
  baseBadgeY?: number,
): void {
  if (!peaks.length) return;
  void units;
  void baseBadgeY;
  ctx.save();
  for (const peak of peaks.slice(0, 3)) {
    const x = Math.max(10, Math.min(w - 10, peak.sx));
    const y = Math.max(14, Math.min(h - 16, peak.sy));
    const color = rankColor(peak.rank, aod);
    if (peak.nextSx !== undefined && peak.nextSy !== undefined && peak.nextRank) {
      drawForewarningArrow(ctx, x, y, peak.nextSx, peak.nextSy, rankColor(peak.nextRank, aod));
    }
    ctx.save();
    ctx.globalAlpha = 0.92;
    ctx.fillStyle = color;
    ctx.strokeStyle = isDay ? 'rgba(255,255,255,0.95)' : '#090d16';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(x, y - 9);
    ctx.lineTo(x + 5.5, y);
    ctx.lineTo(x - 5.5, y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#0f172a';
    ctx.font = '900 7px -apple-system, BlinkMacSystemFont, "SF Pro Display", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(peak.rank), x, y - 3.1);
    ctx.restore();
  }
  ctx.restore();
}

export function drawTallestHorizonBadge(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  peak: VisibleHorizonPeak,
  units: 'imperial' | 'metric',
  isDay: boolean,
  aod: boolean,
  badgeY?: number,
): void {
  drawTop3HorizonBadges(ctx, w, h, [peak], units, isDay, aod, badgeY);
}
