/**
 * Loads the Geofabrik-derived POIs into PostgreSQL (the durable, non-cache store):
 *   - highway_milestones: every surveyed OSM milestone with its route ref and numeric mile value (when mapped)
 *   - median_crossovers: OSM-tagged emergency openings (emergency=turnaround / emergency_bay), each placed on its
 *     highway by GPS AND by the nearest milestone within 1.5 km (relative mile marker, honestly sourced).
 *
 *   npx drizzle-kit push && npx tsx scripts/seed-geofabrik.ts
 *
 * Idempotent per region: milestones for a region are replaced; OSM-tagged openings are replaced by osm_node_id.
 * Aerial visual candidates (source AERIAL_VISUAL_CANDIDATE) are never touched by this script.
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { db, requirePool } from '../src/db';
import { highwayMilestones, medianCrossovers } from '../src/db/schema';

const REGIONS = ['colorado'];
const MAX_MILESTONE_MATCH_M = 1500;

interface Milestone { osmNodeId: number; lat: number; lon: number; routeRef: string; markerText: string; mileValue: number | null }
interface Opening { osmNodeId: number; lat: number; lon: number; kind: string; ref: string; name: string }
interface PoiFile { region: string; milestones: Milestone[]; openings: Opening[] }

function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371008.8;
  const p1 = (lat1 * Math.PI) / 180, p2 = (lat2 * Math.PI) / 180;
  const dp = p2 - p1, dl = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

function nearestMilestone(list: Milestone[], lat: number, lon: number): { m: Milestone; distM: number } | null {
  let best: { m: Milestone; distM: number } | null = null;
  for (const m of list) {
    if (Math.abs(m.lat - lat) > 0.02 || Math.abs(m.lon - lon) > 0.03) continue;
    const d = haversineM(lat, lon, m.lat, m.lon);
    if (!best || d < best.distM) best = { m, distM: d };
  }
  return best && best.distM <= MAX_MILESTONE_MATCH_M ? best : null;
}

async function main() {
  const summary: Record<string, unknown> = {};
  for (const region of REGIONS) {
    const file = path.join(process.cwd(), 'data/geofabrik', region, 'poi.json');
    if (!fs.existsSync(file)) throw new Error(`${region}: run scripts/geofabrik (fetch, extract, build-graph) first`);
    const poi = JSON.parse(fs.readFileSync(file, 'utf8')) as PoiFile;

    await db.delete(highwayMilestones).where(eq(highwayMilestones.region, region));
    for (let i = 0; i < poi.milestones.length; i += 500) {
      await db.insert(highwayMilestones).values(
        poi.milestones.slice(i, i + 500).map((m) => ({
          osmNodeId: m.osmNodeId, lat: m.lat, lon: m.lon,
          routeRef: m.routeRef, markerText: m.markerText, mileValue: m.mileValue,
          region, source: 'GEOFABRIK_PBF',
        }))
      );
    }

    const openingIds = poi.openings.map((o) => o.osmNodeId);
    if (openingIds.length) {
      await db.delete(medianCrossovers).where(and(eq(medianCrossovers.source, 'OSM_TAGGED'), inArray(medianCrossovers.osmNodeId, openingIds)));
    }
    const rows = poi.openings.map((o) => {
      const near = nearestMilestone(poi.milestones, o.lat, o.lon);
      const mile = near && near.m.mileValue !== null ? near.m.mileValue : null;
      return {
        lat: o.lat,
        lon: o.lon,
        highwayRef: near?.m.routeRef || 'UNMARKED',
        highwayName: o.name || o.ref || near?.m.routeRef || 'Unnamed highway',
        direction: 'BOTH',
        mileMarker: mile,
        mileMarkerSource: mile !== null ? 'OSM_MILESTONE' : 'UNVERIFIED',
        gapWidthM: 0,
        vegetationRatio: 0,
        pavementScore: 0,
        confidence: mile !== null ? 0.95 : 0.85,
        source: 'OSM_TAGGED',
        imagerySource: 'OSM',
        verified: true,
        osmNodeId: o.osmNodeId,
        milestoneRef: near?.m.markerText || null,
        milestoneDistanceM: near ? Math.round(near.distM) : null,
      };
    });
    if (rows.length) await db.insert(medianCrossovers).values(rows);
    summary[region] = { milestones: poi.milestones.length, milestonesWithMileValue: poi.milestones.filter((m) => m.mileValue !== null).length, openings: rows.length, openingsWithMileMarker: rows.filter((r) => r.mileMarker !== null).length };
  }
  console.log(JSON.stringify(summary, null, 2));
  await requirePool().end();
}

main().catch(async (err) => {
  console.error(err);
  await requirePool().end().catch(() => undefined);
  process.exit(1);
});
