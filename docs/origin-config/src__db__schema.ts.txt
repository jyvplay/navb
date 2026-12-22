/**
 * PostgreSQL schema. Reconstructed from the reference repo's seed/ledger scripts (scripts/seed-*.ts,
 * scripts/ledger-snapshot.mjs), which import these tables from `src/db/schema`.
 *
 * PostgreSQL is a server-side *cache and ledger* of the hash-verified offline files in /public
 * (routing graphs, address packs, TIGER chunks). The watch never needs the database to navigate.
 * `src/db/bootstrap.ts` creates the same tables with CREATE TABLE IF NOT EXISTS and seeds them.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  serial,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

export const osmWays = pgTable(
  "osm_ways",
  {
    osmId: bigint("osm_id", { mode: "number" }).primaryKey(),
    highway: text("highway").notNull(),
    name: text("name"),
    ref: text("ref"),
    region: text("region").notNull(),
    source: text("source").notNull(),
    lengthM: doublePrecision("length_m"),
  },
  (t) => [index("osm_ways_region_idx").on(t.region), index("osm_ways_highway_idx").on(t.highway)],
);

export const addresses = pgTable(
  "addresses",
  {
    osmNodeId: bigint("osm_node_id", { mode: "number" }).primaryKey(),
    number: text("number").notNull(),
    street: text("street").notNull(),
    streetNorm: text("street_norm").generatedAlwaysAs(sql`lower(street)`),
    cityKey: text("city_key"),
    postcode: text("postcode"),
    region: text("region").notNull(),
    lat: doublePrecision("lat").notNull(),
    lon: doublePrecision("lon").notNull(),
    source: text("source").notNull(),
  },
  (t) => [
    index("addresses_number_street_idx").on(t.number, t.streetNorm),
    index("addresses_region_idx").on(t.region),
  ],
);

export const highwayMilestones = pgTable("highway_milestones", {
  id: serial("id").primaryKey(),
  osmNodeId: bigint("osm_node_id", { mode: "number" }),
  lat: doublePrecision("lat").notNull(),
  lon: doublePrecision("lon").notNull(),
  routeRef: text("route_ref"),
  markerText: text("marker_text"),
  mileValue: real("mile_value"),
  region: text("region").notNull(),
  source: text("source").notNull(),
});

export const medianCrossovers = pgTable(
  "median_crossovers",
  {
    id: serial("id").primaryKey(),
    lat: doublePrecision("lat").notNull(),
    lon: doublePrecision("lon").notNull(),
    highwayRef: text("highway_ref").notNull(),
    highwayName: text("highway_name"),
    direction: text("direction"),
    mileMarker: real("mile_marker"),
    region: text("region"),
    source: text("source").notNull().default("WATCH_DETECTION"),
    data: jsonb("data").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("median_crossovers_latlon_idx").on(t.lat, t.lon)],
);

export const citySectors = pgTable("city_sectors", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  bbox: text("bbox").notNull(),
  roads: integer("roads").notNull().default(0),
  source: text("source").notNull(),
});

export const roadPacks = pgTable("road_packs", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  bbox: jsonb("bbox"),
  sourceUrl: text("source_url"),
  checksum: text("checksum"),
  ways: integer("ways").notNull().default(0),
  nodes: integer("nodes").notNull().default(0),
  addresses: integer("addresses").notNull().default(0),
  compressedBytes: integer("compressed_bytes").notNull().default(0),
  data: text("data"),
});

export const roadStats = pgTable("road_stats", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  segments: integer("segments").notNull().default(0),
  junctions: integer("junctions").notNull().default(0),
  signedDesignations: integer("signed_designations").notNull().default(0),
  roadKm: doublePrecision("road_km").notNull().default(0),
  source: text("source").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const towns = pgTable("towns", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  admin: text("admin"),
  country: text("country"),
  lat: doublePrecision("lat").notNull(),
  lon: doublePrecision("lon").notNull(),
  population: integer("population"),
  kind: text("kind"),
});

export const naturalFeatures = pgTable("natural_features", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  kind: text("kind"),
  lat: doublePrecision("lat").notNull(),
  lon: doublePrecision("lon").notNull(),
});

/** One receipt per seeded Geofabrik region: proves which hash-verified files the rows came from. */
export const geofabrikImports = pgTable("geofabrik_imports", {
  region: text("region").primaryKey(),
  graphSha256: text("graph_sha256").notNull(),
  addrSha256: text("addr_sha256"),
  ways: integer("ways").notNull().default(0),
  edges: integer("edges").notNull().default(0),
  nodes: integer("nodes").notNull().default(0),
  addresses: integer("addresses").notNull().default(0),
  restrictions: integer("restrictions").notNull().default(0),
  roadKm: doublePrecision("road_km").notNull().default(0),
  importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
});

export const poiPlaces = pgTable("poi_places", {
  osmType: text("osm_type").notNull(),
  osmId: bigint("osm_id", { mode: "number" }).notNull(),
  category: text("category").notNull(),
  subtype: text("subtype").notNull(),
  name: text("name"),
  lat: doublePrecision("lat").notNull(),
  lon: doublePrecision("lon").notNull(),
  housenumber: text("housenumber"),
  street: text("street"),
  city: text("city"),
  postcode: text("postcode"),
  fullAddress: text("full_address"),
  religion: text("religion"),
  denomination: text("denomination"),
  region: text("region").notNull(),
  source: text("source").notNull().default("OSM_GEOFABRIK_PBF"),
}, (t) => [
  primaryKey({ columns: [t.osmType, t.osmId] }),
  index("poi_places_category_idx").on(t.category),
  index("poi_places_region_idx").on(t.region),
  index("poi_places_latlon_idx").on(t.lat, t.lon),
]);

export const savedJourneys = pgTable("saved_journeys", {
  id: text("id").primaryKey(),
  owner: text("owner").notNull(),
  name: text("name").notNull(),
  origin: jsonb("origin").$type<{ lat: number; lon: number; label: string }>().notNull(),
  destination: jsonb("destination").$type<{ lat: number; lon: number; label: string }>().notNull(),
  profile: text("profile").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("saved_journeys_owner_idx").on(t.owner)]);

export const tigerCounties = pgTable("tiger_counties", {
  fips: text("fips").primaryKey(),
  county: text("county").notNull(),
  metro: text("metro"),
  rank: integer("rank"),
  roads: integer("roads").notNull().default(0),
  points: integer("points").notNull().default(0),
  bytes: integer("bytes").notNull().default(0),
  tgr1Bytes: integer("tgr1_bytes"),
  sha256: text("sha256"),
  codec: text("codec"),
  country: text("country"),
  installed: boolean("installed").notNull().default(false),
});
