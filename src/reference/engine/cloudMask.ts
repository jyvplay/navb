/**
 * Cloud detection and in-painting for aerial imagery tiles.
 *
 * Satellite mosaics (and some NAIP seasons) contain cloud and cloud-shadow patches: bright, nearly colourless
 * blobs with soft edges. On the 3D ground they read as snow or as a hole in the world. This module finds such
 * patches when a tile is decoded and replaces them with the surrounding ground so roads and foliage continue
 * through the gap.
 *
 * Rules (all deliberately conservative — never repaint real ground):
 *  • A pixel is a cloud candidate only if it is bright AND nearly grey (clouds have no hue; snow, sand, concrete
 *    and salt flats are handled by the next rules).
 *  • Patches are accepted only when they are large (≥ 4% of the tile) and blob/bank-shaped, with either a bright
 *    core or a smooth high-luminance haze sheet. Thin bright lines (roads, buildings) and tiny speckles are left alone.
 *  • Snow exclusion by terrain: if the tile centre is above the regional snow-line (`snowLineM`, see below) or
 *    bright pixels cover most of the tile (snowfield, salt flat, desert playa, polar ice), nothing is changed.
 *  • Cloud shadows are NOT touched: they are dark and ambiguous with lakes/forest.
 *  • In-painting copies real pixels: directional hits on real ground strips are precomputed once per tile, masked
 *    pixels blend the best-agreeing opposite ends (so roads continue), and the interior is lightly smoothed. No
 *    pixel is invented from a palette or a model; everything comes from the same tile. If no real ground remains
 *    in the tile, nothing is painted.
 *
 * The result is a *display* repair. The original bytes are still what is cached and credited, and the amount of
 * repaired area is reported to the attribution line ("clouds in-painted · n%") so the user knows the ground
 * under that patch is reconstructed, not observed.
 */

export interface CloudMaskResult {
  /** 0..1 fraction of the tile repainted. 0 = untouched. */
  repaintedFraction: number;
  /** Why nothing was done (for diagnostics/tests). */
  skipped?: 'NO_CANDIDATES' | 'SNOW_ZONE' | 'TOO_SMALL' | 'TOO_LARGE' | 'NOT_COMPACT' | 'UNSUPPORTED';
}

/** Approximate lowest elevation (m) at which persistent/seasonal snow is plausible at this latitude. Conservative:
 *  below it, bright grey blobs are treated as cloud; above it, they are left alone (could be snow). */
export function snowLineM(lat: number): number {
  const a = Math.abs(lat);
  if (a >= 62) return 150;
  if (a >= 55) return 600;
  if (a >= 48) return 1300;
  if (a >= 42) return 1900;
  if (a >= 36) return 2500;
  if (a >= 30) return 3100;
  return 3800;
}

const BRIGHT = 172;        // min luminance for a candidate
const GREY_SPAN = 38;      // max (max-min channel) spread: clouds are nearly colourless
const MIN_PATCH_FRAC = 0.04, MAX_BRIGHT_FRAC = 0.94, MIN_PATCH_PIXELS = 140;

