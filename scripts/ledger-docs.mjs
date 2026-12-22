#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
const a = JSON.parse(readFileSync('test-results/ledger-stats.json', 'utf8'));
const d = a.detailedPacks, pg = a.postgres, b = a.buildingScenes;
const n = x => Number(x).toLocaleString('en-US');
const pct = (part, whole, digits = 4) => `~${((part / whole) * 100).toFixed(digits)}%`;
const NA_REF_ROAD_KM = 9_914_000;
const NA_REF_ADDR = 175_000_000;
const path = 'docs/FEATURE_LEDGER.md', text = readFileSync(path, 'utf8');
const block = `<!-- LEDGER-COUNTS:START -->
| Inventory | Recorded count | Approx. reference inventory ratio | Honest Notes |
|---|---:|---:|---|
| Detailed regional OSM packs | ${n(d.packs)} packs | — | Bounded, hash-verified regional extracts; the exact included areas and bounding boxes are in \`roadPacks.generated.ts\`. Unlisted metros and streets outside those boxes are not included. |
| Distinct detailed OSM ways / nodes | ${n(d.uniqueWays)} ways / ${n(d.uniqueNodes)} nodes | **${pct(d.uniqueRoadKm ?? 0, NA_REF_ROAD_KM, 4)}** (${n(d.uniqueRoadKm ?? 0)} km clipped in-bounds of ~9.91M km) | Source topology and supported turn restrictions (includes ${n(d.uniqueTrails)} trail/footway/path ways) |
| **Motor-road-class OSM ways in PostgreSQL** | **${pg ? `${n(pg.motorRoadWayCandidates)} candidate ways` : 'Not checked'}** | Real-world coverage unknown | Class-based count (motorway through residential/service; excludes footways and tracks). Way records are not distinct named roads; access/conditional restrictions can prohibit driving. See \`src/db/roadInventory.ts\`. |
| **Mapped offline address points** | **${n(d.uniqueAddresses)} addresses** | **${pct(d.uniqueAddresses, NA_REF_ADDR, 4)}** (of ~175M US+CA+MX ref) | Distinct tagged OSM address nodes; zero interpolated/fabricated addresses |
| Mapped building footprints | ${n(b?.uniqueBuildings ?? 0)} in ${n(b?.packs ?? 0)} packs | — | ${n(b?.recordedHeights ?? 0)} recorded OSM \`height\`/\`building:levels\` tags; other height/roof shapes remain visual estimates |
| Ways with mapped directional \`turn:lanes\` | ${n(d.uniqueLaneWays)} ways | — | Mapped OSM \`turn:lanes(:forward|:backward)\`; not universal lane-connectivity proof |
| Mapped roundabout way records | ${n(d.uniqueRoundabouts)} ways | — | Real \`junction=roundabout|circular\` geometries with exit ordinals where the full route geometry supports them |
| Mapped roadway signage/control nodes | ${n(d.uniqueSigns)} nodes | — | Traffic signals, stops, yields, merges & highway exits (clustered for display; not sign coverage) |
| Detailed compressed payloads | ${n(d.bytes)} B roads/addr · ${n(b?.bytes ?? 0)} B 3D scenes | — | Hash-verified lossless deflate assets |
| Natural Earth 10m NA signed-road overview | ${n(a.naNetworkEdges)} edges / ${n(a.naNetworkKm)} km | **${pct(a.naNetworkKm, NA_REF_ROAD_KM, 2)}** of ~9.91M km NA ref | Generalized signed Interstates, US/state/provincial/federal highways (planning preview + hybrid highway leg) |
| Reference city arterial & local sectors | ${n(a.metroSectors)} sectors / ${n(a.metroRoadWays)} records | — | ${(a.metroStoreBytes / 1048576).toFixed(2)} MiB lossless deflate (overlapping layer entries; not summed with detailed packs) |
| Reference HD sectors | ${n(a.hdSectors)} sectors / ${n(a.hdSectorRoadWays)} records | — | Overlapping demo sectors |
| Gazetteer & natural feature labels | ${n(a.places)} places / ${n(a.naturalFeatures)} natural | — | GeoNames towns ≥ 5k (US/CA/MX) + USGS GNIS (US) + Natural Earth |
| **PostgreSQL detailed tables** | **${pg ? `${n(pg.ways)} ways · ${n(pg.addressPoints)} addresses · ${n(pg.packs)} packs` : 'Not checked'}** | **${pg ? pct(pg.addressPoints, NA_REF_ADDR, 4) : '—'}** addresses | Actual live DB table row counts via \`/api/coverage\` |
| PostgreSQL places / natural features | ${pg ? `${n(pg.towns)} / ${n(pg.naturalFeatures)}` : 'Not checked'} | — | Deduplicated DB rows |
<!-- LEDGER-COUNTS:END -->`;
if (!text.includes('<!-- LEDGER-COUNTS:END -->')) throw new Error('Ledger markers missing');
writeFileSync(path, text.replace(/<!-- LEDGER-COUNTS:START -->[\s\S]*?<!-- LEDGER-COUNTS:END -->/, block));
