export interface TypographyPrefs {
  family: string;
  size: string;
}

export const FONT_FAMILIES = [
  { id: 'system', label: 'System', css: '-apple-system, BlinkMacSystemFont, system-ui, sans-serif' },
  { id: 'rounded', label: 'Rounded', css: 'ui-rounded, system-ui, sans-serif' },
  { id: 'mono', label: 'Monospace', css: 'ui-monospace, SFMono-Regular, monospace' },
  { id: 'serif', label: 'Serif', css: 'ui-serif, Georgia, serif' },
] as const;

export const FONT_SIZES = [
  { id: 'COMPACT', label: 'Compact' },
  { id: 'STANDARD', label: 'Standard' },
  { id: 'LARGE', label: 'Large' },
  { id: 'XL', label: 'XL' },
] as const;

export const DEFAULT_TYPOGRAPHY: TypographyPrefs = { family: 'system', size: 'STANDARD' };
export const CANVAS_FONT_FAMILY = FONT_FAMILIES[0].css;

const SCALE: Record<string, number> = { COMPACT: 0.88, STANDARD: 1, LARGE: 1.12, XL: 1.25 };
let activeScale = 1;

export function typeScale(): number { return activeScale; }

export function fontCssFor(prefs: TypographyPrefs): string {
  return FONT_FAMILIES.find(font => font.id === prefs.family)?.css ?? CANVAS_FONT_FAMILY;
}

export function uiZoomFor(prefs: TypographyPrefs): number {
  return SCALE[prefs.size] ?? 1;
}

/** Apply only bounded, accessible typography preferences; never scale canvases by CSS zoom. */
export function applyTypography(prefs: TypographyPrefs): void {
  activeScale = uiZoomFor(prefs);
  if (typeof document !== 'undefined') {
    document.documentElement.style.setProperty('--watch-type-scale', String(activeScale));
    document.documentElement.style.setProperty('--watch-font-family', fontCssFor(prefs));
  }
}