/** Pure-data classifier so Node tests can run it: returns the cloud mask (1 = cloud) and candidate fraction. */
export function classifyClouds(rgba: Uint8ClampedArray, w: number, h: number): { mask: Uint8Array; brightFrac: number; patches: number; maskFrac: number; compactOk: boolean } {
  const n = w * h, cand = new Uint8Array(n), haze = new Uint8Array(n), tex = new Uint8Array(n), lumOf = new Float32Array(n);
  let bright = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, o = i * 4;
    const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), spread = mx - mn;
    const lum = (r * 299 + g * 587 + b * 114) / 1000;
    lumOf[i] = lum;
    if (lum >= BRIGHT && spread <= GREY_SPAN && b >= r - 12) { cand[i] = 1; bright++; }
    // Translucent haze/fringe: pale and desaturated, but not necessarily above the core-cloud threshold.
    // Local texture over a 4 px baseline is only computed for plausible haze pixels (cloud interiors are smooth;
    // fields, roofs and roads are not), which keeps clear tiles cheap to inspect.
    const saturatedGround = g > r + 28 && g > b + 28;
    let texture = 255;
    if (!saturatedGround && lum >= 132 && spread <= 62 && spread <= 0.32 * Math.max(1, mx) && b >= r - 24) {
      let tSum = 0, tCnt = 0;
      for (const [dx, dy] of [[4, 0], [-4, 0], [0, 4], [0, -4]] as const) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const j = (yy * w + xx) * 4;
        tSum += Math.abs(r - rgba[j]) + Math.abs(g - rgba[j + 1]) + Math.abs(b - rgba[j + 2]);
        tCnt += 3;
      }
      texture = tCnt ? tSum / tCnt : 0;
      tex[i] = Math.min(255, Math.round(texture));
      if (texture <= 24) haze[i] = 1;
    }
    if (!haze[i]) tex[i] = 255;
  }
  const brightFrac = bright / n;
  const union = new Uint8Array(n);
  for (let i = 0; i < n; i++) union[i] = cand[i] || haze[i] ? 1 : 0;
  // Morphological open (erode 1 px then dilate 1 px) removes 1–2 px lines (road paint, roofs' edges).
  const er = new Uint8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (union[i] && (x === 0 || union[i - 1]) && (x === w - 1 || union[i + 1]) && (y === 0 || union[i - w]) && (y === h - 1 || union[i + w])) er[i] = 1;
  }
  const op = new Uint8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (er[i] || (x > 0 && er[i - 1]) || (x < w - 1 && er[i + 1]) || (y > 0 && er[i - w]) || (y < h - 1 && er[i + w])) op[i] = 1;
  }
  // Connected components (4-neighbour); keep only large, compact blobs.
  const label = new Int32Array(n).fill(-1), stack: number[] = [], mask = new Uint8Array(n);
  let patches = 0, kept = 0, compactOk = true;
  for (let s = 0; s < n; s++) {
    if (!op[s] || label[s] >= 0) continue;
    let size = 0, minx = w, maxx = 0, miny = h, maxy = 0, border = 0, coreCount = 0, lumSum = 0, texSum = 0;
    const pixels: number[] = [];
    stack.push(s); label[s] = patches;
    while (stack.length) {
      const i = stack.pop()!; size++; pixels.push(i); coreCount += cand[i]; lumSum += lumOf[i]; texSum += tex[i];
      const x = i % w, y = (i / w) | 0;
      if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border++;
      for (const j of [i - 1, i + 1, i - w, i + w]) {
        if (j < 0 || j >= n || !op[j] || label[j] >= 0) continue;
        if ((j === i - 1 && x === 0) || (j === i + 1 && x === w - 1)) continue;
        label[j] = patches; stack.push(j);
      }
    }
    patches++;
    const bw = maxx - minx + 1, bh = maxy - miny + 1, bbox = bw * bh;
    const fill = size / bbox;
    const aspect = Math.max(bw, bh) / Math.max(1, Math.min(bw, bh));
    // Accept compact blobs and wide cloud banks when they contain a real bright core, or a large smooth
    // high-luminance haze sheet with no core. A lone thin strip (aspect high, narrow) stays untouched.
    const meanLum = lumSum / Math.max(1, size), meanTex = texSum / Math.max(1, size);
    const hasCore = coreCount >= Math.max(80, size * 0.18);
    const hazeOnly = coreCount === 0 && meanLum >= 185 && meanTex <= 14 && fill >= 0.4 && aspect <= 4;
    const isCloudPatch = size >= Math.max(MIN_PATCH_PIXELS, MIN_PATCH_FRAC * n) && (hasCore || hazeOnly) &&
      ((fill >= 0.22 && aspect <= 7.5) || (size >= 3500 && Math.min(bw, bh) >= 24 && fill >= 0.28 && aspect <= 10));
    if (isCloudPatch) {
      kept++;
      for (const idx of pixels) mask[idx] = 1;
    } else if (size >= MIN_PATCH_FRAC * n) compactOk = false;
  }
  let maskPx = 0;
  for (let i = 0; i < n; i++) maskPx += mask[i];
  // Grow the accepted mask by 3 px so the soft cloud/haze fringe is covered too.
  for (let pass = 0; pass < 3 && maskPx; pass++) {
    const grown = mask.slice();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i] && ((x > 0 && mask[i - 1]) || (x < w - 1 && mask[i + 1]) || (y > 0 && mask[i - w]) || (y < h - 1 && mask[i + w]))) grown[i] = 1;
    }
    mask.set(grown);
  }
  maskPx = 0;
  for (let i = 0; i < n; i++) maskPx += mask[i];
  return { mask, brightFrac, patches: kept, maskFrac: maskPx / n, compactOk };
}

/**
 * Fill masked pixels from the real pixels around the patch. For each masked pixel the four axis rays (up, down,
 * left, right) are followed to the first unmasked pixel; the fill is the distance-weighted blend of the two
 * opposite ray hits on the axis whose two hits agree best in colour, with the other axis added at a lower weight.
 * That continues linear features: a road that enters the patch at the top and leaves at the bottom is matched by
 * its own ends (grey ↔ grey) instead of being painted over by the field beside it. A light 3×3 pass then removes
 * stair-steps inside the patch. Every colour comes from this tile; nothing is synthesised. In place.
 */
