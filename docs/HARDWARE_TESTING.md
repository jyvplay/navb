> **Current deployment:** this procedure is a hardware test plan, not a successful physical-watch test. Public tunnel creation through the app requires an explicit `WATCHNAV_ENABLE_HARDWARE_TUNNEL=1` on a private, operator-controlled machine. Prefer a stable HTTPS origin. See `docs/TASK_LEDGER.md` for status.

# Hardware testing and public links — reviewed 2026-12-16

## What is and is not verified

A locally healthy app, a tunnel registration, a public HTTP response and successful Apple Watch operation are four different tests. Never report a tunnel as working based only on its printed hostname. This sandbox's private preview URL may return a platform access page off-platform.

The current helper checks both public `/api/health` and `/wrist?wearable=1&entry=complication`. An external reader can sometimes reach a quick tunnel even when this sandbox's DNS resolver cannot. Record those independent HTTP checks explicitly; do not turn an internal DNS failure into a claim of device compatibility.

## Easiest portable option

Use **Open on watch → Download hardware-test export**. Extract it on a computer with Docker Desktop, then run `bash scripts/hardware-test.sh`. It builds the production Next.js application, starts PostgreSQL and opens a Cloudflare Quick Tunnel. No source-code edits or paid domain are required for a temporary test. This orchestration is supplied, but Docker itself was not run in this sandbox; the application is separately typechecked and production-built here.

The script generates a local database password in `.env.hardware`. Do not share that file. The export excludes `.env*`, the user database, `.runtime`, caches and private saved journeys. Published map files and the public OSM source receipt are included. Provider requests still depend on provider availability and terms.

Open the printed HTTPS URL on your phone, send it through Messages/Mail, and open it with an available watchOS link viewer. The `/wrist` route uses the compact HUD. If the server is unreachable, check Docker logs, outbound TCP 7844, and the tunnel log; never disable origin authentication on someone else's service.

## Why a copied quick link stops working

Cloudflare's official Quick Tunnels documentation, updated December 3, 2026, says the hostname is temporary, changes on restart, and works only while the connector process runs. There is no uptime SLA, at most 200 in-flight requests, and no SSE. `--http-host-header localhost:3000` handles origin hostname validation; `--protocol http2` is useful when QUIC/UDP is unavailable. Neither makes a dead sandbox permanent.

**Offline storage is origin-scoped.** A fresh random `trycloudflare.com` hostname has different Cache Storage/IndexedDB. It cannot read the maps saved under the previous hostname. For recurring offline hardware tests, use a named Cloudflare Tunnel on a stable domain and a continuously running server. No existing unrelated example hostname can be claimed or reused by this app.

## WatchOS capabilities

A web manifest or `?wearable=1` does not create a native watchOS app or complication. Fullscreen, GPS, service workers, Cache Storage, IndexedDB, wake locks and persistence vary by the actual link viewer. In Watch tools → Display → Offline on this device, inspect the capabilities. The application must not report offline-ready when there is no controlling worker or verified map receipt. iPhone Safari support is not evidence of watchOS support. Background navigation, AOD, battery runtime, thermal behavior, retained storage and sustained 60 FPS require physical-watch testing. Never use this as the only source of safe driving directions.

## Research sources

- Cloudflare, **Quick Tunnels**, updated 2026-12-03: https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/
- Cloudflare origin parameters / Host handling: https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/origin-configuration/
- Apple WWDC26, **Safari and Web Technologies Group Lab**: https://developer.apple.com/videos/play/wwdc2026/8015/ — WebKit's presence on watchOS is not a promise of full Safari API support.
- WebKit, **Safari 26 beta web technology**: https://webkit.org/blog/16993/news-from-wwdc25-web-technology-coming-this-fall-in-safari-26-beta/ — Home Screen PWA features discussed for iOS/iPadOS should not be attributed to watchOS without a test.
- OSM, townhall semantics (administrative/community hall, not necessarily a main city hall): https://wiki.openstreetmap.org/wiki/Tag:amenity%3Dtownhall
- Overpass complete-response/count and timestamps: https://wiki.openstreetmap.org/wiki/Overpass_API/Overpass_QL
