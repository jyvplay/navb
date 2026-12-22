import React, { useEffect, useRef, useState } from 'react';
import { ArrowUp, ArrowUpLeft, ArrowUpRight, CornerUpLeft, CornerUpRight, RotateCcw, Map, Route, LocateFixed, Ellipsis, X, CornerDownRight, Layers, Mountain, FlaskConical, Gauge, Play, Pause, Navigation, Settings2, Plus, Minus, Check, Flag } from 'lucide-react';
import type { ComputedRoute, NavProgress, RouteManeuver } from '../types/navigation';
import type { UpcomingCornerAdvisory } from '../engine/watchTelemetryLab';
import { lateralGAtSpeed } from '../engine/watchTelemetryLab';
import { buildCohesiveLaneSpec } from '../engine/laneGeometry';
import { decodeTurnMarkings } from '../engine/osmEvidence';
import { buildJunctionGuide } from '../engine/junctionGuide';
import { fmtDist, fmtDuration, fmtSpeed, speedUnit, type Units } from '../utils/format';
import { DISPLAY_FPS_CAPS, type DisplayFpsCap } from '../engine/powerGovernor';

type Panel = 'menu' | 'corner' | 'junction' | 'display' | null;
export interface WristHudProps {
  route: ComputedRoute | null; progress: NavProgress | null; maneuver: RouteManeuver | null;
  speedMps: number | null; source: 'Demo' | 'GPS' | 'Estimated' | 'No GPS'; units: Units;
  corner: UpcomingCornerAdvisory | null; targetG: number; fps: DisplayFpsCap;
  simulation: boolean; paused: boolean; active: boolean; pending: boolean; is3d: boolean; aod: boolean;
  onFps: (fps: DisplayFpsCap) => void; onPlan: () => void; onMaps: () => void;
  onTrek: () => void; onLab: () => void; onSettings: () => void; onLocate: () => void;
  onView: () => void; onZoom: (factor: number) => void; onDemo: () => void; onStop: () => void;
  onNavigate: () => void; onAdvanced: () => void; onPanel: (open: boolean) => void;
  selectedPlace?: string; onPlace: () => void;
}
const arrows = { START: Navigation, ARRIVE: Flag, LEFT: CornerUpLeft, RIGHT: CornerUpRight, SLIGHT_LEFT: ArrowUpLeft, SLIGHT_RIGHT: ArrowUpRight, UTURN: RotateCcw, STRAIGHT: ArrowUp };
const marks: Record<string, string> = { through: '↑', left: '↰', right: '↱', slight_left: '↖', slight_right: '↗', sharp_left: '←', sharp_right: '→', reverse: '↶', merge_to_left: '↖', merge_to_right: '↗' };

