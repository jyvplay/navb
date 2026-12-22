# Routing Architecture And Deployment

## Publication Contract

`prepareRoadRoute` is the only production road-route publication path in WatchApp. It returns only after full geometry validation, optional complete corridor download, an awaited IndexedDB transaction, and a successful read-back. The UI awaits that return. AbortController plus a monotonically increasing request ID prevents cancelled or superseded requests activating a route. All road entry points, including automatic rerouting and presets, use this gate. The inherited synchronous coordinate/corridor builder remains for reference demos, not real arbitrary road requests.

A provider has to discover a candidate road path before its corridor can be known. That internal seed is never shown. In itinerary mode every full-resolution step geometry and turn is obtained first. In corridor mode every selected corridor road tile is additionally saved before publication. Route preparation does not download an entire continent or pretend server-side calculation happened on the watch.

## Data Layout

- `routingSupport.ts`: bounded streaming JSON fetch, cancellation, preference-aware cache identity, source-preserving road labels, geometry/endpoint/turn validation.
- `onlineRoadRouter.ts`: full step geometries from OSRM/FOSSGIS; same excludes on every provider; no option-dropping fallback; no driving-as-walking profile substitution; explicit unsupported optimization errors.
- `roadNetwork.ts`: road-only Overpass extraction including restriction relations and recursively referenced nodes/ways; compact per-pack data; ID-based topology and edge-state A*. Virtual endpoint splits respect one-way travel and do not invent connectors between crossing roads.
- `routingDatabase.ts`: separate object stores for payloads and metadata; atomic writes; typed arrays stored through structured clone. No eager load of every route and no monolithic rewrite of the library.
- `prepareRoadRoute.ts`: preparation state machine, bounded/resumable full corridor downloads, save/read-back gate.
- `RoutingPreparationPanel.tsx`: readiness, progress, cancellation, endpoint configuration, OSM JSON import, inventory and deletion.
- `turnGeometry.ts`: shared constant-curvature inside-lane apex arc model for Hug Inside Lane (saved = inside-lane offset x turn angle; 3.4 m MUTCD lanes; capped offset 4.2 m; capped 25 m/turn; credited only above ~12 deg deflection; the turn radius cancels out of the arc difference, so nothing about it is invented).
- `elevationProfile.ts`: REAL Terrarium/SRTM/NED tiles fetched ~every 250 m along the route and now persisted in IndexedDB (`advosm_terrarium_tiles_v1`, bounded LRU of ~300 tiles) — a route prepared online re-enriches offline instantly with zero network.

Corridor tile downloads use bounded concurrency: 1 tile at a time with a 1.1 s gap on shared public Overpass (rate-limit honest), 4 concurrent on private/self-hosted endpoints. Partial corridors are never marked ready; completed tiles always resume.

Incremental data maintenance: `node scripts/expand-continental-backbone.mjs` (new named corridors from OSRM) then `node scripts/build-corridor-elevations.mjs --only=<ids>` (real Terrarium profiles merged). Never re-fetch the world to add one corridor.

Road graphs support Fastest/Shortest within the graph supplied, not a guaranteed continent-wide optimal route. Roads with conditional permissions are excluded. Unsupported via-way/conditional restrictions block the associated from-way rather than being ignored. Access-specific routing, complex restriction exceptions, vehicle dimensions, ferries, seasonal closures, border permissions, and live traffic need a production routing engine and complete source data. OSM is not an assurance that a road is physically open or safe.

## Built-in Continent-Wide Signed-Road Network (26.17)

`engine/naRoadGraph.ts` + `data/geo/naRoadNetwork.generated.ts` (built by `scripts/build-na-roadnet.mjs`) add a fourth offline tier between the local OSM packs / city sectors and the legacy 264-hub backbone:

- **Source**: Natural Earth 10m Roads – North America supplement (public domain). Interstates, US, state, provincial, Trans-Canada, Mexican federal/state routes, numbered county/toll routes, vehicle ferries. Unsigned local roads are excluded, so every edge carries a real designation.
- **Topology**: endpoints snapped at 45 m, T-junctions split at 45 m against full-resolution vertices, then a conservative, *flagged* gap-bridging pass: ≤ 250 m junction tolerance; cross-border stubs ≤ 5 km; ferry terminal links; and the conflation "missing-link" rule (bridge only when no road path exists within 6× the gap — long causeways such as MEX-180 Zacatal, Tuxpan, Detroit–Windsor). Bridges are bit-7 flagged and disclosed per route.
- **Encoding**: Int32 node coordinates, Uint16 node references, 10 m length units from full-resolution geometry, display geometry simplified at 75 m and stored as zig-zag varint deltas (1e-4°). Geometry offsets, CSR adjacency, component sizes and the sorted (cell, edge) spatial index are rebuilt at load time; nothing is kept as JS objects.
- **Routing**: A* on nodes with partial-edge start/end costs, admissible time heuristic (112 km/h), profile cost model (car / overland / foot), avoid flags, border check by node country, reusable scratch buffers. Output is a standard `ComputedRoute` (`algorithm: 'NA_ROADNET_ASTAR'`, `roadFollowPct: 100`) with named manoeuvres, so the HUD, junction view, cruise support, elevation enrichment and the preparation gate are unchanged.
- **Access leg**: endpoints snap to the nearest signed road on the continental component (≤ 12 km in `prepareRoadRoute`, disclosed in START/ARRIVE and `startSnapM`/`endSnapM`). No connector geometry is invented; the validation tolerance equals the measured access distance.
- **Limits**: no one-way, turn-restriction, closure, seasonal, or live-traffic data; 1:10m positional accuracy (~100 m); ferries are schematic with a fixed 45 min allowance; 0.4 % of towns ≥ 5k are farther than 25 km from any signed road in the source and report an honest coverage gap.

## Hybrid Street ⇄ Highway Offline Tier (26.19)

`engine/hybridRouter.ts` (`algorithm: 'HYBRID_STREET_HWY'`) sits directly on top of the NA network tier and is used by **both** `prepareRoadRoute` (offline branch) and `buildCoordinateRoute` (live reroute):

1. Compute the plain NA route; keep its disclosed origin/destination access distances.
2. For each endpoint ≥ 80 m from its signed road, look for a bundled city main-street sector that contains it (`findSectorContaining`, lazy decode, LRU 3).
3. Inside the sector, collect real OSM street junctions within **150 m** of the NA centreline slice that lies in the sector (`findSectorJunctionsNearPolyline`, point-to-segment projection). Natural Earth centrelines are generalized (~50–150 m), so this is the same physical road at two generalization levels.
4. Try up to 6 junctions (≥ 250 m apart, deepest into the city first) with the edge-based turn-expanded street A* (`computeSectorStreetRoute`); accept the first whose end lands within 30 m of the junction and is not a detour (≤ 3× straight-line + 1.5 km).
5. Stitch: street leg → projection point on the centreline (the ≤ 150 m junction⇄centreline link, counted in `offRoadConnectorKm` and `roadFollowPct`) → NA slice → projection point → street leg. Cumulative distance is recomputed from the merged geometry, ETA is linear within each leg, maneuver `stepIndex`es are re-based, START/ARRIVE become "Continue onto …" / "Leave … onto …" merges that keep the NA shield and JCV kind.
6. When a side cannot be stitched the result carries a specific skip reason (`ENDPOINT_ON_ROAD`, `NO_SECTOR`, `ENDPOINT_FAR_FROM_STREET` = > 100 m from any arterial junction, `NO_JUNCTION_NEAR_CENTRELINE`, `NO_STREET_PATH`) which is printed in the route warnings — the gap is never silent and never bridged by an invented connector.

