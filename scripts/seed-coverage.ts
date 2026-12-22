import 'dotenv/config';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import { count, eq } from 'drizzle-orm';
import { db, requirePool } from '../src/db';
import { addresses, citySectors, medianCrossovers, naturalFeatures, osmWays, roadPacks, roadStats, towns } from '../src/db/schema';
import { CITY_SECTOR_INDEX } from '../src/reference/data/geo/cityMainStreets.generated';
import { naPlacesText } from '../src/reference/data/geo/naPlaces.generated';
import { naNaturalText } from '../src/reference/data/geo/naNatural.generated';
import { NA_ROADNET_META } from '../src/reference/data/geo/naRoadNetwork.generated';
import { BUILTIN_ADVOSM_SECTORS } from '../src/reference/data/geo/advosmSectors.generated';
import { ROAD_PACKS, ROAD_PACK_TOTALS, type PackedAsset } from '../src/reference/data/geo/roadPacks.generated';
import type { RoadTile } from '../src/reference/engine/roadNetwork';
import type { OsmAddressPoint } from '../src/reference/engine/bundledRoadPacks';

const chunks = <T>(rows: T[], size = 1000) => Array.from({ length: Math.ceil(rows.length / size) }, (_, i) => rows.slice(i * size, (i + 1) * size));
async function readVerified<T>(asset: PackedAsset): Promise<T> {
  const buf = await readFile(`public${asset.path}`);
  if (buf.length !== asset.bytes || createHash('sha256').update(buf).digest('hex') !== asset.sha256) throw new Error(`Asset verification failed: ${asset.path}`);
  const expanded = inflateRawSync(buf, { maxOutputLength: asset.rawBytes });
  if (expanded.byteLength !== asset.rawBytes) throw new Error(`Unpacked length mismatch: ${asset.path}`);
  return JSON.parse(expanded.toString('utf8')) as T;
}

