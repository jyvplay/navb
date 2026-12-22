import type { ComputedRoute } from '../types/navigation';
/** Road label (shield ref, else road name) in effect at `km` along a route: the road named by the last
 *  maneuver at or before that distance. Pure route data — works fully offline. Null when unnamed. */
export function routeRoadLabelAt(route: ComputedRoute, km: number): string | null {
  let label: string | null = null;
  for (const m of route.maneuvers) {
    if (m.cumulativeDistanceKm > km + 1e-6) break;
    const t = String(m.shieldRef || m.roadName || '').trim();
    label = t.length >= 2 ? t : null;
  }
  return label;
}
/** Exact [lat, lon] at `km` along the route polyline (stride 4: lat, lon, ele, cumulative km). */
export function routePointAt(route: ComputedRoute, km: number): [number, number] | null {
  const p = route.polyline, n = route.pointCount;
  if (!p || n < 2) return null;
  const endKm = p[(n - 1) * 4 + 3];
  if (!(km >= 0) || km > endKm) return null;
  let lo = 0, hi = n - 2;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (p[(mid + 1) * 4 + 3] < km) lo = mid + 1; else hi = mid; }
  const d0 = p[lo * 4 + 3], d1 = p[(lo + 1) * 4 + 3], t = d1 > d0 ? Math.max(0, Math.min(1, (km - d0) / (d1 - d0))) : 0;
  return [p[lo * 4] + (p[(lo + 1) * 4] - p[lo * 4]) * t, p[lo * 4 + 1] + (p[(lo + 1) * 4 + 1] - p[lo * 4 + 1]) * t];
}
