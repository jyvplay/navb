/**
 * Hydroplaning physics (pure functions, no I/O). Every equation is a published model; inputs outside a
 * model's calibrated range return null rather than an extrapolated number.
 *
 *  1. Gallaway et al. (1979, FHWA-RD-79-31) water film thickness over pavement texture, as used by
 *     TxDOT/FHWA PAVDRN:  WD = 3.38e-3 · TXD^0.11 · L^0.43 · I^0.59 · S^-0.42 − TXD   (inches)
 *     TXD mean texture depth (in), L drainage-path length (ft), I rain intensity (in/h), S drainage slope (ft/ft).
 *  2. Gallaway hydroplaning-onset speed (PAVDRN):  V = SD^0.04 · P^0.3 · (TD+1)^0.06 · A   (mph)
 *     A = max(10.409/WD^0.06 + 3.507, (28.952/WD^0.06 − 7.817) · TXD^0.14); SD spin-down (%), P inflation (psi),
 *     TD tread depth (1/32 in), WD water depth (in).
 *  3. NASA Horne & Dreher (1963, TN D-2056) full dynamic hydroplaning  Vp = 10.35 · √p (mph), and
 *     Horne, Yager & Ivey (1986) footprint-aspect-ratio form  Vp = 7.95 · √(p · 1.4 / FAR), FAR = width/length.
 *     Valid only when water depth exceeds the tread depth (deep ponding), so it is used as a ponding cap.
 *  4. Antecedent Precipitation Index (Kohler & Linsley 1951): API = Σ Pᵢ · k^(ageDays), k = 0.85/day.
 *  5. Rain visibility: extinction σ = 0.25 · R^0.63 km⁻¹ (Atlas 1953), Koschmieder visual range = 3.912/σ.
 *  6. AASHTO Green Book stopping distance: d = 1.47·V·t + 1.075·V²/a (ft), t = 2.5 s, a = 11.2 ft/s².
 *
 * These are models of an idealized uniformly sloped pavement. Ruts, sags, blocked drains and puddles can
 * hold deeper water than any rainfall model predicts. Results are advisories, never a certified safe speed.
 */

export const MM_PER_IN = 25.4;

export interface PavementAssumption { texIn: number; pathFt: number; slope: number; label: string }
/** Typical two-lane one-direction carriageway: 24 ft drainage path, 2% cross slope, 0.015 in (0.38 mm) texture
 * (worn dense-graded asphalt; conservative relative to new 0.03 in surfaces). */
export const REFERENCE_PAVEMENT: PavementAssumption = { texIn: 0.015, pathFt: 24, slope: 0.02, label: '2 lanes · 2% cross slope · 0.38 mm texture' };
/** Reference passenger tire used for the route risk tier when no vehicle is entered. */
export const REFERENCE_TIRE = { psi: 32, treadIn32: 4, spinDownPct: 10 };

const fin = (v: number) => Number.isFinite(v);

/** Gallaway water film thickness above texture, inches. 0 means the film stays within the texture. */
export function gallawayFilmIn(rainMmH: number, pav: PavementAssumption = REFERENCE_PAVEMENT): number | null {
  if (!fin(rainMmH) || rainMmH < 0 || rainMmH > 300) return null;
  if (rainMmH === 0) return 0;
  const I = rainMmH / MM_PER_IN;
  const wd = 3.38e-3 * Math.pow(pav.texIn, 0.11) * Math.pow(pav.pathFt, 0.43) * Math.pow(I, 0.59) * Math.pow(pav.slope, -0.42) - pav.texIn;
  return Math.max(0, wd);
}

/** Gallaway hydroplaning-onset speed (mph). null when there is no film above the texture (no onset predicted). */
export function gallawaySpeedMph(filmIn: number, psi: number, treadIn32: number, texIn = REFERENCE_PAVEMENT.texIn, spinDownPct = 10): number | null {
  if (!fin(filmIn) || filmIn <= 0.0005 || !fin(psi) || psi < 10 || psi > 130 || !fin(treadIn32) || treadIn32 < 0 || treadIn32 > 32) return null;
  const w = Math.pow(Math.min(filmIn, 1), 0.06);
  const A = Math.max(10.409 / w + 3.507, (28.952 / w - 7.817) * Math.pow(texIn, 0.14));
  return Math.pow(spinDownPct, 0.04) * Math.pow(psi, 0.3) * Math.pow(treadIn32 + 1, 0.06) * A;
}

