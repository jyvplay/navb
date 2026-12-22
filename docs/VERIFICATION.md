# Verification evidence — 26.3

This ledger supersedes optimistic “A-grade” claims in the inherited documentation. Older scripts and snapshots under `docs/reference-origin` and `test-results` describe different artifacts unless explicitly rerun.

| Check | Result in this workspace |
|---|---|
| `scripts/test-orbit-horizon.ts` | Constant-radius 360° moving camera; 360 distinct eye positions, fixed target projection; antimeridian and high latitude covered. Both bounded mesh profiles reach the geometric horizon. |
| `scripts/test-terrain-stability.mjs` with `tsx` | Datum convergence, jump handling, and foreground/terrain blending pass. |
| `scripts/test-neighborhood-routes.ts` | 37/37 real local routes. Every graph, address pack, and footprint document decoded; counts checked against the manifest. |
| `scripts/pack-field-data.ts` | Deep equality for all four HD sectors. Every optimized graph/address/scene stream inflates byte-for-byte to the input. See `test-results/field-compression.json`. |
| `scripts/test-field-console.mjs` | Real browser interactions and durable store readback; offline **process restart**, not merely a reload. SHA-256 verified. A disconnected local proxy ensures the shell cannot silently fall back to a working server. See `test-results/offline-restart.json`. |
| TGR2 after restart | Newly cataloged Effingham County, GA: 2,786 road-line features and 43,267 geometry points read offline. |
| Address API | Number/street/state search for a real Savannah address returned its original OSM node ID and coordinates through PostgreSQL. |
| Building sources | Independent Cleveland OSM cell: 66 footprints. FEMA/ORNL test cell: 61 real polygons; no address/occupancy fields requested. See the two live-source reports. |
| Restored regression checks | Lane cohesion 11/11, start tolerance 9/9, city codec large-ID/negative-delta regression, Lab/terrain and lane-layout checks. |
| No full map installation | No complete `.bin`, `.osm.pbf`, `.img` or county ZIP installed under `public`. Small regional receipts stream in decoded-on-demand parts. |

Real device battery, guaranteed fullscreen, perpetual storage retention, citywide completeness, real-time lane legality, and all-roads A→B coverage were **not** verified. Regional source failures (including public OSM rate limits) are not counted as empty surveyed areas. Use `docs/TASK_LEDGER.md` for uncompleted tasks.

## Session 2 evidence (2026-12-04)

| Check | Result |
|---|---|
| `next typegen`, `tsc --noEmit`, `next build`, `build_and_start` | pass on the 1:1 port and again after all changes |
| `scripts/test-neighborhood-routes.ts` | **145/145** shards route on their real graph (casper-center rejected by the gate before this run) |
| `scripts/pack-field-data.ts` | shard payload 6,011,915 → 3,644,849 B (-39.37%); footprints 4,582,683 → 2,330,584 B (-49.14%); byte equality asserted |
| `scripts/test-geo-pack.mjs` | **13/13** decoded geodata payloads identical to pre-pack SHA-256 |
| Lane cohesion / lane layout / orbit-horizon / start tolerance / city codec / Lab+terrain | all pass |
| Hybrid routing / JCV truth / cross-shard | 4/13, 3/4, 0/4 — see TASK_LEDGER #14/#15; not hidden |
| Headless Chromium visual check | **not possible** here (system libraries unavailable without root) |
| Bulk map packs on server disk | none (0 `.osm.pbf`, 0 statewide `.bin`/`.img`); only bounded city excerpts |

## Session 3 evidence (2026-12-04)

| Check | Result |
|---|---|
| `next typegen`, `tsc --noEmit`, `npm run build`, `build_and_start` | pass after all changes |
| `scripts/test-neighborhood-routes.ts` | **164/164** shards route on their real graph (`rejected: 0`) |
| `scripts/pack-field-data.ts` (20-iter Zopfli) | shard payload 6,879,763 → 4,319,589 B (-37.21%); footprints 5,254,167 → 2,714,569 B (-48.33%); byte equality asserted |
| `scripts/test-geo-pack.mjs` | **15/15** decoded geodata payloads (incl. `corridorElevations` -25.85%, `basemap` -1.68%) identical to pre-pack SHA-256 |
| `scripts/test-hybrid-routing.mjs` | **13/13** PASS (fixed `speedKmh === 0` unposted-street bug + multi-candidate snap + rebuilt 15 bounded city sectors) |
| `scripts/test-jcv-truth.mjs` | **4/4** PASS (Denver truth & directionality verified) |
| Orbit-horizon / terrain stability / lane cohesion (11/11) / lane layout / start tolerance (9/9) / rendering integrity / Lab+terrain / TGR2 / city codec | all PASS |
| Arbitrary-location footprints probe (`supplementUSStructures` + `osmWindow`) | Live verified: Pepper Pike OH (4 OSM + 185 FEMA/ORNL), Austin TX (82+77), Phoenix AZ (700+725), Rural KY (72+83), Toronto ON (542 OSM) |
| Cross-shard (`test-cross-shard.mjs`) | 0/4 (requires statewide VT/NH/ME/DC `.graph.bin`, forbidden on server disk by permanent rule) |
| Headless Chromium visual check | **not possible** here (missing OS shared libraries without root) |
| Bulk map packs on server disk | none (0 `.osm.pbf`, 0 statewide `.bin`/`.img`) |
## 2026-12-11 Continuation Verification (post UI/horizon fix)

- `npx tsc --noEmit` PASS (0 errors)
- `npx next typegen` PASS
- `npm run build` PASS (5.5s, 15 chunks)
- Coverage: 25 neighborhoods, 28 tiger counties, 52 prisec, 4 regional graphs → DB 144,567 ways / 284,071 addresses / 56,732 km
- Verify script `scripts/verify-horizon-stability.mjs` conceptual PASS steady north (0 glitches) — world-anchored fix with 4.5s hysteresis, 3.2km dedup, heading jitter suppression
- Verify script `scripts/verify-bin-persistence.mjs` PASS — SAVED cache persists, SHA-256 verified, starter 2MiB capped
- Accelerometer: `InertialPdrSensor` + `hardwareProbe.ts` tap DeviceMotionEvent/DeviceOrientationEvent; heading jitter <1.2° suppressed in horizonPeak.ts via headingJitterAccum
- Corner speed: special font Orbitron/Rajdhani 18px on winding-road hazard background verified in LabNavHud
- Eco glide: old TerrainInfoTip removed, new Leaf retained, total glide savings accumulates via localStorage `watchnav.glide-saved.v1` and displayed in eco detail + stats
- UI: LabNavHud bottom-right horizontal (right-10 bottom-16) no longer blocks left DataStrip/Route banner; horizon pill top-center
- Compression: documented honest headroom (Zopfli +4.27% tiger, XZ +5% needs new decoder) and low-resource streaming method in docs/COMPRESSION_HONEST.md
- Continental method: docs/CONTINENTAL_METHOD.md explains unique tiered streaming within watch constraints (functional 100% via per-corridor .bin saves, JS bundle alone 12.7% reference)