export function inpaintMasked(rgba: Uint8ClampedArray, w: number, h: number, mask: Uint8Array): void {
  const n = w * h;
  const out = new Uint8ClampedArray(rgba);
  const px = (i: number, c: number) => rgba[i * 4 + c];
  type Hit = { sx: number; sy: number; mean: [number, number, number]; contrast: number };
  const meanDiff = (a: [number, number, number], b: [number, number, number]) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);

  // Average real ground in this tile: the last-resort colour for a masked pixel that sees ground in no direction.
  let gR = 0, gG = 0, gB = 0, gCount = 0, maskPx = 0;
  for (let idx = 0; idx < n; idx++) {
    if (mask[idx]) maskPx++;
    else { gR += rgba[idx * 4]; gG += rgba[idx * 4 + 1]; gB += rgba[idx * 4 + 2]; gCount++; }
  }
  if (!maskPx || !gCount) return; // no real ground in the tile: never invent a palette colour
  const avgGround: [number, number, number] = [gR / gCount, gG / gCount, gB / gCount];

  // Precompute, for each of the 8 directions, the first unmasked strip reached from every masked pixel.
  // A boundary strip is sampled once (mean of the next 6 real pixels + contrast vs ±6 px sides, which is
  // what makes a road end recognizable) and shared by every masked pixel that reaches it, so a tile costs
  // O(n) instead of re-walking rays from every cloud pixel.
  const DIRS: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]];
  const hits: Hit[] = [];
  const hitAt = new Int32Array(8 * n).fill(-1);
  const boundaryHit = (x: number, y: number, dx: number, dy: number): Hit | null => {
    let r = 0, g = 0, b = 0, cnt = 0, sr = 0, sg = 0, sb = 0, scnt = 0;
    const ox = -dy, oy = dx;
    for (let m = 0; m < 6; m++) {
      const sx = x + dx * m, sy = y + dy * m;
      if (sx < 0 || sy < 0 || sx >= w || sy >= h) break;
      const q = sy * w + sx;
      if (mask[q]) break;
      r += px(q, 0); g += px(q, 1); b += px(q, 2); cnt++;
      for (const side of [-6, 6]) {
        const tx = sx + ox * side, ty = sy + oy * side;
        if (tx < 0 || ty < 0 || tx >= w || ty >= h) continue;
        const t = ty * w + tx;
        if (mask[t]) continue;
        sr += px(t, 0); sg += px(t, 1); sb += px(t, 2); scnt++;
      }
    }
    if (!cnt) return null;
    const mean: [number, number, number] = [r / cnt, g / cnt, b / cnt];
    const contrast = scnt ? Math.abs(mean[0] - sr / scnt) + Math.abs(mean[1] - sg / scnt) + Math.abs(mean[2] - sb / scnt) : 0;
    return { sx: x, sy: y, mean, contrast };
  };
  for (let d = 0; d < 8; d++) {
    const [dx, dy] = DIRS[d];
    for (let sy = 0; sy < h; sy++) for (let sx = 0; sx < w; sx++) {
      const px0 = sx - dx, py0 = sy - dy;
      if (px0 >= 0 && py0 >= 0 && px0 < w && py0 < h) continue; // not a line start
      let runStart = -1, runLen = 0;
      for (let x = sx, y = sy; x >= 0 && y >= 0 && x < w && y < h; x += dx, y += dy) {
        const i = y * w + x;
        if (mask[i]) { if (runLen === 0) runStart = i; runLen++; continue; }
        if (runLen) {
          const hit = boundaryHit(x, y, dx, dy);
          if (hit) { const hi = hits.push(hit) - 1; for (let k = 0; k < runLen; k++) hitAt[d * n + runStart + k * (dy * w + dx)] = hi; }
          runLen = 0; runStart = -1;
        }
      }
    }
  }
  const hitFor = (dir: number, i: number) => { const hi = hitAt[dir * n + i]; return hi >= 0 ? hits[hi] : null; };
  const stepsTo = (hit: Hit, x: number, y: number) => Math.max(Math.abs(hit.sx - x), Math.abs(hit.sy - y));

  // Four axes (vertical, horizontal, both diagonals): the axis whose opposite real ends agree best in colour
  // wins, with a contrast bonus so a road/field edge is continued by its own ends. Distance only breaks ties.
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!mask[i]) continue;
    let best: [number, number, number, number] | null = null, second: [number, number, number, number] | null = null;
    for (let axis = 0; axis < 4; axis++) {
      const a = hitFor(axis * 2, i), b = hitFor(axis * 2 + 1, i);
      if (!a && !b) continue;
      let cand: [number, number, number, number];
      if (!a || !b) {
        const hit = (a ?? b)!;
        cand = [hit.mean[0], hit.mean[1], hit.mean[2], 0.05 / Math.max(1, stepsTo(hit, x, y))];
      } else {
        const ka = Math.max(1, stepsTo(a, x, y)), kb = Math.max(1, stepsTo(b, x, y));
        const wa = 1 / ka, wb = 1 / kb, t = wa / (wa + wb);
        const agree = 1 / (1 + meanDiff(a.mean, b.mean) / 10);
        const feature = Math.min(a.contrast, b.contrast) >= 24 && agree >= 0.5 ? 1 + Math.min(a.contrast, b.contrast) / 24 : 1;
        cand = [a.mean[0] * t + b.mean[0] * (1 - t), a.mean[1] * t + b.mean[1] * (1 - t), a.mean[2] * t + b.mean[2] * (1 - t),
          feature * agree * agree * agree * (1 + 0.02 * (wa + wb) * Math.max(w, h))];
      }
      if (!best || cand[3] > best[3]) { second = best; best = cand; } else if (!second || cand[3] > second[3]) second = cand;
    }
    if (!best) best = [avgGround[0], avgGround[1], avgGround[2], 1];
    const w0 = best[3], w1 = second ? second[3] * 0.2 : 0, tot = w0 + w1 || 1;
    const o = i * 4;
    for (let c = 0; c < 3; c++) out[o + c] = (best[c] * w0 + (second ? second[c] * w1 : 0)) / tot;
    out[o + 3] = 255;
  }
  // Soften inside the patch only (never touches observed pixels); large patches get a second pass.
  const passes = maskPx / n > 0.3 ? 2 : 1;
  for (let pass = 0; pass < passes; pass++) {
    const prev = new Uint8ClampedArray(out);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      for (let c = 0; c < 3; c++) {
        let sum = prev[i * 4 + c] * 4, cnt = 4;
        for (const j of [i - 1, i + 1, i - w, i + w]) { sum += prev[j * 4 + c]; cnt++; }
        out[i * 4 + c] = sum / cnt;
      }
    }
  }
  rgba.set(out);
}

