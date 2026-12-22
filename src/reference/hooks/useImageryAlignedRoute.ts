import { useEffect, useMemo, useRef, useState } from 'react';
import type { ComputedRoute } from '../types/navigation';
import type { ImagerySource } from '../engine/imageryCache';
import { ALIGN_EVENT, createTileSampler, isAlignEligible, isRouteAlignEnabled, pointAtKm, RouteImageryAligner } from '../engine/imageryRouteAlign';
import { CorridorSet, loadCorridorSet, routeBbox, type CorridorPiece } from '../engine/osmCorridor';
import { forEachTigerRoadInBox, onTigerReady, tigerCountiesIntersecting, tigerCountySync, tigerStamp } from '../engine/tigerStreets';
import { getAllAdvOsmSectors } from '../engine/advosmSectorEngine';
import { decodeEdge, getNaGraph, isNaGraphLoaded, naEdgeType, naEdgesInBBox, naRoadClassOf } from '../engine/naRoadGraph';

/**
 * Collect exact mapped road centrelines ("railway tracks") around the active route window from:
 *  1) Resident/installed US Census TIGER/Line 2024 + OSM Intl county chunks (5 m survey geometry), and
 *  2) Resident AdvOSM city / HD sector road ways.
 * Only drivable road classes (0 primary/freeway, 1 secondary/arterial, 2 local, 3 ramp) are included.
 */
export function collectMappedRoadPiecesForRoute(
  route: ComputedRoute,
  alongKm: number,
  lowRam: boolean,
): { pieces: CorridorPiece[]; countiesLoaded: number } {
  const pieces: CorridorPiece[] = [];
  let countiesLoaded = 0;
  if (!route || route.pointCount < 2) return { pieces, countiesLoaded };

  // Compute bounding box of the route window [-4 km .. +28 km] around `alongKm`
  const poly = route.polyline, n = route.pointCount;
  const totalKm = poly[(n - 1) * 4 + 3];
  const k0 = Math.max(0, alongKm - 4);
  const k1 = Math.min(totalKm, alongKm + (lowRam ? 14 : 28));
  let s = Infinity, w = Infinity, north = -Infinity, e = -Infinity;
  const pt = { lat: 0, lon: 0, ele: 0 };
  for (let km = k0; km <= k1 + 0.001; km += 0.5) {
    pointAtKm(poly, n, Math.min(k1, km), pt);
    if (pt.lat < s) s = pt.lat;
    if (pt.lat > north) north = pt.lat;
    if (pt.lon < w) w = pt.lon;
    if (pt.lon > e) e = pt.lon;
  }
  if (!Number.isFinite(s)) return { pieces, countiesLoaded };
  const pad = 0.018;
  s -= pad; w -= pad; north += pad; e += pad;

  // 1) TIGER county road chunks (triggers async load on miss; returns decoded county when ready)
  const maxPieces = lowRam ? 1800 : 5000;
  const counties = tigerCountiesIntersecting(s, w, north, e).slice(0, lowRam ? 2 : 4);
  for (const entry of counties) {
    const county = tigerCountySync(entry);
    if (!county) continue;
    countiesLoaded++;
    const { stamp, value } = tigerStamp(county);
    forEachTigerRoadInBox(county, s, w, north, e, (r) => {
      if (pieces.length >= maxPieces) return;
      const cls = county.cls[r];
      if (cls > 3) return; // drivable roads only (0 primary, 1 secondary, 2 local, 3 ramp)
      const a = county.partStart[r], b = county.partStart[r + 1];
      const len = b - a;
      if (len < 2) return;
      const lat = new Float64Array(len), lon = new Float64Array(len);
      let rS = 90, rW = 180, rN = -90, rE = -180;
      for (let i = 0; i < len; i++) {
        const la = county.coords[(a + i) * 2] / 1e6;
        const lo = county.coords[(a + i) * 2 + 1] / 1e6;
        lat[i] = la; lon[i] = lo;
        if (la < rS) rS = la; if (la > rN) rN = la;
        if (lo < rW) rW = lo; if (lo > rE) rE = lo;
      }
      pieces.push({ id: `tgr:${county.fips}:${r}`, lat, lon, bbox: [rS, rW, rN, rE], cls });
    }, stamp, value);
  }

  // 2) AdvOSM city / HD sectors in memory
  for (const sec of getAllAdvOsmSectors()) {
    const [bS, bW, bN, bE] = sec.bbox;
    if (bN < s || bS > north || bE < w || bW > e) continue;
    for (const r of sec.roads) {
      if (pieces.length >= maxPieces) break;
      if (r.maxLat < s || r.minLat > north || r.maxLon < w || r.minLon > e || r.ptCount < 2) continue;
      const cls = r.cls === 'A' ? 0 : r.cls === 'B' || r.cls === 'C' ? 1 : r.cls === 'D' || r.cls === 'E' ? 2 : -1;
      if (cls < 0) continue;
      const lat = new Float64Array(r.ptCount), lon = new Float64Array(r.ptCount);
      for (let i = 0; i < r.ptCount; i++) {
        lat[i] = sec.roadLatLon[(r.startVert + i) * 2];
        lon[i] = sec.roadLatLon[(r.startVert + i) * 2 + 1];
      }
      pieces.push({ id: `sec:${sec.id}:${r.osmId || pieces.length}`, lat, lon, bbox: [r.minLat, r.minLon, r.maxLat, r.maxLon], cls });
    }
  }

  // 3) Continental highway network (Interstates, US routes, State & Provincial routes across all of North America)
  if (isNaGraphLoaded()) {
    try {
      const g = getNaGraph();
      const edges = naEdgesInBBox(w, s, e, north, lowRam ? 400 : 1200);
      for (const edgeIdx of edges) {
        if (pieces.length >= maxPieces) break;
        const pts = decodeEdge(g, edgeIdx);
        const ptCount = pts.length / 2;
        if (ptCount < 2) continue;
        const type = naEdgeType(g, edgeIdx);
        const roadCls = naRoadClassOf(type);
        const cls = roadCls === 'A' ? 0 : roadCls === 'B' || roadCls === 'C' ? 1 : roadCls === 'D' || roadCls === 'E' ? 2 : 3;
        const lat = new Float64Array(ptCount), lon = new Float64Array(ptCount);
        let eS = 90, eW = 180, eN = -90, eE = -180;
        for (let i = 0; i < ptCount; i++) {
          const la = pts[i * 2], lo = pts[i * 2 + 1];
          lat[i] = la; lon[i] = lo;
          if (la < eS) eS = la; if (la > eN) eN = la;
          if (lo < eW) eW = lo; if (lo > eE) eE = lo;
        }
        pieces.push({ id: `na:${edgeIdx}`, lat, lon, bbox: [eS, eW, eN, eE], cls });
      }
    } catch { /* best effort */ }
  }

  return { pieces, countiesLoaded };
}

