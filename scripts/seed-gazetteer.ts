#!/usr/bin/env npx tsx
/**
 * Seeds the bundled gazetteer and overview inventories that do NOT depend on the (absent) detailed road packs:
 *   towns (GeoNames ≥ 5k, US/CA/MX), natural_features (GNIS + Natural Earth), city_sectors catalog rows,
 *   and the Natural Earth signed-road road_stats row. Geofabrik osm_ways / addresses rows are left untouched
 *   (those are owned by scripts/seed-local-roads.ts and are region-scoped).
 *
 *   npx tsx scripts/seed-gazetteer.ts
 */
import 'dotenv/config';
import { count } from 'drizzle-orm';
import { db, requirePool } from '../src/db';
import { citySectors, naturalFeatures, roadStats, towns } from '../src/db/schema';
import { naPlacesText } from '../src/reference/data/geo/naPlaces.generated';
import { naNaturalText } from '../src/reference/data/geo/naNatural.generated';
import { NA_ROADNET_META } from '../src/reference/data/geo/naRoadNetwork.generated';
import { CITY_SECTOR_INDEX } from '../src/reference/data/geo/cityMainStreets.generated';
import { BUILTIN_ADVOSM_SECTORS } from '../src/reference/data/geo/advosmSectors.generated';

function* chunks<T>(rows: T[], size = 1000): Generator<T[]> {
  for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size);
}

async function main() {
  const cities = naPlacesText().trim().split('\n').flatMap((line) => {
    const [name, admin1, cc, lat, lon, population, rank] = line.split('|');
    return [lat, lon, population, rank].every((v) => v && Number.isFinite(Number(v))) && cc
      ? [{ name, admin1, cc, lat: Number(lat), lon: Number(lon), population: Number(population), rank: Number(rank) }]
      : [];
  });
  const features = naNaturalText().trim().split('\n').flatMap((line) => {
    const [name, kind, source, lat, lon, ele] = line.split('|');
    return [lat, lon].every((v) => v && Number.isFinite(Number(v))) && source
      ? [{ name: name.replace(/\0/g, '').trim(), kind, source, lat: Number(lat), lon: Number(lon), elevationM: Math.round(Number(ele) || 0) }]
      : [];
  });
  const sectors = [
    ...CITY_SECTOR_INDEX.map((s) => ({ id: s.id, name: s.name, bbox: JSON.stringify(s.bbox), roads: s.roads, source: s.installed ? 'OSM_CITY_PACK' : 'OSM_REFERENCE_CATALOG (chunk not installed)' })),
    ...BUILTIN_ADVOSM_SECTORS.map((s) => ({ id: s.id, name: s.name, bbox: JSON.stringify(s.bbox), roads: s.roadMeta.length, source: 'ADVOSM_HD_BUNDLED' })),
  ];
  await db.transaction(async (tx) => {
    await tx.delete(citySectors);
    for (const batch of chunks(sectors)) await tx.insert(citySectors).values(batch).onConflictDoNothing();
    const row = { key: 'signed-na', label: 'Generalized signed road edges (Natural Earth 10m overview)', segments: NA_ROADNET_META.edges, junctions: NA_ROADNET_META.nodes, roadKm: NA_ROADNET_META.totalKm, signedDesignations: NA_ROADNET_META.names, source: NA_ROADNET_META.source };
    await tx.insert(roadStats).values(row).onConflictDoUpdate({ target: roadStats.key, set: { ...row, updatedAt: new Date() } });
    for (const batch of chunks(cities)) await tx.insert(towns).values(batch).onConflictDoNothing();
    for (const batch of chunks(features)) await tx.insert(naturalFeatures).values(batch).onConflictDoNothing();
  });
  const [t] = await db.select({ n: count() }).from(towns);
  const [f] = await db.select({ n: count() }).from(naturalFeatures);
  const [c] = await db.select({ n: count() }).from(citySectors);
  console.log({ towns: t.n, naturalFeatures: f.n, citySectorCatalogRows: c.n, naOverview: NA_ROADNET_META });
}

main().then(() => requirePool().end()).catch((err) => { console.error(err); requirePool().end(); process.exit(1); });