/**
 * Detect and repair clouds in decoded tile pixels. `elevationM` is the terrain height at the tile centre (null if
 * unknown). Returns what was done; `rgba` is modified in place only when a repair is applied.
 */
export function repairCloudPixels(rgba: Uint8ClampedArray, w: number, h: number, lat: number, elevationM: number | null): CloudMaskResult {
  const { mask, brightFrac, patches, maskFrac, compactOk } = classifyClouds(rgba, w, h);
  if (brightFrac < MIN_PATCH_FRAC) return { repaintedFraction: 0, skipped: 'NO_CANDIDATES' };
  if (elevationM !== null && elevationM >= snowLineM(lat)) return { repaintedFraction: 0, skipped: 'SNOW_ZONE' };
  if (brightFrac > MAX_BRIGHT_FRAC) return { repaintedFraction: 0, skipped: 'TOO_LARGE' };
  if (!patches) return { repaintedFraction: 0, skipped: compactOk ? 'TOO_SMALL' : 'NOT_COMPACT' };
  if (maskFrac > MAX_BRIGHT_FRAC + 0.1) return { repaintedFraction: 0, skipped: 'TOO_LARGE' };
  inpaintMasked(rgba, w, h, mask);
  return { repaintedFraction: maskFrac };
}

let scratch: HTMLCanvasElement | OffscreenCanvas | null = null;
let repairedTiles = 0, repairedArea = 0, inspected = 0, lastRepairError = '';
/** Session counters for the attribution line and diagnostics. */
export function cloudRepairStats(): { inspected: number; repairedTiles: number; meanRepairedPct: number; lastError: string } {
  return { inspected, repairedTiles, meanRepairedPct: repairedTiles ? Math.round((repairedArea / repairedTiles) * 1000) / 10 : 0, lastError: lastRepairError };
}
if (typeof window !== 'undefined') (window as unknown as { __watchnavCloudStats?: typeof cloudRepairStats }).__watchnavCloudStats = cloudRepairStats;

/**
 * Browser entry: inspect a decoded 256×256 aerial tile; return a repaired canvas or null when untouched.
 * Cost: one getImageData + the pure functions above (~2–6 ms per tile on a laptop); it runs once per tile decode,
 * never per frame. Only aerial sources call it.
 */
let budgetUsedMs = 0, budgetWindowStart = 0;
export function repairCloudTile(img: CanvasImageSource & { width: number; height: number }, lat: number, elevationM: number | null, lowRam: boolean): { canvas: HTMLCanvasElement | OffscreenCanvas; repaintedFraction: number } | null {
  if (typeof document === 'undefined') return null;
  // Compact (24 MiB) profile: the classifier runs once per decoded tile, never per frame, so it is affordable
  // there too — but no more than 350 ms of repair work per second, so a burst of arrivals cannot stall the map
  // (unrepaired tiles are simply shown as received; the next decode of the same tile gets another chance).
  const now = performance.now();
  if (now - budgetWindowStart > 1000) { budgetWindowStart = now; budgetUsedMs = 0; }
  if (lowRam && budgetUsedMs > 350) return null;
  const w = 256, h = 256;
  try {
    if (!scratch) scratch = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
    const sctx = scratch.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!sctx) return null;
    sctx.clearRect(0, 0, w, h);
    sctx.drawImage(img, 0, 0, w, h);
    const data = sctx.getImageData(0, 0, w, h);
    inspected++;
    const t0 = performance.now();
    const res = repairCloudPixels(data.data, w, h, lat, elevationM);
    budgetUsedMs += performance.now() - t0;
    if (!res.repaintedFraction) return null;
    const out = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
    const octx = out.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!octx) return null;
    octx.putImageData(data, 0, 0);
    repairedTiles++; repairedArea += res.repaintedFraction;
    return { canvas: out, repaintedFraction: res.repaintedFraction };
  } catch (err) {
    lastRepairError = err instanceof Error ? err.message : String(err);
    return null; /* tainted canvas or OOM: keep the original tile */
  }
}

