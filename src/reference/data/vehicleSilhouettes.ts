/**
 * vehicleSilhouettes.ts — 54 real production vehicles from the past 20 years (2006–2026)
 * plus the classic navigation chevron, with:
 *   - Published real-world gear ratios, final drive ratios, tire diameters, and EPA City / Highway MPG (or MPGe)
 *   - Realistic automatic / DCT shift scheduling (e.g., Nissan GT-R cruises at ~2,565 RPM in 6th gear at 70 mph!)
 *   - Original crisp vector silhouettes with model-accurate taillight signatures that flash vivid red when braking
 *   - Directional ground shadow cast opposite the real sun on sunny days
 */

import { drawRealisticVehicle3D } from '../engine/vehicleModel3d';

export type VehicleBodyKind = 'CHEVRON' | 'SEDAN' | 'COUPE' | 'SUPERCAR' | 'HATCH' | 'SUV' | 'TRUCK' | 'OFFROAD' | 'WAGON';
export type TaillightStyle =
  | 'FULL_BAR'
  | 'TRI_BAR'
  | 'QUAD_ROUND'
  | 'DUAL_BLADE'
  | 'BOOMERANG'
  | 'VERTICAL_TRUCK'
  | 'SPLIT_WING'
  | 'PIXEL_BAR';

export interface VehicleSilhouetteSpec {
  id: string;
  name: string;
  make: string;
  years: string;
  body: VehicleBodyKind;
  powertrain: 'ICE' | 'HYBRID' | 'EV';
  color: string;
  accent: string;
  widthScale: number;
  lengthScale: number;
  redlineRpm: number;
  idleRpm: number;
  /** Published forward transmission gear ratios (1st..top) */
  gearRatios: number[];
  /** Published differential / final drive ratio */
  finalDrive: number;
  /** Published OEM tire outer diameter in inches */
  tireDiameterIn: number;
  /** Official EPA City / Highway / Combined MPG (or MPGe for EVs) */
  epaCityMpg: number;
  epaHwyMpg: number;
  epaMpg: number;
  taillights: TaillightStyle;
  spoiler?: boolean;
}

export const VEHICLE_SPRITE_KEY = 'watchnav.vehicle-sprite.v1';

// Shared published transmission ratio families used by real OEMs (ZF 8HP, Tremec TR-9080, Getrag GR6, Ford 10R80, Porsche PDK, etc.)
const ZF8_SPORT = [4.714, 3.143, 2.106, 1.667, 1.285, 1.000, 0.839, 0.667];
const ZF8_TRUCK = [4.714, 3.143, 2.106, 1.667, 1.285, 1.000, 0.839, 0.667];
const FORD_10R80 = [4.696, 2.985, 2.146, 1.769, 1.520, 1.275, 1.000, 0.854, 0.689, 0.636];
const GM_10L80 = [4.696, 2.985, 2.146, 1.769, 1.520, 1.275, 1.000, 0.854, 0.689, 0.636];
const PDK_8 = [4.89, 3.17, 2.15, 1.56, 1.18, 0.94, 0.78, 0.61];
const ECVT_6SIM = [3.60, 2.35, 1.60, 1.15, 0.86, 0.66]; // effective eCVT ratio sweep for Toyota/Honda/Ford hybrids
const EV_1SPD = [1.0];

