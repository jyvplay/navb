/**
 * GPS + linear-accelerometer evidence for a low-acceleration Eco Glide window.
 * This is NOT an engine-throttle sensor and cannot prove that an engine is
 * disconnected. It records only route distance/time while a mapped advisory,
 * a fresh accurate GPS fix, and watchOS DeviceMotion linear acceleration agree.
 */
export type GlideSensorStatus = 'OFF' | 'REQUESTING' | 'LISTENING' | 'ACTIVE' | 'MOTION_ONLY' | 'DENIED' | 'UNAVAILABLE';

export interface GlideEvidenceSnapshot {
  status: GlideSensorStatus;
  sensorSource: 'LINEAR_ACCEL' | 'GRAVITY_ONLY' | 'NONE';
  linearAccelerationMps2: number | null;
  lastMotionAgeMs: number | null;
  recording: boolean;
  sessionDistanceM: number;
  sessionTimeSec: number;
  totalDistanceM: number;
  totalTimeSec: number;
  message: string;
}

export interface GlideGpsSample {
  fixTimestampMs: number;
  alongKm: number;
  speedMps: number;
  accuracyM: number;
  coastAdvisory: boolean;
  liveGps: boolean;
  simulated: boolean;
  observedAtMs?: number;
}

const STORAGE_KEY = 'watchnav.glide-evidence.v1';
const MAX_ACCURACY_M = 25;
const MAX_MOTION_AGE_MS = 1250;
const MAX_LINEAR_ACCEL_MPS2 = 0.48;
const MIN_SPEED_MPS = 4;
const CONFIRM_WINDOW_SEC = 3;

function storedTotals(): { distanceM: number; timeSec: number } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw || raw.length > 300) return { distanceM: 0, timeSec: 0 };
    const value = JSON.parse(raw) as { distanceM?: unknown; timeSec?: unknown };
    const distanceM = Number(value.distanceM), timeSec = Number(value.timeSec);
    return Number.isFinite(distanceM) && distanceM >= 0 && Number.isFinite(timeSec) && timeSec >= 0
      ? { distanceM, timeSec } : { distanceM: 0, timeSec: 0 };
  } catch { return { distanceM: 0, timeSec: 0 }; }
}

export class GlideEvidenceTracker {
  private status: GlideSensorStatus = 'OFF';
  private source: GlideEvidenceSnapshot['sensorSource'] = 'NONE';
  private linearAcceleration: number | null = null;
  private lastMotionAt = 0;
  private lastEmitAt = 0;
  private previousGravity: [number, number, number] | null = null;
  private lastGpsFixTimestamp = -1;
  private lastGpsAlongKm: number | null = null;
  private lastGpsAt = 0;
  private pendingDistanceM = 0;
  private pendingTimeSec = 0;
  private coastWindowConfirmed = false;
  private confirmedSessionDistanceM = 0;
  private confirmedSessionTimeSec = 0;
  private totals = storedTotals();
  private listener: ((snapshot: GlideEvidenceSnapshot) => void) | null = null;

  subscribe(listener: (snapshot: GlideEvidenceSnapshot) => void): () => void {
    this.listener = listener;
    listener(this.snapshot());
    return () => { if (this.listener === listener) this.listener = null; };
  }

