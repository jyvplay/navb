/*
 * localCoverage.ts — offline-first coverage snapshot for AdvOSM WatchNav.
 *
 * Reads /api/coverage (live PostgreSQL ledger + verified files) with fallback to
 * /coverage.json and dataset indexes.
 */

export interface PostgresCoverageStats {
  pois?: number;
  poiByCategory?: Record<string, { places: number; taggedAddress: number; named: number }>;
  osmWays: number;
  geofabrikWays: number;
  regionReceipts: number;
  addresses: number;
  highwayMilestones: number;
  medianCrossovers: number;
  citySectors: number;
  roadPacks: number;
  towns: number;
  naturalFeatures: number;
  regions: string;
}

export interface RealWorldShareStats {
  routableRoadKmPctOfNorthAmerica?: number | null;
  routableRoadKmPctOfUS?: number | null;
  addressPctOfNorthAmerica?: number | null;
  addressPctOfUSDeliveryPoints?: number | null;
  usCountiesWithTigerChunk?: number | null;
  usTigerRoadFeaturesApprox?: number | null;
  usCaSubdivisionsWithRoutableShard?: number | null;
  usRoadKm?: number | null;
  usAddressNodes?: number | null;
  note?: string;
}

export interface GeofabrikStateRow {
  id: string;
  abbr: string;
  name: string;
  ways: number;
  edges: number;
  nodes: number;
  shapePoints: number;
  addrCount: number;
  restrictions: number;
  milestones: number;
  openings: number;
  bytes: number;
  rawBytes: number;
  addrBytes: number;
  sha256: string;
  sourceSha256: string;
  generated: string;
  installed: boolean;
  addressesVerified?: boolean;
  hasStatsJson: boolean;
  dbMilestones: number;
  dbOpenings: number;
}

export interface BackboneSummary {
  regions: number;
  byCountry: { US: number; CA: number; MX: number };
  ways: number; edges: number; bytes: number; poiBytes: number;
  pois: number; poiCategories: { college: number; bar: number; worship: number; school?: number; mall?: number; park?: number; rvpark?: number; campsite?: number; autorepair?: number; pharmacy24?: number };
  poiRegionsWithNewCategories?: number;
  poiNamed: number; poiTaggedAddress: number;
  regionIds: string[];
  note: string;
}

export interface GeofabrikSummary {
  catalogedStates: number;
  totalUsJurisdictions: number;
  remainingStates: Array<{ id: string; abbr: string; name: string }>;
  installedStatePacks: number;
  installedStateIds?: string[];
  installedWayRecords?: number;
  installedAddressNodes?: number;
  installedBytes?: number;
  catalogedWays: number;
  catalogedEdges: number;
  catalogedNodes: number;
  catalogedAddresses: number;
  catalogedRestrictions: number;
  catalogedBytes: number;
  seededMilestones: number;
  seededOpenings: number;
  note: string;
}

export interface StateCoverageRow {
  abbr: string;
  name: string;
  country: 'US' | 'CA' | 'MX';
  shards: number;
  shardCities: string[];
  dbWays: number;
  dbAddresses: number;
  dbRoadKm: number;
  dbBuildings: number;
  dbMilestones: number;
  dbOpenings: number;
  tigerCounties: number;
  tigerInstalled?: number;
  geofabrikStatus: 'INSTALLED_VERIFIED' | 'RECEIPT_CATALOGED' | 'PENDING_EXTERNAL_PBF' | 'OUTSIDE_US_GEOFABRIK';
  geofabrikWays: number;
  geofabrikEdges: number;
  geofabrikAddresses: number;
}

