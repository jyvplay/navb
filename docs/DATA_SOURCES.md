# Current data sources — WatchNav Studio 26.3

**Permanent policy:** do not install or extract full binary region packs in this environment. All local coverage claims must be backed by actual geometry or rows.

- **Neighborhood routing, address nodes and mapped buildings:** © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), ODbL 1.0. Small bounded API 0.6 extracts, not statewide Geofabrik files. Each excerpt’s bounding rectangle, fetch time, source URL, source digest and payload digests are in `public/neighborhoods.json`. The corresponding compact data is in `data/neighborhoods/`; decode using the included WNG5/WNA1 and footprint decoders. Coordinates are WGS84. Retrieval dates are not street survey dates.
- **TIGER sources:** [US Census Bureau, 2024 TIGER/Line ROADS](https://www2.census.gov/geo/tiger/TIGER2024/ROADS/). County names/extent from 2024 generalized cartographic boundaries and matching TIGERweb FIPS records for small omitted counties. The authoritative 3,233 filenames were checked, not every archive decoded. Linework does not encode a safe turn-by-turn routing graph. Public domain.
- **Supplementary USA Structures footprints:** FEMA Geospatial Response Office / Oak Ridge National Laboratory, [USA Structures](https://www.arcgis.com/home/item.html?id=0ec8512ad21e4bb987d7e848d14e7e24), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Single bounded envelope, only OBJECTID and polygon geometry requested. Rendered as extrusions with estimated heights, not surveyed 3D models. Source scope primarily buildings over 450 square feet; time, omissions and overlap vary. Source rings with holes or multiple components are not drawn as solid blocks. Attribution also appears in the renderer and diagnostics.
- **Golden aerial starter:** USGS The National Map / USDA orthoimagery, `USGSImageryOnly/MapServer`. Small georeferenced display windows. A WNJ1 container holds nine original 256×256 JPEG tiles; each tile is preserved byte-for-byte. Capture date varies; this is not live satellite imagery. All source windows and digests are in `public/demo-tiles/index.json`. No repackaging of Esri World Imagery.
- **Terrain:** [Mapzen / AWS Terrarium](https://registry.opendata.aws/terrain-tiles/). Six verified individual DEM tiles in the demo area plus bounded on-demand tiles. Omitted data is not synthetic terrain. The horizon is relative to the virtual camera’s height, not sea-level altitude.
- **Inherited generalized overview and place names:** Natural Earth, GeoNames, GNIS, as documented below. Do not read the historical build inventory as current disk availability.

## Historical source notes (reference provenance only)

# Map provenance and terms

- **OpenStreetMap** data and derivatives: © OpenStreetMap contributors, [ODbL and attribution](https://www.openstreetmap.org/copyright). Regional graphs, addresses and many scenes derive from [Geofabrik](https://download.geofabrik.de/north-america.html). The source checksum, extraction records, graph version and SHA-256 are in `data/geofabrik/` and `public/routing/index.json`. City sources and dates are in `public/city/rebuild-sources.json`; detailed source URLs are in `src/reference/data/geo/roadPacks.generated.ts`. Datasets overlap and can disagree in vintage; no snapshot is a guarantee of field conditions.
- **U.S. Census TIGER/Line**, 2024 ROADS: public domain, [Census distribution](https://www.census.gov/geographies/mapping-files/time-series/geo/tiger-line-file.html), [2024 technical documentation](https://www2.census.gov/geo/pdfs/maps-data/data/tiger/tgrshp2024/TGRSHP2024_TechDoc.pdf). The three non-US files in `/tiger` are OSM extracts, not Census data. Line counts are not legal roads or exact addresses.
- **Natural Earth** public-domain generalized road and natural layers; GeoNames and USGS GNIS provide additional gazetteer/feature names. These are overview and label datasets, not exact travel geometry.
- **Terrarium DEM**: Mapzen / Tilezen via the [AWS Open Data Registry](https://registry.opendata.aws/terrain-tiles/), with [source-specific attribution](https://github.com/tilezen/joerd/blob/master/docs/attribution.md). The bundled U.S. tiles draw on U.S. Geological Survey and regional source coverage. The DEM is a bare-earth approximation, not altitude certification, water clearance or safe grade guidance.
- **Satellite**: Esri World Imagery and contributing providers, online view only here. **U.S. aerial / topo**: USGS National Map layers, subject to provider/source conditions. The app does not claim same-day imagery or a distribution license for commercial tiles. The public OpenTopoMap tile service is not bulk-persisted.
- **AdvOSM Garmin IMG**: [format and installation instructions](https://rex8475.wixsite.com/advosm). Linking to these files does not install a browser routing graph.
- **Apple platform**: [WebKit and watchOS framework limits](https://developer.apple.com/forums/thread/698287), [Safari and WebKit platform documentation](https://developer.apple.com/safari/). The fullscreen manifest is a browser request, not evidence of an Apple Watch Home Screen install surface.

Reference provenance: [`reference-drive-manifest.json`](reference-drive-manifest.json), [`REFERENCE_HISTORY.md`](REFERENCE_HISTORY.md), and [`REFERENCE_FEATURE_LEDGER.md`](REFERENCE_FEATURE_LEDGER.md) are separate from the current release ledger.

## Session 7 rebuild provenance (2026-12-04/05 UTC)

| Payload | Source | Scope | Licence |
|---|---|---|---|
| 117 excerpts (`data/neighborhoods/*.wnz`) | `api.openstreetmap.org/api/0.6/map.json?bbox=…` (Overpass fallback) | one ~1 km² bbox each; exact bounds in `public/neighborhoods.json` | © OpenStreetMap contributors, ODbL 1.0 |
| 16 city sectors (`public/city/*.bin`) | Overpass (`public/city/rebuild-sources.json` records endpoint, query, snapshot time, SHA-256) | reference metro bounds; motorway→tertiary (+residential for `_loc`) | ODbL 1.0 |
| 15 demo packs / 12 scenes | `api.openstreetmap.org/api/0.6/map.json?bbox=…` | bboxes in `scripts/build-detailed-road-packs.ts` / `build-building-scenes.ts` | ODbL 1.0 |
| 44 DEM tiles (`public/terrain`) | `s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png` | z11 demo corridors + Bluefield set | Mapzen/Tilezen attribution (see `public/terrain/index.json`) |
| `public/fonts/manrope.ttf` | `github.com/google/fonts` `ofl/manrope` | variable font | SIL OFL 1.1 |

Rebuilt payloads reflect OSM as of the retrieval time, not the reference's original bytes; content hashes in the indexes were regenerated accordingly. A retrieval date is not a survey date.

## Current workspace restore

The reference statements above describe source lineage, not installed payload counts. See [FEATURE_LEDGER.md](FEATURE_LEDGER.md) or `/api/coverage` for verified current assets. The workspace rebuilt 70 bounded OSM map windows via the OSM API; `public/neighborhoods.json` lists exact extents, source digest, retrieval time and format per record. Census TGR2 county files either match a historical 2024 Tiger source checksum before lossless conversion or were rebuilt directly from the Census 2024 ROADS zip; `public/tiger/index.json` stores current bytes/hashes. USGS aerial starter assets are georeferenced bounded WNJ1 windows with preserved source JPEGs. `public/terrain/index.json` maps each DEM tile to its actual file hash and source. The route proxy labels the supplying OSRM endpoint and version only when provided; an API receipt time is not current roadway evidence.

## Backup aerial imagery, weather and continental graph (current session)

- **Sentinel-2 cloudless 2016 (backup aerial, global, zoom ≤ 14):** "Sentinel-2 cloudless – https://s2maps.eu by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 & 2017)", [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Only the 2016 layer is used; later EOX years are non-commercial and are **not** requested. Tiles a device has viewed may be cached offline with this credit. 10 m mosaic, not current imagery.
- **NASA GIBS Blue Marble (backup aerial, global, zoom ≤ 8):** "We acknowledge the use of imagery provided by services from NASA's Global Imagery Browse Services (GIBS), part of NASA's Earth Science Data and Information System (ESDIS)." Free and open; ~500 m composite.
- **Order of use:** Esri World Imagery (primary, online view only, never stored) → USGS/USDA NAIP inside US coverage → Sentinel-2 cloudless → Blue Marble. A backup is drawn only when the primary tile is missing or stretched ≥ 4×, and is named in the on-map attribution.
- **Weather:** radar tiles from NOAA NEXRAD via the Iowa State University Mesonet (CONUS) and RainViewer elsewhere; conditions from [Open-Meteo](https://open-meteo.com/) (CC BY 4.0). The five severity bands are conventional reflectivity/rain-rate categories derived from tile colour or the model rate, not a calibrated measurement.
- **Continental highway graph:** Natural Earth 10m roads, North America supplement (public domain); places from GeoNames (CC BY 4.0). Connectivity audit: `public/continental-connectivity.json` (2026-12-07).
- **TIGER/Line 2024:** 234 county ROADS files from the US Census Bureau (public domain), re-encoded losslessly as TGR2; hashes in `public/tiger/index.json`.

## Added 2026-12-08

- **USGS NAIP Plus (backup aerial, US, zoom 15–18):** "USGS, USDA, The National Map: Orthoimagery", public domain, 0.3–1 m, capture year varies by state. Requested per tile from the ImageServer `exportImage` operation; a ~1.7 kB uniform reply outside coverage is treated as a miss.
- **NASA GIBS Landsat WELD annual composite (backup aerial, global, zoom ≤ 12):** NASA GIBS / ESDIS, free and open, 30 m, circa 2000.
- **Evaluated, not used:** OpenAerialMap global tiles and NASA HLS (empty tiles for the test area); EOX Sentinel-2 mosaics from 2018 on (CC BY-NC-SA, non-commercial).
- **Backup order:** NAIP Plus (US, zoom ≥ 17) → USGS/USDA NAIP basemap (US) → Sentinel-2 cloudless 2016 → Landsat WELD → Blue Marble.
- **Marine Atlantic ferry link:** North Sydney, NS – Channel-Port aux Basques, NL, 178 km (96 nautical miles), about 7 hours; a single modelled connection, not a schedule.
- **TIGER/Line 2024:** 341 county ROADS files (US Census Bureau, public domain), TGR2 + Zopfli, hashes in `public/tiger/index.json`.

## Added 2026-12-08 (route alignment, NASA HLS, USDA NAIP)

- **NASA HLS (Harmonized Landsat Sentinel-2) via GIBS** (backup aerial, global, zoom ≤ 12): NASA ESDIS, free and open, ≤ 30 m, published only for days with a satellite pass; the app probes back from today per 1° area.
- **USDA NAIP via the FPAC image service** (`apps.geo.fpac.usda.gov`, zoom 15–18, US): public domain, 0.6–1 m, hosted separately from the USGS services.
- **Route alignment** reads pixels of the same aerial tiles the map shows (Esri, USGS) in memory only; nothing is stored. Validation used OpenStreetMap geometry (© OpenStreetMap contributors, ODbL) returned by the public OSRM demo server.
- **Not used:** OpenAerialMap (empty for test areas), EOX Sentinel-2 mosaics 2018+ (CC BY-NC-SA), Canadian datacube WMS endpoints (not found).

## Added 2026-12-08 (online-path storage, Sentinel-2 backup)

- OpenStreetMap centrelines from online routes: the road-path service (OSRM, OpenStreetMap data, © OpenStreetMap contributors, ODbL) returns each route's geometry; the device keeps it locally (WOC1). The app does not redistribute it.
- Sentinel-2 L2A via Microsoft Planetary Computer: "Contains modified Copernicus Sentinel data" (ESA, Copernicus open licence), keyless mosaic API. Live use only; not written to the offline cache.

## Current-turn live-weather and route-layer correction

- CONUS radar: NOAA MRMS Hybrid-Scan Reflectivity (`q2-hsr-900913`) via Iowa Environmental Mesonet. Unlike the raw N0Q product, hybrid scan is less prone to ground clutter. Decode filters transparent/weak (< moderate) echoes and isolated returns; **a green patch is not a live rainfall measurement**. Non-CONUS radar remains RainViewer where its timestamped tile is available.
- The only weather effect comes from a fresh (<15 min) Open-Meteo current model at the device's reported location (within 30 km). A dry model, absent data, lost connection, legacy manual rain mode, or stale location adds no precipitation FX. Radar is drawn below the visible navigation ribbon.
- No new open, keyless, broadly useful high-resolution satellite imagery service was integrated this session: NASA GIBS, USGS, USDA, EOX's 2016 CC BY mosaic and Planetary Computer were already catalogued. Other providers were not counted as installed without verified licence, coverage and endpoint.


## Current continuation — 2026-12-11

- **OpenStreetMap via Geofabrik:** official extracts for Colorado, Delaware, D.C., Rhode Island and Vermont, checked against Geofabrik MD5 before conversion; source SHA-256 and graph/address SHA-256 in `public/routing/index.json`. The `colorado-front-range` bounded graph shares Colorado’s source checksum. The portable data carries original OSM IDs and tagged address nodes. © OpenStreetMap contributors, [ODbL](https://www.openstreetmap.org/copyright); source extracts at [Geofabrik](https://download.geofabrik.de/north-america/us.html). Restriction relations and surface/authorization rules not represented by the codec are not synthesized.
- **U.S. Census TIGER/Line 2026:** [county ROADS](https://www2.census.gov/geo/tiger/TIGER2026/ROADS/) and [state PRISECROADS](https://www2.census.gov/geo/tiger/TIGER2026/PRISECROADS/), public domain. Actual vintage and SHA-256 of input ZIPs and portable outputs are recorded per file; the approximate 2024/25 feature comparator is labeled historical. Lines are for display, search and planning only and are not verified addresses or lane/turn data.
- **Offline base imagery and elevation:** Golden WNJ1 windows contain original USGS National Map / USDA NAIP source JPEGs; acquisition varies and is not the download date. Terrarium DEM coverage is bounded and original checked bytes, not software-invented terrain. [STARTER_ASSETS_RECEIPT.json](STARTER_ASSETS_RECEIPT.json) lists URLs/hashes where available. Online imagery is not bulk saved or automatically treated as offline-licensed.

## Continuation 3 — backbone tier and places

- **OpenStreetMap via Geofabrik** (ODbL, © OpenStreetMap contributors): the US states, Canadian provinces/territories and Mexico extracts listed in `scripts/geofabrik/regions.json`, MD5-checked against Geofabrik, with the source SHA-256 stored in `data/geofabrik/<id>-hwy/stats.json` and every index row. Only highway classes motorway→secondary and ref'd tertiary are kept; `amenity=university|college|bar|pub|nightclub|place_of_worship|fuel|charging_station|restaurant|fast_food|cafe|food_court|parking|pharmacy|toilets|doctors|dentist|hospital|clinic`, `shop|building|amenity=mall`, `leisure=park` (named), `tourism=viewpoint|attraction|museum` and `highway=trailhead` nodes and closed ways are exported as places. High schools are only `amenity=school` features tagged ISCED level 3, grades 9–12, an explicit high/secondary school tag, ages 11–17, or a high-school name (a lone ISCED 2 middle school is excluded). Area coordinates are polygon centroids. Relations (multipolygon campuses) are not resolved.
- **U.S. Census TIGER/Line 2026** county ROADS files for the metro counties built so far (per-file vintage and ZIP SHA-256 in `public/tiger/index.json`).
- **Not used:** no Overpass bulk extraction, no commercial POI or address feed. Religion symbols use only the OSM `religion` tag.
