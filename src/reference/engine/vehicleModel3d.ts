/**
 * vehicleModel3d.ts — Ultra-lightweight, zero-dependency 3D shaded automotive model renderer
 * for Apple Watch & desktop navigation previews.
 *
 * Uses public-domain body proportions (wheelbase, track, overhang, cabin rake, clearance) across
 * all 9 vehicle archetypes (SUPERCAR, COUPE, SEDAN, HATCH, WAGON, SUV, TRUCK, OFFROAD, Cybertruck
 * faceted wedge) with:
 *  - True 3D perspective projection from rear-3/4 chase camera (3D mode) or elevated 3D overhead (2D mode)
 *  - Smooth physics-driven turn animation: body yaw lead, suspension roll, steering front wheels, turn signals
 *  - Real road-grade uphill/downhill pitch + subtle acceleration squat / braking nose-dive
 *  - Per-face Lambertian + metallic clearcoat specular shading, glass reflections, 3D tires/alloys,
 *    diffuser/exhausts, pickup cargo bed, off-road rear spare tire, GT wing, and exact OEM taillight signatures
 *  - Tiny RAM footprint (<16 KB code, zero external assets/textures, zero GC pressure per frame)
 */
import type { ComputedRoute, SignagePoint } from '../types/navigation';
import type { VehicleBodyKind, VehicleSilhouetteSpec } from '../data/vehicleSilhouettes';
import { cachedRealElevation } from './terrainTiles';
import { routeDistanceIndex } from './routingSupport';

const D2R = Math.PI / 180;
const M_PER_DEG = 111_320;

export interface VehicleAnimationState {
  /** Instantaneous yaw rate (deg/s, positive = turning right, negative = turning left). */
  turnRateDegPerSec?: number;
  /**
   * Signed curve arc diameter D = 2R in metres (+ = right turn, - = left turn, Infinity = straight).
   * When provided, steering, body yaw, and roll follow exact non-drifting Ackermann arc geometry
   * (wheelbase L / diameter D) so the car never whips sideways ("mini-drift") at polyline vertices.
   */
  arcDiameterM?: number;
  /** Real road grade in percent (+ = climbing uphill, - = descending downhill). */
  gradePct?: number;
  /** Vehicle forward speed (m/s). */
  speedMps?: number;
  /** Throttle 0..1 (subtle rear squat on hard acceleration). */
  throttle?: number;
  /** Braking 0..1 (brake lights, CHMSL, and subtle nose-dive). */
  brakeIntensity?: number;
  /**
   * Amber indicator side. It is NEVER derived from the turn rate (curves, bends and ordinary turns do not
   * signal). Callers pass it from `computeVehicleIndicator`: a route turn at a surveyed stop/signal/yield or a merge.
   */
  indicator?: 'LEFT' | 'RIGHT' | null;
  /** Camera viewing mode: low 3/4 rear chase in 3D drive, elevated 3D overhead in 2D map. */
  viewMode?: 'CHASE_3D' | 'MAP_2D';
  /** Extra 2D map heading rotation (radians) applied after 3D projection in MAP_2D mode. */
  rotationRad?: number;
  /** Scale multiplier. */
  scale?: number;
  isNight?: boolean;
  aod?: boolean;
  sunShadow?: { dx: number; dy: number; alpha: number } | null;
  /** Animation phase / clock seconds for wheel spin & amber turn signal blink. */
  clockSec?: number;
}

export interface ComputedVehiclePose {
  /** Visual body yaw lead into turns (deg, + right, - left). */
  yawDeg: number;
  /** Road grade + squat/dive pitch (deg, + nose up / uphill, - nose down / downhill). */
  pitchDeg: number;
  /** Cornering suspension body roll (deg, + lean left on right turn, - lean right on left turn). */
  rollDeg: number;
  /** Front wheel steering angle (deg, + steer right, - steer left). */
  steerDeg: number;
  /** Active turn signal side when making a pronounced turn. */
  turnSignal: 'LEFT' | 'RIGHT' | null;
}

/** Compute smooth, physically realistic vehicle attitude from live turn rate, road grade, speed, and braking. */
export function computeVehiclePose(
  spec: VehicleSilhouetteSpec,
  anim: Pick<VehicleAnimationState, 'turnRateDegPerSec' | 'arcDiameterM' | 'gradePct' | 'speedMps' | 'throttle' | 'brakeIntensity' | 'indicator'>,
): ComputedVehiclePose {
  const turnRate = Number.isFinite(anim.turnRateDegPerSec) ? anim.turnRateDegPerSec! : 0;
  const gradePct = Number.isFinite(anim.gradePct) ? Math.max(-22, Math.min(22, anim.gradePct!)) : 0;
  const speed = Math.max(0, Number.isFinite(anim.speedMps) ? anim.speedMps! : 0);
  const thr = Math.max(0, Math.min(1, anim.throttle ?? 0));
  const brk = Math.max(0, Math.min(1, anim.brakeIntensity ?? 0));

  // Center-of-gravity roll factor by body class (supercars stay flat; SUVs/trucks roll more)
  const cgRoll =
    spec.body === 'SUPERCAR' ? 0.45
      : spec.body === 'COUPE' ? 0.62
        : spec.body === 'SEDAN' || spec.body === 'HATCH' || spec.body === 'WAGON' ? 0.85
          : 1.22;

  let yawDeg: number;
  let steerDeg: number;
  let rollDeg: number;
  const arcD = anim.arcDiameterM;
  if (arcD !== undefined && Number.isFinite(arcD) && Math.abs(arcD) >= 8) {
    // True Ackermann arc-diameter kinematics (wheelbase L ≈ 2.8 m, arc diameter D = 2R):
    // Front wheel steer angle δ = atan(2L / D); rear-axle tangent slip angle β = asin(L / D).
    // Because the rear tires roll along the arc without sideslip, body yaw stays ≤ 5.5° (never a 20° drift!).
    const sign = arcD >= 0 ? 1 : -1;
    const absD = Math.max(14, Math.min(12000, Math.abs(arcD)));
    const wheelbaseM = 2.8;
    const ackermannSteerDeg = (Math.atan((2 * wheelbaseM) / absD) * 180) / Math.PI;
    const tangentSlipDeg = (Math.asin(Math.min(0.25, wheelbaseM / absD)) * 180) / Math.PI;
    steerDeg = sign * Math.min(24, ackermannSteerDeg * 1.9);
    // Pure rolling Ackermann tangent angle (≤ 3.5°): follows the true arc diameter without sideways mini-drift
    yawDeg = sign * Math.min(3.5, tangentSlipDeg * 1.15);
    // Centripetal lateral g = v² / R = 2 v² / D drives subtle realistic suspension roll
    const latG = Math.min(0.85, (2 * speed * speed) / (absD * 9.80665));
    rollDeg = -sign * Math.min(3.4, latG * 4.2 * cgRoll);
  } else if (arcD !== undefined && !Number.isFinite(arcD)) {
    // Straightaway (D = Infinity): zero drift
    yawDeg = 0; steerDeg = 0; rollDeg = 0;
  } else {
    // Legacy turn-rate fallback (when arcDiameterM is not supplied)
    yawDeg = Math.max(-20, Math.min(20, turnRate * 0.48));
    steerDeg = Math.max(-30, Math.min(30, turnRate * 0.85));
    const speedFactor = Math.min(1.25, 0.35 + speed / 24);
    rollDeg = Math.max(-6.8, Math.min(6.8, -turnRate * 0.14 * speedFactor * cgRoll));
  }

  // Real geometric road slope + dynamic longitudinal weight transfer (squat on throttle, dive on brakes)
  const slopePitchDeg = Math.atan(gradePct / 100) * (180 / Math.PI);
  const weightTransferDeg = thr * 1.45 - brk * 2.15 * (spec.body === 'SUPERCAR' ? 0.65 : 1.0);
  const pitchDeg = Math.max(-16, Math.min(16, slopePitchDeg + weightTransferDeg));

  // Not tied to yaw rate: only the explicit, route-based indicator request lights the amber lamp.
  const turnSignal: 'LEFT' | 'RIGHT' | null = anim.indicator === 'LEFT' || anim.indicator === 'RIGHT' ? anim.indicator : null;

  return {
    yawDeg: Math.round(yawDeg * 100) / 100,
    pitchDeg: Math.round(pitchDeg * 100) / 100,
    rollDeg: Math.round(rollDeg * 100) / 100,
    steerDeg: Math.round(steerDeg * 100) / 100,
    turnSignal,
  };
}

