/** Shared colors for measured reflectivity. Particles require independent local model corroboration. */
import { isRecentWeatherTime, type ActiveWeatherVisual, type RadarProvider } from './weatherRoadModel';
import { MRMS_DBZ, RAINVIEWER_DBZ } from '../data/geo/radarPalettes';

export interface RadarSeverity { level: number; label: string; dbz: string; rate: string; rgb: readonly [number, number, number]; hex: string }
export const RADAR_SEVERITY_SCALE: readonly RadarSeverity[] = [
  { level: 0, label: 'None', dbz: '<15 dBZ', rate: 'no precipitation', rgb: [148, 163, 184], hex: '#94a3b8' },
  { level: 1, label: 'Light', dbz: '15–30 dBZ', rate: '<2.5 mm/h', rgb: [34, 197, 94], hex: '#22c55e' },
  { level: 2, label: 'Moderate', dbz: '30–40 dBZ', rate: '2.5–8 mm/h', rgb: [250, 204, 21], hex: '#facc15' },
  { level: 3, label: 'Heavy', dbz: '40–50 dBZ', rate: '8–16 mm/h', rgb: [249, 115, 22], hex: '#f97316' },
  { level: 4, label: 'Severe', dbz: '50–60 dBZ', rate: '16–50 mm/h', rgb: [220, 38, 38], hex: '#dc2626' },
  { level: 5, label: 'Extreme', dbz: '60+ dBZ', rate: '>50 mm/h', rgb: [192, 38, 211], hex: '#c026d3' },
];

export function severityFromRainRate(mmPerHour: number): number {
  if (!Number.isFinite(mmPerHour) || mmPerHour < 0.1) return 0;
  return mmPerHour < 2.5 ? 1 : mmPerHour < 8 ? 2 : mmPerHour < 16 ? 3 : mmPerHour < 50 ? 4 : 5;
}

/** Exact palette colors only. White or dark backgrounds and unknown RGB are not severe weather. */
export function providerReflectivity(r: number, g: number, b: number, a: number, provider: RadarProvider): number | null {
  if (a < 100) return null;
  return (provider === 'mrms' ? MRMS_DBZ : RAINVIEWER_DBZ).get((r << 16) | (g << 8) | b) ?? null;
}
const severityFromDbz = (v: number) => v < 30 ? 0 : v < 40 ? 2 : v < 50 ? 3 : v < 60 ? 4 : 5;
export function severityFromRadarRgba(r: number, g: number, b: number, a: number): number {
  if (a < 40) return 0;
  // Cached radar tiles are normalized to the renderer palette. Nearest palette colour within a
  // tolerance (not exact equality): resampled/blended pixels differ by a few levels, and exact
  // matching made 3D cells drop in and out from frame to frame.
  let best = 0, bestD = 70 * 70;
  for (let i = 1; i < RADAR_SEVERITY_SCALE.length; i++) {
    const v = RADAR_SEVERITY_SCALE[i].rgb;
    const d = (v[0] - r) * (v[0] - r) + (v[1] - g) * (v[1] - g) + (v[2] - b) * (v[2] - b);
    if (d < bestD) { bestD = d; best = i; }
  }
  if (best) return best;
  // Provider-palette fallback (raw NEXRAD/RainViewer hues sampled before normalization):
  // classify by dominant hue family. Grey clutter and uncoloured pixels stay 0.
  if (r > 240 && g > 240 && b > 240) return 5; // white core
  if (b > r && b > g && g > r) return 1; // light blue
  if (g >= r && g > b) return g > 200 ? 1 : 2; // greens
  if (r > 200 && g > 200 && b < 80) return 2; // yellow
  if (r > 200 && g >= 80 && g < 200 && b < 80) return 3; // orange
  if (r > 150 && g < 80 && b < 80) return 4; // reds
  if (r > 150 && b > 150 && g < 120) return 5; // magenta
  if (r > 120 && b > 120 && g >= 80) return 5; // purple
  return 0;
}

/** Mask trace and isolated echoes in a verified frame; normalize both providers to one renderer palette. */
/** `z` (tile zoom): the 3×3 isolation test runs only at native resolution (z≥7, ~1 km pixels). A coarser pixel
 *  aggregates many bins, so a real storm can be one pixel; masking it made echoes vanish when zooming out. Edge
 *  pixels are not judged without the neighbouring tile (that erased storms along tile seams). */
export function filterRadarPixels(data: Uint8ClampedArray, width: number, height: number, provider: RadarProvider = 'mrms', z?: number): number {
  const n = width * height;
  if (n < 1 || data.length !== n * 4) return 0;
  // A fully opaque white placeholder is not the white core of a localized 71+ dBZ echo.
  if (data.every(channel => channel === 255)) { data.fill(0); return 0; }
  const band = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    band[p] = severityFromDbz(providerReflectivity(data[i], data[i + 1], data[i + 2], data[i + 3], provider) ?? 0);
  }
  let kept = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = y * width + x, i = p * 4;
    if (!band[p]) { data[i + 3] = 0; continue; }
    const edge = z !== undefined && (x === 0 || y === 0 || x === width - 1 || y === height - 1);
    if ((z === undefined || z >= 7) && !edge) {
      let neighbours = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const yy = y + dy, xx = x + dx;
        if (yy >= 0 && yy < height && xx >= 0 && xx < width && band[yy * width + xx]) neighbours++;
      }
      if (neighbours < 3) { data[i + 3] = 0; continue; }
    }
    const [r, g, b] = RADAR_SEVERITY_SCALE[band[p]].rgb;
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
    kept++;
  }
  return kept;
}

