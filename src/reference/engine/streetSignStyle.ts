/** Road-parallel navigation labels, not evidence that a physical sign exists at this point. */
export type StreetSignColor = 'green' | 'blue' | 'brown' | 'white';
export interface StreetSignEvidence {
  street: string;
  bbox: readonly [south: number, west: number, north: number, east: number];
  color: StreetSignColor;
  sourceUrl: string;
  observedOn: string;
  validThrough: string;
}

const PALETTES = {
  green: { background: '#006b48', foreground: '#ffffff', border: '#ffffff' },
  blue: { background: '#154a86', foreground: '#ffffff', border: '#ffffff' },
  brown: { background: '#704322', foreground: '#ffffff', border: '#ffffff' },
  white: { background: '#ffffff', foreground: '#171717', border: '#171717' },
} as const;

// A general MUTCD color convention does not verify a city's actual blade at a specific intersection.
// Keep this list empty until a photo or city sign inventory identifies the individual street and date.
export const STREET_SIGN_EVIDENCE: readonly StreetSignEvidence[] = [];
export const STREET_SIGN_STANDARD_SOURCE = 'https://up.codes/s/street-name-signs-d3-1-and-d3-1a';

export function streetSignStyle(
  lat: number,
  lon: number,
  street: string,
  date = new Date().toISOString().slice(0, 10),
  evidence: readonly StreetSignEvidence[] = STREET_SIGN_EVIDENCE,
  _isPrimary = false,
) {
  const key = street.trim().toLocaleLowerCase();
  const matched = evidence.find(e => e.street.trim().toLocaleLowerCase() === key &&
    Number.isFinite(lat) && Number.isFinite(lon) &&
    lat >= e.bbox[0] && lat <= e.bbox[2] && lon >= e.bbox[1] && lon <= e.bbox[3] &&
    /^\d{4}-\d{2}-\d{2}$/.test(e.observedOn) && /^\d{4}-\d{2}-\d{2}$/.test(e.validThrough) &&
    e.observedOn <= date && date <= e.validThrough && /^https:\/\//.test(e.sourceUrl));
  const palette = PALETTES[matched?.color ?? 'green'];
  return {
    ...palette,
    locallyVerified: Boolean(matched),
    sourceUrl: matched?.sourceUrl ?? STREET_SIGN_STANDARD_SOURCE,
    note: matched
      ? `Street-specific evidence observed ${matched.observedOn}; not a live survey.`
      : 'Conventional green/white map label. The street-name blade, color and mounting at this location are unverified.',
  };
}
