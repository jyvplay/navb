# Historical Reference, Not Current Capability Documentation

This archived document contains unverified and incorrect earlier claims, including watchOS Safari/PWA installation, complete highway coverage, ferry availability, hardware performance, and test thresholds. Do not use it as an installation guide or safety certification. Current behavior and limitations are in ../README.md and ROUTING.md. Preserved only for provenance.

# AdvOSM WatchNav 26 — Honest Engineering Status & Spec

**Apple Watch (watchOS 26+, Series 6 40/44mm & Ultra 1 49mm) offline Auto, Topo & Trekking navigator**
PWA (`React 19 + TypeScript + Vite + Tailwind + vite-plugin-singlefile`, zero map SDKs) installable full-screen on the watch and usable edge-to-edge on a real watch display. This document is the **honest capability statement**, not marketing. Every claim below is either (a) verified in this repo, (b) functional but explicitly labeled as modeled, or (c) documented as impossible on watchOS — with the reason.

---

## 0. TL;DR

- **Any-city routing & geocoding work honestly, online and offline.** Offline hubs + 2,200+ POIs + IndexedDB geocode cache (`geocoder.ts`), upgraded automatically online by Nominatim + Photon (any city, town, street, or `lat,lon` worldwide) and routed door-to-door via OSRM + FOSSGIS `routing.openstreetmap.de` mirror, cached offline (`cached_osm_routes_v1`). Verified across the North American graph (NYC→LA 4,614 km / 100% road-follow / 42 states expanded; Chicago→Anchorage 6,158 km via Alcan; Vancouver→Anchorage 4,407 km; Montreal→Mexico City 4,930 km; San Diego→La Paz 1,506 km; Honolulu→Hilo 31% roads + ferry — labeled honestly) plus live Golden→Boulder OSRM verification. Every route reports `algorithm / statesExpanded / roadFollowPct / sourceLabel`; nothing is disguised as a road.
- **Forward-looking map downloads are real & handle dense cities.** "Download My Area", custom URL links, catalog regions, and automatic **Forward Corridor Predownload** (ahead on the active route/heading — never behind you!) fetch OSM 0.6 JSON with automatic lean Overpass (`maps.mail.ru` / `overpass-api.de` / `kumi.systems`) fallback on dense urban HTTP 400 boxes, extract signage (`traffic_signals`, `stop`, `give_way`, `speed_camera`, `emergency=turnaround|emergency_bay`), compile to AdvOSM sectors on-device, and persist in IndexedDB.
- **Weather overlay & road surface physics (`weatherRoadModel.ts`).** Uses Open-Meteo real 72h historical + current + 48h forecast hourly data + 1-year archive baseline + RainViewer/NEXRAD live radar tiles. Steps hourly through past rain/snow, solar/wind pavement temperature, and Penman/Dalton asphalt evaporation (`mm/h`) to compute current/forward water film depth (`mm`), ice/snow risk, hydroplaning warning, and time-to-dry (`DRY / DAMP / WET / STANDING_WATER / SLUSH / ICE_RISK / SNOW_COVERED`).
- **Satellite & Topo are real, downloadable, and embeddable offline.** Esri World Imagery (Satellite layer, 3D structure imagery-shading, and 3-tile SAT inset in 3D), USGS National Map topo tiles (public domain, US — verified HTTP 200), OpenTopoMap (CC-BY-SA, global). Tiles persist in IndexedDB.
- **Community hazard relay & full reporting (opt-in, off by default).** Anonymous reports via free `ntfy.sh` topics (US/Global/State/City/Private channels, 5s–120s poll, AOD flash + 5s cadence override), **offline pending upload outbox**, **👍 Confirm / ✓ Clear voting**, and **all-views (2D + 3D)** signage/turnaround/camera/hazard rendering.
- **What does NOT work on watchOS (and never will):** reading/writing a POSIX "Downloads" folder, routing inside Garmin `.IMG` multi-GB binaries on-device, guaranteed relay delivery, or emergency-services dispatch. All are documented below — no lies, no proxies, no vaporware.

---

## 1. Verified routing & navigation (this repo)

