import 'fake-indexeddb/auto';
import { createServer } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';

// One bounded public extraction, never a bulk continental download.
const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
let report;
const useOsmApi = process.argv.includes('--osm-api');
try {
  const graph = await server.ssrLoadModule('/src/reference/engine/roadNetwork.ts');
  const db = await server.ssrLoadModule('/src/reference/engine/routingDatabase.ts');
  const { validateRoadRoute, fetchBoundedJson } = await server.ssrLoadModule('/src/reference/engine/routingSupport.ts');
  const cell = useOsmApi ? { key: 'roads-live-api:golden-qa', bbox: [-105.226, 39.754, -105.220, 39.758] } : graph.roadTileAt({ lat: 39.755, lon: -105.221 });
  let bytes;
  if (useOsmApi) {
    // A single small QA extraction, not a production bulk-data strategy.
    const { data } = await fetchBoundedJson(`https://api.openstreetmap.org/api/0.6/map.json?bbox=${cell.bbox.join(',')}`, { headers: { Accept: 'application/json', 'User-Agent': 'AdvOSM-WatchNav26/route-test (single bounded QA extraction)' } }, 3 * 1024 * 1024);
    bytes = await graph.storeRoadTile(cell.key, cell.bbox, graph.compileRoadTile(data.elements));
  } else bytes = await graph.downloadRoadTile(cell.key, cell.bbox, undefined, process.env.ADVOSM_OVERPASS_URL || undefined);
  const { data: tile } = await db.getRoutingRecord(cell.key);
  const nodes = new Map(tile.nodes.map(([id, lat, lon]) => [id, { lat, lon }]));
  let result = null;
  for (const way of tile.ways) {
    if (!way.tags.name || way.tags.highway !== 'residential' || way.tags.access || way.nodes.length < 3) continue;
    const from = nodes.get(way.nodes[0]), to = { ...nodes.get(way.nodes.at(-1)), label: way.tags.name };
    const route = await graph.loadLocalRoadRoute(from, to, 'AUTO_FAST', {});
    if (!route || route.totalDistanceKm < 0.1) continue;
    validateRoadRoute(route, from, to);
    result = { wayId: way.id, sourceRoadName: way.tags.name, distanceKm: route.totalDistanceKm, vertices: route.pointCount, algorithm: route.diagnostics.algorithm };
    break;
  }
  if (!result) throw new Error('No suitable connected residential road found in the downloaded test area.');
  report = { checkedAt: new Date().toISOString(), status: 'PASS', source: useOsmApi ? 'One bounded official OSM API QA extraction, same format as OSM JSON import' : process.env.ADVOSM_OVERPASS_URL || graph.DEFAULT_ROAD_ENDPOINT, scope: 'One real Golden CO OSM road pack; download, compile, persist, load, and on-device graph search. Not continent coverage.', bbox: cell.bbox, bytes, ways: tile.ways.length, nodes: tile.nodes.length, restrictions: tile.restrictions.length, result };
  console.log(report);
} catch (error) {
  report = { checkedAt: new Date().toISOString(), status: 'FAIL', reason: error.message };
  console.error(report); process.exitCode = 1;
} finally {
  await server.close();
  await mkdir('test-results', { recursive: true });
  await writeFile(`test-results/live-road-pack${useOsmApi ? '-osm-api' : ''}.json`, JSON.stringify(report, null, 2));
}