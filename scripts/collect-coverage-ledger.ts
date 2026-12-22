import 'dotenv/config';
import { count, inArray } from 'drizzle-orm';
import { MOTOR_ROAD_CANDIDATE_CLASSES } from '../src/db/roadInventory';
import { getDataLedger } from '../src/reference/engine/dataLedger';
import { CITY_SECTOR_INDEX } from '../src/reference/data/geo/cityMainStreets.generated';
import { NA_ROADNET_META } from '../src/reference/data/geo/naRoadNetwork.generated';

async function main() {
  let postgres = null;
  if (process.argv.includes('--db')) {
    const { db, requirePool } = await import('../src/db');
    try {
      const { osmWays, addresses, roadPacks, towns, naturalFeatures } = await import('../src/db/schema');
      const [ways, motorCandidates, points, packs, cities, features] = await Promise.all([
        db.select({ n: count() }).from(osmWays),
        db.select({ n: count() }).from(osmWays).where(inArray(osmWays.highway, MOTOR_ROAD_CANDIDATE_CLASSES)),
        db.select({ n: count() }).from(addresses),
        db.select({ n: count() }).from(roadPacks),
        db.select({ n: count() }).from(towns),
        db.select({ n: count() }).from(naturalFeatures),
      ]);
      postgres = { ways: ways[0].n, motorRoadWayCandidates: motorCandidates[0].n, addressPoints: points[0].n, packs: packs[0].n, towns: cities[0].n, naturalFeatures: features[0].n };
    } finally { await requirePool().end(); }
  }
  console.log(JSON.stringify({ ...getDataLedger(), localStreetSectors: CITY_SECTOR_INDEX.filter(c => c.id.endsWith('_loc')).length,
    naOverviewNodes: NA_ROADNET_META.nodes, postgres }, null, 2));
}
main().catch(err => { console.error(err); process.exitCode = 1; });
