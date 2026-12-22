/**
 * roadSignSymbols.ts — Crisp MUTCD road signs, 3-light traffic signals, highway shields & street name plaques
 * for both 2D and 3D navigation views.
 */
import type { SignagePoint } from '../types/navigation';

function distanceM(a: SignagePoint, b: SignagePoint): number {
  const r = Math.PI / 180;
  const dl = (b.lat - a.lat) * r;
  const dn = (b.lon - a.lon) * r;
  const h = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dn / 2) ** 2;
  return 6_371_008.8 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

/** One display marker per mapped crossroad, while keeping distinct highway exit refs. */
export function dedupeRoadSigns<T extends SignagePoint>(items: T[]): T[] {
  const kept: T[] = [];
  for (const item of items) {
    const radius =
      item.kind === 'HIGHWAY_EXIT' ? 220
        : item.kind === 'TRAFFIC_SIGNAL' ? 55
          : item.kind === 'STOP' || item.kind === 'GIVE_WAY' ? 40
            : 30;
    const duplicate = kept.some(
      (other) =>
        other.kind === item.kind &&
        (item.kind !== 'HIGHWAY_EXIT' || (other.ref ?? '') === (item.ref ?? '')) &&
        distanceM(item, other) <= radius,
    );
    if (!duplicate) kept.push(item);
  }
  return kept;
}

export interface RouteRefLayout {
  width: number;
  height: number;
}

export function routeRefLayout(ctx: CanvasRenderingContext2D, ref: string): RouteRefLayout {
  const clean = ref.trim();
  const isInterstate = /^I[-\s]?\d/i.test(clean);
  const w = Math.max(isInterstate ? 20 : 18, ctx.measureText(clean).width + 9);
  return { width: w, height: isInterstate ? 14 : 12 };
}