async function main() {
  const packs = await Promise.all(ROAD_PACKS.map(async p => ({ p, data: await readVerified<RoadTile>(p.roads), addresses: await readVerified<OsmAddressPoint[]>(p.addresses) })));
  const streets = new Map<number, typeof osmWays.$inferInsert>();
  const houseNodes = new Map<number, typeof addresses.$inferInsert>();
  const osmEmergencyMedians = new Map<string, typeof medianCrossovers.$inferInsert>();
  for (const { p, data, addresses: points } of packs) {
    if (data.ways.length !== p.ways || data.nodes.length !== p.nodes || points.length !== p.addressCount) throw new Error(`Bad manifest counts for ${p.id}.`);
    for (const way of data.ways) streets.set(way.id, { osmId: way.id, highway: way.tags.highway ?? way.tags.route, name: way.tags.name, ref: way.tags.ref, source: 'OSM_PACK_WAY' });
    for (const point of points) houseNodes.set(point.id, { osmNodeId: point.id, cityKey: point.city, region: point.region, postcode: point.postcode, number: point.number, street: point.street, lat: point.lat, lon: point.lon, source: 'OSM_PACK_NODE' });
    for (const sign of data.signs ?? []) {
      if (sign.kind !== 'EMERGENCY_TURNAROUND' && sign.kind !== 'EMERGENCY_BAY') continue;
      const key = `${sign.lat.toFixed(5)}:${sign.lon.toFixed(5)}`;
      if (!osmEmergencyMedians.has(key)) {
        osmEmergencyMedians.set(key, {
          lat: sign.lat,
          lon: sign.lon,
          highwayRef: sign.ref?.trim() || 'OSM_EMERGENCY',
          highwayName: `${p.name} (${sign.kind === 'EMERGENCY_TURNAROUND' ? 'Emergency turnaround' : 'Emergency bay'})`,
          direction: 'BOTH',
          mileMarker: null,
          mileMarkerSource: 'UNVERIFIED',
          gapWidthM: 8,
          vegetationRatio: 0,
          pavementScore: 1,
          confidence: 1,
          source: 'OSM_TAGGED',
          imagerySource: 'OSM',
          verified: true,
        });
      }
    }
  }
  if (streets.size !== ROAD_PACK_TOTALS.uniqueWays || houseNodes.size !== ROAD_PACK_TOTALS.uniqueAddresses) throw new Error('Detailed inventory does not match the generated manifest.');
  const cities = naPlacesText().trim().split('\n').flatMap(line => {
    const [name, admin1, cc, lat, lon, population, rank] = line.split('|');
    return [lat, lon, population, rank].every(v => v && Number.isFinite(Number(v))) && cc ? [{ name, admin1, cc, lat: Number(lat), lon: Number(lon), population: Number(population), rank: Number(rank) }] : [];
  });
  const features = naNaturalText().trim().split('\n').flatMap(line => {
    const [name, kind, source, lat, lon, ele] = line.split('|');
    return [lat, lon].every(v => v && Number.isFinite(Number(v))) && source ? [{ name: name.replace(/\0/g, '').trim(), kind, source, lat: Number(lat), lon: Number(lon), elevationM: Math.round(Number(ele) || 0) }] : [];
  });
  await db.transaction(async tx => {
    // Packs, waypoint IDs, and bundled address snapshots publish together.
    await tx.delete(roadPacks);
    await tx.delete(osmWays).where(eq(osmWays.source, 'OSM_PACK_WAY'));
    await tx.delete(addresses).where(eq(addresses.source, 'OSM_PACK_NODE'));
    await tx.delete(medianCrossovers).where(eq(medianCrossovers.source, 'OSM_TAGGED'));
    for (const { p, data } of packs) await tx.insert(roadPacks).values({ id: p.id, name: p.name, bbox: p.bbox, sourceUrl: p.sourceUrl, checksum: p.roads.sha256, ways: p.ways, nodes: p.nodes, addresses: p.addressCount, compressedBytes: p.roads.bytes + p.addresses.bytes, data });
    for (const batch of chunks([...streets.values()])) await tx.insert(osmWays).values(batch).onConflictDoNothing();
    for (const batch of chunks([...houseNodes.values()])) await tx.insert(addresses).values(batch).onConflictDoNothing();
    if (osmEmergencyMedians.size > 0) {
      for (const batch of chunks([...osmEmergencyMedians.values()])) await tx.insert(medianCrossovers).values(batch);
    }
    const sectors = [...CITY_SECTOR_INDEX, ...BUILTIN_ADVOSM_SECTORS.map(s => ({ ...s, roads: s.roadMeta.length }))];
    await tx.delete(citySectors);
    await tx.insert(citySectors).values(sectors.map(s => ({ id: s.id, name: s.name, bbox: JSON.stringify(s.bbox), roads: s.roads, source: 'OSM_REFERENCE_OVERVIEW' })));
    const stats: Array<typeof roadStats.$inferInsert> = [
      { key: 'signed-na', label: 'Generalized signed road edges', segments: NA_ROADNET_META.edges, junctions: NA_ROADNET_META.nodes, roadKm: NA_ROADNET_META.totalKm, signedDesignations: NA_ROADNET_META.names, source: NA_ROADNET_META.source },
      { key: 'reference-sectors', label: 'City and HD ways (layer entries, overlapping)', segments: sectors.reduce((n, s) => n + s.roads, 0), source: 'OpenStreetMap reference sectors' },
      { key: 'detailed-osm', label: 'Distinct OSM ways in detailed regional packs', segments: streets.size, junctions: ROAD_PACK_TOTALS.uniqueNodes, source: 'OpenStreetMap (ODbL 1.0)' },
    ];
    for (const row of stats) await tx.insert(roadStats).values(row).onConflictDoUpdate({ target: roadStats.key, set: { ...row, updatedAt: new Date() } });
    for (const batch of chunks(cities)) await tx.insert(towns).values(batch).onConflictDoNothing();
    for (const batch of chunks(features)) await tx.insert(naturalFeatures).values(batch).onConflictDoNothing();
  });
  const [ways] = await db.select({ n: count() }).from(osmWays);
  const [points] = await db.select({ n: count() }).from(addresses);
  const [placeStats] = await db.select({ n: count() }).from(towns);
  const [naturalStats] = await db.select({ n: count() }).from(naturalFeatures);
  console.log({ postgres: { detailedRoadWays: ways.n, addressPoints: points.n, towns: placeStats.n, naturalFeatures: naturalStats.n, packs: packs.length } });
}
main().catch(err => { console.error(err); process.exitCode = 1; }).finally(() => requirePool().end());
