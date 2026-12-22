# WatchNav Studio — feature and data ledger

Measured **2026-12-18T12:21:26.451Z** with PostgreSQL/Drizzle and on-disk SHA-256 verification. This is the current workspace ledger; imported historical receipts are not current totals.

## Installed corpus

| Item | Measured count | Interpretation |
|---|---:|---|
| Distinct OSM road-way IDs in PostgreSQL | **2,274,216** | Real-world road-count percentage **unknown**. One named physical road can have many OSM ways. |
| Tagged address nodes in PostgreSQL | **2,508,290** | Physical address completeness **unknown**. Count / approximate 218.5M US+Canada+Mexico delivery/dwelling reference = **1.1479588%**; mixed statistical units, not a coverage percentage. |
| Recorded graph linework | 1,228,694.904 km | 14.8035531% of the approximate 8.3M km US+Canada+Mexico reference. Not certified navigable coverage, not a count of roads. |
| Directed graph shards | 293 | 46 local excerpts, 15 regional extracts, plus bounded metro/backbone layers. |
| Census primary/secondary roads | 52/52 files | 100.00% of this US/DC/PR **source-file set**. 637,846 graph edges, 1,542,241 km of generalized linework. No certified turn laws. |
| TIGER county street packs | 3233/3233 | 100.000% of county-source files, not area or legal-road coverage. |
| TIGER source line features | 17,864,880 | 100.0031% of the historical 17,864,334 source-feature reference. Not unique physical roads. |
| City main-street packs | 106/181 | 58.564% of this bounded city catalogue; 144,299 entries. Not all cities or all their streets. |
| Continental overview | 97,943 edges | 1,053,853 km of Natural Earth overview. Source-dataset coverage is not street or address coverage. |
| Mapped POIs in PostgreSQL | 897,568 | Distinct OSM type + ID, not an exhaustive real-world POI count. |
| Approximate WNR1 range indexes (not exact address books) | 0 | 0 bytes. Interpolated range results are excluded from navigation address lookup. |
| Terrain / aerial seeds | 44 / 4 | Bounded, attributed assets. Acquisition dates vary. |

**Do not add these overlapping layers together.** Server-hosted, saved on this device, legal to traverse, and field-verified are four different claims. Offline first launch requires a prior successful installation/cache on a supported viewer.

## Feature status

