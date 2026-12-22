/**
 * Held-out test: does the OFFLINE path reproduce the ONLINE path?
 *
 *  1. Online route A (OSRM over OpenStreetMap) is fetched and stored the way the app stores it (WOC1, lossless).
 *  2. Routes B, C, D are fetched online too, but are NOT stored. For each, the offline generalized route is computed by
 *     the continental graph, then snapped to whatever stored centreline covers it.
 *  3. Distances from every drawn point to the ONLINE path of the same trip are reported: before (generalized line) and
 *     after (snapped), plus the share of the trip that had stored centreline cover.
 *
 * Only trips where the generalized route and the online route follow the same road are scored (median gap < 150 m).
 *   node --import tsx scripts/validate-osm-corridor-offline.mts
 */
import fs from 'node:fs';
import { computeNaRoadRoute } from '../src/reference/engine/naRoadGraph.ts';
import { CorridorSet, decodeCorridor, encodeCorridor, type CorridorPiece } from '../src/reference/engine/osmCorridor.ts';
import { pointAtKm, snapWindowToCorridors } from '../src/reference/engine/imageryRouteAlign.ts';

const D2R = Math.PI / 180, M = 111_320;
const TRIPS = {
  A: { name: 'STORED: I-81 Roanoke → Christiansburg, VA', from: [37.271, -79.9414], to: [37.1299, -80.409] },
  B: { name: 'HELD-OUT: I-81 Salem → Radford, VA (overlaps A)', from: [37.2857, -80.0548], to: [37.1312, -80.5761] },
  C: { name: 'HELD-OUT: I-81 Salem → Christiansburg, VA (inside A)', from: [37.2857, -80.0548], to: [37.1299, -80.409] },
  D: { name: 'HELD-OUT: US-50 Dodge City → Garden City, KS (no stored overlap)', from: [37.7528, -100.0171], to: [37.9717, -100.8727] },
} as const;

