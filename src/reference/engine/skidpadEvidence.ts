/**
 * Reviewed 2026-12-14. Cited *instrumented tests* of particular year/trim/tire combinations.
 * A skidpad result is near-limit dry-test roadholding, NOT a road design coefficient,
 * safety recommendation, legal speed, measured grip on today's pavement or a fleet average.
 * Records are read-only and small enough for the watch JS shell. No data is inferred for
 * other model years, trims, tires or vehicle sprites.
 */
export interface PublishedSkidpadTest {
  id: string;
  vehicleId: string;
  year: number;
  testedModel: string;
  tires: string;
  skidpadDiameterFt: 300;
  measuredG: number;
  publishedOn: string;
  sourceUrl: string;
  /** Only when the source expressly lists a speed. Its basis is stated separately. */
  topSpeedMph?: number;
  topSpeedBasis?: 'manufacturer-claim' | 'governor-limited' | 'drag-limited';
}

export const SKIDPAD_REVIEW_DATE = '2026-12-14';
/** 0.15g is a deliberately selected *comfort/display target*, NOT the average/limit of all cars. */
export const DEFAULT_CORNER_TARGET_G = 0.15;
export const MIN_CORNER_TARGET_G = 0.08;
export const MAX_CORNER_TARGET_G = 0.18;
/** Policy cap, not measured physics: at most 20% of one matched dry skidpad test. */
export const SKIDPAD_CAP_FRACTION = 0.20;

export const PUBLISHED_SKIDPAD_TESTS: readonly PublishedSkidpadTest[] = [
  {
    id: 'cd-2020-911-carrera-pdk', vehicleId: 'porsche-911-992', year: 2020,
    testedModel: 'Porsche 911 Carrera Coupé, 8-speed PDK',
    tires: 'Pirelli P Zero PZ4; 235/40ZR-19 front, 295/35ZR-20 rear (NA0)',
    skidpadDiameterFt: 300, measuredG: 1.08, topSpeedMph: 182, topSpeedBasis: 'manufacturer-claim',
    publishedOn: '2020-12-01',
    sourceUrl: 'https://www.caranddriver.com/reviews/a32365967/2020-porsche-911-carrera-by-the-numbers/',
  },
  {
    id: 'cd-2023-civic-type-r', vehicleId: 'honda-civic-typer', year: 2023,
    testedModel: 'Honda Civic Type R (FL5), 6-speed manual',
    tires: 'Michelin Pilot Sport 4S 265/30ZR-19 (93Y) DT1',
    skidpadDiameterFt: 300, measuredG: 1.02, topSpeedMph: 169, topSpeedBasis: 'manufacturer-claim',
    publishedOn: '2022-11-29',
    sourceUrl: 'https://www.caranddriver.com/reviews/a41952459/2023-honda-civic-type-r-by-the-numbers/',
  },
  {
    id: 'cd-2024-f150-raptor-r', vehicleId: 'ford-f150', year: 2024,
    testedModel: 'Ford F-150 Raptor R (V8), 10-speed automatic',
    tires: 'BFGoodrich All-Terrain T/A KO2 37x12.5R-17LT 116S; on-road test pressures',
    skidpadDiameterFt: 300, measuredG: 0.69, topSpeedMph: 114, topSpeedBasis: 'governor-limited',
    publishedOn: '2024-10-31',
    sourceUrl: 'https://www.caranddriver.com/reviews/a60814278/2024-ford-f-150-raptor-r-drive/',
  },
  {
    id: 'cd-2025-camry-xse-awd', vehicleId: 'toyota-camry', year: 2025,
    testedModel: 'Toyota Camry XSE Hybrid AWD',
    tires: 'Bridgestone Turanza EL440 235/40R-19 92V M+S',
    skidpadDiameterFt: 300, measuredG: 0.84, topSpeedMph: 115, topSpeedBasis: 'governor-limited',
    publishedOn: '2024-07-18',
    sourceUrl: 'https://www.caranddriver.com/reviews/a60499379/2025-toyota-camry-drive/',
  },
  {
    id: 'cd-2026-camry-nightshade-fwd', vehicleId: 'toyota-camry', year: 2026,
    testedModel: 'Toyota Camry Nightshade Hybrid FWD',
    tires: 'Bridgestone Turanza EL440 235/40R-19 92V M+S',
    skidpadDiameterFt: 300, measuredG: 0.87, topSpeedMph: 115, topSpeedBasis: 'governor-limited',
    publishedOn: '2026-01-13',
    sourceUrl: 'https://www.caranddriver.com/reviews/a69945261/2026-toyota-camry-se-hybrid-nightshade-fwd-test/',
  },
  {
    id: 'cd-2026-mx5-club-bbr', vehicleId: 'mazda-mx5-nd', year: 2026,
    testedModel: 'Mazda MX-5 Miata Club softtop, Brembo/BBS/Recaro package',
    tires: 'Bridgestone Potenza S001 205/45R-17 84W',
    skidpadDiameterFt: 300, measuredG: 0.93, topSpeedMph: 138, topSpeedBasis: 'drag-limited',
    publishedOn: '2026-12-01',
    sourceUrl: 'https://www.caranddriver.com/reviews/a74358921/2026-mazda-mx-5-miata-test/',
  },
];

export const testsForVehicle = (vehicleId: string): readonly PublishedSkidpadTest[] =>
  PUBLISHED_SKIDPAD_TESTS.filter(test => test.vehicleId === vehicleId);

export function publishedSkidpadTest(vehicleId: string, testId: string | null | undefined): PublishedSkidpadTest | null {
  if (!testId) return null;
  return PUBLISHED_SKIDPAD_TESTS.find(test => test.vehicleId === vehicleId && test.id === testId) ?? null;
}

export interface CornerInputAudit {
  comfortG: number;
  effectiveG: number;
  matchedTest: PublishedSkidpadTest | null;
  measuredCapG: number | null;
  /** For the demo only; a lower explicitly entered speed wins. */
  demoTopMph: number | null;
  note: string;
}

export function conservativeCornerInputs(
  vehicleId: string,
  settings: { lateralG: number; topMph: number | null; skidpadTestId?: string | null },
): CornerInputAudit {
  const comfortG = Number.isFinite(settings.lateralG)
    ? Math.max(MIN_CORNER_TARGET_G, Math.min(MAX_CORNER_TARGET_G, settings.lateralG))
    : DEFAULT_CORNER_TARGET_G;
  const matchedTest = publishedSkidpadTest(vehicleId, settings.skidpadTestId);
  const measuredCapG = matchedTest ? Math.round(matchedTest.measuredG * SKIDPAD_CAP_FRACTION * 10_000) / 10_000 : null;
  const effectiveG = measuredCapG === null ? comfortG : Math.min(comfortG, measuredCapG);
  const enteredSpeed = Number.isFinite(settings.topMph) && settings.topMph !== null && settings.topMph >= 10 && settings.topMph <= 350 ? settings.topMph : null;
  return {
    comfortG, effectiveG, matchedTest, measuredCapG,
    demoTopMph: enteredSpeed ?? matchedTest?.topSpeedMph ?? null,
    note: matchedTest
      ? `Model target min(${comfortG.toFixed(2)}g, 0.20 × ${matchedTest.measuredG.toFixed(2)}g test) = ${effectiveG.toFixed(3)}g. Test is for one exact trim/tire; not live grip or a safe speed.`
      : `Unmeasured exact trim/tire: ${comfortG.toFixed(2)}g is a user/comfort model assumption, not a fleet average or known grip.`,
  };
}
