import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowUp, CornerUpLeft, CornerUpRight, Info, Maximize2, Minimize2, Pin, Map, X } from 'lucide-react';
import type { ComputedRoute, MapTheme, RouteManeuver } from '../types/navigation';
import { analyzeAerialApproachLanes } from '../engine/aerialVisionParser';
import { getTileOrAncestor, subscribeTileRepaint } from '../engine/imageryCache';
import { buildJunctionGuide, maneuverLabel } from '../engine/junctionGuide';
import { activeLaneIndices, buildCohesiveLaneSpec, evaluateLaneFreshness, jcvLaneLayout, laneApproachPoints, offsetLanePoint, laneCentreOffsetM, laneDividerOffsetM } from '../engine/laneGeometry';
import { loadRoadOverlay, type RoadOverlay } from '../engine/mapRoadOverlay';
import { decodeTurnMarkings, type LaneIndication } from '../engine/osmEvidence';
import { fmtDist, type Units } from '../utils/format';

interface JunctionViewPanelProps {
  maneuver: RouteManeuver;
  nextAfterManeuver?: RouteManeuver | null;
  route?: ComputedRoute | null;
  distKm: number;
  units: Units;
  mapTheme: MapTheme;
  isSeries6LowRam?: boolean;
  expanded?: boolean;
  sizePct?: number;
  durationSec?: number;
  remainingSec?: number;
  pinned?: boolean;
  onToggleExpand?: () => void;
  onTogglePin?: () => void;
  onClose?: () => void;
}

const MARKS: Record<LaneIndication, string> = {
  left: '↰',
  slight_left: '↖',
  sharp_left: '⬅',
  through: '↑',
  right: '↱',
  slight_right: '↗',
  sharp_right: '➡',
  reverse: '↶',
  merge_to_left: '⇖',
  merge_to_right: '⇗',
};

export function parseLaneGuidance(m: RouteManeuver) {
  const layout = jcvLaneLayout(m);
  if (!layout) return [];
  const active = activeLaneIndices(m);
  const destCols = m.destinationLanes ? m.destinationLanes.split('|').map(s => s.trim()) : [];
  const marks = decodeTurnMarkings(m.turnLanes);
  const columns = Array.from({length: layout.count}, (_, i) => marks[i] ?? { indications: [] as LaneIndication[], unknown: false });
  return columns.map((lane, idx) => ({
    ...lane,
    active: active.includes(idx),
    destination: destCols[idx] || undefined,
    symbol: lane.indications.map(i => MARKS[i]).join(' ') || (lane.unknown ? '?' : '—'),
    description: lane.indications.length
      ? lane.indications.map(i => i.replaceAll('_', ' ')).join(' or ') + (lane.unknown ? '; partial marking data' : '')
      : lane.unknown
        ? 'Marking not recognized'
        : 'No recorded arrow',
  }));
}