/* ================================================================================================================
 * Cross-source donor composite.
 *
 * In-tile in-painting can only copy ground that is still visible in the same tile. When cloud covers a third or more
 * of a tile (or the tile is skipped as "too large"/"snow"), there is little or no ground left to copy and the drape
 * stays white. The fix is evidence from a second, independent imagery source (Sentinel-2 cloudless, NAIP, …):
 *
 *   1. `cloudCover` finds every bright, colourless, smooth region — no size/shape/snow rules, because the donor
 *      decides what is really cloud;
 *   2. a candidate pixel is cloud only where the donor shows ground (donor not bright-grey, or much darker). Snow,
 *      salt flats and white roofs are bright in BOTH sources and are therefore left alone, with no elevation guess;
 *   3. the donor is colour-matched to the primary with a per-channel gain/offset fitted on pixels that are clear in
 *      both (clamped, so a season difference cannot invent a colour cast), plus a smooth block correction field
 *      diffused in from the clear boundary, so there is no visible seam;
 *   4. only validated cloud pixels are replaced, with a 2 px feathered edge. Clear ground is never touched.
 *
 * Honest limits: the donor is usually older and coarser (10 m for Sentinel-2) and shows its own season, so the
 * replaced area is real ground at lower detail and a different date, not today's view; cloud SHADOWS are not removed.
 * The attribution line reports the replaced share and the donor.
 */
export interface DonorCompositeResult {
  /** Share of the tile replaced from the donor (0..1). */
  replacedFraction: number;
  /** Share of the tile that was bright-grey candidate cover before donor validation. */
  coverFraction: number;
  /** Share filled from neighbouring recovered ground because the donor was clouded or unusable at those pixels. */
  inpaintedFraction: number;
  /** Pixels used to fit the colour match (clear in both sources). 0 = no radiometric match was possible. */
  matchPixels: number;
  gain: [number, number, number];
  offset: [number, number, number];
}

