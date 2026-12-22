import {
  DEFAULT_CORNER_TARGET_G,
  MAX_CORNER_TARGET_G,
  MIN_CORNER_TARGET_G,
  publishedSkidpadTest,
} from './skidpadEvidence';

export const VEHICLE_ENVELOPE_EVENT = 'watchnav-vehicle-envelope-change';
const KEY = 'watchnav.vehicle-envelope.v1:';

/** A saved model preference; neither the chosen sprite nor a prior owner proves a particular trim. */
export interface VehicleEnvelope {
  /** Explicit user-entered simulation limit. Published top speeds are matched separately by exact test id. */
  topMph: number | null;
  /** User's comfort/display target, not grip supply or a population average. */
  lateralG: number;
  source: 'reference' | 'user';
  /** Explicitly selected matching year/trim/tire test; null means no applicable skidpad measurement. */
  skidpadTestId: string | null;
}

export const CARRERA_REFERENCE = {
  mph: 182,
  label: '2020 911 Carrera Coupé (992) PDK, manufacturer-claimed top speed; confirm your exact year/trim.',
  url: 'https://www.caranddriver.com/reviews/a32365967/2020-porsche-911-carrera-by-the-numbers/',
};

export function normalizeVehicleEnvelope(raw: unknown, vehicleId: string): VehicleEnvelope {
  const data = raw && typeof raw === 'object' ? raw as Partial<VehicleEnvelope> : {};
  const top = data.topMph;
  const validTop = typeof top === 'number' && Number.isFinite(top) && top >= 10 && top <= 350;
  const g = data.lateralG;
  const matchedTest = typeof data.skidpadTestId === 'string' ? publishedSkidpadTest(vehicleId, data.skidpadTestId) : null;
  return {
    topMph: validTop ? Math.round(top * 10) / 10 : null,
    lateralG: typeof g === 'number' && Number.isFinite(g)
      ? Math.max(MIN_CORNER_TARGET_G, Math.min(MAX_CORNER_TARGET_G, Math.round(g * 100) / 100))
      : DEFAULT_CORNER_TARGET_G,
    source: data.source === 'user' ? 'user' : 'reference',
    skidpadTestId: matchedTest?.id ?? null,
  };
}

export function readVehicleEnvelope(vehicleId: string): VehicleEnvelope {
  try { return normalizeVehicleEnvelope(JSON.parse(localStorage.getItem(KEY + vehicleId) ?? 'null'), vehicleId); }
  catch { return normalizeVehicleEnvelope(null, vehicleId); }
}

export function saveVehicleEnvelope(vehicleId: string, value: VehicleEnvelope): void {
  const normalized = normalizeVehicleEnvelope(value, vehicleId);
  localStorage.setItem(KEY + vehicleId, JSON.stringify(normalized));
  window.dispatchEvent(new CustomEvent(VEHICLE_ENVELOPE_EVENT, { detail: vehicleId }));
}