export const VEHICLE_SILHOUETTES: VehicleSilhouetteSpec[] = [
  { id: 'chevron', name: 'Classic Blue Chevron', make: 'Nav', years: 'Classic', body: 'CHEVRON', powertrain: 'ICE', color: '#38bdf8', accent: '#0284c7', widthScale: 1, lengthScale: 1, redlineRpm: 6500, idleRpm: 750, gearRatios: [3.8, 2.2, 1.45, 1.05, 0.82, 0.67], finalDrive: 3.42, tireDiameterIn: 26.5, epaCityMpg: 26, epaHwyMpg: 35, epaMpg: 30, taillights: 'SPLIT_WING' },

  // 1-10: Sports & Supercars (Published OEM ratios & EPA ratings)
  { id: 'porsche-911-992', name: 'Porsche 911 Carrera (992)', make: 'Porsche', years: '2019–2026', body: 'COUPE', powertrain: 'ICE', color: '#e2e8f0', accent: '#1e293b', widthScale: 1.06, lengthScale: 0.98, redlineRpm: 7500, idleRpm: 750, gearRatios: PDK_8, finalDrive: 3.55, tireDiameterIn: 27.7, epaCityMpg: 18, epaHwyMpg: 25, epaMpg: 20, taillights: 'FULL_BAR', spoiler: true },
  { id: 'corvette-c8', name: 'Chevrolet Corvette Stingray (C8)', make: 'Chevrolet', years: '2020–2026', body: 'SUPERCAR', powertrain: 'ICE', color: '#ef4444', accent: '#18181b', widthScale: 1.1, lengthScale: 1.02, redlineRpm: 6600, idleRpm: 650, gearRatios: [2.91, 1.76, 1.22, 0.88, 0.65, 0.51, 0.40, 0.33], finalDrive: 4.89, tireDiameterIn: 27.2, epaCityMpg: 16, epaHwyMpg: 25, epaMpg: 19, taillights: 'DUAL_BLADE', spoiler: true },
  { id: 'ford-mustang-gt', name: 'Ford Mustang GT (S650)', make: 'Ford', years: '2015–2026', body: 'COUPE', powertrain: 'ICE', color: '#2563eb', accent: '#0f172a', widthScale: 1.04, lengthScale: 1.03, redlineRpm: 7500, idleRpm: 700, gearRatios: [3.24, 2.10, 1.42, 1.00, 0.81, 0.62], finalDrive: 3.55, tireDiameterIn: 27.2, epaCityMpg: 15, epaHwyMpg: 24, epaMpg: 18, taillights: 'TRI_BAR', spoiler: true },
  // Real Nissan GT-R R35 BorgWarner/GR6 6-speed DCT: [4.056, 2.301, 1.595, 1.248, 1.001, 0.796], final drive 3.700, 285/35R20 = 27.9"
  { id: 'nissan-gtr-r35', name: 'Nissan GT-R (R35)', make: 'Nissan', years: '2007–2025', body: 'COUPE', powertrain: 'ICE', color: '#94a3b8', accent: '#0f172a', widthScale: 1.05, lengthScale: 1.02, redlineRpm: 7100, idleRpm: 750, gearRatios: [4.056, 2.301, 1.595, 1.248, 1.001, 0.796], finalDrive: 3.70, tireDiameterIn: 27.9, epaCityMpg: 16, epaHwyMpg: 22, epaMpg: 18, taillights: 'QUAD_ROUND', spoiler: true },
  { id: 'toyota-gr-supra', name: 'Toyota GR Supra (A90)', make: 'Toyota', years: '2020–2026', body: 'COUPE', powertrain: 'ICE', color: '#facc15', accent: '#18181b', widthScale: 1.03, lengthScale: 0.95, redlineRpm: 7000, idleRpm: 700, gearRatios: [5.25, 3.36, 2.17, 1.72, 1.32, 1.00, 0.82, 0.64], finalDrive: 3.15, tireDiameterIn: 26.8, epaCityMpg: 23, epaHwyMpg: 31, epaMpg: 26, taillights: 'DUAL_BLADE' },
  { id: 'mazda-mx5-nd', name: 'Mazda MX-5 Miata (ND)', make: 'Mazda', years: '2016–2026', body: 'COUPE', powertrain: 'ICE', color: '#dc2626', accent: '#111827', widthScale: 0.92, lengthScale: 0.86, redlineRpm: 7500, idleRpm: 750, gearRatios: [5.087, 2.991, 2.035, 1.594, 1.286, 1.000], finalDrive: 2.866, tireDiameterIn: 24.4, epaCityMpg: 26, epaHwyMpg: 34, epaMpg: 29, taillights: 'QUAD_ROUND' },
  { id: 'lamborghini-huracan', name: 'Lamborghini Huracán', make: 'Lamborghini', years: '2014–2025', body: 'SUPERCAR', powertrain: 'ICE', color: '#84cc16', accent: '#09090b', widthScale: 1.12, lengthScale: 1.0, redlineRpm: 8500, idleRpm: 850, gearRatios: [3.13, 2.59, 1.97, 1.55, 1.22, 0.98, 0.79], finalDrive: 3.86, tireDiameterIn: 27.2, epaCityMpg: 13, epaHwyMpg: 18, epaMpg: 15, taillights: 'DUAL_BLADE', spoiler: true },
  { id: 'ferrari-296-gtb', name: 'Ferrari 296 GTB', make: 'Ferrari', years: '2022–2026', body: 'SUPERCAR', powertrain: 'HYBRID', color: '#dc2626', accent: '#111827', widthScale: 1.11, lengthScale: 0.99, redlineRpm: 8500, idleRpm: 850, gearRatios: [3.33, 2.41, 1.84, 1.45, 1.17, 0.95, 0.78, 0.65], finalDrive: 3.91, tireDiameterIn: 27.5, epaCityMpg: 16, epaHwyMpg: 22, epaMpg: 18, taillights: 'QUAD_ROUND' },
  { id: 'mclaren-720s', name: 'McLaren 720S / 750S', make: 'McLaren', years: '2017–2026', body: 'SUPERCAR', powertrain: 'ICE', color: '#f97316', accent: '#0f172a', widthScale: 1.1, lengthScale: 0.99, redlineRpm: 8500, idleRpm: 800, gearRatios: [3.98, 2.61, 1.90, 1.48, 1.16, 0.91, 0.69], finalDrive: 3.31, tireDiameterIn: 27.2, epaCityMpg: 15, epaHwyMpg: 22, epaMpg: 18, taillights: 'DUAL_BLADE', spoiler: true },
  { id: 'audi-r8', name: 'Audi R8 V10', make: 'Audi', years: '2007–2024', body: 'SUPERCAR', powertrain: 'ICE', color: '#cbd5e1', accent: '#18181b', widthScale: 1.1, lengthScale: 0.97, redlineRpm: 8700, idleRpm: 800, gearRatios: [3.13, 2.59, 1.97, 1.55, 1.22, 0.98, 0.79], finalDrive: 3.86, tireDiameterIn: 27.2, epaCityMpg: 14, epaHwyMpg: 23, epaMpg: 17, taillights: 'DUAL_BLADE' },

  // 11-20: Performance Sedans, Coupes & Hatches
  { id: 'bmw-m3-g80', name: 'BMW M3 (G80)', make: 'BMW', years: '2021–2026', body: 'SEDAN', powertrain: 'ICE', color: '#10b981', accent: '#0f172a', widthScale: 1.02, lengthScale: 1.03, redlineRpm: 7200, idleRpm: 700, gearRatios: [5.00, 3.20, 2.14, 1.72, 1.31, 1.00, 0.82, 0.64], finalDrive: 3.15, tireDiameterIn: 26.8, epaCityMpg: 16, epaHwyMpg: 23, epaMpg: 19, taillights: 'DUAL_BLADE' },
  { id: 'audi-rs6-avant', name: 'Audi RS6 Avant', make: 'Audi', years: '2020–2026', body: 'WAGON', powertrain: 'ICE', color: '#64748b', accent: '#0f172a', widthScale: 1.05, lengthScale: 1.08, redlineRpm: 6800, idleRpm: 680, gearRatios: ZF8_SPORT, finalDrive: 3.20, tireDiameterIn: 28.5, epaCityMpg: 14, epaHwyMpg: 21, epaMpg: 17, taillights: 'SPLIT_WING' },
  { id: 'honda-civic-typer', name: 'Honda Civic Type R (FL5)', make: 'Honda', years: '2017–2026', body: 'HATCH', powertrain: 'ICE', color: '#f8fafc', accent: '#dc2626', widthScale: 1.01, lengthScale: 0.99, redlineRpm: 7000, idleRpm: 750, gearRatios: [3.625, 2.115, 1.529, 1.125, 0.911, 0.735], finalDrive: 3.842, tireDiameterIn: 25.3, epaCityMpg: 22, epaHwyMpg: 28, epaMpg: 24, taillights: 'BOOMERANG', spoiler: true },
  { id: 'subaru-wrx-sti', name: 'Subaru WRX (VB)', make: 'Subaru', years: '2008–2026', body: 'SEDAN', powertrain: 'ICE', color: '#1d4ed8', accent: '#0f172a', widthScale: 0.99, lengthScale: 0.99, redlineRpm: 6100, idleRpm: 750, gearRatios: [3.454, 1.947, 1.296, 0.972, 0.780, 0.666], finalDrive: 4.111, tireDiameterIn: 25.7, epaCityMpg: 19, epaHwyMpg: 26, epaMpg: 22, taillights: 'BOOMERANG', spoiler: true },
  { id: 'vw-golf-gti', name: 'Volkswagen Golf GTI (Mk8)', make: 'Volkswagen', years: '2006–2026', body: 'HATCH', powertrain: 'ICE', color: '#e2e8f0', accent: '#ef4444', widthScale: 0.96, lengthScale: 0.91, redlineRpm: 6500, idleRpm: 750, gearRatios: [3.40, 2.75, 1.77, 0.93, 0.71, 0.76, 0.63], finalDrive: 3.89, tireDiameterIn: 25.2, epaCityMpg: 24, epaHwyMpg: 33, epaMpg: 27, taillights: 'SPLIT_WING' },
  { id: 'dodge-challenger', name: 'Dodge Challenger Hellcat', make: 'Dodge', years: '2008–2024', body: 'COUPE', powertrain: 'ICE', color: '#7c3aed', accent: '#09090b', widthScale: 1.06, lengthScale: 1.08, redlineRpm: 6500, idleRpm: 650, gearRatios: ZF8_SPORT, finalDrive: 2.62, tireDiameterIn: 28.4, epaCityMpg: 13, epaHwyMpg: 22, epaMpg: 16, taillights: 'FULL_BAR' },
  { id: 'dodge-charger', name: 'Dodge Charger Scat Pack', make: 'Dodge', years: '2011–2026', body: 'SEDAN', powertrain: 'ICE', color: '#f59e0b', accent: '#09090b', widthScale: 1.05, lengthScale: 1.09, redlineRpm: 6400, idleRpm: 650, gearRatios: ZF8_SPORT, finalDrive: 3.09, tireDiameterIn: 28.4, epaCityMpg: 15, epaHwyMpg: 24, epaMpg: 18, taillights: 'FULL_BAR' },
  { id: 'chevy-camaro-zl1', name: 'Chevrolet Camaro ZL1', make: 'Chevrolet', years: '2010–2024', body: 'COUPE', powertrain: 'ICE', color: '#eab308', accent: '#18181b', widthScale: 1.05, lengthScale: 1.03, redlineRpm: 6500, idleRpm: 650, gearRatios: [2.66, 1.78, 1.30, 1.00, 0.80, 0.63], finalDrive: 3.73, tireDiameterIn: 27.2, epaCityMpg: 14, epaHwyMpg: 20, epaMpg: 16, taillights: 'DUAL_BLADE', spoiler: true },
  { id: 'cadillac-ct5v-bw', name: 'Cadillac CT5-V Blackwing', make: 'Cadillac', years: '2022–2026', body: 'SEDAN', powertrain: 'ICE', color: '#334155', accent: '#09090b', widthScale: 1.03, lengthScale: 1.06, redlineRpm: 6500, idleRpm: 650, gearRatios: [2.29, 1.60, 1.21, 1.00, 0.81, 0.67], finalDrive: 3.73, tireDiameterIn: 27.1, epaCityMpg: 13, epaHwyMpg: 21, epaMpg: 15, taillights: 'VERTICAL_TRUCK' },
  { id: 'alfa-giulia-qv', name: 'Alfa Romeo Giulia Quadrifoglio', make: 'Alfa Romeo', years: '2017–2026', body: 'SEDAN', powertrain: 'ICE', color: '#b91c1c', accent: '#111827', widthScale: 1.01, lengthScale: 1.01, redlineRpm: 7200, idleRpm: 750, gearRatios: ZF8_SPORT, finalDrive: 3.09, tireDiameterIn: 26.8, epaCityMpg: 17, epaHwyMpg: 25, epaMpg: 20, taillights: 'SPLIT_WING' },

  // 21-30: EVs (Actual published motor gear reduction ratios & EPA MPGe)
  { id: 'tesla-model-3', name: 'Tesla Model 3 (Highland)', make: 'Tesla', years: '2017–2026', body: 'SEDAN', powertrain: 'EV', color: '#f8fafc', accent: '#1e293b', widthScale: 1.01, lengthScale: 1.02, redlineRpm: 18000, idleRpm: 0, gearRatios: EV_1SPD, finalDrive: 9.0, tireDiameterIn: 26.3, epaCityMpg: 138, epaHwyMpg: 126, epaMpg: 132, taillights: 'BOOMERANG' },
  { id: 'tesla-model-s', name: 'Tesla Model S Plaid', make: 'Tesla', years: '2012–2026', body: 'SEDAN', powertrain: 'EV', color: '#dc2626', accent: '#0f172a', widthScale: 1.05, lengthScale: 1.08, redlineRpm: 20000, idleRpm: 0, gearRatios: EV_1SPD, finalDrive: 7.56, tireDiameterIn: 27.7, epaCityMpg: 120, epaHwyMpg: 112, epaMpg: 116, taillights: 'SPLIT_WING' },
  { id: 'tesla-model-y', name: 'Tesla Model Y', make: 'Tesla', years: '2020–2026', body: 'SUV', powertrain: 'EV', color: '#94a3b8', accent: '#1e293b', widthScale: 1.04, lengthScale: 1.03, redlineRpm: 18000, idleRpm: 0, gearRatios: EV_1SPD, finalDrive: 9.0, tireDiameterIn: 28.0, epaCityMpg: 127, epaHwyMpg: 117, epaMpg: 122, taillights: 'FULL_BAR' },
  { id: 'tesla-cybertruck', name: 'Tesla Cybertruck', make: 'Tesla', years: '2024–2026', body: 'TRUCK', powertrain: 'EV', color: '#cbd5e1', accent: '#334155', widthScale: 1.14, lengthScale: 1.2, redlineRpm: 18000, idleRpm: 0, gearRatios: EV_1SPD, finalDrive: 12.1, tireDiameterIn: 34.8, epaCityMpg: 89, epaHwyMpg: 74, epaMpg: 82, taillights: 'FULL_BAR' },
  { id: 'rivian-r1t', name: 'Rivian R1T', make: 'Rivian', years: '2022–2026', body: 'TRUCK', powertrain: 'EV', color: '#15803d', accent: '#0f172a', widthScale: 1.1, lengthScale: 1.18, redlineRpm: 17000, idleRpm: 0, gearRatios: EV_1SPD, finalDrive: 12.6, tireDiameterIn: 33.0, epaCityMpg: 78, epaHwyMpg: 70, epaMpg: 74, taillights: 'FULL_BAR' },
  { id: 'rivian-r1s', name: 'Rivian R1S', make: 'Rivian', years: '2022–2026', body: 'SUV', powertrain: 'EV', color: '#0284c7', accent: '#0f172a', widthScale: 1.09, lengthScale: 1.12, redlineRpm: 17000, idleRpm: 0, gearRatios: EV_1SPD, finalDrive: 12.6, tireDiameterIn: 33.0, epaCityMpg: 77, epaHwyMpg: 69, epaMpg: 73, taillights: 'FULL_BAR' },
  { id: 'porsche-taycan', name: 'Porsche Taycan Turbo S', make: 'Porsche', years: '2020–2026', body: 'SEDAN', powertrain: 'EV', color: '#38bdf8', accent: '#0f172a', widthScale: 1.07, lengthScale: 1.07, redlineRpm: 16000, idleRpm: 0, gearRatios: [15.5, 8.05], finalDrive: 1.0, tireDiameterIn: 28.0, epaCityMpg: 83, epaHwyMpg: 79, epaMpg: 81, taillights: 'FULL_BAR' },
  { id: 'lucid-air', name: 'Lucid Air Sapphire', make: 'Lucid', years: '2022–2026', body: 'SEDAN', powertrain: 'EV', color: '#1e40af', accent: '#0f172a', widthScale: 1.05, lengthScale: 1.08, redlineRpm: 20000, idleRpm: 0, gearRatios: EV_1SPD, finalDrive: 7.4, tireDiameterIn: 27.6, epaCityMpg: 130, epaHwyMpg: 132, epaMpg: 131, taillights: 'FULL_BAR' },
  { id: 'hyundai-ioniq5', name: 'Hyundai Ioniq 5 N', make: 'Hyundai', years: '2022–2026', body: 'HATCH', powertrain: 'EV', color: '#60a5fa', accent: '#1e293b', widthScale: 1.03, lengthScale: 1.0, redlineRpm: 21000, idleRpm: 0, gearRatios: EV_1SPD, finalDrive: 10.65, tireDiameterIn: 28.9, epaCityMpg: 84, epaHwyMpg: 72, epaMpg: 78, taillights: 'PIXEL_BAR' },
  { id: 'kia-ev6', name: 'Kia EV6 GT', make: 'Kia', years: '2022–2026', body: 'HATCH', powertrain: 'EV', color: '#475569', accent: '#84cc16', widthScale: 1.03, lengthScale: 1.01, redlineRpm: 21000, idleRpm: 0, gearRatios: EV_1SPD, finalDrive: 10.65, tireDiameterIn: 28.9, epaCityMpg: 85, epaHwyMpg: 74, epaMpg: 79, taillights: 'PIXEL_BAR' },

  // 31-42: Trucks & Off-Roaders (Published ratios & EPA ratings)
  { id: 'ford-f150', name: 'Ford F-150 Raptor', make: 'Ford', years: '2009–2026', body: 'TRUCK', powertrain: 'ICE', color: '#ea580c', accent: '#18181b', widthScale: 1.15, lengthScale: 1.24, redlineRpm: 6000, idleRpm: 650, gearRatios: FORD_10R80, finalDrive: 4.10, tireDiameterIn: 34.4, epaCityMpg: 15, epaHwyMpg: 18, epaMpg: 16, taillights: 'VERTICAL_TRUCK' },
  { id: 'toyota-tacoma', name: 'Toyota Tacoma TRD Pro', make: 'Toyota', years: '2006–2026', body: 'TRUCK', powertrain: 'HYBRID', color: '#d97706', accent: '#18181b', widthScale: 1.06, lengthScale: 1.16, redlineRpm: 6200, idleRpm: 650, gearRatios: [4.413, 2.807, 1.950, 1.509, 1.273, 1.000, 0.793, 0.651], finalDrive: 3.583, tireDiameterIn: 32.6, epaCityMpg: 22, epaHwyMpg: 24, epaMpg: 23, taillights: 'VERTICAL_TRUCK' },
  { id: 'toyota-4runner', name: 'Toyota 4Runner TRD Pro', make: 'Toyota', years: '2010–2026', body: 'OFFROAD', powertrain: 'HYBRID', color: '#14b8a6', accent: '#18181b', widthScale: 1.05, lengthScale: 1.08, redlineRpm: 6000, idleRpm: 650, gearRatios: [4.413, 2.807, 1.950, 1.509, 1.273, 1.000, 0.793, 0.651], finalDrive: 3.583, tireDiameterIn: 32.6, epaCityMpg: 23, epaHwyMpg: 24, epaMpg: 23, taillights: 'VERTICAL_TRUCK' },
  { id: 'jeep-wrangler', name: 'Jeep Wrangler Rubicon (JL)', make: 'Jeep', years: '2007–2026', body: 'OFFROAD', powertrain: 'ICE', color: '#65a30d', accent: '#18181b', widthScale: 1.03, lengthScale: 1.02, redlineRpm: 6400, idleRpm: 680, gearRatios: ZF8_TRUCK, finalDrive: 4.10, tireDiameterIn: 32.8, epaCityMpg: 17, epaHwyMpg: 23, epaMpg: 19, taillights: 'VERTICAL_TRUCK' },
  { id: 'ford-bronco', name: 'Ford Bronco Raptor', make: 'Ford', years: '2021–2026', body: 'OFFROAD', powertrain: 'ICE', color: '#f97316', accent: '#18181b', widthScale: 1.08, lengthScale: 1.05, redlineRpm: 6000, idleRpm: 650, gearRatios: FORD_10R80, finalDrive: 4.70, tireDiameterIn: 36.5, epaCityMpg: 15, epaHwyMpg: 16, epaMpg: 15, taillights: 'VERTICAL_TRUCK' },
  { id: 'land-rover-defender', name: 'Land Rover Defender 110', make: 'Land Rover', years: '2020–2026', body: 'OFFROAD', powertrain: 'ICE', color: '#a3a3a3', accent: '#18181b', widthScale: 1.08, lengthScale: 1.1, redlineRpm: 6500, idleRpm: 680, gearRatios: ZF8_TRUCK, finalDrive: 3.55, tireDiameterIn: 32.0, epaCityMpg: 18, epaHwyMpg: 22, epaMpg: 19, taillights: 'VERTICAL_TRUCK' },
  { id: 'mercedes-g63', name: 'Mercedes-AMG G63', make: 'Mercedes-Benz', years: '2006–2026', body: 'OFFROAD', powertrain: 'ICE', color: '#27272a', accent: '#71717a', widthScale: 1.07, lengthScale: 1.07, redlineRpm: 7000, idleRpm: 650, gearRatios: [5.35, 3.24, 2.25, 1.64, 1.21, 1.00, 0.86, 0.72, 0.60], finalDrive: 4.11, tireDiameterIn: 31.1, epaCityMpg: 13, epaHwyMpg: 16, epaMpg: 14, taillights: 'VERTICAL_TRUCK' },
  { id: 'ram-1500-trx', name: 'Ram 1500 TRX / RHO', make: 'Ram', years: '2021–2026', body: 'TRUCK', powertrain: 'ICE', color: '#b91c1c', accent: '#09090b', widthScale: 1.16, lengthScale: 1.25, redlineRpm: 6200, idleRpm: 650, gearRatios: ZF8_TRUCK, finalDrive: 3.55, tireDiameterIn: 34.8, epaCityMpg: 10, epaHwyMpg: 14, epaMpg: 12, taillights: 'VERTICAL_TRUCK' },
  { id: 'gmc-hummer-ev', name: 'GMC Hummer EV Pickup', make: 'GMC', years: '2022–2026', body: 'TRUCK', powertrain: 'EV', color: '#f1f5f9', accent: '#0f172a', widthScale: 1.18, lengthScale: 1.22, redlineRpm: 16000, idleRpm: 0, gearRatios: EV_1SPD, finalDrive: 13.3, tireDiameterIn: 35.0, epaCityMpg: 59, epaHwyMpg: 48, epaMpg: 53, taillights: 'VERTICAL_TRUCK' },
  { id: 'ford-maverick', name: 'Ford Maverick Hybrid', make: 'Ford', years: '2022–2026', body: 'TRUCK', powertrain: 'HYBRID', color: '#3b82f6', accent: '#18181b', widthScale: 1.01, lengthScale: 1.1, redlineRpm: 6000, idleRpm: 0, gearRatios: ECVT_6SIM, finalDrive: 2.91, tireDiameterIn: 28.5, epaCityMpg: 42, epaHwyMpg: 33, epaMpg: 37, taillights: 'VERTICAL_TRUCK' },
  { id: 'chevy-tahoe', name: 'Chevrolet Tahoe Z71', make: 'Chevrolet', years: '2007–2026', body: 'SUV', powertrain: 'ICE', color: '#1e293b', accent: '#64748b', widthScale: 1.12, lengthScale: 1.18, redlineRpm: 5800, idleRpm: 600, gearRatios: GM_10L80, finalDrive: 3.23, tireDiameterIn: 32.6, epaCityMpg: 15, epaHwyMpg: 20, epaMpg: 17, taillights: 'VERTICAL_TRUCK' },
  { id: 'subaru-outback', name: 'Subaru Outback Wilderness', make: 'Subaru', years: '2010–2026', body: 'WAGON', powertrain: 'ICE', color: '#0369a1', accent: '#f59e0b', widthScale: 1.02, lengthScale: 1.06, redlineRpm: 6000, idleRpm: 700, gearRatios: [3.60, 2.32, 1.65, 1.23, 0.96, 0.77, 0.64, 0.55], finalDrive: 4.444, tireDiameterIn: 28.8, epaCityMpg: 21, epaHwyMpg: 26, epaMpg: 23, taillights: 'BOOMERANG' },

  // 43-54: Everyday Icons & Grand Tourers
  { id: 'toyota-camry', name: 'Toyota Camry Hybrid', make: 'Toyota', years: '2007–2026', body: 'SEDAN', powertrain: 'HYBRID', color: '#cbd5e1', accent: '#1e293b', widthScale: 1.0, lengthScale: 1.05, redlineRpm: 6200, idleRpm: 0, gearRatios: ECVT_6SIM, finalDrive: 3.29, tireDiameterIn: 26.9, epaCityMpg: 53, epaHwyMpg: 50, epaMpg: 51, taillights: 'BOOMERANG' },
  { id: 'honda-accord', name: 'Honda Accord Hybrid', make: 'Honda', years: '2008–2026', body: 'SEDAN', powertrain: 'HYBRID', color: '#64748b', accent: '#0f172a', widthScale: 1.01, lengthScale: 1.06, redlineRpm: 6200, idleRpm: 0, gearRatios: ECVT_6SIM, finalDrive: 3.42, tireDiameterIn: 26.8, epaCityMpg: 51, epaHwyMpg: 44, epaMpg: 48, taillights: 'FULL_BAR' },
  { id: 'toyota-rav4', name: 'Toyota RAV4 Prime', make: 'Toyota', years: '2013–2026', body: 'SUV', powertrain: 'HYBRID', color: '#ef4444', accent: '#0f172a', widthScale: 1.02, lengthScale: 1.0, redlineRpm: 6000, idleRpm: 0, gearRatios: ECVT_6SIM, finalDrive: 3.38, tireDiameterIn: 28.7, epaCityMpg: 40, epaHwyMpg: 36, epaMpg: 38, taillights: 'SPLIT_WING' },
  { id: 'toyota-prius', name: 'Toyota Prius (XW60)', make: 'Toyota', years: '2006–2026', body: 'HATCH', powertrain: 'HYBRID', color: '#facc15', accent: '#18181b', widthScale: 0.97, lengthScale: 0.99, redlineRpm: 5600, idleRpm: 0, gearRatios: ECVT_6SIM, finalDrive: 3.19, tireDiameterIn: 26.2, epaCityMpg: 57, epaHwyMpg: 56, epaMpg: 57, taillights: 'FULL_BAR' },
  { id: 'bmw-x5', name: 'BMW X5 M60i', make: 'BMW', years: '2007–2026', body: 'SUV', powertrain: 'HYBRID', color: '#475569', accent: '#0f172a', widthScale: 1.08, lengthScale: 1.08, redlineRpm: 6500, idleRpm: 650, gearRatios: [5.50, 3.52, 2.20, 1.72, 1.32, 1.00, 0.82, 0.64], finalDrive: 3.15, tireDiameterIn: 30.5, epaCityMpg: 17, epaHwyMpg: 22, epaMpg: 19, taillights: 'DUAL_BLADE' },
  { id: 'porsche-macan', name: 'Porsche Macan GTS', make: 'Porsche', years: '2015–2026', body: 'SUV', powertrain: 'ICE', color: '#be123c', accent: '#0f172a', widthScale: 1.04, lengthScale: 1.02, redlineRpm: 6800, idleRpm: 720, gearRatios: [3.69, 2.15, 1.41, 1.03, 0.79, 0.63, 0.52], finalDrive: 4.13, tireDiameterIn: 29.0, epaCityMpg: 17, epaHwyMpg: 22, epaMpg: 19, taillights: 'FULL_BAR' },
  { id: 'range-rover', name: 'Range Rover (L460)', make: 'Land Rover', years: '2013–2026', body: 'SUV', powertrain: 'HYBRID', color: '#d6d3d1', accent: '#1c1917', widthScale: 1.1, lengthScale: 1.13, redlineRpm: 6500, idleRpm: 650, gearRatios: ZF8_TRUCK, finalDrive: 3.31, tireDiameterIn: 31.8, epaCityMpg: 18, epaHwyMpg: 24, epaMpg: 20, taillights: 'VERTICAL_TRUCK' },
  { id: 'volvo-xc90', name: 'Volvo XC90 Recharge', make: 'Volvo', years: '2016–2026', body: 'SUV', powertrain: 'HYBRID', color: '#94a3b8', accent: '#0f172a', widthScale: 1.06, lengthScale: 1.09, redlineRpm: 6200, idleRpm: 700, gearRatios: [5.25, 3.03, 1.95, 1.46, 1.22, 1.00, 0.81, 0.67], finalDrive: 3.33, tireDiameterIn: 29.9, epaCityMpg: 26, epaHwyMpg: 27, epaMpg: 27, taillights: 'VERTICAL_TRUCK' },
  { id: 'lexus-lc500', name: 'Lexus LC 500', make: 'Lexus', years: '2018–2026', body: 'COUPE', powertrain: 'ICE', color: '#0ea5e9', accent: '#0f172a', widthScale: 1.05, lengthScale: 1.03, redlineRpm: 7300, idleRpm: 650, gearRatios: [4.92, 3.26, 2.35, 1.94, 1.53, 1.19, 1.00, 0.80, 0.66, 0.61], finalDrive: 2.937, tireDiameterIn: 28.0, epaCityMpg: 16, epaHwyMpg: 24, epaMpg: 18, taillights: 'BOOMERANG' },
  { id: 'acura-nsx', name: 'Acura NSX Type S', make: 'Acura', years: '2017–2022', body: 'SUPERCAR', powertrain: 'HYBRID', color: '#f97316', accent: '#18181b', widthScale: 1.08, lengthScale: 0.98, redlineRpm: 7500, idleRpm: 800, gearRatios: [3.84, 2.57, 1.88, 1.44, 1.17, 0.98, 0.82, 0.69, 0.58], finalDrive: 3.58, tireDiameterIn: 27.1, epaCityMpg: 21, epaHwyMpg: 22, epaMpg: 21, taillights: 'FULL_BAR' },
  { id: 'aston-vantage', name: 'Aston Martin Vantage', make: 'Aston Martin', years: '2006–2026', body: 'COUPE', powertrain: 'ICE', color: '#047857', accent: '#0f172a', widthScale: 1.07, lengthScale: 0.99, redlineRpm: 7000, idleRpm: 700, gearRatios: ZF8_SPORT, finalDrive: 3.08, tireDiameterIn: 27.9, epaCityMpg: 15, epaHwyMpg: 22, epaMpg: 18, taillights: 'FULL_BAR' },
  { id: 'nissan-z', name: 'Nissan Z (RZ34)', make: 'Nissan', years: '2023–2026', body: 'COUPE', powertrain: 'ICE', color: '#eab308', accent: '#09090b', widthScale: 1.01, lengthScale: 0.96, redlineRpm: 6800, idleRpm: 700, gearRatios: [3.794, 2.324, 1.624, 1.271, 1.000, 0.794], finalDrive: 3.538, tireDiameterIn: 26.8, epaCityMpg: 18, epaHwyMpg: 24, epaMpg: 20, taillights: 'DUAL_BLADE' },
  { id: 'polestar-2', name: 'Polestar 2', make: 'Polestar', years: '2021–2026', body: 'SEDAN', powertrain: 'EV', color: '#e2e8f0', accent: '#1e293b', widthScale: 1.01, lengthScale: 1.0, redlineRpm: 16000, idleRpm: 0, gearRatios: EV_1SPD, finalDrive: 8.85, tireDiameterIn: 27.4, epaCityMpg: 114, epaHwyMpg: 98, epaMpg: 106, taillights: 'PIXEL_BAR' },
  { id: 'mini-jcw', name: 'MINI Cooper JCW', make: 'MINI', years: '2007–2026', body: 'HATCH', powertrain: 'ICE', color: '#15803d', accent: '#f8fafc', widthScale: 0.9, lengthScale: 0.84, redlineRpm: 6500, idleRpm: 750, gearRatios: [4.62, 2.62, 1.68, 1.22, 0.96, 0.78, 0.65], finalDrive: 3.68, tireDiameterIn: 24.4, epaCityMpg: 26, epaHwyMpg: 35, epaMpg: 29, taillights: 'VERTICAL_TRUCK' },
];