| Feature | State | Evidence and limits |
|---|---|---|
| Reference application | Byte-exact import baseline; continuation modified | 1,090 files (24,771,466 bytes) enumerated through the Drive files.list API across 168 folders, each compared to the Drive md5Checksum (0 mismatches). SHA-256 receipt in docs/workspace-import.json. The Drive never contained the large binary payloads its catalogs reference; those were rebuilt from source (see binary persistence task). Credentials, runtime state and Git history were not part of the share. |
| Real-world coverage (honest denominators) | Measured; partial | Roads: 2,274,216 distinct OSM way IDs in PostgreSQL; no authoritative North America OSM-way denominator exists, so a road-count percentage is not claimed. Census PRISEC planning linework 1,542,241 km = 22.84% of ~6.75M km US public road length (FHWA HM-20, 2022) and 100% of the Census primary/secondary source set (Interstates, U.S. and state routes). Addresses: 2,508,290 tagged nodes = 1.148% of a ~218.5M US+Canada+Mexico delivery-point/dwelling reference (mixed units; indicative only). |
| Self-healing offline map restorer | Implemented; runs on server start | scripts/self-heal-assets.mjs restores only missing SHA-indexed payloads from authoritative sources (AWS Terrarium, USGS National Map, US Census TIGER, Geofabrik), never fabricating geometry; failed steps leave rows installed:false. Disable with WATCHNAV_AUTO_RESTORE=0; choose graph regions with WATCHNAV_RESTORE_REGIONS. |
| Desktop navigation console | Implemented; browser-tested | Functional watch bezel, native-size presets, adjustable preview, profile selection, simulation, orbit, layer toggles, settings, Classic workbench, map library, and saved routes. The full runtime HUD and simple glance HUD remain one tap apart. |
| Wrist PWA | Implemented; hardware testing required | /wrist?wearable=1 has a bezel-free instrument, watch viewport metadata, responsive controls, and a route-specific offline shell. HTTPS/browser support is required. HTML cannot guarantee native watchOS installation, permanent fullscreen, background GPS, or retention. |
| Offline A-to-B routing | Regional, directed | 293 verified WNG graphs; exact segment snapping, partial endpoint arcs, mapped one-ways and supported via-node restrictions. 1055 hash-bound joins across 37 disconnected shard groups. Off-network access is not fabricated. Conditional/via-way restrictions, current closures and all ingress points are not comprehensive. |
| New Golden local graph | Verified bounded pack | 5,661 OSM ways; 9,088 contracted edges; 780 in-bounds tagged address nodes. Graph 233,453 bytes; address book 8,301 bytes. Point extent verified in docs/golden-address-extent.json. |
| Endpoint and exact address search | Implemented; current WNA1 equivalence tested | 96 current exact-address checks over 2,500,007 source rows. Low-allocation lookup avoids 36 bytes/address of typed column storage plus per-record house-number strings; one bounded payload is still inflated. The old edge-index receipt is historical unless it was rerun against the current graph. |
| Online driving and walking | Provider-backed; not a production SLA | /api/route validates inputs and returned geometry, distance totals, endpoint snap distance, continuity and lane fields. Public sample providers can be unavailable. Self-hosted OSRM endpoints are configurable. Coordinates are sent to the provider when online routing is requested. |
| Coordinates and address lookup | Implemented, bounded by installed sources | Decimal and N/S/E/W hemisphere input retain distinct coordinate identities. Tagged WNA1 address points are not verified entrances. WNR1 is a smaller approximate range index with interpolated coordinates, not an exact address book; exact navigation uses WNA1 node packs only. |
| JCV and main-map lane models | Shared source logic; not field-certified | Direction-specific lane evidence, maneuver geometry, and source-date evaluation are shared. Unknown markings stay unknown; a retrieval or OSM edit date is not a lane survey. See scripts/test-lane-cohesion.ts. |
| Topo, trekking and satellite | Functional regional layers | 44 verified elevation tiles, 4 Golden aerial windows, 32,731 excerpt footprints. Hiking tools include waypoints, calibration and GPX handling. Offline trails and geographic imagery coverage are incomplete. Heights may be estimated. |
| Weather and radar | Online, source-dependent | Live overlay and route forecasts have timestamps and availability states. No offline radar or fresh meteorological coverage is promised. |
| JJ’s Lab | Original tools restored; advisory | Cornering model, inside-line analysis, Eco-Glide, F1/vehicle telemetry, sensors and infrastructure panels are retained. Simulation is distinguished from sensed values. Fuel, grip, clearance and safe-speed estimates are not certifications. |
| Battery and RAM management | Implemented policies; hardware unmeasured | Bounded graph/tile caches, hidden-view pause, timer-based idle pacing, 60/30/15/5/1 FPS controls, compact budgets and UltraTrac. Glance mode skips passive place-directory loading; explicit nearby searches remain available. 20 current modeled watch checks; no claim of measured watch battery life. |
| Saved journeys | PostgreSQL / Drizzle, browser-tested | Workspace-cookie-scoped creation, readback after reload, owner isolation, and confirmed deletion. Not a synchronized cross-device account. |
| Offline storage | Hash-checked; browser-tested | Explicit pack saves verify byte size and SHA-256, then read back cached bytes before issuing a saved receipt. Compact /wrist relaunch is tested without a network. Eviction, private browsing and hardware retention remain platform-dependent. |
| Source-built place directories | Partial mapped coverage | 0 mapped 24-hour-tagged pharmacies; 0 museums/galleries. Only complete source responses are accepted per tile, not a physical-world census. The omitted national town-hall payload is not counted. |
| Portable project | Export available; Docker hardware run pending | Open on watch offers a direct URL and downloadable source/map archive. Secrets and runtime state are excluded. Starting a public tunnel is disabled unless explicitly enabled by the host operator. |

## Current test evidence

- Core routing and validation: 13/13 passing current suites.
- Browser integration: 6 checks, 0 uncaught errors.
- Index equivalence: 0 graph-bound cases.
- Physical watchOS test: **not performed**.

Source attribution: © OpenStreetMap contributors (ODbL), Geofabrik extracts, US Census TIGER/Line, USGS/USDA imagery, Natural Earth, Mapzen/Tilezen elevation. See DATA_SOURCES.md and the per-payload manifests.

Read [TASK_LEDGER.md](TASK_LEDGER.md) before continuing.