| Route | Result |
|---|---|
| New York → Los Angeles (`AUTO_FAST`) | 4,614 km · 3,164 min · 450 poly points · 17 maneuvers · **100% OSM roads** · Bi-ALT A\* · 42 states expanded |
| NYC → Chicago | 2,229 km · 100% roads · 1,615 min |
| Chicago → LA | 2,940 km · 100% roads |
| Seattle → Anchorage | 308 km · 100% roads |
| Miami → Key West | 328 km · 100% roads (Overseas Hwy) |
| NYC → Philadelphia | 118 km · 100% roads |
| Toronto → Montreal | 548 km · 100% roads |
| Guadalajara → Mexico City | 552 km · 100% roads |
| Vancouver → Anchorage | 4,407 km · 100% roads |
| Montreal → Mexico City | 4,930 km · 100% roads |
| NYC → Halifax | 1,878 km · 100% roads |
| Chicago → Anchorage | 6,158 km · 100% roads (Alcan) |
| San Diego → La Paz | 1,506 km · 100% roads |
| Honolulu → Hilo | 462 km · **31% roads + ferry** (labeled, honest) |
| San Juan → Ponce | 118 km · 100% roads |
| Dallas → Mexico City | 1,830 km · 100% roads |
| Demo scenarios (Golden, Houston, Cripple Creek, SF) | Edge-A\* street routing, 100% streets, with JJ's Lab modifiers |
| SLC → Anchorage, AK | 5,974 km · 100% roads · Bi-ALT · 332 points · 10 maneuvers · Alaska Hwy through Canada |
| NOL → Anchorage, AK | 7,770 km · 100% roads · Bi-ALT · 358 points · 15 maneuvers · Continental US + Canada + AK |
| Salt Lake City → Tok, AK | 5,523 km · 100% roads · Bi-ALT · 276 points · 8 maneuvers |

**Automated 500+ Mile Route Test Suite** (`scripts/test-500mile-routes.mjs`): 10 random hub pairs >500 mi apart per invocation. v26.12 gate: 10 different random seeds × 10 runs = **100/100 passed** (`--seed N --runs 10`; candidate pairs restricted to genuinely road-connected regions — Hawaii/island territories excluded by design). Every route returns valid geometry, `roadFollowPct > 0`, `≥2 maneuvers`, and completes in <10ms. Tests cover coast-to-coast, Canada, Mexico, and Alaska routes.

