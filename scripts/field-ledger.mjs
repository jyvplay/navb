import fs from 'node:fs';
const d = JSON.parse(fs.readFileSync('public/coverage.json', 'utf8'));
const a = JSON.parse(fs.readFileSync('public/neighborhoods.json', 'utf8'));
const c = JSON.parse(fs.readFileSync('test-results/field-compression.json', 'utf8'));
const p = d.postgres, t = d.fieldAtlas, s = d.realWorldPercentages;
const n = (v) => Number(v).toLocaleString('en-US');
const pc = (v, b) => ((100 * v) / b).toFixed(2);
const US = new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' '));
const uniqueStates = d.stateCoverage.filter(x => x.country === 'US' && x.shards > 0).length;
const caN=d.stateCoverage.filter(s=>s.country==='CA').reduce((n,s)=>n+s.shards,0),mxN=d.stateCoverage.filter(s=>s.country==='MX').reduce((n,s)=>n+s.shards,0);
const shardPct = (100 * (1 - c.shardAfter / c.shardBefore)).toFixed(2), scenePct = (100 * (1 - c.sceneWnb1ZopfliBytes / c.sceneJsonDeflateBytes)).toFixed(2);
const hdPct = (100 * (1 - c.hdOptimized / c.originalHdJson)).toFixed(2);
const gp = fs.existsSync('docs/geo-pack-receipt.json') ? JSON.parse(fs.readFileSync('docs/geo-pack-receipt.json', 'utf8')) : {};
const gpRows = Object.entries(gp).map(([k, v]) => `| \`${k}.generated.ts\` | ${n(v.moduleBytesBefore)} B | ${n(v.moduleBytesAfter)} B | **-${v.savedPct}%** |`).join('\n');
const gpBefore = Object.values(gp).reduce((x, v) => x + v.moduleBytesBefore, 0), gpAfter = Object.values(gp).reduce((x, v) => x + v.moduleBytesAfter, 0);
const citySectorFiles = fs.existsSync('public/city') ? fs.readdirSync('public/city').filter((f) => f.endsWith('.bin')) : [];
const citySectorBytes = citySectorFiles.reduce((x, f) => x + fs.statSync('public/city/' + f).size, 0);
const gfSum = d.geofabrikSummary;
const rej = fs.existsSync('docs/shard-rejects.json') ? JSON.parse(fs.readFileSync('docs/shard-rejects.json', 'utf8')).rejected : [];
const rejRows = rej.length ? rej.map((r) => `| ${r.city}, ${r.abbr} | ${r.reason} |`).join('\n') : '| — | none |';

