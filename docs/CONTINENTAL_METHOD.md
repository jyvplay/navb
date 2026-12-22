# Continental Master Map — Current Reality and Scalable Method

**Measured snapshot:** `docs/FEATURE_LEDGER.md`, `public/coverage.json`, and `public/master-map.json` are generated from the current PostgreSQL rows and checksummed files. The master map intentionally keeps data tiers separate: OSM, TIGER, PRISEC, and Natural Earth overlap and cannot be summed into a unique-road coverage percentage.

## Current tiers (2026-12-11)

| Tier | Current local source | Count / size | What it supports | What it does not prove |
|---|---|---|---|---|
| **T3 — Directed OSM** | 39 bounded neighborhood shards in `data/neighborhoods/`; 18 checksummed Geofabrik US state graphs + 14 address packs in `public/routing/` | PostgreSQL: 4,218,824 OSM way rows, 3,154,311 tagged address nodes, 2,027,400 km of OSM geometry. Verified state graph regions: Connecticut, Delaware, D.C., Georgia, Indiana, Kansas, Louisiana, Massachusetts, New Hampshire, North Carolina, Ohio, Pennsylvania, Rhode Island, South Carolina, Tennessee, Vermont, Virginia, West Virginia. | Detailed mapped-road routing inside present/saved OSM graphs; WNG v4/v5 graph routes preserve available one-way/via-node restrictions. | Complete local streets for each state, complete address points, via-way/conditional/legal access, current closures, or full continental connectivity. A state PBF extract does not equal full physical-road coverage. |
| **T2 — TIGER/Line counties** | 150 verified county chunks, individually checksum-verified | 3,252,669 Census line features, 46,298,331 vertices, 144,140,043 compressed bytes. 150/3,233 US county equivalents = 4.64% of county files; ~18.21% of historical national TIGER line-feature count. | Offline drawing and street-name search after the user saves relevant counties; some routes are explicitly planning previews. | TIGER does not supply legal one-way/turn-restriction/grade-separation guidance. Feature-count share is not physical road-length or routing coverage. Canada/Mexico TIGER street chunks are absent. |
| **T1 — PRISEC primary/secondary** | 52 state entries cataloged, **0 binary chunks present** | 0 verified edges/km/files. | Nothing offline until rebuilt/hosted/saved. | Catalog entries alone are not installed map data. |
| **T0 — Natural Earth 10m North America** | Generated, compressed graph in the JS source | 68,210 nodes, 97,943 edges, 1,053,853 km, 8,847 signed designations; 99.96% of the *Natural Earth source dataset* represented; largest graph component contains 98.1% of its own road-km. | Fast, broad highway-level planning across the connected road overview, including no-freeway/no-Interstate/no-state route policies on the represented graph. | Not local-street coverage, not survey-grade, and not live-guidable turn-by-turn. The 99.96% value is against the Natural Earth source extract, **not** the real-world North American road inventory. Some links are flagged/inferred. |

Other actual local content: 44 verified DEM tiles (4.71 MB); 0 Golden aerial image windows; 0 of 181 city-sector `.bin` assets; 0 of 30 packaged road parts; 0 of 12 scene parts; 0 of 11 structure seed cells. Neighborhood JSON containers are available separately; they are small bounded excerpts, not full cities.

## Routing evidence and its limits