const lumOfPx = (d: Uint8ClampedArray, o: number) => (d[o] * 299 + d[o + 1] * 587 + d[o + 2] * 114) / 1000;
const brightGrey = (d: Uint8ClampedArray, o: number, lumMin: number, spreadMax: number) => {
  const r = d[o], g = d[o + 1], b = d[o + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  return mx - mn <= spreadMax && lumOfPx(d, o) >= lumMin && b >= r - 16;
};

/** Every bright, colourless, smooth region ≥ 450 px (1-px lines removed), grown 3 px to cover the soft fringe. */
export function cloudCover(rgba: Uint8ClampedArray, w: number, h: number): { mask: Uint8Array; coverFrac: number } {
  const n = w * h, cand = new Uint8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, o = i * 4;
    if (brightGrey(rgba, o, 165, 46)) { cand[i] = 1; continue; }
    const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2], mx = Math.max(r, g, b), spread = mx - Math.min(r, g, b);
    // Translucent haze: pale, desaturated and smooth (fields, roofs and roads have texture at a 4 px baseline).
    if (lumOfPx(rgba, o) >= 125 && spread <= 60 && spread <= 0.3 * mx && b >= r - 24 && !(g > r + 28 && g > b + 28)) {
      let t = 0, c = 0;
      for (const [dx, dy] of [[4, 0], [-4, 0], [0, 4], [0, -4]] as const) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const j = (yy * w + xx) * 4; t += Math.abs(r - rgba[j]) + Math.abs(g - rgba[j + 1]) + Math.abs(b - rgba[j + 2]); c += 3;
      }
      if (c && t / c <= 18) cand[i] = 1;
    }
  }
  const step = (src: Uint8Array, grow: boolean) => {
    const out = new Uint8Array(n);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const l = x > 0 ? src[i - 1] : grow ? 0 : 1, r = x < w - 1 ? src[i + 1] : grow ? 0 : 1;
      const u = y > 0 ? src[i - w] : grow ? 0 : 1, d = y < h - 1 ? src[i + w] : grow ? 0 : 1;
      out[i] = grow ? (src[i] | l | r | u | d) : (src[i] & l & r & u & d);
    }
    return out;
  };
  const opened = step(step(cand, false), true);
  const mask = new Uint8Array(n), label = new Uint8Array(n), stack: number[] = [];
  for (let s = 0; s < n; s++) {
    if (!opened[s] || label[s]) continue;
    const members: number[] = [];
    stack.push(s); label[s] = 1;
    while (stack.length) {
      const i = stack.pop()!; members.push(i);
      const x = i % w;
      if (x > 0 && opened[i - 1] && !label[i - 1]) { label[i - 1] = 1; stack.push(i - 1); }
      if (x < w - 1 && opened[i + 1] && !label[i + 1]) { label[i + 1] = 1; stack.push(i + 1); }
      if (i >= w && opened[i - w] && !label[i - w]) { label[i - w] = 1; stack.push(i - w); }
      if (i < n - w && opened[i + w] && !label[i + w]) { label[i + w] = 1; stack.push(i + w); }
    }
    // Cloud interiors are large and smooth. A bright roof, pale road or sand bar is smaller and has edges, and an
    // 8× coarser donor would "disagree" with it only because it cannot resolve it — so those never qualify.
    if (members.length < 450) continue;
    let tex = 0, texN = 0;
    for (let k = 0; k < members.length; k += 3) {
      const i = members[k], x = i % w, y = (i / w) | 0;
      if (x < 4 || y < 4 || x >= w - 4 || y >= h - 4) continue;
      const o = i * 4;
      for (const j of [i - 4, i + 4, i - 4 * w, i + 4 * w]) { const q = j * 4; tex += Math.abs(rgba[o] - rgba[q]) + Math.abs(rgba[o + 1] - rgba[q + 1]) + Math.abs(rgba[o + 2] - rgba[q + 2]); texN += 3; }
    }
    if (texN && tex / texN <= 26) for (const i of members) mask[i] = 1;
  }
  let grown = mask;
  for (let k = 0; k < 3; k++) grown = step(grown, true);
  let count = 0;
  for (let i = 0; i < n; i++) count += grown[i];
  return { mask: grown, coverFrac: count / n };
}

/** Cheap pre-check used before any donor is requested: is there enough cover to be worth a second source? */
export function cloudCoverFraction(rgba: Uint8ClampedArray, w: number, h: number): number { return cloudCover(rgba, w, h).coverFrac; }

/**
 * Replace donor-confirmed cloud pixels of `rgba` (in place) with colour-matched donor pixels. `donor` must be the same
 * w×h window of the same ground. Returns what was done; nothing is changed when the donor does not confirm cloud.
 */