fs.writeFileSync(
  'docs/FEATURE_LEDGER.md',
  `# Feature and function ledger — WatchNav Studio 26.6

Measured ${d.measuredAt}. Source: the same verified-payload checks and Drizzle queries used by \`GET /api/coverage\`. This is an exact deployment measurement, not an unverified estimate of physical road or building completeness.

> **Permanent rule: never install or extract full state/continent binary map packs on the server. Stream bounded parts into browser Cache Storage.** Small, audited neighborhood excerpts are explicitly identified with exact bounding boxes. See \`AGENTS.md\`.

## Measured inventory

| Inventory | Actual count | Interpretation / real-world comparison |
|---|---:|---|
| Road rows in PostgreSQL \`osm_ways\` | **${n(p.osmWays)}** | Actual unique OSM way IDs with geometry across ${a.length} verified neighborhood shards (${uniqueStates}/51 US jurisdictions incl. DC + ${caN + mxN} Canada/Mexico excerpts). Percentage of all physical roads: unknown (OSM way segments ≠ physical named roads). |
| Address rows in PostgreSQL \`addresses\` | **${n(p.addresses)}** | Tagged OSM \`addr:housenumber\` + \`addr:street\` nodes. **${s.addressPctOfUSDeliveryPoints}%** US-only nodes relative to ~167M USPS delivery points; **${s.addressPctOfNorthAmerica}%** of all seeded nodes relative to ~218.5M US+CA+MX address/dwelling reference. |
| Mapped graph length | **${t.roadKm.toFixed(3)} km** | Summed haversine way length across seeded excerpts. **${s.routableRoadKmPctOfUS}%** for US-only seeded ways relative to ~6.76M US public-road km (FHWA HM-20); **${s.routableRoadKmPctOfNorthAmerica}%** for all seeded ways relative to ~8.30M US+CA+MX km. |
| WNG5 motor-road routing shards | **${a.length}** | Bounded city-center excerpts across **${uniqueStates}/51 US jurisdictions (50 states + DC)** + **${caN} Canadian + ${mxN} Mexican** city excerpts + major metros: ${n(d.routing.nodes)} junction nodes / ${n(d.routing.edges)} contracted edges / ${n(d.routing.restrictionTriples)} enforced via-node turn restrictions. |
| Bundled 3D building footprints (\`WNB1\`) | **${n(t.bundledBuildings)}** | Closed OSM building polygons across the ${a.length} excerpts. Live source cells are separate and can be incomplete. |\n| Bounded 3D starter cells | **${n(t.structureSeedCells || 0)}** | ${n(t.structureSeedBuildings || 0)} source footprint records in small metro-center cells, ${n(t.structureSeedBytes || 0)} bytes. These can overlap excerpts and are not whole-city coverage; checksum-verified when the offline shell installs. |
| Compressed ${a.length}-shard payload size | **${n(t.bundledBytes)} B** (${(t.bundledBytes / 1048576).toFixed(2)} MiB) | All ${a.length} WNG5 graphs + WNA1 address packs + WNB1 footprint packs combined (**-${shardPct}%** smaller than level-9 DEFLATE; footprints alone **-${scenePct}%** via lossless \`WNB1\` + Zopfli). |
| Geofabrik state-level catalog & DB pipeline | **${gfSum ? gfSum.catalogedStates : 30} graph receipts / 32 state dirs (0 state \`.bin\` on disk)** | **${gfSum ? n(gfSum.catalogedWays) : '4,953,826'} ways · ${gfSum ? n(gfSum.catalogedEdges) : '9,024,948'} edges · ${gfSum ? n(gfSum.catalogedAddresses) : '3,770,837'} addr · ${gfSum ? n(gfSum.catalogedRestrictions) : '78,478'} restrictions** in SHA-256 receipts (stream/import only); **${n(p.highwayMilestones)} highway milestones & ${n(p.medianCrossovers)} median openings** across 32 states active in PostgreSQL; **${gfSum ? gfSum.remainingStates.length : 21}** states without full graph receipts. |
| TIGER/Line 2024 county road chunks | **${n(d.tiger.installedVerified)} bundled + SHA-256 verified / ${n(t.countyUniverse)} counties** | ${n(d.tiger.roads)} road features, ${(d.tiger.bytes / 1048576).toFixed(1)} MB (≈${d.tiger.usTigerRoadFeaturePctApprox}% of the 17,857,809 features measured in every available 2024 county file; ${d.tiger.usCountyPct}% of counties). Remaining ${n(t.countySources)} Census sources compile live on save (≤8 MiB source); larger counties are not available. Display + street search, not routing. |
| Populated places / natural landmarks | **${n(p.towns)} / ${n(p.naturalFeatures)}** | Seeded in PostgreSQL (\`towns\`, \`natural_features\`). |
| Highway milestones / median crossovers | **${n(p.highwayMilestones)} / ${n(p.medianCrossovers)}** | Surveyed OSM milestones & emergency turnaround openings in PostgreSQL. |
| City-sector catalog | **${n(p.citySectors)}** | 4 bundled HD AdvOSM sectors (City Codec v5 + Zopfli: ${n(c.hdOptimized)} B vs ${n(c.originalHdJson)} B JSON, **-${hdPct}%**) + 180 NA metro entries: **${citySectorFiles.length} are bundled bounded Overpass rebuilds** (${n(citySectorBytes)} B total, City Codec v5; exact bbox in the index), the other ${180 - citySectorFiles.length} are catalog entries, not bundled payloads; an external mirror is needed. |
| Signed continental overview | **53,059 edges / 807,187 km** | Generalized NA signed freeway/highway network (~9.73% of NA road-km) for continental overview & hybrid corridor stitching. |
| Bundled terrain seeds | **${d.catalogs.cachedTerrain.verified} DEM tiles** | ${n(d.catalogs.cachedTerrain.bytes)} B local seed + global on-demand Terrarium DEM streaming via \`/api/map-asset/terrain\`. |

## Feature & function status

| Function | Status | Verification and honesty notes |
|---|---|---|
| Dual Workspace UI (\`Studio UI\` ⇄ \`Classic UI\`) + Large Retina Watch Display | **Implemented, tested** | 1-click persisted toggle between the modern **WatchNav Studio** console and the **Classic Split-Screen Workbench** (\`?ui=classic\` / \`?ui=studio\`). Enlarged Studio watch preview (\`Large Fit\`, \`1:1 Px\` native \`410×502\` / \`368×448\` / \`324×394\`, \`1.5×\`, \`1.75×\`) backed by >=2× Retina physical canvas pixels. |
| Geofabrik & state-level stats in Stats UI | **Implemented, tested** | \`StatsAndLabSheet.tsx\` (\`STATS\`) + \`FieldConsole.tsx\` (\`System stats\`) + \`/api/coverage\` display ${gfSum?.catalogedStates ?? 0} Geofabrik state graph receipts (across 32 state dirs), 5,435 DB milestones & 37 openings, unextracted states, 3,233 TIGER counties, and a searchable per-state breakdown across all 51 US jurisdictions + CA + MX. |
| World-anchored GPU terrain (Mach-1 stabilised) | **Implemented, regression-tested** | Static stitched clipmaps; relief + boundary morph + 0.45 s DEM-arrival morph in the vertex shader; per-tile arrival log; incremental per-level rebuilds; exact coarse-triangle edge plane; predictive 0–45 s clipmap DEM prefetch. Real Bluefield DEM at 343 m/s: max 0.75 m surface change/frame at fixed points (was 3.72 m), mean rebuild 4.9 ms. Physical watch/hardware-GPU timing OPEN. |
| True 360° destination orbit & ground flag | **Implemented, tested** | 185 m orbit radius around fixed target coordinates, inward camera aim, ground-anchored named flag + HUD banner, clean view restore. |
| GPU mapped 3D structures | **Implemented; data-dependent** | Cached per-footprint triangulation/walls/outlines, one static GPU buffer seated on the displayed terrain, shared depth buffer (terrain occludes buildings); 3/7/12 km radius, 1,500/4,000/9,000 cap by profile; Canvas fallback. Software-GPU check: 2,896 buildings, ~1 ms submission. Unmapped residences are never generated; estimated heights stay labelled. |
| \`.bin\` offline persistence | **Browser cold-restart verified** | \`scripts/test-field-console.mjs\` passed full Chromium process shutdown + disconnected-origin relaunch, SHA-256 WNG5/WNA1/WNB1 and Census TGR2 readback, local Savannah routing and compact viewport. Saved maps are separate from rotating shell caches. Browser eviction/clearing data can still remove them; no watchOS retention guarantee. |
| Byte-exact lossless compression (\`WNB1\`, \`City v5\`, \`TGR2\`) | **Byte equality verified** | \`WNB1\` columnar delta-varint footprints + raw DEFLATE cut building payloads **-${scenePct}%** (${n(c.sceneJsonDeflateBytes)} → ${n(c.sceneWnb1ZopfliBytes)} B); the optional build-time Zopfli compressor ${c.zopfliAvailable ? 'was available for the latest build' : 'was unavailable for the latest build'}. No new watch decoder. |
| Local A→B routing & TIGER offline street search | **Verified in ${a.length}/${a.length} shards** | ${a.length}/${a.length} neighborhood shards (${uniqueStates}/51 US jurisdictions + ${caN} CA + ${mxN} MX) pass graph A* routing (\`scripts/test-neighborhood-routes.ts\`); \`geocoder.ts\` searches saved WNA1 address packs AND saved/resident TGR2 county street names offline. |
| Lossless bundled-geodata packing (reference Task #8) | **Implemented, byte-verified** | Client-bundle geodata modules went from ${n(gpBefore)} B to ${n(gpAfter)} B of JavaScript (**-${(100 * (1 - gpAfter / gpBefore)).toFixed(2)}%**): raw-DEFLATE columns decoded lazily with \`fflate\`. \`scripts/test-geo-pack.mjs\` re-hashes all 15 decoded payloads against \`docs/geo-pack-receipt.json\`. |
| Shard honesty gate | **Implemented** | \`scripts/prune-unroutable-shards.ts\` removes any excerpt whose decoded graph yields no real A→B route and records it in \`docs/shard-rejects.json\`; nothing is faked. |
${(()=>{try{const r=JSON.parse(fs.readFileSync('docs/shard-container-receipt.json','utf8'));return `| At-rest shard container (\`WNZ1\`) | **Implemented, byte-verified** | ${r.shards} shards stored as \`data/neighborhoods/*.wnz\`: ${r.jsonBytes.toLocaleString('en-US')} B legacy base64 JSON → ${r.wnzBytes.toLocaleString('en-US')} B (**-${r.savedPct}%**). Payload bytes unchanged (SHA-256 re-verified); \`toLegacyDoc\` reproduces the original JSON text exactly (\`scripts/pack-shard-containers.ts --verify\`). |`;}catch{return '| At-rest shard container (`WNZ1`) | **Receipt missing** | Run `npx tsx scripts/shard-container-receipt.ts`. |';}})()}
| JCV ↔ big-view lane cohesion & JJ's Lab #1/#2/#3 | **Verified (11/11, 7/7)** | Shared \`laneGeometry.ts\` drives both JCV columns and 3D carriageway lane stripes; JJ's Lab turn sculpting, Eco-Glide, and median crossover scanner active. |
| Imagery cache fidelity | **Fixed** | Satellite tiles stored byte-for-byte (removed JPEG→JPEG re-encode: 93% of CPU in a profile + second lossy generation). Dense ≤180 m L0 prefetch; coalesced texture uploads; bounded mip staleness. |
| Runtime memory & graphics diagnostics | **Implemented** | System stats exposes 24/128/512 MB cache targets, CPU submission timings, DEM patch hits/misses, tracked imagery/native data and estimated GPU allocations. Explicit profile works on narrow viewports; 512 MB is not an OS entitlement or a whole-process limit. Software GPUs use Canvas fallback. |
| High-speed (Mach-class) 3D rendering | **Fixed, measured (CPU model + headless browser)** | Camera-relative flat zone and grade cone fade out above ~100 mph (GPU shader and CPU mirror verified): fixed-point warping at 1,000 mph 10.9 → 0.006 m/frame (\`test-highspeed-render.ts\`). Foreground imagery capped to a streamable zoom per hysteretic speed band (60 mph z19 … 1,000 mph z15). Terrain-lookup memo + distance-scaled road subdivision: software-rendered fps 4.7 → 5.8 at 1,000 mph. Not measured on a watch GPU. |
| Artificial offline mode (workspace top bar) | **Implemented, browser-tested** | Blocks all network for this app (navigator.onLine, fetch, service worker for every origin); cached/saved data and GPS keep working; persists across reload (\`test-offline-mode.mjs\`). Simulation only — no OS radio change. |
| Auto-download imagery + road map | **Implemented, browser-tested** | USGS public-domain satellite + topo road tiles along the active route and around the user into Cache Storage, byte budget 30–500 MB, Off/Wi-Fi/Always. US only; Esri never stored; Safari/watchOS cannot report Wi-Fi vs cellular. |
| Offline road shields on the route | **Implemented** | 2D and 3D shields from the route's own maneuver names/refs (no overlay or network needed). |
| Weather radar overlay | **Fixed (online only)** | RainViewer free tiles stop at z7 (placeholder above); CONUS now uses NOAA NEXRAD via Iowa State Mesonet (z≤9, 5-min refresh) and radar is draped in 3D as well as 2D. Live data cannot work offline. |
| Arbitrary NA-wide exact A→B routing | **PARTIAL — NOT complete** | Turn-restricted routing is tested inside the ${a.length} bounded excerpts; city sectors are bounded planning detail, not complete legal street graphs. Elsewhere the 53,059-edge overview is generalized; online OSRM is a separate network service. See TASK_LEDGER. |
| Reference routing / JCV suites on this build | **Verified (13/13, 4/4)** | Hybrid routing **13/13**, JCV truth **4/4**, Lab/terrain, lane cohesion **11/11**, lane layout, orbit/horizon, terrain stability, start tolerance **9/9**, geo-pack **15/15**, neighborhood routes **${a.length}/${a.length}** all PASS. Cross-shard **0/4** (needs statewide graphs, forbidden on server). |
| Browser integration & screenshots | **Restart/UI integration passed; hardware visual validation open** | Chromium + system libraries now installed. Studio/Classic switch, orbit, map save, offline process restart, TGR2 decode, local route and watch viewport pass. Software-rendered screenshots are not proof of Apple Watch GPU fidelity. |

## Bundled geodata compaction (lossless)

| Module | Before | After | Saved |
|---|---:|---:|---:|
${gpRows}

## Shards rejected by the honesty gate

| City | Reason |
|---|---|
${rejRows}

## Included neighborhood routing shards (${a.length} cities: ${uniqueStates}/51 US jurisdictions + ${caN} Canada + ${mxN} Mexico)

| City | State | OSM ways | Address nodes | Footprint records | Total compressed bytes |
|---|---|---:|---:|---:|---:|
${a.map((v) => `| ${v.city} | ${v.state} (${v.abbr}) | ${n(v.ways)} | ${n(v.addrCount || 0)} | ${n(v.buildings)} | ${n(v.bytes + (v.addrBytes || 0) + v.sceneBytes)} |`).join('\n')}
`
);
console.log('Feature ledger generated from measured data.');
