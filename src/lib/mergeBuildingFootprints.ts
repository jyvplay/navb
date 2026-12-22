import type { Box, FootprintRow } from './residentialFootprints';

/**
 * Merge actual OSM and FEMA/ORNL footprints. No geometry or height is invented.
 * A FEMA height is transferred ONLY to a uniquely, closely matching OSM outline
 * with no OSM height/levels/estimate or building:part. Ambiguous overlaps are
 * left untouched. Unmatched FEMA outlines are retained; overlapping outlines
 * are suppressed to avoid z-fighting. All input tuples remain untouched.
 */
export function mergeBuildingFootprints(osm: FootprintRow[], fema: FootprintRow[]) {
  const grid = 0.0005;
  const extent = (row: FootprintRow): Box => {
    let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
    for (let i = 0; i + 1 < row[2].length; i += 2) {
      const lat = row[2][i] / 1e7, lon = row[2][i + 1] / 1e7;
      w = Math.min(w, lon); e = Math.max(e, lon); s = Math.min(s, lat); n = Math.max(n, lat);
    }
    return [w, s, e, n];
  };
  const buckets = new Map<string, number[]>();
  const boxes = osm.map(extent);
  const eachBucket = (b: Box, cb: (key: string) => void) => {
    for (let x = Math.floor(b[0] / grid); x <= Math.floor(b[2] / grid); x++)
      for (let y = Math.floor(b[1] / grid); y <= Math.floor(b[3] / grid); y++) cb(`${x},${y}`);
  };
  boxes.forEach((b, i) => eachBucket(b, k => {
    const list = buckets.get(k); if (list) list.push(i); else buckets.set(k, [i]);
  }));
  const output = osm.slice();
  let added = 0, enriched = 0;
  const enrichedIds = new Set<number>();
  for (const f of fema) {
    const b = extent(f);
    const dx = (b[2] - b[0]) * .15, dy = (b[3] - b[1]) * .15;
    const ids = new Set<number>();
    eachBucket(b, k => { for (const i of buckets.get(k) ?? []) ids.add(i); });
    let overlaps = false;
    const candidates: Array<{ i: number; score: number }> = [];
    for (const i of ids) {
      const a = boxes[i];
      if (!(a[0] < b[2] - dx && a[2] > b[0] + dx && a[1] < b[3] - dy && a[3] > b[1] + dy)) continue;
      overlaps = true;
      const intersection = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
        Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
      const areaA = (a[2] - a[0]) * (a[3] - a[1]), areaB = (b[2] - b[0]) * (b[3] - b[1]);
      const union = areaA + areaB - intersection;
      const score = union > 0 ? intersection / union : 0;
      if (score >= .80 && areaA / areaB >= .70 && areaA / areaB <= 1.40) candidates.push({ i, score });
    }
    if (!overlaps) { output.push(f); added++; continue; }
    candidates.sort((a, b) => b.score - a.score);
    const best = candidates[0], next = candidates[1];
    const h = Number(f[1].height);
    if (!best || (next && best.score - next.score < .15) || !Number.isFinite(h) || h <= 0 || h > 600) continue;
    const original = output[best.i], tags = original[1];
    if (enrichedIds.has(best.i) || tags['building:part'] || tags.height || tags['building:levels'] || tags.est_height || tags.min_height) continue;
    output[best.i] = [original[0], { ...tags, height: f[1].height, 'height:source': 'FEMA_ORNL' }, original[2]];
    enrichedIds.add(best.i); enriched++;
  }
  return { rows: output, added, enriched };
}
