# Supplemental evidence — map detail, size and offline verification

Current counts are generated in [FEATURE_LEDGER.md](FEATURE_LEDGER.md). Open work: [TASK_LEDGER.md](TASK_LEDGER.md).

## Why the linear calculation is valid but not predictive

The bundled Natural Earth overview is **2,957,579 bytes (2.82 MiB)** for about **1,053,853 km** of generalized graph linework, including flagged inferred connections. Its length is **about 12.7% of the 8.30M km public-road reference** for the US, Canada and Mexico. It does not cover 12.7% of physical streets by count. At the **same** bytes/km, scaling to the full reference gives **22.21 MiB** (about **23.3 decimal MB**), and scaling to 99% gives about **21.99 MiB**. The earlier absolute impossibility claim is withdrawn; no measured full-detail continental payload or theoretical size bound is available.

| Measured representation | Size/cost | What the bytes represent |
|---|---:|---|
| Natural Earth bundled overview | **2.81 B/km** | ~0.72 stored vertices/km on average. Long generalized road lines, undirected topology, approximate connections, source classes and road names. |
| PRZ2 Census state files | **7.26 B/km** | 52 compressed primary/secondary state/DC/PR graphs; 20 m source simplification in PRS1. No verified access, legal turns, one-way lanes or closures. |
| Six TGR2 county samples | **62.60–104.64 B/km** | Actual decoded line kilometres, not distinct physical roads. Cook County has ~35 vertices/km. Includes display geometry, street names and spatial indexes, not turn restrictions or address points. |
| Full-detail turn-by-turn network | **Unmeasured** | Short street segments, junctions, directional access, separate carriageways, maneuvers and restriction records cannot be inferred reliably from an outline graph. |

Use one small overview for trip planning, page detailed regional graphs only for selected trips, and keep map binaries outside the JS bundle. This separates **install size**, **saved map bytes**, and **working memory** instead of claiming the whole corpus was stored at overview fidelity. The detailed corpus still needs externally built partitions. For samples and exact pack lengths see `test-results/route-quality.json` and `docs/prisec-compression-receipt.json`.

## Current coverage and use

- **267** bounded road excerpts (**233 US, 22 CA, 12 MX**) and **39,746** PostgreSQL way rows / **65,013** address nodes. The length proxy is **0.072685%** of the NA reference. The tagged-node proxy is **0.0297542%** of the mixed NA delivery point/dwelling reference. Neither is a completeness estimate.
- **808/3,233 Census county equivalents** in this catalog, counting Puerto Rico where applicable; **7,335,221** line features, display/search only. **47/181** bounded main-street sectors are hosted, not full-city road graphs.
- **52 state/DC/PR planning previews** now total **10.70 MiB** rather than **15.09 MiB**. One reversible integer codec, same raw DEFLATE inflater; no source geometry, road classes, or names changed by the repack. Original simplification is not reversed. Cached PRS1 routes remain available by digest.
- **Local-only:** two joined OSM map demos cross real state lines (Texarkana, Bristol). **International:** Nogales is a topology preview, not a legal border itinerary. **Continental:** the dual exclusion audit reaches **78/96** representative jurisdictions allowing federal roads; the 5,797 km Toronto → Mexico City example includes **6 inferred links** and cannot demonstrate turn-exact access. No continent-wide local-only route or exhaustive state/provincial inventory was demonstrated.
- **Persistence:** 13 distinct files SHA-256 checked after a completely disconnected Chromium restart, including two state files. Texarkana was recomputed from the saved road parts; removing a separate receipt kept its shared parts usable. Chromium tests do not certify watchOS storage retention.