- T0 connectivity audit: 94/96 sampled jurisdictions reachable (US 50/51, Canada 12/13, Mexico 32/32); 93/93 neighbour-ring route checks pass. The two unreachable samples are expected no-road islands (Hawaii and Nunavut). This audits sampled major places, not every address or road.
- Freeway/tollway exclusions: 91/96 sampled jurisdictions reachable and 90/90 neighbour-ring pairs among the reachable subset. Some Maritime / island regions are disconnected without a freeway-class edge in this generalized source.
- Verified examples this turn: Seattle→Miami without freeway/tollway (5,791 km), without Interstate (5,787 km), and Denver→Kansas City without Interstate or state/provincial route (4,818 km); Toronto→Montreal (535 km); Mexico City→Guadalajara (529 km). These are **HIGHWAY-level generalized routes** with named steps, not legal or live turn-by-turn. The renderer and `isGuidableRoute` deliberately suppress live guidance for `NA_ROADNET_ASTAR`.
- Toronto→Mexico City with no Interstate/no state route: 5,797 km, 5,656 km classified federal routes, six inferred links totalling 7.46 km; `verifiedLegalRoute:false`. Do not present it as a verified legal itinerary.
- A state Geofabrik example (Ohio) is a checksummed 616,386-node / 799,303-edge WNG graph; Cleveland→Columbus returns 228.1 km of named highway geometry. It is one state file, not a contiguous national detailed graph.

## Honest comparison percentages

Current `/api/coverage` uses order-of-magnitude denominators: ~8.30M km public-road reference and ~218.5M US+CA+MX delivery/dwelling reference.

- PostgreSQL OSM line length: 2,027,400 km / 8.30M km = **26.40% length ratio**; this is not unique physical-road coverage because of classification, extract, overlap, and source limitations.
- PostgreSQL tagged OSM address nodes: 3,154,311 / 218.5M = **1.44% reference ratio**; not address completeness. The US subset ratio is 1.89% of the approximate 167M USPS delivery-point reference.
- TIGER features: 3,252,669 / 17,864,334 = **18.21% of the measured national feature-count reference**, but feature counts include ramps and other linework and are not route completeness.
- Exact percentage of all signed state/provincial routes is unknown without a dated DOT / provincial route inventory reconciliation. No 100% claim is made.

## Scalable method under watch constraints

**Do not put all North American roads into one JavaScript bundle.** The T0 source itself is about 2.96 MB of generated module text, while complete detailed OSM/TIGER plus addresses, turn rules, access, and names is far larger than a watch shell/heap budget. A single continental JS blob would increase cold-start parse/decode memory and still would not supply legal turn semantics by itself.

Instead, use a content-addressed, user-selected, resumable partition store:

1. Partition detailed directed OSM by region and by bounded urban/rural routing cells. Every cell carries source date, license/attribution, SHA-256, raw/compressed bytes, graph version, and boundary-port IDs.
2. Put roads, addresses, restrictions, entrances, and optional terrain in separate linked parts so a trip can fetch only what its selected profile needs.
3. For a route, compute required cells plus a small overlap corridor; download only after user action, verify byte count + SHA-256, write to `watchnav-explicit-maps-v1`, read back, then write the receipt. Do not mark partial corridors as ready.
4. At runtime, decode only current-route and adjacent boundary cells into bounded memory; use a small LRU and release old graphs. Keep the T0 overview as fallback planning only. Never invent a straight connector across a missing graph edge.
5. Report the exact source date, installed graph IDs, gaps, restrictions supported, route class totals, address count, and whether a trip is detailed, overview, or unavailable. Overlapping tiers remain separate; no `sum(km)` coverage claim.
6. To offer arbitrary offline addresses, the required address index and connected detailed road cells must already be saved. Device storage is finite and browser persistence can be evicted. 100% arbitrary-address offline navigation is therefore a **dataset + device-capacity + legal/operational QA project**, not a JS compression setting.

## Persistence

`saveMap` stores maps only after SHA-256 readback in `watchnav-explicit-maps-v1`; service worker shell upgrades delete only `advosm-watchnav-shell-*`. There are 182 hosted `.bin` payloads under routing/TIGER (18 state graphs + 14 address packs + 150 counties), and 44 DEM tiles. The actual file inventory is in `public/hosted-assets.json`; the live measure is `/api/coverage`; source receipts are in the indexes. Physical watchOS 26 storage retention is unverified. See `docs/PERSISTENCE_VERIFIED.md`.

**Status:** this architecture can grow toward broad, honest offline coverage, but this workspace is not 100% of North American roads and does not provide arbitrary-address offline legal turn-by-turn navigation today.