function ord(n: number): string {
  return n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`;
}

/** Determine true roundabout circulation direction from the mapped loop geometry (North America defaults CCW ↺). */
export function roundaboutDirection(m: RouteManeuver, route?: ComputedRoute | null): { symbol: '↺' | '↻'; sense: 'CCW' | 'CW' } {
  if (route && route.pointCount >= 4 && m.roundaboutEndKm && m.roundaboutEndKm > m.cumulativeDistanceKm) {
    const p = route.polyline;
    let crossSum = 0;
    const startKm = m.cumulativeDistanceKm + 0.005;
    const endKm = m.roundaboutEndKm - 0.005;
    const pts: Array<[number, number]> = [];
    for (let i = 0; i < route.pointCount; i++) {
      const km = p[i * 4 + 3];
      if (km >= startKm && km <= endKm) pts.push([p[i * 4], p[i * 4 + 1]]);
    }
    for (let i = 2; i < pts.length; i++) {
      const dx1 = pts[i - 1][1] - pts[i - 2][1], dy1 = pts[i - 1][0] - pts[i - 2][0];
      const dx2 = pts[i][1] - pts[i - 1][1], dy2 = pts[i][0] - pts[i - 1][0];
      crossSum += dx1 * dy2 - dy1 * dx2;
    }
    if (crossSum < -1e-11) return { symbol: '↻', sense: 'CW' };
    if (crossSum > 1e-11) return { symbol: '↺', sense: 'CCW' };
  }
  return { symbol: '↺', sense: 'CCW' };
}

/** Unmarked approaches show the maneuver aligned to the turn side, never an invented lane or approach dot. */
export function unmarkedManeuverCards(m: RouteManeuver, route?: ComputedRoute | null): { symbol: string; direction: string; label: string; side: 'LEFT' | 'RIGHT' | 'STRAIGHT' | 'ROUNDABOUT' | 'UTURN' } | null {
  if (!m.junctionGeometry || ['START', 'ARRIVE'].includes(m.turnType)) return null;
  const label = maneuverLabel(m);
  if (m.jcvKind === 'ROUNDABOUT') {
    const rb = roundaboutDirection(m, route);
    return { symbol: rb.symbol, direction: m.roundaboutExit ? `EXIT ${m.roundaboutExit}` : 'ROUNDABOUT', label, side: 'ROUNDABOUT' };
  }
  if (m.turnType === 'STRAIGHT') return null;
  const symbol = m.turnType === 'UTURN' ? '↶' : m.turnType.includes('LEFT') ? '↰' : m.turnType.includes('RIGHT') ? '↱' : '↑';
  const side = m.turnType === 'UTURN' ? 'UTURN' : m.turnType.includes('LEFT') ? 'LEFT' : m.turnType.includes('RIGHT') ? 'RIGHT' : 'STRAIGHT';
  return { symbol, direction: side === 'UTURN' ? 'U-TURN' : side, label, side };
}

/** A known turn is displayed as a route maneuver, never an inferred mandatory lane. */
export function LaneAssistStrip({ maneuver, route, compact = false }: { maneuver: RouteManeuver; route?: ComputedRoute | null; compact?: boolean }) {
  const [infoOpen, setInfoOpen] = useState(false);
  const infoId = useId();
  const lanes = useMemo(() => parseLaneGuidance(maneuver), [maneuver]);
  const hasMarks = lanes.some(lane => lane.indications.length > 0 || !!lane.destination);
  const preview = !lanes.length ? unmarkedManeuverCards(maneuver, route) : null;
  // Approach bearing: prefer recorded OSM bearing, else derive from route geometry (previous vertex -> maneuver).
  const approachBearing = useMemo(() => {
    if (Number.isFinite(maneuver.approachBearingDeg)) return maneuver.approachBearingDeg!;
    if (!route || route.pointCount < 2) return null;
    const p = route.polyline;
    let bestIdx = 0, bestDist = Infinity;
    for (let i = 0; i < route.pointCount; i++) {
      const d = Math.hypot(p[i * 4] - maneuver.lat, p[i * 4 + 1] - maneuver.lon);
      if (d < bestDist) { bestDist = d; bestIdx = i; }
    }
    if (bestIdx === 0) return null;
    const lat1 = p[(bestIdx - 1) * 4], lon1 = p[(bestIdx - 1) * 4 + 1];
    const lat2 = p[bestIdx * 4], lon2 = p[bestIdx * 4 + 1];
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const y = Math.sin(dLon) * Math.cos(lat2 * Math.PI / 180);
    const x = Math.cos(lat1 * Math.PI / 180) * Math.sin(lat2 * Math.PI / 180) - Math.sin(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.cos(dLon);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }, [maneuver.approachBearingDeg, maneuver.lat, maneuver.lon, route]);
  // Live reactive aerial observation: tiles decode asynchronously, so retry on every tile repaint until observed.
  const [aerialObs, setAerialObs] = useState<ReturnType<typeof analyzeAerialApproachLanes>>(null);
  useEffect(() => {
    setAerialObs(null);
    if (!infoOpen || typeof document === 'undefined' || approachBearing === null || !Number.isFinite(approachBearing)) return;
    let cancelled = false;
    let attempts = 0;
    const tryAnalyze = () => {
      if (cancelled || attempts >= 5 || document.hidden) return;
      const obs = analyzeAerialApproachLanes(maneuver.lat, maneuver.lon, approachBearing);
      if (obs) { attempts = 5; setAerialObs(obs); return; }
      attempts++;
      // Kick tile loads for the approach patch so the parser has pixels to read (zero extra fetches beyond map tiles).
      if (attempts <= 4) {
        try {
          const n = 2 ** 18;
          const tx = Math.floor(((maneuver.lon + 180) / 360) * n);
          const sl = Math.sin(Math.max(-85.05, Math.min(85.05, maneuver.lat)) * Math.PI / 180);
          const ty = Math.floor((0.5 - Math.log((1 + sl) / (1 - sl)) / (4 * Math.PI)) * n);
          getTileOrAncestor('ESRI_SAT', 18, tx, ty, false, false);
          getTileOrAncestor('ESRI_SAT', 17, tx >> 1, ty >> 1, false, false);
          getTileOrAncestor('ESRI_SAT', 16, tx >> 2, ty >> 2, false, false);
          getTileOrAncestor('USGS_IMAGERY', 16, tx >> 2, ty >> 2, false, false);
        } catch { /* best effort */ }
      }
    };
    tryAnalyze();
    const unsub = subscribeTileRepaint(tryAnalyze);
    const timer = window.setInterval(tryAnalyze, 1600);
    return () => { cancelled = true; unsub(); window.clearInterval(timer); };
  }, [infoOpen, maneuver.lat, maneuver.lon, approachBearing, maneuver.stepIndex]);
  const guide = useMemo(() => buildJunctionGuide(route, maneuver), [route, maneuver]);
  const cohesiveSpec = useMemo(() => buildCohesiveLaneSpec(maneuver, route), [maneuver, route]);
  const freshness = useMemo(() => cohesiveSpec?.freshness ?? evaluateLaneFreshness(maneuver, route), [cohesiveSpec, maneuver, route]);
  const layout = cohesiveSpec?.layout ?? null;
  // Counts shown here must be the same layout the big map draws. A rejected layout is not a lane count.
  const count = layout?.count;
  const total = maneuver.laneEvidence === 'OSM_WAY' ? maneuver.lanesTotal : undefined;
  const label = maneuverLabel(maneuver);
  const TurnIcon = maneuver.turnType.includes('LEFT') ? CornerUpLeft : maneuver.turnType.includes('RIGHT') ? CornerUpRight : ArrowUp;
  useEffect(() => setInfoOpen(false), [maneuver.stepIndex, maneuver.approachWayId]);
  return (
    <div className={`px-2.5 ${compact ? 'py-1.5' : 'py-2'} bg-zinc-950`} data-jcv-lanes data-jcv-freshness={freshness.tier} onKeyDown={e => { if (e.key === 'Escape') setInfoOpen(false); }}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 flex-wrap">
          <strong className="text-[10px] font-black tracking-[0.09em] text-emerald-300">{hasMarks ? 'OSM LANE MARKINGS' : lanes.length ? 'OSM LANE COUNT' : 'ROUTE GUIDANCE'}</strong>
          <span className="text-[9px] font-mono text-zinc-400" title={freshness.label}>
            {hasMarks
              ? (freshness.tier === 'STALE' ? 'Mapped · stale date' : freshness.surveyDateIso ? `Mapped · ${freshness.surveyDateIso}` : 'Mapped approach')
              : lanes.length ? 'No mapped arrows' : 'No recorded markings'}
          </span>
          {!hasMarks && preview && (
            <span className="rounded border border-amber-500/70 px-1 py-px text-[7px] font-black tracking-wider text-amber-300">ROUTE PREVIEW</span>
          )}
        </div>
        <button type="button" aria-label="Lane guidance information" aria-controls={infoId} aria-expanded={infoOpen} onClick={() => setInfoOpen(v => !v)} className="grid h-6 w-6 shrink-0 place-items-center rounded-full border border-zinc-600 bg-zinc-900 text-zinc-300 hover:text-white focus-visible:outline-2 focus-visible:outline-emerald-400"><Info className="h-3.5 w-3.5" /></button>
      </div>
      {lanes.length > 0 ? <>
        <ol className='watch-scroll mt-1.5 flex gap-1 overflow-x-auto pb-0.5' aria-label="Lane markings from left to right in travel direction">
          {lanes.map((lane, idx) => <li title={lane.destination ? `${lane.description} · ${lane.destination}` : lane.description} aria-label={`Lane ${idx + 1}: ${lane.description}${lane.active ? ' (recorded arrow matches this turn)' : ''}`} key={idx} data-jcv-lane-active={lane.active ? 'true' : undefined} className={`min-w-9 flex-1 rounded-md border px-1 py-2 text-center ${lane.active ? 'border-amber-300 bg-amber-400 text-black' : lane.indications.length ? 'border-emerald-600/60 bg-emerald-950/80 text-emerald-100' : 'border-zinc-700 bg-zinc-900 text-zinc-400'}`}>
            {lane.destination && <div className={`mb-1 text-[7px] font-bold leading-tight ${lane.active ? 'text-black' : 'text-emerald-200'}`}>{lane.destination}</div>}
            <div className="whitespace-nowrap text-[20px] font-black leading-none">{lane.symbol}{lane.unknown && lane.indications.length ? ' ?' : ''}</div>
            <div className={`mt-1 text-[7px] font-mono ${lane.active ? 'text-black/70' : 'text-zinc-400'}`}>{idx + 1}</div>
          </li>)}
        </ol>
        <p className="mt-1 text-[8px] text-zinc-400">{hasMarks ? 'Left to right · amber = mapped arrow matches this turn, not a required lane' : 'Mapped lane count only · no arrows or lane assignments'}</p>
      </> : preview ? (
        <div className="mt-1.5" data-jcv-fallback data-jcv-maneuver-cards>
            <div className={`grid ${preview.side === 'LEFT' || preview.side === 'UTURN' || preview.side === 'RIGHT' ? 'grid-cols-2' : 'grid-cols-1'} items-center gap-2`} aria-label="Planned maneuver, not a lane selection">
              {(preview.side === 'LEFT' || preview.side === 'UTURN') && (
                <div className="rounded-md border border-amber-500/70 bg-amber-950/70 px-2 py-2 text-center text-amber-200">
                  <div className="text-[22px] font-black leading-none">{preview.symbol}</div>
                  <div className="mt-1 text-[7px] font-mono">{preview.direction}</div>
                </div>
              )}
              {(preview.side === 'LEFT' || preview.side === 'UTURN') && <div className="h-full" />}
              {preview.side === 'RIGHT' && <div className="h-full" />}
              {preview.side === 'RIGHT' && (
                <div className="rounded-md border border-amber-500/70 bg-amber-950/70 px-2 py-2 text-center text-amber-200">
                  <div className="text-[22px] font-black leading-none">{preview.symbol}</div>
                  <div className="mt-1 text-[7px] font-mono">{preview.direction}</div>
                </div>
              )}
              {preview.side !== 'LEFT' && preview.side !== 'UTURN' && preview.side !== 'RIGHT' && (
                <div className="rounded-md border border-amber-500/70 bg-amber-950/70 px-3 py-2 text-center text-amber-200">
                  <div className="text-[22px] font-black leading-none">{preview.symbol}</div>
                  <div className="mt-1 text-[7px] font-mono">{preview.direction}</div>
                </div>
              )}
            </div>
          <p className="mt-1.5 text-[10px] font-bold leading-snug text-amber-200">{preview.label}</p>
          <p className="mt-0.5 text-[8.5px] leading-snug text-zinc-400">{maneuver.roadName} · {count ? `${count} mapped lanes · arrows unmapped (no lane assignment)` : 'No lane assignment'}</p>

        </div>
      ) : <div className={`mt-1 flex items-center gap-2 ${compact ? 'min-h-9' : 'min-h-[88px]'}`} data-jcv-fallback>
        <div className={`${compact ? 'hidden' : 'w-[48%]'} shrink-0 rounded-lg border border-emerald-500/15 bg-[#0d211c]`}>
          {guide ? <svg viewBox="0 0 144 96" className="block h-[88px] w-full" role="img" aria-label={`${label}: planned route path, not lane positions`}>
            <path d={guide.path} stroke="#27463c" strokeWidth="13" strokeLinecap="round" strokeLinejoin="round" fill="none" />
            <path d={guide.path} stroke="#7bf2bd" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
            <circle cx={guide.start[0]} cy={guide.start[1]} r="3.8" fill="#fff" />
            <circle cx={guide.entry[0]} cy={guide.entry[1]} r="3" fill="#fcd34d" stroke="#0d211c" strokeWidth="1.5" />
            <polygon points={guide.arrow} fill="#fff" />
          </svg> : <div className="grid h-[88px] place-items-center"><TurnIcon className="h-10 w-10 text-emerald-200" aria-label={label} /></div>}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-[14px] font-extrabold leading-tight text-white">{label}</p>
          <p className="mt-1 break-words text-[9px] leading-snug text-zinc-300">{maneuver.roadName}</p>
          <span className={`${compact ? 'hidden' : 'inline-block'} mt-1.5 rounded border border-zinc-600/70 px-1 py-0.5 text-[7px] font-mono text-zinc-400`}>ROUTE PATH</span>

        </div>
      </div>}
            {infoOpen && <div id={infoId} role="region" aria-label="Lane guidance details" className="watch-scroll absolute left-2 right-2 top-16 bottom-2 z-30 max-h-40 overflow-y-auto rounded-md border border-sky-700 bg-slate-950 p-2 text-[9px] leading-relaxed text-sky-100 shadow-xl">
        <p>{hasMarks ? 'Arrows reproduce recorded OSM markings in the travel direction. They do not prove a required lane or current legal connectivity.' : preview ? 'This diagram shows the planned maneuver, not lanes. The roundabout exit number or turn direction does not establish a legal lane.' : maneuver.laneEvidence === 'OSM_CONFLICT' ? 'OSM lane tags conflict or depend on conditions. The graphic follows the route, not a lane.' : 'Lane positions are not supplied for this approach. The graphic follows the route; it is not a lane assignment. A turn or roundabout exit alone does not establish which lane is legal.'}</p>
        {count ? <p className="mt-1">OSM records {count} lanes in this direction.</p> : total ? <p className="mt-1">OSM records {total} lanes across both directions, not a directional count.</p> : null}
        <p className="mt-1" data-jcv-freshness-detail>{freshness.label}. Recorded tags are not a live field survey.</p>
        {aerialObs && <p className="mt-1 text-sky-300" data-jcv-aerial-obs>Lab aerial estimate: about {aerialObs.estimatedLanes} lanes from {aerialObs.pavedWidthM} m of apparent roadway. Not used to draw lane positions or select a lane.</p>}
        <p className="mt-1">Follow the actual signs and markings. Map data and imagery may be outdated.</p>
        {maneuver.approachWayId && <a className="mt-1 inline-block text-emerald-200 underline" href={`https://www.openstreetmap.org/way/${maneuver.approachWayId}`} target="_blank" rel="noreferrer">OpenStreetMap way {maneuver.approachWayId} ↗</a>}
      </div>}
    </div>
  );
}