/** One glance, one panel. The legacy multi-overlay HUD is never mounted alongside this view. */
export function WristHud(p: WristHudProps) {
  const [panel, setPanel] = useState<Panel>(null);
  const [actualFps, setActualFps] = useState<number | null>(null);
  const [support, setSupport] = useState({ cache: false, worker: false, persisted: false });
  const root = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => { p.onPanel(panel !== null); if (panel) close.current?.focus(); return () => p.onPanel(false); }, [panel, p.onPanel]);
  useEffect(() => {
    const sample = () => {
      const canvas = root.current?.closest('.watch-ui')?.querySelector<HTMLCanvasElement>('canvas[data-actual-fps]');
      const value = canvas?.dataset.actualFps;
      if (value) setActualFps(Number(value));
    };
    sample(); const timer = setInterval(sample, 1000); return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    const state = { cache: typeof caches !== 'undefined', worker: !!navigator.serviceWorker?.controller, persisted: false };
    setSupport(state);
    void navigator.storage?.persisted?.().then(persisted => setSupport({ ...state, persisted })).catch(() => {});
  }, [panel]);
  const act = (fn: () => void) => { setPanel(null); fn(); };
  const Arrow = p.maneuver ? arrows[p.maneuver.turnType as keyof typeof arrows] ?? ArrowUp : Navigation;
  const remaining = p.progress?.remainingKm ?? p.route?.totalDistanceKm;
  const eta = p.progress?.etaMin ?? p.route?.totalDurationMin;
  const speed = p.speedMps != null && Number.isFinite(p.speedMps) && p.speedMps >= 0 ? p.speedMps : null;
  const g = lateralGAtSpeed(speed, p.corner?.radiusM ?? null);
  const laneSpec = buildCohesiveLaneSpec(p.maneuver, p.route);
  const guide = p.maneuver ? buildJunctionGuide(p.route, p.maneuver) : null;
  const laneMarks = decodeTurnMarkings(p.maneuver?.turnLanes);
  const title = panel === 'corner' ? 'Next bend' : panel === 'junction' ? 'Junction' : panel === 'display' ? 'Display' : 'Tools';
  return <div ref={root} className={`wrist-hud${p.aod ? ' wrist-aod' : ''}`} data-wrist-hud onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setPanel(null); } }}>
    {!panel && <>
      <div className="wrist-status"><span><i className={p.source === 'GPS' ? 'live' : ''} />{p.source}</span>{p.simulation && <button aria-label={p.paused ? 'Resume demo' : 'Pause demo'} onClick={p.onDemo}>{p.paused ? <Play size={13} /> : <Pause size={13} />}</button>}<span className="wrist-mode">{p.route?.profile === 'TOPO_TREK' ? 'Trek' : 'Auto'}</span><button type="button" onClick={p.onAdvanced} className="wrist-instrument-switch" aria-label="Switch to Full Runtime HUD" title="Full controls"><Settings2 size={12} /></button></div>
      <button className="wrist-turn" aria-label={p.selectedPlace ? `Selected place: ${p.selectedPlace}` : 'Open junction details'} onClick={() => p.selectedPlace ? p.onPlace() : p.route ? setPanel('junction') : p.onPlan()}>
        <span className="wrist-turn-arrow"><Arrow size={25} strokeWidth={2.5} /></span>
        <span className="wrist-turn-copy"><b>{p.selectedPlace ? 'Place' : p.pending ? 'Route ready' : p.progress?.arrived ? 'Arrived' : p.progress ? fmtDist(p.progress.distToNextKm, p.units) : p.route ? fmtDist(p.route.totalDistanceKm, p.units) : 'Where to?'}</b><span>{p.selectedPlace || p.maneuver?.roadName || p.route?.destLabel || 'Plan a route'}</span></span>
        <span className="wrist-turn-more">›</span>
      </button>
      <div className="wrist-bottom">
        <div className="wrist-summary">
          <button className="wrist-speed" onClick={() => setPanel('corner')} aria-label="Current speed and cornering model"><b>{speed === null ? '—' : fmtSpeed(speed, p.units)}</b><span>{speedUnit(p.units)}</span><CornerDownRight size={15} /></button>
          <span className="wrist-trip">{remaining != null && <b>{fmtDist(remaining, p.units)}</b>}<span>{eta != null ? fmtDuration(eta) : 'No route'}</span></span>
        </div>

         <nav className="wrist-dock" aria-label="Watch controls"><button aria-label="Plan route" onClick={p.onPlan}><Route /></button><button aria-label="Recenter map" onClick={p.onLocate}><LocateFixed /></button><button aria-label="Open watch tools" onClick={() => setPanel('menu')}><Ellipsis /></button></nav>
        <a className="wrist-credit" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" aria-label="Map credits: OpenStreetMap, Esri, Maxar, Earthstar, USGS">© OSM · Esri · USGS</a>
      </div>
    </>}
    {panel && <section className="wrist-sheet" role="dialog" aria-modal="true" aria-label={title} data-wrist-panel={panel}>
      <header><span>{title}</span><button ref={close} aria-label="Close details" onClick={() => setPanel(null)}><X size={19} /></button></header>
      <div className="wrist-sheet-body">
        {panel === 'corner' && <>
          <div className="wrist-eyebrow">{p.corner?.aheadMeters != null ? `${fmtDist(p.corner.aheadMeters / 1000, p.units)} ahead` : 'No mapped bend'}{p.corner?.radiusM != null ? ` · R ${Math.round(p.corner.radiusM)} m` : ''}</div>
          <div className="wrist-metric-pair"><div><span>{p.source === 'Demo' ? 'Demo speed' : 'Speed'}</span><b data-corner-now-speed>{speed === null ? '—' : fmtSpeed(speed, p.units)}</b><small>{speedUnit(p.units)}</small></div><div><span>g at this bend</span><b data-corner-now-g>{g === null ? '—' : g.toFixed(2)}</b><small>calculated, not sensed</small></div></div>
          <div className="wrist-corner-model"><span>Comfort model</span><b>{p.corner?.advisorySpeedMps != null ? `${fmtSpeed(p.corner.advisorySpeedMps, p.units)} ${speedUnit(p.units)}` : '—'}</b></div>
          <p className="wrist-note">Model only · not a safe-speed limit.</p>
          <details><summary>How it works</summary><p>g = v² / (R × 9.80665). Uses your {p.source === 'Demo' ? 'simulated' : 'reported'} speed and the upcoming mapped bend, not measured body acceleration. The comfort input is {p.targetG.toFixed(2)}g. Banking, grip, weather and road signs are not measured.</p></details>
          <button className="wrist-text-action" onClick={() => act(p.onSettings)}>Vehicle settings <Settings2 size={14} /></button>
        </>}
        {panel === 'junction' && <>
          <div className="wrist-junction-title"><Arrow size={30} /><div><b>{p.progress ? fmtDist(p.progress.distToNextKm, p.units) : 'Route'}</b><span>{p.maneuver?.roadName || p.route?.destLabel}</span></div></div>
          {guide && <svg className="wrist-junction-path" viewBox="0 0 144 96" role="img" aria-label="Planned route through the junction"><path d={guide.path} stroke="#263f36" strokeWidth="15" fill="none" strokeLinecap="round" strokeLinejoin="round" /><path d={guide.path} stroke="#c6f287" strokeWidth="4.5" fill="none" strokeLinecap="round" strokeLinejoin="round" /><polygon points={guide.arrow} fill="white" /></svg>}
          {laneSpec ? <><div className="wrist-lanes">{laneSpec.centreOffsetsM.map((_, i) => <span key={i} className={laneSpec.activeIndices.includes(i) ? 'active' : ''}>{laneMarks[i]?.indications.map(v => marks[v] || '?').join('') || '—'}</span>)}</div><p className="wrist-note">Mapped markings · follow signs.</p><details><summary>Source & date</summary><p>{laneSpec.freshness.label}. An OSM edit is not a field survey. Same approach model as the large map.</p></details></> : <p className="wrist-note">Route path · lanes unmapped.</p>}
          {p.pending && <div className="wrist-start-actions"><button onClick={() => act(p.onNavigate)}><Navigation size={15} /> GPS</button><button onClick={() => act(p.onDemo)}><Play size={15} /> Demo</button></div>}
        </>}
        {panel === 'menu' && <>
          <div className="wrist-action-grid">{[
            { icon: Route, label: 'Route', run: p.onPlan }, { icon: Map, label: 'Maps', run: p.onMaps },
            { icon: CornerDownRight, label: 'Corner', panel: 'corner' as Panel }, { icon: Gauge, label: 'Display', panel: 'display' as Panel },
            { icon: Mountain, label: 'Trek', run: p.onTrek }, { icon: FlaskConical, label: 'Lab', run: p.onLab },
            { icon: Layers, label: p.is3d ? '2D' : '3D', run: p.onView }, { icon: p.simulation && !p.paused ? Pause : Play, label: p.simulation ? (p.paused ? 'Resume' : 'Pause') : 'Demo', run: p.onDemo },
          ].map(a => <button key={a.label} onClick={() => a.panel ? setPanel(a.panel) : act(a.run!)}><a.icon size={21} /><span>{a.label}</span></button>)}</div>
          <div className="wrist-zoom"><button aria-label="Zoom in" onClick={() => p.onZoom(0.8)}><Plus size={20} /></button><span>Zoom</span><button aria-label="Zoom out" onClick={() => p.onZoom(1.25)}><Minus size={20} /></button></div>
          {p.active && <button className="wrist-text-action" onClick={() => act(p.onStop)}>End navigation</button>}
          <details><summary>Advanced</summary><button className="wrist-text-action" onClick={() => act(p.onAdvanced)}>Detailed workbench HUD</button><button className="wrist-text-action" onClick={() => act(p.onSettings)}>All settings</button></details>
        </>}
        {panel === 'display' && <>
          <div className="wrist-eyebrow">Animation limit</div>
          <div className="wrist-fps-options">{DISPLAY_FPS_CAPS.map(fps => <button key={fps} aria-pressed={p.fps === fps} onClick={() => p.onFps(fps)}><span>{fps} <small>fps</small></span>{p.fps === fps && <Check size={17} />}</button>)}</div>
          <p className="wrist-note">{actualFps == null ? 'Frame rate not measured yet.' : `${actualFps.toFixed(0)} fps last map sample.`} Display, scene load and low-power mode may limit this.</p>
          <details><summary>Offline on this device</summary><p>Cache API: {support.cache ? 'available' : 'unavailable'}. Offline worker: {support.worker ? 'ready' : 'not ready'}. Storage retention: {support.persisted ? 'granted' : 'not guaranteed'}. A .bin filename alone does not save a map. Download and verify it in Maps. watchOS support must be checked here, not inferred from iPhone.</p></details>
        </>}
      </div>
    </section>}
  </div>;
}
