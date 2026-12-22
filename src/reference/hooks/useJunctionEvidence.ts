import { useEffect, useMemo, useState } from 'react';
import type { RouteManeuver } from '../types/navigation';
import { refreshOsmWayLanes } from '../engine/osmEvidence';

/** Owned by the watch, not either panel, so resize/pin/AOD transitions use the same version of lane evidence. */
export function useJunctionEvidence(maneuver: RouteManeuver | null, enabled: boolean): RouteManeuver | null {
  const id = maneuver?.approachWayId;
  const direction = maneuver?.approachDirection;
  const key = id && direction ? `${id}:${direction}` : '';
  const [live, setLive] = useState<{ key: string; fields: Partial<RouteManeuver> } | null>(null);

  useEffect(() => {
    if (!enabled || !id || !direction) return;
    const controller = new AbortController();
    let pending = false;
    let lastAttempt = -Infinity;
    const refresh = () => {
      if (document.hidden || navigator.onLine === false || pending || performance.now() - lastAttempt < 45_000) return;
      pending = true;
      lastAttempt = performance.now();
      void refreshOsmWayLanes(id, direction, controller.signal).then(fields => {
        if (fields && !controller.signal.aborted) setLive({ key, fields });
      }).finally(() => { pending = false; });
    };
    refresh();
    const interval = window.setInterval(refresh, 5 * 60_000);
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [key, id, direction, enabled]);

  // The latest successful mapped snapshot stays authoritative for this approach, even
  // if its markings were removed. A timeout or closing JCV must not resurrect older arrows.
  // Its OSM edit date (not the time we downloaded it) is shown by both renderers.
  return useMemo(() => maneuver && live?.key === key
    ? { ...maneuver, ...live.fields }
    : maneuver, [maneuver, live, key]);
}