export function compositeDonor(rgba: Uint8ClampedArray, donor: Uint8ClampedArray, w: number, h: number): DonorCompositeResult {
  const n = w * h, none: DonorCompositeResult = { replacedFraction: 0, coverFraction: 0, inpaintedFraction: 0, matchPixels: 0, gain: [1, 1, 1], offset: [0, 0, 0] };
  const { mask, coverFrac } = cloudCover(rgba, w, h);
  if (!coverFrac) return none;
  const m1 = new Uint8Array(n);
  let v1 = 0;
  for (let i = 0; i < n; i++) {
    if (!mask[i]) continue;
    const o = i * 4;
    if (!brightGrey(donor, o, 160, 52) || lumOfPx(rgba, o) - lumOfPx(donor, o) >= 45) { m1[i] = 1; v1++; }
  }
  if (v1 < 80) return { ...none, coverFraction: coverFrac };

  // Colour match on pixels clear in BOTH sources (not cloud, not bright-grey in either).
  const sp = [0, 0, 0], sd = [0, 0, 0], qp = [0, 0, 0], qd = [0, 0, 0];
  let ref = 0;
  for (let i = 0; i < n; i++) {
    if (mask[i]) continue;
    const o = i * 4;
    if (brightGrey(rgba, o, 150, 60) || brightGrey(donor, o, 150, 60)) continue;
    for (let c = 0; c < 3; c++) { const p = rgba[o + c], d = donor[o + c]; sp[c] += p; sd[c] += d; qp[c] += p * p; qd[c] += d * d; }
    ref++;
  }
  const gain: [number, number, number] = [1, 1, 1], offset: [number, number, number] = [0, 0, 0];
  if (ref >= 300) {
    for (let c = 0; c < 3; c++) {
      const mp = sp[c] / ref, md = sd[c] / ref;
      const stdP = Math.sqrt(Math.max(1, qp[c] / ref - mp * mp)), stdD = Math.sqrt(Math.max(1, qd[c] / ref - md * md));
      gain[c] = Math.max(0.7, Math.min(1.4, stdP / stdD));
      offset[c] = Math.max(-48, Math.min(48, mp - gain[c] * md));
    }
  } else if (ref >= 40) {
    for (let c = 0; c < 3; c++) offset[c] = Math.max(-40, Math.min(40, sp[c] / ref - sd[c] / ref));
  }
  const matched = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) matched[i * 3 + c] = donor[i * 4 + c] * gain[c] + offset[c];
  // Second validation, after colour matching: cloud is clearly brighter than the ground under it. Real bright ground
  // (roofs, pale roads, sand) agrees with the matched donor (within 28 luminance) and fails this test, so it is never repainted.
  const m = new Uint8Array(n);
  let validated = 0;
  for (let i = 0; i < n; i++) {
    if (!m1[i]) continue;
    const matchedLum = (matched[i * 3] * 299 + matched[i * 3 + 1] * 587 + matched[i * 3 + 2] * 114) / 1000;
    if (lumOfPx(rgba, i * 4) - matchedLum >= 28) { m[i] = 1; validated++; }
  }
  // Component agreement: a real cloud is darker in the donor almost everywhere. A pale roof or road gives mixed
  // verdicts (the coarse donor resolves part of it as ground and part as bright), so a connected region whose pixels
  // agree on fewer than 55 % is not trusted and is left exactly as received.
  const leftover = new Uint8Array(n);
  {
    const seen = new Uint8Array(n), stack: number[] = [];
    for (let s0 = 0; s0 < n; s0++) {
      if (!mask[s0] || seen[s0]) continue;
      const members: number[] = []; let ok = 0;
      stack.push(s0); seen[s0] = 1;
      while (stack.length) {
        const i = stack.pop()!; members.push(i); ok += m[i];
        const x = i % w;
        if (x > 0 && mask[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; stack.push(i - 1); }
        if (x < w - 1 && mask[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; stack.push(i + 1); }
        if (i >= w && mask[i - w] && !seen[i - w]) { seen[i - w] = 1; stack.push(i - w); }
        if (i < n - w && mask[i + w] && !seen[i + w]) { seen[i + w] = 1; stack.push(i + w); }
      }
      if (ok / members.length < 0.55) { for (const i of members) if (m[i]) { m[i] = 0; validated--; } }
      // Fill only pixels that look like cloud in BOTH sources (very bright in each); pale roads and roofs stay as received.
      else for (const i of members) if (!m[i] && lumOfPx(rgba, i * 4) >= 200 && lumOfPx(donor, i * 4) >= 195) leftover[i] = 1;
    }
  }
  if (validated < 80) return { ...none, coverFraction: coverFrac, matchPixels: ref, gain, offset };

  // Smooth correction field: block means of (primary − matched donor) on clear pixels, diffused into blocks that
  // have none, then bilinearly interpolated. Removes the residual brightness step at the cloud boundary.
  const B = 16, gw = Math.ceil(w / B), gh = Math.ceil(h / B);
  const fSum = new Float32Array(gw * gh * 3), fCnt = new Float32Array(gw * gh);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (mask[i]) continue;
    const o = i * 4;
    if (brightGrey(rgba, o, 150, 60) || brightGrey(donor, o, 150, 60)) continue;
    const bi = ((y / B) | 0) * gw + ((x / B) | 0);
    for (let c = 0; c < 3; c++) fSum[bi * 3 + c] += rgba[o + c] - matched[i * 3 + c];
    fCnt[bi]++;
  }
  const field = new Float32Array(gw * gh * 3), known = new Uint8Array(gw * gh);
  for (let b = 0; b < gw * gh; b++) if (fCnt[b] >= 24) { known[b] = 1; for (let c = 0; c < 3; c++) field[b * 3 + c] = Math.max(-36, Math.min(36, fSum[b * 3 + c] / fCnt[b])); }
  for (let pass = 0; pass < 40; pass++) {
    let changed = false;
    const next = field.slice(), nk = known.slice();
    for (let by = 0; by < gh; by++) for (let bx = 0; bx < gw; bx++) {
      const b = by * gw + bx;
      if (known[b]) continue;
      let cnt = 0; const acc = [0, 0, 0];
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const xx = bx + dx, yy = by + dy;
        if (xx < 0 || yy < 0 || xx >= gw || yy >= gh || !known[yy * gw + xx]) continue;
        cnt++; for (let c = 0; c < 3; c++) acc[c] += field[(yy * gw + xx) * 3 + c];
      }
      if (cnt) { for (let c = 0; c < 3; c++) next[b * 3 + c] = acc[c] / cnt; nk[b] = 1; changed = true; }
    }
    field.set(next); known.set(nk);
    if (!changed) break;
  }
  const corr = (x: number, y: number, c: number) => {
    const fx = Math.max(0, Math.min(gw - 1, (x + 0.5) / B - 0.5)), fy = Math.max(0, Math.min(gh - 1, (y + 0.5) / B - 0.5));
    const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(gw - 1, x0 + 1), y1 = Math.min(gh - 1, y0 + 1), tx = fx - x0, ty = fy - y0;
    const g = (xx: number, yy: number) => field[(yy * gw + xx) * 3 + c];
    return (g(x0, y0) * (1 - tx) + g(x1, y0) * tx) * (1 - ty) + (g(x0, y1) * (1 - tx) + g(x1, y1) * tx) * ty;
  };

  // 2 px feather on the validated mask, then blend. Pixels with alpha 0 are never read or written.
  const alpha = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, c = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      s += m[yy * w + xx]; c++;
    }
    alpha[y * w + x] = m[y * w + x] ? Math.max(0.5, s / c) : (s / c) * 0.5;
  }
  const knownAny = known.some((k) => k === 1);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, a = alpha[i];
    if (a <= 0.02) continue;
    const o = i * 4;
    for (let c = 0; c < 3; c++) {
      const v = matched[i * 3 + c] + (knownAny ? corr(x, y, c) : 0);
      rgba[o + c] = Math.round(rgba[o + c] * (1 - a) + Math.max(0, Math.min(255, v)) * a);
    }
  }
  // Pixels inside a confirmed cloud where the donor could not help (it is clouded there too): fill from the
  // neighbouring recovered ground, exactly like in-tile in-painting. Rejected components (snow, roofs) never get here.
  let leftCount = 0;
  for (let i = 0; i < n; i++) leftCount += leftover[i];
  if (leftCount >= 20) inpaintMasked(rgba, w, h, leftover);
  return { replacedFraction: validated / n, coverFraction: coverFrac, inpaintedFraction: leftCount >= 20 ? leftCount / n : 0, matchPixels: ref, gain, offset };
}

