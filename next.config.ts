import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  outputFileTracingExcludes: {"/*": ["./data/geofabrik/*.osm.pbf*", "./public/exports/*.gz", "./docs/reference-origin/**/*", "./data/civic/*-tiles/**/*"]},
  outputFileTracingIncludes: {
    "/api/map-asset/*": ["./data/neighborhoods/**/*", "./public/**/*.json"],
    "/api/coverage": ["./data/neighborhoods/**/*", "./data/geofabrik/*/stats.json", "./data/geofabrik/*/poi.json", "./public/**/*"],
    "/api/service-worker": ["./public/sw.js"],
    "/api/addresses": ["./data/neighborhoods/**/*", "./public/routing/index.json"],
  },
  async rewrites() {
    return {
      beforeFiles: [],
      afterFiles: [],
      fallback: [{ source: "/:dir(routing|city|scenes|terrain|tiger|packs|prisec)/:asset*", destination: "/api/map-asset/:dir/:asset*" }],
    };
  },
  async headers() {
    return [
      { source: "/:path*", headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      ] },
      { source: "/sw.js", headers: [
        { key: "Cache-Control", value: "no-cache, no-store" },
        { key: "Service-Worker-Allowed", value: "/" },
      ] },
      { source: "/manifest.webmanifest", headers: [{ key: "Content-Type", value: "application/manifest+json; charset=utf-8" }] },
      { source: "/:dir(routing|tiger|scenes|city|packs|terrain|demo-tiles|prisec)/index.json", headers: [{ key: "Cache-Control", value: "no-cache" }] },
    ];
  },
};

export default nextConfig;
