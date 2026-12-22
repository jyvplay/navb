import type { ComputedRoute, RouteManeuver } from '../types/navigation';

export interface JunctionGuide {
  path: string;
  arrow: string;
  entry: [number, number];
  start: [number, number];
  heading: number;
  bounds: [number, number, number, number]; // west, south, east, north
  points: Array<[number, number]>; // lat, lon, full local route geometry
}

/** A display window of the existing itinerary, not generated lanes or a roundabout template. */
export function buildJunctionGuide(route: ComputedRoute | null | undefined, m: RouteManeuver, width = 144, height = 96): JunctionGuide | null {
  if (!route || route.pointCount < 2 || !Number.isFinite(m.cumulativeDistanceKm)) return null;
  const p = route.polyline, n = route.pointCount;
  const distance = Math.max(0, Math.min(route.totalDistanceKm, m.cumulativeDistanceKm));
  const roundaboutEnd = m.roundaboutEndKm;
  const next = route.maneuvers.find(next => next.cumulativeDistanceKm > distance + 0.01);
  const startKm = Math.max(0, distance - 0.11);
  const endKm = Math.min(route.totalDistanceKm, m.jcvKind === 'ROUNDABOUT'
    ? Math.min(distance + 0.9, (roundaboutEnd ?? next?.cumulativeDistanceKm ?? distance + 0.2) + 0.08)
    : distance + 0.12);
  const index = (km: number) => {
    let lo = 0, hi = n - 2;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (p[(mid + 1) * 4 + 3] < km) lo = mid + 1; else hi = mid; }
    return lo;
  };
  const sample = (km: number): [number, number] => {
    const i = index(km), d = p[(i + 1) * 4 + 3] - p[i * 4 + 3];
    const t = d > 0 ? Math.max(0, Math.min(1, (km - p[i * 4 + 3]) / d)) : 0;
    return [p[i * 4] * (1 - t) + p[(i + 1) * 4] * t, p[i * 4 + 1] * (1 - t) + p[(i + 1) * 4 + 1] * t];
  };
  const points: Array<[number, number]> = [sample(startKm)];
  for (let i = index(startKm) + 1; i < n && p[i * 4 + 3] < endKm; i++) points.push([p[i * 4], p[i * 4 + 1]]);
  points.push(sample(endKm));
  if (points.length > 4096 || points.some(x => !x.every(Number.isFinite))) return null;
  const anchor = sample(distance), before = sample(Math.max(0, distance - 0.03));
  const cos = Math.max(0.05, Math.cos(anchor[0] * Math.PI / 180));
  const heading = Number.isFinite(m.approachBearingDeg) ? m.approachBearingDeg! : Math.atan2((anchor[1] - before[1]) * cos, anchor[0] - before[0]) * 180 / Math.PI;
  const angle = heading * Math.PI / 180, sin = Math.sin(angle), c = Math.cos(angle);
  const xy = points.map(([lat, lon]) => {
    const e = (lon - anchor[1]) * cos * 111320, north = (lat - anchor[0]) * 111320;
    return [e * c - north * sin, -(e * sin + north * c)] as [number, number];
  });
  const minX = Math.min(0, ...xy.map(x => x[0])), maxX = Math.max(0, ...xy.map(x => x[0]));
  const minY = Math.min(0, ...xy.map(x => x[1])), maxY = Math.max(0, ...xy.map(x => x[1]));
  if (maxX - minX < 0.01 && maxY - minY < 0.01) return null;
  const scale = Math.min((width - 30) / Math.max(15, maxX - minX), (height - 24) / Math.max(15, maxY - minY));
  const project = ([x, y]: [number, number]): [number, number] => [width / 2 + (x - (minX + maxX) / 2) * scale, height / 2 + (y - (minY + maxY) / 2) * scale];
  const screen = xy.map(project);
  const tip = screen.at(-1)!;
  const base = [...screen].reverse().find(q => Math.hypot(q[0] - tip[0], q[1] - tip[1]) > 4) ?? screen[0];
  const dir = Math.atan2(tip[1] - base[1], tip[0] - base[0]);
  const arrow = [[0, 0], [-8, -5], [-6, 0], [-8, 5]].map(([x, y]) => `${(tip[0] + x * Math.cos(dir) - y * Math.sin(dir)).toFixed(1)},${(tip[1] + x * Math.sin(dir) + y * Math.cos(dir)).toFixed(1)}`).join(' ');
  return {
    points, heading, entry: project([0, 0]), start: screen[0],
    path: screen.map((q, i) => `${i ? 'L' : 'M'}${q[0].toFixed(2)} ${q[1].toFixed(2)}`).join(' '), arrow,
    bounds: [Math.min(...points.map(p => p[1])), Math.min(...points.map(p => p[0])), Math.max(...points.map(p => p[1])), Math.max(...points.map(p => p[0]))],
  };
}

export function maneuverLabel(m: RouteManeuver): string {
  if (m.jcvKind === 'ROUNDABOUT') return m.roundaboutExit ? `Take exit ${m.roundaboutExit}` : 'Follow the roundabout';
  if (m.turnType === 'LEFT') return 'Turn left';
  if (m.turnType === 'RIGHT') return 'Turn right';
  if (m.turnType === 'SLIGHT_LEFT') return 'Bear left';
  if (m.turnType === 'SLIGHT_RIGHT') return 'Bear right';
  if (m.turnType === 'UTURN') return 'Make a U-turn';
  if (m.turnType === 'ARRIVE') return 'Arrive at destination';
  return 'Continue ahead';
}
