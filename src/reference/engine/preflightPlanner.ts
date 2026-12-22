/**
 * preflightPlanner.ts — Route-specific pre-departure offline partition planner & seam auditor.
 *
 * Given an arbitrary A→B trip (or active ComputedRoute), determines the exact bounded set of
 * offline payloads across every layer:
 *   1. Detailed OSM WNG5 routing excerpts (origin, destination, intermediate corridor windows)
 *   2. Census TIGER/Line 2024 PRISECROADS state-route planning chunks (PRZ2, corridor-pruned)
 *   3. Bounded OSM city main-street sectors (arterial hybrid access legs)
 *   4. Bounded TIGER county display/search chunks (origin & destination counties only)
 *
 * Honesty rules:
 *  - Never claims statewide or national continuous street coverage from bounded excerpts.
 *  - Deduplicates shared SHA-256 parts against already-saved Cache Storage receipts so byte
 *    budgets reflect actual remaining download bytes.
 *  - Separates STREET (turn-restricted WNG5), HIGHWAY (continental signed network), and
 *    PREVIEW (Census PRISEC centreline) honestly.
 */
import type { ComputedRoute } from '../types/navigation';
import type { Neighborhood as NeighborhoodArea } from './neighborhoodBuildings';
import type { PrsIndexEntry } from './prisecGraph';
import { bboxDistanceToSegmentDeg, corridorStates, prsHaversineKm, stateMapPart } from './prisecGraph';
import { areaItem, type LibraryItem, type Receipt } from './deviceLibrary';
import type { CitySectorIndexEntry } from '../data/geo/cityMainStreets.generated';
import { OFFLINE_CORRIDORS } from '../data/offlineCorridors';

export interface PreflightEndpoint {
  lat: number;
  lon: number;
  label?: string;
}

export interface PreflightCatalogs {
  areas: NeighborhoodArea[];
  prisecStates: PrsIndexEntry[];
  citySectors: CitySectorIndexEntry[];
  savedReceipts: Receipt[];
}

export type SeamCoverageTier =
  | 'SAME_EXCERPT_STREET'
  | 'MULTI_EXCERPT_ADJACENT'
  | 'ENDPOINTS_EXCERPT_PLUS_HIGHWAY'
  | 'ONE_ENDPOINT_EXCERPT_PLUS_HIGHWAY'
  | 'HIGHWAY_AND_STATE_PREVIEW_ONLY'
  | 'DISCONNECTED_OFFLINE';

export interface PreflightLayerPlan {
  id: string;
  label: string;
  layer: 'EXCERPT' | 'STATE_ROUTES' | 'MAIN_STREETS';
  bytes: number;
  alreadySaved: boolean;
  item: LibraryItem;
  role: 'origin' | 'destination' | 'corridor';
}

export interface TripPreflightPlan {
  from: PreflightEndpoint;
  to: PreflightEndpoint;
  straightLineKm: number;
  coverageTier: SeamCoverageTier;
  honestSummary: string;
  originExcerpt: NeighborhoodArea | null;
  destExcerpt: NeighborhoodArea | null;
  adjacentSeamCount: number;
  parts: PreflightLayerPlan[];
  totalUniqueBytes: number;
  alreadySavedBytes: number;
  remainingDownloadBytes: number;
  estimatedWorkingRamBytes: number;
  fitsWatchS6Budget: boolean;
  fitsWatchUltraBudget: boolean;
  warnings: string[];
}

const WATCH_S6_WORKING_CAP = 24 * 1024 * 1024;
const WATCH_ULTRA_WORKING_CAP = 48 * 1024 * 1024;

function pointInBounds(bounds: [number, number, number, number], lat: number, lon: number, pad = 0.002): boolean {
  // NeighborhoodArea.bounds = [west, south, east, north]
  const [w, s, e, n] = bounds;
  return lat >= s - pad && lat <= n + pad && lon >= w - pad && lon <= e + pad;
}

function pointInCityBbox(bbox: [number, number, number, number], lat: number, lon: number, pad = 0.003): boolean {
  // CitySectorIndexEntry.bbox = [south, west, north, east]
  const [s, w, n, e] = bbox;
  return lat >= s - pad && lat <= n + pad && lon >= w - pad && lon <= e + pad;
}

