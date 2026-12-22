/**
 * One-tap download catalog. Bounding boxes are [minLon, minLat, maxLon, maxLat].
 * Each region is split into ~0.08° tiles (about 9 × 6 km); dense tiles auto-split.
 * Source: OpenStreetMap API 0.6 (ODbL) — downloaded data is compiled on the watch.
 */
export type RegionKind = 'CITY' | 'AREA' | 'STATE' | 'COUNTRY';

export interface RegionDef {
  id: string;
  name: string;
  kind: RegionKind;
  group: string;
  bbox: [number, number, number, number];
}

export const REGION_CATALOG: RegionDef[] = [
  { id: 'nyc', name: 'New York City, 5 boroughs', kind: 'CITY', group: 'USA East', bbox: [-74.27, 40.48, -73.68, 40.92] },
  { id: 'boston', name: 'Boston metro', kind: 'CITY', group: 'USA East', bbox: [-71.2, 42.22, -70.95, 42.42] },
  { id: 'dc', name: 'Washington DC', kind: 'CITY', group: 'USA East', bbox: [-77.13, 38.79, -76.91, 38.996] },
  { id: 'chicago', name: 'Chicago', kind: 'CITY', group: 'USA Central', bbox: [-87.94, 41.64, -87.52, 42.02] },
  { id: 'houston', name: 'Houston', kind: 'CITY', group: 'USA Central', bbox: [-95.55, 29.6, -95.2, 29.85] },
  { id: 'denver', name: 'Denver metro', kind: 'CITY', group: 'USA West', bbox: [-105.15, 39.6, -104.75, 39.95] },
  { id: 'golden', name: 'Golden & Lookout Mtn, CO', kind: 'AREA', group: 'USA West', bbox: [-105.3, 39.66, -105.1, 39.8] },
  { id: 'cripple', name: 'Cripple Creek & Victor, CO', kind: 'AREA', group: 'USA West', bbox: [-105.25, 38.7, -105.0, 38.8] },
  { id: 'telluride', name: 'Telluride & Black Bear Pass, CO', kind: 'AREA', group: 'USA West', bbox: [-107.9, 37.9, -107.75, 37.99] },
  { id: 'moab', name: 'Moab & Arches, UT', kind: 'AREA', group: 'USA West', bbox: [-109.65, 38.5, -109.4, 38.66] },
  { id: 'sedona', name: 'Sedona & Red Rock, AZ', kind: 'AREA', group: 'USA West', bbox: [-111.85, 34.82, -111.7, 34.92] },
  { id: 'la', name: 'Los Angeles core', kind: 'CITY', group: 'USA West', bbox: [-118.55, 33.95, -118.15, 34.2] },
  { id: 'sf', name: 'San Francisco', kind: 'CITY', group: 'USA West', bbox: [-122.52, 37.7, -122.36, 37.82] },
  { id: 'seattle', name: 'Seattle', kind: 'CITY', group: 'USA West', bbox: [-122.45, 47.5, -122.22, 47.72] },
  { id: 'yosemite', name: 'Yosemite Valley, CA', kind: 'AREA', group: 'USA West', bbox: [-119.7, 37.7, -119.5, 37.78] },
  { id: 'co', name: 'Colorado (state, resumable batch)', kind: 'STATE', group: 'States', bbox: [-109.06, 36.99, -102.04, 41.0] },
  { id: 'ut', name: 'Utah (state, resumable batch)', kind: 'STATE', group: 'States', bbox: [-114.05, 36.99, -109.04, 42.0] },
  { id: 'lux', name: 'Luxembourg', kind: 'COUNTRY', group: 'Countries', bbox: [5.73, 49.44, 6.53, 50.19] },
  { id: 'monaco', name: 'Monaco', kind: 'COUNTRY', group: 'Countries', bbox: [7.4, 43.72, 7.44, 43.75] },
  { id: 'iceland', name: 'Iceland (country, resumable batch)', kind: 'COUNTRY', group: 'Countries', bbox: [-24.6, 63.3, -13.5, 66.6] },

  // Canada
  { id: 'toronto', name: 'Toronto, ON', kind: 'CITY', group: 'Canada', bbox: [-79.64, 43.58, -79.11, 43.86] },
  { id: 'montreal', name: 'Montreal, QC', kind: 'CITY', group: 'Canada', bbox: [-73.98, 45.4, -73.47, 45.7] },
  { id: 'vancouver', name: 'Vancouver, BC', kind: 'CITY', group: 'Canada', bbox: [-123.27, 49.19, -122.95, 49.33] },
  { id: 'banff', name: 'Banff & Lake Louise, AB', kind: 'AREA', group: 'Canada', bbox: [-116.25, 51.1, -115.48, 51.45] },
  { id: 'pei', name: 'Prince Edward Island (province)', kind: 'STATE', group: 'Canada', bbox: [-64.45, 45.94, -61.95, 47.08] },

  // Mexico
  { id: 'cdmx', name: 'Mexico City, CDMX', kind: 'CITY', group: 'Mexico', bbox: [-99.32, 19.24, -98.96, 19.58] },
  { id: 'tijuana', name: 'Tijuana & Rosarito, BC', kind: 'CITY', group: 'Mexico', bbox: [-117.13, 32.33, -116.82, 32.56] },
  { id: 'monterrey', name: 'Monterrey, NL', kind: 'CITY', group: 'Mexico', bbox: [-100.46, 25.56, -100.14, 25.82] },
  { id: 'cancun', name: 'Cancún & Isla Mujeres, QR', kind: 'CITY', group: 'Mexico', bbox: [-86.95, 21.02, -86.72, 21.26] },
  { id: 'cabo', name: 'Los Cabos, BCS', kind: 'AREA', group: 'Mexico', bbox: [-110.02, 22.85, -109.65, 23.15] },

  // Alaska, Hawaii & Non-Lower-48 US Territories
  { id: 'anchorage', name: 'Anchorage, AK', kind: 'CITY', group: 'AK / HI / Territories', bbox: [-150.1, 61.08, -149.65, 61.32] },
  { id: 'fairbanks', name: 'Fairbanks, AK', kind: 'CITY', group: 'AK / HI / Territories', bbox: [-147.92, 64.78, -147.55, 64.92] },
  { id: 'oahu', name: 'Oahu & Honolulu, HI', kind: 'STATE', group: 'AK / HI / Territories', bbox: [-158.3, 21.24, -157.64, 21.72] },
  { id: 'maui', name: 'Maui, HI', kind: 'AREA', group: 'AK / HI / Territories', bbox: [-156.72, 20.56, -155.97, 21.04] },
  { id: 'sanjuan', name: 'San Juan Metro, PR', kind: 'CITY', group: 'AK / HI / Territories', bbox: [-66.2, 18.32, -65.94, 18.48] },
  { id: 'pr_island', name: 'Puerto Rico (entire territory)', kind: 'COUNTRY', group: 'AK / HI / Territories', bbox: [-67.29, 17.92, -65.24, 18.52] },
  { id: 'usvi', name: 'US Virgin Islands (St. Thomas / St. John)', kind: 'AREA', group: 'AK / HI / Territories', bbox: [-65.09, 18.28, -64.65, 18.42] },
  { id: 'guam', name: 'Guam (entire territory)', kind: 'COUNTRY', group: 'AK / HI / Territories', bbox: [144.61, 13.23, 144.96, 13.66] },
  { id: 'saipan', name: 'Saipan, Northern Mariana Islands', kind: 'AREA', group: 'AK / HI / Territories', bbox: [145.68, 15.09, 145.84, 15.29] },
  { id: 'amsamoa', name: 'Tutuila / Pago Pago, American Samoa', kind: 'AREA', group: 'AK / HI / Territories', bbox: [-170.85, -14.38, -170.54, -14.23] },
];
