import React, { useEffect, useState } from 'react';
import { Mountain } from 'lucide-react';

/** "13,010" + unit → "13.0k". Keeps the always-visible chip to one number; the full list opens on tap. */
function shortElevation(value: string, unit: string): string {
  const n = Number(value.replace(/,/g, ''));
  if (!Number.isFinite(n)) return '';
  return `${n >= 1000 ? `${(n / 1000).toFixed(1)}k` : Math.round(n)}${unit === 'm' ? 'm' : ''}`;
}

/**
 * Tallest-horizon-peaks indicator. The old centered pill (up to 72% of the width) covered the turn banner.
 * Now a ~40 px chip sits in the empty top-centre gap between the status chips; the ranked list is an
 * on-demand popover that closes itself, never intercepts taps, and is excluded from the AOD view.
 */
export function HorizonChip({ label }: { label: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => setOpen(false), 6500);
    return () => window.clearTimeout(timer);
  }, [open, label]);
  const peaks = label.split(' · ').map((part) => part.trim()).filter(Boolean);
  const first = /^▲\d+\s+.+?\s+([\d,.]+)\s?(ft|m)\b/.exec(peaks[0] ?? '');
  const elevation = first ? shortElevation(first[1], first[2]) : '';
  return (
    <div data-horizon-chip className="pointer-events-none absolute left-1/2 top-1 z-[14] flex -translate-x-1/2 flex-col items-center">
      <button
        type="button"
        aria-label={`Tallest horizon peaks: ${peaks.join(', ')}`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="pointer-events-auto flex h-5 items-center gap-0.5 rounded-full border border-amber-400/50 bg-black/70 px-1.5 text-[8px] font-bold text-amber-200 backdrop-blur"
      >
        <Mountain className="h-3 w-3" aria-hidden />
        {elevation && <span className="tabular-nums">{elevation}</span>}
      </button>
      {open && (
        <ul role="status" className="pointer-events-none mt-1 max-w-[78vw] space-y-0.5 rounded-lg border border-amber-400/30 bg-black/85 px-1.5 py-1 text-[8px] font-semibold text-amber-100 shadow">
          {peaks.map((peak) => <li key={peak} className="truncate">{peak}</li>)}
        </ul>
      )}
    </div>
  );
}