async function osrm(from: readonly [number, number], to: readonly [number, number]): Promise<{ lat: Float64Array; lon: Float64Array } | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${from[1]},${from[0]};${to[1]},${to[0]}?overview=full&geometries=geojson&steps=false`, { headers: { 'User-Agent': 'WatchNavStudio/26 validation (bounded, one request per trip)' }, signal: AbortSignal.timeout(25000) });
      const j = await r.json() as { code?: string; routes?: Array<{ geometry: { coordinates: Array<[number, number]> } }> };
      if (j.code === 'Ok' && j.routes?.[0]) {
        const c = j.routes[0].geometry.coordinates;
        return { lat: Float64Array.from(c.map((p) => p[1])), lon: Float64Array.from(c.map((p) => p[0])) };
      }
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 1600));
  }
  return null;
}
function distToPath(lat: number, lon: number, path: { lat: Float64Array; lon: Float64Array }): number {
  const cos = Math.cos(lat * D2R);
  let best = 1e12;
  for (let i = 0; i + 1 < path.lat.length; i++) {
    const ax = (path.lon[i] - lon) * M * cos, ay = (path.lat[i] - lat) * M, bx = (path.lon[i + 1] - lon) * M * cos, by = (path.lat[i + 1] - lat) * M;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy, t = l2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}
const pct = (a: number[], q: number) => { const s = [...a].sort((x, y) => x - y); return s.length ? +s[Math.min(s.length - 1, Math.floor(s.length * q))].toFixed(1) : null; };

// 1. Online route A → store it the way the device does (WOC1 round trip)
const onlineA = await osrm(TRIPS.A.from, TRIPS.A.to);
if (!onlineA) throw new Error('OSRM unavailable for the stored trip');
const storedBytes = encodeCorridor(onlineA.lat, onlineA.lon);
const storedBack = decodeCorridor(storedBytes);
const storedLat = new Float64Array(storedBack.length / 2), storedLon = new Float64Array(storedBack.length / 2);
for (let i = 0; i < storedLat.length; i++) { storedLat[i] = storedBack[i * 2]; storedLon[i] = storedBack[i * 2 + 1]; }
const piece: CorridorPiece = { id: 'A', lat: storedLat, lon: storedLon, bbox: [Math.min(...storedLat), Math.min(...storedLon), Math.max(...storedLat), Math.max(...storedLon)] };
const set = new CorridorSet([piece]);
const MAXM = Number(process.env.MAXM ?? 150), GAP_LIMIT = Number(process.env.GAP_LIMIT ?? 150);
await new Promise((r) => setTimeout(r, 1600));

const results: Record<string, unknown>[] = [];
for (const key of ['B', 'C', 'D'] as const) {
  const trip = TRIPS[key];
  const online = await osrm(trip.from, trip.to);
  await new Promise((r) => setTimeout(r, 1600));
  if (!online) { results.push({ trip: key, name: trip.name, skipped: 'online route unavailable' }); console.log(JSON.stringify(results[results.length - 1])); continue; }
  const na = computeNaRoadRoute({ from: { lat: trip.from[0], lon: trip.from[1] }, to: { lat: trip.to[0], lon: trip.to[1], label: trip.name }, profile: 'AUTO_FAST', options: { maxSnapKm: 25 } });
  if (!na.ok) { results.push({ trip: key, name: trip.name, skipped: `no offline route: ${na.reason}` }); console.log(JSON.stringify(results[results.length - 1])); continue; }
  const route = na.route, n = route.pointCount, poly = route.polyline;
  // Measured along the line every 15 m (the generalized VERTICES are ~1 km apart and are not a fair sample of the line).
  const gap: number[] = [], gtmp = { lat: 0, lon: 0, ele: 0 };
  for (let km = 0.05; km < route.totalDistanceKm - 0.05; km += 0.015) { pointAtKm(poly, n, km, gtmp); gap.push(distToPath(gtmp.lat, gtmp.lon, online)); }
  const medGap = pct(gap, 0.5)!, p90Gap = pct(gap, 0.9)!;
  console.log(JSON.stringify({ trip: key, diagnosticOfflineToOnline: { medianM: medGap, p90M: p90Gap, offlineKm: +route.totalDistanceKm.toFixed(1), onlineVertices: online.lat.length, offlineVertices: n } }));
  if (medGap > GAP_LIMIT) { results.push({ trip: key, name: trip.name, skipped: `offline and online routes differ on this trip (median gap ${medGap} m)` }); console.log(JSON.stringify(results[results.length - 1])); continue; }
  const before: number[] = [], after: number[] = [];
  let windows = 0, accepted = 0, coveredKm = 0;
  const total = route.totalDistanceKm;
  for (let k0 = 0.1; k0 < total - 0.1; k0 += 2.5) {
    const k1 = Math.min(total - 0.05, k0 + 2.5);
    windows++;
    const r = snapWindowToCorridors(poly, n, k0, k1, set, 15, MAXM);
    // Rejected windows are still measured: their samples stay on the generalized line.
    const J = Math.floor((k1 - k0) / 0.015) + 1, tmp = { lat: 0, lon: 0, ele: 0 };
    for (let j = 0; j < J; j++) {
      const km = j === J - 1 ? k1 : k0 + j * 0.015;
      pointAtKm(poly, n, km, tmp);
      before.push(distToPath(tmp.lat, tmp.lon, online));
      if (r.ok) {
        const idx = Math.min(j, r.km.length - 1);
        after.push(distToPath(r.lat[idx], r.lon[idx], online));
      } else after.push(distToPath(tmp.lat, tmp.lon, online));
    }
    if (r.ok) { accepted++; coveredKm += k1 - k0; }
  }
  results.push({ trip: key, name: trip.name, maxSnapM: MAXM, offlineToOnlineMedianM: medGap, routeKm: +total.toFixed(1), onlineVertices: online.lat.length, samples: before.length,
    storedCoverPct: +(100 * coveredKm / total).toFixed(0), windowsAccepted: `${accepted}/${windows}`,
    before: { medianM: pct(before, 0.5), p90M: pct(before, 0.9) }, after: { medianM: pct(after, 0.5), p90M: pct(after, 0.9) } });
  console.log(JSON.stringify(results[results.length - 1]));
}
const doc = { measuredAt: new Date().toISOString(), method: 'Online OSRM (OpenStreetMap) route A stored as WOC1; B, C, D are online too but not stored. Offline = generalized graph route snapped to stored centrelines; errors are distances to the ONLINE path of the same trip. Trips where the offline and online routes disagree by > 150 m median are excluded.', storedTrip: TRIPS.A.name, storedBytes: storedBytes.length, storedPoints: onlineA.lat.length, trips: results };
fs.mkdirSync('test-results', { recursive: true });
fs.writeFileSync('test-results/osm-corridor-held-out.json', JSON.stringify(doc, null, 1) + '\n');
console.log('wrote test-results/osm-corridor-held-out.json');
