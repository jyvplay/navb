/**
 * Live hardware and browser capability probes. Each probe touches the real API and
 * reports what happened (sample counts, voices, vibration result, etc.). Nothing is
 * assumed: a feature the watch WebKit does not expose is reported as MISSING.
 */
export interface ProbeResult {
  id: string;
  label: string;
  status: 'OK' | 'LIMITED' | 'MISSING' | 'FAIL';
  detail: string;
}

type DMEvent = { requestPermission?: () => Promise<string> };

function motionPermissionGate(): Promise<string> {
  const dm = (window as unknown as { DeviceMotionEvent?: DMEvent }).DeviceMotionEvent;
  if (dm && typeof dm.requestPermission === 'function') {
    return dm.requestPermission().catch(() => 'denied');
  }
  return Promise.resolve('granted');
}

async function probeMotion(): Promise<ProbeResult> {
  if (!('DeviceMotionEvent' in window)) {
    return { id: 'accel', label: 'Accelerometer (wrist IMU)', status: 'MISSING', detail: 'DeviceMotionEvent not exposed' };
  }
  const perm = await motionPermissionGate();
  if (perm !== 'granted') {
    return { id: 'accel', label: 'Accelerometer (wrist IMU)', status: 'LIMITED', detail: 'Motion permission denied in Settings' };
  }
  return new Promise((resolve) => {
    let n = 0;
    let peak = 0;
    const onMotion = (e: DeviceMotionEvent) => {
      n++;
      const a = e.accelerationIncludingGravity;
      if (a && a.x !== null && a.y !== null && a.z !== null) {
        peak = Math.max(peak, Math.hypot(a.x, a.y, a.z));
      }
    };
    window.addEventListener('devicemotion', onMotion);
    window.setTimeout(() => {
      window.removeEventListener('devicemotion', onMotion);
      if (n > 0) {
        resolve({
          id: 'accel',
          label: 'Accelerometer (wrist IMU)',
          status: 'OK',
          detail: `${Math.round(n / 1.5)} Hz samples • peak ${peak.toFixed(1)} m/s²`,
        });
      } else {
        resolve({
          id: 'accel',
          label: 'Accelerometer (wrist IMU)',
          status: 'LIMITED',
          detail: 'Permission granted but no samples in 1.5 s (move the watch and retest)',
        });
      }
    }, 1500);
  });
}

async function probeCompass(): Promise<ProbeResult> {
  if (!('DeviceOrientationEvent' in window)) {
    return { id: 'compass', label: 'Compass / orientation', status: 'MISSING', detail: 'DeviceOrientationEvent not exposed' };
  }
  const oe = (window as unknown as { DeviceOrientationEvent: DMEvent }).DeviceOrientationEvent;
  if (typeof oe.requestPermission === 'function') {
    const perm = await oe.requestPermission().catch(() => 'denied');
    if (perm !== 'granted') {
      return { id: 'compass', label: 'Compass / orientation', status: 'LIMITED', detail: 'Orientation permission denied' };
    }
  }
  return new Promise((resolve) => {
    let got = false;
    let heading: number | null = null;
    const onOrient = (e: DeviceOrientationEvent) => {
      got = true;
      const wk = (e as unknown as { webkitCompassHeading?: number }).webkitCompassHeading;
      if (typeof wk === 'number') heading = wk;
    };
    window.addEventListener('deviceorientation', onOrient);
    window.setTimeout(() => {
      window.removeEventListener('deviceorientation', onOrient);
      if (heading !== null) {
        resolve({ id: 'compass', label: 'Compass / orientation', status: 'OK', detail: `Magnetic heading ${Math.round(heading)}°` });
      } else if (got) {
        resolve({ id: 'compass', label: 'Compass / orientation', status: 'LIMITED', detail: 'Orientation events only (no compass heading)' });
      } else {
        resolve({ id: 'compass', label: 'Compass / orientation', status: 'LIMITED', detail: 'No orientation events in 1.5 s' });
      }
    }, 1500);
  });
}

function probeGeolocation(): Promise<ProbeResult> {
  if (!navigator.geolocation) {
    return Promise.resolve({ id: 'gps', label: 'GNSS location', status: 'MISSING', detail: 'Geolocation API unavailable' });
  }
  if (!window.isSecureContext) {
    return Promise.resolve({ id: 'gps', label: 'GNSS location', status: 'LIMITED', detail: 'Requires HTTPS (secure context)' });
  }
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (p) =>
        resolve({
          id: 'gps',
          label: 'GNSS location',
          status: 'OK',
          detail: `Fix ±${Math.round(p.coords.accuracy)} m${p.coords.speed !== null ? ` • ${p.coords.speed.toFixed(1)} m/s` : ''}`,
        }),
      (err) =>
        resolve({
          id: 'gps',
          label: 'GNSS location',
          status: err.code === err.PERMISSION_DENIED ? 'LIMITED' : 'FAIL',
          detail: err.code === err.PERMISSION_DENIED ? 'Location permission denied' : err.message || 'No fix',
        }),
      { enableHighAccuracy: true, timeout: 9000, maximumAge: 0 }
    );
  });
}

