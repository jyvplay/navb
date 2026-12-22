/** Survey camera, independent of GPS, the vehicle and route progress. World metres use the same
 * local Mercator plane as the road/building renderer. The eye moves; the waypoint never does. */
import { geographicToGround, groundToGeographic, mercatorDegrees } from './projection3d';
export interface DestinationOrbit { destLat: number; destLon: number; label: string; startedAt: number; endsAt: number; }
export const ORBIT_RADIUS_M = 185;
export const ORBIT_HEIGHT_M = 105;
export function orbitPose(o: DestinationOrbit, now: number) {
  const progress = Math.max(0, Math.min(1, (now - o.startedAt) / Math.max(1, o.endsAt - o.startedAt)));
  const angle = progress * Math.PI * 2;
  const ref = { lat: o.destLat, lon: o.destLon, cosLat: Math.cos(o.destLat * Math.PI / 180), mercatorY: mercatorDegrees(o.destLat) };
  const xy = [0, 0];
  groundToGeographic(ref, -Math.sin(angle) * ORBIT_RADIUS_M, -Math.cos(angle) * ORBIT_RADIUS_M, xy);
  const eye = { lat: xy[0], lon: ((xy[1] + 540) % 360) - 180, cosLat: Math.cos(xy[0] * Math.PI / 180) };
  geographicToGround(eye, o.destLat, o.destLon, xy);
  return { lat: eye.lat, lon: eye.lon, headingDeg: (Math.atan2(xy[0], xy[1]) * 180 / Math.PI + 360) % 360,
    pitch: Math.atan2(ORBIT_HEIGHT_M, Math.hypot(xy[0], xy[1])), heightM: ORBIT_HEIGHT_M, progress };
}
export function routeDestination(route: { destLat?: number; destLon?: number; destLabel?: string; pointCount: number; polyline: Float32Array } | null) {
  if (!route || route.pointCount < 1) return null;
  const end = (route.pointCount - 1) * 4;
  const lat = route.destLat ?? route.polyline[end], lon = route.destLon ?? route.polyline[end + 1];
  return Number.isFinite(lat) && Math.abs(lat) <= 85 && Number.isFinite(lon) && Math.abs(lon) <= 180 ? { destLat: lat, destLon: lon, label: route.destLabel || 'Route destination' } : null;
}
