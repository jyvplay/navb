import {neighborhoodPart} from '@/lib/neighborhoods';
import { seedCivicPlaces, seedPharmacy24Places, seedMuseums } from './civic';
/**
 * Self-bootstrapping PostgreSQL cache of the offline map corpus.
 *
 * - Creates every table with CREATE TABLE IF NOT EXISTS (same shape as src/db/schema.ts), so the server
 *   works even when `drizzle-kit push` was never run in the target environment.
 * - Seeds towns (10,727 populated places), natural_features (3,800+), city_sectors (184), road_stats,
 *   highway_milestones (5,435 real OSM milestones across 32 states), median_crossovers (37 emergency openings),
 *   TIGER metro counties (234 US principal counties), and Geofabrik region import receipts.
 * - Runs once per server process (shared promise), in the background from instrumentation.ts.
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { databaseQueries, type QueryClient } from "./query";
import { db } from "@/db";
import { decodeAddressPack } from "@/reference/engine/addressPack";
import { decodePoiPack } from "@/reference/engine/poiPack";
import { decodeSignedRoadGraph } from "@/reference/engine/geofabrikGraph";
import { naPlacesText } from "@/reference/data/geo/naPlaces.generated";
import { naNaturalText } from "@/reference/data/geo/naNatural.generated";
import { NA_ROADNET_META } from "@/reference/data/geo/naRoadNetwork.generated";
import { CITY_SECTOR_INDEX } from "@/reference/data/geo/cityMainStreets.generated";
import { BUILTIN_ADVOSM_SECTORS } from "@/reference/data/geo/advosmSectors.generated";

const PUBLIC_DIR = path.join(process.cwd(), "public");
const DATA_DIR = path.join(process.cwd(), "data");

const DDL = `
CREATE TABLE IF NOT EXISTS osm_ways (
  osm_id bigint PRIMARY KEY, highway text NOT NULL, name text, ref text, region text NOT NULL,
  source text NOT NULL, length_m double precision);
CREATE INDEX IF NOT EXISTS osm_ways_region_idx ON osm_ways (region);
CREATE INDEX IF NOT EXISTS osm_ways_highway_idx ON osm_ways (highway);
CREATE TABLE IF NOT EXISTS addresses (
  osm_node_id bigint PRIMARY KEY, number text NOT NULL, street text NOT NULL,
  street_norm text GENERATED ALWAYS AS (lower(street)) STORED, city_key text, postcode text,
  region text NOT NULL, lat double precision NOT NULL, lon double precision NOT NULL, source text NOT NULL);
CREATE INDEX IF NOT EXISTS addresses_number_street_idx ON addresses (number, street_norm);
CREATE INDEX IF NOT EXISTS addresses_region_idx ON addresses (region);
CREATE TABLE IF NOT EXISTS highway_milestones (
  id serial PRIMARY KEY, osm_node_id bigint, lat double precision NOT NULL, lon double precision NOT NULL,
  route_ref text, marker_text text, mile_value real, region text NOT NULL, source text NOT NULL);
CREATE TABLE IF NOT EXISTS median_crossovers (
  id serial PRIMARY KEY, lat double precision NOT NULL, lon double precision NOT NULL, highway_ref text NOT NULL,
  highway_name text, direction text, mile_marker real, region text, source text NOT NULL DEFAULT 'WATCH_DETECTION',
  data jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS median_crossovers_latlon_idx ON median_crossovers (lat, lon);
CREATE TABLE IF NOT EXISTS city_sectors (
  id text PRIMARY KEY, name text NOT NULL, bbox text NOT NULL, roads integer NOT NULL DEFAULT 0, source text NOT NULL);
CREATE TABLE IF NOT EXISTS road_packs (
  id text PRIMARY KEY, name text NOT NULL, bbox jsonb, source_url text, checksum text, ways integer NOT NULL DEFAULT 0,
  nodes integer NOT NULL DEFAULT 0, addresses integer NOT NULL DEFAULT 0, compressed_bytes integer NOT NULL DEFAULT 0, data text);
CREATE TABLE IF NOT EXISTS road_stats (
  key text PRIMARY KEY, label text NOT NULL, segments integer NOT NULL DEFAULT 0, junctions integer NOT NULL DEFAULT 0,
  signed_designations integer NOT NULL DEFAULT 0, road_km double precision NOT NULL DEFAULT 0, source text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS towns (
  id text PRIMARY KEY, name text NOT NULL, admin text, country text, lat double precision NOT NULL,
  lon double precision NOT NULL, population integer, kind text);
CREATE TABLE IF NOT EXISTS natural_features (
  id text PRIMARY KEY, name text NOT NULL, kind text, lat double precision NOT NULL, lon double precision NOT NULL);
CREATE TABLE IF NOT EXISTS geofabrik_imports (
  region text PRIMARY KEY, graph_sha256 text NOT NULL, addr_sha256 text, ways integer NOT NULL DEFAULT 0,
  edges integer NOT NULL DEFAULT 0, nodes integer NOT NULL DEFAULT 0, addresses integer NOT NULL DEFAULT 0,
  restrictions integer NOT NULL DEFAULT 0, road_km double precision NOT NULL DEFAULT 0,
  imported_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS poi_places (
  osm_type text NOT NULL, osm_id bigint NOT NULL, category text NOT NULL, subtype text NOT NULL, name text,
  lat double precision NOT NULL, lon double precision NOT NULL, housenumber text, street text, city text, postcode text,
  full_address text, religion text, denomination text, region text NOT NULL, source text NOT NULL DEFAULT 'OSM_GEOFABRIK_PBF',
  PRIMARY KEY (osm_type, osm_id));
CREATE INDEX IF NOT EXISTS poi_places_category_idx ON poi_places (category);
CREATE INDEX IF NOT EXISTS poi_places_region_idx ON poi_places (region);
CREATE INDEX IF NOT EXISTS poi_places_latlon_idx ON poi_places (lat, lon);
CREATE TABLE IF NOT EXISTS tiger_counties (
  fips text PRIMARY KEY, county text NOT NULL, metro text, rank integer, roads integer NOT NULL DEFAULT 0,
  points integer NOT NULL DEFAULT 0, bytes integer NOT NULL DEFAULT 0, tgr1_bytes integer, sha256 text, codec text,
   country text, installed boolean NOT NULL DEFAULT false);
CREATE TABLE IF NOT EXISTS saved_journeys (
  id text PRIMARY KEY, owner text NOT NULL, name text NOT NULL,
  origin jsonb NOT NULL, destination jsonb NOT NULL, profile text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS saved_journeys_owner_idx ON saved_journeys (owner);
`;

export interface RegionCatalogRow {
  id: string;
  file?: string;
  addrFile?: string;
  installed?: boolean;
  sha256?: string;
  addrSha256?: string;
  addrBytes?: number;
  poiFile?: string;
  poiBytes?: number;
  poiSha256?: string;
  poiCount?: number;
  scope?: string;
  parentRegion?: string;
  sourceSha256?: string;
  ways?: number;
  edges?: number;
  nodes?: number;
  restrictions?: number;
  addrCount?: number;
  bbox?: [number, number, number, number];
}

export interface SeedReport {
  startedAt: string;
  finishedAt: string | null;
  regionsSeeded: string[];
  regionsSkipped: string[];
  regionErrors: Array<{ region: string; error: string }>;
  tigerCounties: number;
  towns: number;
  naturalFeatures: number;
  citySectors: number;
  highwayMilestones: number;
  medianCrossovers: number;
  status: "running" | "done" | "error";
  error?: string;
}

const g = globalThis as typeof globalThis & { __watchnavSeed?: Promise<SeedReport>; __watchnavSeedReport?: SeedReport };

export function currentSeedReport(): SeedReport | null {
  return g.__watchnavSeedReport ?? null;
}

export async function readPublicJson<T>(rel: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(path.join(PUBLIC_DIR, rel), "utf8")) as T;
  } catch {
    return null;
  }
}

async function readPublicFile(rel: string): Promise<Buffer | null> {
  if (/^routing\/[a-z0-9-]+-center\.(graph|addr)\.bin$/.test(rel)) return neighborhoodPart(path.basename(rel));
  try {
    return await fs.readFile(path.join(PUBLIC_DIR, rel.replace(/^\/+/, "")));
  } catch {
    return null;
  }
}

const sha256 = (b: Uint8Array) => crypto.createHash("sha256").update(b).digest("hex");

export async function installedRegions(): Promise<RegionCatalogRow[]> {
  const index = await readPublicJson<{ regions: RegionCatalogRow[] }>("routing/index.json");
  return (index?.regions ?? []).filter((r) => r.installed && r.file);
}

/** All Geofabrik regions with a SHA-256 verified graph receipt in routing/index.json (stream-to-cache catalog). */
export async function verifiedReceiptRegions(): Promise<RegionCatalogRow[]> {
  const index = await readPublicJson<{ regions: RegionCatalogRow[] }>("routing/index.json");
  return (index?.regions ?? []).filter((r) => Boolean(r.file && r.sha256 && (r.ways ?? 0) > 0));
}

