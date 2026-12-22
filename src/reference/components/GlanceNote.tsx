import React from 'react';
import { ChevronDown } from 'lucide-react';

/**
 * Progressive disclosure for small screens: a glyph and a 1–3 word headline carry the point at a glance,
 * and the complete wording (including every safety limit) is one tap deeper. Native <details>, so it works
 * without script, with VoiceOver, and in the watchOS web view. Nothing is removed, only moved a layer down.
 */
export function GlanceNote({ icon, title, tone = 'info', children }: {
  icon: React.ReactNode;
  title: string;
  tone?: 'info' | 'warn' | 'ok';
  children: React.ReactNode;
}) {
  const color = tone === 'warn' ? 'border-amber-500/40 text-amber-300' : tone === 'ok' ? 'border-emerald-500/40 text-emerald-300' : 'border-sky-500/30 text-sky-300';
  return (
    <details data-glance-note className={`group rounded-md border bg-black/30 text-[9px] ${color}`}>
      <summary className="flex min-h-8 cursor-pointer list-none items-center gap-1.5 px-1.5 font-extrabold [&::-webkit-details-marker]:hidden">
        <span className="grid h-4 w-4 shrink-0 place-items-center [&>svg]:h-3.5 [&>svg]:w-3.5" aria-hidden>{icon}</span>
        <span className="min-w-0 truncate">{title}</span>
        <ChevronDown className="ml-auto h-3 w-3 shrink-0 transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <div className="px-1.5 pb-1.5 font-medium leading-snug text-zinc-300">{children}</div>
    </details>
  );
}
