/**
 * Continental road-graph connectivity audit (offline, deterministic).
 * For every US state + DC, Canadian province/territory and Mexican state, the most populous GeoNames place is
 * snapped to the built-in signed-highway graph and routed from a central hub and to its longitude neighbour.
 * Writes public/continental-connectivity.json (shown on the stats page) and test-results/continental-connectivity.json.
 * This proves graph connectivity and highway-level routing on generalized Natural Earth geometry (~100 m nominal);
 * it does NOT prove ramp-, lane- or access-exact guidance. Nothing is counted as reachable unless a route is returned.
 *   npx tsx scripts/audit-continental-connectivity.ts
 */
import fs from 'node:fs';
import { NORTH_AMERICA_ROAD_KM } from '../src/db/roadInventory';
import { naPlacesText } from '../src/reference/data/geo/naPlaces.generated';
import { NA_ROADNET_META } from '../src/reference/data/geo/naRoadNetwork.generated';
import { computeNaRoadRoute, getNaGraph, NA_FERRY_LINKS, subgraphComponents } from '../src/reference/engine/naRoadGraph';
import type { ComputedRoute } from '../src/reference/types/navigation';
import { isDetailedRoadRoute, isGuidableRoute } from '../src/reference/engine/routingSupport';

type Place = { country: 'US' | 'CA' | 'MX'; code: string; place: string; lat: number; lon: number; pop: number };
const best = new Map<string, Place>();
const all = new Map<string, Place[]>();
for (const line of naPlacesText().trim().split('\n')) {
  const [name, admin, cc, lat, lon, pop] = line.split('|');
  if (cc !== 'US' && cc !== 'CA' && cc !== 'MX') continue;
  if (!admin) continue;
  const key = `${cc}:${admin}`, p = { country: cc, code: admin, place: name, lat: Number(lat), lon: Number(lon), pop: Number(pop) || 0 } as Place;
  all.set(key, [...(all.get(key) ?? []), p]);
  const prior = best.get(key);
  if (!prior || p.pop > prior.pop) best.set(key, p);
}
const places = [...best.values()].sort((a, b) => a.country.localeCompare(b.country) || a.code.localeCompare(b.code));
const hub = { lat: 39.0997, lon: -94.5786, label: 'Kansas City, MO' };
const hub2 = { lat: 39.7392, lon: -104.9903, label: 'Denver, CO' };
const MAX_SNAP_KM = 25;
const KNOWN_NO_ROAD: Record<string, string> = {
  'US:HI': 'Hawaii has no road or vehicle-ferry link to the continent.',
  'CA:NU': 'Nunavut has no road link to the rest of Canada.',
};
function run(from: { lat: number; lon: number }, to: { lat: number; lon: number; label: string }, avoidHighways = false) {
  const r = computeNaRoadRoute({ from, to, profile: 'AUTO_FAST', options: { maxSnapKm: MAX_SNAP_KM, avoid: avoidHighways ? { avoidHighways: true } : undefined } } as Parameters<typeof computeNaRoadRoute>[0]);
  if (!r.ok) return { ok: false as const, reason: `${r.reason}: ${r.message}` };
  const route = r.route as ComputedRoute & { naStats?: Record<string, number> };
  return {
    ok: true as const, km: Math.round(route.totalDistanceKm), hours: Math.round(route.totalDurationMin / 6) / 10,
    steps: route.maneuvers.length, vertices: route.pointCount,
    ferryKm: Math.round(route.naStats?.ferryKm ?? 0), viaModelledFerry: Boolean(route.naStats?.modelledFerryLinks), freewayKm: Math.round(route.naStats?.freewayKm ?? 0), unpavedKm: Math.round(route.naStats?.unpavedKm ?? 0),
    originSnapM: Math.round(r.originSnap.distKm * 1000), destSnapM: Math.round(r.destSnap.distKm * 1000),
  };
}
const t0 = Date.now();
const rows = places.map((p) => {
  const key = `${p.country}:${p.code}`;
  let res = run(hub, { lat: p.lat, lon: p.lon, label: `${p.place}, ${p.code}` });
  if (!res.ok && res.reason.startsWith('SAME_POINT')) res = run(hub2, { lat: p.lat, lon: p.lon, label: `${p.place}, ${p.code}` });
  // If the largest place is on an island or off-network, report whether any other place in the jurisdiction connects.
  let mainlandVia: string | null = null;
  if (!res.ok) for (const alt of (all.get(key) ?? []).sort((a, b) => b.pop - a.pop).slice(1, 12)) {
    if (run(hub, { lat: alt.lat, lon: alt.lon, label: alt.place }).ok) { mainlandVia = alt.place; break; }
  }
  return {
    country: p.country, code: p.code, place: p.place, lat: p.lat, lon: p.lon,
    reachable: res.ok, ...(res.ok ? res : { reason: res.reason }),
    expectedNoRoad: KNOWN_NO_ROAD[key] ?? null, connectedPlace: mainlandVia,
  };
});
// Freeway-free pass: the same jurisdictions, reached using no Freeway/Tollway edge at all (US, state, provincial
// and federal routes only). A result counts only if the returned route contains 0 km of freeway/tollway.
const noFwy = places.map((p) => {
  const key = `${p.country}:${p.code}`;
  let res = run(hub, { lat: p.lat, lon: p.lon, label: `${p.place}, ${p.code}` }, true);
  if (!res.ok && res.reason.startsWith('SAME_POINT')) res = run(hub2, { lat: p.lat, lon: p.lon, label: `${p.place}, ${p.code}` }, true);
  const ok = res.ok && res.freewayKm === 0;
  return { country: p.country, code: p.code, place: p.place, lat: p.lat, lon: p.lon, reachable: ok, ...(res.ok ? { km: res.km, hours: res.hours, steps: res.steps, freewayKm: res.freewayKm } : { reason: res.reason }), expectedNoRoad: KNOWN_NO_ROAD[key] ?? null };
});
const noFwyRing = noFwy.filter((r) => r.reachable).sort((a, b) => a.lon - b.lon);
let noFwyRingOk = 0;
const noFwyRingFailures: string[] = [];
for (let i = 0; i + 1 < noFwyRing.length; i++) {
  const a = noFwyRing[i], b = noFwyRing[i + 1];
  const res = run({ lat: a.lat, lon: a.lon }, { lat: b.lat, lon: b.lon, label: b.place }, true);
  if (res.ok && res.freewayKm === 0) noFwyRingOk++; else noFwyRingFailures.push(`${a.place}, ${a.code} → ${b.place}, ${b.code}: ${res.ok ? `${res.freewayKm} km freeway used` : res.reason}`);
}
// Second, independent proof that it is not only "hub-and-spoke": route each reachable place to its longitude neighbour.
const ring = rows.filter((r) => r.reachable).sort((a, b) => a.lon - b.lon);
let ringOk = 0;
const ringFailures: string[] = [];
for (let i = 0; i + 1 < ring.length; i++) {
  const a = ring[i], b = ring[i + 1];
  const res = run({ lat: a.lat, lon: a.lon }, { lat: b.lat, lon: b.lon, label: b.place });
  if (res.ok) ringOk++; else ringFailures.push(`${a.place}, ${a.code} → ${b.place}, ${b.code}: ${res.reason}`);
}
const by = (c: string) => rows.filter((r) => r.country === c);
const summary = Object.fromEntries(['US', 'CA', 'MX'].map((c) => [c, { jurisdictions: by(c).length, reachable: by(c).filter((r) => r.reachable).length, reachableWithoutFreeways: noFwy.filter((r) => r.country === c && r.reachable).length }]));
// Known freeway-only links in the Natural Earth data: the surface-road network of these areas joins the continent
// only through Freeway/Tollway-class edges there, so a strict no-freeway route cannot reach them from the hub.
const KNOWN_FREEWAY_ONLY_LINK: Record<string, string> = {
  'CA:NS': 'Nova Scotia: the surface routes form a Maritime island of 585 nodes; the only mapped link west (Trans-Canada through the Chignecto isthmus / New Brunswick) is a freeway-class edge in this dataset.',
  'CA:PE': 'Prince Edward Island: same Maritime surface-route island as Nova Scotia; its mainland link is freeway-class in this dataset.',
  'CA:NL': 'Newfoundland: reached only via Nova Scotia (ferry), which itself has no freeway-free link in this dataset.',
  'MX:Baja California': 'Baja California: the peninsula’s surface routes join the continent only through I-8/I-10/I-19/MEX-15D freeway-class edges in this dataset.',
  'MX:Baja California Sur': 'Baja California Sur: same peninsula network as Baja California.',
};
const noFwyUnreachable = noFwy.filter((r) => !r.reachable).map((r) => { const key = `${r.country}:${r.code}`; return { country: r.country, code: r.code, place: r.place, reason: r.expectedNoRoad ?? KNOWN_FREEWAY_ONLY_LINK[key] ?? (r as { reason?: string }).reason ?? 'route used freeway', expected: Boolean(r.expectedNoRoad || KNOWN_FREEWAY_ONLY_LINK[key]) }; });
const unreachable = rows.filter((r) => !r.reachable).map((r) => ({ country: r.country, code: r.code, place: r.place, connectedPlace: r.connectedPlace, reason: r.expectedNoRoad ?? (r as { reason?: string }).reason ?? 'unknown', expected: Boolean(r.expectedNoRoad) }));
// Continental overview contract: named highway-level PLANNING geometry only. The product deliberately
// disables live turn guidance on generalized Natural Earth centrelines, which do not encode legal turns.
const sample = computeNaRoadRoute({ from: { lat: 47.6062, lon: -122.3321 }, to: { lat: 25.7617, lon: -80.1918, label: 'Miami, FL' }, profile: 'AUTO_FAST', options: { maxSnapKm: MAX_SNAP_KM } } as Parameters<typeof computeNaRoadRoute>[0]);
if (!sample.ok) throw new Error('Seattle → Miami did not route');
const sr = sample.route;
let monotonic = true;
for (let i = 1; i < sr.pointCount; i++) if (sr.polyline[i * 4 + 3] < sr.polyline[(i - 1) * 4 + 3]) monotonic = false;
const guidance = {
  route: 'Seattle, WA → Miami, FL', km: Math.round(sr.totalDistanceKm), steps: sr.maneuvers.length, vertices: sr.pointCount,
  guidanceLevel: sr.diagnostics?.guidanceLevel, guidable: isGuidableRoute(sr), presentedAsDetailed: isDetailedRoadRoute(sr),
  everyStepNamed: sr.maneuvers.every((m) => Boolean(m.roadName)), laneClaims: sr.maneuvers.filter((m) => m.turnLanes || m.lanes).length, monotonicGeometry: monotonic,
};
if (guidance.guidanceLevel !== 'HIGHWAY' || guidance.guidable || guidance.presentedAsDetailed || !guidance.everyStepNamed || guidance.laneClaims || !monotonic) { console.error(guidance); throw new Error('Generalized highway planning contract failed'); }
// Ferry contract: Halifax → St. John's must use exactly one announced ferry step and stay monotonic.
const nl = computeNaRoadRoute({ from: { lat: 44.6488, lon: -63.5752 }, to: { lat: 47.5615, lon: -52.7126, label: "St. John's, NL" }, profile: 'AUTO_FAST', options: { maxSnapKm: MAX_SNAP_KM } } as Parameters<typeof computeNaRoadRoute>[0]);
if (!nl.ok) throw new Error(`Halifax → St. John's did not route: ${nl.message}`);
{
  const r = nl.route; let mono = true;
  for (let i = 1; i < r.pointCount; i++) if (r.polyline[i * 4 + 3] < r.polyline[(i - 1) * 4 + 3]) mono = false;
  const boards = r.maneuvers.filter((m) => /^Board the Marine Atlantic ferry/.test(m.instruction));
  const steps = r.maneuvers.every((m, i) => m.stepIndex === i) && r.maneuvers[0].turnType === 'START' && r.maneuvers[r.maneuvers.length - 1].turnType === 'ARRIVE' && r.maneuvers.filter((m) => m.turnType === 'ARRIVE' || m.turnType === 'START').length === 2;
  const endKm = r.polyline[(r.pointCount - 1) * 4 + 3];
  if (!mono || boards.length !== 1 || !steps || Math.abs(endKm - r.totalDistanceKm) > 1 || r.diagnostics?.guidanceLevel !== 'HIGHWAY' || !(r.diagnostics?.warnings ?? []).some((w) => /not modelled/.test(w))) {
    console.error({ mono, boards: boards.length, steps, endKm, total: r.totalDistanceKm }); throw new Error('Ferry route contract failed');
  }
  const avoid = computeNaRoadRoute({ from: { lat: 44.6488, lon: -63.5752 }, to: { lat: 47.5615, lon: -52.7126, label: "St. John's, NL" }, profile: 'AUTO_FAST', options: { maxSnapKm: MAX_SNAP_KM, avoid: { avoidFerries: true } } } as Parameters<typeof computeNaRoadRoute>[0]);
  if (avoid.ok) throw new Error('Avoid-ferries must not use the ferry link');
}
// No-freeway contract: Seattle → Miami and Vancouver → Mexico City must route with 0 km freeway/tollway and announce it.
for (const [from, to, label] of [[{ lat: 47.6062, lon: -122.3321 }, { lat: 25.7617, lon: -80.1918 }, 'Seattle → Miami'], [{ lat: 49.2827, lon: -123.1207 }, { lat: 19.4326, lon: -99.1332 }, 'Vancouver → Mexico City']] as const) {
  const r = computeNaRoadRoute({ from, to: { ...to, label }, profile: 'AUTO_FAST', options: { maxSnapKm: MAX_SNAP_KM, avoid: { avoidHighways: true } } } as Parameters<typeof computeNaRoadRoute>[0]);
  if (!r.ok) throw new Error(`${label} without freeways did not route: ${r.message}`);
  const st = (r.route as ComputedRoute & { naStats?: Record<string, number> }).naStats ?? {};
  if ((st.freewayKm ?? 0) !== 0 || !(r.route.diagnostics?.warnings ?? []).some((w) => /Freeways and tollways excluded/.test(w)) || r.route.diagnostics?.guidanceLevel !== 'HIGHWAY') { console.error(label, st, r.route.diagnostics?.warnings); throw new Error('No-freeway contract failed'); }
}
// ---- Modes that restrict the road classes: no Interstates, and state/provincial routes only ----
type Avoid = { avoidInterstates?: boolean; avoidStateRoutes?: boolean; stateRoutesOnly?: boolean; avoidHighways?: boolean };
function runAvoid(from: { lat: number; lon: number }, to: { lat: number; lon: number; label: string }, avoid: Avoid) {
  const r = computeNaRoadRoute({ from, to, profile: 'AUTO_FAST', options: { maxSnapKm: MAX_SNAP_KM, avoid } } as Parameters<typeof computeNaRoadRoute>[0]);
  if (!r.ok) return { ok: false as const, reason: r.reason, message: r.message };
  const st = (r.route as ComputedRoute & { naStats?: Record<string, number> }).naStats ?? {};
  return { ok: true as const, km: Math.round(r.route.totalDistanceKm), steps: r.route.maneuvers.length, interstateKm: Math.round(st.interstateKm ?? 0), federalKm: Math.round(st.federalKm ?? 0), stateKm: Math.round(st.stateKm ?? 0), otherKm: Math.round(st.otherKm ?? 0), freewayKm: Math.round(st.freewayKm ?? 0) };
}
const noInt = places.map((p) => {
  let res = runAvoid(hub, { lat: p.lat, lon: p.lon, label: p.place }, { avoidInterstates: true });
  if (!res.ok && res.reason === 'SAME_POINT') res = runAvoid(hub2, { lat: p.lat, lon: p.lon, label: p.place }, { avoidInterstates: true });
  const key = `${p.country}:${p.code}`;
  return { country: p.country, code: p.code, place: p.place, lat: p.lat, lon: p.lon, reachable: res.ok && res.interstateKm === 0, ...(res.ok ? { km: res.km, federalKm: res.federalKm, stateKm: res.stateKm, interstateKm: res.interstateKm } : { reason: res.message }), expectedNoRoad: KNOWN_NO_ROAD[key] ?? null };
});
const noIntRing = noInt.filter((r) => r.reachable).sort((a, b) => a.lon - b.lon);
let noIntRingOk = 0; const noIntRingFailures: string[] = [];
for (let i = 0; i + 1 < noIntRing.length; i++) { const a = noIntRing[i], b = noIntRing[i + 1]; const r = runAvoid({ lat: a.lat, lon: a.lon }, { lat: b.lat, lon: b.lon, label: b.place }, { avoidInterstates: true }); if (r.ok && r.interstateKm === 0) noIntRingOk++; else noIntRingFailures.push(`${a.place} → ${b.place}: ${r.ok ? `${r.interstateKm} km Interstate` : r.message}`); }
const noIntUnreachable = noInt.filter((r) => !r.reachable).map((r) => ({ country: r.country, code: r.code, place: r.place, reason: r.expectedNoRoad ?? (r as { reason?: string }).reason ?? 'route used an Interstate', expected: Boolean(r.expectedNoRoad || /Newfoundland|Prince Edward|Nova Scotia|Baja/.test(String((r as { reason?: string }).reason ?? ''))) }));
// State/provincial routes only: measure fragmentation and try each jurisdiction's two largest places (same jurisdiction).
const g = getNaGraph(), so = subgraphComponents(g, 'stateOnly'), sizes = [...so.sizes.values()].sort((a, b) => b - a);
let stateIntraOk = 0, stateIntraTried = 0, stateHubOk = 0; const stateIntra: Array<{ jurisdiction: string; a: string; b: string; km?: number; ok: boolean }> = [];
for (const [key, list] of all) {
  const top = [...list].sort((a, b) => b.pop - a.pop).slice(0, 2);
  if (top.length < 2) continue;
  stateIntraTried++;
  const r = runAvoid({ lat: top[0].lat, lon: top[0].lon }, { lat: top[1].lat, lon: top[1].lon, label: top[1].place }, { stateRoutesOnly: true });
  const ok = r.ok && r.interstateKm + r.federalKm === 0; if (ok) stateIntraOk++;
  stateIntra.push({ jurisdiction: key, a: top[0].place, b: top[1].place, ok, km: r.ok ? r.km : undefined });
}
for (const p of places) { const r = runAvoid(hub, { lat: p.lat, lon: p.lon, label: p.place }, { stateRoutesOnly: true }); if (r.ok && r.interstateKm + r.federalKm === 0) stateHubOk++; }
const stateOnly = { nodes: g.nodeCount, activeNodes: so.activeNodes, pieces: sizes.length, largestPieceNodes: sizes[0], largestPiecePct: Math.round((1000 * sizes[0]) / g.nodeCount) / 10, secondPieceNodes: sizes[1], reachableFromHub: stateHubOk, jurisdictions: places.length, sameJurisdictionPairsOk: stateIntraOk, sameJurisdictionPairsTried: stateIntraTried, intra: stateIntra };
const noInterstateGraph = subgraphComponents(g, 'noInterstate'), niSizes = [...noInterstateGraph.sizes.values()].sort((a, b) => b - a);
// Non-Interstate + Non-State/Provincial (Federal US/Trans-Canada/MEX + unnumbered regional/local connectors; 0 km Interstate, 0 km State):
const ninsGraph = subgraphComponents(g, 'noInterstateNoState'), ninsSizes = [...ninsGraph.sizes.values()].sort((a, b) => b - a);
const noIntNoState = places.map((p) => {
  let res = runAvoid(hub, { lat: p.lat, lon: p.lon, label: p.place }, { avoidInterstates: true, avoidStateRoutes: true });
  if (!res.ok && res.reason === 'SAME_POINT') res = runAvoid(hub2, { lat: p.lat, lon: p.lon, label: p.place }, { avoidInterstates: true, avoidStateRoutes: true });
  const key = `${p.country}:${p.code}`;
  const ok = res.ok && res.interstateKm === 0 && res.stateKm === 0;
  return { country: p.country, code: p.code, place: p.place, lat: p.lat, lon: p.lon, reachable: ok, ...(res.ok ? { km: res.km, federalKm: res.federalKm, otherKm: res.otherKm, stateKm: res.stateKm, interstateKm: res.interstateKm } : { reason: res.message }), expectedNoRoad: KNOWN_NO_ROAD[key] ?? null };
});
const ninsRing = noIntNoState.filter((r) => r.reachable).sort((a, b) => a.lon - b.lon);
let ninsRingOk = 0;
for (let i = 0; i + 1 < ninsRing.length; i++) {
  const a = ninsRing[i], b = ninsRing[i + 1];
  const r = runAvoid({ lat: a.lat, lon: a.lon }, { lat: b.lat, lon: b.lon, label: b.place }, { avoidInterstates: true, avoidStateRoutes: true });
  if (r.ok && r.interstateKm === 0 && r.stateKm === 0) ninsRingOk++;
}
const otherGraph = subgraphComponents(g, 'otherOnly'), otherSizes = [...otherGraph.sizes.values()].sort((a, b) => b - a);

