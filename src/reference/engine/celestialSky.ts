/**
 * celestialSky.ts — Real solar ephemeris + J2000 night sky constellations (all 12 Zodiac + 12 major constellations).
 *
 * Uses standard astronomical formulas (NOAA/Meeus solar coordinates + GMST/LST equatorial-to-horizontal transform)
 * so the Sun and constellations occupy their true static celestial azimuth & altitude for the user's (lat, lon, UTC time).
 * Turning the vehicle/camera rotates the sky realistically around the viewer, and on sunny days casts an accurate
 * directional ground shadow away from the real sun.
 */

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

export interface HorizontalCoord {
  /** Altitude above horizon in degrees (-90..+90) */
  altDeg: number;
  /** Azimuth clockwise from True North in degrees (0..360) */
  azDeg: number;
}

/** Julian Day from JS Date (UTC). */
export function julianDay(date: Date): number {
  return date.getTime() / 86_400_000 + 2_440_587.5;
}

/** Greenwich Mean Sidereal Time in degrees (0..360). */
export function gmstDeg(jd: number): number {
  const T = (jd - 2_451_545.0) / 36525.0;
  let gmst = 280.46061837 + 360.98564736629 * (jd - 2_451_545.0) + 0.000387933 * T * T - (T * T * T) / 38_710_000;
  gmst = ((gmst % 360) + 360) % 360;
  return gmst;
}

/** Convert J2000 Right Ascension (hours) and Declination (deg) to observer horizontal (altDeg, azDeg). */
export function equatorialToHorizontal(
  raHours: number,
  decDeg: number,
  latDeg: number,
  lonDeg: number,
  jd: number,
): HorizontalCoord {
  const lst = ((gmstDeg(jd) + lonDeg) % 360 + 360) % 360;
  const ha = ((lst - raHours * 15) * D2R);
  const lat = latDeg * D2R;
  const dec = decDeg * D2R;

  const sinAlt = Math.sin(dec) * Math.sin(lat) + Math.cos(dec) * Math.cos(lat) * Math.cos(ha);
  const alt = Math.asin(Math.max(-1, Math.min(1, sinAlt)));
  const cosAlt = Math.max(1e-6, Math.cos(alt));
  const cosAz = (Math.sin(dec) - Math.sin(alt) * Math.sin(lat)) / (cosAlt * Math.max(1e-6, Math.cos(lat)));
  let az = Math.acos(Math.max(-1, Math.min(1, cosAz))) * R2D;
  if (Math.sin(ha) > 0) az = 360 - az;
  return { altDeg: alt * R2D, azDeg: ((az % 360) + 360) % 360 };
}

/** True solar position (altitude & azimuth) for (lat, lon, date). Low-error (~0.01°) NOAA/Meeus solar ephemeris. */
export function computeSunPosition(latDeg: number, lonDeg: number, date = new Date()): HorizontalCoord {
  const jd = julianDay(date);
  const n = jd - 2_451_545.0;
  const L = ((280.46 + 0.9856474 * n) % 360 + 360) % 360;
  const g = (((357.528 + 0.9856003 * n) % 360 + 360) % 360) * D2R;
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * D2R;
  const eps = (23.439 - 0.0000004 * n) * D2R;

  const raRad = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
  const raHours = (((raRad * R2D) % 360 + 360) % 360) / 15;
  const decDeg = Math.asin(Math.max(-1, Math.min(1, Math.sin(eps) * Math.sin(lambda)))) * R2D;
  return equatorialToHorizontal(raHours, decDeg, latDeg, lonDeg, jd);
}

/**
 * Compute a realistic local daytime sun position when user explicitly selects manual CLEAR_DAY at night
 * (so a manual Sunny Day override still shows a static world-locked daytime sun at local ~2:30 PM solar time).
 */
export function computeDisplaySunPosition(latDeg: number, lonDeg: number, forceDaytime: boolean, date = new Date()): HorizontalCoord {
  const real = computeSunPosition(latDeg, lonDeg, date);
  if (!forceDaytime || real.altDeg > 6) return real;
  // Local solar afternoon (~14:30 local solar time) on the current calendar day so sun azimuth/altitude stays world-static!
  const utcDayStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 0, 0, 0);
  const localSolar1430UtcMs = utcDayStart + ((14.5 - lonDeg / 15) * 3_600_000);
  return computeSunPosition(latDeg, lonDeg, new Date(localSolar1430UtcMs));
}

