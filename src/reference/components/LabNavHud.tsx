import React, { useState } from 'react';
import { Mountain, CloudRain, Leaf, CornerUpRight, GitCommit, X, Activity } from 'lucide-react';
import type { EcoGlideAdvisory } from '../types/navigation';
import type { GlideEvidenceSnapshot } from '../engine/glideEvidence';
import type { UpcomingCornerAdvisory } from '../engine/watchTelemetryLab';
import type { CornerInputAudit } from '../engine/skidpadEvidence';
import { INSIDE_SCOPE_EVENT, type InsideLanePotential, type InsideLineScope } from '../engine/insideLanePotential';
import { RADAR_SEVERITY_SCALE } from '../engine/weatherFx';

/**
 * Icon-only Lab dock (default collapsed) + tap-to-expand detail card.
 *
 * Default state is FOUR 26 px icon buttons in a compact horizontal dock bottom-right (above NAV/TREK/MAPS) —
 * no text pills, no full-width strips, nothing covering the route line, the
 * right-hand map rail, the bottom NAV/TREK/MAPS dock, or the 3D horizon badges.
 * Tapping an icon opens ONE small detail card (max 190 px wide) with the full
 * reading; tapping again or ✕ collapses back to icons-only.
 */
export interface LabNavHudProps {
  glideEvidence: GlideEvidenceSnapshot;
  onToggleGlideSensor: () => void | Promise<void>;
  ecoEnabled: boolean;
  eco: EcoGlideAdvisory | null;
  corner: UpcomingCornerAdvisory | null;
  cornerTargetG?: number;
  /** Live/sim speed in m/s. Values ≤ 2 m/s are treated as no current-speed reading. */
  currentSpeedMps?: number;
  /** Explicit trim/test provenance and the actual lower model input, never a fleet-average limit. */
  cornerAudit?: CornerInputAudit;
  onOpenVehicleSettings?: () => void;
  inside: InsideLanePotential | null;
  insideScope?: InsideLineScope;
  onChangeInsideScope?: (next: InsideLineScope) => void;
  horizonPeakLabel?: string;
  radarLevel: number;
  radarNear: number;
  weatherOn: boolean;
  units: 'imperial' | 'metric';
  light: boolean;
}

export const INSIDE_SCOPE_ORDER: InsideLineScope[] = ['NEXT_1MI', 'NEXT_5MI', 'NEXT_25MI', 'NEXT_50MI', 'REMAINING', 'ENTIRE_ROUTE'];
const SCOPE_KEY = 'watchnav.inside-scope.v1';

export function readInsideLineScope(): InsideLineScope {
  try {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem(SCOPE_KEY) : null;
    if (v && (INSIDE_SCOPE_ORDER as string[]).includes(v)) return v as InsideLineScope;
  } catch { /* ignore */ }
  return 'ENTIRE_ROUTE';
}

export function writeInsideLineScope(next: InsideLineScope): void {
  try { localStorage.setItem(SCOPE_KEY, next); } catch { /* ignore */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(INSIDE_SCOPE_EVENT, { detail: next }));
}

export function windowKmForScope(scope: InsideLineScope, units: 'imperial' | 'metric'): number | null {
  const mi = units === 'imperial' ? 1.609344 : 1.0;
  if (scope === 'NEXT_1MI') return 1 * mi;
  if (scope === 'NEXT_5MI') return 5 * mi;
  if (scope === 'NEXT_25MI') return 25 * mi;
  if (scope === 'NEXT_50MI') return 50 * mi;
  return null;
}

export function scopeBadgeLabel(scope: InsideLineScope, units: 'imperial' | 'metric', routeKm?: number): string {
  const u = units === 'imperial' ? 'mi' : 'km';
  if (scope === 'NEXT_1MI') return `Next 1 ${u}`;
  if (scope === 'NEXT_5MI') return `Next 5 ${u}`;
  if (scope === 'NEXT_25MI') return `Next 25 ${u}`;
  if (scope === 'NEXT_50MI') return `Next 50 ${u}`;
  if (scope === 'REMAINING') return 'Remaining';
  const tot = routeKm ? (units === 'imperial' ? `${(routeKm * 0.621371).toFixed(1)} ${u}` : `${routeKm.toFixed(1)} ${u}`) : '';
  return tot ? `All ${tot}` : 'Entire route';
}