/** NASA Horne dynamic hydroplaning speed, optionally footprint-aspect-ratio corrected (mph). */
export function horneSpeedMph(psi: number, far?: number | null): number | null {
  if (!fin(psi) || psi < 10 || psi > 130) return null;
  if (far && fin(far) && far > 0.2 && far < 3) return 7.95 * Math.sqrt(psi * 1.4 / far);
  return 10.35 * Math.sqrt(psi);
}

/** Antecedent precipitation index with daily decay k applied hourly (mm). Hourly records are [ageHours, mm]. */
export function antecedentIndexMm(hourly: Array<[number, number]>, k = 0.85): number {
  let api = 0;
  for (const [age, mm] of hourly) if (fin(age) && age >= 0 && fin(mm) && mm > 0) api += mm * Math.pow(k, age / 24);
  return api;
}

/** Koschmieder visual range in heavy rain (m); Infinity when dry. Spray from traffic lowers it further. */
export function rainVisibilityM(rainMmH: number): number {
  if (!fin(rainMmH) || rainMmH <= 0.05) return Infinity;
  return 3912 / (0.25 * Math.pow(rainMmH, 0.63));
}

/** AASHTO stopping distance (ft) for speed (mph). */
export function stoppingDistanceFt(mph: number, reactionS = 2.5, decelFtS2 = 11.2): number {
  return 1.47 * mph * reactionS + 1.075 * mph * mph / decelFtS2;
}
/** Highest speed whose AASHTO stopping distance fits inside the visual range (mph). */
export function sightLimitedMph(visM: number): number {
  if (!fin(visM)) return Infinity;
  const ft = visM * 3.28084, a = 1.075 / 11.2, b = 1.47 * 2.5;
  return (-b + Math.sqrt(b * b + 4 * a * ft)) / (2 * a);
}

export type HydroRisk = 'Low' | 'Medium' | 'High';
export interface HydroAssessment {
  risk: HydroRisk;
  filmMm: number;            // Gallaway film at arrival-hour intensity, reference pavement
  onsetMph: number | null;   // reference tire onset speed (null = no film above texture)
  apiMm: number;             // 72 h antecedent precipitation index
  ponding: boolean;          // drainage likely overwhelmed (API + current intensity)
  reasons: string[];
}

/**
 * Route-point tier from modeled rain only (never radar colour, never a pavement sensor).
 * Dry now ⇒ the sheet-flow film drains within minutes; prior days' rain alone never raises the tier unless
 * it is combined with current rain heavy enough to overload saturated drainage.
 */
export function assessHydroplaningPoint(input: { arrivalMmH: number; past1hMm: number; apiMm: number; flood?: boolean; storm?: boolean }): HydroAssessment {
  const { arrivalMmH, past1hMm, apiMm } = input;
  const intensity = Math.max(arrivalMmH, past1hMm * 0.5); // last hour's water still draining at arrival
  const filmIn = gallawayFilmIn(intensity) ?? 0;
  const onset = gallawaySpeedMph(filmIn, REFERENCE_TIRE.psi, REFERENCE_TIRE.treadIn32);
  const ponding = apiMm >= 50 && intensity >= 8 || apiMm >= 25 && intensity >= 16;
  const reasons: string[] = [];
  let risk: HydroRisk = 'Low';
  if (input.flood) { risk = 'High'; reasons.push('Official flood warning'); }
  if (onset !== null && onset <= 55) { risk = 'High'; reasons.push(`Film ${(filmIn * MM_PER_IN).toFixed(1)} mm: onset ≈${Math.round(onset)} mph`); }
  if (ponding) { risk = 'High'; reasons.push(`Saturated (API ${apiMm.toFixed(0)} mm) + ${intensity.toFixed(0)} mm/h: ponding likely`); }
  if (intensity >= 16) { risk = 'High'; reasons.push(`Heavy rain ${intensity.toFixed(0)} mm/h`); }
  if (risk !== 'High') {
    if (onset !== null && onset <= 70) { risk = 'Medium'; reasons.push(`Film ${(filmIn * MM_PER_IN).toFixed(2)} mm: onset ≈${Math.round(onset)} mph`); }
    else if (intensity >= 2.5) { risk = 'Medium'; reasons.push(`Moderate rain ${intensity.toFixed(1)} mm/h`); }
    else if (apiMm >= 25 && intensity >= 1) { risk = 'Medium'; reasons.push(`Wet antecedent (API ${apiMm.toFixed(0)} mm) + light rain`); }
    else if (input.storm) { risk = 'Medium'; reasons.push('Thunderstorm modeled'); }
  }
  if (!reasons.length) reasons.push(intensity < 0.1 ? 'No modeled rain at arrival' : `Light rain ${intensity.toFixed(1)} mm/h, film within texture`);
  return { risk, filmMm: Math.round(filmIn * MM_PER_IN * 100) / 100, onsetMph: onset === null ? null : Math.round(onset), apiMm: Math.round(apiMm * 10) / 10, ponding, reasons };
}

