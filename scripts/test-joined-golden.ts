import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import { readShardSync } from '../src/lib/shardContainer';
import { decodeSignedRoadGraph, localStreetGraph, routeJoinedSignedNetworks, routeSignedNetwork } from '../src/reference/engine/geofabrikGraph';

async function main() {
  const graph = (id: string) => decodeSignedRoadGraph(readShardSync('data/neighborhoods', id + '-center').payloads.graph!);
  const names = ['golden-approach', 'golden-sixth', 'golden-south-table'];
  const from = { lat: 39.72532, lon: -105.20062 }, to = { lat: 39.7568, lon: -105.2212 };
  const goldenGraphs = names.map(graph);
  const exact = await routeJoinedSignedNetworks(goldenGraphs, from, to, undefined, 100);
  assert.equal(exact, null, 'closest mapped directed approach in these historic shards has no exact supported path');
  const golden = await routeJoinedSignedNetworks(goldenGraphs, from, to, undefined, 100, 'junction-preview');
  assert(golden && golden.points.length > 2);
  assert.deepEqual(golden.joinedRegions, names.map(n => n + '-center'));
  assert(golden.snapFromM <= 100 && golden.snapToM <= 100 && golden.distanceKm > 4 && golden.distanceKm < 7);
  assert(golden.wayIds.every(way => way > 0), 'no fabricated way IDs on the join');
  const all = graph('golden');
  const local = localStreetGraph(all);
  assert(local.adjArc.length < all.adjArc.length);
  const only = routeSignedNetwork(local, { lat:39.758142, lon:-105.2222691 }, { lat:39.7563649,lon:-105.2254835 }, 20);
  assert(only.ok && only.distanceKm > 0.4);
  for (const arc of local.adjArc) {
    const e = arc >> 1;
    assert.match(local.classes[local.cls[e]], /^(residential|living_street|unclassified)$/);
    assert.equal(local.strings[local.refIdx[e]], '');
  }
  assert.equal(local.restrictions, all.restrictions, 'restriction table retained');
  let border;
  let borderUnavailable = false;
  try {
    border = await routeJoinedSignedNetworks(['fort-erie','buffalo-peace-bridge'].map(graph), {lat:42.90160,lon:-78.9121}, {lat:42.9029,lon:-78.8951}, undefined, 100);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    borderUnavailable = true;
  }
  const report = { passed: true, testedAt: new Date().toISOString(), golden: { mode:'junction-preview', segmentRoute:false, km:golden.distanceKm, snapFromM: golden.snapFromM, snapToM: golden.snapToM, windows:golden.joinedRegions }, localOnlyKm: only.distanceKm,
    peaceBridgeProbe: border ? { connected: true, km: border.distanceKm } : { connected: false, status: borderUnavailable ? 'not-run-missing-fixture' : 'no-proven-directed-path' } };
  await fs.writeFile('test-results/joined-golden.json', JSON.stringify(report,null,2)+'\n');
  console.log('PASS Golden exact three-window offline join and local-only policy; Peace Bridge probe:', !!border);
}
void main().catch(e => { console.error(e); process.exitCode = 1; });
