/**
 * Same-origin Overpass proxy for otaMapSync.ts / signage.ts. Uses the exact lean query the client would
 * otherwise send directly, bounded to small boxes so watch RAM and radio time stay predictable.
 * 413 = box too large (the client then splits or degrades), 502 = all mirrors failed.
 */
export const dynamic = "force-dynamic";

const ENDPOINTS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter", "https://maps.mail.ru/osm/tools/overpass/api/interpreter"];
const MAX_SPAN_DEG = 0.16;
const MAX_BYTES = 12 * 1024 * 1024;

export async function GET(req: Request) {
  const u = new URL(req.url);
  const [w, s, e, n] = ["w", "s", "e", "n"].map((k) => Number(u.searchParams.get(k)));
  if (![w, s, e, n].every(Number.isFinite) || s >= n || w >= e || s < -90 || n > 90 || w < -180 || e > 180) {
    return Response.json({ error: "w, s, e, n bounding box required" }, { status: 400 });
  }
  if (n - s > MAX_SPAN_DEG || e - w > MAX_SPAN_DEG) {
    return Response.json({ error: `Box too large (max ${MAX_SPAN_DEG}° per side)` }, { status: 413 });
  }
  const ovBox = `${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)}`;
  const query =
    `[out:json][timeout:22];(` +
    `way["highway"](${ovBox});` +
    `way["building"](${ovBox});` +
    `way["building:part"](${ovBox});` +
    `way["waterway"](${ovBox});` +
    `node["highway"~"^(motorway_junction|traffic_signals|stop|give_way|speed_camera)$"](${ovBox});` +
    `node["emergency"~"^(turnaround|emergency_bay)$"](${ovBox});` +
    `way["emergency"~"^(turnaround|emergency_bay)$"](${ovBox});` +
    `node["amenity"~"^(fuel|charging_station|hospital|restaurant|cafe)$"](${ovBox});` +
    `node["tourism"~"^(viewpoint|attraction)$"](${ovBox});` +
    `node["traffic_sign"](${ovBox});` +
    `);(._;>;);out body;`;
  let lastStatus = 502;
  for (const ep of ENDPOINTS) {
    try {
      const res = await fetch(ep, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", "User-Agent": "AdvOSM-WatchNav/26" },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(25_000),
        cache: "no-store",
      });
      if (res.status === 400 || res.status === 413) return Response.json({ error: "Overpass rejected the box" }, { status: 413 });
      if (!res.ok) { lastStatus = res.status === 429 ? 429 : 502; continue; }
      const text = await res.text();
      if (text.length > MAX_BYTES) return Response.json({ error: "Area too dense" }, { status: 413 });
      const parsed = JSON.parse(text) as { elements?: unknown[]; osm3s?: { timestamp_osm_base?: string } };
      return Response.json(
        { elements: parsed.elements ?? [], osmBase: parsed.osm3s?.timestamp_osm_base ?? null, source: new URL(ep).host },
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch {
      lastStatus = 504;
    }
  }
  return Response.json({ error: "Overpass mirrors unavailable" }, { status: lastStatus });
}
