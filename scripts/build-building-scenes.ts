import { existsSync } from 'node:fs';
import { readFile, writeFile, mkdir, unlink } from 'node:fs/promises';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { osmBuildingDimensions, type BuildingFootprint } from '../src/reference/engine/buildingGeometry';
import type { OsmElement, RoadBBox } from '../src/reference/engine/roadNetwork';
import { SCENE_PACKS as EXISTING_SCENES, type ScenePackIndex } from '../src/reference/data/geo/scenePacks.generated';

const regions: { id: string; bbox: RoadBBox }[] = [
  { id: 'cary-nc540', bbox: [-78.918, 35.804, -78.882, 35.826] },
  { id: 'cary-east', bbox: [-78.891, 35.818, -78.863, 35.840] },
  { id: 'morrisville-davis', bbox: [-78.871, 35.826, -78.847, 35.843] },
  { id: 'golden-west', bbox: [-105.2395, 39.742, -105.213, 39.757] },
  { id: 'golden-east', bbox: [-105.215, 39.742, -105.19, 39.757] },
  { id: 'moab', bbox: [-109.56, 38.56, -109.52, 38.60] },
  { id: 'nyc', bbox: [-74.006, 40.721, -73.993, 40.731] },
  { id: 'denver', bbox: [-104.998, 39.742, -104.985, 39.753] },
  { id: 'sf', bbox: [-122.410, 37.784, -122.397, 37.794] },
  { id: 'orlando-rollins', bbox: [-81.360, 28.587, -81.340, 28.603] },
  { id: 'charlotte', bbox: [-80.850, 35.220, -80.835, 35.232] },
  { id: 'raleigh', bbox: [-78.647, 35.774, -78.631, 35.786] },
  { id: 'slc', bbox: [-111.898, 40.761, -111.882, 40.773] },
  { id: 'portland', bbox: [-122.684, 45.514, -122.670, 45.525] },
  { id: 'sandiego', bbox: [-117.168, 32.708, -117.152, 32.720] },
  { id: 'lasvegas', bbox: [-115.148, 36.164, -115.133, 36.176] },
  { id: 'minneapolis', bbox: [-93.277, 44.972, -93.261, 44.983] },
  { id: 'nashville', bbox: [-86.786, 36.156, -86.770, 36.168] },
  { id: 'ottawa', bbox: [-75.706, 45.417, -75.690, 45.428] },
  { id: 'calgary', bbox: [-114.078, 51.042, -114.060, 51.053] },
  { id: 'monterrey', bbox: [-100.320, 25.664, -100.304, 25.676] },
  { id:'greenlevel', bbox:[-78.912,35.782,-78.888,35.807] },
  { id:'apex', bbox:[-78.863,35.721,-78.842,35.739] },
  { id:'florence-sc', bbox:[-79.783,34.186,-79.750,34.211] },
  { id:'quebec', bbox:[-71.230,46.805,-71.208,46.817] },
  { id:'tijuana', bbox:[-117.054,32.527,-117.043,32.536] },
  { id:'cary-us64', bbox:[-78.908,35.758,-78.878,35.785] },
  { id:'apex-north', bbox:[-78.882,35.736,-78.854,35.762] },
  { id:'baltimore', bbox:[-76.620,39.282,-76.606,39.293] },
  { id:'pittsburgh', bbox:[-80.008,40.437,-79.993,40.446] },
  { id:'columbus', bbox:[-83.007,39.957,-82.993,39.967] },
  { id:'edmonton', bbox:[-113.505,53.537,-113.490,53.546] },
];

const sha = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');