/** A reflectivity band is not a surface observation. Never turn a nearby echo into local rain. */
export function weatherSeverityLevel(v: ActiveWeatherVisual | null | undefined, radarLevel = 0): number {
  if (!v || v.source !== 'OPEN_METEO_LIVE' || !isRecentWeatherTime(v.validAt ?? NaN) || radarLevel < 2) return 0;
  if (v.kind !== 'RAIN' && v.kind !== 'SNOW' && v.kind !== 'HAIL') return 0;
  return severityFromRainRate(v.precipMmH ?? NaN);
}

let shownLevel = 0, shownAt = 0;
let overlayLevel = 0, overlayNear = 0, overlayAt = 0, overlayCells = 0;
/** Strongest radar band the 3D overlay drew in view (and the band at the vehicle). Held by the caller. */
export function reportRadarOverlay(viewMaxLevel: number, nearLevel: number, cells: number): void {
  overlayLevel = viewMaxLevel >= 2 && viewMaxLevel <= 5 ? viewMaxLevel : 0;
  overlayNear = nearLevel >= 2 && nearLevel <= 5 ? nearLevel : 0;
  overlayCells = cells; overlayAt = performance.now();
}
/** Radar overlay status for the on-map chip: view maximum, band at the vehicle, drawn cell count. */
export function getRadarOverlayStatus(): { level: number; near: number; cells: number } {
  return performance.now() - overlayAt < 3000 ? { level: overlayLevel, near: overlayNear, cells: overlayCells } : { level: 0, near: 0, cells: 0 };
}
/** Band most recently drawn on the map (0 when nothing was drawn in the last 3 s). */
export function getDisplayedWeatherSeverityLevel(): number {
  const now = performance.now();
  return Math.max(now - shownAt < 3000 ? shownLevel : 0, now - overlayAt < 3000 ? overlayLevel : 0);
}

/**
 * Small neutral particles only when a fresh forecast and reflectivity agree at the point.
 * Returns the model rain-rate band used for particle density, not a radar observation.
 */
export function drawPrecipitationFx(
  ctx: CanvasRenderingContext2D, w: number, h: number, t: number, wx: ActiveWeatherVisual | null | undefined,
  radarLevel: number, lowRam: boolean, speedMps = 0,
): number {
  const level = weatherSeverityLevel(wx, radarLevel);
  shownAt = performance.now();
  shownLevel = radarLevel >= 2 && radarLevel <= 5 ? radarLevel : 0;
  if (!level || !wx) return 0;
  const kind = wx.kind;
  // Never tint the map by severity: radar is geographically drawn underneath the route.
  const [r, g, b] = kind === 'SNOW' || kind === 'HAIL' ? [194, 218, 237] : [155, 196, 225];
  // Particles keep a light core so they read on any basemap; the band colour carries the severity.
  const pr = Math.round(r * 0.62 + 255 * 0.38), pg = Math.round(g * 0.62 + 255 * 0.38), pb = Math.round(b * 0.62 + 255 * 0.38);
  const count = Math.max(4, Math.round((lowRam ? 16 : 32) * (0.2 + 0.15 * level)));
  if (kind === 'RAIN') {
    ctx.strokeStyle = `rgba(${pr},${pg},${pb},0.72)`;
    ctx.lineWidth = 0.9 + level * 0.12;
    ctx.beginPath();
    const windDx = -2.2 - Math.min(4, speedMps * 0.04);
    for (let i = 0; i < count; i++) {
      const seed = i * 97.31;
      const px = ((seed * 13.7 + t * 22) % (w + 20)) - 10;
      const py = ((seed * 29.1 + t * (170 + level * 22 + (i % 5) * 28)) % (h + 24)) - 12;
      ctx.moveTo(px, py);
      ctx.lineTo(px + windDx, py + 6 + level * 1.5 + (i % 4) * 2);
    }
    ctx.stroke();
  } else if (kind === 'SNOW') {
    ctx.fillStyle = `rgba(${pr},${pg},${pb},0.88)`;
    for (let i = 0; i < count; i++) {
      const seed = i * 71.17, sway = Math.sin(t * 2.1 + seed) * 7;
      const px = (seed * 17.3 + sway + w) % w;
      const py = ((seed * 23.9 + t * (30 + level * 5 + (i % 4) * 9)) % (h + 12)) - 6;
      ctx.beginPath();
      ctx.arc(px, py, 1.1 + (i % 3) * 0.45, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    ctx.fillStyle = `rgba(${pr},${pg},${pb},0.94)`;
    ctx.strokeStyle = `rgba(${r},${g},${b},0.8)`;
    ctx.lineWidth = 0.8;
    for (let i = 0; i < count; i++) {
      const seed = i * 83.7;
      const px = (seed * 11.9 - t * 38 + w * 4) % w;
      const py = ((seed * 19.3 + t * (260 + (i % 4) * 40)) % (h + 16)) - 8;
      ctx.beginPath();
      ctx.arc(px, py, 1.55 + (i % 2) * 0.55, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
  return level;
}
