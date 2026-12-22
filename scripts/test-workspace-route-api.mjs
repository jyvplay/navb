import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {parseOsrmRoadRoute} from '../src/reference/engine/onlineRoadRouter.ts';

const base = process.env.WATCHNAV_TEST_URL || 'http://127.0.0.1:3000';
const log = [];
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const endpoint = (query) => new URL(`/api/route?${new URLSearchParams(query)}`, base);
const points = {fromLat: '39.7557', fromLon: '-105.2207', toLat: '39.751', toLon: '-105.215'};
async function get(url) {
  const r = await fetch(url, {signal: AbortSignal.timeout(16_000)});
  return {r, data: await r.json()};
}
for (const [label, query, status, code] of [
  ['missing coordinates', {}, 400, 'InvalidQuery'],
  ['invalid profile', {...points, profile: 'boat'}, 400, 'InvalidOptions'],
  ['over-limit endpoint snap', {...points, snapM: '900'}, 400, 'InvalidQuery'],
  ['same endpoint', {...points, toLat: points.fromLat, toLon: points.fromLon}, 422, 'CoincidentEndpoints'],
]) {
  const {r, data} = await get(endpoint(query));
  assert.equal(r.status, status, label);
  assert.equal(data.code, code, label);
  log.push({case: label, status});
}

for (const [profile, routeProfile] of [['driving','AUTO_FAST'], ['foot','TOPO_TREK']]) {
  let {r, data} = await get(endpoint({...points, profile, snapM: '100'}));
  if (r.status === 429) { await sleep(2200); ({r, data} = await get(endpoint({...points, profile, snapM: '100'}))); }
  if (!r.ok && r.status === 503 && profile === 'foot' && process.env.WATCHNAV_REQUIRE_FOOT !== '1') {
    assert.equal(data.code, 'ProviderUnavailable');
    log.push({case: profile, reason: 'Public foot provider unavailable for this run; tested honest error path', status: r.status});
    continue;
  }
  assert.equal(r.status, 200, `${profile}: ${JSON.stringify(data).slice(0, 140)}`);
  assert.equal(r.headers.get('X-Route-Snap-Radius'), '100;100');
  assert.ok(r.headers.get('X-Route-Provider'));
  assert.ok(Number.isFinite(Date.parse(r.headers.get('X-Route-Fetched-At'))));
  const route = parseOsrmRoadRoute(data, {lat: +points.fromLat, lon: +points.fromLon}, {lat: +points.toLat, lon: +points.toLon, label: 'Golden road access'}, routeProfile);
  assert.ok(route.pointCount > 5 && route.totalDistanceKm > 0 && route.maneuvers.length >= 2);
  assert.ok(route.maneuvers.every(x => x.laneEvidence !== 'OSM_WAY'), 'provider geometry may not imply surveyed lanes');
  log.push({case: profile, status: r.status, provider: r.headers.get('X-Route-Provider'), km: route.totalDistanceKm, vertices: route.pointCount});
}
await fs.mkdir('test-results', {recursive: true});
await fs.writeFile('test-results/workspace-route-api.json', JSON.stringify({passed: true, checkedAt: new Date().toISOString(), cases: log}, null, 2) + '\n');
console.log(log);