/** Decoded address packs are cached per process for the API fallback path (bounded: 4 regions). */
const packCache = new Map<string, ReturnType<typeof decodeAddressPack>>();
export async function loadAddressPack(region: RegionCatalogRow): Promise<ReturnType<typeof decodeAddressPack> | null> {
  if (!region.addrFile || !/^[a-z0-9-]+\.addr\.bin$/.test(region.addrFile) || !region.addrSha256 || !region.addrBytes || region.addrBytes > 8*1048576) return null;
  const key = `${region.id}:${region.addrSha256}`;
  const hit = packCache.get(key);
  if (hit) { packCache.delete(key); packCache.set(key, hit); return hit; }
  const buf = await readPublicFile(`routing/${region.addrFile}`);
  if (!buf || buf.length !== region.addrBytes || sha256(buf) !== region.addrSha256) return null;
  const pack = decodeAddressPack(new Uint8Array(buf));
  if (pack.region !== region.id || pack.count !== region.addrCount) return null;
  packCache.set(key, pack);
  while (packCache.size > 4) packCache.delete(packCache.keys().next().value!);
  return pack;
}

async function insertUnnest(client: QueryClient, sqlText: string, columns: unknown[][], chunk = 20_000) {
  const n = columns[0]?.length ?? 0;
  for (let i = 0; i < n; i += chunk) {
    await client.query(sqlText, columns.map((col) => col.slice(i, i + chunk)));
  }
}

