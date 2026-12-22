/**
 * Artificial offline mode (session 9): a test switch that makes THIS app behave as if the device had no
 * internet while GPS keeps working. Enforced in three layers:
 *  1. `navigator.onLine` reads false (instance getter) and synthetic 'offline'/'online' events fire, so every
 *     existing offline path runs (USGS imagery instead of Esri, cached footprints, live feeds disabled);
 *  2. `window.fetch` answers only from Cache Storage and otherwise rejects exactly like a network failure;
 *  3. the service worker (flag persisted in Cache Storage) serves every request — same- and cross-origin,
 *     scripts, images — from caches only.
 * It is a simulation inside this origin: no OS radio is changed and other apps keep their network.
 */
const KEY = 'watchnav.forced-offline.v1';
export const OFFLINE_MODE_EVENT = 'watchnav-offline-mode';
let forced = false, installed = false;
let nativeOnLine: (() => boolean) | null = null;

export function isForcedOffline(): boolean { return forced; }
export function isNetworkReallyOnline(): boolean {
  try { return nativeOnLine ? nativeOnLine() : typeof navigator === 'undefined' || navigator.onLine !== false; } catch { return true; }
}
export function isAppOffline(): boolean { return forced || !isNetworkReallyOnline(); }

function notifyServiceWorker(): void {
  try {
    navigator.serviceWorker?.controller?.postMessage({ type: 'watchnav-offline', on: forced });
    void navigator.serviceWorker?.getRegistration?.().then((r) => r?.active?.postMessage({ type: 'watchnav-offline', on: forced })).catch(() => {});
  } catch { /* no service worker */ }
}

export function installOfflineMode(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  try { forced = localStorage.getItem(KEY) === '1'; } catch { /* storage blocked */ }
  const desc = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine');
  if (desc?.get) {
    const read = desc.get;
    nativeOnLine = () => Boolean(read.call(navigator));
    try { Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => !forced && Boolean(read.call(navigator)) }); } catch { /* immutable */ }
  }
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!forced) return nativeFetch(input, init);
    const req = input instanceof Request ? input : new Request(input, init);
    if (req.method === 'GET' && typeof caches !== 'undefined') {
      const hit = await caches.match(req, { ignoreVary: true }).catch(() => undefined);
      if (hit) return hit;
    }
    throw new TypeError('Failed to fetch (WatchNav offline mode: network blocked)');
  };
  navigator.serviceWorker?.addEventListener?.('controllerchange', notifyServiceWorker);
  notifyServiceWorker();
}

export function setForcedOffline(on: boolean): void {
  if (typeof window === 'undefined') return;
  installOfflineMode();
  if (forced === on) return;
  forced = on;
  try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* session only */ }
  notifyServiceWorker();
  window.dispatchEvent(new Event(on ? 'offline' : 'online'));
  window.dispatchEvent(new CustomEvent(OFFLINE_MODE_EVENT, { detail: on }));
}