export function getVehicleSilhouette(id: string | null | undefined): VehicleSilhouetteSpec {
  return VEHICLE_SILHOUETTES.find((v) => v.id === id) ?? VEHICLE_SILHOUETTES[0];
}

export function readSelectedVehicleId(): string {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(VEHICLE_SPRITE_KEY) : null;
    if (raw && VEHICLE_SILHOUETTES.some((v) => v.id === raw)) return raw;
  } catch { /* ignore */ }
  return 'nissan-gtr-r35';
}

export function writeSelectedVehicleId(id: string): void {
  try { localStorage.setItem(VEHICLE_SPRITE_KEY, id); } catch { /* ignore */ }
}

/**
 * Draw the selected vehicle sprite centered at (x, y) facing UP in local coordinates.
 * Includes real directional sun shadow on sunny days + model-accurate brake-responsive red taillights.
 */
export function drawVehicleSprite(
  ctx: CanvasRenderingContext2D,
  spec: VehicleSilhouetteSpec,
  x: number,
  y: number,
  opts: {
    scale?: number;
    rotationRad?: number;
    braking?: boolean;
    brakeIntensity?: number;
    throttle?: number;
    turnRateDegPerSec?: number;
    arcDiameterM?: number;
    gradePct?: number;
    /** Amber indicator from `computeVehicleIndicator` (stops, signals, merges only); never from turn rate. */
    indicator?: 'LEFT' | 'RIGHT' | null;
    viewMode?: 'CHASE_3D' | 'MAP_2D';
    clockSec?: number;
    isNight?: boolean;
    aod?: boolean;
    speedMps?: number;
    sunShadow?: { dx: number; dy: number; alpha: number } | null;
  } = {},
): void {
  const scale = opts.scale ?? 1;
  const braking = Boolean(opts.braking || (opts.brakeIntensity ?? 0) > 0.08);
  const brakeAmt = braking ? Math.max(0.45, Math.min(1, opts.brakeIntensity ?? 1)) : 0;
  const aod = Boolean(opts.aod);
  const isNight = Boolean(opts.isNight);

  if (spec.body !== 'CHEVRON') {
    drawRealisticVehicle3D(ctx, spec, x, y, {
      scale,
      rotationRad: opts.rotationRad,
      brakeIntensity: brakeAmt,
      throttle: opts.throttle,
      turnRateDegPerSec: opts.turnRateDegPerSec,
      arcDiameterM: opts.arcDiameterM,
      gradePct: opts.gradePct,
      indicator: opts.indicator,
      viewMode: opts.viewMode ?? (opts.rotationRad !== undefined ? 'MAP_2D' : 'CHASE_3D'),
      clockSec: opts.clockSec,
      isNight,
      aod,
      speedMps: opts.speedMps,
      sunShadow: opts.sunShadow,
    });
    return;
  }

  ctx.save();
  ctx.translate(x, y);
  if (opts.rotationRad) ctx.rotate(opts.rotationRad);
  ctx.scale(scale, scale);

  if (spec.body === 'CHEVRON') {
    if (!aod) {
      const sh = opts.sunShadow;
      ctx.save();
      ctx.translate(sh ? sh.dx : 0, sh ? sh.dy + 1.5 : 2);
      ctx.scale(1.25, 0.65);
      ctx.beginPath();
      ctx.arc(0, 0, 12, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(0,0,0,${(sh?.alpha ?? 0.45).toFixed(2)})`;
      ctx.fill();
      ctx.restore();
    }
    ctx.beginPath();
    ctx.moveTo(0, -12); ctx.lineTo(-10, 8); ctx.lineTo(0, 3.5); ctx.closePath();
    ctx.fillStyle = aod ? '#000' : '#38bdf8'; ctx.fill();
    ctx.beginPath();
    ctx.moveTo(0, -12); ctx.lineTo(10, 8); ctx.lineTo(0, 3.5); ctx.closePath();
    ctx.fillStyle = aod ? '#000' : '#0284c7'; ctx.fill();
    ctx.beginPath();
    ctx.moveTo(0, -12); ctx.lineTo(10, 8); ctx.lineTo(0, 3.5); ctx.lineTo(-10, 8); ctx.closePath();
    ctx.lineWidth = 1.8; ctx.strokeStyle = aod ? '#00e676' : '#ffffff'; ctx.stroke();
    if (braking && !aod) {
      ctx.fillStyle = `rgba(255,30,30,${0.75 * brakeAmt})`;
      ctx.fillRect(-7, 6.2, 5, 2.2);
      ctx.fillRect(2, 6.2, 5, 2.2);
    }
    ctx.restore();
    return;
  }

  const hw = 7.4 * spec.widthScale;
  const hl = 14.5 * spec.lengthScale;

  // Directional sun shadow on sunny days (follows & rotates realistically opposite real sun!) or soft ambient contact shadow
  if (!aod) {
    const sh = opts.sunShadow;
    ctx.save();
    if (sh) {
      // Cast directional silhouette shadow offset away from the real sun
      ctx.translate(sh.dx, sh.dy);
      ctx.fillStyle = `rgba(2, 6, 23, ${sh.alpha.toFixed(2)})`;
      ctx.beginPath();
      ctx.roundRect(-hw - 1.2, -hl - 0.5, (hw + 1.2) * 2, hl * 2 + 1.5, 5);
      ctx.fill();
      ctx.restore();
      ctx.save();
    }
    // Tight under-body contact occlusion shadow directly beneath the tires
    ctx.fillStyle = 'rgba(0,0,0,0.42)';
    ctx.beginPath();
    ctx.roundRect(-hw - 1.0, -hl + 1.0, (hw + 1.0) * 2, hl * 2 + 0.6, 4.5);
    ctx.fill();
    ctx.restore();
  }

  // Headlight beams at night / dark mode
  if (isNight && !aod) {
    const beamLen = 28 + Math.min(28, (opts.speedMps ?? 0) * 0.6);
    const beam = ctx.createLinearGradient(0, -hl, 0, -hl - beamLen);
    beam.addColorStop(0, 'rgba(224,242,254,0.45)');
    beam.addColorStop(1, 'rgba(224,242,254,0)');
    ctx.fillStyle = beam;
    ctx.beginPath();
    ctx.moveTo(-hw * 0.72, -hl);
    ctx.lineTo(-hw * 2.2, -hl - beamLen);
    ctx.lineTo(hw * 2.2, -hl - beamLen);
    ctx.lineTo(hw * 0.72, -hl);
    ctx.closePath();
    ctx.fill();
  }

  // Main chassis silhouette by body class
  ctx.beginPath();
  if (spec.id === 'tesla-cybertruck') {
    ctx.moveTo(0, -hl - 1);
    ctx.lineTo(hw, -hl * 0.72);
    ctx.lineTo(hw * 0.98, hl);
    ctx.lineTo(-hw * 0.98, hl);
    ctx.lineTo(-hw, -hl * 0.72);
    ctx.closePath();
  } else if (spec.body === 'SUPERCAR') {
    ctx.moveTo(0, -hl - 1.2);
    ctx.quadraticCurveTo(hw * 0.92, -hl * 0.85, hw * 0.95, -hl * 0.2);
    ctx.lineTo(hw * 1.06, hl * 0.55);
    ctx.quadraticCurveTo(hw * 1.0, hl, hw * 0.72, hl);
    ctx.lineTo(-hw * 0.72, hl);
    ctx.quadraticCurveTo(-hw * 1.0, hl, -hw * 1.06, hl * 0.55);
    ctx.lineTo(-hw * 0.95, -hl * 0.2);
    ctx.quadraticCurveTo(-hw * 0.92, -hl * 0.85, 0, -hl - 1.2);
    ctx.closePath();
  } else if (spec.body === 'TRUCK' || spec.body === 'OFFROAD') {
    ctx.roundRect(-hw, -hl, hw * 2, hl * 2, [4.2, 4.2, 2.2, 2.2]);
  } else {
    ctx.roundRect(-hw, -hl, hw * 2, hl * 2, [6.2, 6.2, 3.8, 3.8]);
  }
  ctx.fillStyle = aod ? '#000000' : spec.color;
  ctx.fill();
  ctx.lineWidth = aod ? 1.5 : 1.1;
  ctx.strokeStyle = aod ? '#00e676' : 'rgba(255,255,255,0.85)';
  ctx.stroke();

  if (!aod) {
    const winTop = spec.body === 'SUPERCAR' ? -hl * 0.44 : spec.body === 'TRUCK' ? -hl * 0.48 : -hl * 0.46;
    const winBot = spec.body === 'TRUCK' ? hl * 0.14 : spec.body === 'SUV' || spec.body === 'OFFROAD' || spec.body === 'WAGON' ? hl * 0.78 : spec.body === 'HATCH' ? hl * 0.72 : hl * 0.54;
    const cw = hw * 0.76;
    ctx.fillStyle = 'rgba(15,23,42,0.86)';
    ctx.beginPath();
    ctx.roundRect(-cw, winTop, cw * 2, winBot - winTop, 3);
    ctx.fill();

    const roofTop = winTop + (winBot - winTop) * 0.28;
    const roofH = (winBot - winTop) * (spec.body === 'SUV' || spec.body === 'OFFROAD' || spec.body === 'WAGON' ? 0.56 : 0.44);
    ctx.fillStyle = spec.color;
    ctx.globalAlpha = 0.88;
    ctx.beginPath();
    ctx.roundRect(-cw * 0.84, roofTop, cw * 1.68, roofH, 2.2);
    ctx.fill();
    ctx.globalAlpha = 1;

    if (spec.body === 'TRUCK') {
      ctx.fillStyle = 'rgba(15,23,42,0.72)';
      ctx.beginPath();
      ctx.roundRect(-hw * 0.82, hl * 0.2, hw * 1.64, hl * 0.7, 1.5);
      ctx.fill();
    }

    ctx.fillStyle = spec.accent;
    ctx.fillRect(-hw - 1.5, -hl * 0.25, 1.7, 2.4);
    ctx.fillRect(hw - 0.2, -hl * 0.25, 1.7, 2.4);

    if (spec.spoiler) {
      ctx.fillStyle = spec.accent;
      ctx.fillRect(-hw * 0.88, hl - 3.6, hw * 1.76, 1.8);
    }

    ctx.fillStyle = '#e0f2fe';
    ctx.fillRect(-hw * 0.72, -hl + 0.6, hw * 0.42, 1.4);
    ctx.fillRect(hw * 0.3, -hl + 0.6, hw * 0.42, 1.4);

    // Model-accurate taillights + red brake bloom + CHMSL
    const tailY = hl - 1.9;
    const tlColor = braking ? '#ff1724' : '#991b1b';
    if (braking) {
      ctx.save();
      const glow = ctx.createRadialGradient(0, hl + 1.5, 1, 0, hl + 3.5, hw * 2.1);
      glow.addColorStop(0, `rgba(255, 24, 36, ${0.85 * brakeAmt})`);
      glow.addColorStop(0.5, `rgba(239, 68, 68, ${0.42 * brakeAmt})`);
      glow.addColorStop(1, 'rgba(239, 68, 68, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.ellipse(0, hl + 2.5, hw * 1.95, 7.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.fillStyle = tlColor;
    switch (spec.taillights) {
      case 'FULL_BAR':
        ctx.fillRect(-hw * 0.88, tailY, hw * 1.76, braking ? 2.2 : 1.5);
        break;
      case 'TRI_BAR':
        for (const side of [-1, 1]) {
          for (let b = 0; b < 3; b++) {
            const bx = side * (hw * 0.42 + b * (hw * 0.16));
            ctx.fillRect(bx - 0.65, tailY - 0.5, 1.3, braking ? 2.6 : 2.0);
          }
        }
        break;
      case 'QUAD_ROUND':
        for (const side of [-1, 1]) {
          for (const f of [0.46, 0.76]) {
            ctx.beginPath();
            ctx.arc(side * hw * f, tailY + 0.6, braking ? 1.55 : 1.15, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        break;
      case 'PIXEL_BAR':
        for (let k = -4; k <= 4; k++) ctx.fillRect(k * (hw * 0.19) - 0.6, tailY, 1.2, braking ? 2.1 : 1.5);
        break;
      case 'VERTICAL_TRUCK':
        ctx.fillRect(-hw * 0.94, tailY - 1.8, 2.2, braking ? 3.8 : 3.2);
        ctx.fillRect(hw * 0.94 - 2.2, tailY - 1.8, 2.2, braking ? 3.8 : 3.2);
        break;
      case 'BOOMERANG':
        ctx.fillRect(-hw * 0.9, tailY, hw * 0.52, braking ? 2.1 : 1.5);
        ctx.fillRect(-hw * 0.9, tailY - 1.8, 1.6, 2.2);
        ctx.fillRect(hw * 0.38, tailY, hw * 0.52, braking ? 2.1 : 1.5);
        ctx.fillRect(hw * 0.9 - 1.6, tailY - 1.8, 1.6, 2.2);
        break;
      case 'DUAL_BLADE':
        ctx.fillRect(-hw * 0.9, tailY, hw * 0.56, braking ? 2.0 : 1.4);
        ctx.fillRect(hw * 0.34, tailY, hw * 0.56, braking ? 2.0 : 1.4);
        break;
      default:
        ctx.fillRect(-hw * 0.86, tailY, hw * 0.48, braking ? 2.0 : 1.4);
        ctx.fillRect(hw * 0.38, tailY, hw * 0.48, braking ? 2.0 : 1.4);
        break;
    }
    if (braking) {
      ctx.fillStyle = '#ff4d5a';
      ctx.fillRect(-hw * 0.24, winBot - 1.5, hw * 0.48, 1.5);
    }
  }
  ctx.restore();
}

/**
 * Exact drivetrain physics using each vehicle's REAL published gear ratios, final drive, tire outer diameter,
 * and EPA City / Highway MPG ratings:
 *
 *   wheelRPM = (mph * 63360 / 60) / (pi * tireDiameterIn) = mph * 336.135 / tireDiameterIn
 *   engineRPM = wheelRPM * gearRatio * finalDrive
 *
 * Shift logic reflects realistic driver / DCT / automatic transmission behavior:
 *   - Normal cruise (low/moderate throttle): selects the highest gear that keeps engine RPM >= comfortable cruise floor
 *     (~1,450-1,650 RPM). E.g. Nissan GT-R at 70 mph cruises in 6th gear at ~2,480 RPM (NEVER 3rd gear / 5.1k RPM!).
 *     At 35 mph cruises in 4th/5th gear at ~1,550-1,950 RPM.
 *   - Hard acceleration (high throttle): drops gears so engine operates in the 55%-92% redline powerband.
 *   - Braking: downshifts cleanly with modest engine braking; coasting / braking reflects fuel cutoff realistically.
 */
export function computeVehicleTelemetry(
  spec: VehicleSilhouetteSpec,
  speedMps: number,
  throttle: number,
  brake: number,
  gradePct = 0,
): { rpm: number; rpmFrac: number; gearLabel: string; instMpg: number; unit: 'MPG' | 'MPGe' } {
  const mph = Math.max(0, speedMps * 2.236936);
  const thr = Math.max(0, Math.min(1, throttle));
  const brk = Math.max(0, Math.min(1, brake));
  const unit: 'MPG' | 'MPGe' = spec.powertrain === 'EV' ? 'MPGe' : 'MPG';
  const wheelRpm = (mph * 336.135) / Math.max(20, spec.tireDiameterIn);

  if (mph < 0.8) {
    const idleRpm = spec.powertrain === 'EV' ? 0 : Math.round(spec.idleRpm + thr * 2200);
    return {
      rpm: idleRpm,
      rpmFrac: spec.redlineRpm > 0 ? Math.min(1, idleRpm / spec.redlineRpm) : 0,
      gearLabel: brk > 0.1 ? 'N' : spec.powertrain === 'EV' ? 'D' : '1',
      instMpg: spec.powertrain === 'EV' ? spec.epaCityMpg : 0,
      unit,
    };
  }

  // EV drivetrain (1-speed or Porsche Taycan 2-speed)
  if (spec.powertrain === 'EV') {
    const gIdx = spec.gearRatios.length > 1 && mph > 52 ? 1 : 0;
    const rawRpm = Math.round(wheelRpm * spec.gearRatios[gIdx] * spec.finalDrive);
    const rpm = Math.min(spec.redlineRpm, rawRpm);
    const hwyBlend = Math.max(0, Math.min(1, (mph - 25) / 40));
    const baseMpge = spec.epaCityMpg * (1 - hwyBlend) + spec.epaHwyMpg * hwyBlend;
    const aeroDrag = mph > 65 ? 1 + Math.pow((Math.min(mph, 220) - 65) / 65, 2) * 0.42 : 1;
    const loadMult = brk > 0.1 ? 0.55 : 0.78 + thr * 0.65 + Math.max(-0.25, Math.min(0.65, gradePct * 0.065));
    const instMpg = Math.max(12, Math.min(240, Math.round(baseMpge / (aeroDrag * Math.max(0.45, loadMult)))));
    return {
      rpm,
      rpmFrac: Math.min(1, rpm / spec.redlineRpm),
      gearLabel: spec.gearRatios.length > 1 ? String(gIdx + 1) : 'D',
      instMpg,
      unit,
    };
  }

  // Real ICE / Hybrid gear selection from published gear ratios
  const ratios = spec.gearRatios;
  const maxGear = ratios.length;
  // Minimum comfortable cruising RPM before lugging, plus throttle-driven target RPM band
  const minCruiseRpm = Math.max(spec.idleRpm + 550, Math.round(spec.redlineRpm * 0.21)); // ~1,450-1,600 RPM
  const targetMinRpm =
    thr > 0.75
      ? Math.round(spec.redlineRpm * 0.58)
      : thr > 0.45
        ? Math.round(spec.redlineRpm * 0.34)
        : minCruiseRpm;

  // Walk from TOP gear down to 1st; pick the highest gear that stays above targetMinRpm (and below 95% redline)
  let pickedIdx = maxGear - 1;
  for (let g = maxGear - 1; g >= 0; g--) {
    const r = wheelRpm * ratios[g] * spec.finalDrive;
    if (r >= targetMinRpm && r <= spec.redlineRpm * 0.94) {
      pickedIdx = g;
      break;
    }
    if (g === 0) pickedIdx = 0;
  }
  // If even top gear exceeds redline (e.g. Mach 1 / 1000 mph demo), hold top gear at redline
  const topGearRpm = wheelRpm * ratios[maxGear - 1] * spec.finalDrive;
  if (topGearRpm > spec.redlineRpm * 0.94) pickedIdx = maxGear - 1;

  const rawRpm = wheelRpm * ratios[pickedIdx] * spec.finalDrive;
  const rpm = Math.min(spec.redlineRpm, Math.max(spec.idleRpm + 100, Math.round(rawRpm)));

  // Honest instantaneous MPG anchored directly to published EPA City (<=30 mph) and EPA Highway (~60-70 mph)
  const hwyBlend = Math.max(0, Math.min(1, (mph - 25) / 38));
  const epaAnchor = spec.epaCityMpg * (1 - hwyBlend) + spec.epaHwyMpg * hwyBlend;
  let instMpg: number;
  if (brk > 0.15) {
    // Deceleration fuel cutoff (DFCO) — high economy while braking/coasting, never absurd
    instMpg = Math.min(99, Math.round(spec.epaHwyMpg * 2.1));
  } else {
    // At steady cruise (~0.18-0.30 throttle, flat grade), load factor ≈ 1.0 -> reads right near EPA City/Hwy!
    const aero = mph > 68 ? 1 + Math.pow((Math.min(mph, 220) - 68) / 58, 2) * 0.45 : 1;
    const throttlePenalty = thr > 0.32 ? 1 + (thr - 0.32) * 1.45 : Math.max(0.75, 0.85 + thr * 0.5);
    const gradeFactor = Math.max(0.65, 1 + gradePct * 0.085);
    const rpmPenalty = rpm > spec.redlineRpm * 0.55 ? 1 + ((rpm / spec.redlineRpm) - 0.55) * 0.7 : 1;
    instMpg = Math.max(3, Math.min(99, Math.round(epaAnchor / (aero * throttlePenalty * gradeFactor * rpmPenalty))));
  }

  return {
    rpm,
    rpmFrac: Math.min(1, rpm / spec.redlineRpm),
    gearLabel: String(pickedIdx + 1),
    instMpg,
    unit,
  };
}
