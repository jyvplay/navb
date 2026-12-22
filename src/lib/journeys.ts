export type JourneyPoint = { lat: number; lon: number; label: string };
export type JourneyInput = { name: string; origin: JourneyPoint; destination: JourneyPoint; profile: 'AUTO_FAST' | 'TOPO_TREK' };
export type SavedJourney = JourneyInput & { id: string; createdAt: string };

export const GOLDEN_JOURNEY: JourneyInput = {
  name: 'Into downtown Golden',
  origin: { lat: 39.72532, lon: -105.20062, label: 'US-6 / C-470 Approach' },
  destination: { lat: 39.7568, lon: -105.2212, label: 'Downtown Golden' },
  profile: 'AUTO_FAST',
};

function point(value: unknown): value is JourneyPoint {
  if (!value || typeof value !== 'object') return false;
  const p = value as JourneyPoint;
  return typeof p.lat === 'number' && Number.isFinite(p.lat) && Math.abs(p.lat) <= 85.051129
    && typeof p.lon === 'number' && Number.isFinite(p.lon) && Math.abs(p.lon) <= 180
    && typeof p.label === 'string' && p.label.trim().length > 0 && p.label.length <= 200;
}

export function validateJourney(value: unknown): JourneyInput | null {
  if (!value || typeof value !== 'object') return null;
  const j = value as JourneyInput;
  if (!point(j.origin) || !point(j.destination) || !['AUTO_FAST', 'TOPO_TREK'].includes(j.profile)) return null;
  if (typeof j.name !== 'string' || !j.name.trim() || j.name.length > 100) return null;
  if (Math.abs(j.origin.lat-j.destination.lat) < 0.000001 && Math.abs(j.origin.lon-j.destination.lon) < 0.000001) return null;
  return { name: j.name.trim(), origin: {lat:j.origin.lat,lon:j.origin.lon,label:j.origin.label.trim()}, destination:{lat:j.destination.lat,lon:j.destination.lon,label:j.destination.label.trim()}, profile:j.profile };
}
