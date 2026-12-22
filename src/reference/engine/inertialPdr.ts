import { destinationPoint, haversineKm } from './continentalRouter';
import { StrideCalibration, TrekWaypoint } from '../types/navigation';

export interface StepEventPayload {
  timestamp: number;
  dynamicPeakMps2: number;
  estimatedStepMeters: number;
  instantCadenceSpm: number;
}

type StepListener = (payload: StepEventPayload) => void;
type HeadingListener = (headingDeg: number) => void;

/**
 * Wrist-Mounted Inertial Pedestrian Dead Reckoning (PDR) Sensor Engine
 * Optimized for Apple Watch Series 6 (S6) and Ultra 1 (S8) MEMS accelerometers.
 * Zero dynamic array allocation in the 50-100Hz motion callback hot path!
 */
export class InertialPdrSensor {
  private gravityEma = 9.81;
  private smoothDyn = 0;
  private lastStepTs = 0;
  private stepWindowMax = -99;
  private stepWindowMin = 99;
  private armedForPeak = false;
  private active = false;

  private stepListeners = new Set<StepListener>();
  private headingListeners = new Set<HeadingListener>();

  // Calibrated baseline stride length in meters
  private baseStrideMeters = 0.75;

  setBaseStrideMeters(m: number): void {
    if (Number.isFinite(m) && m >= 0.3 && m <= 1.8) {
      this.baseStrideMeters = m;
    }
  }

  onStep(fn: StepListener): () => void {
    this.stepListeners.add(fn);
    return () => this.stepListeners.delete(fn);
  }

  onHeading(fn: HeadingListener): () => void {
    this.headingListeners.add(fn);
    return () => this.headingListeners.delete(fn);
  }

  /**
   * Requests watchOS 26 / iOS WebKit sensor consent inside a user tap gesture.
   */
  async requestAppleWatchSensorPermissions(): Promise<'GRANTED' | 'UNAVAILABLE'> {
    let granted = false;
    try {
      const dm = DeviceMotionEvent as unknown as {
        requestPermission?: () => Promise<'granted' | 'denied'>;
      };
      if (typeof dm?.requestPermission === 'function') {
        const res = await dm.requestPermission();
        granted = res === 'granted';
      } else if (typeof window !== 'undefined' && 'DeviceMotionEvent' in window) {
        granted = true;
      }

      const doEvt = DeviceOrientationEvent as unknown as {
        requestPermission?: () => Promise<'granted' | 'denied'>;
      };
      if (typeof doEvt?.requestPermission === 'function') {
        await doEvt.requestPermission().catch(() => 'denied');
      }
    } catch {
      granted = false;
    }

    if (granted) {
      this.startHardwareListeners();
      return 'GRANTED';
    }
    return 'UNAVAILABLE';
  }

  startHardwareListeners(): void {
    if (this.active || typeof window === 'undefined') return;
    this.active = true;
    window.addEventListener('devicemotion', this.handleDeviceMotion, { passive: true });
    window.addEventListener('deviceorientation', this.handleDeviceOrientation, { passive: true });
  }

  stopHardwareListeners(): void {
    if (!this.active || typeof window === 'undefined') return;
    this.active = false;
    window.removeEventListener('devicemotion', this.handleDeviceMotion);
    window.removeEventListener('deviceorientation', this.handleDeviceOrientation);
  }

  /**
   * Allows manual or field-testbench step injection when testing indoors or without IMU
   */
  injectSimulatedStep(intensityMps2 = 2.35): void {
    const now = performance.now();
    const dtSec = this.lastStepTs > 0 ? (now - this.lastStepTs) / 1000 : 0.56;
    this.lastStepTs = now;
    const cadence = dtSec > 0.2 && dtSec < 4.0 ? Math.round(60 / dtSec) : 106;
    const payload: StepEventPayload = {
      timestamp: now,
      dynamicPeakMps2: intensityMps2,
      estimatedStepMeters: this.baseStrideMeters,
      instantCadenceSpm: Math.min(185, Math.max(45, cadence)),
    };
    this.stepListeners.forEach((cb) => cb(payload));
  }