const mercatorTileY = (lat: number, n: number) =>
  ((1 - Math.asinh(Math.tan((Math.min(85.051, Math.max(-85.051, lat)) * Math.PI) / 180)) / Math.PI) * n) / 2;

/** Heading-up map of the actual maneuver; no made-up roundabout ring or lane count. */
function JunctionRealView({ route, maneuver, lowRam, expanded }: { route: ComputedRoute; maneuver: RouteManeuver; lowRam: boolean; expanded: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [coverage, setCoverage] = useState('Loading aerial…');
  const guide = useMemo(() => buildJunctionGuide(route, maneuver), [route, maneuver]);
  const approach = useMemo(() => laneApproachPoints(route, maneuver), [route, maneuver]);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !guide) return;
    let stopped = false, scheduled: ReturnType<typeof setTimeout> | undefined, lastDraw = -Infinity;
    let overlay: RoadOverlay | null = null;
    const controller = new AbortController();
    const lat = maneuver.lat, lon = maneuver.lon;
    const heading = guide.heading * Math.PI / 180, cs = Math.cos(heading), sn = Math.sin(heading);
    const centerX = (lon + 180) / 360, centerY = mercatorTileY(lat, 1);
    const normalized = guide.points.map(([la, lo]) => {
      const dx = (lo + 180) / 360 - centerX, dy = mercatorTileY(la, 1) - centerY;
      return [dx * cs + dy * sn, -dx * sn + dy * cs] as [number, number];
    });
    const xMin = Math.min(0, ...normalized.map(p => p[0])), xMax = Math.max(0, ...normalized.map(p => p[0]));
    const yMin = Math.min(0, ...normalized.map(p => p[1])), yMax = Math.max(0, ...normalized.map(p => p[1]));
    const draw = () => {
      scheduled = undefined;
      if (stopped || document.hidden) return;
      const w = Math.round(canvas.clientWidth), h = Math.round(canvas.clientHeight);
      if (w < 2 || h < 2) return;
      lastDraw = performance.now();
      const dpr = lowRam ? 1 : Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const scale = Math.min((w - 30) / Math.max(0.0000018, xMax - xMin), (h - 42) / Math.max(0.0000018, yMax - yMin));
      const cx = w / 2 - (xMin + xMax) * 0.5 * scale, cy = h / 2 - (yMin + yMax) * 0.5 * scale;
      const radius = Math.hypot(w, h) * 0.72 / scale;
      let z = Math.max(13, Math.min(lowRam ? 17 : 19, Math.round(Math.log2(scale * dpr / 256))));
      let n = 2 ** z;
      const tileBounds = () => [Math.floor((centerX - radius) * n), Math.floor((centerX + radius) * n), Math.max(0, Math.floor((centerY - radius) * n)), Math.min(n - 1, Math.floor((centerY + radius) * n))];
      let [x0, x1, y0, y1] = tileBounds();
      while ((x1 - x0 + 1) * (y1 - y0 + 1) > (lowRam ? 12 : 24) && z > 0) { n = 2 ** --z; [x0, x1, y0, y1] = tileBounds(); }
      const jobs: [number, number][] = [];
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) jobs.push([x, y]);
      const score = ([x, y]: [number, number]) => Math.hypot(x + 0.5 - centerX * n, y + 0.5 - centerY * n);
      jobs.sort((a,b) => score(a) - score(b));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#101e20'; ctx.fillRect(0, 0, w, h);
      ctx.save(); ctx.translate(cx, cy); ctx.rotate(-heading);
      let available = 0, exact = 0, usedTopo = false, usedUsgsAerial = false;
      const online = typeof navigator === 'undefined' || navigator.onLine !== false;
      const tilePx = scale / n;
      for (const [x,y] of jobs) {
        const esriTile = online ? getTileOrAncestor('ESRI_SAT', z, x, y, lowRam, !lowRam) : null;
        const coarseTile = (source: 'USGS_IMAGERY' | 'USGS_TOPO') => {
          const shift = Math.max(0, z - 16), nChild = 1 << shift, parentX = x >> shift, parentY = y >> shift;
          const p = getTileOrAncestor(source, z - shift, parentX, parentY, lowRam, !lowRam);
          if (!p || !shift) return p;
          // Crop the correct child quadrant. Repeating the whole parent at every child made textures slide at high zoom.
          return { ...p, sx: p.sx + p.sw * (x - parentX * nChild) / nChild, sy: p.sy + p.sh * (y - parentY * nChild) / nChild,
            sw: p.sw / nChild, sh: p.sh / nChild, overzoom: p.overzoom + shift };
        };
        const usgsAir = !esriTile ? coarseTile('USGS_IMAGERY') : null;
        const satTile = esriTile ?? usgsAir;
        const tile = satTile ?? coarseTile('USGS_TOPO');
        if (!tile) continue;
        if (usgsAir) usedUsgsAerial = true;
        if (!satTile) usedTopo = true;
        available++; if (!tile.overzoom && satTile) exact++;
        ctx.drawImage(tile.img, tile.sx, tile.sy, tile.sw, tile.sh, (x / n - centerX) * scale, (y / n - centerY) * scale, tilePx + 0.35, tilePx + 0.35);
      }
      const point = (lat: number, lon: number) => [((lon + 180) / 360 - centerX) * scale, (mercatorTileY(lat, 1) - centerY) * scale] as [number, number];
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      if (overlay) {
        ctx.beginPath();
        for (const line of overlay.lines) if (line.osmId > 0) {
          for (let i = 0; i < line.points.length; i += 2) { const [x,y] = point(line.points[i], line.points[i + 1]); if (!i) ctx.moveTo(x,y); else ctx.lineTo(x,y); }
        }
        ctx.strokeStyle = available ? '#f4f7f8a0' : '#5f7878'; ctx.lineWidth = 2; ctx.stroke();
      }
      ctx.beginPath();
      guide.points.forEach(([la,lo], i) => { const [x,y] = point(la,lo); if (!i) ctx.moveTo(x,y); else ctx.lineTo(x,y); });
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 6.5; ctx.stroke();
      ctx.strokeStyle = '#e11d9a'; ctx.lineWidth = 3.8; ctx.stroke();
      const laneLayout = jcvLaneLayout(maneuver);
      if (laneLayout && approach.length >= 2) {
        const offsetLine = (offsetM: number) => {
          ctx.beginPath();
          for (let i = 0; i < approach.length; i++) {
            const [x, y] = point(...offsetLanePoint(approach, i, offsetM));
            if (!i) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          }
        };
        ctx.save();
        ctx.setLineDash([5, 7]);
        ctx.strokeStyle = 'rgba(248,250,252,0.72)';
        ctx.lineWidth = 1.15;
        for (let d = 0; d <= laneLayout.count; d++) { offsetLine(laneDividerOffsetM(d, laneLayout)); ctx.stroke(); }
        const active = activeLaneIndices(maneuver);
        if (active.length) {
          ctx.strokeStyle = 'rgba(251,191,36,0.95)';
          ctx.lineWidth = 2.4;
          ctx.setLineDash([7, 7]);
          for (const li of active) { offsetLine(laneCentreOffsetM(li, laneLayout)); ctx.stroke(); }
        }
        ctx.restore();
      }
      const first = point(...guide.points[0]);
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(first[0],first[1],3.3,0,Math.PI*2); ctx.fill();
      const end = point(...guide.points.at(-1)!);
      const prior = [...guide.points].reverse().map(p => point(...p)).find(p => Math.hypot(end[0]-p[0],end[1]-p[1]) > 7) ?? first;
      ctx.save();ctx.translate(end[0],end[1]);ctx.rotate(Math.atan2(end[1]-prior[1],end[0]-prior[0]));
      ctx.fillStyle = '#fff';ctx.beginPath();ctx.moveTo(3,0);ctx.lineTo(-6,-4);ctx.lineTo(-4,0);ctx.lineTo(-6,4);ctx.closePath();ctx.fill();ctx.restore();
      ctx.restore();
      setCoverage(
        exact === jobs.length
          ? (usedUsgsAerial ? 'USGS Aerial · OSM geometry' : '© Esri · OSM geometry')
          : available
            ? (usedTopo ? '© USGS Topo · OSM geometry' : usedUsgsAerial ? 'USGS Aerial · OSM geometry' : '© Esri · partial detail · OSM')
            : 'OSM geometry · aerial unavailable'
      );
    };
    const schedule = () => { if (!stopped && !scheduled) scheduled = setTimeout(draw, Math.max(0, 180 - (performance.now() - lastDraw))); };
    const unsubscribe = subscribeTileRepaint(schedule);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
    observer?.observe(canvas);
    const [west,south,east,north] = guide.bounds;
    void loadRoadOverlay([west - 0.001, south - 0.001, east + 0.001, north + 0.001], lowRam, false, controller.signal).then(data => { if (!stopped) { overlay = data; schedule(); } }).catch(() => undefined);
    document.addEventListener('visibilitychange', schedule); schedule();
    return () => { stopped = true; clearTimeout(scheduled); observer?.disconnect(); unsubscribe(); controller.abort(); document.removeEventListener('visibilitychange', schedule); };
  }, [guide, route, maneuver, lowRam, approach]);
  return <div className={`relative grow bg-zinc-900 ${expanded ? 'min-h-[152px]' : 'min-h-[120px]'}`} data-jcv-picture>
    <canvas ref={ref} className="absolute inset-0 h-full w-full" aria-label="Heading-up route through the mapped junction" />
    <span className="absolute left-1 top-1 rounded bg-black/80 px-1 text-[8px] text-white"><span className="inline-block" style={{ transform: `rotate(${-(guide?.heading ?? 0)}deg)` }}>↑</span> N</span>
    {maneuver.jcvKind === 'ROUNDABOUT' && <span className="absolute right-1 top-1 rounded bg-emerald-700/95 px-1.5 py-0.5 text-[8px] font-bold text-white">{roundaboutDirection(maneuver, route).symbol} {maneuver.roundaboutExit ? `${ord(maneuver.roundaboutExit).toUpperCase()} EXIT · ${roundaboutDirection(maneuver, route).sense}` : `ROUNDABOUT · ${roundaboutDirection(maneuver, route).sense}`}</span>}
    <span className="absolute bottom-0 right-0 bg-black/80 px-1 text-[7px] text-zinc-200">{coverage}</span>
  </div>;
}

