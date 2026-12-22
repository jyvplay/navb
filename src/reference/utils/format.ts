export type Units = 'metric' | 'imperial';

export function fmtDist(km: number, units: Units): string {
  if (units === 'imperial') {
    const mi = km * 0.621371;
    if (mi < 0.19) return `${Math.round((mi * 5280) / 10) * 10} ft`;
    return mi < 10 ? `${mi.toFixed(1)} mi` : `${Math.round(mi).toLocaleString()} mi`;
  }
  if (km < 1) return `${Math.round((km * 1000) / 5) * 5} m`;
  return km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km).toLocaleString()} km`;
}

export function fmtSpeed(mps: number, units: Units): string {
  return units === 'imperial' ? `${Math.round(mps * 2.23694)}` : `${Math.round(mps * 3.6)}`;
}

export const speedUnit = (u: Units) => (u === 'imperial' ? 'mph' : 'km/h');

export function fmtEle(m: number, units: Units): string {
  return units === 'imperial' ? `${Math.round(m * 3.28084).toLocaleString()} ft` : `${Math.round(m).toLocaleString()} m`;
}

export function fmtDuration(min: number): string {
  if (!Number.isFinite(min)) return '--';
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  if (h >= 48) return `${Math.floor(h / 24)}d ${h % 24}h`;
  return h > 0 ? `${h}h ${m.toString().padStart(2, '0')}m` : `${m} min`;
}

export function fmtArrivalClock(etaMin: number): string {
  const d = new Date(Date.now() + etaMin * 60000);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function cardinal(deg: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}
