/**
 * Expansion route-verification suite (v26.12 Phase-2 national freeway expansion)
 *
 * Computes real on-device routes for every corridor family added in v26.12 and
 * asserts: route is non-null, roadFollowPct > 0, >= 2 maneuvers. NYC→LA is kept
 * as the canonical coast-to-coast canary (expected: ~4,614 km, 100% OSM roads).
 *
 * Usage: node scripts/verify-expansion-routes.mjs
 */
import { createServer } from "vite";
const server = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
const router = await server.ssrLoadModule("/src/reference/engine/continentalRouter.ts");
const data = await server.ssrLoadModule("/src/reference/data/advosmContinentalData.ts");
const byCode = new Map(data.ADVOSM_NODES.map(n => [n.code, n]));
const REGIONS = [...new Set(data.ADVOSM_NODES.map(n => n.region))];
const PAIRS = [
  ["PHX","FLG","I-17"], ["PHX","TUS","I-10"], ["PHX","LAX","I-10"], ["PHX","LAS","US-93"],
  ["ORL","TPA","I-4"], ["ORL","DBA","I-4"], ["TPA","JAX","I-75/US-301"], ["ORL","JAX","Turnpike/I-95"],
  ["KCM","SGF","I-49"], ["SGF","FTS","I-49"], ["FTS","SHR","I-49"], ["SHR","ALX","I-49"],
  ["POR","FNT","I-69"], ["FNT","FWA","I-69"], ["FWA","IND","I-69"], ["EVV","IND","I-69"],
  ["CHI","MLC","I-88"], ["MEM","BHM","I-22"], ["MSP","MSN","I-94"], ["MSN","RFD","I-90"],
  ["SFO","LAX","CA-1/I-5"], ["JAX","PNS","I-10"], ["PNS","NOL","I-10"], ["NYC","LAX","I-80/I-76"],
  ["LIT","TEX","I-30"], ["TEX","DAL","I-30"], ["SAT","CRP","I-37"], ["MGW","PIT","I-79"],
  ["CHA","CHI","I-57"], ["SIK","MEM","I-57"], ["EVV","LOU","I-64"], ["RDU","CLT","I-40/I-85"],
  ["WAS","RIC","I-95"], ["NHV","SPF","I-91"], ["SPF","BOS","I-90"], ["FRR","WAS","I-66"],
  // v26.15 & v26.16 verified corridor additions
  ["LAX","SAN","I-5"], ["LAX","LAS","I-15"], ["MEM","LIT","I-40"], ["YVR","SEA","I-5"], ["ROC","CLE","I-90"], ["CHI","MKE","I-94"], ["LOU","LEX","I-64"], ["GTF","BZN","US-89"], ["MRY","LAX","US-101/I-5"],
  ["TPL","KIL","I-14"], ["MKE","GRB","I-41"], ["GSO","CLT","I-73/I-85"], ["BWI","HAR","I-83"], ["HAR","ELM","I-99"],
  ["EIS","GJT","CO-82"], ["GRV","RCH","UT-24"], ["ILM","ORF","NC-12"], ["SEA","GEG","WA-20"], ["YVR","YXS","BC-99/97"], ["OTT","TOR","ON-17/11"], ["RNO","SAC","US-50"],
];
let fail = 0;
for (const [a,b,label] of PAIRS) {
  const A = byCode.get(a), B = byCode.get(b);
  const t0 = performance.now();
  const r = router.computeContinentalRoute(A.id, B.id, "AUTO_FAST", REGIONS, { lat: A.lat, lon: A.lon, headingDeg: 0 },
    { objective: "FASTEST", avoid: { avoidTolls:false, avoidHighways:false, avoidFerries:false, avoidUnpaved:false, avoidBorders:false, avoidTraffic:false },
      vehicle: { id:"gas_sedan", name:"Gas Sedan", powertrain:"GAS", capacity:15, startPct:100, restIntervalMin:120, efficiency:30 } });
  const ms = (performance.now()-t0).toFixed(2);
  if (!r) { console.log(`FAIL ${a}->${b} (${label}): null route`); fail++; continue; }
  const ok = r.diagnostics.roadFollowPct > 0 && r.maneuvers.length >= 2;
  if (!ok) fail++;
  console.log(`${ok?'PASS':'FAIL'} ${a}->${b} (${label}): ${(r.totalDistanceKm).toFixed(0)}km follow=${r.diagnostics.roadFollowPct}% algo=${r.diagnostics.algorithm} maneuvers=${r.maneuvers.length} ${ms}ms`);
}
await server.close();
process.exit(fail ? 1 : 0);
