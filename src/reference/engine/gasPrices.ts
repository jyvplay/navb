/**
 * gasPrices.ts — Honest fuel-price reference & comparison helpers.
 *
 * No free public API publishes per-station US pump prices (OPIS / GasBuddy Business are licensed).
 * This module therefore:
 *  - fetches the official EIA weekly retail survey average (public, no key) via `/api/gas-prices`;
 *  - NEVER fabricates a station price — station prices are `null` unless a licensed provider is configured;
 *  - computes cheaper / more-expensive vs. the area reference average only when a real station price exists.
 */

export type GasGrade = 'regular' | 'midgrade' | 'premium' | 'diesel';

export const GAS_GRADES: Array<{ id: GasGrade; label: string }> = [
  { id: 'regular', label: 'Regular' },
  { id: 'midgrade', label: 'Midgrade' },
  { id: 'premium', label: 'Premium' },
  { id: 'diesel', label: 'Diesel' },
];

export interface GasPriceSettings {
  grade: GasGrade;
  /** Comparison radius in miles (default 20). */
  radiusMi: number;
}

export const DEFAULT_GAS_SETTINGS: GasPriceSettings = { grade: 'regular', radiusMi: 20 };

export interface GasReferencePrice {
  grade: GasGrade;
  radiusMi?: number;
  regionLabel?: string;
  /** Regional PADD or US average USD per gallon, or null when unavailable. */
  priceUsdPerGallon: number | null;
  usAverageUsdPerGallon?: number | null;
  regionalDeltaUsd?: number | null;
  weekEnding: string | null;
  source: 'EIA_WEEKLY_SURVEY' | 'UNAVAILABLE';
  sourceUrl: string;
  retrievedAt: string;
  note: string;
}

export type PriceComparison = 'CHEAPER' | 'MORE_EXPENSIVE' | 'AT_AVERAGE' | 'UNKNOWN';

export function compareToAreaAverage(stationPrice: number | null, areaAverage: number | null): PriceComparison {
  if (stationPrice === null || areaAverage === null || !Number.isFinite(stationPrice) || !Number.isFinite(areaAverage)) return 'UNKNOWN';
  const diff = stationPrice - areaAverage;
  if (Math.abs(diff) < 0.02) return 'AT_AVERAGE';
  return diff < 0 ? 'CHEAPER' : 'MORE_EXPENSIVE';
}

export function formatGasPrice(price: number | null): string {
  return price !== null && Number.isFinite(price) ? `$${price.toFixed(2)}/gal` : 'Price not published';
}

export async function fetchGasReference(
  lat: number,
  lon: number,
  settings: GasPriceSettings,
  signal?: AbortSignal
): Promise<GasReferencePrice> {
  const qs = new URLSearchParams({
    lat: lat.toFixed(5),
    lon: lon.toFixed(5),
    grade: settings.grade,
    radiusMi: String(settings.radiusMi),
  });
  const res = await fetch(`/api/gas-prices?${qs.toString()}`, {
    signal: signal ?? AbortSignal.timeout(9000),
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`Gas price reference HTTP ${res.status}`);
  return (await res.json()) as GasReferencePrice;
}