async function seedRegion(client: QueryClient, region: RegionCatalogRow): Promise<"seeded" | "skipped" | "invalid"> {
  const graphBuf = await readPublicFile(`routing/${region.file}`);
  const addrBuf = region.addrFile ? await readPublicFile(`routing/${region.addrFile}`) : null;

  const graphSha = graphBuf && sha256(graphBuf);
  const addrSha = addrBuf && sha256(addrBuf);
  if (!graphSha || graphSha !== region.sha256 || (region.addrFile && (!addrSha || addrSha !== region.addrSha256))) return 'invalid';
  const poiBuf = region.poiFile ? await readPublicFile(`routing/${region.poiFile}`) : null;
  const poiSha = poiBuf ? sha256(poiBuf) : null;
  if (region.poiFile && (!poiBuf || poiSha !== region.poiSha256)) return 'invalid';
  // One receipt key covers every verified file of the region, so a rebuilt POI pack reseeds it.
  const receiptKey = [addrSha, poiSha].filter(Boolean).join('+') || null;
  const receipt = await client.query<{ graph_sha256: string; addr_sha256: string | null }>(
    "SELECT graph_sha256, addr_sha256 FROM geofabrik_imports WHERE region = $1", [region.id],
  );
  // The receipt is committed with the import. Region-specific row totals can be
  // lower than the source because OSM IDs shared by overlapping shards are unique.
  if (receipt.rows[0]?.graph_sha256 === graphSha && receipt.rows[0]?.addr_sha256 === receiptKey) return 'skipped';

  let waysCount = region.ways ?? 0;
  let edgesCount = region.edges ?? 0;
  let nodesCount = region.nodes ?? 0;
  let addrCount = region.addrCount ?? 0;
  let restrictionsCount = region.restrictions ?? 0;
  let roadKm = 0;

  if (graphBuf) {
    const graph = decodeSignedRoadGraph(new Uint8Array(graphBuf));
    waysCount = 0;
    edgesCount = graph.edges;
    nodesCount = graph.nodes;
    restrictionsCount = graph.restrictions ? graph.restrictions.via.length : 0;
    const ways = new Map<number, { cls: number; name: number; ref: number; len: number }>();
    let roadM = 0;
    for (let e = 0; e < graph.edges; e++) {
      const id = graph.wayId[e];
      const d = graph.distM[e];
      roadM += d;
      const w = ways.get(id);
      if (w) w.len += d;
      else ways.set(id, { cls: graph.cls[e], name: graph.nameIdx[e], ref: graph.refIdx[e], len: d });
    }
    roadKm = Math.round(roadM / 100) / 10;
    waysCount = ways.size;

    const wayCols: unknown[][] = [[], [], [], [], [], []];
    for (const [id, w] of ways) {
      if (!Number.isSafeInteger(id) || id <= 0) continue;
      wayCols[0].push(id);
      wayCols[1].push(graph.classes[w.cls] ?? "road");
      wayCols[2].push(graph.strings[w.name] || null);
      wayCols[3].push(graph.strings[w.ref] || null);
      wayCols[4].push(region.id);
      wayCols[5].push(Math.round(w.len * 10) / 10);
    }
    // A backbone shard is a subset of ways already counted by a full regional pack: it may add ways, never move or rewrite them.
    const wayConflict = region.scope === 'backbone'
      ? 'ON CONFLICT (osm_id) DO NOTHING'
      : `ON CONFLICT (osm_id) DO UPDATE SET highway = excluded.highway, name = excluded.name, ref = excluded.ref, region = excluded.region, length_m = excluded.length_m, source = excluded.source
       WHERE osm_ways.source IN ('OSM_API_NEIGHBORHOOD', 'OSM_GEOFABRIK_PBF')
         AND (osm_ways.source = excluded.source OR excluded.source = 'OSM_GEOFABRIK_PBF')`;
    await client.query("DELETE FROM osm_ways WHERE region = $1", [region.id]);
    await insertUnnest(
      client,
      `INSERT INTO osm_ways (osm_id, highway, name, ref, region, length_m, source)
       SELECT a, b, c, d, e, f, '${region.id.endsWith('-center') ? 'OSM_API_NEIGHBORHOOD' : 'OSM_GEOFABRIK_PBF'}' FROM unnest($1::bigint[], $2::text[], $3::text[], $4::text[], $5::text[], $6::float8[]) AS t(a, b, c, d, e, f)
       ${wayConflict}`,
      wayCols,
    );
  }

  if (addrBuf) {
    const pack = decodeAddressPack(new Uint8Array(addrBuf));
    addrCount = pack.count;
    const addrCols: unknown[][] = [[], [], [], [], [], [], [], []];
    for (let i = 0; i < pack.count; i++) {
      const id = pack.osmNodeId[i];
      const street = pack.streets[pack.streetIdx[i]];
      const number = pack.numbers[i];
      if (!Number.isSafeInteger(id) || !street || !number) continue;
      addrCols[0].push(id);
      addrCols[1].push(number);
      addrCols[2].push(street);
      addrCols[3].push(pack.cities[pack.cityIdx[i]] || null);
      addrCols[4].push(pack.postcodes[pack.postcodeIdx[i]] || null);
      addrCols[5].push(region.id);
      addrCols[6].push(pack.lat[i]);
      addrCols[7].push(pack.lon[i]);
    }
    await client.query("DELETE FROM addresses WHERE region = $1", [region.id]);
    await insertUnnest(
      client,
      `INSERT INTO addresses (osm_node_id, number, street, city_key, postcode, region, lat, lon, source)
       SELECT a, b, c, d, e, f, g, h, '${region.id.endsWith('-center') ? 'OSM_API_NEIGHBORHOOD' : 'OSM_GEOFABRIK_PBF'}' FROM unnest($1::bigint[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::float8[], $8::float8[]) AS t(a, b, c, d, e, f, g, h)
       ON CONFLICT (osm_node_id) DO UPDATE SET number = excluded.number, street = excluded.street, city_key = excluded.city_key, postcode = excluded.postcode, region = excluded.region, lat = excluded.lat, lon = excluded.lon, source = excluded.source
       WHERE addresses.source IN ('OSM_API_NEIGHBORHOOD', 'OSM_GEOFABRIK_PBF')
         AND (addresses.source = excluded.source OR excluded.source = 'OSM_GEOFABRIK_PBF')`,
      addrCols,
    );
  }

  if (poiBuf) {
    const pack = decodePoiPack(new Uint8Array(poiBuf));
    const category: Record<string, string> = { university: 'college', college: 'college', bar: 'bar', pub: 'bar', nightclub: 'bar', place_of_worship: 'worship', high_school: 'school', shopping_mall: 'mall', park: 'park', caravan_site: 'rvpark', camp_site: 'campsite', car_repair: 'autorepair',
      fuel: 'fuel', charging_station: 'fuel', restaurant: 'food', fast_food: 'food', cafe: 'food', food_court: 'food', parking: 'parking',
      pharmacy: 'service', pharmacy_24h: 'pharmacy24', toilets: 'service', doctors: 'service', dentist: 'service', hospital: 'emergency', clinic: 'emergency',
      viewpoint: 'viewpoint', trailhead: 'trailhead', attraction: 'landmark', museum: 'landmark', townhall: 'cityhall' };
    const cols: unknown[][] = Array.from({ length: 14 }, () => []);
    for (let i = 0; i < pack.count; i++) {
      const subtype = pack.subs[pack.sub[i]];
      if (!category[subtype] || !Number.isSafeInteger(pack.osmId[i])) continue;
      const row = [pack.isWay[i] ? 'way' : 'node', pack.osmId[i], category[subtype], subtype, pack.names[i] || null, pack.lat[i], pack.lon[i],
        pack.houseNumbers[i] || null, pack.streets[pack.street[i]] || null, pack.cities[pack.city[i]] || null, pack.postcodes[pack.postcode[i]] || null,
        pack.fullAddresses[i] || null, pack.religions[pack.religion[i]] || null, pack.denominations[pack.denomination[i]] || null];
      row.forEach((value, c) => cols[c].push(value));
    }
    await client.query("DELETE FROM poi_places WHERE region = $1", [region.id]);
    await insertUnnest(
      client,
      `INSERT INTO poi_places (osm_type, osm_id, category, subtype, name, lat, lon, housenumber, street, city, postcode, full_address, religion, denomination, region)
       SELECT a, b, c, d, e, f, g, h, i, j, k, l, m, n, '${region.id}' FROM unnest($1::text[], $2::bigint[], $3::text[], $4::text[], $5::text[], $6::float8[], $7::float8[], $8::text[], $9::text[], $10::text[], $11::text[], $12::text[], $13::text[], $14::text[]) AS t(a, b, c, d, e, f, g, h, i, j, k, l, m, n)
       ON CONFLICT (osm_type, osm_id) DO UPDATE SET category = excluded.category, subtype = excluded.subtype, name = excluded.name, lat = excluded.lat, lon = excluded.lon,
         housenumber = excluded.housenumber, street = excluded.street, city = excluded.city, postcode = excluded.postcode, full_address = excluded.full_address,
         religion = excluded.religion, denomination = excluded.denomination, region = excluded.region`,
      cols,
    );
  }

  await client.query(
    `INSERT INTO road_stats (key, label, segments, junctions, signed_designations, road_km, source, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now())
     ON CONFLICT (key) DO UPDATE SET label = excluded.label, segments = excluded.segments, junctions = excluded.junctions,
       signed_designations = excluded.signed_designations, road_km = excluded.road_km, source = excluded.source, updated_at = now()`,
    [
      `verified_graph:${region.id}`,
      `${region.id} OSM road graph (WNG v5; simple via-node restrictions enforced)`,
      edgesCount,
      nodesCount,
      waysCount,
      roadKm,
      `OSM source · graph SHA-256 ${(graphSha || region.id).slice(0, 16)}`,
    ],
  );

  await client.query(
    `INSERT INTO geofabrik_imports (region, graph_sha256, addr_sha256, ways, edges, nodes, addresses, restrictions, road_km, imported_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
     ON CONFLICT (region) DO UPDATE SET graph_sha256 = excluded.graph_sha256, addr_sha256 = excluded.addr_sha256, ways = excluded.ways,
       edges = excluded.edges, nodes = excluded.nodes, addresses = excluded.addresses, restrictions = excluded.restrictions,
       road_km = excluded.road_km, imported_at = now()`,
    [
      region.id,
      graphSha || `catalog:${region.id}`,
      receiptKey,
      waysCount,
      edgesCount,
      nodesCount,
      addrCount,
      restrictionsCount,
      roadKm,
    ],
  );

  return "seeded";
}

