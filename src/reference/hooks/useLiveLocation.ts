import { useCallback, useEffect, useRef, useState } from 'react';
import { GeoKalman } from '../engine/liveNavigator';
import { GpsStatus, LiveFix, PowerMode } from '../types/navigation';

interface Options {
  enabled: boolean; // false in "All Systems Lost" / blackout mode
  powerMode: PowerMode;
  onFix: (fix: LiveFix) => void;
}

/**
 * Real device location via the W3C Geolocation API (WebKit on watchOS / iOS).
 *  • MAX       → watchPosition, high accuracy, every fix
 *  • BALANCED  → watchPosition, high accuracy, fixes coalesced to ≥2 s
 *  • ULTRATRAC → single high-accuracy burst every 60 s (GNSS sleeps in between)
 *  • FORCED_AOD→ single burst every 120 s
 * A fix is "stale" after 2.5× the expected interval; callers fall back to wrist-IMU DR.
 */
export function useLiveLocation({ enabled, powerMode, onFix }: Options) {
  const [status, setStatus] = useState<GpsStatus>('idle');
  const [lastFix, setLastFix] = useState<LiveFix | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [restartToken, setRestartToken] = useState(0);
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const sync = () => setVisible(!document.hidden);
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);

  const kalmanRef = useRef(new GeoKalman());
  const onFixRef = useRef(onFix);
  const lastEmitRef = useRef(0);
  const lastFixTsRef = useRef(0);
  const lastPollRef = useRef(0);
  onFixRef.current = onFix;

  const [nextBurstInSec, setNextBurstInSec] = useState<number>(0);
  const intervalSec =
    powerMode === 'ULTRATRAC' || powerMode === 'ULTRATRAC_AOD'
      ? 60
      : powerMode === 'FORCED_AOD'
        ? 120
        : powerMode === 'BALANCED'
          ? 2
          : 1;

  const handlePosition = useCallback(
    (pos: GeolocationPosition) => {
      // Wall clock, not pos.timestamp: a stationary device re-confirms the same position with its original
      // timestamp, and that confirmation must still count as a current fix.
      const now = Date.now();
      if (powerMode === 'BALANCED' && now - lastEmitRef.current < 1900) return;
      lastEmitRef.current = now;
      const c = pos.coords;
      const acc = Number.isFinite(c.accuracy) ? c.accuracy : 50;
      // Reject wildly inaccurate fixes once we already have a good one
      if (acc > 500 && lastFixTsRef.current > 0) return;
      const k = kalmanRef.current.update(c.latitude, c.longitude, acc, now);
      const devSpeed = c.speed !== null && Number.isFinite(c.speed) && c.speed >= 0 ? c.speed : null;
      const devCourse = c.heading !== null && Number.isFinite(c.heading) && (devSpeed ?? 0) > 0.8 ? c.heading : null;
      const fix: LiveFix = {
        lat: k.lat,
        lon: k.lon,
        rawLat: c.latitude,
        rawLon: c.longitude,
        accuracyM: Math.round(acc),
        altitudeM: c.altitude !== null && Number.isFinite(c.altitude) ? Math.round(c.altitude) : null,
        speedMps: devSpeed ?? k.speed,
        courseDeg: devCourse ?? k.course,
        timestamp: now,
      };
      lastFixTsRef.current = Date.now();
      setLastFix(fix);
      setStatus('tracking');
      setErrorMsg('');
      onFixRef.current(fix);
    },
    [powerMode]
  );

  const handleError = useCallback((err: GeolocationPositionError) => {
    if (err.code === err.PERMISSION_DENIED) {
      setStatus('denied');
      setErrorMsg('Location permission denied — using wrist-IMU dead reckoning.');
    } else if (err.code === err.POSITION_UNAVAILABLE) {
      setStatus((s) => (s === 'tracking' ? 'stale' : 'unavailable'));
      setErrorMsg('No GNSS signal (sky view blocked?)');
    } else {
      setStatus((s) => (s === 'tracking' ? 'stale' : s === 'idle' ? 'requesting' : s));
      setErrorMsg('GNSS timeout — retrying');
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      setStatus('idle');
      return;
    }
    if (!visible || document.hidden) {
      setStatus(s => s === 'tracking' ? 'stale' : s);
      setNextBurstInSec(0);
      return;
    }
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      setStatus('insecure');
      setErrorMsg('Location requires HTTPS.');
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setStatus('unavailable');
      setErrorMsg('Geolocation API not available on this device.');
      return;
    }

    setStatus((s) => (s === 'tracking' ? s : 'requesting'));
    let current = true;
    const deliver = (p: GeolocationPosition) => { if (current && !document.hidden) handlePosition(p); };
    const error = (e: GeolocationPositionError) => { if (current && !document.hidden) handleError(e); };
    let watchId: number | null = null;
    let burstTimer: number | null = null;

    // Permission pre-check (Safari 16+): surface "denied" immediately
    navigator.permissions
      ?.query({ name: 'geolocation' as PermissionName })
      .then((p) => {
        if (current && p.state === 'denied') setStatus('denied');
      })
      .catch(() => undefined);

    let countdownTimer: number | null = null;
    if (powerMode === 'MAX' || powerMode === 'BALANCED') {
      setNextBurstInSec(0);
      watchId = navigator.geolocation.watchPosition(deliver, error, {
        enableHighAccuracy: true,
        maximumAge: powerMode === 'MAX' ? 0 : 2000,
        timeout: 15000,
      });
    } else {
      setNextBurstInSec(intervalSec);
      const burst = () => {
        setNextBurstInSec(intervalSec);
        navigator.geolocation.getCurrentPosition(deliver, error, {
          enableHighAccuracy: true,
          maximumAge: 5000,
          timeout: 20000,
        });
      };
      burst();
      burstTimer = window.setInterval(burst, intervalSec * 1000);
      countdownTimer = window.setInterval(() => {
        setNextBurstInSec((s) => (s > 1 ? s - 1 : intervalSec));
      }, 1000);
    }

    // Staleness watchdog
    const watchdog = window.setInterval(() => {
      if (lastFixTsRef.current === 0) return;
      const age = (Date.now() - lastFixTsRef.current) / 1000;
      if (age > intervalSec * 2.5 + 8) {
        // Browsers do not re-fire watchPosition while the device is not moving (desks, parked cars, Wi-Fi
        // positioning). Ask once more before calling the fix stale so a working GPS never blocks navigation.
        if (watchId !== null && Date.now() - lastPollRef.current > 10_000) {
          lastPollRef.current = Date.now();
          navigator.geolocation.getCurrentPosition(deliver, () => undefined, { enableHighAccuracy: true, maximumAge: 1000, timeout: 9000 });
        }
        if (age > intervalSec * 2.5 + 30) setStatus((s) => (s === 'tracking' ? 'stale' : s));
      }
    }, 4000);

    return () => {
      current = false;
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      if (burstTimer !== null) window.clearInterval(burstTimer);
      if (countdownTimer !== null) window.clearInterval(countdownTimer);
      window.clearInterval(watchdog);
    };
  }, [enabled, visible, powerMode, intervalSec, handlePosition, handleError, restartToken]);

  /** Re-request (call from a tap so Safari can show the permission sheet) */
  const restart = useCallback(() => {
    kalmanRef.current.reset();
    setRestartToken((t) => t + 1);
  }, []);

  const fixAgeSec = lastFix ? Math.round((Date.now() - lastFix.timestamp) / 1000) : null;

  return { status, lastFix, errorMsg, restart, fixAgeSec, intervalSec, nextBurstInSec };
}
