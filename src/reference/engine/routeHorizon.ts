import type { ComputedRoute } from '../types/navigation';

export type RouteBox = [number, number, number, number];

/** Bounding box around the actual stored route vertices in a bounded forward distance window. */
export function routeHorizonBox(route: ComputedRoute | null | undefined, progressKm: number, aheadKm: number): RouteBox | null {
  if (!route || route.pointCount < 2 || route.polyline.length < route.pointCount * 4) return null;
  const start = Math.max(0, Number.isFinite(progressKm) ? progressKm : 0);
  const end = Math.min(route.totalDistanceKm, start + Math.max(0, Math.min(80, aheadKm)));
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (let i = 0; i < route.pointCount; i++) {
    const off = i * 4;
    const km = route.polyline[off + 3];
    if (km < start || km > end) continue;
    const lat = route.polyline[off], lon = route.polyline[off + 1];
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    west = Math.min(west, lon); east = Math.max(east, lon); south = Math.min(south, lat); north = Math.max(north, lat);
  }
  return Number.isFinite(west) ? [west, south, east, north] : null;
}

export function unionBox(a: RouteBox, b: RouteBox | null): RouteBox {
  if (!b) return a;
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}