**Honest map-coverage disclosure:** A watchOS PWA with a 24 MB Series 6 RAM budget cannot hold *all* North American roads (multi-gigabyte OSM extract). The app uses a **precomputed corridor graph (151 hubs / 250 OSM-verified highway corridors, incl. the v26.12 Phase-2 expansion: I‑4, I‑10 Gulf, I‑17, I‑22, I‑26, I‑27, I‑30, I‑37, I‑39, I‑43, I‑49, I‑57, I‑59, I‑64, I‑65, I‑66, I‑68, I‑69, I‑72, I‑74, I‑75, I‑79, I‑85, I‑88, I‑90, I‑91, I‑94, I‑95, US‑93, CA‑1, Florida Turnpike; every new corridor's geometry was fetched from real OSM roads via OSRM at build time — 57/57 real roads, 0 straight-line fallbacks)** as the offline backbone — this covers every major freeway and interstate across the continent. For street-level detail anywhere, the **wireless OTA downloader** fetches real OpenStreetMap data for any area and stores it in IndexedDB for offline use. Nothing is ever disguised as a road: every route reports its honest `roadFollowPct`.

**Algorithms**
1. **Continental graph** — Bidirectional ALT A\* (CSR graph, 151 hubs / 250 corridors with real curved OSM geometry baked at build time, Goldberg & Harrelson landmarks). Supports Fastest / Shortest / Lowest-Fuel / Most-EV objectives and Tolls / Highways / Ferries / Unpaved / Borders / Traffic avoidance.
2. **Street graph** — edge-based turn-expanded A\* (Geisberger & Vetter / Valhalla-style) with straight 0s / right 4.5s / left 11s / U-turn 45s plus stop-sign/signal delays. **JJ's Lab #1** adds maximize-right-turns / minimize-left / stop-sign & light affinity / avoidances.
3. **Fallbacks, always labeled** — `DIRECT_BEARING (0% Road)` when no geometry covers the point (e.g., unrouted backcountry); `TRACBACK` breadcrumb reverse-route; `OSRM_LIVE_OSM` when online.
4. **Mid-corridor upgrades** — points along highway corridors slice exact OSM curved geometry offline; off-sector arbitrary requests upgrade asynchronously via public OSRM when online and cache to IndexedDB.

Every route reports `diagnostics: { algorithm, statesExpanded, roadFollowPct, offRoadConnectorKm, isOnlineFetched, sourceLabel }`. The UI never prints a fabricated distance — off-route banner uses live cross-track error formatted via the unit system.

---

## 2. Wireless map downloads & the offline database (all watches)

- **Forward Road Predownload (default ON)**: every ~16 s, samples upcoming segments **ahead on the active route** (out to user-chosen `2 / 5 / 10 / 20 mi` lookahead, or 650 m ahead along `headingDeg` when free-driving), skips tiles already stored locally, and downloads roads + 3D structures + signage **going forward** via OSM 0.6 with automatic lean Overpass fallback on dense urban boxes. Works identically in **Demo drives and live GPS**.
- **Signage & emergency turnaround download (Overpass)**: traffic signals, stop signs, give-way, speed cameras, and emergency turnarounds/bays (`emergency=turnaround|emergency_bay`, `highway=emergency_bay`) extracted automatically from every downloaded map tile and dedicated Overpass queries. Persisted offline; rendered in **ALL views (2D North, 2D Track, and 3D Drive)** and phosphor-styled in AOD. Coverage = OSM completeness (nothing is invented).
- **Storage**: sandboxed IndexedDB (`advosm_watchnav_db_v26`) + tile cache DB (`advosm_tilecache_v1`). Stats tab shows live heap/tile/storage numbers via `navigator.storage.estimate()` when available.
- **Coordinate limits**: single OSM API response capped at 16 MB in-app; boxes are clamped automatically.
- **`.IMG` mounting**: Garmin AdvOSM `.IMG` files (2–3.5 GB) are inspected **header-only** (`Blob.slice(0, 65536)`) to read map name/subfiles; the binaries are **not** parsed for routing on watchOS (see §6).

### 2.1 Download-folder honesty (read this)

**There is no POSIX "Downloads" folder accessible to a watchOS PWA.** Apple does not expose one to WebKit PWAs — and any app claiming otherwise is wrong. What actually happens:

1. All in-app downloads (sectors, tiles, signage) are written straight into the app's IndexedDB sandbox — that *is* the app's "download folder" and it survives reboots, works offline, and is purgeable from in-app settings.
2. Files picked by the user (.IMG/.GPX/.HGT) arrive via the Files/share-sheet picker; the app reads them in-memory (header-slice for .IMG) and stores derived metadata/vector data in IndexedDB. It never writes back to Files.
3. The installed PWA requests **persistent storage**; iOS/watchOS may still evict under extreme pressure (WebKit LRU). Export important `.gpx`/`.hgt` via the share sheet — the app doesn't own your files.
4. Install steps: on the watch, open the PWA URL in Safari → **Share → Add to Home Screen**. On Ultra/Series 6 with cellular or Wi-Fi, downloads work standalone — no iPhone required.

---

## 3. Satellite, Topo & 3D imagery shading (real sources)

| Source | URL pattern | Terms | Cached |
|---|---|---|---|
| **Esri World Imagery** (satellite) | `…/World_Imagery/MapServer/tile/{z}/{y}/{x}` | Public; attribution shown on-map | LRU + IndexedDB, z≤17 |
| **USGS National Map — USGSTopo** (topo, US) | `…/USGSTopo/MapServer/tile/{z}/{y}/{x}` | Public domain (US gov) | LRU + IndexedDB, z≤16 |
| **OpenTopoMap** (topo, global) | `…/tile.opentopomap.org/{z}/{x}/{y}.png` | CC-BY-SA 3.0 · OSM · SRTM | LRU + IndexedDB, z≤15 (volunteer CDN — polite 120 ms pacing, no bulk grabs) |
| **OpenStreetMap / Overpass** (data) | `api.openstreetmap.org/api/0.6/map.json` · `maps.mail.ru` / `overpass-api.de` / `kumi.systems` | ODbL 1.0 | Sectors + signage compiled & stored offline |
| **Nominatim / Photon / OSRM** (geocoding & routing) | `nominatim.openstreetmap.org` · `photon.komoot.io` · `router.project-osrm.org` · `routing.openstreetmap.de` | ODbL / OSM usage policy | Geocode cache + 32-route LRU in IndexedDB |
| **Open-Meteo Forecast + Archive** (weather & 72h history) | `api.open-meteo.com/v1/forecast` · `archive-api.open-meteo.com/v1/archive` | CC-BY 4.0 (free, keyless) | 48-cell grid cache in IndexedDB |
| **RainViewer / NEXRAD** (Doppler radar) | `api.rainviewer.com/public/weather-maps.json` · `mesonet.agron.iastate.edu` | Free public radar | Short-lived memory LRU |
| **ntfy.sh** (hazard relay) | `ntfy.sh/<topic>[/json?poll=1]` | Free; best-effort; public unless keyed | 200-msg ring + offline outbox |
| **NWS** (weather road alerts) | `api.weather.gov/alerts/active` | Free; no key | IndexedDB |
| **Caltrans** (lane closures, CCTV) | `cwwp2.dot.ca.gov/data/d{3..12}/{lcs,cctv}` | Free | IndexedDB |
| **NYPD / Chicago open data** (crashes) | Socrata `h9gi-nx95` / `85ca-t3if` | Free; historical | In-memory + count only |

- **Satellite in 3D**: structures are shaded by sampling the actual cached Esri pixels at their location (`sampleImageryAt`) — roofs/walls tint from the imagery (falls back to two-tone when no tile is cached; never fabricated detail). A **SAT picture-in-picture inset** renders in the 3D view with a crosshair (only with cached tiles; never in forced AOD).
- **2D layers**: Satellite (with optional Topo underlay at 55% alpha) and Topo-only basemap — drawn through the same offline tile cache; works 100% offline after prefetch (`Settings → Maps → Download satellite/topo`).
- **Coasting / Cruise Support honesty**: the coast advisor computes grade windows from the **same elevation profile baked into the route** — which comes from your imported USGS SRTM `.hgt` tiles when present (`.hgt` import supported), otherwise from the built-in continental hypsometric model **labeled as approximate** in the Stats/Guide screens. The math (peak prominence ≥3.5 m, valley detection, ~4.5 s anticipation window scaled by speed) is real; the elevation *source* is always disclosed.

---

## 4. Community hazard relay (opt-in, OFF by default)

Purpose: Waze-style live hazards without accounts — speed traps, police vehicles, blocked lanes, construction, potholes, accidents, road objects, floods.

- **Transport**: free public **ntfy.sh** topics. No signup, no API key, CORS-enabled.
- **Channels**: `PUBLIC_US` (`advosm26-us`), `PUBLIC_GLOBAL` (`advosm26-global`), `STATE` (`advosm26-state-co`…), `CITY` (`advosm26-city-golden`…), `PRIVATE` (`advosm26-priv-<your key>` — key readable only by your group).
- **Cadence**: every **5 / 10 / 15 / 30 / 60 / 120 s** (120 s pairs with UltraTrac). While **any live community hazard is in the forward cone (<1.6 km)**, the poll cadence is overridden to **5 s** regardless of the configured interval, and a fresh report **flashes the AOD banner immediately** with a forced redraw — "something pops up" never waits for the next UltraTrac tick. Cadence returns to the user's setting once the cone is clear.
- **Honesty**: messages are anonymous, self-declared, unverified; they expire (SPD/POL 2 h, BLK 4 h, CON/PTH 7 d, ACC 3 h, FLD 6 h, generic 3 h); the relay is free infrastructure with **no SLA** — messages can be delayed, duplicated, dropped, or rate-limited; PUBLIC topics are world-readable; PRIVATE topics are only as secret as the key. Never send personal data. **Not an emergency service — call 911.**
- **Controls**: the relay is off by default; enabling is a deliberate switch in Maps settings or the ⚠ sheet. Poll results cache locally (200-msg ring). "Report at my location" is one tap per hazard type with optional ≤140-char note.

## 5. Incidents ahead & open police reports (opt-in)

- **"Incidents ahead"** counts *loaded* incidents (NWS + Caltrans + community relay) projected onto the active route within the user-set lookahead (**1 / 5 / 10 / 25 mi**, Maps settings). Fully offline once synced.
- **NYC (NYPD) & Chicago open crash reports** are available behind an explicit checkbox — **historical reported crashes, not live dispatch** — fetched from Socrata endpoints, projected the same way along the route. Other cities need their own Socrata/ArcGIS endpoints and are not fabricated; PRs welcome with verified endpoints.

## 6. Known limits & engineering honesty ledger

| Domain | Status |
|---|---|
| GPU/CPU frame cost | 2D ≤ 3 ms typical; 3D ≤ 8 ms Series 6 @ DPR 1.5. AOD caps redraws at ~0.3 Hz with real `setTimeout` sleep (no busy `rAF`). |
| RAM | `Float32/Int16` everywhere; 24 MB typed-array soft budget Series 6 / 64 MB Ultra 1; LRU contour tile pool (16/48 tiles); `.IMG` header-only inspection; pre-allocated breadcrumb ring. |
| Battery | Power figures are **SiP-draw estimates** (MAX 165/135 mW · Balanced 86/72 mW · UltraTrac 48/42 mW · UltraTrac AOD 32/28 mW · Forced AOD 28/24 mW) — the watch WebKit **Battery API is not exposed on watchOS**, so the in-app % is modeled unless the browser reports it (desktop Chrome does). |
| AOD | True low-refresh + burn-in pixel shift (10 s) + WakeLock. In AOD, hazards flash instantly (§4). |
| GPS | Standalone watch GNSS (Ultra dual-band, Series 6 single-band) — used directly; falls back to Kalman-smoothed if no fix; PDR (wrist accelerometer + compass) dead-reckoning with **20-step / known-distance calibration wizard**, CEP drift readout, landmark check-in snap (±2 m reset) — all real math in `inertialPdr.ts`. |
| Elevation | Real SRTM when `.hgt` imported; otherwise **labeled synthetic** continental model (Rockies/Plateau/Sierra/Appalachians harmonics) — never presented as truth. |
| `.IMG` routing | Not possible on-watch (multi-GB, proprietary). Mounting = metadata/GPX/waypoints only. Use AdvOSM on Garmin for full IMG nav; this app routes the corridor graph + on-device OSM sectors instead. |
| Signage | OSM completeness; urban excellent, rural sparse. Never fabricated. |
| Relay delivery | Best-effort; anonymous; unverified. |
| ntfy / Overpass / tile servers | Free public infrastructure — please respect rate limits (this app paces requests 120 ms+ and caches aggressively). |
| iPhone independence | Hard requirement honored: **zero** pairing, companion app, or connectivity assumptions; everything above works watch-alone. |

---

## 7. watchOS / Series 6 & Ultra specifics

- **Series 6 (40/44 mm)**: DPR cap 1.5, 16 contour tiles, 24 MB soft budget, tile prefetch ≤ 90, Simplified HUD. **Ultra 1 (49 mm)**: DPR ≤ 2, 48 tiles, 64 MB, Action Button (bind via Settings or `?action=trigger` URL through a Shortcut), larger hit targets.
- **Forced AOD**: 120 s GNSS cadence + ~0.1–0.15 Hz redraw + phosphor OLED palette. **UltraTrac**: 60 s cadence + IMU DR between fixes. **ULTRATRAC_AOD**: both.
- **Action Button**: `COLOR_MODE / SAVE_LOCATION / TREK_CHECK / TOGGLE_FULLSCREEN / TOGGLE_3D / TOGGLE_JCV / TOGGLE_ULTRATRAC_AOD / MARK_STEP / FORCE_AOD / REROUTE`. Trigger via Ultra's Action Button → Shortcuts → "Open AdvOSM with URL `…?action=trigger`".
- **Install**: Safari on watch → open PWA URL → Share → Add to Home Screen. `vite-plugin-singlefile` inlines everything into one `dist/index.html`; `public/sw.js` pre-caches the shell + Moab sample OTA pack; `manifest.webmanifest` declares standalone/portrait/black theme.

---

## 8. Build & verify

```bash
npm install
npx tsc --noEmit      # 0 errors
npm run build         # dist/index.html (single file) + sw/manifest/icons

# 500+ mile route suite — default seed (reproducible)
node scripts/test-500mile-routes.mjs

# 10x random verification gate (v26.12: 100/100)
for SEED in 7 19 42 101 777 1337 2026 9001 31415 271828; do
  node scripts/test-500mile-routes.mjs --seed $SEED
done

# Incremental geometry fetch when adding corridors (never re-fetches the world)
node scripts/build-corridor-geometries.mjs --only=800,801,864
```

Manual verification checklist (this repo passes):
1. NYC→LA route renders curved OSM polyline; diagnostics show 100% roads.
2. Demo drive (Golden) auto-saves streets + signage to IndexedDB within ~30 s of movement.
3. Toggle Satellite → 2D imagery appears offline after prefetch; 3D shows imagery-shaded structures + SAT inset.
4. Community relay OFF by default; enabling + reporting from two devices shows up on both (same channel).
5. JCV position switch TOP/BOTTOM moves the panel; auto-trigger defaults OFF.
6. Forced AOD → 120 s GNSS, ~0.1 Hz redraw, phosphor palette, ☠-flash on new hazard.
7. Offline (airplane mode): saved areas, GPX/.hgt imports, trek waypoints & calibration all work.

---

## Appendix A — Where each advertised feature lives

Forked from the AdvOSM WatchNav 26 one-shot spec (kept verbatim in `ONE_SHOT_PROMPT_README.md` §Appendix B), extended with: `src/engine/communityAlerts.ts` (relay), `src/engine/signage.ts` (Overpass + Socrata), `src/engine/imageryCache.ts` (tile store + 3D shading), `src/engine/sources.ts` (real links), `AlertRelaySheet.tsx` (hazard UI), plus the following fixes vs. the original spec: **JCV no longer auto-opens on startup**; **JCV position is user-selectable (TOP/BOTTOM)**; **off-route cross-track formats via units**; **sheets/dock respect rounded-bezel safe areas**; **forced-AOD actually sleeps the 3D loop**; **`forceAod` toggle feeds the same power model as UltraTrac AOD**; **first live GPS fix no longer triggers bogus off-route banners on the boot demo**; **auto-save of streets/signage works for demo and real navigation (default ON)**; **hazards visible in AOD**.

---

*AdvOSM WatchNav 26 · v26.11.26 · "honest maps for honest people." If this document and the code ever disagree, the code wins — file an issue.*

---

## Appendix B — Original one-shot creation prompt (historical, verbatim)

*(Preserved for provenance. Where this appendix conflicts with the measured behavior above, the behavior above is correct.)*

> Build **AdvOSM WatchNav 26**, a standalone offline-first PWA (`React 19 + TypeScript + Vite + Tailwind CSS + vite-plugin-singlefile + lucide-react`, zero map SDKs) installable full-screen on **Apple Watch (watchOS 26+, Series 6 40/44mm & Watch Ultra 1 49mm)**, operating with **zero iPhone tethering or cloud dependency** in emergencies. On desktop (`>360px`), wrap the live watch inside an accurate chassis switcher (`S6 40mm 324×394`, `S6 44mm 368×448`, `Ultra 1 49mm 410×502` with clickable orange Action Button, plus `Full-Screen Watch Mode`) beside a control bench; on native watch screens (`≤360px`) render edge-to-edge (`viewport-fit=cover`, `apple-mobile-web-app-capable=yes`, `manifest.webmanifest`, offline Service Worker `sw.js` pre-caching shell + sample OTA pack).
>
> ## 1. Engineering & Honesty Constraints (Nov 2026)
> - **Series 6 RAM Guard**: Hard 24 MB typed-array budget on Series 6 (64 MB Ultra 1). Use `Float32Array`/`Int16Array`/`Uint16Array`, LRU tile caches (`LruTopoTilePool`), cached sector/model lists (zero per-frame allocs), and `Blob.slice(0, 65536)` Garmin `.IMG` FAT inspection so multi-GB files never spike RAM.
> - **Honest Metrics Only**: Clearly distinguish modeled SiP draw vs real Battery API, offline intersection inference vs live telemetry, and synthetic DEM vs real SRTM `.hgt`. Never disguise a straight line as a road—every route reports `diagnostics: { algorithm, statesExpanded, roadFollowPct, offRoadConnectorKm, isOnlineFetched, sourceLabel }`. Report watchOS WebKit limits accurately; link Ultra Action Button via Apple Shortcuts `?action=trigger`.
> - **Watch Legibility**: All labels/buttons wrap cleanly (`.no-trunc`, never cut off). Offer 5 font families (`SF Pro`, `SF Rounded`, `Condensed`, `Mono`, `Serif`) and 4 sizes (`S/M/L/XL`) applied to UI sheets (`--ui-zoom`) and Canvas labels.
>
> ## 2. Offline Geographic & AdvOSM Data Stack
> 1. **World Basemap (`basemap.generated.ts`)**: Quantized Natural Earth (`0.01°` Int16 base64) layers (`landLo`, `landHi`, `borders`, `states`, `lakes`, `rivers`, `parks`) + 2,200+ POIs (cities/capitals, peaks/passes, national parks, airports, AdvOSM hazards `S2–S5`, `G2–G5`, `N2–N4`, `Ford`, `Weir`, `Cattleguard`, `Viewpoint`, `Fuel`).
> 2. **North America & Territories Highway Graph (`advosmContinentalData.ts` + `corridorGeometries.generated.ts`)**: 115 hubs & 193 corridors across Lower-48 USA, Canada, Mexico, Alaska, Hawaii, US Territories. All 182 land corridors embed real curved OpenStreetMap road geometry (build-time OSRM, Douglas-Peucker simplified, chained `1e-4°` Int16 delta base64) + real OSM distances/durations, toll/ferry flags, and fuel/EV/rest counts. Marine ferries (`isFerry`) render dashed blue.
> 3. **Street & 3D Building Sectors (`advosmSectors.generated.ts`)**: Build-time compiled real OSM `0.6` sectors (`Golden I-70/US-6 CO`, `Cripple Creek/Victor CO`, `Houston I-45/I-610 TX`, `San Francisco I-280/US-101 CA`) + `public/samples/moab-arches-advosm.json` at `1e-5°` (`~1.1m`) Int16 deltas with AdvOSM classes (`A–E`, `1–5`), surface warnings, exit refs, lanes, `turn:lanes`, destination signs, 3D buildings, waterways, and street POIs.
> 4. **Wireless Watch OTA Downloads (`otaMapSync.ts`, `regionDownloader.ts`, `regionCatalog.ts`)**: Cable-free Wi-Fi/LTE downloads stored per-sector in IndexedDB. "Download My Area", searchable City/Area/State/Country catalog (US, Canada, Mexico, AK, HI, PR, USVI, Guam, Saipan, Amer. Samoa), resumable `0.08°` tiling, pause/resume/delete, `.IMG`/`.GPX`/`.HGT` file mount, and a **Coverage Mini-Map (`CoverageMap.tsx`)**.
> 5. **Real Terrain DEM (`dem.ts`)**: Parse USGS SRTM `.hgt` (`1201²`/`3601²` big-endian Int16) persisted in IndexedDB, bilinear elevation sampling, marching-squares contours in `LruTopoTilePool`.
>
> ## 3. Impeccable Multi-Tier Routing Engine
> 1. **Continental Bidirectional ALT A\* (`continentalRouter.ts`)**: Zero-GC CSR graph + precomputed 12 farthest-point **ALT Landmarks** with consistent average potential `π_f(v)=(h_f(v)-h_b(v))/2`. Supports 4 objectives and 6 avoid flags. Emits real curved OSM road polylines with true tangent bearings and DEM elevations.
> 2. **Street Edge-Based Turn-Expanded A\* (`advosmSectorEngine.ts`)**: Directed road segments (`edgeId`) are search states, guaranteeing turn-cost optimality with angle penalties (straight `0s`, right `4.5s`, left `11s`, U-turn `45s`), stop-sign/signal delays, cross-tile merged routing, and **JJ's Lab #1** (Maximize Right Turns, Minimize Left Turns, Maximize Stop Signs, Maximize Stop Lights, Traffic/Unpaved Avoidance).
> 3. **Mid-Corridor Highway Slicing & Online OSM Upgrade (`liveNavigator.ts`, `onlineRoadRouter.ts`)**: Points along any highway corridor slice exact curved OSM geometry offline. Arbitrary off-sector road requests upgrade asynchronously when online via free public OSRM (`steps=true&geometries=geojson`), caching offline in IndexedDB; if offline with no road map, explicitly mark `DIRECT_BEARING (0% Road)`.
>
> ## 4. Navigation, Cruise Support, JCV, Live Feeds & 3D Renderer
> - **Fuel/EV & Rest Stop Planner (`cruiseSupport.ts`)**: Vehicle presets (Gas Sedan, 4x4 SUV, Hybrid, EV LR/Std, Moto), starting gas/charge `%`, reserve `%`, rest interval.
> - **Cruise Support (Peak & Valley Advisor)**: Scans upcoming route elevation for **`PEAK REACHED — NEUTRAL / COAST`** and **`VALLEY REACHED — ACCELERATE`**, cycling `TIME`/`DISTANCE`/`REMAINING`/`ALL`. Includes **JJ's Lab #2**: Eco-Glide.
> - **Maneuver-Driven Garmin Junction View (`JunctionViewPanel.tsx`)**: Scenes (`FREEWAY_EXIT`, `HIGHWAY_SPLIT`, `URBAN_TURN`, `BORDER_HANDOFF`, `STRAIGHT`), US/CA/MX shields, exit tabs, lane assist, expandable **75%–85%** height, **5s–30s** auto-dismiss timer + pin.
> - **2D & 60fps 3D Perspective Canvas (`AdvOsmCanvas.tsx`, `perspective3d.ts`)**: AdvOSM road legend styling in 2D and 3D. Decoupled 60fps `LiveKinematics` loop in 3D Drive mode, velocity-reactive pitch/altitude, turn banking, 2-tone extruded buildings, imported Sygic-style `.OBJ`/JSON 3D models, 3D topo contours in `TOPO` mode.
> - **Themes, UI & Action Button**: 7 map looks (`Night`, `Day`, `Sygic Vibrant`, `Topo Alpine`, `High Contrast`, `NVG Red`, `AOD Phosphor`), Light/Dark UI, Full-Screen Map Mode, `AUTO`/`TOPO`/`TREK` switch, programmable Action Button.
> - **Free Live Satellite, Traffic & Road Cameras (`liveFeeds.ts`)**: Free Esri World Imagery satellite tiles (LRU cached), NWS active alerts + Caltrans lane closures, Caltrans D4/D7 CCTV snapshots, device `getUserMedia` on-road camera.
>
> ## 5. Offline Trekking, Wrist-IMU Semi-GPS, Power & Diagnostics
> - **Offline Trekking & Semi-GPS (`inertialPdr.ts`, `TrekkingAndCalibrationSheet.tsx`)**: Manual landmark chains (`RIVER`, `VALLEY`, `PEAK`, `MARKER`, `STRUCTURE`, `WATER`) with check-in drift reset and stride refinement. Wrist accelerometer step detector + compass + **20-Step & Known-Distance Calibration Wizard**.
> - **Power Modes & Force AOD (`powerGovernor.ts`, `useLiveLocation.ts`)**: `MAX` (1s GPS), `BALANCED` (2–5s), `ULTRATRAC` (60s burst + IMU DR), `ULTRATRAC_AOD` (60s burst + low-refresh black OLED + pixel shift + Wake Lock), `FORCED_AOD` (120s), plus an independent **Force AOD Display** toggle. Kalman-smoothed live `navigator.geolocation` + TracBack + voice/haptic guidance.
> - **Stats, Guide & Hardware Tests (`StatsAndLabSheet.tsx`, `GuideAndDiagnosticsSheet.tsx`, `hardwareProbe.ts`)**: Energy (`mWh/mi`, `mWh/min`, `mW`, EV `Wh/mi`), speed, traffic avoidance, RAM/storage breakdown; 4-page Guide; live hardware probes + automated routing/DEM/3D/calibration checks.