// ---------------------------------------------------------------------------------------------
// Vehicle-specific advice
// ---------------------------------------------------------------------------------------------

export interface TireSpec { widthMm: number; aspect: number; rimIn: number; loadIndex: number | null; diameterIn: number }
/** Parse ISO metric sizes such as "P225/55R17 97H", "LT275/65R18 123/120S", "225/45ZR18". */
export function parseTireSize(s: string): TireSpec | null {
  const m = /(?:P|LT|ST)?\s*(\d{3})\s*\/\s*(\d{2})\s*Z?\s*R?F?\s*(\d{2}(?:\.\d)?)\s*(?:(\d{2,3})(?:\/\d{2,3})?)?/i.exec(s.trim());
  if (!m) return null;
  const widthMm = +m[1], aspect = +m[2], rimIn = +m[3];
  if (widthMm < 125 || widthMm > 405 || aspect < 20 || aspect > 90 || rimIn < 12 || rimIn > 26) return null;
  const li = m[4] ? +m[4] : null;
  return { widthMm, aspect, rimIn, loadIndex: li && li >= 60 && li <= 150 ? li : null, diameterIn: rimIn + 2 * widthMm * aspect / 100 / MM_PER_IN };
}

/** ISO/ETRTO load index → maximum load per tire (lb). Standard table values every 5 LI, geometric between. */
const LI_TABLE: Array<[number, number]> = [[60, 551], [65, 639], [70, 739], [75, 853], [80, 992], [85, 1135], [90, 1323], [95, 1521], [100, 1764], [105, 2039], [110, 2337], [115, 2679], [120, 3086], [125, 3638], [130, 4189], [135, 4806], [140, 5512], [145, 6393], [150, 7385]];
export function loadIndexLbs(li: number): number | null {
  if (!fin(li) || li < 60 || li > 150) return null;
  for (let i = 0; i < LI_TABLE.length - 1; i++) {
    const [a, la] = LI_TABLE[i], [b, lb] = LI_TABLE[i + 1];
    if (li >= a && li <= b) return Math.round(la * Math.pow(lb / la, (li - a) / (b - a)));
  }
  return LI_TABLE.at(-1)![1];
}

/** Published base-trim curb weights (lb, approximate, U.S. spec). User entry always overrides. */
export const CURB_WEIGHT_PRESETS: Array<{ name: string; lbs: number; tire: string; psi: number }> = [
  { name: 'Toyota Camry (2025)', lbs: 3400, tire: '235/45R18 94V', psi: 35 },
  { name: 'Honda Civic Sedan (2022–)', lbs: 2900, tire: '215/55R16 93H', psi: 32 },
  { name: 'Toyota RAV4 (2019–)', lbs: 3400, tire: '225/65R17 102H', psi: 35 },
  { name: 'Honda CR-V (2023–)', lbs: 3500, tire: '235/60R18 103H', psi: 35 },
  { name: 'Tesla Model 3 RWD', lbs: 3860, tire: '235/45R18 98W', psi: 42 },
  { name: 'Tesla Model Y LR', lbs: 4360, tire: '255/45R19 104W', psi: 42 },
  { name: 'Ford F-150 XL 4x2 (2021–)', lbs: 4100, tire: '245/70R17 110T', psi: 35 },
  { name: 'Chevrolet Silverado 1500 WT', lbs: 4500, tire: '255/70R17 112T', psi: 35 },
  { name: 'Ram 1500 Tradesman', lbs: 4800, tire: '275/65R18 116T', psi: 36 },
  { name: 'Toyota Tacoma (2024–)', lbs: 4300, tire: '245/70R17 110T', psi: 35 },
  { name: 'Subaru Outback (2020–)', lbs: 3650, tire: '225/65R17 102H', psi: 35 },
  { name: 'Jeep Grand Cherokee (2022–)', lbs: 4500, tire: '265/60R18 110H', psi: 36 },
];

