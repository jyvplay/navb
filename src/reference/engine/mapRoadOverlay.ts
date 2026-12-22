import { loadBuildingScene } from './buildingScenes';
import { cullFootprintsOverRoads, type BuildingFootprint } from './buildingGeometry';
import type { AdvOsmRoadClass, SignagePoint } from '../types/navigation';
import type { RoadBBox, RoadTile } from './roadNetwork';
import { getRoutingRecord, listRoutingRecords } from './routingDatabase';
import { getMemoryTier } from './memoryGovernor';
import { inRoadBox, loadBundledRoadTile, ROAD_PACKS } from './bundledRoadPacks';
import { getAllAdvOsmSectors } from './advosmSectorEngine';
import { roadLabel } from './routingSupport';
import { loadVisibleGraphWays } from './geofabrikGraph';
import { decodeEdge, getNaGraph, isUnnumberedNaRoad, naEdgeName, naEdgeType, naEdgesInBBox, naRoadClassOf } from './naRoadGraph';

export interface RoadOverlayLine {
  osmId: number;
  label: string;
  ref?: string;
  cls: AdvOsmRoadClass;
  points: Float32Array; // lat, lon pairs in OSM way order
  bbox: RoadBBox;
}

export interface RoadOverlay {
  lines: RoadOverlayLine[];
  buildings?: BuildingFootprint[];
  /** footprints hidden because they intersect a mapped paved overlay road line */
  buildingsCulledOnRoads?: number;
  detailBounds?: RoadBBox[];
  signs?: SignagePoint[];
  tileCount: number;
  skippedWays: number;
}

const intersects = (a: RoadBBox, b: RoadBBox) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];

function roadClass(tags: Record<string, string>): AdvOsmRoadClass {
  const hw = tags.highway;
  if (hw === 'motorway' || hw === 'trunk' || hw === 'motorway_link' || hw === 'trunk_link') return 'A';
  if (hw === 'primary' || hw === 'primary_link') return 'B';
  if (hw === 'secondary' || hw === 'secondary_link') return 'C';
  if (hw === 'tertiary' || hw === 'tertiary_link') return 'D';
  if (hw === 'path' || hw === 'footway' || hw === 'steps' || hw === 'cycleway') return '5';
  if (hw === 'track') return '2';
  if (hw === 'service') return '4';
  if (/gravel|dirt|sand|ground|unpaved|earth/.test(tags.surface ?? '')) return '1';
  return 'E';
}

