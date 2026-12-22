# WatchNav Studio

A working continuation of the supplied WatchNav application: its original map renderer, directed routing engine, desktop console, watch instrument, and JJ’s Lab — not a mockup. Next.js App Router, React, PostgreSQL, and Drizzle.

## Start here

- **`/`** — navigation console, device simulator, route planner, map layers, map library, saved routes and diagnostics. Start the Golden simulation, change the device profile, or switch between glance and full controls.
- **`/wrist?wearable=1`** — dedicated watch-sized entry. Send an accessible **HTTPS** URL in Messages or Mail. The wrist bundle excludes the desktop console and QR encoder. The PWA manifest requests fullscreen; the viewer determines whether it is available.
- **System stats → Features & counts / Unfinished tasks** — downloadable ledgers, also available in [docs/FEATURE_LEDGER.md](docs/FEATURE_LEDGER.md) and [docs/TASK_LEDGER.md](docs/TASK_LEDGER.md).
- **`/api/coverage`** — timestamped database counts plus hash-verified map inventory. **`/workspace-ledger.json`** is the published handoff snapshot.
- **Open on watch → Download hardware-test export** — portable source and local maps, without credentials, user journeys, caches, or the original large PBF inputs.

**Read the unfinished-task ledger before the next development pass.** It distinguishes completed implementation, incomplete source coverage, provider dependencies, and unverified hardware behavior.

## Important limits

This is a web application, not a native or safety-certified Garmin equivalent. Physical watchOS 26 fullscreen, installation, sustained GPS, battery runtime, thermal behavior, web capability support and offline storage retention have **not** been established by browser tests. Do not use it as a sole navigation source.

Offline arbitrary routing works only where an installed directed graph connects both endpoints under the supported restrictions and device budget. US Census state-road and county-street layers are **not** a continent-wide legal driving graph. Missing streets, private access, conditional restrictions, lane changes and current closures remain real limitations. An online provider response is not a field survey.

## Current continuation

See [docs/CONTINUATION.md](docs/CONTINUATION.md) for the resumed expansion, exact watch-cell partitioning, independent address-book downloads, low-allocation exact lookup, current tests and remaining work. Statistics and Map Library use `/network-status.json`; only files explicitly saved and verified in the browser are device-offline.

## Offline map payloads and self-healing restore

The JSON catalogs in `public/routing`, `public/prisec`, `public/tiger`, `public/terrain`, `public/demo-tiles` and `public/city` record each payload's file name, byte length and SHA-256. The original Drive import referenced binary payloads it did not supply. This continuation verified that the locally built .bin files survived a workspace restart, and that a real browser retained a verified graph after a browser restart with networking disabled. The server also has optional missing-file recovery:

- `src/instrumentation.ts` spawns `scripts/self-heal-assets.mjs` as a detached, low-priority process 20 s after start, so it never blocks health checks.
- The restorer runs only steps whose payloads are missing, in this order: Terrarium DEM seeds → Golden USGS/NAIP aerial windows → 52 Census PRISECROADS state graphs → verified TIGER metro counties → Geofabrik directed graphs for `WATCHNAV_RESTORE_REGIONS`. It then reconciles `installed` flags by length + SHA-256, re-seeds PostgreSQL and re-measures `public/coverage.json`.
- Steps that fail leave their rows `installed:false`. Nothing is interpolated or invented. Progress: `data/self-heal-log.jsonl`. Preview without changes: `node scripts/self-heal-assets.mjs --dry-run`.

| Variable | Default | Purpose |
|---|---|---|
| `WATCHNAV_AUTO_RESTORE` | on | Set `0` to disable the automatic restore |
| `WATCHNAV_RESTORE_REGIONS` | `district-of-columbia,delaware,rhode-island,vermont,new-hampshire,colorado` | Geofabrik graphs kept installed |
| `WATCHNAV_RESTORE_CITY_LIMIT` | `0` | Also rebuild up to N city main-street sectors (Overpass, slow). Missing cells are compiled on demand anyway. |

Manual, resumable imports:

```bash
node scripts/geofabrik/pipeline.mjs <region> --keep-pbf    # directed state graph + addresses + POIs + 3D scenes, seeds PostgreSQL
node scripts/geofabrik/backbone-pipeline.mjs <region>        # <region>-hwy backbone shard (reuses the verified PBF)
npx tsx scripts/tiger/build-prisec-graph.ts                  # all 52 Census primary/secondary state files
npx tsx scripts/bundle-tiger-direct.ts --budget-mb=220       # TIGER metro county street files
node --import tsx scripts/rebuild-hosted-mainstreets.mjs     # city main-street sectors
node scripts/reconcile-assets.mjs && node scripts/ledger-snapshot.mjs && node tools/publish_workspace_ledgers.mjs
```

A production deployment should serve these payloads from an object store or CDN (`MAP_ASSET_UPSTREAM_BASE`) instead of rebuilding them on the app host.

## Local setup

Use Node.js 22+ and PostgreSQL. Configure `DATABASE_URL` server-side, install dependencies with `npm ci`, and run the managed build/start workflow. For a conventional local deployment, use `npx drizzle-kit push`, `npm run build`, and `npm start`. The server instrumentation seeds verified map assets through Drizzle with transactional, idempotent import receipts. Client-side navigation does not connect directly to PostgreSQL.

Optional server-only variables:

| Variable | Purpose |
|---|---|
| `WATCHNAV_OSRM_DRIVE_URL` | Operated driving provider ending `/route/v1/<profile>` |
| `WATCHNAV_OSRM_FOOT_URL` | Operated pedestrian provider ending `/route/v1/<profile>` |
| `MAP_ASSET_UPSTREAM_BASE` | Authorized map mirror for optional source assets |
| `WATCHNAV_ENABLE_HARDWARE_TUNNEL` | Set to `1` **only on a private, operator-controlled test machine** to enable the original temporary-tunnel action. Off by default. |

Without configured providers, the online planner uses public demo endpoints without an availability guarantee. Selected endpoints are sent to the routing provider. GPS remains permission-based. The saved-route API scopes records to its workspace cookie; this is not a cross-device authenticated account.

## Reference and data provenance

The original public Drive folder was enumerated using its complete embedded folder listings. [The import receipt](docs/workspace-import.json) records file IDs, original hashes and destinations. Root build configuration was reviewed before adoption. Private runtime state, environment files and Git history were not imported. Catalog entries for omitted binary assets are **not** evidence that those bytes are installed.

Source layers are measured separately:

1. **Directed OSM graphs:** Geofabrik regional extracts and bounded OSM API neighborhoods, including Canadian and Mexican downtown excerpts. Identical source way IDs, direction and shape evidence determine shard joins.
2. **Census primary/secondary roads:** all 52 US state/DC/PR files. Policy-constrained *planning* corridors, not lane/one-way/turn authority.
3. **TIGER county streets:** bounded, historical county files for display, search and planning. Their source-feature counts must not be added to OSM way counts.
4. **Continental overview:** locally bundled Natural Earth road geometry, not residential coverage.
5. **Terrain / aerial:** verified Terrarium elevation and unchanged USGS/USDA JPEG windows. Imagery acquisition dates vary. The studio’s decorative relief plate is generated from real DEM tiles and is not used for routing.

OpenStreetMap data: © OpenStreetMap contributors, ODbL 1.0. Census TIGER/Line and Natural Earth are public-domain sources. See [data-source documentation](docs/DATA_SOURCES.md), per-pack attribution, [OSM copyright](https://www.openstreetmap.org/copyright), and [the terrain plate receipt](docs/studio-terrain-source.json).

## Changes in this continuation

- Rebuilt US state-route packs, expanded major-metro county files, restored hash-bound graph attachments, and materialized neighborhood data as static cacheable files.
- Added an independent Colorado highway graph and small Golden-area street graph. Corrected a regional importer that was retaining statewide address and milestone points; every local address is now checked against its intended clip.
- Added shape-inclusive endpoint search blocks, capped at 128 KiB per indexed graph. Existing directed decisions, route geometry, snap distances and failures are compared against pre-change fixtures.
- Added decimal/hemisphere coordinate input without rounding distinct inputs to the same identity.
- Updated the terrain-backed console, device selection and glance HUD without removing Classic or full instrument controls. Passive place indexes are not inflated for the simple HUD; intentional nearby searches still work.
- Added a route-scoped wrist offline manifest and corrected offline `/wrist` relaunch. Explicit maps survive shell rotation; no whole country is automatically installed on the watch.
- Rebuilt partial pharmacy and museum directories. Failed source tiles are recorded, never silently reported as covered. Source-tagged hours are not live opening status.

## Reproducible validation

1. `npx next typegen`
2. `npm exec tsc -- --noEmit --pretty false`
3. `npm run build`
4. Managed production start and `/api/health`.

Additional checks: `npx tsx scripts/test-workspace-core.ts`, `npx tsx scripts/test-signed-endpoints.ts`, `npx tsx scripts/test-edge-index.ts`, `npx tsx scripts/test-lane-cohesion.ts`, `npx tsx scripts/test-release-watch.ts`, `npx tsx scripts/test-lab-nav-hud.ts`, `node --import tsx scripts/test-lab-and-terrain.mjs`, and the two reference binary-persistence tests.

Against the running production app, run `node scripts/test-workspace-release.mjs` and `node scripts/test-wrist-cold-offline.mjs`. These use Playwright Chromium and record what was actually tested, not physical-watch certification.

## Refresh a bounded region

- `node scripts/geofabrik/fetch.mjs colorado` verifies the upstream checksum; `node tools/prepare_colorado.mjs` compiles the Golden-area graph and point packs. Keep whole boundary-crossing road geometry, but filter point books to the region.
- `python scripts/build-neighborhoods.py <city-slug>` imports a bounded OSM 0.6 excerpt. Only complete, budgeted payloads are published.
- `npx tsx scripts/tiger/build-prisec-graph.ts` builds the Census state source set. `npx tsx scripts/bundle-tiger-direct.ts --max=110 --budget-mb=100` compiles bounded county packs.
- `npx tsx scripts/build-city-mainstreets-local.ts`, `node scripts/reconcile-assets.mjs`, and `npx tsx scripts/geofabrik/build-seam-table.ts` rebuild the measured maps and joins.
- After verified data has been seeded, run `node --env-file-if-exists=.env --import tsx scripts/measure-corpus.ts`, `node scripts/build-master-map.mjs`, and `node tools/publish_workspace_ledgers.mjs`. Then rebuild the hardware export and rerun validation.

Do not use an old receipt to fill a missing count. A unique OSM way is not a physical-road count, and a mapped address node is not a postal delivery point. Honest physical-world completeness remains unknown.