/** Authentic Interstate (red/blue), US Highway (white/black), State Route, and green street-name sign plaques. */
export function drawRouteRef(ctx: CanvasRenderingContext2D, ref: string, x: number, y: number, width = 20): void {
  const clean = ref.trim();
  const isInterstate = /^I[-\s]?\d/i.test(clean);
  const isUsHwy = /^US[-\s]?\d/i.test(clean);
  const isState = /^[A-Z]{2}[-\s]?\d|^(SR|SH|CR|HWY)[-\s]?\d/i.test(clean);
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  if (isInterstate) {
    const h = 13.5;
    const w = Math.max(20, width);
    const x0 = x - w / 2, y0 = y - h / 2;
    ctx.beginPath();
    ctx.roundRect(x0, y0, w, h, [3, 3, 6, 6]);
    ctx.fillStyle = '#1d4ed8';
    ctx.fill();
    // Classic Interstate red crown bar
    ctx.fillStyle = '#dc2626';
    ctx.beginPath();
    ctx.roundRect(x0 + 0.6, y0 + 0.6, w - 1.2, 3.6, [2.5, 2.5, 0, 0]);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.0;
    ctx.beginPath();
    ctx.roundRect(x0, y0, w, h, [3, 3, 6, 6]);
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 7px system-ui';
    ctx.fillText(clean.replace(/^I[-\s]?/i, 'I-'), x, y + 1.8);
  } else if (isUsHwy) {
    const h = 12.5;
    const w = Math.max(20, width);
    ctx.fillStyle = '#f8fafc';
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.roundRect(x - w / 2, y - h / 2, w, h, 3.5);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#0f172a';
    ctx.font = '900 6.8px system-ui';
    ctx.fillText(clean, x, y + 0.3);
  } else if (isState) {
    const h = 11.5;
    const w = Math.max(18, width);
    ctx.fillStyle = '#f8fafc';
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1.0;
    ctx.beginPath();
    ctx.roundRect(x - w / 2, y - h / 2, w, h, 5.5);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#0f172a';
    ctx.font = '800 6.6px system-ui';
    ctx.fillText(clean, x, y + 0.2);
  } else {
    // Classic MUTCD green street-name sign blade with white border
    const h = 11.5;
    const w = Math.max(22, width);
    ctx.fillStyle = '#047857';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.roundRect(x - w / 2, y - h / 2, w, h, 2.2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 6.6px system-ui';
    ctx.fillText(clean, x, y + 0.3);
  }
  ctx.restore();
}

export function getSignHalfSize(sign: SignagePoint, scale = 1): [number, number] {
  const s = Math.max(0.55, Math.min(1.4, scale));
  switch (sign.kind) {
    case 'HIGHWAY_EXIT':
      return [Math.max(13, ((sign.ref?.length ?? 2) * 4 + 14) * 0.5) * s, 6.5 * s];
    case 'TRAFFIC_SIGNAL':
      return [5.2 * s, 10.5 * s];
    case 'STOP':
      return [7.5 * s, 7.5 * s];
    case 'GIVE_WAY':
      return [7.2 * s, 7.0 * s];
    case 'MERGE':
      return [7.2 * s, 7.2 * s];
    case 'EMERGENCY_TURNAROUND':
    case 'EMERGENCY_BAY':
      return [8.0 * s, 8.0 * s];
    default:
      return [6.5 * s, 6.5 * s];
  }
}

/** Draw authentic MUTCD road sign with metallic post in 2D/3D navigation view. */
export function drawRoadSign(
  ctx: CanvasRenderingContext2D,
  sign: SignagePoint,
  x: number,
  y: number,
  aod = false,
  scale = 1,
): void {
  const s = Math.max(0.55, Math.min(1.4, scale));
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);

  // Sign post stem descending to road surface
  if (!aod) {
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.85)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(0, 5);
    ctx.lineTo(0, 13);
    ctx.stroke();
  }

  switch (sign.kind) {
    case 'STOP': {
      // Real red octagon with crisp white border + STOP lettering
      const r = 7.2;
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (Math.PI / 8) + (i * Math.PI) / 4;
        const px = Math.cos(a) * r;
        const py = Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = aod ? '#000' : '#dc2626';
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = aod ? '#ef4444' : '#ffffff';
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.font = '900 4.6px system-ui';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('STOP', 0, 0.4);
      break;
    }

    case 'TRAFFIC_SIGNAL': {
      // Classic 3-lens vertical traffic signal head (Red / Amber / Green)
      ctx.fillStyle = aod ? '#000' : '#18181b';
      ctx.strokeStyle = aod ? '#f59e0b' : '#facc15';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.roundRect(-4.6, -9.8, 9.2, 18.6, 2.5);
      ctx.fill();
      ctx.stroke();
      const lenses: Array<[number, string]> = [
        [-5.6, '#ef4444'],
        [-0.5, '#facc15'],
        [4.6, '#22c55e'],
      ];
      for (const [ly, col] of lenses) {
        ctx.beginPath();
        ctx.arc(0, ly, 2.1, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();
      }
      break;
    }

    case 'GIVE_WAY': {
      // Red-bordered inverted white YIELD triangle
      ctx.beginPath();
      ctx.moveTo(-7.2, -5.8);
      ctx.lineTo(7.2, -5.8);
      ctx.lineTo(0, 7.2);
      ctx.closePath();
      ctx.fillStyle = aod ? '#000' : '#ffffff';
      ctx.fill();
      ctx.lineWidth = 2.0;
      ctx.strokeStyle = '#dc2626';
      ctx.stroke();
      break;
    }

    case 'MERGE': {
      // Yellow MUTCD diamond warning sign with merge arrows
      ctx.beginPath();
      ctx.moveTo(0, -7.6);
      ctx.lineTo(7.6, 0);
      ctx.lineTo(0, 7.6);
      ctx.lineTo(-7.6, 0);
      ctx.closePath();
      ctx.fillStyle = aod ? '#000' : '#facc15';
      ctx.fill();
      ctx.lineWidth = 1.1;
      ctx.strokeStyle = '#18181b';
      ctx.stroke();
      ctx.strokeStyle = '#18181b';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(-1.2, 4.2); ctx.lineTo(-1.2, -3.5);
      ctx.moveTo(3.0, 3.2); ctx.lineTo(-1.2, -1.0);
      ctx.stroke();
      break;
    }

    case 'HIGHWAY_EXIT': {
      const label = sign.ref ? `EX ${sign.ref}` : 'EXIT';
      ctx.font = '900 6.2px system-ui';
      const w = Math.max(22, ctx.measureText(label).width + 8);
      ctx.fillStyle = aod ? '#000' : '#047857';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.roundRect(-w / 2, -6, w, 12, 2.5);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, 0, 0.3);
      break;
    }

    case 'SPEED_CAMERA': {
      ctx.fillStyle = aod ? '#000' : '#0f172a';
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.roundRect(-6.5, -5.5, 13, 11, 2.5);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath();
      ctx.arc(0, 0, 2.6, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    default: {
      // EMERGENCY_TURNAROUND / EMERGENCY_BAY
      ctx.beginPath();
      ctx.arc(0, 0, 7.2, 0, Math.PI * 2);
      ctx.fillStyle = aod ? '#000' : '#f59e0b';
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.fillStyle = aod ? '#f59e0b' : '#18181b';
      ctx.font = '900 8px system-ui';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('↶', 0, 0.5);
      break;
    }
  }
  ctx.restore();
}