/** Load only nearby VERIFIED stored OSM ways, never draw inferred hub connectors. */
export async function loadRoadOverlay(box: RoadBBox, lowRam = false, includeOverview = true, signal?: AbortSignal): Promise<RoadOverlay> {
  const tier = getMemoryTier(lowRam);
  const maxBytes = tier === 'high' ? 6 * 1024 * 1024 : tier === 'mid' ? (lowRam ? 3 * 1024 * 1024 : 5 * 1024 * 1024) : lowRam ? 2 * 1024 * 1024 : 4 * 1024 * 1024;
  const maxTiles = tier === 'high' ? 14 : tier === 'mid' ? (lowRam ? 8 : 12) : lowRam ? 6 : 10;
  const maxLines = tier === 'high' ? 6500 : tier === 'mid' ? 5500 : 4500;
  const centerLon = (box[0] + box[2]) * 0.5;
  const centerLat = (box[1] + box[3]) * 0.5;
  let records: Awaited<ReturnType<typeof listRoutingRecords>> = [];
  try {
    records = (await listRoutingRecords('roads'))
      .filter(r => r.bbox && intersects(r.bbox, box))
      .sort((a, b) => {
        const dist = (r: typeof a) => Math.hypot(((r.bbox![0] + r.bbox![2]) * 0.5 - centerLon) * Math.cos(centerLat * Math.PI / 180), (r.bbox![1] + r.bbox![3]) * 0.5 - centerLat);
        return dist(a) - dist(b);
      });
  } catch { /* built-in packs are independent of IndexedDB */ }

  const lines: RoadOverlayLine[] = [];
  const detailBounds: RoadBBox[] = [];
  const seenWays = new Set<number>();
  let bytes = 0, tileCount = 0, skippedWays = 0;
  const signs = new Map<string, SignagePoint>();
  const candidates = [
    ...records.map(r => ({ bytes: r.bytes, load: async () => (await getRoutingRecord<RoadTile>(r.key))?.data ?? null })),
    ...ROAD_PACKS.filter(p => intersects(p.bbox, box)).map(p => ({ bytes: p.roads.rawBytes, load: () => loadBundledRoadTile(p, signal) })),
  ];
  for (const record of candidates) {
    signal?.throwIfAborted();
    if (tileCount >= maxTiles) break;
    if (bytes + record.bytes > maxBytes) continue;
    const tile = await record.load().catch(() => null);
    if (!tile || tile.version !== 1 || !Array.isArray(tile.nodes) || !Array.isArray(tile.ways)) continue;
    bytes += record.bytes;
    tileCount++;
    if (tile.coverage) detailBounds.push(tile.coverage);
    for (const sign of tile.signs ?? []) if (inRoadBox(box, sign.lat, sign.lon)) signs.set(sign.id, sign);
    const nodes = new Map(tile.nodes.map(([id, lat, lon]) => [id, [lat, lon] as const]));
    for (const way of tile.ways) {
      if (seenWays.has(way.id)) continue;
      seenWays.add(way.id);
      if (lines.length >= maxLines) { skippedWays++; continue; }
      const points = new Float32Array(way.nodes.length * 2);
      let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
      let complete = true;
      for (let i = 0; i < way.nodes.length; i++) {
        const coord = nodes.get(way.nodes[i]);
        if (!coord) { complete = false; break; }
        const [lat, lon] = coord;
        points[i * 2] = lat; points[i * 2 + 1] = lon;
        minLon = Math.min(minLon, lon); maxLon = Math.max(maxLon, lon);
        minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat);
      }
      if (!complete || !intersects([minLon, minLat, maxLon, maxLat], box)) continue;
      lines.push({ osmId: way.id, label: roadLabel(way.tags.name, way.tags.ref, way.id), cls: roadClass(way.tags), ref: way.tags.ref?.split(';')[0]?.trim(), points, bbox: [minLon, minLat, maxLon, maxLat] });
    }
  }
  // Installed WNG5 routing shards (neighborhoods, 36+ metros, Front Range, full states, and 68 NA highway-backbone shards):
  // guarantees real OSM roads and street names are drawn on the starting view and across North America even when /packs/*.bin are absent.
  if (lines.length < maxLines) {
    try {
      const wng = await loadVisibleGraphWays(box, maxLines - lines.length, signal);
      for (const b of wng.detailBounds) detailBounds.push(b);
      if (wng.lines.length > 0) tileCount++;
      for (const wl of wng.lines) {
        if (lines.length >= maxLines) { skippedWays++; break; }
        lines.push({
          osmId: wl.osmId,
          label: wl.label || roadLabel('', wl.ref, wl.osmId),
          ref: wl.ref,
          cls: roadClass({ highway: wl.hw }),
          points: wl.points,
          bbox: wl.bbox,
        });
      }
    } catch { /* best-effort; never block overlay */ }
  }
  // Built-in continent-wide signed-road network (Natural Earth 10m): real highway/state-route
  // geometry everywhere in North America, drawn beneath any downloaded OSM street tiles.
  try {
    if (includeOverview) {
    const g = getNaGraph();
    const budget = tier === 'high' ? 1200 : tier === 'mid' ? (lowRam ? 500 : 950) : lowRam ? 350 : 800;
    const edges = naEdgesInBBox(box[0], box[1], box[2], box[3], budget * 2);
    // Interstates/freeways first so a tight budget never drops the main road.
    edges.sort((a, b) => (g.eFlags[a] & 0x0f) - (g.eFlags[b] & 0x0f));
    for (const e of edges.slice(0, budget)) {
      const pts = decodeEdge(g, e);
      const points = new Float32Array(pts.length);
      let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
      for (let i = 0; i < pts.length; i += 2) {
        points[i] = pts[i]; points[i + 1] = pts[i + 1];
        minLat = Math.min(minLat, pts[i]); maxLat = Math.max(maxLat, pts[i]);
        minLon = Math.min(minLon, pts[i + 1]); maxLon = Math.max(maxLon, pts[i + 1]);
      }
      if (!intersects([minLon, minLat, maxLon, maxLat], box)) continue;
      lines.push({ osmId: -(e + 1), label: naEdgeName(g, e), cls: naRoadClassOf(naEdgeType(g, e)), ref: isUnnumberedNaRoad(naEdgeName(g, e)) ? undefined : naEdgeName(g, e), points, bbox: [minLon, minLat, maxLon, maxLat] });
    }
    }
  } catch { /* overlay is best-effort; routing does not depend on it */ }
  // Reference sectors carry surveyed stop/signal/yield locations even if routing topology is generalized.
  const coarseSignKeys = new Set([...signs.values()].map(p => `${p.kind}:${p.lat.toFixed(4)}:${p.lon.toFixed(4)}`));
  for (const sector of getAllAdvOsmSectors()) {
    for (const c of sector.controls) {
      if (!inRoadBox(box, c.lat, c.lon)) continue;
      const code = c.kind & 7;
      const kind = code === 1 || code === 4 ? 'STOP' : code === 2 ? 'TRAFFIC_SIGNAL' : code === 3 ? 'GIVE_WAY' : null;
      if (!kind) continue;
      const key = `${kind}:${c.lat.toFixed(4)}:${c.lon.toFixed(4)}`;
      if (!coarseSignKeys.has(key)) { coarseSignKeys.add(key); signs.set(key, { id: key, kind, lat: c.lat, lon: c.lon, source: 'OSM_DATA' }); }
    }
  }
  let buildings = includeOverview ? await loadBuildingScene(box, lowRam, signal).catch(() => []) : undefined;
  signal?.throwIfAborted();
  // Honest overlap cull: scene-pack footprints that intersect a mapped paved road line in this
  // overlay are not drawn over the road. Trails ('5') never cull. Count is disclosed on the overlay.
  let buildingsCulledOnRoads = 0;
  if (buildings?.length && lines.length) {
    try {
      const res = cullFootprintsOverRoads(
        buildings,
        (b: BuildingFootprint) => ({ points: b.points, offset: 0, count: b.points.length / 2 }),
        lines.map((l) => ({ points: l.points, cls: l.cls })),
        6,
      );
      buildings = res.kept; buildingsCulledOnRoads = res.culled;
    } catch { /* best-effort; never break the overlay */ }
  }
  return { lines, signs: [...signs.values()], buildings, buildingsCulledOnRoads, detailBounds, tileCount, skippedWays };
}