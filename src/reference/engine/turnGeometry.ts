export const MIN_TURN_DEFLECTION_RAD = 10 * Math.PI / 180;
const LANE_WIDTH_M = 3.4;
/** Within-lane apex lateral margin for a ~1.9 m vehicle inside a single 3.4 m lane (center to inside paint). */
const SINGLE_LANE_APEX_M = 0.75;
const MAX_ADVISORY_SAVED_M = 25;

export interface InsideLaneCurveResult { savedM: number; diameterM: number; slopeReductionM: number; lateralOffsetM?: number }

/** Modeled lateral distance across directional lanes (outside-lane center to inside-lane center). */
export function insideLaneOffsetM(directionalLanes: number): number {
  if (!Number.isInteger(directionalLanes) || directionalLanes < 1 || directionalLanes > 12) return 0;
  return LANE_WIDTH_M * Math.max(0, directionalLanes - 1);
}

/**
 * Lateral shift from carriageway centreline to the inside lane centre (multi-lane) or inside edge margin (1 lane):
 *  - 1 lane:  0.75 m (within-lane apex room; a car CANNOT shift 3.4 m inside a single 3.4 m lane!)
 *  - 2 lanes: 1.70 m ((2 - 1)/2 × 3.4 m)
 *  - 3 lanes: 3.40 m ((3 - 1)/2 × 3.4 m)
 *  - 4 lanes: 5.10 m ((4 - 1)/2 × 3.4 m)
 */
export function centerlineToInsideOffsetM(directionalLanes: number): number {
  if (!Number.isFinite(directionalLanes) || directionalLanes < 1) return 0;
  const clamped = Math.min(12, Math.floor(directionalLanes));
  if (clamped === 1) return SINGLE_LANE_APEX_M;
  return ((clamped - 1) * 0.5) * LANE_WIDTH_M;
}

/** Advisory slope-adjusted 3D helical curve geometry; never modifies guidance or odometer readings. */
export function insideLane3dCurveSaved(
  arcLengthM: number, deflectionDeg: number, riseM: number, directionalLanes = 1
): InsideLaneCurveResult {
  const theta = Math.abs(deflectionDeg) * Math.PI / 180;
  if (![arcLengthM, theta, riseM, directionalLanes].every(Number.isFinite) ||
    arcLengthM <= 0 || theta < MIN_TURN_DEFLECTION_RAD || directionalLanes < 1) {
    return { savedM: 0, diameterM: 0, slopeReductionM: 0, lateralOffsetM: 0 };
  }
  const radius = arcLengthM / theta;
  const diameterM = radius * 2;
  const lateralOffsetM = Math.min(centerlineToInsideOffsetM(directionalLanes), radius * 0.65);
  const innerLength = Math.max(0, radius - lateralOffsetM) * theta;
  const flatSaved = Math.max(0, arcLengthM - innerLength);
  const threeDimensionalSaved = Math.max(0, Math.hypot(arcLengthM, riseM) - Math.hypot(innerLength, riseM));
  const savedM = Math.min(MAX_ADVISORY_SAVED_M, threeDimensionalSaved);
  return { savedM, diameterM, slopeReductionM: Math.max(0, Math.min(MAX_ADVISORY_SAVED_M, flatSaved) - savedM), lateralOffsetM };
}

/** Directional lane count only; absent or inconsistent tags produce no inferred value. */
export function insideLaneArcSavedFromTagM(deflectionDeg: number, turnLanes?: string | number): number {
  if (!Number.isFinite(deflectionDeg) || turnLanes === undefined || turnLanes === null) return 0;
  const count = typeof turnLanes === 'number' ? turnLanes : turnLanes.split('|').length;
  if (!Number.isInteger(count) || count < 2 || count > 12) return 0;
  return Math.min(MAX_ADVISORY_SAVED_M, insideLaneOffsetM(count) * Math.abs(deflectionDeg) * Math.PI / 180);
}
export function insideLaneArcSavedM(deflectionDeg: number, turnLanes?: string | number): number {
  return insideLaneArcSavedFromTagM(deflectionDeg, turnLanes);
}