async function seedTiger(client: QueryClient): Promise<number> {
  const index = await readPublicJson<{ counties: Array<Record<string, unknown>> }>("tiger/index.json");
  const rows = index?.counties ?? [];
  const cols: unknown[][] = [[], [], [], [], [], [], [], [], [], [], [], []];
  for (const c of rows) {
    let installed = false;
    if (c.installed && typeof c.file === 'string' && /^\/tiger\/[a-z0-9_.-]+$/i.test(c.file) && typeof c.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(c.sha256) && typeof c.bytes === 'number' && c.bytes <= 8 * 1024 * 1024) {
      const source = path.join(PUBLIC_DIR, c.file);
      try {
        const info = await fs.stat(source);
        if (info.isFile() && info.size === c.bytes) installed = sha256(await fs.readFile(source)) === c.sha256.toLowerCase();
      } catch { /* an index is not a local payload */ }
    }
    cols[0].push(String(c.fips));
    cols[1].push(String(c.county ?? c.fips));
    cols[2].push((c.metro as string) ?? null);
    cols[3].push(typeof c.rank === "number" ? c.rank : null);
    cols[4].push(Number(c.roads ?? 0));
    cols[5].push(Number(c.points ?? 0));
    cols[6].push(Number(c.bytes ?? 0));
    cols[7].push(typeof c.tgr1Bytes === "number" ? c.tgr1Bytes : null);
    cols[8].push((c.sha256 as string) ?? null);
    cols[9].push((c.codec as string) ?? "TGR2");
    cols[10].push((c.country as string) ?? "US");
    cols[11].push(installed);
  }
  await client.query("DELETE FROM tiger_counties");
  await insertUnnest(
    client,
    `INSERT INTO tiger_counties (fips, county, metro, rank, roads, points, bytes, tgr1_bytes, sha256, codec, country, installed)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::int[], $5::int[], $6::int[], $7::int[], $8::int[], $9::text[], $10::text[], $11::text[], $12::bool[])
     ON CONFLICT (fips) DO NOTHING`,
    cols,
  );
  return rows.filter((_, i) => cols[11][i]).length;
}

