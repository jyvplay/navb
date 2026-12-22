import type { TrafficIncident } from '../types/navigation';

/** A cached/weather centroid is not a live, located road closure. */
export function actionableRoadIncidents(incidents: TrafficIncident[] = [], now = Date.now()): TrafficIncident[] {
  return incidents.filter(incident =>
    (incident.source === 'CALTRANS' || incident.source === 'SOCRATA') &&
    Number.isFinite(incident.lat) && Number.isFinite(incident.lon) &&
    Math.abs(incident.lat) <= 90 && Math.abs(incident.lon) <= 180 &&
    (!incident.expiresAt || (Number.isFinite(Date.parse(incident.expiresAt)) && Date.parse(incident.expiresAt) > now))
  );
}

/** Short-road-segment projection, rather than endpoint/midpoint sampling. */
export function incidentWithinRoadSegmentM(
  incident: Pick<TrafficIncident, 'lat' | 'lon'>,
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
  radiusM = 250
): boolean {
  const latToM = 111_195;
  const lonToM = latToM * Math.cos((incident.lat * Math.PI) / 180);
  const ax = (a.lon - incident.lon) * lonToM;
  const ay = (a.lat - incident.lat) * latToM;
  const bx = (b.lon - incident.lon) * lonToM;
  const by = (b.lat - incident.lat) * latToM;
  const length2 = (bx - ax) ** 2 + (by - ay) ** 2;
  const t = length2 > 0 ? Math.max(0, Math.min(1, -(ax * (bx - ax) + ay * (by - ay)) / length2)) : 0;
  return Math.hypot(ax + (bx - ax) * t, ay + (by - ay) * t) <= radiusM;
}