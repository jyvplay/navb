import React from 'react';
import { HAZARD_SIGN_PATHS as P, HAZARD_SIGN_STYLE, type HydroSeverity } from '../engine/hazardSign';

/** Slippery-when-wet warning sign; colour = severity (yellow Medium, orange High, red flood warning). */
export function HydroplaneSign({ severity, size = 24, title }: { severity: HydroSeverity; size?: number; title?: string }) {
  const s = HAZARD_SIGN_STYLE[severity];
  const label = title ?? `${s.label} hydroplaning risk`;
  return (
    <svg role="img" aria-label={label} data-hydro-sign={severity} width={size} height={size} viewBox="0 0 48 48" className="shrink-0 drop-shadow">
      <title>{label}</title>
      <path d={P.diamond} fill={s.fill} stroke={s.edge} strokeWidth={3.2} strokeLinejoin="round" />
      <path d={P.inner} fill="none" stroke={s.glyph} strokeWidth={1.2} strokeLinejoin="round" opacity={0.85} />
      <path d={P.car} fill={s.glyph} /><path d={P.wheelL} fill={s.glyph} /><path d={P.wheelR} fill={s.glyph} />
      <path d={P.window} fill={s.fill} />
      <path d={P.trails} fill="none" stroke={s.glyph} strokeWidth={2.1} strokeLinecap="round" />
    </svg>
  );
}
