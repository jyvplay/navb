/**
 * hazardSign.ts — one "slippery when wet" warning-sign design for every hydroplaning warning (HUD banner, 3D scene, weather
 * sheet). Geometry is SVG path data in a 48×48 box, so the React <svg> and the Canvas (Path2D) draw exactly the same sign.
 * Severity is colour only; the wording of the risk is never changed here (Low/Medium/High come from hydroplaning.ts).
 */
export type HydroSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'FLOOD';
export interface HazardSignStyle { fill: string; edge: string; glyph: string; label: string }

export const HAZARD_SIGN_STYLE: Record<HydroSeverity, HazardSignStyle> = {
  LOW: { fill: '#60a5fa', edge: '#0f172a', glyph: '#0f172a', label: 'Low' },
  MEDIUM: { fill: '#facc15', edge: '#0f172a', glyph: '#111111', label: 'Medium' },
  HIGH: { fill: '#f97316', edge: '#0f172a', glyph: '#111111', label: 'High' },
  FLOOD: { fill: '#dc2626', edge: '#fef2f2', glyph: '#ffffff', label: 'Flood warning' },
};

export function hydroSeverity(risk: string | null | undefined, flood = false): HydroSeverity {
  if (flood) return 'FLOOD';
  return risk === 'High' ? 'HIGH' : risk === 'Medium' ? 'MEDIUM' : 'LOW';
}

export const HAZARD_SIGN_PATHS = {
  diamond: 'M24 2.5 L45.5 24 L24 45.5 L2.5 24 Z',
  inner: 'M24 7.2 L40.8 24 L24 40.8 L7.2 24 Z',
  /** Car seen from behind. */
  car: 'M16.6 28 L16.6 22.2 Q16.6 20.6 18.2 20.1 L19.9 16.1 Q20.5 14.7 22 14.7 L26 14.7 Q27.5 14.7 28.1 16.1 L29.8 20.1 Q31.4 20.6 31.4 22.2 L31.4 28 Z',
  window: 'M21.3 17.2 L26.7 17.2 L27.9 20 L20.1 20 Z',
  wheelL: 'M15.4 25.6 L18.4 25.6 L18.4 29.6 L15.4 29.6 Z',
  wheelR: 'M29.6 25.6 L32.6 25.6 L32.6 29.6 L29.6 29.6 Z',
  /** Two wavy skid trails. */
  trails: 'M20.2 31.4 C17.2 33.6 23.2 35.6 20.2 38.2 M27.8 31.4 C24.8 33.6 30.8 35.6 27.8 38.2',
} as const;

let pathCache: Record<string, Path2D> | null = null;
function paths(): Record<string, Path2D> {
  return (pathCache ??= Object.fromEntries(Object.entries(HAZARD_SIGN_PATHS).map(([k, d]) => [k, new Path2D(d)])));
}

/** Draw the sign centred at (cx, cy), `sizePx` tall/wide. Safe to call with any finite size; sub-8 px draws a plain diamond. */
export function drawHydroplaneSign(ctx: CanvasRenderingContext2D, cx: number, cy: number, sizePx: number, severity: HydroSeverity, alpha = 1): void {
  if (!(sizePx >= 3) || !Number.isFinite(cx) || !Number.isFinite(cy)) return;
  const st = HAZARD_SIGN_STYLE[severity], p = paths(), k = sizePx / 48;
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.translate(cx - 24 * k, cy - 24 * k);
  ctx.scale(k, k);
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  ctx.fillStyle = st.fill; ctx.strokeStyle = st.edge;
  ctx.lineWidth = 3.2; ctx.fill(p.diamond); ctx.stroke(p.diamond);
  if (sizePx >= 12) {
    ctx.lineWidth = 1.2; ctx.strokeStyle = st.glyph; ctx.globalAlpha *= 0.85; ctx.stroke(p.inner); ctx.globalAlpha /= 0.85;
    ctx.fillStyle = st.glyph; ctx.fill(p.car); ctx.fill(p.wheelL); ctx.fill(p.wheelR);
    ctx.fillStyle = st.fill; ctx.fill(p.window);
    ctx.strokeStyle = st.glyph; ctx.lineWidth = 2.1; ctx.stroke(p.trails);
  }
  ctx.restore();
}