// Contracts: coast-to-coast without any Interstate, coast-to-coast + tri-national without any Interstate OR state route,
// and state-routes-only must refuse a cross-country trip instead of cheating.
{
  const r = computeNaRoadRoute({ from: { lat: 47.6062, lon: -122.3321 }, to: { lat: 25.7617, lon: -80.1918, label: 'Miami, FL' }, profile: 'AUTO_FAST', options: { maxSnapKm: MAX_SNAP_KM, avoid: { avoidInterstates: true } } } as Parameters<typeof computeNaRoadRoute>[0]);
  if (!r.ok) throw new Error(`Seattle → Miami without Interstates did not route: ${r.message}`);
  const st = (r.route as ComputedRoute & { naStats?: Record<string, number> }).naStats ?? {};
  if ((st.interstateKm ?? 0) !== 0 || !(r.route.diagnostics?.warnings ?? []).some((w) => /No Interstate used/.test(w)) || r.route.diagnostics?.guidanceLevel !== 'HIGHWAY') { console.error(st, r.route.diagnostics?.warnings); throw new Error('No-Interstate contract failed'); }
  for (const [from, to, label] of [
    [{ lat: 47.6062, lon: -122.3321 }, { lat: 25.7617, lon: -80.1918 }, 'Seattle → Miami (no Interstate, no state)'],
    [{ lat: 41.8781, lon: -87.6298 }, { lat: 19.4326, lon: -99.1332 }, 'Chicago → Mexico City (no Interstate, no state)'],
  ] as const) {
    const ns = computeNaRoadRoute({ from, to: { ...to, label }, profile: 'AUTO_FAST', options: { maxSnapKm: MAX_SNAP_KM, avoid: { avoidInterstates: true, avoidStateRoutes: true } } } as Parameters<typeof computeNaRoadRoute>[0]);
    if (!ns.ok) throw new Error(`${label} did not route: ${ns.message}`);
    const nst = (ns.route as ComputedRoute & { naStats?: Record<string, number> }).naStats ?? {};
    if ((nst.interstateKm ?? 0) !== 0 || (nst.stateKm ?? 0) !== 0) throw new Error(`${label} violated policy: ${JSON.stringify(nst)}`);
  }
  const so2 = computeNaRoadRoute({ from: { lat: 47.6062, lon: -122.3321 }, to: { lat: 25.7617, lon: -80.1918, label: 'Miami, FL' }, profile: 'AUTO_FAST', options: { maxSnapKm: MAX_SNAP_KM, avoid: { stateRoutesOnly: true } } } as Parameters<typeof computeNaRoadRoute>[0]);
  if (so2.ok && ((so2.route as ComputedRoute & { naStats?: Record<string, number> }).naStats?.interstateKm ?? 0) + ((so2.route as ComputedRoute & { naStats?: Record<string, number> }).naStats?.federalKm ?? 0) + ((so2.route as ComputedRoute & { naStats?: Record<string, number> }).naStats?.otherKm ?? 0) > 0) throw new Error('State-routes-only returned a route that uses non-state roads');
  if (so2.ok) console.error('NOTE: state-routes-only found a Seattle → Miami route (unexpected); recorded as is.');
}
// Cross-country overview example. Road-class tags are checked, but any inferred junction
// remains counted separately, and a modeled route is not a verified border itinerary.
const tri = computeNaRoadRoute({ from: { lat: 43.6532, lon: -79.3832 }, to: { lat: 19.4326, lon: -99.1332, label: 'Mexico City' },
  profile: 'AUTO_FAST', options: { maxSnapKm: MAX_SNAP_KM, avoid: { avoidInterstates: true, avoidStateRoutes: true } } });
