import { readFileSync, writeFileSync } from 'node:fs';

const read = path => JSON.parse(readFileSync(path, 'utf8'));
const optional = path => { try { return read(path); } catch { return null; } };
const d = read('public/coverage.json');
const { postgres: db, routing: r, fieldAtlas: a, catalogs: c, geofabrikSummary: g, realWorldPercentages: s, tiger: t } = d;
if (!db || !Array.isArray(g?.installedStateIds)) throw Error('A current successful live PostgreSQL and file audit is required.');
const fmt = v => Number(v).toLocaleString('en-US', { maximumFractionDigits: 3 });
const pct = v => v == null ? 'unknown' : `${Number(v).toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}%`;
const drive = optional('docs/CURRENT_WORKSPACE_IMPORT_RECEIPT.json');
const subregions = g.verifiedSubregions ?? [];
const miB = v => `${(v/1048576).toFixed(2)} MiB`;
const bb = d.backbone ?? null;
const intl = d.internationalRegional ?? [];
const seam = optional('public/routing/seams.json'), seamTest = optional('test-results/seam-routing.json');
const seamCrossings = seam ? seam.pairs.reduce((n, p) => n + p.x.length / 4, 0) : 0;
const seamRow = seam
  ? `| **Seam table (proven shard-to-shard joins)** | **${seam.pairs.length} seams** between ${Object.keys(seam.shards).length} graph files · ${fmt(seamCrossings)} published crossings | Largest connected group: ${seam.components?.[0] ?? 0} graph files; ${seam.components?.length ?? 0} separate groups; not joined to anything: ${(seam.islands ?? []).join(', ') || 'none'}. A seam is an OSM way id present with identical geometry in both files, bound to both SHA-256 values. Not proof of border access, opening hours or a current closure. Built ${String(seam.generated).slice(0, 10)} by \`scripts/geofabrik/build-seam-table.ts\`. |`
  : '| **Seam table (proven shard-to-shard joins)** | not built | Run `npx tsx scripts/geofabrik/build-seam-table.ts`. |';
