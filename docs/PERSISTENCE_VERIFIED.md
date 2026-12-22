# Current .bin persistence and exact-compression evidence

Measured 2026-12-18T12:31:09.872Z. This supersedes the imported historical persistence counts.

## What actually persisted

- The previous 39 routing/address/POI binaries and 226 county binaries were physically present at the start of this workspace restart.
- Real persistent Chromium test: PASS. A 530,877-byte District of Columbia graph was saved through production saveMap, the browser closed and reopened, the wrist shell booted with networking disabled, and the saved graph returned the exact SHA-256 c0da4ec21250ebcfb1ba66052c0955cd64548f53a32cdfc0ad12a51f9f4e48c7.
- Deliberate corruption was detected. A failed audit no longer appears as Saved; no files are silently deleted or repaired.
- Separate map and receipt caches survive modeled shell-cache rotation.

Current host inventory: 293 directed graphs including neighborhoods and compact cells; 3233/3233 county sources; 52/52 Census primary/secondary sources. Server-hosted files are not automatically device downloads.

## Lossless compression

207 payloads compared; 1,584,730 bytes saved (0.84% over those inputs). Both zlib and the production fflate decoder reconstructed identical raw payload bytes. No coordinates, names, addresses or represented restrictions were removed by recompression. Exact-address books: 18,728,367 → 18,374,827 bytes (1.89% smaller).

The exact low-allocation address lookup passed 96 equivalence checks over 2,500,007 source records. Largest tested typed-column allocation avoided: 36.17 MiB, plus unsplit per-address strings. One bounded payload is still inflated; large books can exceed compact lookup budgets.

## Limits and follow-up

A .bin extension is not a persistence mechanism. Host storage/backups, browser Cache Storage, source-version compatibility and physical watchOS storage eviction are separate concerns. These tests establish browser behavior in Chromium, NOT physical Apple Watch retention, GPS, fullscreen operation, battery or thermal performance. Test saved historical source-version routing through catalog upgrades separately; retaining old bytes is not proof a newly rebuilt seam catalog can route them. Use object storage/backups for the deployed corpus. Full arbitrary-address North America navigation and complete legal-access/lane evidence remain unfinished.

Receipts: test-results/current-browser-persistence.json, test-results/current-browser-ui.json, test-results/current-streaming-addresses.json, docs/lossless-compression.json, docs/watch-graph-partitions.json.
