# Design and modelling evidence — current continuation

Reviewed 2026-12-14. These are scope-limited sources, not proof of current road conditions.

## Street-name signs

- MUTCD 11th-edition material, Section 2D.45: https://up.codes/s/street-name-signs-d3-1-and-d3-1a
- FHWA edition index: https://mutcd.fhwa.dot.gov/kno_11th_Edition.htm (index search result reviewed; direct fetch unavailable in this sandbox).
- The standard describes green/white street-name signs, with blue/brown/white alternatives and matching legend contrast. It says signs should be mounted parallel to the streets they name.
- Golden reference/image searches found the documented Golden Welcome Arch and downtown photographs, **not dated evidence of each street-name blade**: https://www.historycolorado.org/location/golden-welcome-arch and https://www.visitgolden.com/things-to-do/attractions/historic-golden-neighborhoods/
- Therefore the renderer uses a conventional green/white label fallback, does not claim that the label anchor is a physical sign, and has **zero verified city/street-specific overrides**. `streetSignStyle.ts` requires bounded street/date/source evidence for an override; expired/future evidence falls back.

## Vehicle maximum

Porsche Colorado Springs' 2020 Carrera (992) specification page states 182 mph for the Carrera Coupé and 180 mph for the Cabriolet:
https://coloradosprings.porsche.com/en/clp/2020/porsche-911-carrera-colorado-springs-co

The 182 mph value is a **2020 Coupé reference**, not a blanket claim for every year/trim under the generic 992 sprite. Other vehicles have no fabricated maximum. User configuration is explicitly user-entered. `Max` is simulation only, not a recommendation to drive at that speed.

## Corner model

The code estimates curvature with a three-point circumradius from the route line. Idealized lateral acceleration is `a = v²/R`, so `v = sqrt(target_g × 9.80665 × R)`. The app display target is a user comfort input in **0.08–0.18g** (default **0.15g**), optionally reduced to **20% of one explicitly confirmed exact-trim published dry skidpad test**. The 20% factor is an app policy, not a published safety threshold. The 550 m radius cutoff only suppresses gentle-sweep/noise readouts; at 65 mph, R550 m is about 0.16g. Missing lane survey, banking, tire/weather, visibility and braking inputs prevent any highest-safe-speed claim.

Published skidpad records are stored in `src/reference/engine/skidpadEvidence.ts` with exact year, trim, tires, 300-ft skidpad result, publication date and source URL, reviewed 2026-12-14: 2020 Porsche 911 Carrera PDK 1.08g, 2023 Civic Type R 1.02g, 2024 F-150 Raptor R 0.69g, 2025 Camry XSE AWD 0.84g, 2026 Camry Nightshade FWD 0.87g, 2026 MX-5 Miata Club 0.93g (all Car and Driver instrumented tests). FHWA notes that highway curve side-friction design values are comfort-based and far below impending-skid friction supply, so a skidpad g is not a road-speed limit.

## Terrain and structures

No actual road deck can be proven from a valley-shaped bare-earth DEM. The automatic bridge-profile heuristic is no longer applied to ordinary road rendering. Roads follow the same mesh triangle surface as satellite imagery. CPU/GPU foreground attenuation is fixed at 1, eliminating that specific camera-relative deformation mechanism without altering stored DEM values.

Overpass and toll-station meshes are explicitly user-placed, low-poly **illustrations**. Their generic dimensions do not constitute a mapped structure, surveyed clearance or toll-operating-state record.

## Data and storage

- Geofabrik OSM extracts: https://download.geofabrik.de/ — source MD5 checked; WNG/WNA/WNP outputs SHA-256 indexed; OSM ODbL attribution retained.
- US Census TIGER/Line: https://www2.census.gov/geo/tiger/ — county source vintage retained; TIGER linework is not a legal-turn graph or street-address-point inventory.
- `.bin` and `.deflate` are containers, not persistence mechanisms. Persistence comes from Cache Storage/IndexedDB, verified writes/readback and receipts. Browser persistence requests are best effort; watchOS eviction and clearing website data can remove files.
- Build-time Zopfli saved 27,980 B on the three installed TIGER chunks while preserving exact inflated bytes and the existing client decoder. Receipt: `docs/recompress-receipt.json`.
