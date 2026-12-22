# WatchNav Studio

A Next.js App Router + PostgreSQL/Drizzle continuation of the user-supplied WatchNav Studio reference, with its actual navigation engine and desktop/wrist interfaces—not a screenshot-only reimplementation.

## Open the app

- `/` — reference desktop console, route planner, simulation, map library, private saved journeys, diagnostics and JJ’s Lab.
- `/wrist?wearable=1` — dedicated bezel-free instrument. This entry does not import the desktop console or QR encoder.
- `/api/coverage` — current database counts and size/SHA-256-verified local map inventory.
- **Open on watch → Download hardware-test export** — portable source and map archive with Docker/PostgreSQL/HTTPS-tunnel helpers. The archive is checked to exclude `.env`, credentials, databases, caches and runtime links. Docker orchestration itself has not been executed here.

## Run

Use Node.js 22+, PostgreSQL and a server-side `DATABASE_URL`. Install dependencies with `npm install`, synchronize the Drizzle schema using `npx drizzle-kit push`, then build with `npm run build`. The managed production runtime also seeds the verified corpus through Drizzle with a transaction and advisory lock. Do not commit `.env`.

Optional routing settings: `WATCHNAV_OSRM_DRIVE_URL` and `WATCHNAV_OSRM_FOOT_URL`, each ending `/route/v1/<profile>`. Defaults are public demonstration providers without a production SLA. Requests share selected endpoints with the provider. Use a licensed, operated routing backend for production deployment. `MAP_ASSET_UPSTREAM_BASE` may point to an authorized, stable map mirror.

## Data, not claims

Read [the feature ledger](docs/FEATURE_LEDGER.md) and [the unfinished task ledger](docs/TASK_LEDGER.md) first. Current measured counts are generated from the deployment, not inherited from the origin database. Generalized continental road previews, TIGER display/search linework and directed OSM routing excerpts are separate layers. They must not be added together as coverage. An OSM way is not a distinct physical road; a tagged address node is not a postal delivery-point census.

The Drive folder omits large binary attachments and Git history. Available source, import tools, docs and retained neighborhood containers were imported; omitted or checksum-mismatched files are not represented as installed. Census starter maps are historical 2024 source linework, not live road-law data. Imagery capture dates vary. JCV and the main map share mapped lane evidence; no current lane legality is guaranteed.

## Important watch and safety limits

This is a web application, **not a native watchOS app or Garmin-equivalent safety-certified navigation device**. Watch-sized rendering, watch-specific metadata and feature-detected offline caching are implemented. Physical watchOS 26 fullscreen, installation, background GPS, battery, thermal behavior and storage retention have not been verified and cannot be guaranteed by HTML. Service-worker support depends on the actual browser/viewer. Use `/wrist` via an accessible HTTPS origin and test on hardware. Browser eviction can remove saved maps. Never rely on this app as your sole navigation source.

## Validation and reproducible updates

- `npx next typegen`
- `npm exec tsc -- --noEmit --pretty false`
- `npm run build`
- `npx tsx scripts/test-workspace-core.ts`
- `npx tsx scripts/test-lane-cohesion.ts`
- `npx tsx scripts/test-release-watch.ts`
- `node scripts/test-workspace-release.mjs` against the production preview; optionally set `TEST_BASE_URL`.

Refresh current data after corpus changes: `node scripts/reconcile-assets.mjs`, `npx tsx scripts/geofabrik/build-seam-table.ts`, `node --env-file-if-exists=.env --import tsx scripts/measure-corpus.ts`, `node scripts/build-master-map.mjs`, and `node scripts/publish-workspace-ledgers.mjs`.

The historical Vite wrapper in `docs/reference-origin` and archived one-off tools in `scripts` are outside the production TypeScript project, matching the reference configuration. Historical tests that require omitted civic/state binaries are not evidence of current validation. Release receipts are in `test-results/`.
