import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { decodeAddressPack } from '../src/reference/engine/addressPack';
import { decodeSignedRoadGraph, haversineM, routeSignedEndpoints } from '../src/reference/engine/geofabrikGraph';
import { decodePrsChunk } from '../src/reference/engine/prisecGraph';
import { decodeTigerCounty } from '../src/reference/engine/tigerStreets';

const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
const verified = (path: string, size: number, digest: string) => {
  const data = fs.readFileSync(path);
  assert.equal(data.length, size, path);
  assert.equal(createHash('sha256').update(data).digest('hex'), digest, path);
  return data;
};

const row = read('public/routing/index.json').regions.find((x: { id: string }) => x.id === 'colorado-front-range');
assert.ok(row?.installed && row.scope === 'subregion' && row.parentRegion === 'colorado');
assert.ok(row.peakEstimate === row.rawBytes * 2 + row.nodes * 28 + row.edges * 110 && row.peakEstimate <= 24 * 1048576);
const graph = decodeSignedRoadGraph(verified(`public/routing/${row.file}`, row.bytes, row.sha256));
const address = decodeAddressPack(verified(`public/routing/${row.addrFile}`, row.addrBytes, row.addrSha256));
assert.equal(graph.region, row.id);
assert.equal(graph.edges, row.edges);
assert.equal(address.count, row.addrCount);
const cities = {
  Golden: {lat:39.7557,lon:-105.2207}, Denver: {lat:39.7392,lon:-104.9903}, Boulder: {lat:40.015,lon:-105.2705},
};
const trips = [];
for (const [from, to] of [['Golden','Denver'],['Golden','Boulder'],['Boulder','Denver'],['Denver','Golden']] as const) {
  const r = routeSignedEndpoints(graph, cities[from], cities[to]);
  assert.ok(r.ok, `${from} → ${to}: ${JSON.stringify(r)}`);
  assert.ok(r.distanceKm > 15 && r.distanceKm < 65 && r.wayIds.every(id => id > 0));
  assert.ok(r.snapFromM <= 100 && r.snapToM <= 100 && r.turnRestrictionsEnforced);
  let km = 0;
  for (let i=1; i<r.points.length; i++) km += haversineM(r.points[i-1].lat,r.points[i-1].lon,r.points[i].lat,r.points[i].lon)/1000;
  assert.ok(Math.abs(km - r.distanceKm) < 0.001, 'Distance must exclude unmapped access');
  trips.push({from,to,km:+km.toFixed(3),snapFromM:r.snapFromM,snapToM:r.snapToM});
}
assert.ok(!routeSignedEndpoints(graph, cities.Golden, {lat:36,lon:-115}).ok);

const co = read('public/routing/index.json').regions.find((x: { id: string }) => x.id === 'colorado');
assert.ok(co?.installed && co.bytes <= 24*1048576 && co.rawBytes*2 + co.nodes*28 + co.edges*110 <= 128*1048576);
const statewide = decodeSignedRoadGraph(verified(`public/routing/${co.file}`,co.bytes,co.sha256));
const interstateTrip = routeSignedEndpoints(statewide, cities.Golden, {lat:38.83388,lon:-104.82136});
assert.ok(interstateTrip.ok, JSON.stringify(interstateTrip));
assert.ok(interstateTrip.distanceKm > 90 && interstateTrip.distanceKm < 180 && interstateTrip.snapToM <= 100);

const states = read('public/prisec/index.json').states;
assert.equal(states.length, 52, 'U.S. 50 states + DC + Puerto Rico');
assert.equal(new Set(states.map((s:{state:string}) => s.state)).size, 52);
for (const s of states) {
  const p = decodePrsChunk(verified(`public${s.file}`,s.bytes,s.sha256),s.transportBytes ?? s.rawBytes);
  assert.equal(p.st,s.state);
  assert.equal(p.a.length,s.edges);
  assert.equal(p.tigerYear,2026);
}
const countyRows = read('public/tiger/index.json').counties.filter((c:{installed?:boolean})=>c.installed);
for (const c of countyRows) {
  const p = decodeTigerCounty(verified(`public${c.file}`,c.bytes,c.sha256));
  assert.equal(p.fips,c.fips);
  assert.equal(p.roads,c.roads);
  assert.equal(p.tigerYear,c.tigerYear);
}
const report = {passed:true, testedAt:new Date().toISOString(), routePack:row.id, graphBytes:row.bytes,
  peakEstimate:row.peakEstimate, taggedAddresses:address.count, trips, verifiedStateFiles:states.length,
  verifiedCountyFiles:countyRows.length, limits:'Node geometry checks, not a field survey, device or road-safety certification.'};
fs.writeFileSync('test-results/continuation-corpus.json',JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report));