let combinedExample: object;
if (tri.ok) {
  const m = (tri.route as ComputedRoute & { naStats?: Record<string, number> }).naStats!;
  if (m.interstateKm !== 0 || m.stateKm !== 0) throw Error('Combined source-class filter failed');
  combinedExample = { route: 'Toronto → Mexico City', km: Math.round(tri.route.totalDistanceKm), interstateKm: 0, stateKm: 0,
    federalKm: Math.round(m.federalKm), inferredLinks: m.bridgeCount, inferredKm: +m.bridgeKm.toFixed(2), regions: tri.route.crossedRegions, verifiedLegalRoute: false };
} else combinedExample = { route: 'Toronto → Mexico City', reason: tri.message, verifiedLegalRoute: false };
const moduleBytes = fs.statSync('src/reference/data/geo/naRoadNetwork.generated.ts').size;

const doc = {
  generatedAt: new Date().toISOString(),
  graph: {
    source: NA_ROADNET_META.source, builtAt: NA_ROADNET_META.builtAt, nodes: NA_ROADNET_META.nodes, edges: NA_ROADNET_META.edges,
    signedEdges: NA_ROADNET_META.signedEdges, unnumberedEdges: NA_ROADNET_META.unnumberedEdges,
    totalKm: NA_ROADNET_META.totalKm, signedKm: NA_ROADNET_META.signedKm, unnumberedKm: NA_ROADNET_META.unnumberedKm,
    datasetSharePct: NA_ROADNET_META.datasetSharePct,
    components: NA_ROADNET_META.components, mainComponentPct: NA_ROADNET_META.mainComponentPct,
    binaryBytes: NA_ROADNET_META.binaryBytes, moduleBytes, roadLengthReferenceKm: NORTH_AMERICA_ROAD_KM,
    geometry: 'Generalized Natural Earth 1:10m linework and flagged inferred links, not physical road coverage. No verified access, ramps, lanes, one-way carriageways, turn restrictions or closures.',
  },
  method: { hub: hub.label, profile: 'AUTO_FAST', maxSnapKm: MAX_SNAP_KM, representative: 'most populous GeoNames place per jurisdiction', ringPairs: Math.max(0, ring.length - 1) },
  summary, total: { jurisdictions: rows.length, reachable: rows.filter((r) => r.reachable).length, ringRoutesOk: ringOk, ringRoutesTried: Math.max(0, ring.length - 1), reachableWithoutFreeways: noFwy.filter((r) => r.reachable).length, noFreewayRingOk: noFwyRingOk, noFreewayRingTried: Math.max(0, noFwyRing.length - 1) },
  noInterstate: { method: 'avoidInterstates=true; counted only when the returned route has 0 km of Interstate-class edges', reachable: noInt.filter((r) => r.reachable).length, jurisdictions: noInt.length, ringOk: noIntRingOk, ringTried: Math.max(0, noIntRing.length - 1), ringFailures: noIntRingFailures, unreachable: noIntUnreachable, largestPieceNodes: niSizes[0], largestPiecePct: Math.round((1000 * niSizes[0]) / g.nodeCount) / 10, pieces: niSizes.length },
  noInterstateNoState: {
    method: 'avoidInterstates=true && avoidStateRoutes=true; counted only when the returned route has 0 km of Interstate and 0 km of State/Provincial edges (uses Federal + regional/local non-state roads)',
    reachable: noIntNoState.filter((r) => r.reachable).length,
    jurisdictions: noIntNoState.length,
    byCountry: Object.fromEntries(['US', 'CA', 'MX'].map((c) => [c, { jurisdictions: noIntNoState.filter((r) => r.country === c).length, reachable: noIntNoState.filter((r) => r.country === c && r.reachable).length }])),
    ringOk: ninsRingOk,
    ringTried: Math.max(0, ninsRing.length - 1),
    activeNodes: ninsGraph.activeNodes,
    largestPieceNodes: ninsSizes[0],
    largestPiecePct: Math.round((1000 * ninsSizes[0]) / Math.max(1, ninsGraph.activeNodes)) / 10,
    pieces: ninsSizes.length,
  },
  unnumberedLocalOnly: {
    method: 'class===Other (non-Interstate, non-Federal, non-State regional/local connectors only); audited honestly without federal highway bridges',
    activeNodes: otherGraph.activeNodes,
    largestPieceNodes: otherSizes[0],
    largestPiecePctOfActive: Math.round((1000 * otherSizes[0]) / Math.max(1, otherGraph.activeNodes)) / 10,
    pieces: otherSizes.length,
  },
  combinedExample,
  stateRoutesOnly: stateOnly,
  noFreeway: { method: 'avoidHighways=true; counted only when the returned route has 0 km of Freeway/Tollway edges', unreachable: noFwyUnreachable, ringFailures: noFwyRingFailures, jurisdictions: noFwy },
  ferryLinks: NA_FERRY_LINKS.map((l) => ({ name: l.name, km: l.km, hours: l.hours })),
  viaModelledFerry: rows.filter((r) => (r as { viaModelledFerry?: boolean }).viaModelledFerry).map((r) => `${r.place}, ${r.code}`),
  guidance, unreachable, ringFailures, computeSeconds: Math.round((Date.now() - t0) / 100) / 10, jurisdictions: rows,
};
fs.mkdirSync('test-results', { recursive: true });
fs.writeFileSync('public/continental-connectivity.json', JSON.stringify(doc) + '\n');
fs.writeFileSync('test-results/continental-connectivity.json', JSON.stringify(doc, null, 1) + '\n');
console.log(JSON.stringify({ summary, total: doc.total, noFreewayUnreachable: noFwyUnreachable, noFreewayRingFailures: noFwyRingFailures.slice(0, 8), viaModelledFerry: doc.viaModelledFerry, guidance, unreachable, ringFailures: ringFailures.slice(0, 8), seconds: doc.computeSeconds }, null, 1));
const unexpected = unreachable.filter((u) => !u.expected);
const unexpectedNoFwy = noFwyUnreachable.filter((u) => !u.expected);
if (unexpected.length || ringFailures.length || unexpectedNoFwy.length || noFwyRingFailures.length) process.exitCode = 2;