function speakOnce(text: string): Promise<ProbeResult> {
  return new Promise((resolve) => {
    if (typeof speechSynthesis === 'undefined' || typeof SpeechSynthesisUtterance === 'undefined') {
      resolve({ id: 'voice', label: 'Voice prompts', status: 'MISSING', detail: 'speechSynthesis not exposed by this WebKit' });
      return;
    }
    const voices = speechSynthesis.getVoices().length;
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.05;
    let settled = false;
    const done = (r: ProbeResult) => {
      if (!settled) {
        settled = true;
        resolve(r);
      }
    };
    u.onend = () => done({ id: 'voice', label: 'Voice prompts', status: 'OK', detail: `Spoke aloud • ${voices} voice(s)` });
    u.onerror = (e) =>
      done({ id: 'voice', label: 'Voice prompts', status: 'FAIL', detail: `Speech error: ${e.error || 'unknown'}` });
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
    window.setTimeout(() => done({ id: 'voice', label: 'Voice prompts', status: 'LIMITED', detail: 'No playback end event (check watch volume / Bluetooth audio)' }), 6000);
  });
}

export function runVoiceTest(): Promise<ProbeResult> {
  return speakOnce('Route check. In four hundred meters, turn right onto Washington Avenue.');
}

export function runHapticTest(): ProbeResult {
  if (typeof navigator.vibrate !== 'function') {
    return { id: 'haptic', label: 'Haptic alerts', status: 'MISSING', detail: 'navigator.vibrate not exposed by watchOS WebKit' };
  }
  const ok = navigator.vibrate([120, 80, 120]);
  return {
    id: 'haptic',
    label: 'Haptic alerts',
    status: ok ? 'OK' : 'LIMITED',
    detail: ok ? 'Vibration pattern accepted' : 'Vibration request rejected by the browser',
  };
}

async function probeWakeLock(): Promise<ProbeResult> {
  const nav = navigator as unknown as { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } };
  if (!nav.wakeLock) {
    return { id: 'wake', label: 'Screen wake lock (AOD / UltraTrac)', status: 'MISSING', detail: 'navigator.wakeLock not exposed' };
  }
  try {
    const s = await nav.wakeLock.request('screen');
    await s.release();
    return { id: 'wake', label: 'Screen wake lock (AOD / UltraTrac)', status: 'OK', detail: 'Lock acquired and released' };
  } catch (e) {
    return { id: 'wake', label: 'Screen wake lock (AOD / UltraTrac)', status: 'LIMITED', detail: e instanceof Error ? e.message : 'Denied' };
  }
}

async function probeBattery(): Promise<ProbeResult> {
  const nav = navigator as unknown as { getBattery?: () => Promise<{ level: number; charging: boolean }> };
  if (!nav.getBattery) {
    return { id: 'battery', label: 'Battery status', status: 'LIMITED', detail: 'Battery API hidden — energy shown as modeled estimate' };
  }
  try {
    const b = await nav.getBattery();
    return { id: 'battery', label: 'Battery status', status: 'OK', detail: `${Math.round(b.level * 100)}% ${b.charging ? 'charging' : 'on battery'}` };
  } catch {
    return { id: 'battery', label: 'Battery status', status: 'LIMITED', detail: 'Battery read denied' };
  }
}

async function probeStorage(): Promise<ProbeResult> {
  if (!navigator.storage?.estimate) {
    return { id: 'storage', label: 'Offline storage quota', status: 'LIMITED', detail: 'Storage estimate unavailable' };
  }
  const e = await navigator.storage.estimate();
  const usedMb = ((e.usage ?? 0) / 1048576).toFixed(1);
  const quotaMb = e.quota ? (e.quota / 1048576).toFixed(0) : '?';
  return { id: 'storage', label: 'Offline storage quota', status: 'OK', detail: `${usedMb} MB used of ${quotaMb} MB` };
}

async function probeIndexedDb(): Promise<ProbeResult> {
  if (typeof indexedDB === 'undefined') {
    return { id: 'idb', label: 'IndexedDB (maps & models)', status: 'FAIL', detail: 'indexedDB unavailable — falls back to localStorage' };
  }
  try {
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('advosm_probe', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('p');
      req.onsuccess = () => {
        req.result.close();
        indexedDB.deleteDatabase('advosm_probe');
        resolve();
      };
      req.onerror = () => reject(req.error);
    });
    return { id: 'idb', label: 'IndexedDB (maps & models)', status: 'OK', detail: 'Open / create / delete round-trip' };
  } catch (e) {
    return { id: 'idb', label: 'IndexedDB (maps & models)', status: 'FAIL', detail: e instanceof Error ? e.message : 'Open failed' };
  }
}

function probeServiceWorker(): ProbeResult {
  if (!('serviceWorker' in navigator)) {
    return { id: 'sw', label: 'Offline app shell (service worker)', status: 'MISSING', detail: 'serviceWorker not exposed' };
  }
  const controlled = Boolean(navigator.serviceWorker.controller);
  return {
    id: 'sw',
    label: 'Offline app shell (service worker)',
    status: controlled ? 'OK' : 'LIMITED',
    detail: controlled ? 'Controlling page — works with no signal' : 'Registered on next load (reload once)',
  };
}

function probeCanvas(): ProbeResult {
  const c = document.createElement('canvas');
  const ok = Boolean(c.getContext('2d'));
  return {
    id: 'canvas',
    label: 'Canvas 2D renderer',
    status: ok ? 'OK' : 'FAIL',
    detail: ok ? `Renders at ${window.devicePixelRatio || 1}× pixel ratio` : 'No 2D context',
  };
}

/** Runs every probe in sequence, reporting each result as it completes. */
export async function runHardwareProbes(report: (r: ProbeResult) => void): Promise<void> {
  report(probeCanvas());
  report(probeServiceWorker());
  report(await probeIndexedDb());
  report(await probeStorage());
  report(await probeBattery());
  report(await probeWakeLock());
  report(await probeMotion());
  report(await probeCompass());
  report(await probeGeolocation());
}