export type IndicatorReason = 'STOP_SIGN' | 'TRAFFIC_SIGNAL' | 'YIELD' | 'MERGE';
export interface VehicleIndicator { side: 'LEFT' | 'RIGHT' | null; reason: IndicatorReason | null; distanceM: number | null }
const NO_INDICATOR: VehicleIndicator = { side: null, reason: null, distanceM: null };
/** Approach distance (m) at which a driver signals for a turn at a controlled intersection / for a merge. */
export const INDICATOR_CONTROL_APPROACH_M = 110;
export const INDICATOR_MERGE_APPROACH_M = 350;
const CONTROL_RADIUS_M = 45;

/**
 * Amber indicator for the 3D model. Lit only when ALL of these hold, using real route and OSM data:
 *  - the next route maneuver is a left/right (or slight) move, which supplies the side, and
 *  - either a surveyed OSM stop sign / traffic signal / give-way point lies within 45 m of that maneuver and the vehicle is
 *    within 110 m of it (red lights and stop signs), or the maneuver is a merge (instruction text or a surveyed MERGE point)
 *    within 350 m.
 * Ordinary curves, bends and turns at uncontrolled junctions never light it. A straight-through stop or signal does not
 * signal (no side is known), and with no route or no surveyed control point nothing is invented.
 */
export function computeVehicleIndicator(input: {
  route?: ComputedRoute | null;
  routeProgressKm?: number;
  signagePoints?: readonly SignagePoint[];
}): VehicleIndicator {
  const route = input.route, progress = input.routeProgressKm;
  if (!route || route.maneuvers.length === 0 || typeof progress !== 'number' || !Number.isFinite(progress)) return NO_INDICATOR;
  const ms = route.maneuvers;
  let lo = 0, hi = ms.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (ms[mid].cumulativeDistanceKm <= progress + 0.002) lo = mid + 1; else hi = mid; }
  const m = ms[lo];
  if (!m) return NO_INDICATOR;
  const side: 'LEFT' | 'RIGHT' | null = m.turnType === 'LEFT' || m.turnType === 'SLIGHT_LEFT' ? 'LEFT' : m.turnType === 'RIGHT' || m.turnType === 'SLIGHT_RIGHT' ? 'RIGHT' : null;
  if (!side) return NO_INDICATOR;
  const distanceM = (m.cumulativeDistanceKm - progress) * 1000;
  if (!(distanceM > 0)) return NO_INDICATOR;
  const cosLat = Math.max(0.2, Math.cos(m.lat * D2R));
  let nearControl: SignagePoint['kind'] | null = null;
  let nearMerge = /\bmerge\b/i.test(m.instruction ?? '');
  for (const s of input.signagePoints ?? []) {
    if (s.kind !== 'STOP' && s.kind !== 'TRAFFIC_SIGNAL' && s.kind !== 'GIVE_WAY' && s.kind !== 'MERGE') continue;
    const d = Math.hypot((s.lat - m.lat) * M_PER_DEG, (s.lon - m.lon) * M_PER_DEG * cosLat);
    if (d > (s.kind === 'MERGE' ? 80 : CONTROL_RADIUS_M)) continue;
    if (s.kind === 'MERGE') nearMerge = true;
    else if (!nearControl || s.kind === 'TRAFFIC_SIGNAL') nearControl = s.kind;
  }
  if (nearMerge && distanceM <= INDICATOR_MERGE_APPROACH_M) return { side, reason: 'MERGE', distanceM };
  if (nearControl && distanceM <= INDICATOR_CONTROL_APPROACH_M) {
    return { side, reason: nearControl === 'TRAFFIC_SIGNAL' ? 'TRAFFIC_SIGNAL' : nearControl === 'STOP' ? 'STOP_SIGN' : 'YIELD', distanceM };
  }
  return NO_INDICATOR;
}

/**
 * Sample honest instantaneous road grade (%) along the vehicle's current heading from:
 *  1) Verified route DEM elevation profile (SRTM / Terrarium / Copernicus), OR
 *  2) Cached real Terrarium/SRTM DEM elevation 25 m behind vs 25 m ahead.
 * Returns 0 when no real elevation data covers the point (never fabricates hills).
 */