/**
 * The route the MAP draws (and the car snaps to). For generalized highway-level routes it is
 * rail-locked ("railway system first") to:
 *  1) OpenStreetMap centrelines stored from earlier online routes, AND
 *  2) Exact US Census TIGER/Line 2024 + AdvOSM sector road ways loaded in memory;
 *  3) Optional pixel inference only if explicitly enabled by the user.
 * Guidance (distance, manoeuvres, ETA, progress) keeps using the original route: km-along-route values are preserved.
 */
export function useImageryAlignedRoute(route: ComputedRoute | null, _imageryOn: boolean, alongKm: number, lowRam: boolean): ComputedRoute | null {
  const [version, setVersion] = useState(0);
  const [flag, setFlag] = useState(isRouteAlignEnabled());
  const [tigerEpoch, setTigerEpoch] = useState(0);
  const [aligner, setAligner] = useState<RouteImageryAligner | null>(null);
  const alongRef = useRef(alongKm);
  alongRef.current = alongKm;
  // Quantise window anchor every 12 km so moving into a new county refreshes the mapped road set.
  const windowBand = Math.floor(Math.max(0, alongKm) / 12);

  useEffect(() => {
    const on = () => setFlag(isRouteAlignEnabled());
    window.addEventListener(ALIGN_EVENT, on);
    const unsubTiger = onTigerReady(() => setTigerEpoch((v) => v + 1));
    return () => { window.removeEventListener(ALIGN_EVENT, on); unsubTiger(); };
  }, []);

  useEffect(() => {
    if (!flag || !isAlignEligible(route) || typeof document === 'undefined') { setAligner(null); return; }
    let live = true;
    const online = typeof navigator === 'undefined' || navigator.onLine !== false;
    const sources: ImagerySource[] = online ? ['ESRI_SAT', 'USGS_IMAGERY'] : ['USGS_IMAGERY'];
    const mapped = collectMappedRoadPiecesForRoute(route, alongRef.current, lowRam);
    void loadCorridorSet(routeBbox(route)).then((stored) => {
      if (!live) return;
      const merged = new CorridorSet([...stored.pieces, ...mapped.pieces]);
      const inst = new RouteImageryAligner(route, createTileSampler(sources, lowRam), lowRam, 350, merged);
      // Run an immediate synchronous tick so 0.0% start-of-route is already rail-locked to mapped roads.
      inst.tick(alongRef.current, performance.now());
      setAligner(inst);
      setVersion((v) => v + 1);
    }).catch(() => {
      if (!live) return;
      const merged = new CorridorSet(mapped.pieces);
      const inst = new RouteImageryAligner(route, createTileSampler(sources, lowRam), lowRam, 350, merged);
      inst.tick(alongRef.current, performance.now());
      setAligner(inst);
      setVersion((v) => v + 1);
    });
    return () => { live = false; };
  }, [route, flag, lowRam, tigerEpoch, windowBand]);

  useEffect(() => {
    if (!aligner) return;
    const id = window.setInterval(() => {
      if (document.hidden) return;
      if (aligner.tick(alongRef.current, performance.now()).changed) setVersion((v) => v + 1);
    }, 90);
    return () => window.clearInterval(id);
  }, [aligner]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => (aligner ? aligner.display : route), [aligner, version, route]);
}