Regression: `node scripts/test-hybrid-routing.mjs` (continuity vs. the plain route's own largest segment, monotonic distances, in-range indices, named maneuvers, link ≤ 150 m, no detours, honest skip reasons). Residential streets outside the 134 arterial sectors remain out of the offline layer.

## Lane, Sign And Control Truth (26.22)

- **Lane spec per way** (`scripts/lib/lanes.mjs`, decoded by `advosmSectorEngine.decodeLaneSpec`): forward/backward `turn:lanes`, `lanes:forward/backward`, total. One-way ways use `turn:lanes`; a bare `turn:lanes` on a two-way way is ambiguous tagging and is not used. Nothing is defaulted from road class. Maneuvers carry the APPROACH way's lanes in the driven direction (`StreetEdge.stepDir`; tile router: way node order).
- **Signs**: `RouteManeuver.signSource` ∈ OSM_DESTINATION | OSM_EXIT | NONE. Only the first two render a plate; the hub backbone, tile router and OSRM adapter no longer fabricate "<town>, <state>" or "… Thru" boards; the NA access note is `accessNote`, not a sign.
- **Controls**: `controlsB64` per sector = real `highway=stop|traffic_signals|give_way` nodes (`scripts/fetch-sector-truth.mjs`, Overpass `convert` for tiny payloads, cached per sector, sharded `--shard=k/n` + `--apply-cached`). `buildSectorGraph` snaps them ≤ 25 m to junctions; a signal outranks a stop at the same node; mid-block crossings are ignored. No heuristic remains. `RouteAnalytics.controlsSurveyed` tells the UI whether counts are real.
- **JCV**: `JunctionViewPanel` renders `renderPerspective3dScene` from 120 m before the maneuver (`minimalChrome`), i.e. the same geometry/imagery pipeline as the main view. Regression: `scripts/test-jcv-truth.mjs`.

## UI Offline Tiers Enabled (26.21)

`WatchApp` now calls `prepareRoadRoute` with `allowOfflineBackbone: true`. The flag name is historical: it gates the whole offline chain (OSM city/HD sectors → hybrid street⇄signed-network router with ≤ 12 km disclosed access → same-corridor slice → hub backbone with the strict 2.5 km guard). Before 26.21 the UI never used any of it, so offline A→B failed unless OSM packs had been downloaded. Online OSRM itineraries and downloaded packs still take precedence; hidden hub jumps remain disabled; points beyond the network still fail with a coverage error (`test-routing-browser.mjs`).

## City Main-Street Store Format (26.19, chunked in 26.22)

Since 26.22 the per-city blobs no longer live inside the JavaScript bundle. `src/reference/data/geo/cityMainStreets.generated.ts` is a 46 KiB index (`CITY_SECTOR_INDEX`: id, name, bbox, road count and `{ path, bytes, sha256 }`) and each city is one binary file `public/city/<id>.<sha12>.deflate` (180 files, 6.17 MiB total vs. 8.22 MiB of inline base64 and 26.1 MiB of JSON). `src/reference/engine/cityStore.ts` fetches a chunk the first time its bbox is needed, verifies the byte count and SHA-256, keeps at most 12 compressed chunks in an LRU, and `advosmSectorEngine` still decodes at most 3 cities. The render loop stays synchronous (`citySectorSync`; a ready-listener re-runs the last requested bbox when a fetch lands), routing awaits `prefetchCitySectorsAround` before snapping, and `public/sw.js` precaches `/city/index.json` atomically so offline parity with the former inline table is preserved. `node scripts/split-city-sectors.mjs --check` verifies every chunk against the index; the migration deep-compared all 180 decoded sectors (507,440 ways) with the previous store before replacing it. Each chunk payload is byte-identical to the previous blob: header JSON, NUL-joined string table, 11 transposed zigzag-varint delta columns for `roadMeta`, delta-coded OSM way IDs, raw Int16-delta coordinates. `scripts/lib/city-codec.mjs` (Node) and `src/engine/cityCodec.ts` (browser, `fflate.inflateSync`) are mirror implementations; `scripts/compress-city-streets.mjs --check` deep-compares every decoded city with its original. 12.83 MiB → 4.03 MiB with zero feature loss; `expand-metros.mjs` / `expand-city-streets.mjs` keep working through `scripts/lib/city-store.mjs`, which reads either format and always writes the compressed one.

## Production North American Coverage

The existing 250 corridors are not all major freeways and state routes. Correct broad coverage requires an actual maintained OSM North America extract, including local connectors, oneways, access, and turn restrictions. Adding a few named edges is not an efficient or correct substitute.

For a production hosted preparation service, ingest licensed OSM PBF extracts on build infrastructure and run OSRM with separate car/foot profiles (or an appropriately implemented alternative). OSRM's CH/MLD preprocessing is performed outside the watch; the client downloads complete itinerary geometry and guidance. Operate a road-only Overpass service or implement a compatible tiled source for bounded local rerouting packs. Current configuration accepts an Overpass interpreter endpoint; it does not implement arbitrary third-party tile protocols.

For truly arbitrary continent-wide routing on the watch with no network, a separate native watchOS implementation needs a real on-disk routable extract plus a partitioned/hierarchical routing engine and working-set profiling. This web update does not implement a continent-wide disk-backed CH/MLD search. A sparse hub graph, PNG map tiles, GPX tracks, or a Garmin IMG header inspector cannot supply that capability.

## Endpoint Configuration

Configure these in NAV > ROUTE > Services & saved routing data:

- Car route endpoint: `https://your-host/route/v1/driving` (must be an actual car-profile server).
- Foot route endpoint: `https://your-foot-host/route/v1/foot` (must be preprocessed for pedestrian routing; the URL word alone does not select a profile).
- Road source: `https://your-overpass-host/api/interpreter`.

The OSRM endpoint receives `/{lon},{lat};{lon},{lat}` plus `steps=true`, `geometries=geojson`, `overview=false`, `radiuses=100;100`, `alternatives=false`, and supported excludes. Full per-step geometry is required. All services must support CORS and HTTPS. Do not embed secret API keys in a static app. Public endpoints have no SLA and may reject combinations of exclusion classes; this is shown as failure, never retried without the selected exclusions.

## Offline Scope And Memory

The itinerary key includes original A/B coordinates rounded to five decimals, direction, profile, objective and all avoidance flags. The 800 m proximity lookup and old lossy cache are intentionally not migrated. No offline address database for every North American city is bundled; coordinates and previously cached places are available without geocoding.

Route packs and road packs are different. A saved itinerary can be reopened with identical endpoints/preferences; it is not arbitrary offline graph search. Road packs need connectivity between candidate endpoints. Missing/oversized/disconnected data produces a coverage error, not a direct line. Visual-sector map downloads from the original code are still separate.

Native GNSS access, display behavior, actual heap overhead and battery costs must be measured on hardware. Limits in code bound data sizes; they cannot bound the entire browser/OS memory footprint.

## Verification Scope

Deterministic tests must assert more than self-reported road percentages: coordinates/endpoints, full vertex preservation, monotonic distances, predecessor connectivity, one-way direction, bridge separation, turn restrictions, unsupported options, exact cache identity, completed writes, read-back, cancellation and no publication after failure.

Synthetic long-route fixtures are algorithmic tests, not real-map verification. Optional live checks exercise actual North American provider responses with modest request rates. Neither proves all roads are present or physical watch reliability. The historical reference document contains obsolete claims and is not the current guide.


## Seam table and segmented routing (continuation 4)

**Why.** The joined edge-state search is exact but decodes every graph of a chain together, and chain candidates came from a bounded bounding-box search (512 candidates). Long trips were therefore either never proposed or exceeded the graph budget, and a watch-sized runtime could hold about two backbone shards.

**Seam table** (`scripts/geofabrik/build-seam-table.ts` → `public/routing/seams.json`). For each pair of installed graph files the builder intersects original OSM way ids, keeps a way only if the midpoint of its longest segment is the same point (≤ 2 m) in both files, and marks each crossing with the directions that are usable: the crossing edge must be enterable from the main strongly connected network of the file being left and must lead into the main network of the file being entered (node-based search, turn restrictions ignored). Current table: 68 graph files, 155 seams, 6,576 crossings; 6,732 shared ways rejected as unreachable and 388 for geometry mismatch.

**Chain search** (`seamChains`). Best-first over the seam graph on distance so far plus straight-line distance to go, one proposal per (origin graph, destination graph) pair because extents overlap near borders. Small files are preferred when chains tie.

**Segmented search** (`routeSegmentedChain`, `routeBestSegmented`). Graphs are visited once, in order. Up to three crossings per seam are carried forward (nearest overall plus nearest motorway/trunk), every leg is `routeSignedEndpoints` on one graph, and the cheapest combination is kept. A hand-over is accepted only when the earlier leg ends on the published way within 3 m of the published point, the next leg starts on the same way id at that point, and the heading is unchanged.

**Limits.** Not guaranteed fastest; one crossing per pair of graphs (no re-entry); no check of border access, hours or closures; timings measured in Node only; not exercised in a browser or on a watch this continuation.


## Continuation 5 additions

- `seamChains` keeps the best chain for every (origin graph, destination graph) pair before filling with variants, so a street pack at either end is always proposed.
- `routeBestSegmented` counts the straight hop from the requested point to the snapped road as walking time (84 m/min); before, a cheap ≤ 100 m snap onto an arterial beat the local pack.
- Metro packs are ordinary WNG5 graphs (scope `subregion`, tier `metro-local`, `parentRegion` = state/province) joined through shared OSM way ids. BBBike (weekly) and Geofabrik (daily) clips differ in some way versions: 2,816 shared ways were rejected for geometry mismatch and 21,693 as unreachable.
- Local-to-local receipt: 36 pass, 6 partial, 0 fail (`test-results/seam-routing.json`). A seam is not proof of legal access.
