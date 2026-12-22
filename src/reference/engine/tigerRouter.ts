/**
 * tigerRouter.ts — street-level planning routes on the hosted US Census TIGER/Line 2024 county files.
 *
 * Each corridor county (SHA-256 verified; Cache Storage only when offline) becomes a junction-split, policy-filtered
 * graph in the PRS1 in-memory layout, so the existing multi-chunk Census A* routes it: chunks join at identical
 * 1e-6° nodes, exactly how TIGER county files meet. Policies (no Interstate · no Interstate + no state route ·
 * local/county only) come from `tigerPolicy.ts`, the same classifier the national audit measures.
 *
 * Planning preview only. TIGER has no one-way, turn-restriction, grade-separation or closure attributes, so a
 * shared vertex can be an overpass and every edge is treated as two-way: guidanceLevel stays PREVIEW and live
 * turn-by-turn is never offered from this layer.
 */
import { readBounded } from '../../lib/boundedFetch';
import { MAP_CACHE } from './deviceLibrary';
import { isAppOffline } from './offlineMode';
import { bboxDistanceToSegmentDeg, computePrisecRoute, type PrsRouteResult, type PrsState } from './prisecGraph';
import { decodeTigerCounty, type TigerCountyIndex } from './tigerStreets';
import { TIGER_POLICY_LABELS, tigerPolicyMask, tigerRouteType, type TigerPolicy, type TigerRouteType } from './tigerPolicy';
import type { RouteAvoidOptions, RouteObjective, RouteProfile } from '../types/navigation';

const PRS_CLASS: Record<TigerRouteType, number> = { INTERSTATE: 0, US: 1, STATE: 2, FRONTAGE: 2, COUNTY: 3, LOCAL: 4 };
const POLICY_BIT: Record<TigerPolicy, number> = { all: 1, noInterstate: 2, noInterstateNoState: 4, localOnly: 8 };
const LON_SPAN = 536_870_912; // 2^29 µdeg > 360°, so county-relative keys stay exact safe integers

/** Policy the county layer can honour for these options, or null when it cannot verify them (tolls, ferries…). */
export function tigerPolicyForAvoid(avoid: Partial<RouteAvoidOptions> | undefined): TigerPolicy | null {
  if (avoid?.avoidTolls || avoid?.avoidFerries || avoid?.avoidUnpaved || avoid?.avoidBorders || avoid?.avoidHighways || avoid?.avoidTraffic || avoid?.stateRoutesOnly) return null;
  if (avoid?.localRoadsOnly) return 'localOnly';
  if (avoid?.avoidInterstates && avoid?.avoidStateRoutes) return 'noInterstateNoState';
  if (avoid?.avoidStateRoutes) return null; // "no state routes but Interstates allowed" is not a modelled policy
  if (avoid?.avoidInterstates) return 'noInterstate';
  return 'all';
}

/** Junction-split graph of the features the policy allows. Junction = vertex shared by two features, or an end. */
export function tigerCountyToPrsState(d: TigerCountyIndex, st: string, policy: TigerPolicy): PrsState {
  const bit = POLICY_BIT[policy], c = d.coords;
  const la0 = Math.round(d.bbox[0] * 1e6) - 10, lo0 = Math.round(d.bbox[1] * 1e6) - 10;
  const key = (k: number) => (c[k * 2] - la0) * LON_SPAN + (c[k * 2 + 1] - lo0);
  const allowed = new Uint8Array(d.roads), uses = new Map<number, number>();
  for (let r = 0; r < d.roads; r++) {
    if (!(tigerPolicyMask(d.cls[r], d.strings[d.nameIdx[r]] ?? '') & bit)) continue;
    allowed[r] = 1;
    const a0 = d.partStart[r], a1 = d.partStart[r + 1];
    for (let k = a0; k < a1; k++) { const kk = key(k); uses.set(kk, (uses.get(kk) ?? 0) + (k === a0 || k === a1 - 1 ? 2 : 1)); }
  }
  const ids = new Map<number, number>(), nodes: number[] = [], A: number[] = [], B: number[] = [], L: number[] = [], C: number[] = [], N: number[] = [], G: number[] = [0], GD: number[] = [];
  const node = (k: number) => { const kk = key(k); let v = ids.get(kk); if (v === undefined) { v = nodes.length / 2; ids.set(kk, v); nodes.push(c[k * 2], c[k * 2 + 1]); } return v; };
  for (let r = 0; r < d.roads; r++) {
    const a0 = d.partStart[r], a1 = d.partStart[r + 1];
    if (!allowed[r] || a1 - a0 < 2) continue;
    const cls = PRS_CLASS[tigerRouteType(d.strings[d.nameIdx[r]] ?? '')];
    let start = a0, lenM = 0;
    for (let k = a0 + 1; k < a1; k++) {
      const dy = (c[k * 2] - c[k * 2 - 2]) * 0.11132, dx = (c[k * 2 + 1] - c[k * 2 - 1]) * 0.11132 * Math.cos(((c[k * 2] + c[k * 2 - 2]) * 0.5e-6 * Math.PI) / 180);
      lenM += Math.sqrt(dx * dx + dy * dy);
      if (k !== a1 - 1 && (uses.get(key(k)) ?? 0) < 2) continue;
      const u = node(start), v = node(k);
      if (u !== v) {
        A.push(u); B.push(v); L.push(Math.max(1, Math.round(lenM * 10))); C.push(cls); N.push(d.nameIdx[r]);
        let pla = c[start * 2], plo = c[start * 2 + 1];
        for (let p = start + 1; p < k; p++) { GD.push(c[p * 2] - pla, c[p * 2 + 1] - plo); pla = c[p * 2]; plo = c[p * 2 + 1]; }
        G.push(GD.length / 2);
      }
      start = k; lenM = 0;
    }
  }
  return { st, tigerYear: d.tigerYear, nodes: Int32Array.from(nodes), a: Uint32Array.from(A), b: Uint32Array.from(B), lenDm: Uint32Array.from(L), cls: Uint8Array.from(C),
    nameIdx: Uint32Array.from(N), geomStart: Uint32Array.from(G), geomDelta: Int32Array.from(GD), strings: d.strings };
}

