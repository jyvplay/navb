import type { SignedRoadGraph } from './geofabrikGraph';

/** Conservative shape-inclusive bounds for exact endpoint search, not simplified geometry.
 * Immutable decoded graphs own their index weakly: unloading the graph also releases it.
 * At most 4096 records × 4 float64s = 128 KiB per indexed graph. Tiny packs need no index.
 * Bounds are stored in float64 to avoid moving a search boundary inwards by rounding.
 */
export type EdgeBlockIndex = { stride: number; bounds: Float64Array };
const indexes = new WeakMap<SignedRoadGraph, EdgeBlockIndex>();
export function edgeSearchBlocks(g: SignedRoadGraph): EdgeBlockIndex | null {
  if (g.edges < 512) return null;
  const previous = indexes.get(g);
  if (previous) return previous;
  const stride = Math.max(128, Math.ceil(g.edges / 4096));
  const bounds = new Float64Array(Math.ceil(g.edges / stride) * 4);
  for (let first = 0; first < g.edges; first += stride) {
    let south = Infinity, west = Infinity, north = -Infinity, east = -Infinity;
    const stop = Math.min(g.edges, first + stride);
    for (let e = first; e < stop; e++) {
      const a = g.from[e], b = g.to[e];
      south = Math.min(south, g.lat[a], g.lat[b]); north = Math.max(north, g.lat[a], g.lat[b]);
      west = Math.min(west, g.lon[a], g.lon[b]); east = Math.max(east, g.lon[a], g.lon[b]);
      if (!g.shapeStart || !g.shapeLatDelta || !g.shapeLonDelta) continue;
      let la = Math.round(g.lat[a] * 1e7), lo = Math.round(g.lon[a] * 1e7);
      for (let j = g.shapeStart[e]; j < g.shapeStart[e+1]; j++) {
        la += g.shapeLatDelta[j]; lo += g.shapeLonDelta[j];
        south = Math.min(south, la / 1e7); north = Math.max(north, la / 1e7);
        west = Math.min(west, lo / 1e7); east = Math.max(east, lo / 1e7);
      }
    }
    const i = (first / stride) * 4;
    bounds[i] = south; bounds[i+1] = west; bounds[i+2] = north; bounds[i+3] = east;
  }
  const index = { stride, bounds }; indexes.set(g, index); return index;
}