export interface LocalCoverageSnapshot {
  civic?: (import('./civicPlaces').CivicManifest & {verified?: boolean}) | null;
  pharmacy24?: (import('./civicPlaces').CivicManifest & {verified?: boolean}) | null;
  museums?: (import('./civicPlaces').CivicManifest & {verified?: boolean}) | null;
  status: 'local-pwa' | 'unavailable';
  fieldAtlas?: {neighborhoods:number;locations:string[];countySources:number;countyUniverse:number;bundledBuildings:number;bundledBytes:number;roadKm:number|null;structureSeedCells?:number;structureSeedBuildings?:number;structureSeedBytes?:number};
  databaseLive?: boolean;
  measuredAt: string | null;
  verifiedSnapshot: boolean;
  postgres: PostgresCoverageStats | null;
  realWorldPercentages: RealWorldShareStats | null;
  geofabrikSummary?: GeofabrikSummary | null;
  backbone?: BackboneSummary | null;
  internationalRegional?: Array<{ id: string; country: string; ways: number; edges: number; addressNodes: number; bytes: number }> | null;
  geofabrikStates?: GeofabrikStateRow[] | null;
  stateCoverage?: StateCoverageRow[] | null;
  directedGraphs?: { shards:number; neighborhoods:number; regionalAndMetro:number; states:number; subregions:number; backbones:number; bytes:number; addressNodes:number; seamGroups:number|null; verifiedJoins:number|null; crossings:number|null; note:string } | null;
  prisec?: { cataloged: number; present: number; edges: number; nodes: number; km: number; bytes: number; states: string[] } | null;
  offlineMetros: {
    metrosInstalled: number;
    usCounties: number;
    intlMetros: number;
    totalRoads: number;
    bytes: number;
    usCountySharePct: number;
    usTigerRoadsLayerSharePctApprox: number | null;
  } | null;
  geofabrikRouting: {
    regionsInstalled: number;
    regionIds: string[];
    nodes: number;
    edges: number;
    ways: number;
    bytes: number;
    addrPacksVerified: number;
    addrRecords: number;
    addrBytes: number;
    naSubdivisionsPct: number;
    cataloged: number;
    turnRestrictions: {
      v4Shards: number;
      enforcedTriples: number;
      sourceRelations: number;
      enforcedRelations: number;
    } | null;
  } | null;
  buildingCoverage: {
    regionalScenes: number;
    regionalFootprints: number;
    regionalRecordedHeights: number;
    regionalBytes: number;
    detailedScenes: number;
    detailedCataloged: number;
    detailedFootprints: number;
    detailedBytes: number;
  } | null;
  assetAvailability: {
    roadPackFiles: { cataloged: number; installed: number; missing: number; ways?: number; addresses?: number; bytes?: number };
    citySectorFiles: { cataloged: number; installed: number; missing: number; roads?: number; bytes?: number };
    buildingSceneFiles: { cataloged: number; installed: number; missing: number };
    tigerCountyFiles: { cataloged: number; installed: number; missing: number };
    routingShards: { cataloged: number; installed: number; missing: number };
    terrainTiles: { cataloged: number; installed: number; missing: number; bytes?: number };
  } | null;
}