export function JunctionViewPanel({
  maneuver,
  nextAfterManeuver,
  route,
  distKm,
  units,
  mapTheme,
  isSeries6LowRam = false,
  expanded = false,
  sizePct = 80,
  remainingSec,
  pinned,
  onToggleExpand,
  onTogglePin,
  onClose,
}: JunctionViewPanelProps) {
  const [showMap, setShowMap] = useState<boolean | null>(null);
  const liveManeuver = maneuver;

  const aod = mapTheme === 'AOD_PHOSPHOR';
  const hasGeometry = !!liveManeuver.junctionGeometry && !!route && route.pointCount > 1;
  const isRoundabout = liveManeuver.jcvKind === 'ROUNDABOUT';
  const hasSign =
    (liveManeuver.signSource === 'OSM_DESTINATION' && liveManeuver.signboardDest) ||
    (liveManeuver.signSource === 'OSM_EXIT' && liveManeuver.exitRef);
  const showSign = hasGeometry && hasSign;
  const then =
    hasGeometry &&
    nextAfterManeuver &&
    nextAfterManeuver.turnType !== 'ARRIVE' &&
    nextAfterManeuver.cumulativeDistanceKm > (liveManeuver.roundaboutEndKm ?? liveManeuver.cumulativeDistanceKm) + 0.01 &&
    nextAfterManeuver.cumulativeDistanceKm - liveManeuver.cumulativeDistanceKm <= 0.5
      ? nextAfterManeuver
      : null;
  const button = 'grid place-items-center p-1.5 min-w-6 rounded bg-zinc-800 text-zinc-200';
  const showRealView = hasGeometry && !aod && (showMap ?? (expanded || isRoundabout));

  return (
    <section
      data-jcv
      data-map-occluder
      data-jcv-approach={liveManeuver.approachWayId ? `${liveManeuver.approachWayId}:${liveManeuver.approachDirection}` : undefined}
      data-jcv-size={expanded ? `${Math.max(75, Math.min(85, sizePct))}` : 'compact'}
      className={`relative flex min-h-0 flex-col rounded-xl border-2 bg-zinc-950 shadow-xl ${
        expanded ? 'max-h-full overflow-y-auto watch-scroll' : 'overflow-hidden'
      } ${mapTheme === 'NVG_RED' ? 'border-red-500/75' : 'border-emerald-400/75'}`}
      style={expanded ? { height: `${Math.max(75, Math.min(85, sizePct))}%`, maxHeight: '100%' } : undefined}
      aria-label="Junction view"
    >
      <div className="flex items-center justify-between gap-1 px-2 py-1 border-b border-zinc-800/80">
        <div className="flex items-center gap-1.5 text-[10px] font-bold min-w-0">
          <span className="rounded bg-emerald-600 px-1.5 py-0.5 text-white shrink-0">JCV</span>
          <span className="whitespace-nowrap tabular-nums text-amber-300">{fmtDist(Math.max(0, distKm), units)}</span>
          {liveManeuver.shieldRef && (
            <span className="rounded bg-blue-900/90 border border-white/60 px-1 py-0.2 text-[8px] font-black text-white shrink-0 no-trunc max-w-[52px]">{liveManeuver.shieldRef}</span>
          )}
          {liveManeuver.exitRef && liveManeuver.signSource === 'OSM_EXIT' && (
            <span className="rounded bg-yellow-300 px-1 py-0.2 text-[8px] font-black text-black shrink-0">EX {liveManeuver.exitRef}</span>
          )}
          {isRoundabout && (
            <span className="rounded bg-teal-900/90 border border-teal-500/50 px-1 py-0.2 text-[8px] font-black text-teal-200 shrink-0">
              {roundaboutDirection(liveManeuver, route).symbol} {liveManeuver.roundaboutExit ? `${ord(liveManeuver.roundaboutExit)} EXIT` : 'ROUNDABOUT'} · {roundaboutDirection(liveManeuver, route).sense}
            </span>
          )}
          {remainingSec !== undefined && !pinned && <span className="font-mono text-[7px] text-zinc-400">{Math.max(0, Math.ceil(remainingSec))}s</span>}
        </div>
        <div className="flex shrink-0 gap-0.5">
          {hasGeometry && !aod && (
            <button
              onClick={() => setShowMap(v => !(v ?? (expanded || isRoundabout)))}
              aria-pressed={showRealView}
              aria-label="Toggle aerial junction map"
              title="Toggle RealView blown-up junction geometry & aerial imagery"
              className={`${button} ${showRealView ? '!bg-sky-500 !text-black' : ''}`}
            >
              <Map className="h-3 w-3" />
            </button>
          )}
          {onTogglePin && (
            <button onClick={onTogglePin} aria-pressed={pinned} aria-label={pinned ? 'Unpin junction view' : 'Pin junction view'} className={`${button} ${pinned ? '!bg-amber-400 !text-black' : ''}`}>
              <Pin className="h-3 w-3" />
            </button>
          )}
          {onToggleExpand && (
            <button onClick={() => { setShowMap(null); onToggleExpand(); }} aria-label={expanded ? 'Shrink junction view' : 'Expand junction view'} className={button}>
              {expanded ? <Minimize2 className="h-3 w-3" /> : <Maximize2 className="h-3 w-3" />}
            </button>
          )}
          {onClose && (
            <button onClick={onClose} aria-label="Close junction view" className={button}>
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>
      <div className="h-0.5 shrink-0 bg-zinc-800">
        <div className="h-full bg-amber-400" style={{ width: `${Math.max(0, Math.min(100, (1 - distKm) * 100))}%` }} />
      </div>

      {/* Primary content: real surveyed OSM lane markings (anchored on top even in blown-up RealView) */}
      <LaneAssistStrip maneuver={liveManeuver} route={route} compact={showRealView} />

      {showSign && <p className="mx-2 mb-1.5 rounded border border-emerald-500/55 bg-emerald-950 p-1.5 text-[9px] text-emerald-100">
        <span className="mr-1 font-bold">Mapped sign:</span>{liveManeuver.exitRef ? `Exit ${liveManeuver.exitRef} ` : ''}{liveManeuver.signboardDest}
      </p>}

      {showRealView && route && <JunctionRealView route={route} maneuver={liveManeuver} lowRam={isSeries6LowRam} expanded={expanded} />}

      {then && (
        <p className="border-t border-zinc-800 px-2 py-1 text-[8px] text-zinc-300">
          <span className="font-black text-amber-300">THEN</span> {then.instruction} · {fmtDist(then.cumulativeDistanceKm - liveManeuver.cumulativeDistanceKm, units)}
        </p>
      )}
    </section>
  );
}