  snapshot(now = this.clock()): GlideEvidenceSnapshot {
    const age = this.lastMotionAt > 0 ? Math.max(0, now - this.lastMotionAt) : null;
    const status = this.status === 'LISTENING' && age !== null && age <= MAX_MOTION_AGE_MS && this.source === 'LINEAR_ACCEL'
      ? 'ACTIVE' : this.status === 'LISTENING' && age !== null && age <= MAX_MOTION_AGE_MS && this.source === 'GRAVITY_ONLY'
        ? 'MOTION_ONLY' : this.status;
    const message = status === 'ACTIVE' ? 'Linear accelerometer samples received; GPS + mapped coast advisory required to count.'
      : status === 'MOTION_ONLY' ? 'Motion events received, but linear acceleration is unavailable; glide distance is not counted.'
        : status === 'LISTENING' ? 'Waiting for accelerometer samples. Move the watch gently.'
          : status === 'DENIED' ? 'Motion permission denied. Enable motion access in browser settings.'
            : status === 'UNAVAILABLE' ? 'DeviceMotionEvent or permission is unavailable in this browser.'
              : status === 'REQUESTING' ? 'Requesting motion permission…' : 'Accelerometer coast verification is off.';
    return {
      status, sensorSource: this.source, linearAccelerationMps2: age !== null && age <= MAX_MOTION_AGE_MS && this.source === 'LINEAR_ACCEL' ? this.linearAcceleration : null,
      lastMotionAgeMs: age, recording: this.confirmedSessionTimeSec > 0 && this.lastGpsAt > 0 && now - this.lastGpsAt < 6000,
      sessionDistanceM: this.confirmedSessionDistanceM, sessionTimeSec: this.confirmedSessionTimeSec,
      totalDistanceM: this.totals.distanceM, totalTimeSec: this.totals.timeSec, message,
    };
  }

  /** Call synchronously from a user tap: iOS/watchOS WebKit requires permission in-gesture. */
  async enable(): Promise<GlideSensorStatus> {
    if (typeof window === 'undefined' || !('DeviceMotionEvent' in window)) {
      this.status = 'UNAVAILABLE'; this.emit(true); return this.status;
    }
    if (this.status === 'LISTENING' || this.status === 'ACTIVE' || this.status === 'MOTION_ONLY') return this.status;
    this.status = 'REQUESTING'; this.emit(true);
    const ctor = window.DeviceMotionEvent as typeof DeviceMotionEvent & { requestPermission?: () => Promise<'granted' | 'denied'> };
    try {
      if (typeof ctor.requestPermission === 'function' && await ctor.requestPermission() !== 'granted') {
        this.status = 'DENIED'; this.emit(true); return this.status;
      }
      window.addEventListener('devicemotion', this.onMotion, { passive: true });
      this.status = 'LISTENING'; this.emit(true);
    } catch {
      this.status = 'DENIED'; this.emit(true);
    }
    return this.status;
  }

  disable(): void {
    if (typeof window !== 'undefined') window.removeEventListener('devicemotion', this.onMotion);
    this.status = 'OFF'; this.source = 'NONE'; this.linearAcceleration = null; this.lastMotionAt = 0;
    this.resetCandidate(); this.lastGpsAlongKm = null; this.lastGpsAt = 0; this.emit(true);
  }

  dispose(): void {
    if (typeof window !== 'undefined') window.removeEventListener('devicemotion', this.onMotion);
    this.listener = null;
  }

  private clock(): number { return typeof performance !== 'undefined' ? performance.now() : Date.now(); }

  private onMotion = (event: DeviceMotionEvent): void => {
    const acceleration = event.acceleration;
    if (acceleration && Number.isFinite(acceleration.x) && Number.isFinite(acceleration.y) && Number.isFinite(acceleration.z)) {
      this.ingestLinearAcceleration(acceleration.x!, acceleration.y!, acceleration.z!, this.clock());
      return;
    }
    // Gravity-inclusive readings confirm that motion events exist, but their
    // orientation/gravity ambiguity is deliberately insufficient to count glides.
    const g = event.accelerationIncludingGravity;
    if (g && Number.isFinite(g.x) && Number.isFinite(g.y) && Number.isFinite(g.z)) {
      const now = this.clock(), next: [number, number, number] = [g.x!, g.y!, g.z!];
      if (!this.previousGravity) this.previousGravity = next;
      const dt = this.lastMotionAt > 0 ? Math.max(0.01, (now - this.lastMotionAt) / 1000) : 0.04;
      const alpha = 1 - Math.exp(-dt / 1.1);
      const residual = next.map((value, i) => value - (this.previousGravity![i] += alpha * (value - this.previousGravity![i])));
      this.source = 'GRAVITY_ONLY'; this.linearAcceleration = Math.hypot(...residual); this.lastMotionAt = now;
      this.resetCandidate(); this.emit();
    }
  };