export interface ConstellationDef {
  name: string;
  zodiac: boolean;
  /** Stars: [raHours, decDeg, visualMagnitude] */
  stars: Array<[number, number, number]>;
  /** Pairs of indices into `stars` forming the constellation stick figure */
  lines: Array<[number, number]>;
}

/**
 * 24 real J2000 constellations: ALL 12 Zodiac constellations + 12 major commonly known constellations.
 * Star coordinates (RA in decimal hours, Dec in degrees, V magnitude) are real Hipparcos/Yale Bright Star J2000 values.
 */
export const CONSTELLATIONS: ConstellationDef[] = [
  // === 12 ZODIAC CONSTELLATIONS ===
  {
    name: 'Aries', zodiac: true,
    stars: [[2.12, 23.46, 2.0], [1.91, 20.81, 2.6], [1.89, 19.29, 3.9], [2.83, 27.26, 3.6]],
    lines: [[2, 1], [1, 0], [0, 3]],
  },
  {
    name: 'Taurus', zodiac: true,
    stars: [[4.60, 16.51, 0.9], [4.48, 15.87, 3.8], [4.33, 15.63, 3.6], [4.48, 19.18, 3.5], [5.44, 28.61, 1.7], [5.63, 21.14, 3.0], [3.79, 24.11, 2.9]],
    lines: [[4, 3], [3, 2], [2, 1], [1, 0], [0, 5], [3, 6]],
  },
  {
    name: 'Gemini', zodiac: true,
    stars: [[7.58, 31.89, 1.6], [7.76, 28.03, 1.1], [6.63, 16.40, 1.9], [6.38, 22.51, 2.9], [7.07, 20.57, 3.8], [7.34, 21.98, 3.5], [6.73, 25.13, 3.0]],
    lines: [[0, 6], [6, 3], [1, 5], [5, 4], [4, 2], [0, 1]],
  },
  {
    name: 'Cancer', zodiac: true,
    stars: [[8.74, 18.15, 3.9], [8.78, 21.47, 4.7], [8.97, 11.86, 4.3], [8.28, 9.19, 3.5], [8.78, 28.76, 4.0]],
    lines: [[4, 1], [1, 0], [0, 2], [0, 3]],
  },
  {
    name: 'Leo', zodiac: true,
    stars: [[10.14, 11.97, 1.4], [10.33, 19.84, 2.0], [10.12, 16.76, 3.5], [10.28, 23.42, 3.4], [9.76, 23.77, 3.0], [11.24, 20.52, 2.6], [11.24, 15.43, 3.3], [11.82, 14.57, 2.1]],
    lines: [[0, 2], [2, 1], [1, 3], [3, 4], [1, 5], [5, 7], [7, 6], [6, 0]],
  },
  {
    name: 'Virgo', zodiac: true,
    stars: [[13.42, -11.16, 1.0], [12.69, -1.45, 2.7], [13.04, 10.96, 2.8], [13.58, -0.60, 3.4], [12.93, 3.40, 3.4], [11.84, 1.76, 3.6], [14.27, -10.27, 4.1]],
    lines: [[5, 1], [1, 4], [4, 2], [1, 0], [0, 3], [3, 4], [0, 6]],
  },
  {
    name: 'Libra', zodiac: true,
    stars: [[15.28, -9.38, 2.6], [14.85, -16.04, 2.7], [15.59, -14.79, 3.9], [15.07, -25.28, 3.3]],
    lines: [[1, 0], [0, 2], [2, 1], [1, 3]],
  },
  {
    name: 'Scorpius', zodiac: true,
    stars: [[16.49, -26.43, 1.0], [16.01, -22.62, 2.3], [16.09, -19.81, 2.6], [15.98, -26.11, 2.9], [16.84, -34.29, 2.3], [17.20, -43.24, 3.3], [17.56, -37.10, 1.6], [17.62, -42.99, 1.9]],
    lines: [[2, 1], [1, 3], [1, 0], [0, 4], [4, 5], [5, 7], [7, 6]],
  },
  {
    name: 'Sagittarius', zodiac: true,
    stars: [[18.40, -34.38, 1.8], [18.92, -26.30, 2.0], [18.35, -29.83, 2.7], [18.47, -25.42, 2.8], [19.04, -29.88, 2.6], [18.76, -26.99, 3.2], [18.09, -30.42, 3.0]],
    lines: [[6, 2], [2, 3], [3, 5], [5, 1], [1, 4], [4, 0], [0, 6], [2, 0], [3, 1]],
  },
  {
    name: 'Capricornus', zodiac: true,
    stars: [[20.30, -12.51, 3.6], [20.35, -14.78, 3.1], [21.78, -16.13, 2.9], [21.67, -16.66, 3.7], [21.44, -22.41, 3.7], [20.77, -25.27, 4.1]],
    lines: [[0, 1], [1, 5], [5, 4], [4, 3], [3, 2], [2, 0]],
  },
  {
    name: 'Aquarius', zodiac: true,
    stars: [[22.10, -0.32, 3.0], [21.53, -5.57, 2.9], [22.36, -1.39, 3.8], [22.88, -7.58, 3.7], [22.91, -15.82, 3.3], [20.79, -9.50, 3.8]],
    lines: [[5, 1], [1, 0], [0, 2], [2, 3], [3, 4]],
  },
  {
    name: 'Pisces', zodiac: true,
    stars: [[2.03, 2.76, 3.8], [1.52, 15.35, 3.6], [1.16, 21.47, 4.3], [0.81, 7.58, 4.3], [23.99, 6.86, 4.0], [23.29, 3.28, 3.7], [23.46, 6.38, 4.5]],
    lines: [[2, 1], [1, 0], [0, 3], [3, 4], [4, 6], [6, 5], [5, 4]],
  },

  // === 12 MAJOR COMMONLY KNOWN CONSTELLATIONS ===
  {
    name: 'Ursa Major', zodiac: false,
    stars: [[11.06, 61.75, 1.8], [11.03, 56.38, 2.4], [11.90, 53.69, 2.4], [12.26, 57.03, 3.3], [12.90, 55.96, 1.8], [13.40, 54.93, 2.2], [13.79, 49.31, 1.9]],
    lines: [[0, 1], [1, 2], [2, 3], [3, 0], [3, 4], [4, 5], [5, 6]],
  },
  {
    name: 'Ursa Minor', zodiac: false,
    stars: [[2.53, 89.26, 2.0], [17.54, 86.59, 4.3], [16.77, 82.04, 4.2], [15.73, 77.79, 4.3], [14.85, 74.16, 2.1], [15.35, 71.83, 3.0], [16.29, 75.76, 4.9]],
    lines: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 3]],
  },
  {
    name: 'Orion', zodiac: false,
    stars: [[5.92, 7.41, 0.5], [5.42, 6.35, 1.6], [5.53, -0.30, 2.2], [5.60, -1.20, 1.7], [5.68, -1.94, 1.8], [5.24, -8.20, 0.1], [5.80, -9.67, 2.1]],
    lines: [[0, 1], [0, 4], [1, 2], [2, 3], [3, 4], [2, 5], [4, 6], [5, 6]],
  },
  {
    name: 'Cassiopeia', zodiac: false,
    stars: [[0.15, 59.15, 2.3], [0.68, 56.54, 2.2], [0.95, 60.72, 2.5], [1.43, 60.24, 2.7], [1.91, 63.67, 3.4]],
    lines: [[0, 1], [1, 2], [2, 3], [3, 4]],
  },
  {
    name: 'Cygnus', zodiac: false,
    stars: [[20.69, 45.28, 1.2], [20.37, 40.26, 2.2], [19.51, 27.96, 3.1], [19.75, 45.13, 2.9], [20.77, 33.97, 2.5]],
    lines: [[0, 1], [1, 2], [3, 1], [1, 4]],
  },
  {
    name: 'Lyra', zodiac: false,
    stars: [[18.62, 38.78, 0.0], [18.83, 33.36, 3.5], [18.98, 32.69, 3.2], [18.91, 36.90, 4.3], [18.75, 37.60, 4.3]],
    lines: [[0, 4], [4, 3], [3, 2], [2, 1], [1, 4]],
  },
  {
    name: 'Aquila', zodiac: false,
    stars: [[19.85, 8.87, 0.8], [19.77, 10.61, 2.7], [19.92, 6.41, 3.7], [19.09, 13.86, 3.0], [19.10, -4.88, 3.4]],
    lines: [[1, 0], [0, 2], [3, 1], [2, 4]],
  },
  {
    name: 'Canis Major', zodiac: false,
    stars: [[6.75, -16.72, -1.5], [6.38, -17.96, 2.0], [6.98, -28.97, 1.5], [7.14, -26.39, 1.8], [7.40, -29.30, 2.4]],
    lines: [[1, 0], [0, 3], [3, 2], [3, 4]],
  },
  {
    name: 'Pegasus', zodiac: false,
    stars: [[23.08, 15.21, 2.5], [23.06, 28.08, 2.4], [0.22, 15.18, 2.8], [0.14, 29.09, 2.1], [21.74, 9.88, 2.4]],
    lines: [[0, 1], [1, 3], [3, 2], [2, 0], [0, 4]],
  },
  {
    name: 'Perseus', zodiac: false,
    stars: [[3.41, 49.86, 1.8], [3.14, 40.96, 2.1], [3.72, 47.79, 3.0], [3.96, 39.99, 2.9], [3.90, 31.88, 2.9], [2.85, 55.90, 3.8]],
    lines: [[5, 0], [0, 1], [0, 2], [2, 3], [3, 4]],
  },
  {
    name: 'Boötes', zodiac: false,
    stars: [[14.26, 19.18, -0.05], [14.75, 27.07, 2.4], [15.03, 40.39, 3.5], [14.53, 38.31, 3.0], [13.91, 18.40, 2.7]],
    lines: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 0]],
  },
  {
    name: 'Draco', zodiac: false,
    stars: [[17.94, 51.49, 2.2], [17.51, 52.30, 2.8], [17.54, 55.18, 4.9], [17.92, 56.87, 3.7], [16.40, 61.51, 2.7], [14.07, 64.38, 3.7], [11.52, 69.33, 3.8]],
    lines: [[0, 1], [1, 2], [2, 3], [3, 0], [3, 4], [4, 5], [5, 6]],
  },
];