async function fetchJson<T>(path: string, signal?: AbortSignal): Promise<T | null> {
  try {
    const res = await fetch(path, { cache: 'no-cache', signal });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

interface RoutingRow {
  id: string; bytes: number; nodes: number; edges: number; ways: number;
  version?: number; installed?: boolean;
  restrictions?: number; restrictionRelations?: number; restrictionsEnforcedRelations?: number;
  addrCount?: number; addrBytes?: number;
}
interface TigerRow {
  fips: string; roads: number; bytes: number; country?: string; installed?: boolean;
}
interface SnapshotDoc {
  civic?: LocalCoverageSnapshot['civic'];
  pharmacy24?: LocalCoverageSnapshot['pharmacy24'];
  museums?: LocalCoverageSnapshot['museums'];
  fieldAtlas?:LocalCoverageSnapshot['fieldAtlas'];
  measuredAt?: string;
  routing?: {
    cataloged: number; installedVerified: number; regions?: string[];
    addrPacksVerified?: number; addrRecords?: number; addrBytes?: number;
    v4Shards?: number; ways?: number; edges?: number; nodes?: number; bytes?: number;
    restrictionTriples?: number; restrictionRelations?: number; restrictionRelationsEnforced?: number;
    usCaSubdivisionPct?: number;
  };
  tiger?: {
    cataloged?: number; installedVerified?: number; usCounties?: number; intlMetros?: number;
    roads?: number; bytes?: number; usCountyPct?: number; usTigerRoadFeaturePctApprox?: number | null;
  };
  catalogs?: {
    city?: { cataloged?: number; present?: number; roads?: number; bytes?: number };
    packs?: { cataloged?: number; present?: number; packs?: number; ways?: number; addresses?: number; bytes?: number };
    detailedScenes?: { cataloged?: number; present?: number; buildings?: number; bytes?: number };
    regionalScenes?: { verified?: number; footprints?: number; recordedHeights?: number; bytes?: number };
    cachedTerrain?: { verified?: number; bytes?: number };
    prisec?: { cataloged?: number; present?: number; edges?: number; nodes?: number; km?: number; bytes?: number; states?: string[] };
  };
  postgres?: PostgresCoverageStats | null;
  realWorldPercentages?: RealWorldShareStats | null;
  geofabrikSummary?: GeofabrikSummary | null;
  backbone?: BackboneSummary | null;
  internationalRegional?: Array<{ id: string; country: string; ways: number; edges: number; addressNodes: number; bytes: number }> | null;
  geofabrikStates?: GeofabrikStateRow[] | null;
  stateCoverage?: StateCoverageRow[] | null;
  directedGraphs?: { shards:number; neighborhoods:number; regionalAndMetro:number; states:number; subregions:number; backbones:number; bytes:number; addressNodes:number; seamGroups:number|null; verifiedJoins:number|null; crossings:number|null; note:string } | null;
}

function fromSnapshot(doc: SnapshotDoc): LocalCoverageSnapshot {
  const r = doc.routing;
  const t = doc.tiger;
  const c = doc.catalogs;
  const hosted = r?.installedVerified ?? 0;
  const tHosted = t?.installedVerified ?? 0;
  return {
    civic: doc.civic ?? null,
    pharmacy24: doc.pharmacy24 ?? null,
    museums: doc.museums ?? null,
    status: 'local-pwa',
    measuredAt: doc.measuredAt ?? null, fieldAtlas:doc.fieldAtlas,
    verifiedSnapshot: true,
    postgres: doc.postgres ?? null,
    realWorldPercentages: doc.realWorldPercentages ?? null,
    geofabrikSummary: doc.geofabrikSummary ?? null,
    backbone: doc.backbone ?? null,
    internationalRegional: doc.internationalRegional ?? null,
    geofabrikStates: doc.geofabrikStates ?? null,
    stateCoverage: doc.stateCoverage ?? null,
    directedGraphs: doc.directedGraphs ?? null,
    prisec: c?.prisec ? { cataloged: c.prisec.cataloged ?? 0, present: c.prisec.present ?? 0, edges: c.prisec.edges ?? 0, nodes: c.prisec.nodes ?? 0, km: c.prisec.km ?? 0, bytes: c.prisec.bytes ?? 0, states: c.prisec.states ?? [] } : null,
    offlineMetros: t
      ? {
          metrosInstalled: tHosted,
          usCounties: t.usCounties ?? 0,
          intlMetros: t.intlMetros ?? 0,
          totalRoads: t.roads ?? 0,
          bytes: t.bytes ?? 0,
          usCountySharePct: t.usCountyPct ?? 0,
          usTigerRoadsLayerSharePctApprox: t.usTigerRoadFeaturePctApprox ?? null,
        }
      : null,
    geofabrikRouting: r
      ? {
          regionsInstalled: hosted,
          regionIds: r.regions ?? [],
          nodes: r.nodes ?? 0,
          edges: r.edges ?? 0,
          ways: r.ways ?? 0,
          bytes: r.bytes ?? 0,
          addrPacksVerified: r.addrPacksVerified ?? hosted,
          addrRecords: r.addrRecords ?? 0,
          addrBytes: r.addrBytes ?? 0,
          naSubdivisionsPct: r.usCaSubdivisionPct ?? 0,
          cataloged: r.cataloged ?? 0,
          turnRestrictions:
            (r.v4Shards ?? 0) > 0
              ? {
                  v4Shards: r.v4Shards ?? 0,
                  enforcedTriples: r.restrictionTriples ?? 0,
                  sourceRelations: r.restrictionRelations ?? 0,
                  enforcedRelations: r.restrictionRelationsEnforced ?? 0,
                }
              : null,
        }
      : null,
    buildingCoverage: {
      regionalScenes: c?.regionalScenes?.verified ?? 0,
      regionalFootprints: c?.regionalScenes?.footprints ?? 0,
      regionalRecordedHeights: c?.regionalScenes?.recordedHeights ?? 0,
      regionalBytes: c?.regionalScenes?.bytes ?? 0,
      detailedScenes: c?.detailedScenes?.present ?? 0,
      detailedCataloged: c?.detailedScenes?.cataloged ?? 12,
      detailedFootprints: c?.detailedScenes?.buildings ?? 0,
      detailedBytes: c?.detailedScenes?.bytes ?? 0,
    },
    assetAvailability: {
      roadPackFiles: {
        cataloged: c?.packs?.cataloged ?? 0,
        installed: c?.packs?.present ?? 0,
        missing: Math.max(0, (c?.packs?.cataloged ?? 0) - (c?.packs?.present ?? 0)),
        ways: c?.packs?.ways,
        addresses: c?.packs?.addresses,
        bytes: c?.packs?.bytes,
      },
      citySectorFiles: {
        cataloged: c?.city?.cataloged ?? 0,
        installed: c?.city?.present ?? 0,
        missing: Math.max(0, (c?.city?.cataloged ?? 0) - (c?.city?.present ?? 0)),
        roads: c?.city?.roads,
        bytes: c?.city?.bytes,
      },
      buildingSceneFiles: {
        cataloged: c?.detailedScenes?.cataloged ?? 0,
        installed: c?.detailedScenes?.present ?? 0,
        missing: Math.max(0, (c?.detailedScenes?.cataloged ?? 0) - (c?.detailedScenes?.present ?? 0)),
      },
      tigerCountyFiles: {
        cataloged: t?.cataloged ?? 0,
        installed: tHosted,
        missing: Math.max(0, (t?.cataloged ?? 0) - tHosted),
      },
      routingShards: {
        cataloged: r?.cataloged ?? 0,
        installed: hosted,
        missing: Math.max(0, (r?.cataloged ?? 0) - hosted),
      },
      terrainTiles: {
        cataloged:c?.cachedTerrain?.verified??0,
        installed:c?.cachedTerrain?.verified??0,
        missing:0,
        bytes: c?.cachedTerrain?.bytes,
      },
    },
  };
}

async function fromIndexes(signal?: AbortSignal): Promise<LocalCoverageSnapshot> {
  const [routing, tiger, city, packs, scenes] = await Promise.all([
    fetchJson<{ regions?: RoutingRow[] }>('/routing/index.json', signal),
    fetchJson<{ counties?: TigerRow[] }>('/tiger/index.json', signal),
    fetchJson<{ files?: string[]; installedFiles?: string[] }>('/city/index.json', signal),
    fetchJson<{ files?: string[] }>('/packs/index.json', signal),
    fetchJson<{ files?: string[]; residentialFiles?: string[] }>('/scenes/index.json', signal),
  ]);
  if (!routing && !tiger && !city && !packs && !scenes) {
    return {
      status: 'unavailable', measuredAt: null, verifiedSnapshot: false, postgres: null, realWorldPercentages: null,
      offlineMetros: null, geofabrikRouting: null, buildingCoverage: null, assetAvailability: null,
    };
  }
  const regions = routing?.regions ?? [];
  const hostedRegions = regions.filter((r) => r.installed === true);
  const counties = tiger?.counties ?? [];
  const hostedCounties = counties.filter((cn) => cn.installed === true);
  const usCounties = hostedCounties.filter((cn) => (cn.country ?? 'US') === 'US');
  const usRoads = usCounties.reduce((n, cn) => n + (cn.roads ?? 0), 0);
  const cityFiles = city?.files ?? [];
  const cityInstalled = city?.installedFiles ?? [];
  const packFiles = packs?.files ?? [];
  const sceneFiles = scenes?.files ?? [];
  const v4 = hostedRegions.filter((r) => (r.version ?? 0) >= 4);
  return {
    status: 'local-pwa',
    measuredAt: null,
    verifiedSnapshot: false,
    postgres: null,
    realWorldPercentages: null,
    offlineMetros: tiger
      ? {
          metrosInstalled: hostedCounties.length,
          usCounties: usCounties.length,
          intlMetros: hostedCounties.length - usCounties.length,
          totalRoads: hostedCounties.reduce((n, cn) => n + (cn.roads ?? 0), 0),
          bytes: hostedCounties.reduce((n, cn) => n + (cn.bytes ?? 0), 0),
          usCountySharePct: Number(((usCounties.length / 3233) * 100).toFixed(2)),
          usTigerRoadsLayerSharePctApprox: Number(((usRoads / 17_864_334) * 100).toFixed(2)),
        }
      : null,
    geofabrikRouting: routing
      ? {
          regionsInstalled: hostedRegions.length,
          regionIds: hostedRegions.map((r) => r.id),
          nodes: hostedRegions.reduce((n, r) => n + (r.nodes ?? 0), 0),
          edges: hostedRegions.reduce((n, r) => n + (r.edges ?? 0), 0),
          ways: hostedRegions.reduce((n, r) => n + (r.ways ?? 0), 0),
          bytes: hostedRegions.reduce((n, r) => n + (r.bytes ?? 0), 0),
          addrPacksVerified: hostedRegions.filter((r) => (r.addrCount ?? 0) > 0).length,
          addrRecords: hostedRegions.reduce((n, r) => n + (r.addrCount ?? 0), 0),
          addrBytes: hostedRegions.reduce((n, r) => n + (r.addrBytes ?? 0), 0),
          naSubdivisionsPct: Number(((hostedRegions.length / 64) * 100).toFixed(2)),
          cataloged: regions.length,
          turnRestrictions:
            v4.length > 0
              ? {
                  v4Shards: v4.length,
                  enforcedTriples: v4.reduce((n, r) => n + (r.restrictions ?? 0), 0),
                  sourceRelations: v4.reduce((n, r) => n + (r.restrictionRelations ?? 0), 0),
                  enforcedRelations: v4.reduce((n, r) => n + (r.restrictionsEnforcedRelations ?? 0), 0),
                }
              : null,
        }
      : null,
    buildingCoverage: {
      regionalScenes: 0,
      regionalFootprints: 0,
      regionalRecordedHeights: 0,
      regionalBytes: 0,
      detailedScenes: sceneFiles.length,
      detailedCataloged: 12,
      detailedFootprints: 0,
      detailedBytes: 0,
    },
    assetAvailability: {
      roadPackFiles: { cataloged: packFiles.length, installed: 0, missing: packFiles.length },
      citySectorFiles: {
        cataloged: cityFiles.length,
        installed: cityInstalled.length,
        missing: Math.max(0, cityFiles.length - cityInstalled.length),
      },
      buildingSceneFiles: { cataloged: sceneFiles.length, installed: 0, missing: sceneFiles.length },
      tigerCountyFiles: {
        cataloged: counties.length,
        installed: hostedCounties.length,
        missing: Math.max(0, counties.length - hostedCounties.length),
      },
      routingShards: {
        cataloged: regions.length,
        installed: hostedRegions.length,
        missing: Math.max(0, regions.length - hostedRegions.length),
      },
      terrainTiles: { cataloged: 26, installed: 0, missing: 26 },
    },
  };
}

export async function fetchLocalCoverage(signal?: AbortSignal): Promise<LocalCoverageSnapshot> {
  const fromApi = await fetchJson<{
    measuredAt?: string;
    database?: PostgresCoverageStats;
    realWorldShare?: RealWorldShareStats;
    ledger?: SnapshotDoc;
  }>('/api/coverage', signal);

  if (fromApi?.database && fromApi?.ledger) {
    const snap = fromSnapshot({
      ...fromApi.ledger,
      measuredAt: fromApi.measuredAt ?? fromApi.ledger.measuredAt,
      postgres: fromApi.ledger.postgres ?? null,
      realWorldPercentages: fromApi.realWorldShare ?? fromApi.ledger.realWorldPercentages,
    });
    snap.databaseLive = !!fromApi.ledger.postgres;
    return snap;
  }

  const doc = await fetchJson<SnapshotDoc>('/coverage.json', signal);
  if (doc && (doc.routing || doc.tiger)) return fromSnapshot(doc);
  return fromIndexes(signal);
}
