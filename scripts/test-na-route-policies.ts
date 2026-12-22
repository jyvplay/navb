import assert from 'node:assert/strict';
import { computeNaRoadRoute } from '../src/reference/engine/naRoadGraph';
import type { ComputedRoute, RouteAvoidOptions } from '../src/reference/types/navigation';

type StatsRoute = ComputedRoute & { naStats?: Record<string, number> };
function route(
  name: string,
  from: { lat: number; lon: number },
  to: { lat: number; lon: number; label: string },
  avoid: Partial<RouteAvoidOptions>,
): StatsRoute {
  const result = computeNaRoadRoute({
    from,
    to,
    profile: 'AUTO_FAST',
    options: { maxSnapKm: 25, avoid },
  } as Parameters<typeof computeNaRoadRoute>[0]);
  assert.equal(result.ok, true, `${name}: ${(result as { message?: string }).message ?? (result as { reason?: string }).reason}`);
  const r = (result as { ok: true; route: StatsRoute }).route;
  assert.ok(r.pointCount >= 2 && r.polyline.length >= r.pointCount * 4, `${name}: complete geometry`);
  assert.ok(r.maneuvers.length >= 2 && r.maneuvers.every((m) => Boolean(m.roadName)), `${name}: every route step has a source-derived name`);
  for (let i = 1; i < r.pointCount; i++) assert.ok(r.polyline[i * 4 + 3] >= r.polyline[(i - 1) * 4 + 3], `${name}: monotonic route distance`);
  assert.equal(r.diagnostics?.guidanceLevel, 'HIGHWAY', `${name}: generalized overview must be labeled HIGHWAY`);
  return r;
}

const coastToCoast = {
  from: { lat: 47.6062, lon: -122.3321 },
  to: { lat: 25.7617, lon: -80.1918, label: 'Miami, FL' },
};
const noFreeway = route('Seattle → Miami (no freeways/tollways)', coastToCoast.from, coastToCoast.to, { avoidHighways: true });
assert.equal(noFreeway.naStats?.freewayKm, 0, 'no-freeway policy excludes mapped freeway/tollway class');
assert.equal(noFreeway.naStats?.tollKm, 0, 'no-freeway policy excludes tolls');
assert.ok((noFreeway.diagnostics?.warnings ?? []).some((w) => /Freeways and tollways excluded/.test(w)));

const noInterstate = route('Seattle → Miami (no Interstates)', coastToCoast.from, coastToastToMiami(), { avoidInterstates: true });
assert.equal(noInterstate.naStats?.interstateKm, 0, 'no-Interstate policy excludes Interstate class');
assert.ok((noInterstate.diagnostics?.warnings ?? []).some((w) => /No Interstate used/.test(w)));

const noInterstateNoState = route(
  'Denver → Kansas City (no Interstate or state/provincial route)',
  { lat: 39.7392, lon: -104.9903 },
  { lat: 39.0997, lon: -94.5786, label: 'Kansas City, MO' },
  { avoidInterstates: true, avoidStateRoutes: true },
);
assert.equal(noInterstateNoState.naStats?.interstateKm, 0);
assert.equal(noInterstateNoState.naStats?.stateKm, 0);
assert.ok((noInterstateNoState.naStats?.federalKm ?? 0) + (noInterstateNoState.naStats?.otherKm ?? 0) > 0, 'route uses a permitted non-state/non-Interstate class');
assert.ok((noInterstateNoState.diagnostics?.warnings ?? []).some((w) => /No state\/provincial routes used/.test(w)));

const torontoMontreal = route(
  'Toronto → Montreal (Canada)',
  { lat: 43.6532, lon: -79.3832 },
  { lat: 45.5017, lon: -73.5673, label: 'Montreal, QC' },
  {},
);
const mexico = route(
  'Mexico City → Guadalajara',
  { lat: 19.4326, lon: -99.1332 },
  { lat: 20.6597, lon: -103.3496, label: 'Guadalajara, JAL' },
  {},
);

console.log(`PASS offline NA policies: no-freeway ${Math.round(noFreeway.totalDistanceKm)} km; no-Interstate ${Math.round(noInterstate.totalDistanceKm)} km; no-Interstate/no-state ${Math.round(noInterstateNoState.totalDistanceKm)} km; Toronto–Montreal ${Math.round(torontoMontreal.totalDistanceKm)} km; Mexico City–Guadalajara ${Math.round(mexico.totalDistanceKm)} km.`);
console.log('Scope: generalized named-route planning geometry (Natural Earth 10m), not legal or live turn-by-turn guidance.');

function coastToastToMiami() {
  return { lat: 25.7617, lon: -80.1918, label: 'Miami, FL' };
}
