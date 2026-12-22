import React from 'react';

export interface IconTab<T extends string> {
  id: T;
  icon: React.ReactNode;
  /** One short word. Shown only on the active tab; always exposed to screen readers and long-press tooltips. */
  label: string;
  badge?: string | number;
}

/**
 * Icon-first tab bar for 176–205 px watch viewports.
 * Research basis (see docs/UI_ICON_POLICY.md): glanceable checks last ~2–7 s; labelled icons beat unlabelled
 * ones on first use while icon + label ≈ label alone; icons beat paragraphs for scanning. So every tab has a
 * glyph, only the selected tab spends width on a one-word label, and detail text lives one layer deeper.
 */
export function IconTabs<T extends string>({
  tabs, active, onChange, accent = 'bg-lime-500 text-black', idle = 'bg-zinc-900 text-zinc-400', className = '',
}: {
  tabs: ReadonlyArray<IconTab<T>>;
  active: T;
  onChange: (id: T) => void;
  accent?: string;
  idle?: string;
  className?: string;
}) {
  return (
    <div role="tablist" data-icon-tabs className={`flex w-full min-w-0 items-stretch gap-0.5 border-b border-zinc-800 p-1 shrink-0 ${className}`}>
      {tabs.map((t) => {
        const on = t.id === active;
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={on}
            aria-label={t.label}
            title={t.label}
            onClick={() => onChange(t.id)}
            className={`relative flex h-8 min-w-0 basis-0 items-center justify-center gap-1 overflow-hidden rounded-md ${on ? `grow-[2.3] px-1.5 font-extrabold ${accent}` : `grow ${idle}`}`}
          >
            <span className="grid h-4 w-4 shrink-0 place-items-center [&>svg]:h-4 [&>svg]:w-4">{t.icon}</span>
            {on && <span className="truncate text-[9.5px] leading-none">{t.label}</span>}
            {t.badge !== undefined && t.badge !== '' && (
              <span className="absolute right-0.5 top-0 rounded-full bg-black/70 px-1 text-[7px] font-black leading-3 text-white tabular-nums">{t.badge}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
