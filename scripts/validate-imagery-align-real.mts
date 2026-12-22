/**
 * Real-data validation of imagery route alignment. For several corridors it
 *   1. builds the offline highway-level route (generalized Natural Earth geometry),
 *   2. fetches the real USGS aerial tiles (z16, public domain) that cover it,
 *   3. aligns it to the imagery with the same alignWindow() the app uses,
 *   4. measures distance to the OpenStreetMap road geometry returned by a routing server (an independent source),
 *      before and after.
 * Only corridors where the offline route and the OSM route follow the same road (median gap < 150 m) are scored.
 *   node --import tsx scripts/validate-imagery-align-real.mts
 */
import fs from 'node:fs';
import sharp from 'sharp';
import { computeNaRoadRoute } from '../src/reference/engine/naRoadGraph.ts';
import { alignWindow, pointAtKm, roadWidthFor, type RgbSampler } from '../src/reference/engine/imageryRouteAlign.ts';

const Z = 16, D2R = Math.PI / 180, M = 111_320;
const CORRIDORS: Array<{ name: string; from: [number, number]; to: [number, number] }> = [
  { name: 'I-64 / I-77 Charleston → Beckley, WV (mountain freeway, curvy)', from: [38.3498, -81.6326], to: [37.7781, -81.1882] },
  { name: 'I-70 Salina → Russell, KS (straight divided freeway)', from: [38.8403, -97.6114], to: [38.8956, -98.859] },
  { name: 'US-50 Eureka → Ely, NV (two-lane desert/mountain highway)', from: [39.5127, -115.9604], to: [39.2474, -114.8886] },
  { name: 'I-80 Kearney → Lexington, NE (rural divided interstate)', from: [40.6995, -99.0817], to: [40.7809, -99.7415] },
  { name: 'I-70 Glenwood Springs → Vail, CO (canyon interstate, tunnels)', from: [39.5505, -107.3248], to: [39.6403, -106.3742] },
  { name: 'I-81 Roanoke → Christiansburg, VA (Appalachian interstate)', from: [37.271, -79.9414], to: [37.1299, -80.409] },
  { name: 'US-50 Dodge City → Garden City, KS (two-lane US highway)', from: [37.7528, -100.0171], to: [37.9717, -100.8727] },
];
const MAX_KM = Number(process.env.MAX_KM ?? 12);
const ONLY = process.env.ONLY ?? '';
const DUMP = process.env.DUMP === '1';
const tiles = new Map<string, Uint8Array | null>();
async function fetchTile(tx: number, ty: number): Promise<void> {
  const key = `${tx}/${ty}`; if (tiles.has(key)) return;
  try {
    const url = process.env.SOURCE === 'esri' ? `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${Z}/${ty}/${tx}` : `https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/${Z}/${ty}/${tx}`;
    const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) { tiles.set(key, null); return; }
    const { data, info } = await sharp(Buffer.from(await r.arrayBuffer())).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    tiles.set(key, info.width === 256 && info.height === 256 ? new Uint8Array(data) : null);
  } catch { tiles.set(key, null); }
}
const world = (lat: number, lon: number): [number, number] => { const s = Math.sin(lat * D2R), n = 256 * 2 ** Z; return [((lon + 180) / 360) * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n]; };
const sampler: RgbSampler = (lat, lon, out) => {
  const [x, y] = world(lat, lon), tx = Math.floor(x / 256), ty = Math.floor(y / 256), d = tiles.get(`${tx}/${ty}`);
  if (!d) return false;
  const fx = Math.min(254.999, Math.max(0, x - tx * 256 - 0.5)), fy = Math.min(254.999, Math.max(0, y - ty * 256 - 0.5)), ix = Math.floor(fx), iy = Math.floor(fy), ax = fx - ix, ay = fy - iy, o = (iy * 256 + ix) * 4;
  for (let c = 0; c < 3; c++) out[c] = (d[o + c] * (1 - ax) + d[o + 4 + c] * ax) * (1 - ay) + (d[o + 1024 + c] * (1 - ax) + d[o + 1028 + c] * ax) * ay;
  return true;
};
async function osmTruth(from: [number, number], to: [number, number]): Promise<Array<[number, number]> | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${from[1]},${from[0]};${to[1]},${to[0]}?overview=full&geometries=geojson&steps=false`, { headers: { 'User-Agent': 'WatchNavStudio/26 validation (bounded)' }, signal: AbortSignal.timeout(25000) });
      const j = await r.json() as { code?: string; routes?: Array<{ geometry: { coordinates: Array<[number, number]> } }> };
      if (j.code === 'Ok' && j.routes?.[0]) return j.routes[0].geometry.coordinates.map(([lo, la]) => [la, lo] as [number, number]);
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return null;
}
function distToPolyline(lat: number, lon: number, line: Array<[number, number]>, cos: number): number {
  let best = 1e12;
  for (let i = 0; i + 1 < line.length; i++) {
    const ax = (line[i][1] - lon) * M * cos, ay = (line[i][0] - lat) * M, bx = (line[i + 1][1] - lon) * M * cos, by = (line[i + 1][0] - lat) * M;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy, t = l2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}
const pct = (a: number[], q: number) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * q))] : NaN; };
const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / (a.length || 1);

async function dump(name: string, k0: number, res: ReturnType<typeof alignWindow>, truth: Array<[number, number]>): Promise<void> {
  const pts = [...res.origLat.keys()].flatMap((j) => [[res.origLat[j], res.origLon[j]], [res.lat[j], res.lon[j]]] as Array<[number, number]>);
  const xs = pts.map(([la, lo]) => world(la, lo)[0]), ys = pts.map(([la, lo]) => world(la, lo)[1]);
  const pad = 70, x0 = Math.min(...xs) - pad, x1 = Math.max(...xs) + pad, y0 = Math.min(...ys) - pad, y1 = Math.max(...ys) + pad, W = Math.ceil(x1 - x0), H = Math.ceil(y1 - y0);
  if (W > 1100 || H > 1100) return;
  const buf = Buffer.alloc(W * H * 4, 0);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const wx = x0 + x, wy = y0 + y, tx = Math.floor(wx / 256), ty = Math.floor(wy / 256), t = tiles.get(`${tx}/${ty}`); if (!t) continue; const o = (Math.floor(wy - ty * 256) * 256 + Math.floor(wx - tx * 256)) * 4, q = (y * W + x) * 4; buf[q] = t[o]; buf[q + 1] = t[o + 1]; buf[q + 2] = t[o + 2]; buf[q + 3] = 255; }
  const line = (a: Array<[number, number]>, col: string, w: number) => `<polyline fill="none" stroke="${col}" stroke-width="${w}" stroke-linejoin="round" points="${a.map(([la, lo]) => { const [wx, wy] = world(la, lo); return `${((wx - x0) * 2).toFixed(1)},${((wy - y0) * 2).toFixed(1)}`; }).join(' ')}"/>`;
  const orig = [...res.origLat.keys()].map((j) => [res.origLat[j], res.origLon[j]] as [number, number]), al = [...res.lat.keys()].map((j) => [res.lat[j], res.lon[j]] as [number, number]);
  const near = truth.filter(([la, lo]) => { const [wx, wy] = world(la, lo); return wx > x0 - 50 && wx < x1 + 50 && wy > y0 - 50 && wy < y1 + 50; });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W * 2}" height="${H * 2}">${line(near, '#ffe600', 2)}${line(orig, '#ff2d2d', 2)}${line(al, '#00e5ff', 2)}</svg>`;
  const file = `test-results/dbg-${name.split(' ')[0].replace(/[^A-Za-z0-9]/g, '')}-${k0.toFixed(1)}.png`;
  await sharp(buf, { raw: { width: W, height: H, channels: 4 } }).resize(W * 2, H * 2, { kernel: 'lanczos3' }).composite([{ input: Buffer.from(svg) }]).png().toFile(file);
  console.log('   wrote', file);
}
const results: unknown[] = [];
const windowLog: Array<Record<string, unknown>> = [];
let allBefore: number[] = [], allAfter: number[] = [];
for (const c of CORRIDORS) {
  if (ONLY && !c.name.includes(ONLY)) continue;
  const na = computeNaRoadRoute({ from: { lat: c.from[0], lon: c.from[1] }, to: { lat: c.to[0], lon: c.to[1], label: c.name }, profile: 'AUTO_FAST', options: { maxSnapKm: 25 } });
  if (!na.ok) { results.push({ corridor: c.name, skipped: `no offline route: ${na.reason}` }); continue; }
  const route = na.route, truth = await osmTruth(c.from, c.to);
  if (!truth) { results.push({ corridor: c.name, skipped: 'OSM truth unavailable' }); continue; }
  const endKm = Math.min(MAX_KM, route.totalDistanceKm - 0.05), poly = route.polyline, n = route.pointCount;
  // Same-road check on the original line.
  const tmp = { lat: 0, lon: 0, ele: 0 }, gap: number[] = [];
  for (let km = 0.2; km <= endKm; km += 0.1) { pointAtKm(poly, n, km, tmp); gap.push(distToPolyline(tmp.lat, tmp.lon, truth, Math.cos(tmp.lat * D2R))); }
  const medGap = pct(gap, 0.5);
  if (medGap > 150) { results.push({ corridor: c.name, skipped: `offline and OSM routes use different roads here (median gap ${medGap.toFixed(0)} m)` }); continue; }
  const before: number[] = [], after: number[] = [], notes: string[] = [];
  let ok = 0, rejected = 0, alignedKm = 0, excluded = 0, prevPoint: { lat: number; lon: number } | null = null;
  for (let k0 = 0.2; k0 < endKm - 0.3; k0 += 2.5) {
    const k1 = Math.min(endKm, k0 + 2.5);
    // fetch the tiles this window needs (line ±130 m)
    const need = new Set<string>();
    for (let km = k0; km <= k1 + 1e-6; km += 0.06) { pointAtKm(poly, n, Math.min(km, k1), tmp); for (const [a, b] of [[0, 0], [130, 0], [-130, 0], [0, 130], [0, -130]]) { const [x, y] = world(tmp.lat + a / M, tmp.lon + b / (M * Math.cos(tmp.lat * D2R))); need.add(`${Math.floor(x / 256)}/${Math.floor(y / 256)}`); } }
    const todo = [...need].filter((k) => !tiles.has(k)); for (let i = 0; i < todo.length; i += 6) await Promise.all(todo.slice(i, i + 6).map((k) => { const [tx, ty] = k.split('/').map(Number); return fetchTile(tx, ty); }));
    const { width, shift, prior, dual } = roadWidthFor(route, (k0 + k1) / 2);
    const res = alignWindow(poly, n, k0, k1, sampler, { roadWidthM: width, rightShiftM: shift, priorCenterM: prior, dual, startPoint: prevPoint });
    if (!res.ok) { rejected++; prevPoint = null; notes.push(`${k0.toFixed(1)}–${k1.toFixed(1)} km: ${res.reason} (coverage ${res.coverage.toFixed(2)}, gain ${res.gain.toFixed(2)}, imagery ${res.imageryFraction.toFixed(2)})`); continue; }
    ok++; alignedKm += k1 - k0; const wb: number[] = [], wa: number[] = [];
    for (let j = 0; j < res.km.length; j++) { const cs = Math.cos(res.origLat[j] * D2R), b0 = distToPolyline(res.origLat[j], res.origLon[j], truth, cs); if (b0 > 150) continue; wb.push(b0); wa.push(distToPolyline(res.lat[j], res.lon[j], truth, cs)); }
    windowLog.push({ corridor: c.name.slice(0, 22), k0: +k0.toFixed(1), coverage: +res.coverage.toFixed(2), gain: +res.gain.toFixed(2), meanOffsetM: +res.meanAbsOffsetM.toFixed(0), maxOffsetM: +res.maxAbsOffsetM.toFixed(0), beforeMedianM: wb.length ? +pct(wb, 0.5).toFixed(1) : null, afterMedianM: wa.length ? +pct(wa, 0.5).toFixed(1) : null, samples: wb.length }); prevPoint = { lat: res.lat[res.lat.length - 1], lon: res.lon[res.lon.length - 1] };
    for (let j = 0; j < res.km.length; j++) { const cs = Math.cos(res.origLat[j] * D2R), b = distToPolyline(res.origLat[j], res.origLon[j], truth, cs); if (b > 150) { excluded++; continue; } before.push(b); after.push(distToPolyline(res.lat[j], res.lon[j], truth, cs)); }
    if (DUMP) await dump(c.name, k0, res, truth);
  }
  const row = { corridor: c.name, offlineVsOsmMedianGapM: Math.round(medGap), windowsAligned: ok, windowsRejected: rejected, samplesExcludedOffRoad: excluded, alignedKm: +alignedKm.toFixed(1), samples: before.length,
    before: { medianM: +pct(before, 0.5).toFixed(1), p90M: +pct(before, 0.9).toFixed(1), meanM: +mean(before).toFixed(1) }, after: { medianM: +pct(after, 0.5).toFixed(1), p90M: +pct(after, 0.9).toFixed(1), meanM: +mean(after).toFixed(1) }, notes };
  results.push(row); allBefore = allBefore.concat(before); allAfter = allAfter.concat(after);
  console.log(`${c.name}\n   before median ${row.before.medianM} m (p90 ${row.before.p90M}) → after median ${row.after.medianM} m (p90 ${row.after.p90M}) over ${row.alignedKm} km; windows ${ok} ok / ${rejected} rejected`);
  await new Promise((r) => setTimeout(r, 1200));
}
const summary = { samples: allBefore.length, before: { medianM: +pct(allBefore, 0.5).toFixed(1), p90M: +pct(allBefore, 0.9).toFixed(1), meanM: +mean(allBefore).toFixed(1) }, after: { medianM: +pct(allAfter, 0.5).toFixed(1), p90M: +pct(allAfter, 0.9).toFixed(1), meanM: +mean(allAfter).toFixed(1) } };
fs.mkdirSync('test-results', { recursive: true });
fs.writeFileSync(process.env.SOURCE === 'esri' ? 'test-results/imagery-route-align-real-esri.json' : 'test-results/imagery-route-align-real.json', JSON.stringify({ windows: windowLog, measuredAt: new Date().toISOString(), method: 'USGS aerial z16 tiles vs OpenStreetMap geometry (OSRM public server) on corridors where both routes follow the same road', maxKmPerCorridor: MAX_KM, summary, corridors: results }, null, 1) + '\n');
console.log(JSON.stringify(summary));