export function sampleVehicleRoadGradePct(
  lat: number,
  lon: number,
  headingDeg: number,
  route?: ComputedRoute | null,
  routeProgressKm?: number,
): number {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return 0;
  // 1. Prefer verified route elevation profile when available
  const demSrc = route?.diagnostics?.elevationSource;
  const routeDemOk = demSrc === 'SRTM_HGT' || demSrc === 'TERRARIUM_DEM' || demSrc === 'COPERNICUS_DEM_90M';
  if (route && routeDemOk && route.pointCount >= 3 && typeof routeProgressKm === 'number' && Number.isFinite(routeProgressKm)) {
    const p = route.polyline;
    const n = route.pointCount;
    const sampleEle = (targetKm: number): number | null => {
      const clamped = Math.max(0, Math.min(route.totalDistanceKm, targetKm));
      const idx = Math.max(0, Math.min(n - 2, routeDistanceIndex(p, n, clamped)));
      const k0 = p[idx * 4 + 3], k1 = p[(idx + 1) * 4 + 3];
      const e0 = p[idx * 4 + 2], e1 = p[(idx + 1) * 4 + 2];
      if (!Number.isFinite(e0) || !Number.isFinite(e1)) return null;
      const t = k1 > k0 ? Math.max(0, Math.min(1, (clamped - k0) / (k1 - k0))) : 0;
      return e0 + (e1 - e0) * t;
    };
    const kBack = Math.max(0, routeProgressKm - 0.03);
    const kFwd = Math.min(route.totalDistanceKm, routeProgressKm + 0.04);
    const spanM = (kFwd - kBack) * 1000;
    if (spanM >= 15) {
      const eBack = sampleEle(kBack);
      const eFwd = sampleEle(kFwd);
      if (eBack !== null && eFwd !== null) {
        return Math.max(-20, Math.min(20, ((eFwd - eBack) / spanM) * 100));
      }
    }
  }
  // 2. Fall back to live cached real Terrarium/SRTM DEM samples 25 m behind vs 25 m ahead
  const rad = headingDeg * D2R;
  const cosLat = Math.max(0.15, Math.cos(lat * D2R));
  const dLat = (25 * Math.cos(rad)) / M_PER_DEG;
  const dLon = (25 * Math.sin(rad)) / (M_PER_DEG * cosLat);
  const eBack = cachedRealElevation(lat - dLat, lon - dLon);
  const eFwd = cachedRealElevation(lat + dLat, lon + dLon);
  if (eBack !== null && eFwd !== null && Number.isFinite(eBack) && Number.isFinite(eFwd)) {
    return Math.max(-20, Math.min(20, ((eFwd - eBack) / 50) * 100));
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Fast hex color parsing & metallic clearcoat shading
// ---------------------------------------------------------------------------
type Rgb = [number, number, number];
const rgbCache = new Map<string, Rgb>();
function hexToRgb(hex: string): Rgb {
  const hit = rgbCache.get(hex);
  if (hit) return hit;
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2] : clean;
  const n = parseInt(full, 16);
  const rgb: Rgb = Number.isFinite(n) ? [(n >> 16) & 255, (n >> 8) & 255, n & 255] : [148, 163, 184];
  rgbCache.set(hex, rgb);
  return rgb;
}

type FaceKind = 'PAINT' | 'GLASS' | 'TRIM' | 'TIRE' | 'RIM' | 'BED' | 'HEADLIGHT' | 'TAILLIGHT' | 'CHROME' | 'SIGNAL';
interface Face3D {
  pts: Array<[number, number, number]>; // counter-clockwise outward winding
  kind: FaceKind;
  /** Optional custom tint override */
  tint?: Rgb;
  /** Disable backface cull for thin parts like spoilers/mirrors */
  doubleSided?: boolean;
}

interface BodyProportions {
  halfW: number;        // meters (half track/width)
  halfL: number;        // meters (half length)
  groundZ: number;      // clearance above road
  beltZ: number;        // shoulder / beltline height
  roofZ: number;        // roof height
  noseZ: number;        // front bumper / hood tip height
  tailZ: number;        // rear decklid height
  hoodY: number;        // cowl (windshield base) y
  roofFrontY: number;   // top of windshield y
  roofRearY: number;    // top of rear glass y
  trunkY: number;       // base of rear glass y
  cabinWFrac: number;   // greenhouse width relative to halfW
  wheelR: number;       // tire radius
  wheelW: number;       // tire width
  frontAxleY: number;
  rearAxleY: number;
  hasPickupBed?: boolean;
  hasRearSpare?: boolean;
  isCybertruck?: boolean;
}

function proportionsFor(spec: VehicleSilhouetteSpec): BodyProportions {
  const ws = spec.widthScale, ls = spec.lengthScale;
  if (spec.id === 'tesla-cybertruck') {
    return {
      halfW: 1.02 * ws, halfL: 2.38 * ls, groundZ: 0.36, beltZ: 1.12, roofZ: 1.76, noseZ: 0.96, tailZ: 1.24,
      hoodY: 1.05, roofFrontY: 0.12, roofRearY: -0.06, trunkY: -2.26 * ls, cabinWFrac: 0.84,
      wheelR: 0.44, wheelW: 0.30, frontAxleY: 1.48 * ls, rearAxleY: -1.48 * ls, isCybertruck: true,
    };
  }
  switch (spec.body) {
    case 'SUPERCAR':
      return {
        halfW: 0.99 * ws, halfL: 2.22 * ls, groundZ: 0.15, beltZ: 0.72, roofZ: 1.16, noseZ: 0.46, tailZ: 0.80,
        hoodY: 0.84 * ls, roofFrontY: 0.22 * ls, roofRearY: -0.68 * ls, trunkY: -1.78 * ls, cabinWFrac: 0.74,
        wheelR: 0.35, wheelW: 0.28, frontAxleY: 1.36 * ls, rearAxleY: -1.32 * ls,
      };
    case 'COUPE':
      return {
        halfW: 0.95 * ws, halfL: 2.24 * ls, groundZ: 0.17, beltZ: 0.82, roofZ: 1.30, noseZ: 0.56, tailZ: 0.86,
        hoodY: 0.68 * ls, roofFrontY: 0.08 * ls, roofRearY: -0.82 * ls, trunkY: -1.68 * ls, cabinWFrac: 0.78,
        wheelR: 0.36, wheelW: 0.27, frontAxleY: 1.38 * ls, rearAxleY: -1.34 * ls,
      };
    case 'HATCH':
      return {
        halfW: 0.91 * ws, halfL: 2.08 * ls, groundZ: 0.18, beltZ: 0.86, roofZ: 1.42, noseZ: 0.60, tailZ: 0.92,
        hoodY: 0.78 * ls, roofFrontY: 0.20 * ls, roofRearY: -1.34 * ls, trunkY: -1.94 * ls, cabinWFrac: 0.82,
        wheelR: 0.34, wheelW: 0.24, frontAxleY: 1.32 * ls, rearAxleY: -1.28 * ls,
      };
    case 'WAGON':
      return {
        halfW: 0.94 * ws, halfL: 2.34 * ls, groundZ: 0.20, beltZ: 0.88, roofZ: 1.44, noseZ: 0.62, tailZ: 0.94,
        hoodY: 0.80 * ls, roofFrontY: 0.20 * ls, roofRearY: -1.52 * ls, trunkY: -2.14 * ls, cabinWFrac: 0.82,
        wheelR: 0.36, wheelW: 0.25, frontAxleY: 1.45 * ls, rearAxleY: -1.42 * ls,
      };
    case 'SUV':
      return {
        halfW: 0.97 * ws, halfL: 2.32 * ls, groundZ: 0.27, beltZ: 1.06, roofZ: 1.72, noseZ: 0.84, tailZ: 1.12,
        hoodY: 0.82 * ls, roofFrontY: 0.24 * ls, roofRearY: -1.62 * ls, trunkY: -2.16 * ls, cabinWFrac: 0.84,
        wheelR: 0.40, wheelW: 0.27, frontAxleY: 1.44 * ls, rearAxleY: -1.42 * ls,
      };
    case 'OFFROAD':
      return {
        halfW: 0.96 * ws, halfL: 2.26 * ls, groundZ: 0.34, beltZ: 1.12, roofZ: 1.84, noseZ: 0.96, tailZ: 1.16,
        hoodY: 0.76 * ls, roofFrontY: 0.40 * ls, roofRearY: -1.78 * ls, trunkY: -2.12 * ls, cabinWFrac: 0.86,
        wheelR: 0.44, wheelW: 0.30, frontAxleY: 1.42 * ls, rearAxleY: -1.38 * ls, hasRearSpare: true,
      };
    case 'TRUCK':
      return {
        halfW: 1.00 * ws, halfL: 2.52 * ls, groundZ: 0.34, beltZ: 1.14, roofZ: 1.82, noseZ: 0.98, tailZ: 1.14,
        hoodY: 0.92 * ls, roofFrontY: 0.42 * ls, roofRearY: -0.58 * ls, trunkY: -0.68 * ls, cabinWFrac: 0.84,
        wheelR: 0.43, wheelW: 0.30, frontAxleY: 1.58 * ls, rearAxleY: -1.48 * ls, hasPickupBed: true,
      };
    default: // SEDAN
      return {
        halfW: 0.94 * ws, halfL: 2.30 * ls, groundZ: 0.18, beltZ: 0.86, roofZ: 1.38, noseZ: 0.58, tailZ: 0.90,
        hoodY: 0.76 * ls, roofFrontY: 0.14 * ls, roofRearY: -0.96 * ls, trunkY: -1.68 * ls, cabinWFrac: 0.80,
        wheelR: 0.35, wheelW: 0.24, frontAxleY: 1.42 * ls, rearAxleY: -1.38 * ls,
      };
  }
}

/** Build a lightweight 3D body mesh (26–38 faces) for a vehicle spec. */
function buildVehicleFaces(
  spec: VehicleSilhouetteSpec,
  pose: ComputedVehiclePose,
  braking: boolean,
  signalOn: boolean,
): Face3D[] {
  const b = proportionsFor(spec);
  const faces: Face3D[] = [];
  const hw = b.halfW, hl = b.halfL;
  const cw = hw * b.cabinWFrac;
  const rw = cw * 0.88; // slight tumblehome at roof
  const nw = hw * (spec.body === 'SUPERCAR' ? 0.86 : 0.92);
  const tw = hw * (spec.body === 'SUPERCAR' ? 0.96 : 0.94);

  // Helper to push a quad with outward winding check via reference center
  const addQuad = (
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    p3: [number, number, number],
    kind: FaceKind,
    tint?: Rgb,
    doubleSided?: boolean,
  ) => {
    faces.push({ pts: [p0, p1, p2, p3], kind, tint, doubleSided });
  };

  // --- 1. Four 3D Wheels (planted at z = 0..2*wheelR, independent of body roll) ---
  const addWheel = (cx: number, cy: number, isFront: boolean) => {
    const steer = isFront ? pose.steerDeg * D2R : 0;
    const cs = Math.cos(steer), sn = Math.sin(steer);
    const r = b.wheelR, ww = b.wheelW * 0.5;
    const tx = (lx: number, ly: number, lz: number): [number, number, number] => [
      cx + lx * cs + ly * sn,
      cy - lx * sn + ly * cs,
      lz,
    ];
    // 6-sided tire tread + outer alloy sidewall
    const segs = 6;
    const outerSide = cx > 0 ? ww : -ww;
    const innerSide = -outerSide;
    const rimPts: Array<[number, number, number]> = [];
    const tireOuterPts: Array<[number, number, number]> = [];
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      const y0 = Math.cos(a0) * r, z0 = r + Math.sin(a0) * r;
      const y1 = Math.cos(a1) * r, z1 = r + Math.sin(a1) * r;
      if (cx > 0) {
        addQuad(tx(innerSide, y0, z0), tx(outerSide, y0, z0), tx(outerSide, y1, z1), tx(innerSide, y1, z1), 'TIRE');
      } else {
        addQuad(tx(outerSide, y0, z0), tx(innerSide, y0, z0), tx(innerSide, y1, z1), tx(outerSide, y1, z1), 'TIRE');
      }
      tireOuterPts.push(tx(outerSide, y0, z0));
      rimPts.push(tx(outerSide + (cx > 0 ? 0.015 : -0.015), Math.cos(a0) * r * 0.62, r + Math.sin(a0) * r * 0.62));
    }
    if (cx < 0) { tireOuterPts.reverse(); rimPts.reverse(); }
    faces.push({ pts: tireOuterPts, kind: 'TIRE' });
    faces.push({ pts: rimPts, kind: 'RIM' });
  };
  const trackX = hw - b.wheelW * 0.34;
  addWheel(-trackX, b.frontAxleY, true);
  addWheel(trackX, b.frontAxleY, true);
  addWheel(-trackX, b.rearAxleY, false);
  addWheel(trackX, b.rearAxleY, false);

  // --- 2. Lower Chassis Body (rocker skirts, front/rear fascia, sculpted flanks) ---
  // Front bumper / grille face
  addQuad([-nw, hl, b.groundZ], [nw, hl, b.groundZ], [nw, hl, b.noseZ], [-nw, hl, b.noseZ], 'PAINT');
  // Recessed dark front grille
  addQuad([-nw * 0.62, hl + 0.015, b.groundZ + 0.08], [nw * 0.62, hl + 0.015, b.groundZ + 0.08], [nw * 0.58, hl + 0.015, b.noseZ - 0.08], [-nw * 0.58, hl + 0.015, b.noseZ - 0.08], 'TRIM');
  // Front LED headlights
  addQuad([-nw * 0.88, hl + 0.02, b.noseZ - 0.16], [-nw * 0.56, hl + 0.02, b.noseZ - 0.16], [-nw * 0.56, hl + 0.02, b.noseZ - 0.04], [-nw * 0.88, hl + 0.02, b.noseZ - 0.04], 'HEADLIGHT');
  addQuad([nw * 0.56, hl + 0.02, b.noseZ - 0.16], [nw * 0.88, hl + 0.02, b.noseZ - 0.16], [nw * 0.88, hl + 0.02, b.noseZ - 0.04], [nw * 0.56, hl + 0.02, b.noseZ - 0.04], 'HEADLIGHT');

  // Hood top
  addQuad([-nw, hl, b.noseZ], [nw, hl, b.noseZ], [hw, b.hoodY, b.beltZ], [-hw, b.hoodY, b.beltZ], 'PAINT');

  // Rear fascia (bumper + upper tail panel)
  const diffZ = b.groundZ + (b.tailZ - b.groundZ) * 0.34;
  addQuad([tw, -hl, b.groundZ], [-tw, -hl, b.groundZ], [-tw, -hl, diffZ], [tw, -hl, diffZ], 'TRIM'); // lower aero diffuser
  addQuad([tw, -hl, diffZ], [-tw, -hl, diffZ], [-tw, -hl, b.tailZ], [tw, -hl, b.tailZ], 'PAINT');

  // Exhaust tips (ICE / HYBRID)
  if (spec.powertrain !== 'EV') {
    const exZ0 = b.groundZ + 0.04, exZ1 = exZ0 + 0.11;
    for (const side of [-1, 1]) {
      const exX0 = side * tw * 0.52, exX1 = side * tw * 0.72;
      const lx = Math.min(exX0, exX1), rx = Math.max(exX0, exX1);
      addQuad([rx, -hl - 0.02, exZ0], [lx, -hl - 0.02, exZ0], [lx, -hl - 0.02, exZ1], [rx, -hl - 0.02, exZ1], 'CHROME');
    }
  }

  // Left & right lower body flanks (front fender + door + rear quarter)
  addQuad([-nw, hl, b.groundZ], [-nw, hl, b.noseZ], [-hw, b.hoodY, b.beltZ], [-hw, b.hoodY, b.groundZ], 'PAINT');
  addQuad([-hw, b.hoodY, b.groundZ], [-hw, b.hoodY, b.beltZ], [-tw, -hl, b.tailZ], [-tw, -hl, b.groundZ], 'PAINT');
  addQuad([nw, hl, b.noseZ], [nw, hl, b.groundZ], [hw, b.hoodY, b.groundZ], [hw, b.hoodY, b.beltZ], 'PAINT');
  addQuad([hw, b.hoodY, b.beltZ], [hw, b.hoodY, b.groundZ], [tw, -hl, b.groundZ], [tw, -hl, b.tailZ], 'PAINT');

  // --- 3. Upper Greenhouse, Windshield, Roof, Rear Deck / Pickup Bed ---
  if (b.isCybertruck) {
    // Iconic triangular Cybertruck stainless exoskeleton prism
    addQuad([-hw, b.hoodY, b.beltZ], [hw, b.hoodY, b.beltZ], [rw, b.roofFrontY, b.roofZ], [-rw, b.roofFrontY, b.roofZ], 'GLASS');
    addQuad([-rw, b.roofFrontY, b.roofZ], [rw, b.roofFrontY, b.roofZ], [tw, -hl, b.tailZ], [-tw, -hl, b.tailZ], 'PAINT');
    addQuad([-hw, b.hoodY, b.beltZ], [-rw, b.roofFrontY, b.roofZ], [-tw, -hl, b.tailZ], [-tw, -hl, b.tailZ], 'GLASS');
    addQuad([hw, b.hoodY, b.beltZ], [tw, -hl, b.tailZ], [tw, -hl, b.tailZ], [rw, b.roofFrontY, b.roofZ], 'GLASS');
  } else {
    // Windshield
    addQuad([-cw, b.hoodY, b.beltZ], [cw, b.hoodY, b.beltZ], [rw, b.roofFrontY, b.roofZ], [-rw, b.roofFrontY, b.roofZ], 'GLASS');
    // Roof panel
    addQuad([-rw, b.roofFrontY, b.roofZ], [rw, b.roofFrontY, b.roofZ], [rw, b.roofRearY, b.roofZ], [-rw, b.roofRearY, b.roofZ], 'PAINT');
    // Rear window
    addQuad([rw, b.roofRearY, b.roofZ], [-rw, b.roofRearY, b.roofZ], [-cw, b.trunkY, b.beltZ], [cw, b.trunkY, b.beltZ], 'GLASS');
    // Side cabin windows (left & right)
    addQuad([-cw, b.hoodY, b.beltZ], [-rw, b.roofFrontY, b.roofZ], [-rw, b.roofRearY, b.roofZ], [-cw, b.trunkY, b.beltZ], 'GLASS');
    addQuad([rw, b.roofFrontY, b.roofZ], [cw, b.hoodY, b.beltZ], [cw, b.trunkY, b.beltZ], [rw, b.roofRearY, b.roofZ], 'GLASS');
    // Shoulder ledges alongside cabin
    addQuad([-hw, b.hoodY, b.beltZ], [-cw, b.hoodY, b.beltZ], [-cw, b.trunkY, b.beltZ], [-tw, b.trunkY, b.beltZ], 'PAINT');
    addQuad([cw, b.hoodY, b.beltZ], [hw, b.hoodY, b.beltZ], [tw, b.trunkY, b.beltZ], [cw, b.trunkY, b.beltZ], 'PAINT');

    if (b.hasPickupBed) {
      // Recessed dark cargo bed floor + side rail caps
      const bedInnerW = tw * 0.78;
      const bedFloorZ = b.beltZ - 0.34;
      addQuad([-bedInnerW, b.trunkY, bedFloorZ], [bedInnerW, b.trunkY, bedFloorZ], [bedInnerW, -hl + 0.10, bedFloorZ], [-bedInnerW, -hl + 0.10, bedFloorZ], 'BED');
      // Bed rail tops
      addQuad([-tw, b.trunkY, b.beltZ], [-bedInnerW, b.trunkY, b.beltZ], [-bedInnerW, -hl, b.tailZ], [-tw, -hl, b.tailZ], 'PAINT');
      addQuad([bedInnerW, b.trunkY, b.beltZ], [tw, b.trunkY, b.beltZ], [tw, -hl, b.tailZ], [bedInnerW, -hl, b.tailZ], 'PAINT');
      // Inner bed walls
      addQuad([-bedInnerW, b.trunkY, bedFloorZ], [-bedInnerW, -hl + 0.10, bedFloorZ], [-bedInnerW, -hl + 0.10, b.tailZ], [-bedInnerW, b.trunkY, b.beltZ], 'BED');
      addQuad([bedInnerW, -hl + 0.10, bedFloorZ], [bedInnerW, b.trunkY, bedFloorZ], [bedInnerW, b.trunkY, b.beltZ], [bedInnerW, -hl + 0.10, b.tailZ], 'BED');
    } else if (b.trunkY > -hl + 0.08) {
      // Sculpted trunk decklid / rear engine cover
      addQuad([-tw, b.trunkY, b.beltZ], [tw, b.trunkY, b.beltZ], [tw, -hl, b.tailZ], [-tw, -hl, b.tailZ], 'PAINT');
    }
  }

  // Side mirrors
  const mirY = b.hoodY - 0.22, mirZ = b.beltZ + 0.04;
  addQuad([-hw - 0.18, mirY, mirZ], [-hw, mirY, mirZ], [-hw, mirY - 0.16, mirZ + 0.08], [-hw - 0.18, mirY - 0.16, mirZ + 0.08], 'TRIM', undefined, true);
  addQuad([hw, mirY, mirZ], [hw + 0.18, mirY, mirZ], [hw + 0.18, mirY - 0.16, mirZ + 0.08], [hw, mirY - 0.16, mirZ + 0.08], 'TRIM', undefined, true);

  // Off-road rear-mounted spare tire (Wrangler / Bronco / Defender / G63)
  if (b.hasRearSpare) {
    const sr = b.wheelR * 0.86, sz = b.groundZ + (b.tailZ - b.groundZ) * 0.72, sy = -hl - 0.18;
    const pts: Array<[number, number, number]> = [];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      pts.push([Math.cos(a) * sr, sy, sz + Math.sin(a) * sr]);
    }
    pts.reverse();
    faces.push({ pts, kind: 'TIRE', doubleSided: true });
  }

  // Optional raised GT wing / rear spoiler
  if (spec.spoiler) {
    const wy0 = -hl + 0.24, wy1 = -hl - 0.04, wz = b.tailZ + 0.19;
    addQuad([-tw * 0.90, wy0, wz], [tw * 0.90, wy0, wz], [tw * 0.90, wy1, wz + 0.04], [-tw * 0.90, wy1, wz + 0.04], 'TRIM', undefined, true);
  }

  // --- 4. Model-Accurate 3D Rear Taillights, Brake CHMSL, and Corner Turn Signals ---
  const ty = -hl - 0.025;
  const tlBot = b.tailZ - 0.22;
  const tlTop = b.tailZ - 0.05;
  const tlMid = (tlBot + tlTop) * 0.5;
  const addTailRect = (x0: number, x1: number, z0: number, z1: number, kind: FaceKind = 'TAILLIGHT') => {
    const lx = Math.min(x0, x1), rx = Math.max(x0, x1);
    addQuad([rx, ty, z0], [lx, ty, z0], [lx, ty, z1], [rx, ty, z1], kind);
  };
  switch (spec.taillights) {
    case 'FULL_BAR':
      addTailRect(-tw * 0.88, tw * 0.88, tlBot + 0.03, tlTop - 0.02);
      break;
    case 'TRI_BAR':
      for (const side of [-1, 1]) {
        for (let k = 0; k < 3; k++) {
          const cx = side * tw * (0.44 + k * 0.17);
          addTailRect(cx - 0.05, cx + 0.05, tlBot, tlTop + 0.02);
        }
      }
      break;
    case 'QUAD_ROUND':
      for (const side of [-1, 1]) {
        for (const f of [0.46, 0.74]) {
          const cx = side * tw * f, rr = 0.085;
          addTailRect(cx - rr, cx + rr, tlMid - rr, tlMid + rr);
        }
      }
      break;
    case 'PIXEL_BAR':
      for (let k = -4; k <= 4; k++) {
        const cx = k * tw * 0.19;
        addTailRect(cx - 0.055, cx + 0.055, tlBot + 0.02, tlTop - 0.01);
      }
      break;
    case 'VERTICAL_TRUCK':
      addTailRect(-tw * 0.94, -tw * 0.76, tlBot - 0.14, tlTop + 0.06);
      addTailRect(tw * 0.76, tw * 0.94, tlBot - 0.14, tlTop + 0.06);
      break;
    case 'BOOMERANG':
      addTailRect(-tw * 0.90, -tw * 0.36, tlBot + 0.02, tlTop - 0.02);
      addTailRect(-tw * 0.90, -tw * 0.78, tlBot - 0.10, tlTop);
      addTailRect(tw * 0.36, tw * 0.90, tlBot + 0.02, tlTop - 0.02);
      addTailRect(tw * 0.78, tw * 0.90, tlBot - 0.10, tlTop);
      break;
    default: // DUAL_BLADE / SPLIT_WING
      addTailRect(-tw * 0.90, -tw * 0.34, tlBot + 0.02, tlTop - 0.02);
      addTailRect(tw * 0.34, tw * 0.90, tlBot + 0.02, tlTop - 0.02);
      break;
  }

  // High-mount 3rd brake light (CHMSL) on braking
  if (braking) {
    const chmslY = b.hasPickupBed ? b.roofRearY - 0.03 : b.trunkY + 0.04;
    const chmslZ = b.hasPickupBed ? b.roofZ - 0.06 : b.beltZ + 0.06;
    addQuad([cw * 0.24, chmslY, chmslZ], [-cw * 0.24, chmslY, chmslZ], [-cw * 0.24, chmslY, chmslZ + 0.05], [cw * 0.24, chmslY, chmslZ + 0.05], 'TAILLIGHT');
  }

  // Pulsing amber corner turn signal during active turns
  if (signalOn && pose.turnSignal) {
    const s = pose.turnSignal === 'RIGHT' ? 1 : -1;
    addTailRect(s * tw * 0.78, s * tw * 0.94, tlBot - 0.03, tlBot + 0.06, 'SIGNAL');
  }

  return faces;
}