/**
 * Project a celestial horizontal coordinate (altDeg, azDeg) onto the 3D sky canvas
 * in static world coordinates relative to the camera's heading & horizon.
 */
export function projectCelestialToSky(
  altDeg: number,
  azDeg: number,
  camHeadingDeg: number,
  camWidth: number,
  horizonY: number,
  focalPx: number,
): { x: number; y: number; visible: boolean } {
  const relAzDeg = ((azDeg - camHeadingDeg + 540) % 360) - 180;
  // Wide FOV clipping (camera horizontal FOV is ~75-95°)
  if (Math.abs(relAzDeg) > 68 || altDeg < -4) return { x: -999, y: -999, visible: false };
  const relAzRad = relAzDeg * D2R;
  const altRad = altDeg * D2R;
  const cosAz = Math.max(0.25, Math.cos(relAzRad));
  const x = camWidth * 0.5 + (Math.sin(relAzRad) / cosAz) * focalPx;
  const y = horizonY - (Math.tan(altRad) / cosAz) * focalPx;
  const visible = x >= -24 && x <= camWidth + 24 && y >= -24 && y <= horizonY + 8;
  return { x, y, visible };
}

/**
 * Render the real static Sun or real clear-night Zodiac + major constellations into the 3D sky.
 */
export function renderCelestialSky(
  ctx: CanvasRenderingContext2D,
  opts: {
    lat: number;
    lon: number;
    camHeadingDeg: number;
    w: number;
    horizonY: number;
    focal: number;
    mode: 'SUN' | 'STARS';
    forceDaytimeSun?: boolean;
    date?: Date;
  },
): HorizontalCoord | null {
  const date = opts.date ?? new Date();
  if (opts.mode === 'SUN') {
    const sun = computeDisplaySunPosition(opts.lat, opts.lon, Boolean(opts.forceDaytimeSun), date);
    const p = projectCelestialToSky(sun.altDeg, sun.azDeg, opts.camHeadingDeg, opts.w, opts.horizonY, opts.focal);
    if (p.visible && sun.altDeg > -2) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, opts.w, opts.horizonY + 4);
      ctx.clip();
      const lowSun = sun.altDeg < 14;
      const coreCol = lowSun ? 'rgba(254, 215, 170, 0.96)' : 'rgba(254, 252, 232, 0.98)';
      const midCol = lowSun ? 'rgba(251, 146, 60, 0.45)' : 'rgba(253, 224, 71, 0.36)';
      const rOuter = lowSun ? 38 : 28;
      const g = ctx.createRadialGradient(p.x, p.y, 2, p.x, p.y, rOuter);
      g.addColorStop(0, coreCol);
      g.addColorStop(0.28, midCol);
      g.addColorStop(1, 'rgba(253, 224, 71, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(p.x, p.y, rOuter, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(p.x, p.y, 4.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    return sun;
  }

  // Clear-night real constellations (all 12 Zodiac + 12 major constellations)
  const jd = julianDay(date);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, opts.w, opts.horizonY);
  ctx.clip();

  const placedLabels: Array<[number, number, number, number]> = [];
  ctx.font = '700 6.2px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
  ctx.textAlign = 'center';

  for (const con of CONSTELLATIONS) {
    const pts: Array<{ x: number; y: number; visible: boolean; mag: number }> = [];
    let anyVisible = false;
    let sumX = 0, sumY = 0, visCount = 0;

    for (const [ra, dec, mag] of con.stars) {
      const hz = equatorialToHorizontal(ra, dec, opts.lat, opts.lon, jd);
      const pr = projectCelestialToSky(hz.altDeg, hz.azDeg, opts.camHeadingDeg, opts.w, opts.horizonY, opts.focal);
      pts.push({ x: pr.x, y: pr.y, visible: pr.visible && hz.altDeg > 2, mag });
      if (pr.visible && hz.altDeg > 2) {
        anyVisible = true;
        sumX += pr.x;
        sumY += pr.y;
        visCount++;
      }
    }
    if (!anyVisible) continue;

    // Constellation stick lines (soft cyan-silver for zodiac, cool blue-slate for others)
    ctx.strokeStyle = con.zodiac ? 'rgba(125, 211, 252, 0.34)' : 'rgba(148, 163, 184, 0.28)';
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    for (const [a, b] of con.lines) {
      const pa = pts[a];
      const pb = pts[b];
      if (!pa || !pb || (!pa.visible && !pb.visible)) continue;
      if (Math.hypot(pa.x - pb.x, pa.y - pb.y) > opts.w * 0.9) continue;
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
    }
    ctx.stroke();

    // Real stars sized & brightened by visual magnitude
    for (const s of pts) {
      if (!s.visible) continue;
      const r = Math.max(0.75, Math.min(2.1, (4.6 - s.mag) * 0.42));
      const alpha = Math.max(0.45, Math.min(1, 1.05 - s.mag * 0.14));
      ctx.fillStyle = `rgba(241, 245, 249, ${alpha.toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Subtle non-overlapping constellation name near centroid
    if (visCount >= 2) {
      const cx = sumX / visCount;
      const cy = Math.max(10, Math.min(opts.horizonY - 6, sumY / visCount - 6));
      const tw = ctx.measureText(con.name).width + 6;
      const x0 = cx - tw / 2, y0 = cy - 5, x1 = cx + tw / 2, y1 = cy + 4;
      const collides = placedLabels.some((b) => x0 < b[2] && x1 > b[0] && y0 < b[3] && y1 > b[1]);
      if (!collides && x0 > 4 && x1 < opts.w - 4) {
        placedLabels.push([x0, y0, x1, y1]);
        ctx.fillStyle = con.zodiac ? 'rgba(186, 230, 253, 0.68)' : 'rgba(203, 213, 225, 0.56)';
        ctx.fillText(con.name, cx, cy);
      }
    }
  }
  ctx.restore();
  return null;
}

/**
 * Compute screen-space directional shadow vector for the car on sunny days.
 * Shadow extends directly opposite the real sun azimuth relative to vehicle heading,
 * stretched realistically at lower sun angles.
 */
export function computeSunShadowOffset(
  sun: HorizontalCoord | null,
  vehicleHeadingDeg: number,
): { dx: number; dy: number; alpha: number } | null {
  if (!sun || sun.altDeg <= 2) return null;
  // Shadow points 180° opposite sun azimuth relative to vehicle forward (screen UP = 0°, RIGHT = +90°)
  const shadowRelRad = ((sun.azDeg + 180 - vehicleHeadingDeg) * D2R);
  const altRad = Math.max(10, Math.min(80, sun.altDeg)) * D2R;
  const len = Math.max(2.2, Math.min(11, 5.2 / Math.tan(altRad)));
  const dx = Math.sin(shadowRelRad) * len;
  const dy = -Math.cos(shadowRelRad) * len * 0.68; // foreshortened on ground plane
  const alpha = Math.max(0.28, Math.min(0.56, 0.25 + (sun.altDeg / 90) * 0.32));
  return { dx, dy, alpha };
}