export interface VehicleInput { curbLbs: number; payloadLbs: number; tire: TireSpec; psi: number; treadIn32: number; frontShare?: number }
export interface SpeedAdvice {
  recommendedMph: number | null;   // null = no hydroplaning-limited ceiling (drive to posted limit and conditions)
  gallawayMph: number | null;
  pondingCapMph: number | null;  // Horne-FAR ceiling applied only when ponding is likely
  sightMph: number | null;
  perTireLbs: number;
  tireCapacityLbs: number | null;
  overloaded: boolean;
  footprintAspect: number;
  patchLengthIn: number;
  notes: string[];
}

/** Vehicle-specific ceiling = min(0.85 × Gallaway onset, Horne-FAR cap if ponding, AASHTO sight limit), rounded down to 5 mph. */
export function vehicleSpeedAdvice(v: VehicleInput, rainMmH: number, ponding: boolean, pav: PavementAssumption = REFERENCE_PAVEMENT): SpeedAdvice {
  const notes: string[] = [];
  const front = v.frontShare && v.frontShare > 0.3 && v.frontShare < 0.7 ? v.frontShare : 0.57;
  const gross = Math.max(500, v.curbLbs + Math.max(0, v.payloadLbs));
  const perTire = gross * front / 2; // most heavily loaded axle (front for typical vehicles)
  const cap = v.tire.loadIndex ? loadIndexLbs(v.tire.loadIndex) : null;
  const overloaded = cap !== null && perTire > cap;
  if (overloaded) notes.push(`Front tire load ≈${Math.round(perTire)} lb exceeds load-index ${v.tire.loadIndex} capacity ${cap} lb.`);
  // Contact patch: area = load / inflation pressure (membrane approximation); tread width ≈ 0.8 × section width.
  const area = perTire / Math.max(10, v.psi), widthIn = 0.8 * v.tire.widthMm / MM_PER_IN, lengthIn = area / widthIn;
  const far = widthIn / lengthIn;
  const filmIn = gallawayFilmIn(rainMmH, pav);
  const g = filmIn === null ? null : gallawaySpeedMph(filmIn, v.psi, v.treadIn32, pav.texIn);
  const pondCap = ponding ? horneSpeedMph(v.psi, far) : null;
  const sight = sightLimitedMph(rainVisibilityM(rainMmH));
  const limits = [g !== null ? 0.85 * g : Infinity, pondCap ?? Infinity, sight];
  const min = Math.min(...limits);
  if (v.treadIn32 <= 2) notes.push('Tread at or below 2/32 in is the U.S. legal minimum; hydroplaning margin is minimal.');
  if (g === null && !ponding) notes.push('No water film above pavement texture is modeled at this rain rate.');
  if (ponding) notes.push('Ponding likely: deep water defeats tread; NASA/Horne footprint model applied.');
  return {
    recommendedMph: fin(min) ? Math.max(15, Math.floor(min / 5) * 5) : null,
    gallawayMph: g === null ? null : Math.round(g), pondingCapMph: pondCap === null ? null : Math.round(pondCap),
    sightMph: fin(sight) ? Math.round(sight) : null, perTireLbs: Math.round(perTire), tireCapacityLbs: cap, overloaded,
    footprintAspect: Math.round(far * 100) / 100, patchLengthIn: Math.round(lengthIn * 10) / 10, notes,
  };
}
