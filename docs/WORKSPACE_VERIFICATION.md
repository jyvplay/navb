# Historical reference workspace verification

> Imported as historical context. See [FEATURE_LEDGER.md](FEATURE_LEDGER.md), [TASK_LEDGER.md](TASK_LEDGER.md) and current `test-results/` receipts for this workspace.

**Date:** 2026-12-11
**Workspace:** /app

## Commands run (targeted, all passed unless noted)

- `node --import tsx scripts/verify-horizon-stability.ts` — PASS (447 m/s, no pre-confirmation swaps, one 2 s promotion, forewarning arrow, max 0.05 px / 50 ms)
- `node --import tsx scripts/test-terrain-eye-motion.ts` — PASS (explicit-only snaps; still <0.2 m/100 ms; Mach ≤24 m/s)
- `node --import tsx scripts/test-glide-evidence.ts` — PASS (3 s GPS+IMU confirmation, exact deltas/time, bad-fix/simulation/gravity rejection)
- `node --import tsx scripts/test-bin-persistence.ts` — PASS (real saveMap SHA-256 readback + receipt survive modeled shell rotation; synthetic fixture)
- `node --import tsx scripts/test-lab-nav-hud.ts` — PASS 8/8 (corner, inside-line, Eco honesty, radar, HUD mount, snap, horizon, Ackermann)
- `node --import tsx scripts/test-highspeed-render.ts` — PASS (fixed-point relief step 0.006 m/frame at 447 m/s on real Bluefield DEM; shader mirror; radar; labels)
- `node --import tsx scripts/test-geo-pack.mjs` — PASS 15/15 (decoded bytes hash-identical to pre-pack receipts)
- `node --import tsx scripts/test-tiger-chunks.mjs` — PASS (10 hosted counties verified, 0 failures; 542,395 features)
- `node scripts/recompress-assets.mjs tiger` — 0 files changed, 0% saved (zlib-9 fallback; Zopfli unavailable; no lossy step)
- `node scripts/restore-terrain-seeds.mjs` — 44/44 DEM tiles verified (4.7 MB)
- `node scripts/geofabrik/pipeline.mjs` (7 states) + `node --import tsx scripts/seed-local-roads.ts` — 7/7 installed + seeded (436,201 ways; 1,077,644 address nodes)
- `node scripts/tiger/build-metros.mjs` (10 counties) — 10/10 built, 0 failures
- `node scripts/reconcile-assets.mjs` + `node --import tsx scripts/tiger/audit-us-street-network.ts` + `node scripts/ledger-snapshot.mjs` + `node scripts/build-master-map.mjs` — catalogs regenerated from verified files
- NA policy probe (Seattle→Miami no-freeway/no-interstate, Denver→KC no-interstate-no-state, Toronto→Montreal, Mexico City→Guadalajara) — all route, every step named, HIGHWAY level

## Known failing / stale checks (honest)

- `scripts/audit-continental-connectivity.ts` — route geometry passes (Seattle→Miami 5,362 km, 91 steps, every step named, monotonic) but the script asserts `isGuidableRoute===true` for generalized NA routes. Current safety policy deliberately disables live guidance from generalized geometry, so this assertion fails by design. Not changed this turn.
- `scripts/test-geofabrik-routing.mjs` — requires `public/routing/colorado.graph.deflate`, which is not hosted in this workspace (catalog-only). Fails with ENOENT. Not a code regression.
- `scripts/test-installed-data.ts` — requires neighborhood `.bin` files under `public/routing/`; shards are served from `data/neighborhoods/` containers instead. Fails with ENOENT. Not a code regression.
- `scripts/test-rendering-integrity.ts` — several subtests require missing `public/packs` / `public/scenes` bins and stale memory-budget assertions. Pre-existing; not re-run as a gate this turn.

## Not validated (honest)

- No physical Apple Watch / watchOS 26 device test (fullscreen, GPS, AOD, memory, battery, offline relaunch).
- No GPU frame capture on a real display; waviness evidence is the CPU relief model + shader-source mirror.
- No end-to-end route accuracy audit against ground truth.
- City bins, PRISEC, packs/scenes, Golden aerial JPEGs remain catalog-only (0 present).

## Changes made this turn

- `src/reference/engine/ground3d.ts` — parse label-embedded elevations in landmark builder.
- `src/reference/engine/horizonPeak.ts` — DEM elevation fallback for named summits, same-name dedupe, max-elevation merge, stable ranks + forewarning arrow.
- `src/reference/engine/terrainPreferences.ts` — bounded camera-datum slew (prior turn, re-verified).
- `src/reference/components/LabNavHud.tsx` + `StatsAndLabSheet.tsx` — Eco-Glide corner-style expanded view, dual-unit accumulated glide distance/time, IMU vs confirmed iconography (prior turn, re-verified).
- `scripts/seed-local-roads.ts` — fixed `requirePool` import and address primary-key return (prior turn).
- Data: 7 Geofabrik state graphs + address packs, 10 TIGER county chunks, 44 DEM tiles; regenerated `public/hosted-assets.json`, `public/coverage.json`, `public/master-map.json`, `public/tiger/national-audit.json`, `docs/FEATURE_LEDGER.md`.