  private handleDeviceMotion = (e: DeviceMotionEvent): void => {
    const acc = e.accelerationIncludingGravity;
    if (!acc || acc.x === null || acc.y === null || acc.z === null) return;

    const mag = Math.sqrt(acc.x * acc.x + acc.y * acc.y + acc.z * acc.z);
    // Track slow gravity vector orientation (0.92 EMA)
    this.gravityEma = 0.92 * this.gravityEma + 0.08 * mag;
    const rawDyn = mag - this.gravityEma;
    // 3-tap style IIR smoothing to suppress wrist jitter
    this.smoothDyn = 0.65 * this.smoothDyn + 0.35 * rawDyn;

    if (this.smoothDyn > this.stepWindowMax) this.stepWindowMax = this.smoothDyn;
    if (this.smoothDyn < this.stepWindowMin) this.stepWindowMin = this.smoothDyn;

    const now = performance.now();
    // Arm detector when footstrike upward/forward surge crosses +1.18 m/s^2
    if (this.smoothDyn > 1.18 && now - this.lastStepTs > 310) {
      this.armedForPeak = true;
    }

    // Fire step on zero/trough crossing after peak
    if (this.armedForPeak && this.smoothDyn < 0.35) {
      this.armedForPeak = false;
      const dtSec = this.lastStepTs > 0 ? (now - this.lastStepTs) / 1000 : 0.58;
      this.lastStepTs = now;

      const swing = Math.max(0.8, Math.min(12, this.stepWindowMax - this.stepWindowMin));
      // Weinberg fourth-root swing modulation anchored to calibrated baseStrideMeters
      const weinbergRatio = Math.pow(swing / 2.6, 0.25);
      const stepMeters = Math.max(
        0.38,
        Math.min(1.45, this.baseStrideMeters * (0.75 + 0.25 * weinbergRatio))
      );

      this.stepWindowMax = -99;
      this.stepWindowMin = 99;

      const cadence = dtSec > 0.25 && dtSec < 3.5 ? Math.round(60 / dtSec) : 104;
      const payload: StepEventPayload = {
        timestamp: now,
        dynamicPeakMps2: Math.round(swing * 100) / 100,
        estimatedStepMeters: stepMeters,
        instantCadenceSpm: Math.min(190, Math.max(40, cadence)),
      };
      this.stepListeners.forEach((cb) => cb(payload));
    }
  };

  private handleDeviceOrientation = (e: DeviceOrientationEvent): void => {
    // Safari / watchOS WebKit exposes webkitCompassHeading (degrees clockwise from Magnetic North)
    const wkHeading = (e as unknown as { webkitCompassHeading?: number }).webkitCompassHeading;
    let heading: number | null = null;
    if (typeof wkHeading === 'number' && Number.isFinite(wkHeading)) {
      heading = (wkHeading + 360) % 360;
    } else if (typeof e.alpha === 'number' && Number.isFinite(e.alpha)) {
      heading = (360 - e.alpha) % 360;
    }
    if (heading !== null) {
      this.headingListeners.forEach((cb) => cb(Math.round(heading!)));
    }
  };
}

/**
 * Computes updated calibration from either:
 * 1) Prompted Step Count (e.g. 20 steps over known or stature-derived distance)
 * 2) Arbitrary Known Distance between two physical points (records steps + duration)
 */