const dist = (m: number, units: 'imperial' | 'metric'): string => {
  if (units === 'imperial') { const ft = m * 3.28084; return ft < 1000 ? `${Math.round(ft / 5) * 5} ft` : `${(m / 1609.344).toFixed(1)} mi`; }
  return m < 1000 ? `${Math.round(m / 5) * 5} m` : `${(m / 1000).toFixed(1)} km`;
};
const speedFromKmh = (kmh: number, units: 'imperial' | 'metric'): string => units === 'imperial' ? `${Math.round(kmh * 0.621371)} mph` : `${Math.round(kmh)} km/h`;

type DockKey = 'horizon' | 'eco' | 'corner' | 'inside' | 'radar';

function DockButton({
  testId, label, title, active, alert, tint, onClick, children,
}: {
  testId: DockKey; label: string; title: string; active: boolean; alert: boolean; tint?: string; onClick: () => void; children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-lab-chip={testId}
      aria-label={label}
      aria-pressed={active}
      title={title}
      className={`pointer-events-auto flex h-[26px] w-[26px] items-center justify-center rounded-full border shadow-md backdrop-blur-sm transition-colors ${
        alert
          ? 'bg-amber-400 border-amber-200 text-black'
          : 'bg-zinc-950/85 border-zinc-600/70 text-zinc-100 hover:border-zinc-400'
      }`}
      style={tint ? { borderColor: tint, boxShadow: `0 0 0 1px ${tint}` } : undefined}
    >
      {children}
    </button>
  );
}