async function seedGazetteer(client: QueryClient): Promise<{ towns: number; naturalFeatures: number; citySectors: number }> {
  // Towns (GeoNames >= 5k populated places across US, Canada, Mexico)
  const townsLines = naPlacesText().trim().split("\n");
  const townsCols: unknown[][] = [[], [], [], [], [], [], [], []];
  let townIdx = 0;
  for (const line of townsLines) {
    const [name, admin1, cc, lat, lon, pop, rank] = line.split("|");
    if (!name || !lat || !lon || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) continue;
    townIdx++;
    const id = `place-${cc}-${admin1}-${townIdx}-${name.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 24)}`;
    const kind = rank === "0" ? "capital" : rank === "1" ? "state_capital" : rank === "2" ? "county_seat" : "town";
    townsCols[0].push(id);
    townsCols[1].push(name.trim());
    townsCols[2].push(admin1?.trim() || null);
    townsCols[3].push(cc?.trim() || "US");
    townsCols[4].push(Number(lat));
    townsCols[5].push(Number(lon));
    townsCols[6].push(Number(pop) || null);
    townsCols[7].push(kind);
  }
  await client.query("DELETE FROM towns");
  await insertUnnest(
    client,
    `INSERT INTO towns (id, name, admin, country, lat, lon, population, kind)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::float8[], $6::float8[], $7::int[], $8::text[])
     ON CONFLICT (id) DO NOTHING`,
    townsCols,
  );

  // Natural Features (GNIS + Natural Earth peaks, ridges, ranges, parks)
  const natLines = naNaturalText().trim().split("\n");
  const natCols: unknown[][] = [[], [], [], [], []];
  let natIdx = 0;
  for (const line of natLines) {
    const [name, kind, source, lat, lon] = line.split("|");
    if (!name || !lat || !lon || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) continue;
    natIdx++;
    const id = `nat-${natIdx}-${kind?.toLowerCase() || "peak"}-${name.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 24)}`;
    natCols[0].push(id);
    natCols[1].push(name.replace(/\0/g, "").trim());
    natCols[2].push(kind?.trim() || "feature");
    natCols[3].push(Number(lat));
    natCols[4].push(Number(lon));
  }
  await client.query("DELETE FROM natural_features");
  await insertUnnest(
    client,
    `INSERT INTO natural_features (id, name, kind, lat, lon)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::float8[], $5::float8[])
     ON CONFLICT (id) DO NOTHING`,
    natCols,
  );

  // City sectors (arterial and HD street sectors)
  const sectors = [
    ...CITY_SECTOR_INDEX.map((s) => ({
      id: s.id,
      name: s.name,
      bbox: JSON.stringify(s.bbox),
      roads: s.roads,
      source: s.installed ? "OSM_CITY_PACK" : "OSM_REFERENCE_CATALOG",
    })),
    ...BUILTIN_ADVOSM_SECTORS.map((s) => ({
      id: s.id,
      name: s.name,
      bbox: JSON.stringify(s.bbox),
      roads: s.roadMeta.length,
      source: "ADVOSM_HD_BUNDLED",
    })),
  ];
  await client.query("DELETE FROM city_sectors");
  const secCols: unknown[][] = [[], [], [], [], []];
  for (const s of sectors) {
    secCols[0].push(s.id);
    secCols[1].push(s.name);
    secCols[2].push(s.bbox);
    secCols[3].push(s.roads);
    secCols[4].push(s.source);
  }
  await insertUnnest(
    client,
    `INSERT INTO city_sectors (id, name, bbox, roads, source)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::int[], $5::text[])
     ON CONFLICT (id) DO UPDATE SET roads = excluded.roads`,
    secCols,
  );

  // Continent-wide signed road network overview stats
  await client.query(
    `INSERT INTO road_stats (key, label, segments, junctions, signed_designations, road_km, source, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now())
     ON CONFLICT (key) DO UPDATE SET label = excluded.label, segments = excluded.segments, junctions = excluded.junctions,
       signed_designations = excluded.signed_designations, road_km = excluded.road_km, source = excluded.source, updated_at = now()`,
    [
      "signed-na",
      "Generalized signed road edges (Natural Earth 10m overview)",
      NA_ROADNET_META.edges,
      NA_ROADNET_META.nodes,
      NA_ROADNET_META.names,
      NA_ROADNET_META.totalKm,
      NA_ROADNET_META.source,
    ],
  );

  return { towns: townsCols[0].length, naturalFeatures: natCols[0].length, citySectors: sectors.length };
}