function contains(points: number[], lat: number, lon: number) {
  let inside = false;
  for (let i = 0, j = points.length - 2; i < points.length; j = i, i += 2) {
    const ay = points[i], ax = points[i + 1], by = points[j], bx = points[j + 1];
    if ((ay > lat) !== (by > lat) && lon < ((bx - ax) * (lat - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

async function readExistingScene(asset: ScenePackIndex['asset']): Promise<BuildingFootprint[]> {
  const buf = await readFile(`public${asset.path}`);
  if (buf.length !== asset.bytes || sha(buf) !== asset.sha256) throw new Error(`Scene hash mismatch: ${asset.path}`);
  const doc = JSON.parse(inflateRawSync(buf, { maxOutputLength: asset.rawBytes }).toString('utf8')) as { version: number; buildings: BuildingFootprint[] };
  return doc.buildings;
}

async function main() {
  const input = process.argv.find(a => a.startsWith('--input='))?.slice(8);
  const preserveExisting = process.argv.includes('--preserve-existing');
  if (!input) throw new Error('Provide --input=directory containing bounded OSM JSON extracts.');
  const existingById = new Map(EXISTING_SCENES.map(s => [s.id, s]));
  const index: ScenePackIndex[] = [];
  const distinct = new Map<number, BuildingFootprint>();
  await mkdir('public/scenes', { recursive: true });

  for (const { id, bbox } of regions) {
    const filePath = `${input}/watchnav-${id}.osm.json`;
    let buildings: BuildingFootprint[];
    let asset: ScenePackIndex['asset'];
    const sourceUrl = `https://api.openstreetmap.org/api/0.6/map.json?bbox=${bbox.join(',')}`;

    if (preserveExisting && !existsSync(filePath) && existingById.has(id)) {
      const prev = existingById.get(id)!;
      buildings = await readExistingScene(prev.asset);
      asset = prev.asset;
    } else {
      if (!existsSync(filePath)) continue;
      const doc = JSON.parse(await readFile(filePath, 'utf8')) as { elements: OsmElement[]; remark?: string };
      if (doc.remark || !Array.isArray(doc.elements)) throw new Error(`Incomplete extract ${id}`);
      const nodes = new Map(
        doc.elements
          .filter(e => e.type === 'node' && Number.isFinite(e.lat) && Number.isFinite(e.lon))
          .map(e => [e.id, [e.lat!, e.lon!] as const])
      );
      const candidates: BuildingFootprint[] = [];
      const relationMembers = new Set(
        doc.elements
          .filter(e => e.type === 'relation' && e.tags?.type === 'multipolygon')
          .flatMap(e => e.members?.map(m => m.ref) ?? [])
      );
      for (const w of doc.elements) {
        const t = w.tags, n = w.nodes;
        if (w.type !== 'way' || (!t?.building && !t?.['building:part']) || t.building === 'no' || t['building:part'] === 'no' || !n || n.length < 4 || n[0] !== n.at(-1)) continue;
        if (relationMembers.has(w.id) || n.some(nid => !nodes.has(nid))) continue;
        const points = n.flatMap(nid => [...nodes.get(nid)!]);
        const lats = points.filter((_, i) => i % 2 === 0);
        const lons = points.filter((_, i) => i % 2 === 1);
        const bb: RoadBBox = [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
        if (bb[0] > bbox[2] || bb[2] < bbox[0] || bb[1] > bbox[3] || bb[3] < bbox[1]) continue;
        candidates.push({ id: w.id, points, bbox: bb, isPart: !!t['building:part'], ...osmBuildingDimensions(t) });
      }
      const parts = candidates.filter(b => b.isPart);
      buildings = candidates.filter(
        b => b.isPart || !parts.some(part => part.bbox[0] >= b.bbox[0] && part.bbox[2] <= b.bbox[2] && part.bbox[1] >= b.bbox[1] && part.bbox[3] <= b.bbox[3] && contains(b.points, part.points[0], part.points[1]))
      );
      const raw = Buffer.from(JSON.stringify({ version: 1, buildings }));
      if (raw.length > 2.6 * 1024 * 1024) {
        console.warn(`skip scene ${id}: ${raw.length} bytes exceeds scene pack limit`);
        continue;
      }
      const packed = deflateRawSync(raw, { level: 9 });
      if (!inflateRawSync(packed).equals(raw)) throw new Error(`Scene roundtrip failed: ${id}`);
      const sha256 = sha(packed);
      const path = `/scenes/${id}.${sha256.slice(0, 12)}.bin`;
      await writeFile(`public${path}`, packed);
      asset = { path, bytes: packed.length, rawBytes: raw.length, sha256 };
    }

    buildings.forEach(b => distinct.set(b.id, b));
    index.push({
      id,
      bbox,
      buildings: buildings.length,
      recordedHeights: buildings.filter(b => b.heightSource === 'height' || b.heightSource === 'levels').length,
      sourceUrl,
      asset,
    });
  }

  const totals = {
    packs: index.length,
    uniqueBuildings: distinct.size,
    recordedHeights: [...distinct.values()].filter(b => b.heightSource === 'height' || b.heightSource === 'levels').length,
    bytes: index.reduce((n, p) => n + p.asset.bytes, 0),
  };
  const file = 'src/reference/data/geo/scenePacks.generated.ts';
  const header = (await readFile(file, 'utf8')).split('export const SCENE_PACKS:')[0];
  await writeFile(file, `${header}export const SCENE_PACKS: ScenePackIndex[] = ${JSON.stringify(index, null, 2)};\nexport const SCENE_TOTALS = ${JSON.stringify(totals)};\n`);
  const files = index.map(p => p.asset.path);
  // Keep any Geofabrik residential scenes already listed in residentialScenes.generated.json.
  let resFiles: string[] = [];
  try {
    const res = JSON.parse(await readFile('src/reference/data/geo/residentialScenes.generated.json', 'utf8')) as Array<{ asset?: { path?: string } }>;
    resFiles = res.map(r => r.asset?.path).filter((p): p is string => typeof p === 'string' && existsSync(`public${p}`));
  } catch { /* optional */ }
  await writeFile('public/scenes/index.json', JSON.stringify({ version: 1, files, residentialFiles: resFiles }, null, 2) + '\n');
  // These jobs share a host directory, not an inventory. Never prune Geofabrik residential scenes.
  for (const old of EXISTING_SCENES) {
    if (!files.includes(old.asset.path) && /^\/scenes\/[a-z0-9.-]+\.(?:deflate|bin)$/.test(old.asset.path)) {
      await unlink(`public${old.asset.path}`).catch(() => undefined);
    }
  }
  console.log(totals);
}
main().catch(e => { console.error(e); process.exitCode = 1; });
