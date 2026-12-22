#!/usr/bin/env npx tsx
/**
 * Import one verified Geofabrik extract into PostgreSQL without mistaking catalog
 * entries for installed roads. Requires a built WNG3 graph and the corresponding
 * checksummed ways/address extracts. Never touches another region's records.
 *
 *   npx tsx scripts/seed-local-roads.ts district-of-columbia
 *
 * OSM IDs are way/node records (not a count of unique named roads or complete
 * address coverage). Offline routing still does not enforce turn relations or
 * conditional access; these rows are an inventory, not certified directions.
 */
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';
import { eq, sql } from 'drizzle-orm';
import { db, pool } from '../src/db';
import { addresses, highwayMilestones, osmWays, roadStats } from '../src/db/schema';

type WayRow = typeof osmWays.$inferInsert;
type AddressRow = typeof addresses.$inferInsert;
interface SourceWay { id: number; hw: string; name?: string; ref?: string }
interface SourceAddress { osmNodeId: number; lat: number; lon: number; number: string; street: string; city?: string; postcode?: string }
interface ManifestRegion { id: string; file: string; bytes: number; sha256: string; sourceSha256: string; nodes: number; edges: number; ways: number }
interface ExtractStats { sourceSha256: string; counts: { ways_kept: number; address_nodes: number }; files: Record<string, string> }

const root = process.cwd();
const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

async function* jsonGzip<T>(file: string): AsyncGenerator<T> {
  const rl = createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity });
  for await (const line of rl) if (line) yield JSON.parse(line) as T;
}

function verified(region: string): { meta: ManifestRegion; dir: string; stats: ExtractStats } {
  if (!/^[a-z]+(?:-[a-z]+)*$/.test(region)) throw new Error('Invalid Geofabrik region id.');
  const catalog = JSON.parse(readFileSync(join(root, 'public/routing/index.json'), 'utf8')) as { regions: ManifestRegion[] };
  const meta = catalog.regions.find((row) => row.id === region);
  if (!meta || (meta.file !== `${region}.graph.bin` && meta.file !== `${region}.graph.deflate`)) throw new Error(`${region}: no built graph in routing catalog`);
  const graph = join(root, 'public/routing', meta.file);
  if (!existsSync(graph) || statSync(graph).size !== meta.bytes || sha256(graph) !== meta.sha256) {
    throw new Error(`${region}: graph absent or checksum mismatch; refusing to seed catalog-only rows`);
  }
  const dir = resolve(root, 'data/geofabrik', region);
  const stats = JSON.parse(readFileSync(join(dir, 'stats.json'), 'utf8')) as ExtractStats;
  if (stats.sourceSha256 !== meta.sourceSha256) throw new Error(`${region}: graph and extraction are from different PBFs`);
  for (const name of ['ways.jsonl.gz', 'addresses.jsonl.gz', 'milestones.json', 'openings.json', 'restrictions.jsonl.gz']) {
    const file = join(dir, name);
    if (!stats.files[name] || !existsSync(file) || sha256(file) !== stats.files[name]) throw new Error(`${region}: ${name} missing or changed`);
  }
  return { meta, dir, stats };
}

