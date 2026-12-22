# Resumed offline-network expansion — handoff

This continuation resumes the interrupted task without treating inherited catalogs or old test receipts as new evidence. Read `FEATURE_LEDGER.md`, `TASK_LEDGER.md`, `public/network-status.json`, and the current test receipts for final measured counts.

## Completed mechanisms

- **Actual source expansion:** official Census county imports now cover the 3,233 entries in this repository's county-source catalog. The normal vintage is 2024. Bradford County, FL is explicitly 2026 because the 2024 URL returned an HTML rejection, not a ZIP. Douglas County, OR required a larger **build-only** expansion allowance. The public live compiler's default limits remain unchanged. This is source-file coverage, not 100% current road/legal-turn coverage.
- **Directed regional imports:** `tools/expand-continental.mjs` verifies Geofabrik source downloads, prefetches only two extracts, builds sequentially, records every outcome in `data/continental-expansion.jsonl`, and stops cooperatively between regions. It adds real roads rather than invented straight-line joins. Already-verified regions are skipped on resume.
- **Exact compact cells:** `scripts/partition-verified-graph.ts` partitions an existing verified WNG5 binary without downloading its PBF again. Whole original OSM ways overlap cells. Restriction-target closure includes every represented restriction target for an incoming edge. Every coordinate, interior shape delta, name/ref, way ID, direction, distance, speed and represented restriction is compared after production-decoder round trip. The original parent file remains. `docs/watch-graph-partitions.json` measures edge retention and modeled per-cell transfer/working sizes. 100% means the represented parent graph, not the physical world. Overlap increases total storage while reducing the active working set.
- **Lossless recompression:** `scripts/optimize-lossless.mjs` selects the smallest verified original/zlib/Zopfli payload. Decompressed bytes must match exactly in both zlib and the production fflate decoder. Raw SHA-256 receipts are in `docs/lossless-compression.json`. No interpolation, coordinate rounding or new watch decoder is introduced by this recompression. A tested byte-shuffle address experiment made files larger and was rejected.
- **Exact low-allocation address lookup:** `searchExactAddressBytes` avoids six full typed columns (36 bytes/address) and per-address house-number string allocation. One verified pack is still inflated. Existing WNA1 data and exact node coordinates are retained. Verified raw byte sizes govern eligible packs; unknown-size legacy books retain conservative count limits. Approximate WNR1 ranges are not substituted for navigation books.
- **Honest download/status UI:** Statistics and Map Library share a dated verified inventory, including US/CA/MX source-area counts and exact-join groups. Watch cells and Addresses have independent download categories. Bounded cell batches are cancellable. City catalogs reload at runtime rather than being frozen in a JavaScript build. A failed cache audit removes a receipt from Saved status without silently deleting or repairing the user's files.
- **PWA repairs:** required icons, licensed local font and DEM-derived decorative terrain plate restored; the real browser service worker installs and cold-offline wrist shell boots. Catalog refresh runs before map-cache fallback. Node startup code is isolated from the Edge bundle. The broken database rehydration entry point now calls the existing verified Drizzle bootstrap.
- **Local road policy:** unnumbered primary/secondary/tertiary city arterials are allowed by local-only mode; numbered routes and motorway/trunk/link classes remain excluded. County refs no longer count as state refs. Unsigned freeway arcs fail closed for Interstate avoidance. Source class/ref tags do not certify administrative ownership or current laws.

## Persistence evidence

1. At the start of this turn, the previous 39 routing/address/POI `.bin` files and 226 county files were physically present after workspace restart.
2. `scripts/test-browser-bin-persistence.mjs` uses a real persistent Chromium profile, saves a source graph through production `saveMap`, closes the browser, reopens it with networking disabled, boots `/wrist`, fetches the saved binary, and compares its full SHA-256. It also detects deliberately corrupted bytes and checks that they no longer appear Saved.
3. `scripts/test-bin-persistence.ts` independently checks the production save/readback logic and modeled shell-cache rotation.

A `.bin` suffix does not itself provide durability. Host disk backups/object storage and browser Cache Storage are separate persistence layers. Apple Watch WebKit retention, quota, background GPS, thermal behavior and fullscreen operation remain **unverified on physical hardware**. A server-side restore needs internet and is not an offline-device substitute.

## What remains unfinished

- Complete directed coverage of all US states, Canadian provinces/territories, and Mexico's local streets. The source importer log lists regions not yet processed. The graph still has disconnected groups and missing address/entrance coverage.
- Arbitrary physical-address-to-address navigation throughout North America, and continental unnumbered/local-only routing. Passing sample routes does not establish either.
- Via-way and conditional restrictions, time-based access, closures, official border operations, complete lane-survey evidence, and real-world navigation validation. International routes remain PREVIEW.
- Physical watchOS 26 testing and production monitoring, durable object-store mirroring, authentication/operational hardening, and licensed/self-operated online providers.
- Complete source-current terrain/imagery/trails and remaining bounded city display windows. Display-grid quantization is explicit and distinct from lossless routing-field/transport checks.

## Resume without discarding completed work

1. Check for an active importer using its PID lock before starting another. Run `node tools/expand-continental.mjs --minutes=30` or provide a comma-separated `--regions=` priority list. It skips verified completed sources. Full-graph preferences can be set with `--full=`.
2. For a new oversized graph, run `node --import tsx scripts/partition-verified-graph.ts <parent-id>`. Verify all parent edges are covered and no skipped cells remain. Do not remove the parent until compatibility and preservation have been independently established.
3. Run `node --import tsx scripts/build-city-from-osm.ts` to fill missing display windows from local sources without overwriting existing lane-bearing maps. It keeps one decoded graph cached and preserves names.
4. Optionally recompress with `node scripts/optimize-lossless.mjs --minutes=6 --zopfli-max-mib=6`. Zopfli is build-only and optional. Then rebuild seams: `node --import tsx scripts/geofabrik/build-seam-table.ts`. Transport hash changes invalidate old seam pins even when decoded geometry is identical.
5. With imports stopped, run `node scripts/reconcile-assets.mjs`, `node --env-file-if-exists=.env --import tsx scripts/rehydrate-db.ts`, `node scripts/ledger-snapshot.mjs`, `node scripts/build-master-map.mjs`, and `node scripts/publish-network-status.mjs`.
6. Run current-core, current-offline-network, current-browser-ui and browser-bin-persistence tests. Update ledgers with `node tools/publish_workspace_ledgers.mjs`. Do not reuse historical receipts as current results.
7. Type-generate, TypeScript-check, production-build and use the managed build/start health check. Stop any mutating background jobs before the final validation.

## Coverage accounting

- Database road count = distinct OSM way IDs, not distinct physical named roads.
- Database address count = tagged mapped nodes, not verified entrances or a complete postal-address census.
- County line features, highway edges, local-cell edges and OSM way IDs overlap; **never sum them into a real-world road total**.
- Source-area/file percentages have explicit denominators. Real-world all-road/all-address completeness percentages remain unknown. Any mixed delivery-point/dwelling comparison in the legacy ledger is only an indicative ratio, not completeness.
- The JS bundle contains logic and small catalogs, not a continent-sized decoded graph. Explicitly downloaded `.bin` files supply the offline data, loaded under the existing runtime budgets.
