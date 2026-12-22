#!/usr/bin/env -S node --import tsx
import assert from 'node:assert/strict';
import { haversineM, routeJoinedSignedNetworks } from '../src/reference/engine/geofabrikGraph.ts';

const origin = { lat: 39, lon: -105.02 };
const seam = { lat: 39, lon: -105.01 };
const target = { lat: 39.01, lon: -105.01 };
const detour = { lat: 39.008, lon: -105.001 };
function network(region, nodes, edges, restriction) {
  const lat = Float64Array.from(nodes.map(n => n.lat)), lon = Float64Array.from(nodes.map(n => n.lon));
  const from = Uint32Array.from(edges.map(e => e[0])), to = Uint32Array.from(edges.map(e => e[1]));
  const adjStart = new Uint32Array(nodes.length + 1), steps = [];
  for (let i = 0; i < nodes.length; i++) { steps.push(...edges.flatMap((e, k) => e[0] === i ? [k * 2] : [])); adjStart[i + 1] = steps.length; }
  const g = { region, version: 5, nodes: nodes.length, edges: edges.length, shapePoints: 0,
    bbox: [Math.min(...lat), Math.min(...lon), Math.max(...lat), Math.max(...lon)], lat, lon, from, to,
    distM: Float64Array.from(edges.map(([a,b]) => haversineM(lat[a], lon[a], lat[b], lon[b]))),
    wayId: Float64Array.from(edges.map(e => e[2])), speedKph: new Uint8Array(edges.length).fill(40),
    flags: new Uint8Array(edges.length).fill(1), cls: new Uint8Array(edges.length), nameIdx: new Uint32Array(edges.length), refIdx: new Uint32Array(edges.length),
    strings: [''], classes: ['residential'], adjStart, adjArc: Uint32Array.from(steps) };
  if (restriction) g.restrictions = { count: 1, from: Uint32Array.of(0), to: Uint32Array.of(1), via: Uint32Array.of(1), kind: Uint8Array.of(0), byFromEdge: new Map([[0,[0]]]) };
  return g;
}
const a = network('a', [origin, seam, target], [[0,1,10],[1,2,20]], true);
const b = network('b', [origin, seam, target, detour], [[0,1,10],[1,2,20],[1,3,31],[3,2,32]]);
const solved = await routeJoinedSignedNetworks([a,b], origin, target);
assert.deepEqual(solved?.wayIds, [10,31,32], 'prohibited turn from shard A must also be rejected in shard B');
assert.deepEqual(solved?.points, [origin,seam,detour,target], 'handoff must not introduce synthetic links');
const startMid = { lat: 39, lon: -105.015 };
const finishMid = { lat: (detour.lat + target.lat) / 2, lon: (detour.lon + target.lon) / 2 };
const partial = await routeJoinedSignedNetworks([a,b], startMid, finishMid, undefined, 20);
assert.deepEqual(partial?.wayIds, [10,31,32], 'partial arrival and departure keep the legal turn');
assert(haversineM(startMid.lat, startMid.lon, partial.points[0].lat, partial.points[0].lon) < 0.1);
assert(haversineM(finishMid.lat, finishMid.lon, partial.points.at(-1).lat, partial.points.at(-1).lon) < 0.1);
assert(partial.distanceKm < solved.distanceKm && partial.durationMin < solved.durationMin);
assert.deepEqual(partial.points.slice(1,-1), [seam,detour]);
assert.equal(await routeJoinedSignedNetworks([a,b], startMid, {lat:40,lon:-105}, undefined, 20), null);
const c = network('c', [{ lat: 39.001, lon: origin.lon }, seam, target, detour], [[0,1,10],[1,3,31],[3,2,32]]);
assert.equal(await routeJoinedSignedNetworks([a,c], origin, target), null, 'coincident points and equal way ID are insufficient without a matched approach');
console.log('PASS directed handoff: region A restriction holds in B, no artificial links, mismatched approach rejected');
