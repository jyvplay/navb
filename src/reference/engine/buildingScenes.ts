import { SCENE_PACKS, type ScenePackIndex } from '../data/geo/scenePacks.generated';
import residentialScenes from '../data/geo/residentialScenes.generated.json';
import type { BuildingFootprint } from './buildingGeometry';
import type { RoadBBox } from './roadNetwork';
import { readPackedAsset, roadPackIntersects } from './bundledRoadPacks';
import { sceneCacheByteCap } from './memoryGovernor';
const cache = new Map<string, { data: BuildingFootprint[]; bytes: number }>();
const unavailableUntil = new Map<string, number>();
// The original catalog is retained even where its referenced binary is missing.
// Additional packs contain real OSM footprints extracted from verified state PBFs.
const allScenePacks: ScenePackIndex[] = [...SCENE_PACKS, ...(residentialScenes as unknown as ScenePackIndex[])];
let availableScenePaths: Promise<Set<string> | null> | null = null;
/** An historical catalogue is not an installed file. An external mirror should
 * publish its paths in residentialFiles; explicit saved files remain usable too. */
function scenePaths(): Promise<Set<string> | null> {
  if (!availableScenePaths) availableScenePaths = fetch('/scenes/index.json')
    .then(r => { if (!r.ok) throw new Error('Scene index unavailable'); return r.json(); })
    .then((index: {files?: string[]; residentialFiles?: string[]}) => new Set([...(index.files ?? []), ...(index.residentialFiles ?? [])]))
    .catch(() => { availableScenePaths = null; return null; });
  return availableScenePaths;
}

export function getBuildingSceneCacheBytes(): number {
  let bytes = 0;
  for (const item of cache.values()) bytes += item.bytes;
  return bytes;
}

/** True only when a verified building scene in RAM covers (lat, lon) with footprints. */
export function hasLoadedSceneBuildingsAt(lat: number, lon: number): boolean {
  for (const pack of allScenePacks) {
    const [w, s, e, n] = pack.bbox;
    if (lon < w || lon > e || lat < s || lat > n) continue;
    const hit = cache.get(pack.asset.sha256);
    if (hit && hit.data.length > 0) return true;
  }
  return false;
}

export async function loadBuildingScene(box: RoadBBox, lowRam: boolean, signal?: AbortSignal): Promise<BuildingFootprint[]> {
  const output = new Map<number, BuildingFootprint>();
  let selected = 0;
  const limit = sceneCacheByteCap(lowRam);
  const available = await scenePaths();
  const pinned = typeof caches !== 'undefined' ? await caches.open('watchnav-explicit-maps-v1').catch(() => null) : null;
  const candidates = allScenePacks.filter(p=>roadPackIntersects(p.bbox, box)).sort((a,b)=>{
    const score=(x:typeof a)=>Math.hypot((x.bbox[0]+x.bbox[2]-box[0]-box[2])*0.8,x.bbox[1]+x.bbox[3]-box[1]-box[3]);
    return score(a)-score(b);
  });
  for (const pack of candidates) {
    signal?.throwIfAborted();
    // Avoid repeated radio/network requests for historical catalogue entries with
    // no hosted payload. Still allow a previously saved file and declared mirrors.
    if (available && !available.has(pack.asset.path) && !(await pinned?.match(pack.asset.path))) continue;
    if (!available && !SCENE_PACKS.some(p => p.asset.path === pack.asset.path) && !(await pinned?.match(pack.asset.path))) continue;
    if (selected + pack.asset.rawBytes > limit) continue;
    let item = cache.get(pack.asset.sha256);
    if (!item) {
      if ((unavailableUntil.get(pack.asset.path) ?? 0) > Date.now()) continue;
      try {
        const doc = await readPackedAsset(pack.asset.path, pack.asset.bytes, pack.asset.rawBytes, signal, pack.asset.sha256) as { version: number; buildings: BuildingFootprint[] };
        if (doc.version !== 1 || !Array.isArray(doc.buildings) || doc.buildings.length !== pack.buildings) throw new Error('Scene contents do not match their index.');
        item = { data: doc.buildings, bytes: pack.asset.rawBytes };
        cache.set(pack.asset.sha256, item);
        unavailableUntil.delete(pack.asset.path);
      } catch {
        signal?.throwIfAborted();
        unavailableUntil.set(pack.asset.path, Date.now() + 60_000);
        continue; // One absent legacy pack must not suppress other installed houses.
      }
    } else { cache.delete(pack.asset.sha256); cache.set(pack.asset.sha256,item); }
    selected += pack.asset.rawBytes;
    for (const b of item.data) if (roadPackIntersects(b.bbox,box)) output.set(b.id,b);
    let bytes = [...cache.values()].reduce((n,c)=>n+c.bytes,0);
    while (bytes > limit && cache.size > 1) { const key=cache.keys().next().value!; bytes-=cache.get(key)!.bytes; cache.delete(key); }
  }
  return [...output.values()];
}