  /** Explicit injection is used by the deterministic unit test; production uses DeviceMotionEvent. */
  ingestLinearAcceleration(x: number, y: number, z: number, now = this.clock()): void {
    if (![x, y, z, now].every(Number.isFinite)) return;
    this.source = 'LINEAR_ACCEL'; this.linearAcceleration = Math.hypot(x, y, z); this.lastMotionAt = now;
    this.emit();
  }

  /** Only independent, fresh, accurate GPS route progress can add accumulated coast distance/time. */
  observeGps(sample: GlideGpsSample): void {
    if (!Number.isFinite(sample.fixTimestampMs) || sample.fixTimestampMs <= this.lastGpsFixTimestamp) return;
    this.lastGpsFixTimestamp = sample.fixTimestampMs;
    const now = sample.observedAtMs ?? this.clock();
    const valid = sample.liveGps && !sample.simulated && sample.coastAdvisory && this.source === 'LINEAR_ACCEL'
      && this.lastMotionAt > 0 && now - this.lastMotionAt <= MAX_MOTION_AGE_MS
      && this.linearAcceleration !== null && this.linearAcceleration <= MAX_LINEAR_ACCEL_MPS2
      && Number.isFinite(sample.accuracyM) && sample.accuracyM > 0 && sample.accuracyM <= MAX_ACCURACY_M
      && Number.isFinite(sample.speedMps) && sample.speedMps >= MIN_SPEED_MPS && Number.isFinite(sample.alongKm);
    if (!valid) {
      // A later good fix establishes a fresh baseline; never charge the gap or any period before the advisory.
      this.resetCandidate(); this.lastGpsAlongKm = null; this.lastGpsAt = 0; this.emit(true); return;
    }
    if (this.lastGpsAlongKm === null || this.lastGpsAt === 0) {
      this.lastGpsAlongKm = sample.alongKm; this.lastGpsAt = now; this.emit(true); return;
    }
    const dt = (now - this.lastGpsAt) / 1000;
    const deltaM = (sample.alongKm - this.lastGpsAlongKm) * 1000;
    const maxTravel = Math.max(30, sample.speedMps * Math.max(0, dt) * 2.5 + 12);
    this.lastGpsAlongKm = sample.alongKm; this.lastGpsAt = now;
    if (!Number.isFinite(dt) || dt <= 0 || dt > 5 || deltaM <= 0 || deltaM > maxTravel) {
      this.resetCandidate(); this.emit(true); return;
    }
    if (!this.coastWindowConfirmed) {
      this.pendingTimeSec += dt;
      this.pendingDistanceM += deltaM;
      if (this.pendingTimeSec >= CONFIRM_WINDOW_SEC) {
        // Credit this window only after three seconds of continuous corroborated evidence.
        this.coastWindowConfirmed = true;
        this.confirmedSessionTimeSec += this.pendingTimeSec;
        this.confirmedSessionDistanceM += this.pendingDistanceM;
        this.totals.timeSec += this.pendingTimeSec;
        this.totals.distanceM += this.pendingDistanceM;
        this.pendingTimeSec = 0; this.pendingDistanceM = 0;
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(this.totals)); } catch { /* storage is optional */ }
      }
    } else {
      // Continue only the same uninterrupted GPS/IMU/advisory window.
      this.confirmedSessionTimeSec += dt; this.confirmedSessionDistanceM += deltaM;
      this.totals.timeSec += dt; this.totals.distanceM += deltaM;
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(this.totals)); } catch { /* storage is optional */ }
    }
    this.emit(true);
  }

  private resetCandidate(): void {
    this.pendingDistanceM = 0; this.pendingTimeSec = 0; this.coastWindowConfirmed = false;
  }
  private emit(force = false): void {
    const now = this.clock();
    if (!force && now - this.lastEmitAt < 200) return;
    this.lastEmitAt = now; this.listener?.(this.snapshot(now));
  }
}
