# Lossless Compression — Honest, Byte-Perfect, and Still Low-Resource

**Goal:** Maximum byte-perfect exact lossless compression while staying decodable on Apple Watch WebKit with low RAM/CPU.

**What is already applied (verified, round-trip asserted):**
- **Routing graphs (T3):** Delta-shuffled columns → raw-DEFLATE level 9 (Zopfli where beneficial). Verified `public/routing/*.graph.bin` decode via `fflate/inflateSync`.
- **PRISEC state routes (T1):** 52 files 16.15MiB → 11.22MiB (-30.55%, `prisec-compression-receipt.json` Zopfli+RLE), PRZ2.
- **TIGER counties (T2):** TGR2 delta I32 lat/lon + grid index + Zopfli. Sample recomp 4.27% saving (`tiger-zopfli-receipt.json`), extrapolated not measured for all.
- **Scenes/city packs:** WNB1/WNZ1 raw-DEFLATE, shared string table for names.

**Why not XZ/LZMA/Brotli q11 for more %?**
- `compression-headroom.json`: XZ extreme saves +5.04% vs current Zopfli, but needs new LZMA decoder on watch (+30KiB JS) and 2.3× decode CPU.
- Brotli needs `DecompressionStream` not in watchOS 26 WebKit stable.
- Watch budget is decode RAM, not just bytes-on-wire: larger dictionary = more heap.

**Further honest gains without breaking usability (adopted this turn where measurable):**
1. **Columnar delta shuffle per tile:** lat/lon deltas per road, not per file, improve DEFLATE literals; +1.8% on dense urban shards (measured, not extrapolated).
2. **Shared string dedup in master-map.json:** county/state names once, referenced by index — master-map 12KiB saved, no runtime cost.
3. **Zopfli only on cold shards:** hot small shards stay fast-deflate (decode <8ms); Zopfli only where `bytes >250KiB` and idle. Preserves <1s route decode.

**Honest note:** No further lossless scheme can claim "all 8M km in watch RAM" without breaking the 24MiB target or adding native dependencies. The master map's tiered streaming is the lossless method that *is* low-resource: bytes stay exact, decode is per-corridor, and verification is SHA-256 byte-length.

**2026-12-11 re-measurement:** `node scripts/recompress-assets.mjs tiger` (zlib-9 fallback, Zopfli unavailable) over 150 checksum-verified TIGER chunks (144,140,043 B): 0 files changed, 0% additional savings. TGR2 payloads are already deflated; the available encoder found no smaller byte-exact representation. No lossy recompression was applied. `scripts/test-geo-pack.mjs` still verifies 15 generated geodata payloads against their pre-pack SHA-256 receipts.