export function LabNavHud({
  ecoEnabled, eco, glideEvidence, onToggleGlideSensor, corner, inside, insideScope, onChangeInsideScope,
  horizonPeakLabel, radarLevel, radarNear, weatherOn, units, light, cornerTargetG = 0.15, currentSpeedMps = 0, cornerAudit, onOpenVehicleSettings,
}: LabNavHudProps) {
  const [localScope, setLocalScope] = useState<InsideLineScope>(() => readInsideLineScope());
  const [open, setOpen] = useState<DockKey | null>(null);
  const scope = insideScope ?? localScope;
  const cycleScope = (next: InsideLineScope) => {
    setLocalScope(next);
    writeInsideLineScope(next);
    onChangeInsideScope?.(next);
  };

  const band = radarLevel >= 2 && radarLevel <= 5 ? RADAR_SEVERITY_SCALE[radarLevel] : null;
  const showRadar = Boolean(weatherOn && band);
  const showHorizon = Boolean(horizonPeakLabel);
  const showEco = Boolean(ecoEnabled && eco);
  const showCorner = Boolean(corner);
  const showInside = Boolean(inside);
  if (!showRadar && !showEco && !showCorner && !showInside) return null; // horizon rendered in separate top bar

  const toggle = (k: DockKey) => setOpen((prev) => (prev === k ? null : k));
  const panelTone = light ? 'bg-white/95 border-slate-300 text-slate-900' : 'bg-zinc-950/95 border-zinc-600/70 text-zinc-100';
  const totalGlideM = Math.max(0, glideEvidence.totalDistanceM);
  const totalGlideMi = (totalGlideM / 1609.344).toFixed(2);
  const totalGlideKm = (totalGlideM / 1000).toFixed(2);
  const totalGlideMinutes = Math.floor(glideEvidence.totalTimeSec / 60);
  const totalGlideSeconds = Math.floor(glideEvidence.totalTimeSec % 60);
  const glideSensorLabel = glideEvidence.status === 'ACTIVE' ? 'LINEAR IMU LIVE'
    : glideEvidence.status === 'MOTION_ONLY' ? 'GRAVITY ONLY'
      : glideEvidence.status === 'LISTENING' ? 'WAITING FOR IMU'
        : glideEvidence.status === 'DENIED' ? 'PERMISSION DENIED'
          : glideEvidence.status === 'UNAVAILABLE' ? 'IMU UNAVAILABLE'
            : 'IMU OFF';
  const coastConfirmed = glideEvidence.recording && glideEvidence.status === 'ACTIVE';

  let ecoTitle = 'Eco-Glide advisory model (JJ’s Lab #2). Not a certified speed.';
  let ecoBody: React.ReactNode = null;
  if (ecoEnabled && eco) {
    if (eco.active) {
      ecoTitle = `Eco-Glide: ${eco.label} (score ${eco.efficiencyScore}/100). Advised ≤${speedFromKmh(eco.recommendedKmh, units)}. Coast: ${eco.coastDistM ? dist(eco.coastDistM, units) : 'none'}. Advisory only — not a speed limit.`;
      ecoBody = <>{eco.coastNow ? 'COAST · ' : ''}{eco.efficiencyScore}/100 · ≤{speedFromKmh(eco.recommendedKmh, units)}{eco.distToTurnM > 0 ? ` · turn ${dist(eco.distToTurnM, units)}` : ''}{eco.coastDistM ? ` · coast ${dist(eco.coastDistM, units)}` : ''}</>;
    } else if (eco.efficiencyScore > 0) {
      ecoBody = <>{eco.efficiencyScore}/100 · {eco.label}</>;
    } else {
      ecoBody = <>n/a (needs DEM){eco.distToTurnM > 0 ? ` · turn ${dist(eco.distToTurnM, units)}` : ''}</>;
      ecoTitle = 'Eco-Glide needs measured turn radius, a mapped speed limit and real DEM grade. Missing here, so no coasting advice is shown.';
    }
  }
  const ecoAlert = Boolean(ecoEnabled && eco?.active && eco.coastNow);

  let cornerTitle = 'Tightest corner in the next 1.5 km (R ≤ 550 m). Advisory model, not a posted speed.';
  let cornerBody: React.ReactNode = null;
  let cornerSpeedLabel: string | null = null;
  if (corner) {
    if (corner.available && corner.radiusM !== null && corner.aheadMeters !== null) {
      const diam = corner.diameterM ?? corner.radiusM * 2;
      cornerTitle = `Corner: ${dist(corner.aheadMeters, units)} ahead, R=${Math.round(corner.radiusM)}m (Ø=${Math.round(diam)}m), ${corner.predictedLateralG !== null ? corner.predictedLateralG.toFixed(2) + 'g' : 'n/a'}, ≤${corner.advisorySpeedMps !== null ? speedFromKmh(corner.advisorySpeedMps * 3.6, units) : 'n/a'}.`;
      cornerSpeedLabel = corner.advisorySpeedMps !== null ? speedFromKmh(corner.advisorySpeedMps * 3.6, units) : null;
      cornerBody = <><span className="inline-flex items-center gap-1">{dist(corner.aheadMeters, units)} · R{Math.round(corner.radiusM)}m</span></>;
    } else if (corner.available) {
      cornerBody = <>R&gt;550m</>;
    } else {
      cornerBody = <>{corner.reason ?? 'n/a'}</>;
      cornerTitle = corner.reason ?? cornerTitle;
    }
  }
  const cornerAlert = Boolean(corner?.available && corner.radiusM !== null && corner.requiresSlowdown);

  const scopeLbl = inside ? scopeBadgeLabel(scope, units, inside.routeKm) : '';
  let insideTitle = 'Inside-line (apex) potential, JJ’s Lab #1. Not a lane instruction.';
  let insideBody: React.ReactNode = null;
  if (inside) {
    if (inside.bends === 0) {
      insideBody = <>no bends</>;
      insideTitle = 'No credited bends on this route.';
    } else if (scope === 'ENTIRE_ROUTE') {
      insideBody = <>{dist(inside.totalM, units)} ({dist(inside.aheadM, units)} ahd)</>;
      insideTitle = `Entire route ${inside.routeKm.toFixed(1)} km: ${dist(inside.totalM, units)} total, ${dist(inside.aheadM, units)} ahead. ${inside.measuredBends}/${inside.bends} surveyed.`;
    } else if (scope === 'REMAINING') {
      insideBody = <>{dist(inside.aheadM, units)} ahd</>;
      insideTitle = `Remaining route: ${dist(inside.aheadM, units)} of ${dist(inside.totalM, units)} total.`;
    } else {
      insideBody = <>{dist(inside.windowM, units)} win</>;
      insideTitle = `Window (${scopeLbl}): ${dist(inside.windowM, units)} across ${inside.windowBends} bends. Ahead: ${dist(inside.aheadM, units)}. Total: ${dist(inside.totalM, units)}.`;
    }
  }

  const horizonShort = horizonPeakLabel
    ? horizonPeakLabel.replace(/^▲\d+\s*/, '▲1 ').split('·').slice(0, 2).join('·').slice(0, 64)
    : '';

  return (
    <div
      data-lab-nav-hud
      data-map-occluder
      data-ui-opacity
      className="pointer-events-none absolute right-10 bottom-16 z-[18] flex flex-row items-center gap-1.5"
    >
      {/* Horizon peaks moved to dedicated top bar — see HorizonPeaksBar in WatchApp */}
      {showEco && (
        <DockButton testId="eco" label={`Eco-Glide: ${typeof ecoBody === 'string' ? ecoBody : eco?.label ?? ''}`} title={ecoTitle} active={open === 'eco'} alert={ecoAlert} onClick={() => toggle('eco')}>
          <span className="relative flex items-center justify-center"><Leaf size={12} className={ecoAlert ? 'text-black' : 'text-emerald-400'} />{glideEvidence.status === 'ACTIVE' && <Activity size={8} className="absolute -right-2 -top-2 text-cyan-300" data-glide-sensor-icon="active"/>}</span>
        </DockButton>
      )}
      {showCorner && (
        <DockButton testId="corner" label={`Corner advisory: ${corner?.available && corner.radiusM !== null ? `R${Math.round(corner.radiusM)}m` : 'no tight corner'}`} title={cornerTitle} active={open === 'corner'} alert={cornerAlert} onClick={() => toggle('corner')}>
          <CornerUpRight size={12} className={cornerAlert ? 'text-black' : 'text-amber-400'} />
        </DockButton>
      )}
      {showInside && (
        <DockButton testId="inside" label={`Inside-line potential, scope ${scopeLbl}`} title={insideTitle} active={open === 'inside'} alert={false} onClick={() => toggle('inside')}>
          <GitCommit size={12} className="text-emerald-400" />
        </DockButton>
      )}
      {showRadar && band && (
        <DockButton testId="radar" label={`Radar ${band.label} ${band.dbz}${radarNear >= 2 ? ' at vehicle' : ' in view'}`} title={`Live radar: ${band.label} (${band.dbz}). ${radarNear >= 2 ? 'Echo at vehicle.' : 'Echo in view.'} Not a surface observation.`} active={open === 'radar'} alert={false} tint={band.hex} onClick={() => toggle('radar')}>
          <CloudRain size={12} style={{ color: band.hex }} />
        </DockButton>
      )}

      {open && (
        <div
          data-lab-detail
          className={`pointer-events-auto absolute right-0 bottom-8 w-[168px] max-w-[72vw] rounded-lg border px-1.5 py-1 shadow-xl backdrop-blur-md ${panelTone}`}
        >
          <div className="mb-1 flex items-center justify-between gap-1">
            <span className="text-[9px] font-black tracking-wide">
              {open === 'horizon' ? '▲ HORIZON' : open === 'eco' ? 'ECO-GLIDE' : open === 'corner' ? 'CORNER' : open === 'inside' ? 'INSIDE LINE' : 'RADAR'}
            </span>
            <button type="button" aria-label="Collapse details" onClick={() => setOpen(null)} className="pointer-events-auto rounded p-0.5 opacity-70 hover:opacity-100">
              <X size={11} />
            </button>
          </div>
          <div className="max-h-[148px] overflow-y-auto text-[9px] leading-snug tabular-nums">
            {open === 'horizon' && <span>{horizonShort}</span>}
            {open === 'eco' && (
              <div data-eco-glide-panel className="space-y-1">
                <div className="relative overflow-hidden rounded-md border border-emerald-400/50 bg-zinc-950">
                  <div className="absolute inset-0 opacity-25" style={{ background: 'repeating-linear-gradient(45deg,#10b981 0 5px,#050807 5px 14px)' }} aria-hidden="true" />
                  <svg className="pointer-events-none absolute right-1 top-1 h-10 w-9 opacity-35" viewBox="0 0 32 36" aria-hidden="true">
                    <path d="M16 1 31 33H1Z" fill="rgba(16,185,129,.18)" stroke="#a7f3d0" strokeWidth="1.2" />
                    <path d="M21 10c-7-1-12 3-12 10 5 1 10-1 12-6 1 4 0 7-3 10 6-2 9-8 7-14-1 1-2 1-4 0Z" fill="none" stroke="#d1fae5" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                    <path d="M10 28h12" fill="none" stroke="#d1fae5" strokeWidth="1.4" strokeLinecap="round" />
                  </svg>
                  <div className="relative flex items-center justify-between gap-1 bg-black/75 px-1.5 py-1">
                    <span className="flex items-center gap-1 text-[7px] font-black tracking-widest text-emerald-200"><Leaf size={10} /> ECO GLIDE · JJ&apos;S LAB #2</span>
                    <span className={`flex items-center gap-0.5 text-[6px] font-black ${glideEvidence.status === 'ACTIVE' ? 'text-cyan-200' : 'text-zinc-400'}`} data-glide-sensor-status={glideEvidence.status}>
                      <Activity size={9} className={glideEvidence.status === 'ACTIVE' ? 'text-cyan-300' : 'text-zinc-500'} />
                      {glideSensorLabel}
                    </span>
                  </div>
                  <div className="relative bg-black/70 px-1.5 py-1">
                    <div className="text-[7px] font-black tracking-widest text-emerald-200">MODELLED COAST TARGET · NOT A POSTED SPEED</div>
                    <div className="font-black tabular-nums text-emerald-300" style={{ fontFamily: "'Orbitron', 'Rajdhani', ui-monospace, monospace", fontSize: '18px', lineHeight: '18px', textShadow: '0 1px 4px rgba(16,185,129,.7)' }}>{eco?.active && eco.recommendedKmh > 0 ? `≤${speedFromKmh(eco.recommendedKmh, units)}` : 'NO VERIFIED ADVICE'}</div>
                    <div className="text-[7px] font-bold text-zinc-300">{eco?.active ? eco.label : 'Requires mapped lane/curve and real DEM inputs'} · {eco?.efficiencyScore ?? 0}/100 model score</div>
                  </div>
                </div>
                <div data-eco-advisory-readout className="font-semibold">{ecoBody}</div>
                <div className="rounded border border-cyan-500/50 bg-cyan-950/35 px-1.5 py-1" data-glide-evidence-stats title="GPS route distance during corroborated low-acceleration windows. Not fuel or energy saved.">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[7px] font-black tracking-wider text-cyan-200">TOTAL ACCUMULATED GLIDE DISTANCE</span>
                    <span className="flex shrink-0 items-center gap-0.5 text-[6px] font-black" data-glide-confirmation={coastConfirmed ? 'confirmed' : 'waiting'}>
                      {coastConfirmed ? (
                        <svg aria-hidden="true" viewBox="0 0 12 12" className="h-3 w-3 text-emerald-300"><circle cx="6" cy="6" r="5" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="m3.4 6.1 1.7 1.7 3.6-3.7" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>
                      ) : <Activity size={10} className={glideEvidence.status === 'ACTIVE' ? 'text-cyan-300' : 'text-zinc-500'} />}
                      <span className={coastConfirmed ? 'text-emerald-200' : 'text-zinc-400'}>{coastConfirmed ? 'GPS + IMU CONFIRMED' : 'AWAITING CONFIRMATION'}</span>
                    </span>
                  </div>
                  <div className="font-black tabular-nums text-cyan-100" style={{ fontFamily: "'Orbitron', 'Rajdhani', ui-monospace, monospace", fontSize: '15px', lineHeight: '18px', textShadow: '0 1px 4px rgba(34,211,238,.45)' }} data-glide-total-distance>{totalGlideMi} mi <span className="text-cyan-500">/</span> {totalGlideKm} km</div>
                  <div className="flex items-center justify-between gap-1 text-[7px] font-bold text-zinc-300">
                    <span>TOTAL VERIFIED COAST TIME</span>
                    <span className="tabular-nums" data-glide-total-time>{totalGlideMinutes}m {String(totalGlideSeconds).padStart(2, '0')}s</span>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-1 rounded border border-zinc-700/70 bg-black/45 px-1.5 py-1">
                  <span className="flex min-w-0 items-center gap-1 text-[7px] font-black tracking-wide text-cyan-100">
                    <Activity size={10} className={glideEvidence.status === 'ACTIVE' ? 'text-cyan-300' : 'text-zinc-500'} />
                    {glideSensorLabel}
                  </span>
                  <button type="button" data-glide-sensor-toggle onClick={onToggleGlideSensor} className="min-h-7 shrink-0 rounded border border-cyan-400/50 bg-cyan-950/80 px-1.5 text-[7px] font-black text-cyan-100" aria-label={glideEvidence.status === 'ACTIVE' || glideEvidence.status === 'LISTENING' || glideEvidence.status === 'MOTION_ONLY' ? 'Stop accelerometer glide monitor' : 'Enable accelerometer glide monitor'}>{glideEvidence.status === 'ACTIVE' || glideEvidence.status === 'LISTENING' || glideEvidence.status === 'MOTION_ONLY' ? 'STOP IMU' : 'ENABLE IMU'}</button>
                </div>
                <div className="text-[7px] leading-snug text-zinc-400">Distance and time count only after accurate live GPS, the mapped coast advisory, and fresh linear-accelerometer samples agree for ≥3 s. This measures coast distance/time only; it cannot read throttle or determine fuel saved. Simulation and gravity-only motion are never counted.</div>
              </div>
            )}
            {open === 'corner' && (
              <span className="block">
                <span className="block mb-0.5 text-[8px] font-semibold text-zinc-300">{cornerBody}</span>
                {(() => {
                  const live = currentSpeedMps > 2;
                  const nowLabel = live ? speedFromKmh(currentSpeedMps * 3.6, units) : '—';
                  const nowG = live && corner?.predictedLateralG != null ? `${corner.predictedLateralG.toFixed(2)}g` : (corner?.predictedLateralG != null ? `${corner.predictedLateralG.toFixed(2)}g@model` : '—');
                  return (
                    <span className="relative mt-0.5 grid grid-cols-2 gap-1 rounded border border-amber-400/30 bg-black/70 px-1.5 py-1">
                      <span className="flex flex-col">
                        <span className="text-[6px] font-black tracking-widest text-zinc-400">SPEED</span>
                        <span className="font-black tabular-nums text-white" style={{fontFamily: "'Orbitron', 'Rajdhani', ui-monospace, monospace", fontSize: '14px', lineHeight: '15px'}} data-corner-now-speed>{nowLabel}</span>
                        <span className="text-[7px] font-bold tabular-nums text-amber-200" data-corner-now-g>{nowG}</span>
                      </span>
                      <span className="flex flex-col border-l border-amber-400/20 pl-1.5">
                        <span className="text-[6px] font-black tracking-widest text-amber-300">CAP</span>
                        <span className="font-black tabular-nums text-amber-300" style={{fontFamily: "'Orbitron', 'Rajdhani', ui-monospace, monospace", fontSize: '14px', lineHeight: '15px'}}>{cornerSpeedLabel ?? '—'}</span>
                        <span className="text-[7px] font-bold tabular-nums text-zinc-400">{cornerTargetG.toFixed(2)}g</span>
                      </span>
                    </span>
                  );
                })()}
                <details data-corner-explanation className="mt-1 text-[7px] text-zinc-400">
                  <summary className="cursor-pointer text-amber-300/80">How?</summary>
                  <div className="mt-0.5 space-y-1 text-zinc-300">
                    <p>NOW g = v²/(R·9.81). CAP = √({cornerTargetG.toFixed(2)}g·9.81·R). Model only.</p>
                    <p data-corner-test-source>{cornerAudit?.matchedTest ? `${cornerAudit.matchedTest.year} test ${cornerAudit.matchedTest.measuredG.toFixed(2)}g` : `${cornerTargetG.toFixed(2)}g comfort default`}</p>
                    {onOpenVehicleSettings && <button type="button" data-corner-vehicle-settings onClick={onOpenVehicleSettings} className="text-amber-200 underline">Vehicle setup</button>}
                  </div>
                </details>
              </span>
            )}
            {open === 'inside' && (
              <span>
                {insideBody}
                <span className="mt-1 flex flex-wrap gap-0.5">
                  {INSIDE_SCOPE_ORDER.map((sc) => (
                    <button
                      key={sc}
                      type="button"
                      onClick={() => {
                        setLocalScope(sc);
                        writeInsideLineScope(sc);
                        onChangeInsideScope?.(sc);
                      }}
                      className={`pointer-events-auto rounded border px-1 py-px text-[8px] font-bold ${scope === sc ? 'bg-emerald-500 text-black border-emerald-300' : 'border-zinc-600 opacity-70'}`}
                    >
                      {scopeBadgeLabel(sc, units).replace('Next ', '').replace('Remaining', 'Rem').replace('Entire route', 'All')}
                    </button>
                  ))}
                </span>
              </span>
            )}
            {open === 'radar' && band && <span>{band.label} · {band.dbz}{radarNear >= 2 ? ' · at vehicle' : ' · in view'}</span>}
          </div>
        </div>
      )}
    </div>
  );
}