type IndexRow = { fips: string; county: string; state?: string; file?: string; bytes?: number; sha256?: string; installed?: boolean; bbox?: [number, number, number, number] };
export interface TigerRouteRequest {
  from: { lat: number; lon: number };
  to: { lat: number; lon: number; label?: string };
  profile: RouteProfile;
  policy: TigerPolicy;
  objective?: RouteObjective;
  fetchFn?: typeof fetch;
  /** Offline: only county files already saved in Map library (Cache Storage); never the network. */
  offlineOnly?: boolean;
  maxCounties?: number;
  maxBytes?: number;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(d)].map((v) => v.toString(16).padStart(2, '0')).join('');
}

export async function routeTigerCounties(req: TigerRouteRequest): Promise<PrsRouteResult & { counties?: string[] }> {
  const fetchFn = req.fetchFn ?? fetch;
  const compact = typeof window !== 'undefined' && window.innerWidth <= 440;
  const maxCounties = req.maxCounties ?? (compact ? 6 : 20), maxBytes = req.maxBytes ?? (compact ? 4 : 40) * 1048576;
  const offline = req.offlineOnly ?? isAppOffline();
  let rows: IndexRow[];
  try {
    const r = await fetchFn('/tiger/index.json', { cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    rows = (JSON.parse(new TextDecoder().decode(await readBounded(r, 4 * 1048576))) as { counties: IndexRow[] }).counties;
  } catch (e) {
    return { ok: false, reason: 'LOAD_FAILED', message: `US county street catalog unavailable (${e instanceof Error ? e.message : String(e)}).` };
  }
  const chord = Math.hypot(req.to.lat - req.from.lat, req.to.lon - req.from.lon);
  const tube = Math.min(0.6, Math.max(0.1, chord * 0.25));
  const picked = rows
    .filter((c) => c.installed && c.file && c.sha256 && c.bytes && c.bbox && /^\d{5}$/.test(c.fips))
    .map((c) => ({ c, d: bboxDistanceToSegmentDeg(c.bbox!, req.from.lat, req.from.lon, req.to.lat, req.to.lon) }))
    .filter((x) => x.d <= tube)
    .sort((x, y) => x.d - y.d);
  if (!picked.length) return { ok: false, reason: 'LOAD_FAILED', message: 'No hosted US county street file covers this corridor.' };
  const bytes = picked.reduce((n, x) => n + (x.c.bytes ?? 0), 0);
  if (picked.length > maxCounties || bytes > maxBytes) {
    return { ok: false, reason: 'LOAD_FAILED', message: `This corridor needs ${picked.length} county street files (${(bytes / 1048576).toFixed(1)} MiB); this device's limit is ${maxCounties} files / ${Math.round(maxBytes / 1048576)} MiB. Split the trip into shorter legs.` };
  }
  const saved = offline && typeof caches !== 'undefined' ? await caches.open(MAP_CACHE) : null;
  if (offline && !saved) return { ok: false, reason: 'LOAD_FAILED', message: 'Offline map storage is unavailable.' };
  const states: PrsState[] = [], missing: string[] = [], used: string[] = [];
  for (const { c } of picked) {
    const url = `${c.file}?sha256=${c.sha256}`;
    let res: Response | undefined;
    try { res = saved ? await saved.match(url) : await fetchFn(url, { cache: 'force-cache' }); } catch { res = undefined; }
    if (!res || !res.ok) { missing.push(c.county); continue; }
    const buf = await readBounded(res, c.bytes!);
    if (buf.length !== c.bytes || (await sha256Hex(buf)) !== c.sha256) return { ok: false, reason: 'LOAD_FAILED', message: `County street file checksum failed: ${c.county}.` };
    states.push(tigerCountyToPrsState(decodeTigerCounty(buf), c.state ?? c.county.split(', ').at(-1) ?? 'US', req.policy));
    used.push(c.county);
  }
  if (!states.length) {
    return { ok: false, reason: 'LOAD_FAILED', message: offline ? `No saved county street file covers this corridor. Save ${missing.slice(0, 4).join(', ')} in Map library → Counties.` : 'County street files could not be loaded.' };
  }
  const result = await computePrisecRoute({
    from: req.from, to: req.to, profile: req.profile, options: { objective: req.objective, maxSnapKm: 1.5 },
    loaded: { states, bytes, missingStates: missing }, source: 'TIGER_COUNTY', policyLabel: TIGER_POLICY_LABELS[req.policy],
  });
  return result.ok ? { ...result, counties: used } : result;
}