export function finalizeCalibrationRun(params: {
  protocol: 'STEPS_20' | 'KNOWN_DISTANCE';
  stepsRecorded: number;
  elapsedSeconds: number;
  knownDistanceMeters: number;
}): StrideCalibration {
  const safeDist = Math.max(2, params.knownDistanceMeters);
  const safeSec = Math.max(1, params.elapsedSeconds);
  const safeSteps = Math.max(1, params.stepsRecorded);

  // If accelerometer counted steps, derive true stride length = distance / steps
  const hasRealSteps = params.stepsRecorded >= 3;
  const strideLengthM = hasRealSteps
    ? Math.max(0.38, Math.min(1.55, safeDist / safeSteps))
    : 0.76;

  const calibratedSpeedMps = Math.max(0.35, Math.min(4.8, safeDist / safeSec));
  const cadenceSpm = hasRealSteps
    ? Math.round((safeSteps / safeSec) * 60)
    : Math.round((calibratedSpeedMps / strideLengthM) * 60);

  return {
    isCalibrated: true,
    protocol: params.protocol,
    strideLengthM: Math.round(strideLengthM * 1000) / 1000,
    calibratedSpeedMps: Math.round(calibratedSpeedMps * 100) / 100,
    cadenceSpm: Math.max(45, Math.min(195, cadenceSpm)),
    referenceSteps: params.stepsRecorded,
    referenceDistanceM: Math.round(safeDist * 10) / 10,
    lastCalibratedAt: Date.now(),
    confidencePct: hasRealSteps ? 91 : 82,
  };
}

/**
 * Propagates Dead-Reckoned Coordinates by 1 step or pace delta along current heading
 */
export function propagateDeadReckoning(
  lat: number,
  lon: number,
  distanceMeters: number,
  headingDeg: number,
  currentDriftM: number,
  isCalibrated: boolean
): { lat: number; lon: number; newDriftM: number } {
  const next = destinationPoint(lat, lon, distanceMeters, headingDeg);
  // Calibrated PDR accumulates ~3.2% CEP drift; uncalibrated ~6.8%
  const driftRate = isCalibrated ? 0.032 : 0.068;
  return {
    lat: next.lat,
    lon: next.lon,
    newDriftM: Math.min(1500, Math.round((currentDriftM + distanceMeters * driftRate) * 10) / 10),
  };
}

/**
 * Visual Landmark Waypoint "CHECK" Fix Correction:
 * Snaps user position to the checked landmark (River, Valley, Peak, Cairn, Structure),
 * zeroes inertial drift back to ±2m, and refines stride calibration using real ground truth!
 */
export function applyLandmarkCheckInFix(params: {
  checkedWaypoint: TrekWaypoint;
  previousCheckedWaypoint: TrekWaypoint | null;
  stepsSinceLastFix: number;
  currentCalibration: StrideCalibration;
}): {
  snappedLat: number;
  snappedLon: number;
  snappedEle: number;
  resetDriftM: number;
  refinedCalibration: StrideCalibration;
} {
  const { checkedWaypoint, previousCheckedWaypoint, stepsSinceLastFix, currentCalibration } = params;

  let refined = { ...currentCalibration };
  if (previousCheckedWaypoint && stepsSinceLastFix >= 10) {
    const groundDistM =
      haversineKm(
        previousCheckedWaypoint.lat,
        previousCheckedWaypoint.lon,
        checkedWaypoint.lat,
        checkedWaypoint.lon
      ) * 1000;

    if (groundDistM >= 8 && groundDistM <= 25000) {
      const observedStride = groundDistM / stepsSinceLastFix;
      if (observedStride >= 0.38 && observedStride <= 1.48) {
        const blendedStride =
          currentCalibration.strideLengthM * 0.72 + observedStride * 0.28;
        refined = {
          ...currentCalibration,
          isCalibrated: true,
          strideLengthM: Math.round(blendedStride * 1000) / 1000,
          confidencePct: Math.min(97, currentCalibration.confidencePct + 2),
        };
      }
    }
  }

  return {
    snappedLat: checkedWaypoint.lat,
    snappedLon: checkedWaypoint.lon,
    snappedEle: checkedWaypoint.ele,
    resetDriftM: 2.0,
    refinedCalibration: refined,
  };
}
