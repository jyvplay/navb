# Live radar and route-ahead weather

## Observation versus forecast

The main map requests the most recent timestamped Iowa Environmental Mesonet NOAA MRMS Seamless Hybrid Scan Reflectivity raster (`lcref`), not a raw N0Q palette or a map with synthetic yellow precipitation. The IEM metadata supplies the UTC frame. Refreshes do not advance the timestamp when the upstream product stalls; frames older than 18 minutes are dropped. When appropriate and available outside the CONUS composite window, RainViewer Universal Blue tiles use that provider’s own frame timestamp. RainViewer is not a guarantee of coverage, a point observation, or a commercial data entitlement.

The display decodes published reflectivity colors and keeps connected returns at or above 30 dBZ; an opaque white placeholder, transparent pixels, unrecognized colors and isolated traces do not have a precipitation band. Both renderers use the same filtered tile and layer it underneath the route. Transparent/no significant echo is not a dry-road observation. Screen rain/snow/hail is a limited illustration requiring a recent Open-Meteo current model value **and** a significant radar return at the same location, never an echo ahead, an alert, or a forecast accumulation. No all-map yellow veil. Losing the network or moving beyond the sample’s locality suppresses live effects. Simulation changes travel position only; it does not supply weather.

- [IEM TMS services and frame syntax](https://mesonet.agron.iastate.edu/ogc/)
- [IEM MRMS palette](https://mesonet.agron.iastate.edu/GIS/rasters.php?rid=4)
- [RainViewer Universal Blue](https://www.rainviewer.com/api/color-schemes.html)
- [Open-Meteo hourly and current API definitions](https://open-meteo.com/en/docs)
- [NWS public API](https://www.weather.gov/documentation/services-web-api)

## Exposure screening at checkpoints

Open Studio → Weather ahead → Check route weather. On the watch-size view use NAV → LIVE or open the weather warning banner when shown. A visible active route can refresh automatically; the app sends up to 26 sampled coordinates plus progression and estimated time to the server; coordinates sent to Open-Meteo are rounded. It does not send the vehicle profile. `WATCHNAV_OPEN_METEO_KEY` enables a server-side Open-Meteo customer endpoint for the route profile and `WATCHNAV_WEATHER_USER_AGENT` can identify the deployment to NWS. The public weather services are best-effort; production deployments should review licensing and rates. Advisories are quenched while offline and expire after 12 minutes.

1. Interpolate points on the selected polyline, 5-mile spacing to 50 miles and 10 miles after, including 10/25/50/100/200 mile caps and the trip end if closer. Use the route's ETA, not the demo multiplier. Clipped routes and trips too slow for the forecast horizon do not gain invented points.
2. At each point sum liquid rain + showers for the last 72 completed hourly bins. Track recent six hours and a recency-weighted index with an eight-hour e-folding period. Read the arrival-hour forecast separately. Missing hours remain unknown. Show the maximum sampled accumulation, not rain summed across towns.
3. High means a matching active flood-warning polygon or modeled rain of at least 16 mm in the arrival hour (also elevated for 6 mm at arrival after 25 mm in six hours). Medium screens for 2.5 mm on arrival, 8 mm in six recent hours, or elevated antecedent exposure. Low requires all 72 hourly values and an available arrival-hour value; it is not an all-clear. Severe thunderstorm/tornado polygons, modeled thunderstorms, and heavy rain are separate storm signals.
4. NWS warning polygons are checked at sampled U.S. locations for the projected encounter interval. US alert availability is shown separately from model availability; zone-only alerts without geometry, conditions between samples, other countries’ official alerts, storm motion, road closures, snowmelt, ruts, and road water levels are not assessed. A distance/time is to the **first matching route sample**, not the boundary of a storm or a time-to-impact prediction.

The exposure bands are explicit screening heuristics, not a validated hydroplaning probability. Never interpret a lack of an advisory as safe travel.

## Vehicle and hydraulics

The vehicle panel stores the entered car/trim, tire identification, estimated load, and entered placard limits in local storage only. It checks combined load and low inflation against the user’s entries; it cannot independently verify those entries, per-axle load, tread, inflation while moving, water depth, road crossfall, visibility, or pavement friction. There is no numeric wet “safe fastest speed.” Follow officials, slow appropriately for observed wet pavement, and never drive across floodwater.

The optional physics illustration uses steady uniform sheet flow on a wide plane: unit discharge `q = i * L`, with SI rainfall `i` and flow path length `L`; then `h = (n*q/sqrt(S))^(3/5)` with Manning roughness `n` and measured slope `S`. It illustrates how drainage assumptions change a film, not road water depth. It deliberately does not estimate depth in sags, blocked drains, puddles, or ruts and does not feed a speed recommendation. See [FHWA HEC-22 (4th ed.), §§5–6](https://www.fhwa.dot.gov/engineering/hydraulics/pubs/hif24006.pdf) and [NWS Turn Around, Don’t Drown](https://www.weather.gov/safety/flood-turn-around-dont-drown).
