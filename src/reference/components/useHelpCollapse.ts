import { useEffect, type MouseEvent, type RefObject } from 'react';

const WARNING = /\b(?:amber|rose|red|orange|yellow)-\d/;

/**
 * Collapses long, low-emphasis helper text in a sheet to a single line with an info glyph; a tap expands it.
 * Text coloured as a warning or caution (amber/rose/red/orange/yellow), anything holding controls, and anything
 * already inside a GlanceNote is never collapsed. The full wording stays in the DOM and one tap away.
 */
export function useHelpCollapse(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const mark = () => root.querySelectorAll<HTMLElement>('[class*="text-zinc-400"],[class*="text-zinc-500"],[class*="text-slate-500"],[class*="text-slate-600"]').forEach((el) => {
      if (el.dataset.help || WARNING.test(String(el.className))) return;
      if (el.closest('[data-glance-note],button,a,select,label,summary,[role="tab"],[role="alert"]') || el.querySelector('button,input,select,textarea,a,progress')) return;
      const words = (el.textContent ?? '').trim().split(/\s+/).filter(Boolean).length;
      if (words < 14) return;
      el.dataset.help = 'closed'; el.setAttribute('role', 'button'); el.setAttribute('aria-expanded', 'false'); el.tabIndex = 0;
    });
    mark();
    const observer = new MutationObserver(mark);
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [ref]);
  return (event: MouseEvent<HTMLElement>) => {
    const el = (event.target as HTMLElement).closest<HTMLElement>('[data-help]');
    if (!el || !event.currentTarget.contains(el)) return;
    const open = el.dataset.help === 'open';
    el.dataset.help = open ? 'closed' : 'open';
    el.setAttribute('aria-expanded', String(!open));
  };
}