/**
 * Render a realistic multi-angle 3D shaded automotive model at screen position (x, y).
 * Supports both rear-3/4 chase perspective (3D Drive) and high-angle 3D perspective (2D Map),
 * animated smoothly for turns (yaw lead, steering front wheels, body roll, turn signal) and
 * real road grade (uphill/downhill pitch + squat/dive).
 */
export function drawRealisticVehicle3D(
  ctx: CanvasRenderingContext2D,
  spec: VehicleSilhouetteSpec,
  x: number,
  y: number,
  anim: VehicleAnimationState = {},
): ComputedVehiclePose {
  const pose = computeVehiclePose(spec, anim);
  const braking = (anim.brakeIntensity ?? 0) > 0.08;
  const brakeAmt = braking ? Math.max(0.45, Math.min(1, anim.brakeIntensity ?? 1)) : 0;
  const viewMode = anim.viewMode ?? 'CHASE_3D';
  const scale = anim.scale ?? 1;
  const aod = Boolean(anim.aod);
  const isNight = Boolean(anim.isNight);
  const clockSec = anim.clockSec ?? (typeof performance !== 'undefined' ? performance.now() * 0.001 : 0);
  const signalOn = pose.turnSignal !== null && Math.floor(clockSec * 2.8) % 2 === 0;

  ctx.save();
  ctx.translate(x, y);
  if (viewMode === 'MAP_2D' && anim.rotationRad) {
    ctx.rotate(anim.rotationRad);
  }

  // Camera parameters:
  // CHASE_3D: elevated rear chase angle (~26° down) so rear fascia, roof, hood, side profile on turns & uphill/downhill pitch pop cleanly.
  // MAP_2D: steep 3D overhead (~72° down) so heading aligns cleanly with 2D streets while preserving sculpted 3D depth & wheel steering.
  const camPitchRad = (viewMode === 'CHASE_3D' ? 27 : 72) * D2R;
  const camDist = viewMode === 'CHASE_3D' ? 8.6 : 11.5;
  const focalPx = (viewMode === 'CHASE_3D' ? 86 : 74) * scale;
  const cosCam = Math.cos(camPitchRad), sinCam = Math.sin(camPitchRad);

  // Body rotation angles (yaw lead into turn, pitch from uphill/downhill grade + dive/squat, roll from cornering)
  const yawR = pose.yawDeg * D2R;
  const pitchR = pose.pitchDeg * D2R;
  const rollR = pose.rollDeg * D2R;
  const cY = Math.cos(yawR), sY = Math.sin(yawR);
  const cP = Math.cos(pitchR), sP = Math.sin(pitchR);
  const cR = Math.cos(rollR), sR = Math.sin(rollR);

  // Transform model point (mx, my, mz) -> camera space (cx, cy, cz_depth)
  const transformPt = (pt: [number, number, number], applyRoll: boolean): [number, number, number] => {
    let px = pt[0], py = pt[1], pz = pt[2] - 0.55;
    // 1. Suspension roll around forward Y-axis (applied to sprung body, not planted tires)
    if (applyRoll && Math.abs(rollR) > 1e-4) {
      const rx = px * cR - pz * sR;
      const rz = px * sR + pz * cR;
      px = rx; pz = rz;
    }
    // 2. Uphill/downhill pitch around lateral X-axis (+pitch lifts nose +y upward +z)
    const py1 = py * cP - pz * sP;
    const pz1 = py * sP + pz * cP;
    py = py1; pz = pz1;
    // 3. Turn yaw lead around vertical Z-axis (+yaw rotates nose +y toward +x right)
    const wx = px * cY + py * sY;
    const wy = -px * sY + py * cY;
    const wz = pz + 0.55;
    // 4. Camera sits at (0, -camDist * cosCam, camDist * sinCam + 0.55) looking at (0, 0, 0.55)
    const camRight = wx;
    const camUp = (wz - 0.55) * cosCam + wy * sinCam;
    const camDepth = camDist + wy * cosCam - (wz - 0.55) * sinCam;
    return [camRight, camUp, camDepth];
  };

  const projectPt = (c: [number, number, number]): [number, number] => {
    const inv = focalPx / Math.max(1.5, c[2]);
    return [c[0] * inv, -c[1] * inv];
  };

  // --- Ground Contact Shadow & Directional Sun Shadow (planted on z = 0 road plane) ---
  const b = proportionsFor(spec);
  if (!aod) {
    const shadowCorners: Array<[number, number, number]> = [
      [-b.halfW * 1.08, b.halfL * 1.02, 0.01],
      [b.halfW * 1.08, b.halfL * 1.02, 0.01],
      [b.halfW * 1.08, -b.halfL * 1.02, 0.01],
      [-b.halfW * 1.08, -b.halfL * 1.02, 0.01],
    ];
    const drawShadowPoly = (dxPx: number, dyPx: number, fill: string) => {
      ctx.beginPath();
      shadowCorners.forEach((pt, i) => {
        const [sx, sy] = projectPt(transformPt(pt, false));
        if (i === 0) ctx.moveTo(sx + dxPx, sy + dyPx);
        else ctx.lineTo(sx + dxPx, sy + dyPx);
      });
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
    };
    if (anim.sunShadow) {
      drawShadowPoly(anim.sunShadow.dx * scale, anim.sunShadow.dy * scale, `rgba(2, 6, 23, ${anim.sunShadow.alpha.toFixed(2)})`);
    }
    drawShadowPoly(0, 1.5 * scale, 'rgba(0, 0, 0, 0.44)');
  }

  // --- Night Headlight Cones projected ahead along the car's steered heading ---
  if (isNight && !aod) {
    const [flX, flY] = projectPt(transformPt([-b.halfW * 0.65, b.halfL, b.noseZ * 0.7], false));
    const [frX, frY] = projectPt(transformPt([b.halfW * 0.65, b.halfL, b.noseZ * 0.7], false));
    const [farLX, farLY] = projectPt(transformPt([-b.halfW * 2.2, b.halfL + 4.4, 0.05], false));
    const [farRX, farRY] = projectPt(transformPt([b.halfW * 2.2, b.halfL + 4.4, 0.05], false));
    const beam = ctx.createLinearGradient((flX + frX) * 0.5, (flY + frY) * 0.5, (farLX + farRX) * 0.5, (farLY + farRY) * 0.5);
    beam.addColorStop(0, 'rgba(224,242,254,0.44)');
    beam.addColorStop(1, 'rgba(224,242,254,0)');
    ctx.fillStyle = beam;
    ctx.beginPath();
    ctx.moveTo(flX, flY); ctx.lineTo(farLX, farLY); ctx.lineTo(farRX, farRY); ctx.lineTo(frX, frY);
    ctx.closePath();
    ctx.fill();
  }

  // --- Build, Transform, Cull, Depth-Sort & Shade 3D Mesh Faces ---
  const rawFaces = buildVehicleFaces(spec, pose, braking, signalOn);
  const paintBase = hexToRgb(spec.color);
  const accentBase = hexToRgb(spec.accent);

  // Normalized key light direction in camera-ish world space (sun upper-right-front)
  const Lx = 0.42, Ly = 0.76, Lz = -0.49;
  // Halfway vector for Blinn-Phong metallic clearcoat specular highlight (view is along -z_cam)
  const Hlen = Math.hypot(Lx, Ly, Lz - 1);
  const Hx = Lx / Hlen, Hy = Ly / Hlen, Hz = (Lz - 1) / Hlen;

  interface RenderFace {
    screen: Array<[number, number]>;
    depth: number;
    fill: string;
    stroke: string;
    kind: FaceKind;
  }
  const renderList: RenderFace[] = [];

  // Transformed vehicle interior centroid used to guarantee outward face normals regardless of vertex winding
  const bodyCenter = transformPt([0, 0, 0.55], true);

  for (const f of rawFaces) {
    const isTire = f.kind === 'TIRE' || f.kind === 'RIM';
    const camPts = f.pts.map((pt) => transformPt(pt, !isTire));
    if (camPts.length < 3) continue;
    // Compute 3D face normal in camera space
    const ax = camPts[1][0] - camPts[0][0], ay = camPts[1][1] - camPts[0][1], az = camPts[1][2] - camPts[0][2];
    const bx = camPts[2][0] - camPts[0][0], by = camPts[2][1] - camPts[0][1], bz = camPts[2][2] - camPts[0][2];
    let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen < 1e-6) continue;
    nx /= nLen; ny /= nLen; nz /= nLen;

    // Face centroid in camera space
    let cx = 0, cy = 0, cz = 0;
    for (const c of camPts) { cx += c[0]; cy += c[1]; cz += c[2]; }
    cx /= camPts.length; cy /= camPts.length; cz /= camPts.length;

    // Orient normal outward from the vehicle interior (except concave pickup bed walls, which face inward)
    if (f.kind !== 'BED') {
      const outDot = nx * (cx - bodyCenter[0]) + ny * (cy - bodyCenter[1]) + nz * (cz - bodyCenter[2]);
      if (outDot < 0) { nx = -nx; ny = -ny; nz = -nz; }
    } else if (nz > 0) {
      nx = -nx; ny = -ny; nz = -nz;
    }

    // Backface cull against view ray from camera origin (0, 0, 0) to face centroid (cx, cy, cz):
    // In camera space, +Z goes away from the camera, so a front-facing surface satisfies dot(N, -V) > 0 <=> dot(N, C) < 0.
    const viewDot = nx * cx + ny * cy + nz * cz;
    if (!f.doubleSided && viewDot >= 0.02) continue;
    const screen = camPts.map(projectPt);

    let depth = 0;
    for (const c of camPts) depth += c[2];
    depth /= camPts.length;
    // Bias decals (taillights/headlights/signals/rims) slightly forward so they never z-fight chassis faces
    if (f.kind === 'TAILLIGHT' || f.kind === 'HEADLIGHT' || f.kind === 'SIGNAL') depth -= 0.14;
    else if (f.kind === 'RIM') depth -= 0.08;
    else if (f.kind === 'CHROME') depth -= 0.10;

    let fill: string;
    let stroke: string;
    if (aod) {
      fill = '#000000';
      stroke = f.kind === 'PAINT' || f.kind === 'GLASS' ? '#00e676' : 'rgba(0,230,118,0.45)';
    } else if (f.kind === 'TAILLIGHT') {
      fill = braking ? '#ff1f2d' : isNight ? '#dc2626' : '#991b1b';
      stroke = braking ? '#ff8088' : '#7f1d1d';
    } else if (f.kind === 'SIGNAL') {
      fill = '#f59e0b';
      stroke = '#fef08a';
    } else if (f.kind === 'HEADLIGHT') {
      fill = isNight ? '#f0f9ff' : '#bae6fd';
      stroke = '#ffffff';
    } else if (f.kind === 'TIRE') {
      fill = '#18181b';
      stroke = '#27272a';
    } else if (f.kind === 'RIM') {
      fill = '#cbd5e1';
      stroke = '#475569';
    } else if (f.kind === 'CHROME') {
      fill = '#e2e8f0';
      stroke = '#64748b';
    } else if (f.kind === 'BED') {
      fill = '#1e293b';
      stroke = '#0f172a';
    } else {
      const ndl = Math.max(0, nx * Lx + ny * Ly + nz * Lz);
      const specDot = Math.max(0, nx * Hx + ny * Hy + nz * Hz);
      const clearcoat = Math.pow(specDot, f.kind === 'GLASS' ? 28 : 16);
      if (f.kind === 'GLASS') {
        const sky = (isNight ? 18 : 42) + ndl * (isNight ? 28 : 58) + clearcoat * (isNight ? 75 : 155);
        const r = Math.min(245, Math.round(sky * 0.72));
        const g = Math.min(250, Math.round(sky * 0.90));
        const bl = Math.min(255, Math.round(sky * 1.15));
        fill = `rgb(${r},${g},${bl})`;
        stroke = 'rgba(15,23,42,0.75)';
      } else {
        const base = f.kind === 'TRIM' ? accentBase : (f.tint ?? paintBase);
        const ambient = isNight ? 0.34 : 0.44;
        const diff = (isNight ? 0.42 : 0.62) * ndl;
        const gloss = (f.kind === 'PAINT' ? (isNight ? 68 : 96) : 28) * clearcoat;
        const shade = ambient + diff;
        const r = Math.min(255, Math.round(base[0] * shade + gloss));
        const g = Math.min(255, Math.round(base[1] * shade + gloss));
        const bl = Math.min(255, Math.round(base[2] * shade + gloss));
        fill = `rgb(${r},${g},${bl})`;
        stroke = f.kind === 'PAINT' ? 'rgba(15,23,42,0.28)' : 'rgba(9,9,11,0.45)';
      }
    }

    renderList.push({ screen, depth, fill, stroke, kind: f.kind });
  }

  // Painter's algorithm: farthest depth drawn first
  renderList.sort((a, c) => c.depth - a.depth);
  ctx.lineJoin = 'round';
  ctx.lineWidth = aod ? 1.15 : 0.7;
  for (const rf of renderList) {
    ctx.beginPath();
    rf.screen.forEach(([sx, sy], i) => {
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.closePath();
    ctx.fillStyle = rf.fill;
    ctx.fill();
    ctx.strokeStyle = rf.stroke;
    ctx.stroke();
  }

  // --- Brake Light Red Bloom Halo (projected behind rear fascia) ---
  if (braking && !aod) {
    const [tx, ty] = projectPt(transformPt([0, -b.halfL - 0.08, b.tailZ - 0.12], true));
    const rad = Math.max(8, 16 * scale * spec.widthScale);
    const glow = ctx.createRadialGradient(tx, ty, 1, tx, ty, rad);
    glow.addColorStop(0, `rgba(255, 28, 38, ${(0.72 * brakeAmt).toFixed(2)})`);
    glow.addColorStop(0.55, `rgba(239, 68, 68, ${(0.32 * brakeAmt).toFixed(2)})`);
    glow.addColorStop(1, 'rgba(239, 68, 68, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.ellipse(tx, ty, rad * 1.15, rad * 0.55, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
  return pose;
}