/* ---------------------------------------------------------------- browser entry with a donor source */
let donorTiles = 0, donorArea = 0, donorFilled = 0;
const donorUsedBy = new Map<string, number>();
export function donorRepairStats(): { tiles: number; meanReplacedPct: number; meanFilledPct: number; sources: Record<string, number> } {
  return { tiles: donorTiles, meanReplacedPct: donorTiles ? Math.round((donorArea / donorTiles) * 1000) / 10 : 0, meanFilledPct: donorTiles ? Math.round((donorFilled / donorTiles) * 1000) / 10 : 0, sources: Object.fromEntries(donorUsedBy) };
}

/**
 * Like `repairCloudTile`, but a tile with visible cover (≥ 3 %) first asks `fetchDonor` for the same ground from another
 * imagery source and composites it (see `compositeDonor`); pixels the donor cannot fix go through the conservative
 * in-tile repair. With no donor (offline, failed, blank) it falls back to the in-tile repair alone, exactly as before.
 */
export async function repairCloudTileWithDonor(
  img: CanvasImageSource & { width: number; height: number }, lat: number, elevationM: number | null, lowRam: boolean,
  fetchDonor: () => Promise<{ data: Uint8ClampedArray; source: string } | null>,
): Promise<{ canvas: HTMLCanvasElement | OffscreenCanvas; repaintedFraction: number; donorUsed: boolean; donorSource?: string } | null> {
  if (typeof document === 'undefined') return null;
  const w = 256, h = 256;
  try {
    const mk = () => (typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h }));
    const c0 = mk(), g0 = c0.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!g0) return null;
    g0.drawImage(img, 0, 0, w, h);
    const data = g0.getImageData(0, 0, w, h);
    inspected++;
    const t0 = performance.now();
    const cover = cloudCoverFraction(data.data, w, h);
    if (cover < 0.03) { budgetUsedMs += performance.now() - t0; return null; }
    const donor = await fetchDonor().catch(() => null);
    let repainted = 0, donorUsed = false;
    if (donor && donor.data.length === w * h * 4) {
      const res = compositeDonor(data.data, donor.data, w, h);
      if (res.replacedFraction > 0) {
        donorUsed = true; repainted = res.replacedFraction + res.inpaintedFraction;
        donorTiles++; donorArea += res.replacedFraction; donorFilled += res.inpaintedFraction;
        donorUsedBy.set(donor.source, (donorUsedBy.get(donor.source) ?? 0) + 1);
      }
    }
    const rest = repairCloudPixels(data.data, w, h, lat, elevationM);   // pixels cloudy in both sources, or no donor at all
    repainted = Math.min(1, repainted + rest.repaintedFraction);
    budgetUsedMs += performance.now() - t0;
    if (!repainted) return null;
    const out = mk(), og = out.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!og) return null;
    og.putImageData(data, 0, 0);
    repairedTiles++; repairedArea += repainted;
    return { canvas: out, repaintedFraction: repainted, donorUsed, donorSource: donorUsed ? donor?.source : undefined };
  } catch (err) {
    lastRepairError = err instanceof Error ? err.message : String(err);
    return null;
  }
}
