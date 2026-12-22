/** OSM highway classes that can carry ordinary motor traffic (used by ledgers to separate roads from paths). */
export const MOTOR_ROAD_CANDIDATE_CLASSES = [
  "motorway",
  "motorway_link",
  "trunk",
  "trunk_link",
  "primary",
  "primary_link",
  "secondary",
  "secondary_link",
  "tertiary",
  "tertiary_link",
  "unclassified",
  "residential",
  "living_street",
  "service",
  "road",
] as const satisfies readonly string[];

export const MAJOR_ROAD_CLASSES = ["motorway", "trunk", "primary", "secondary"] as const satisfies readonly string[];

/**
 * Approximate published real-world denominators, stated so ledger percentages are reproducible.
 * These are order-of-magnitude reference totals, not survey-grade figures.
 */
export const REAL_WORLD_DENOMINATORS = {
  usPublicRoadKm: 6_760_000, // FHWA Highway Statistics: ~4.2 million miles of US public roads
  canadaRoadKm: 1_130_000, // Transport Canada: ~1.13 million two-lane-equivalent km
  mexicoRoadKm: 410_000, // SICT/INEGI: ~0.4 million km
  usAddresses: 167_000_000, // USPS delivery points, FY2023 (~167 million)
  canadaDwellings: 16_300_000, // Statistics Canada 2021 census private dwellings occupied by usual residents
  mexicoDwellings: 35_200_000, // INEGI 2020 census inhabited dwellings
  usCounties: 3_233, // US counties and county-equivalents incl. Puerto Rico municipios (TIGER 2024)
  usCanadaSubdivisions: 64, // 50 states + DC + 13 provinces/territories
  /** Measured TIGER/Line 2024/2025 ROADS features across all 3,233/3,233 US county equivalents (3,231 TIGER 2024 +
   *  2 TIGER 2025 where 2024 returned HTML). The former ~54M figure was an unmeasured overestimate. */
  usTigerRoadFeaturesApprox: 17_864_334,
} as const;

export const NORTH_AMERICA_ROAD_KM =
  REAL_WORLD_DENOMINATORS.usPublicRoadKm + REAL_WORLD_DENOMINATORS.canadaRoadKm + REAL_WORLD_DENOMINATORS.mexicoRoadKm;
export const NORTH_AMERICA_ADDRESSES =
  REAL_WORLD_DENOMINATORS.usAddresses + REAL_WORLD_DENOMINATORS.canadaDwellings + REAL_WORLD_DENOMINATORS.mexicoDwellings;