async function seedMilestonesAndCrossovers(client: QueryClient): Promise<{ milestones: number; crossovers: number }> {
  const geoDir = path.join(DATA_DIR, "geofabrik");
  if (!fsSync.existsSync(geoDir)) return { milestones: 0, crossovers: 0 };
  const dirs = (await fs.readdir(geoDir)).filter((d) => fsSync.statSync(path.join(geoDir, d)).isDirectory());

  const mCols: unknown[][] = [[], [], [], [], [], [], [], []];
  const cCols: unknown[][] = [[], [], [], [], [], [], [], []];

  for (const d of dirs) {
    const pPath = path.join(geoDir, d, "poi.json");
    if (!fsSync.existsSync(pPath)) continue;
    try {
      const data = JSON.parse(await fs.readFile(pPath, "utf8")) as {
        region: string;
        milestones?: Array<{ osmNodeId: number; lat: number; lon: number; routeRef?: string; markerText?: string; mileValue?: number | null }>;
        openings?: Array<{ osmNodeId: number; lat: number; lon: number; kind?: string; ref?: string; name?: string }>;
      };
      for (const m of data.milestones ?? []) {
        if (!m.lat || !m.lon) continue;
        mCols[0].push(m.osmNodeId || null);
        mCols[1].push(m.lat);
        mCols[2].push(m.lon);
        mCols[3].push(m.routeRef || null);
        mCols[4].push(m.markerText || null);
        mCols[5].push(m.mileValue ?? null);
        mCols[6].push(d);
        mCols[7].push("OSM_GEOFABRIK_PBF");
      }
      for (const o of data.openings ?? []) {
        if (!o.lat || !o.lon) continue;
        cCols[0].push(o.lat);
        cCols[1].push(o.lon);
        cCols[2].push(o.ref || "OSM_EMERGENCY");
        cCols[3].push(o.name || `${d} Emergency Opening`);
        cCols[4].push("BOTH");
        cCols[5].push(null);
        cCols[6].push(d);
        cCols[7].push(JSON.stringify({ ...o, region: d, source: "OSM_TAGGED" }));
      }
    } catch {}
  }

  await client.query("DELETE FROM highway_milestones");
  await insertUnnest(
    client,
    `INSERT INTO highway_milestones (osm_node_id, lat, lon, route_ref, marker_text, mile_value, region, source)
     SELECT * FROM unnest($1::bigint[], $2::float8[], $3::float8[], $4::text[], $5::text[], $6::real[], $7::text[], $8::text[])`,
    mCols,
  );

  await client.query("DELETE FROM median_crossovers WHERE source = 'OSM_TAGGED' OR (source = 'WATCH_DETECTION' AND data->>'source'='OSM_TAGGED')");
  await insertUnnest(
    client,
    `INSERT INTO median_crossovers (lat, lon, highway_ref, highway_name, direction, mile_marker, region, data, source)
     SELECT a, b, c, d, e, f, g, h::jsonb, 'OSM_TAGGED'
     FROM unnest($1::float8[], $2::float8[], $3::text[], $4::text[], $5::text[], $6::real[], $7::text[], $8::text[]) AS t(a, b, c, d, e, f, g, h)`,
    cCols,
  );

  return { milestones: mCols[0].length, crossovers: cCols[0].length };
}