async function importRegion(region: string) {
  const { meta, dir, stats } = verified(region);
  const milestones = JSON.parse(readFileSync(join(dir, 'poi.json'), 'utf8')) as {
    region: string;
    milestones: Array<{ osmNodeId: number; lat: number; lon: number; routeRef: string; markerText: string; mileValue: number | null }>;
  };
  if (milestones.region !== region) throw new Error('Milestone region mismatch.');
  const summary = await db.transaction(async (tx) => {
    await tx.delete(osmWays).where(eq(osmWays.region, region));
    await tx.delete(addresses).where(eq(addresses.region, region));
    await tx.delete(highwayMilestones).where(eq(highwayMilestones.region, region));
    let ways = 0, points = 0;
    let wayBatch: WayRow[] = [];
    let addrBatch: AddressRow[] = [];
    const flushWays = async () => {
      if (!wayBatch.length) return;
      const inserted = await tx.insert(osmWays).values(wayBatch).onConflictDoUpdate({
        target: osmWays.osmId,
        set: { highway: sql.raw('excluded.highway'), name: sql.raw('excluded.name'), ref: sql.raw('excluded.ref'), region, source: 'OSM_GEOFABRIK_PBF' },
      }).returning({ id: osmWays.osmId });
      ways += inserted.length;
      wayBatch = [];
    };
    const flushAddresses = async () => {
      if (!addrBatch.length) return;
      const inserted = await tx.insert(addresses).values(addrBatch).onConflictDoUpdate({
        target: addresses.osmNodeId,
        set: {
          street: sql.raw('excluded.street'), number: sql.raw('excluded.number'),
          cityKey: sql.raw('excluded.city_key'), postcode: sql.raw('excluded.postcode'),
          lat: sql.raw('excluded.lat'), lon: sql.raw('excluded.lon'), region, source: 'OSM_GEOFABRIK_PBF',
        },
      }).returning({ id: addresses.osmNodeId });
      points += inserted.length;
      addrBatch = [];
    };
    for await (const row of jsonGzip<SourceWay>(join(dir, 'ways.jsonl.gz'))) {
      if (!Number.isSafeInteger(row.id) || !row.hw) throw new Error('Invalid OSM way in extract.');
      wayBatch.push({ osmId: row.id, highway: row.hw, name: row.name || null, ref: row.ref || null, region,
        source: 'OSM_GEOFABRIK_PBF' });
      if (wayBatch.length >= 400) await flushWays();
    }
    await flushWays();
    for await (const row of jsonGzip<SourceAddress>(join(dir, 'addresses.jsonl.gz'))) {
      if (!Number.isSafeInteger(row.osmNodeId) || !Number.isFinite(row.lat) || !Number.isFinite(row.lon) || !row.number || !row.street) {
        throw new Error('Invalid OSM address in extract.');
      }
      addrBatch.push({ osmNodeId: row.osmNodeId, number: row.number, street: row.street,
        cityKey: row.city || null, postcode: row.postcode || null, region, lat: row.lat, lon: row.lon,
        source: 'OSM_GEOFABRIK_PBF' });
      if (addrBatch.length >= 400) await flushAddresses();
    }
    await flushAddresses();
    if (ways !== stats.counts.ways_kept || points !== stats.counts.address_nodes || ways !== meta.ways) {
      throw new Error(`Inventory count mismatch: graph=${meta.ways}, ways=${ways}, addresses=${points}`);
    }
    if (milestones.milestones.length) {
      await tx.insert(highwayMilestones).values(milestones.milestones.map((m) => ({
        osmNodeId: m.osmNodeId, lat: m.lat, lon: m.lon, routeRef: m.routeRef,
        markerText: m.markerText, mileValue: m.mileValue, region, source: 'GEOFABRIK_PBF',
      })));
    }
    await tx.insert(roadStats).values({
      key: `verified_graph:${region}`,
      label: `${region} OSM road graph (bounded; turns/conditional restrictions not enforced)`,
      segments: meta.edges, junctions: meta.nodes, signedDesignations: ways, roadKm: 0,
      source: `Geofabrik OSM PBF SHA-256 ${stats.sourceSha256}`,
    }).onConflictDoUpdate({ target: roadStats.key, set: {
      segments: meta.edges, junctions: meta.nodes, signedDesignations: ways,
      source: `Geofabrik OSM PBF SHA-256 ${stats.sourceSha256}`, updatedAt: new Date(),
    } });
    return { region, osmWays: ways, addressNodes: points, graphNodes: meta.nodes,
      graphEdges: meta.edges, milestoneNodes: milestones.milestones.length,
      turnRelationsRecorded: stats.files['restrictions.jsonl.gz'] ? 'yes' : 'no',
      turnRestrictionsEnforcedByGraph: ((meta as { version?: number }).version ?? 0) >= 4 ? 'WNG v4 via-node restrictions enforced by edge-based router' : 'no (v3 node graph)',
      sha256: meta.sha256 };
  });
  console.log(JSON.stringify(summary, null, 2));
}

const regions = process.argv.slice(2);
if (!regions.length) {
  console.error('Usage: npx tsx scripts/seed-local-roads.ts <geofabrik-region-id> [...region-id]');
  process.exitCode = 2;
} else {
  Promise.resolve().then(async () => { for (const id of regions) await importRegion(id); })
    .catch((err) => { console.error(err); process.exitCode = 1; })
    .finally(() => pool.end());
}