const seamFn = `| Seam-table segmented routing | Chains of any length are found on the seam table and routed one saved graph at a time (peak memory = one decoded shard). Each leg uses a bounded directed, supported-turn-restriction-aware search; legs must meet on the same OSM way, same point, same heading. ${seamTest ? `Real-data receipt ${String(seamTest.at).slice(0, 10)}: ${seamTest.pass} passed, ${seamTest.fail} failed, ${seamTest.skip} skipped (shards not installed); worst detour over the exact joined search on comparable trips ${seamTest.worstDetourPct == null ? 'not measured' : seamTest.worstDetourPct.toFixed(2) + '%'}.` : 'No current test receipt.'} | Only a few crossings per seam are examined, so the trip follows represented graph rules but **is not certified legal, current, or fastest**. Backbone graphs carry numbered roads only; a local pack is still needed at each end for unnumbered streets. Not tested on watch hardware. |`;
const poiCat = db.poiByCategory ?? {};
const poiLine = k => `${fmt(poiCat[k]?.places ?? 0)} (${fmt(poiCat[k]?.taggedAddress ?? 0)} with a mapper-entered address)`;
const browser = optional('test-results/current-browser.json');
const routeApi = optional('test-results/current-route-api.json');
const areas = read('public/neighborhoods.json');
const den = s.denominators;
const doc = `# Feature and function ledger — WatchNav Studio

**Measured ${d.measuredAt}.** Regenerate with \`node scripts/ledger-snapshot.mjs\` after updating the corpus or database. Current deployment: \`/api/coverage\`. Source provenance: [current workspace import receipt](CURRENT_WORKSPACE_IMPORT_RECEIPT.json). Historical Drive reports are not current counts. Open work is in [TASK_LEDGER.md](TASK_LEDGER.md).

## What is actually installed

| Measure | Current measured count | Comparable reference ratio / limits |
|---|---:|---|
| **PostgreSQL distinct OSM way IDs** | **${fmt(db.osmWays)} rows** | Percentage of real-world roads **unknown**: OSM ways are not distinct named or physical roads. |
| **PostgreSQL distinct tagged OSM address nodes** | **${fmt(db.addresses)} rows** | **${pct(s.addressPctOfNorthAmerica)}** of ~${fmt(den.northAmericaAddresses)} US+CA+MX delivery/dwelling reference; **${pct(s.addressPctOfUSDeliveryPoints)}** of ~${fmt(den.usAddresses)} U.S. delivery points using verified U.S. rows. Neither is an address-completeness percentage. No TIGER interpolated numbers counted here. |
| OSM way geometry in PostgreSQL | ${fmt(a.roadKm)} km | **${pct(s.routableRoadKmPctOfNorthAmerica)}** of ~${fmt(den.northAmericaRoadKm)} km reference for US+CA+MX; **${pct(s.routableRoadKmPctOfUS)}** of ~${fmt(den.usPublicRoadKm)} km U.S. reference (verified U.S. areas only). Not route accuracy or proven inventory-wide coverage. |
| Directed neighborhood OSM graph shards | ${r.installedVerified} verified | ${fmt(r.ways)} source way records, ${fmt(r.addrRecords)} tagged address records and ${fmt(a.bundledBuildings)} footprint records before cross-window de-duplication. Strict geographic bounds. |
| Regional Geofabrik OSM packs | ${g.installedStatePacks}/${g.totalUsJurisdictions} U.S. jurisdictions represented | ${g.installedStateIds.join(', ') || 'none'} · ${fmt(g.installedWayRecords)} source way records and ${fmt(g.installedAddressNodes)} mapped address nodes in checksummed packs, not a claim of complete coverage inside those regions. |
| Non-U.S. regional OSM packs | ${intl.length} verified | ${intl.map(p => `${p.id} (${p.country}): ${fmt(p.ways)} source ways, ${fmt(p.addressNodes)} tagged address nodes`).join('; ') || 'none'}. Separate from the US numerator; not a province/country completeness percentage. |
| Compact Geofabrik subregions (not additional U.S. states) | ${subregions.length} verified | ${subregions.map(p=>`${p.id}: ${fmt(p.ways)} way records, ${fmt(p.addressNodes)} tagged nodes, ${miB(p.bytes)} transmitted, ${miB(p.peakEstimate ?? 0)} estimated peak graph use`).join('; ') || 'none'}. Parent overlap is not added to PostgreSQL totals. |
| **Highway backbone tier (OSM, directed)** | **${bb?.regions ?? 0} verified shards** — U.S. ${bb?.byCountry?.US ?? 0}/51 · Canada ${bb?.byCountry?.CA ?? 0}/13 provinces and territories · Mexico ${bb?.byCountry?.MX ?? 0}/1 | ${fmt(bb?.ways ?? 0)} way records, ${fmt(bb?.edges ?? 0)} directed-graph edges, ${miB(bb?.bytes ?? 0)} compressed. Motorway to secondary plus tertiary roads with a ref (named, one-way aware, simple turn restrictions). **Not local streets.** Km and real-world share not measured: there is no authoritative denominator for "backbone-class" roads, so none is claimed. Regions not listed are not installed. |
${seamRow}
| **Places: colleges · bars/clubs · worship · schools · malls · parks · RV · camp · repair · 24h pharmacy** | **${fmt(db.pois ?? 0)} PostgreSQL rows** | Colleges/universities ${poiLine('college')} · bars/pubs/nightclubs ${poiLine('bar')} · places of worship ${poiLine('worship')} · high schools ${poiLine('school')} · shopping malls ${poiLine('mall')} · named parks ${poiLine('park')} · RV parks ${poiLine('rvpark')} · campsites ${poiLine('campsite')} · auto-repair shops ${poiLine('autorepair')} · 24-hour pharmacies ${poiLine('pharmacy24')} · fuel/EV ${poiLine('fuel')} · restaurants/cafes ${poiLine('food')}. New classes are present where the rebuilt pack lists them. OSM-tagged nodes and closed areas only; multipolygon areas are missing; addresses are exactly the tags mappers entered (never geocoded). No real-world census exists for these classes, so no completeness percentage is stated. |
| U.S. TIGER county display/search files | ${t.usCounties}/${a.countyUniverse} verified | **${pct(t.usCountyPct)}** of the county-file source directory. ${fmt(t.usRoads)} line features ≈ **${pct(t.usTigerRoadFeaturePctApprox)}** of ${fmt(den.usTigerRoadFeaturesApprox)} features in the historical 2024/25 U.S. county-source audit. Includes ramps and other non-public-road linework; not physical-road or routing coverage. |
| U.S. Census TIGER/Line 2026 PRISEC primary/secondary | ${c.prisec.present}/52 files (50 states + DC + PR) | ${fmt(c.prisec.edges)} graph edges / ${fmt(c.prisec.km)} source km. Only the measured present files are available; even all 52 source files would **not be all roads**. Planning only. |
| Bounded elevation and Golden aerial | ${c.cachedTerrain.verified} verified DEM tiles; ${c.starterAerial?.verified ?? 0} windows (9 original JPEGs each) | Starter assets only. Exact source tile bytes; aerial acquisition varies, no continent-wide or live survey claim. |

The layer totals overlap. Do not add Census, OSM and Natural Earth lengths or turn a catalogued item into an installed count. Outside the U.S., Canada and Mexico, no road or address percentage is inferred from these reference denominators.

## Function status

| Function | Current state | Remaining limit |
|---|---|---|
| Studio, Classic, Auto / Trek / Maps and compact instrument | Original UI/engine imported (${drive?.listedFiles ?? '—'} public attachments listed; ${drive?.importedFiles ?? '—'} files copied with SHA-256 receipts, platform manifest managed separately), desktop and compact layouts retained | Original Git history and omitted binaries are unavailable. A pixel-perfect match under every live data state isn't claimed. |
| PWA service worker and Golden demo | Shell + 2 MiB capped, checksum-gated Golden starter; ${browser?.passed && browser?.offlineShell ? 'cold offline Chromium test passed' : 'see current browser test receipt'} | Requires first load on a supported secure origin. Cache eviction remains possible. No native watchOS installation/fullscreen/background guarantee. |
| Desktop arbitrary A→B, car and pedestrian | Provider-backed with validation, bounded response and explicit snapped endpoints; ${routeApi?.passed ? 'live API smoke test passed' : 'current API smoke receipt unavailable'} | Provider coverage and uptime vary; no straight-line driving fallback. |
| Directed offline Auto | Segment-level origin/destination in verified local packs and directed multi-shard routes. Both retain represented one-way and via-node restrictions; no access link is drawn. | Via-way/conditional restrictions, live closures, all possible entrances and physical-device accuracy are not certified. Only locally size/hash-verified packs count as available; catalog-only Colorado/Front Range and continental packs do not. |
| Offline Trek and trails | Online genuine walking routes and retained topo/waypoints/compass/tracback tools | No complete offline trail/foot graph. Download topography separately before use. |
| Route previews, policy exclusions | PRISEC/TIGER/generalized planning views and simulation; no live guidance from generalized paths | Not lane/legal-turn accurate. Unsupported policies are not silently treated as satisfied. |
| Golden approach joined-shard demo | Simulation-only hold, including legacy cached routes | Exact segment search rejects the archived approach; selectable Golden playback uses junction snapping and remains simulation-only. Field verification pending. |
| Map library and persistence | Browsing, hash-verified saves, county/state layers, local excerpts, preflight, verified regional downloads | Browser storage can be reclaimed. A saved endpoint pair is not an offline map receipt. |
| Saved routes | Drizzle/PostgreSQL, owner-scoped endpoints and profile, validation and confirmed deletion | No account sync/recovery. |
| Satellite, terrain, 3D buildings and horizon | Source imagery checked, credited local Golden fallback on provider loss, bounded/evicted decoded windows; terrain clipping, DEM labels, mapped footprint and horizon tools retained | Bounded verified assets. Most origin simulation scenes are still missing; heights and resolutions vary. |
| JCV and large map lanes | Shared approach/marking model, paced refresh and OSM edit date; future, missing and snapshot-only dates are distinguished | Not a lane survey or current maneuver legality. Road signs supersede the app. |
| JJ’s Lab tools | Original HUD and experiments retained; Eco-Glide, corner, inside-line, terrain and radar math have regression coverage | Eco-Glide withholds output without mapped speed/curvature/grade. Sensor features, driver advisories, energy estimates and traffic/weather predictions are not certified. |
| Watch power and RAM | Bounded graph and framebuffer budgets, release decoded graph cache on hide, idle wakeup reduction, foreground-only location, paced lane refresh | Targets and estimates only; no watchOS 26 hardware power, retention, storage or background-location measurements. |
| Icon-first compact UI | Shared icon tab bar (icon on every tab, one word only on the active tab), peak chip replacing the wide banner, icon category grid for Nearby, single-row shortcut row, tap-to-expand helper text and notes. Policy and sources: [UI_ICON_POLICY.md](UI_ICON_POLICY.md) | Chromium at 205 × 251 only. No published numeric icon:text ratio exists; this is a rule derived from studies, not a validated optimum. Not tested with users or on a watch. |
| POI symbols | Distinct glyphs for gas, food, college, bar, pub, club, worship, high school, mall, park, trailhead, viewpoint, parking, emergency and service. Faith symbols (Christian, Muslim, Jewish, Buddhist, Hindu) only when OSM tags the religion; other or untagged religions use a neutral building. Ambient nearby places are drawn on the map itself (2D and 3D), not only after Search around | Symbols are category cues, not endorsements. Multipolygon relations and untagged features are absent. |
| Continental offline routing | Seam-table engine retained. Current hosted backbone shard count: ${bb?.regions ?? 0}. No-Interstate and no-state policies filter mapped edges; missing local-road connectivity cannot be invented. | **No Interstate and no state/provincial route** cannot connect through the backbone alone because county and local roads are outside it; it falls back to Census/generalized planning previews. Arbitrary address-to-address requires every continuous local/connector pack and an address index at both ends; that is not achieved here. Not live guidance outside tested seams. |
${seamFn}
| Vehicle Max / corner explanation | Max is a simulation-only setting between 85 and M1. Corner display uses a 0.08–0.18g user comfort target, optionally reduced to 20% of an explicitly confirmed exact-trim published dry skidpad test (6 records, reviewed 2026-12-14). A generic sprite gets no inherited test or top speed. Setup shortcut and per-vehicle persistence included. | A skidpad result is near-limit dry-test roadholding for one year/trim/tire, not a fleet average, road design coefficient or safe-speed recommendation. |
| Street-name labels | Road-tangent labels sample both endpoint elevations and use an evidence-aware green/white conventional palette. | No street-specific city sign-color survey is currently verified. |
| 3D infrastructure | Explicitly placed low-poly overpass and toll-station illustrations available in Lab → 3D. | Not automatically mapped structures; no inferred bridge lift is applied to real roads. |
| Terrain alignment | Ordinary roads use the same rendered mesh as imagery. Camera-centred flattening and the automatic valley-to-bridge lift are disabled in CPU/GPU rendering. | Geometry regression and Chromium checks are not physical-watch or real-world accuracy certification. |
| Data updates and safety validation | Source, checksums, actual vs catalogued counts, task ledger, regression tests | No continuous field updates or continent-wide QA. |

### Bounded downloaded neighborhood sources

${areas.map(x => `- **${x.city}, ${x.abbr}** — ${fmt(x.ways)} source ways; ${fmt(x.addrCount ?? 0)} tagged address nodes; OSM fetch ${x.fetchedAt?.slice(0, 10) ?? 'date unknown'}.`).join('\n')}
`;
writeFileSync('docs/FEATURE_LEDGER.md', doc);
console.log(`Feature ledger: ${db.osmWays} PostgreSQL OSM ways, ${db.addresses} mapped address nodes, ${g.installedStatePacks} verified regional packs.`);