async function run(): Promise<SeedReport> {
  const report: SeedReport = {
    startedAt: new Date().toISOString(),
    finishedAt: null,
    regionsSeeded: [],
    regionsSkipped: [],
    regionErrors: [],
    tigerCounties: 0,
    towns: 0,
    naturalFeatures: 0,
    citySectors: 0,
    highwayMilestones: 0,
    medianCrossovers: 0,
    status: "running",
  };
  g.__watchnavSeedReport = report;
  try {
    await db.transaction(async tx=>{
    const client=databaseQueries(tx);
    await client.query("SELECT pg_advisory_xact_lock(hashtext('watchnav-corpus-v31'))");
    await client.query(DDL);
    // 1. Gazetteer & Overview
    const gaz = await seedGazetteer(client);
    report.towns = gaz.towns;
    report.naturalFeatures = gaz.naturalFeatures;
    report.citySectors = gaz.citySectors;

    // 2. Highway milestones & Emergency median crossovers (across all 32 states)
    const poi = await seedMilestonesAndCrossovers(client);
    report.highwayMilestones = poi.milestones;
    report.medianCrossovers = poi.crossovers;

    // 3. TIGER Counties
    report.tigerCounties = await seedTiger(client);

    // 4. Geofabrik Regions (all SHA-256 verified PBF receipts + local packs if present; never writes full .bin packs to disk)
    const presentRegions: string[] = [];
    const fullSources = new Map<string, string>();
    const order = (r: RegionCatalogRow) => r.scope === 'neighborhood' ? 0 : r.scope === 'subregion' ? 3 : r.scope === 'backbone' ? 2 : 1;
    for (const region of (await installedRegions()).sort((a,b) => order(a)-order(b))) {
      try {
        if (region.scope === 'subregion' && region.parentRegion && region.sourceSha256 && fullSources.get(region.parentRegion) === region.sourceSha256) {
          // The compact subset is separately verified as an offline asset, not a second database import.
          report.regionsSkipped.push(region.id);
          continue;
        }
        const result = await seedRegion(client, region);
        if (result !== "invalid") {
          presentRegions.push(region.id);
          if (region.scope !== 'subregion' && region.sourceSha256) fullSources.set(region.id, region.sourceSha256);
        }
        (result === "seeded" ? report.regionsSeeded : report.regionsSkipped).push(region.id);
      } catch (err) {
        report.regionErrors.push({ region: region.id, error: String((err as Error).message ?? err) });
      }
    }
    // Drop only records owned by prior committed corpus imports; unrelated data and user routes are not touched.
    await client.query("DELETE FROM osm_ways WHERE source IN ('OSM_API_NEIGHBORHOOD','OSM_GEOFABRIK_PBF') AND region IN (SELECT region FROM geofabrik_imports WHERE NOT (region = ANY($1::text[])))", [presentRegions]);
    await client.query("DELETE FROM addresses WHERE source IN ('OSM_API_NEIGHBORHOOD','OSM_GEOFABRIK_PBF') AND region IN (SELECT region FROM geofabrik_imports WHERE NOT (region = ANY($1::text[])))", [presentRegions]);
    await client.query("DELETE FROM geofabrik_imports WHERE NOT (region = ANY($1::text[]))", [presentRegions]);
    // 5. Record Geofabrik state-level catalog receipts, separately from verified file and database inventory.
    for (const reg of await verifiedReceiptRegions()) {
      if (reg.id.endsWith("-center") || reg.scope === "subregion" || reg.scope === "backbone") continue;
      await client.query(
        `INSERT INTO road_stats (key, label, segments, junctions, signed_designations, road_km, source, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, now())
         ON CONFLICT (key) DO UPDATE SET label = excluded.label, segments = excluded.segments, junctions = excluded.junctions,
           signed_designations = excluded.signed_designations, road_km = excluded.road_km, source = excluded.source, updated_at = now()`,
        [
          `geofabrik_catalog:${reg.id}`,
          `${reg.id} Geofabrik PBF receipt (WNG v5 catalog; stream/import only)`,
          reg.edges ?? 0,
          reg.nodes ?? 0,
          reg.ways ?? 0,
          0,
          `GEOFABRIK_CATALOG_RECEIPT · sha256 ${(reg.sha256 ?? reg.id).slice(0, 16)}`,
        ],
      );
    }
    await seedCivicPlaces(client);
    await seedPharmacy24Places(client);
    await seedMuseums(client);
    if(report.regionErrors.length)throw Error("Incomplete import: "+report.regionErrors[0].error);
    });
    report.status = "done";
  } catch (err) {
    report.status = "error";
    report.error = String((err as Error).message ?? err);
  }
  report.finishedAt = new Date().toISOString();
  return report;
}

/** Idempotent, once per process. Never throws; inspect the report instead. */
export function ensureDatabase(): Promise<SeedReport> {
  if (!g.__watchnavSeed) {
    g.__watchnavSeed = run().then((r) => {
      if (r.status === "error") g.__watchnavSeed = undefined; // allow a later retry
      return r;
    });
  }
  return g.__watchnavSeed;
}

/** Create tables only (fast path for API routes that must not wait for seeding). */
let ddlDone: Promise<void> | null = null;
export function ensureTables(): Promise<void> {
  ddlDone ??= databaseQueries().query(DDL).then(() => undefined).catch((err) => { ddlDone = null; throw err; });
  return ddlDone;
}
