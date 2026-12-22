/** Build-time inventory of data actually embedded in the client bundle. Regional manifest catalogs are kept separate from absent binary payloads. */
import { BUILTIN_ADVOSM_SECTORS } from '../data/geo/advosmSectors.generated';
import { CITY_SECTOR_INDEX, CITY_STORE_TOTALS } from '../data/geo/cityMainStreets.generated';
import { CORRIDOR_GEOMETRIES } from '../data/geo/corridorGeometries.generated';
import { NA_NATURAL_COUNTS } from '../data/geo/naNatural.generated';
import { NA_PLACES_COUNT } from '../data/geo/naPlaces.generated';
import { NA_ROADNET_META } from '../data/geo/naRoadNetwork.generated';
import { SCENE_TOTALS } from '../data/geo/scenePacks.generated';
import { ROAD_PACK_TOTALS } from '../data/geo/roadPacks.generated';

export interface DataLedger {
  naNetworkEdges:number; naNetworkKm:number; naNetworkDesignations:number;
  metroSectors:number; metroRoadWays:number; metroStoreBytes:number;
  metroCatalogSectors:number; metroCatalogRoadWays:number; metroCatalogStoreBytes:number;
  hdSectors:number; hdSectorRoadWays:number; corridors:number; totalRoadSegments:number;
  places:number; naturalFeatures:number; addressPoints:number;
  detailedPacks:typeof ROAD_PACK_TOTALS; detailedPackCatalog:typeof ROAD_PACK_TOTALS;
  buildingScenes:typeof SCENE_TOTALS; buildingSceneCatalog:typeof SCENE_TOTALS;
}
let cached:DataLedger|null=null;
export function getDataLedger():DataLedger{
  if(cached)return cached;
  const hostedMetros=CITY_SECTOR_INDEX.filter(s=>s.installed===true && s.asset?.bytes>0);
  const catalogMetroRoadWays=CITY_SECTOR_INDEX.reduce((n,s)=>n+s.roads,0);
  const hdSectorRoadWays=BUILTIN_ADVOSM_SECTORS.reduce((n,s)=>n+s.roadMeta.length,0);
  const corridors=Object.keys(CORRIDOR_GEOMETRIES).length;
  const naturalFeatures=Object.values(NA_NATURAL_COUNTS).reduce((a,b)=>a+(b as number),0);
  // Drive supplied indexes/manifests, but not their referenced .deflate payloads.
  const detailedPacks={...ROAD_PACK_TOTALS,packs:0,uniqueWays:0,uniqueNodes:0,uniqueRoadKm:0,uniqueAddresses:0,uniqueTrails:0,uniqueLaneWays:0,uniqueRoundabouts:0,uniqueSigns:0,bytes:0};
  const buildingScenes={...SCENE_TOTALS,packs:0,uniqueBuildings:0,recordedHeights:0,bytes:0};
  cached={
    naNetworkEdges:NA_ROADNET_META.edges,
    naNetworkKm:NA_ROADNET_META.totalKm,
    naNetworkDesignations:NA_ROADNET_META.names,
    metroSectors:hostedMetros.length,metroRoadWays:hostedMetros.reduce((n,s)=>n+s.roads,0),metroStoreBytes:hostedMetros.reduce((n,s)=>n+(s.asset?.bytes||0),0),
    metroCatalogSectors:CITY_SECTOR_INDEX.length,metroCatalogRoadWays:catalogMetroRoadWays,metroCatalogStoreBytes:CITY_STORE_TOTALS.bytes,
    hdSectors:BUILTIN_ADVOSM_SECTORS.length,hdSectorRoadWays,corridors,
    totalRoadSegments:NA_ROADNET_META.edges+hdSectorRoadWays,
    places:NA_PLACES_COUNT,naturalFeatures,addressPoints:0,
    detailedPacks,detailedPackCatalog:ROAD_PACK_TOTALS,
    buildingScenes,buildingSceneCatalog:SCENE_TOTALS,
  };
  return cached;
}