function bboxesOverlap(a: [number, number, number, number], b: [number, number, number, number], padDeg = 0.002): boolean {
  // [w, s, e, n]
  return a[0] <= b[2] + padDeg && a[2] >= b[0] - padDeg && a[1] <= b[3] + padDeg && a[3] >= b[1] - padDeg;
}

/**
 * Computes an exact, bounded pre-departure offline download & readiness plan for any A→B trip.
 * Pure & synchronous over already-loaded catalogs; zero network I/O.
 */
export function buildTripPreflightPlan(
  from: PreflightEndpoint,
  to: PreflightEndpoint,
  catalogs: PreflightCatalogs,
  activeRoute?: ComputedRoute | null,
): TripPreflightPlan {
  const straightLineKm = Math.round(prsHaversineKm(from.lat, from.lon, to.lat, to.lon) * 10) / 10;
  const savedUrls = new Set<string>();
  for (const r of catalogs.savedReceipts) {
    for (const p of r.parts) savedUrls.add(p.url);
  }
  const savedIds = new Set(catalogs.savedReceipts.map((r) => r.id));

  // 1. Find WNG5 detailed routing excerpts covering origin, destination, and corridor
  const originExcerpt = catalogs.areas.find((a) => pointInBounds(a.bounds, from.lat, from.lon)) ?? null;
  const destExcerpt = catalogs.areas.find((a) => pointInBounds(a.bounds, to.lat, to.lon)) ?? null;

  const corridorExcerpts: Array<{ area: NeighborhoodArea; role: 'origin' | 'destination' | 'corridor' }> = [];
  const seenExcerptIds = new Set<string>();
  const addExcerpt = (area: NeighborhoodArea | null, role: 'origin' | 'destination' | 'corridor') => {
    if (!area || seenExcerptIds.has(area.id)) return;
    seenExcerptIds.add(area.id);
    corridorExcerpts.push({ area, role });
  };
  addExcerpt(originExcerpt, 'origin');
  addExcerpt(destExcerpt, 'destination');

  // For short trips (<= 25 km), include any adjacent/intermediate excerpts along the chord so directed seams can join
  if (straightLineKm <= 25) {
    for (const a of catalogs.areas) {
      if (seenExcerptIds.has(a.id)) continue;
      // Convert [w,s,e,n] → [s,w,n,e] for bboxDistanceToSegmentDeg
      const d = bboxDistanceToSegmentDeg([a.bounds[1], a.bounds[0], a.bounds[3], a.bounds[2]], from.lat, from.lon, to.lat, to.lon);
      if (d <= 0.015 && corridorExcerpts.length < 6) {
        addExcerpt(a, 'corridor');
      }
    }
  }

  // Count bounding-box overlaps only. An overlap does NOT prove a directed OSM handoff.
  let adjacentSeamCount = 0;
  for (let i = 0; i < corridorExcerpts.length; i++) {
    for (let j = i + 1; j < corridorExcerpts.length; j++) {
      if (bboxesOverlap(corridorExcerpts[i].area.bounds, corridorExcerpts[j].area.bounds, 0.0015)) {
        adjacentSeamCount++;
      }
    }
  }

  // 2. Find installed city main-street sectors at origin/destination for hybrid street-to-highway access
  const matchedSectors: Array<{ sec: CitySectorIndexEntry; role: 'origin' | 'destination' }> = [];
  const seenSecIds = new Set<string>();
  for (const [pt, role] of [[from, 'origin'], [to, 'destination']] as const) {
    const hit = catalogs.citySectors.find((s) => s.installed && s.asset?.sha256 && pointInCityBbox(s.bbox, pt.lat, pt.lon));
    if (hit && !seenSecIds.has(hit.id)) {
      seenSecIds.add(hit.id);
      matchedSectors.push({ sec: hit, role });
    }
  }

  // 3. Find Census PRISECROADS state-route chunks along the corridor (US bounds only)
  const inUs = (p: PreflightEndpoint) => p.lat >= 17 && p.lat <= 72 && p.lon >= -180 && p.lon <= -64;
  const needStates = !(originExcerpt && destExcerpt && originExcerpt.id === destExcerpt.id) && (inUs(from) || inUs(to));
  let matchedStates: PrsIndexEntry[] = [];
  if (needStates && catalogs.prisecStates.length > 0) {
    // If an active route polyline exists, sample waypoints along it so curved corridors pick exact crossed states
    if (activeRoute && activeRoute.pointCount >= 4) {
      const stateSet = new Map<string, PrsIndexEntry>();
      const step = Math.max(1, Math.floor(activeRoute.pointCount / 16));
      for (let i = 0; i < activeRoute.pointCount - 1; i += step) {
        const j = Math.min(activeRoute.pointCount - 1, i + step);
        const a = { lat: activeRoute.polyline[i * 4], lon: activeRoute.polyline[i * 4 + 1] };
        const b = { lat: activeRoute.polyline[j * 4], lon: activeRoute.polyline[j * 4 + 1] };
        for (const st of corridorStates(catalogs.prisecStates, a, b)) {
          stateSet.set(st.state, st);
        }
      }
      matchedStates = [...stateSet.values()].sort((a, b) => a.state.localeCompare(b.state));
    } else {
      matchedStates = corridorStates(catalogs.prisecStates, from, to);
    }
  }

  // 4. Assemble deduplicated PreflightLayerPlan items & exact byte budgets
  const parts: PreflightLayerPlan[] = [];
  const uniquePartBytes = new Map<string, number>();
  const savedUniquePartBytes = new Map<string, number>();

  const registerItem = (item: LibraryItem, layer: PreflightLayerPlan['layer'], role: PreflightLayerPlan['role']) => {
    const bytes = item.parts.reduce((sum, p) => sum + (p.bytes || 0), 0);
    const alreadySaved = savedIds.has(item.id) || (item.parts.length > 0 && item.parts.every((p) => savedUrls.has(p.url)));
    for (const p of item.parts) {
      uniquePartBytes.set(p.url, p.bytes || 0);
      if (savedUrls.has(p.url) || alreadySaved) savedUniquePartBytes.set(p.url, p.bytes || 0);
    }
    parts.push({ id: item.id, label: item.label, layer, bytes, alreadySaved, item, role });
  };

  for (const { area, role } of corridorExcerpts) {
    registerItem(areaItem(area), 'EXCERPT', role);
  }
  for (const { sec, role } of matchedSectors) {
    const item: LibraryItem = {
      id: `arterials:${sec.id}`,
      label: sec.name,
      place: 'OSM main-street window · bounded',
      kind: 'Main streets',
      detail: `${sec.roads.toLocaleString()} mapped way records in the source window. SHA-256 checked on save.`,
      parts: [{ url: `${sec.asset.path}?sha256=${sec.asset.sha256}`, sha: sec.asset.sha256, bytes: sec.asset.bytes }],
    };
    registerItem(item, 'MAIN_STREETS', role);
  }
  for (const st of matchedStates) {
    const part = stateMapPart(st);
    const item: LibraryItem = {
      id: `prisec:${st.state}`,
      label: `${st.state} state routes`,
      place: 'Census TIGER 2024 PRISECROADS',
      kind: 'State routes',
      detail: `${st.edges.toLocaleString()} source edges · ${st.km.toLocaleString()} km · planning previews only.`,
      parts: [part],
    };
    registerItem(item, 'STATE_ROUTES', 'corridor');
  }

  const totalUniqueBytes = [...uniquePartBytes.values()].reduce((a, b) => a + b, 0);
  const alreadySavedBytes = [...savedUniquePartBytes.values()].reduce((a, b) => a + b, 0);
  const remainingDownloadBytes = Math.max(0, totalUniqueBytes - alreadySavedBytes);

  // Estimate working RAM from the actual PRZ2/WNG5 formulas used by prisecGraph.ts
  const stateWorkingRam = matchedStates.reduce((n, st) => n + st.rawBytes + 110 * st.edges + 85 * st.nodes, 0);
  const excerptWorkingRam = corridorExcerpts.length * 1_600_000;
  const sectorWorkingRam = matchedSectors.length * 900_000;
  const estimatedWorkingRamBytes = stateWorkingRam + excerptWorkingRam + sectorWorkingRam;

  // 5. Honest coverage tier & disclosures
  let coverageTier: SeamCoverageTier;
  let honestSummary: string;
  const warnings: string[] = [];

  // Only the exact, route-tested endpoints from the verified corridor suite establish a seam.
  // A bbox overlap or same postcode cannot establish directed/legal connectivity.
  const testedTrip = OFFLINE_CORRIDORS.find(c => c.localOnly
    && c.shards.every(id => seenExcerptIds.has(id))
    && prsHaversineKm(from.lat, from.lon, c.from.lat, c.from.lon) < 0.10
    && prsHaversineKm(to.lat, to.lon, c.to.lat, c.to.lon) < 0.10);
  if (originExcerpt && destExcerpt && originExcerpt.id === destExcerpt.id) {
    coverageTier = 'SAME_EXCERPT_STREET';
    honestSummary = `Both endpoints lie inside ${originExcerpt.city} (${originExcerpt.abbr}). A WNG5 street graph is available inside this bounded excerpt; run A→B to verify reachability.`;
  } else if (originExcerpt && destExcerpt && testedTrip && adjacentSeamCount > 0) {
    coverageTier = 'MULTI_EXCERPT_ADJACENT';
    honestSummary = `${testedTrip.title}: route-tested directed OSM seam for these endpoints; rerun routing to verify the current path. ${adjacentSeamCount} geometric bbox overlaps alone do not prove other crossings.`;
  } else if (originExcerpt && destExcerpt) {
    coverageTier = 'ENDPOINTS_EXCERPT_PLUS_HIGHWAY';
    honestSummary = `WNG5 windows at both ends (${originExcerpt.city} & ${destExcerpt.city}); ${adjacentSeamCount} bbox overlap candidate(s), no directed seam proven for this trip. The ${straightLineKm} km middle may use a generalized highway preview; do not assume continuous turn-by-turn coverage.`;
  } else if (originExcerpt || destExcerpt) {
    coverageTier = 'ONE_ENDPOINT_EXCERPT_PLUS_HIGHWAY';
    const covered = originExcerpt ?? destExcerpt!;
    honestSummary = `Street excerpt covers ${covered.city} only; the opposite end relies on ${matchedSectors.length ? 'a bounded main-street sector / ' : ''}continental highway overview${matchedStates.length ? ` + ${matchedStates.length} Census state chunk(s)` : ''}.`;
  } else if (matchedStates.length > 0 || matchedSectors.length > 0) {
    coverageTier = 'HIGHWAY_AND_STATE_PREVIEW_ONLY';
    honestSummary = `No WNG5 street excerpt at either endpoint. Offline routing uses the continental highway overview${matchedStates.length ? ` and ${matchedStates.length} Census PRISEC state preview(s)` : ''}${matchedSectors.length ? ` with ${matchedSectors.length} city main-street access sector(s)` : ''}.`;
  } else {
    coverageTier = 'DISCONNECTED_OFFLINE';
    honestSummary = `Neither endpoint has a local street excerpt or US state-route chunk. Continental overview covers signed NA highways; prepare an online OSRM itinerary before departure for door-to-door streets.`;
  }

  if (matchedStates.length > 0) {
    warnings.push('Census PRISEC state chunks are centreline planning previews (no verified one-ways, ramps, lanes or turn restrictions).');
  }
  if (estimatedWorkingRamBytes > WATCH_S6_WORKING_CAP) {
    warnings.push(`Working RAM estimate (${(estimatedWorkingRamBytes / 1048576).toFixed(1)} MiB) exceeds Series 6 24 MiB target; split long trips into shorter legs on older watches.`);
  }
  if (coverageTier !== 'SAME_EXCERPT_STREET' && coverageTier !== 'MULTI_EXCERPT_ADJACENT') {
    warnings.push('For door-to-door turn-by-turn guidance outside bounded excerpts, prepare a Full Itinerary while connected before going offline.');
  }

  return {
    from,
    to,
    straightLineKm,
    coverageTier,
    honestSummary,
    originExcerpt,
    destExcerpt,
    adjacentSeamCount,
    parts,
    totalUniqueBytes,
    alreadySavedBytes,
    remainingDownloadBytes,
    estimatedWorkingRamBytes,
    fitsWatchS6Budget: estimatedWorkingRamBytes <= WATCH_S6_WORKING_CAP,
    fitsWatchUltraBudget: estimatedWorkingRamBytes <= WATCH_ULTRA_WORKING_CAP,
    warnings,
  };
}
