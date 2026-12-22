/** Rebuild the spatial prefilter whenever corridorGeometries.generated.ts changes. */
import { readFileSync, writeFileSync } from 'node:fs';

const input = readFileSync('src/reference/data/geo/corridorGeometries.generated.ts', 'utf8');
const match = input.match(/CORRIDOR_GEOMETRIES[^=]*=\s*(\{[\s\S]*\});?\s*$/);
if (!match) throw new Error('Generated corridor geometry was not found.');
const geometries = JSON.parse(match[1]);
const bounds = {};

for (const [id, [startLat, startLon, , , , b64]] of Object.entries(geometries)) {
  const bytes = Buffer.from(b64, 'base64');
  if (bytes.byteLength % 4) throw new Error(`Corrupt coordinate pairs in corridor ${id}`);
  let lat = Math.round(startLat * 10000);
  let lon = Math.round(startLon * 10000);
  let minLat = lat, maxLat = lat, minLon = lon, maxLon = lon;
  for (let i = 0; i < bytes.length; i += 4) {
    lat += bytes.readInt16LE(i);
    lon += bytes.readInt16LE(i + 2);
    minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat);
    minLon = Math.min(minLon, lon); maxLon = Math.max(maxLon, lon);
  }
  bounds[id] = [minLat / 10000, minLon / 10000, maxLat / 10000, maxLon / 10000];
}

writeFileSync('src/reference/data/geo/corridorBounds.generated.ts',
  `/* eslint-disable */\n// Generated from real decoded corridor geometry; run node scripts/build-corridor-bounds.mjs after geometry changes.\n` +
  `export const CORRIDOR_BOUNDS: Record<number, [number, number, number, number]> = ${JSON.stringify(bounds)};\n`
);
console.log(`Indexed ${Object.keys(bounds).length} corridor bounding boxes.`);