/** Bounded, regression-tested OSM trips, not regional coverage claims. The route engine
 * rechecks every directed handoff from the selected shards; no pre-drawn connector is shipped. */
export interface OfflineCorridor {
  id: string;
  title: string;
  place: string;
  shards: string[];
  localOnly: boolean;
  from: { lat: number; lon: number; label: string };
  to: { lat: number; lon: number; label: string };
}

export const OFFLINE_CORRIDORS: OfflineCorridor[] = [
  {
    id: 'golden-approach-playback', title: 'Golden US-6 approach', place: 'Golden, Colorado · simulation only', localOnly: false,
    shards: ['golden-approach-center', 'golden-sixth-center', 'golden-south-table-center'],
    from: { lat: 39.72532, lon: -105.20062, label: 'Golden US-6 approach' },
    to: { lat: 39.7568, lon: -105.2212, label: 'Downtown Golden' },
  },
  {
    id: 'texarkana-local', title: 'Texarkana local streets', place: 'Texas → Arkansas', localOnly: true,
    shards: ['texarkana-texas-grid-center', 'texarkana-arkansas-grid-center'],
    from: { lat: 33.4340239, lon: -94.0561373, label: 'Oak Street, Texas' },
    to: { lat: 33.4284244, lon: -94.0405174, label: 'Laurel Street, Arkansas' },
  },
  {
    id: 'bristol-local', title: 'Bristol local streets', place: 'Tennessee → Virginia', localOnly: true,
    shards: ['bristol-tn-center', 'bristol-virginia-center'],
    from: { lat: 36.5937752, lon: -82.1833948, label: '6th Street, Tennessee' },
    to: { lat: 36.609744, lon: -82.18554, label: 'Chester Street, Virginia' },
  },
  {
    id: 'nogales-crossing', title: 'Nogales mapped approaches', place: 'Arizona → Sonora · planning only', localOnly: false,
    shards: ['nogales-arizona-center', 'nogales-sonora-center'],
    from: { lat: 31.33940, lon: -110.93950, label: 'Nogales, Arizona' },
    to: { lat: 31.3288, lon: -110.946, label: 'Nogales, Sonora' },
  },
];

/** These source windows can straddle an international border even when only one shard
 * is needed. WNG5 does not carry a proof of current motor access at a port. */
export const BORDER_WINDOW_IDS = new Set([
  'fort-erie-center', 'peace-bridge-crossing-center', 'buffalo-peace-bridge-center',
  'derby-line-vt-center', 'stanstead-qc-center', 'nogales-arizona-center', 'nogales-sonora-center',
]);
