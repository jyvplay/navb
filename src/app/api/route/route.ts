import { readBounded } from "@/lib/boundedFetch";
import { validateProviderRoute } from "@/lib/route-validation";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const PUBLIC_DRIVE = "https://router.project-osrm.org/route/v1/driving";
const PUBLIC_WALK = "https://routing.openstreetmap.de/routed-foot/route/v1/driving";
const MAX_LAT = 85.051129;
const MAX_BYTES = 6 * 1024 * 1024;
const MIN_DEMO_INTERVAL_MS = 1_100;
const allowedExcludes = new Set(["toll", "motorway", "ferry"]);
const seenAt = new Map<string, number>();
const active = new Map<string, number>();

function number(value: string | null, min: number, max: number) {
  if (value == null || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) return null;
  const n = Number(value);
  return n >= min && n <= max && Number.isFinite(n) ? n : null;
}

function fail(status: number, code: string, message: string, extra: HeadersInit = {}) {
  return Response.json({ code, message }, { status, headers: { "Cache-Control": "no-store", ...extra } });
}

function chooseProvider(profile: string) {
  const configured = (profile === "foot" ? process.env.WATCHNAV_OSRM_FOOT_URL : process.env.WATCHNAV_OSRM_DRIVE_URL)?.trim();
  const url = new URL(configured || (profile === "foot" ? PUBLIC_WALK : PUBLIC_DRIVE));
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || !/\/route\/v1\/[a-z0-9_-]+\/?$/i.test(url.pathname)) {
    throw new Error("Invalid server-side route provider configuration.");
  }
  return { url, demo: !configured || ["router.project-osrm.org", "routing.openstreetmap.de"].includes(url.hostname) };
}

const providerError: Record<string, [number, string]> = {
  NoSegment: [422, "An endpoint is outside the allowed snap radius. Select the mapped entrance, or explicitly relax the radius."],
  NoRoute: [422, "No connected route was returned for the chosen endpoints and travel profile."],
  InvalidValue: [422, "This route provider does not support one or more selected route options."],
  InvalidOptions: [422, "This route provider does not support one or more selected route options."],
  TooBig: [413, "The route exceeds the provider budget. Split the journey into shorter legs."],
};

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const fromLat = number(params.get("fromLat"), -MAX_LAT, MAX_LAT);
  const fromLon = number(params.get("fromLon"), -180, 180);
  const toLat = number(params.get("toLat"), -MAX_LAT, MAX_LAT);
  const toLon = number(params.get("toLon"), -180, 180);
  const snap = params.has("snapM") ? number(params.get("snapM"), 15, 500) : 100;
  const profile = params.get("profile") ?? "driving";
  const excludes = [...new Set((params.get("exclude") ?? "").split(",").map(s => s.trim()).filter(Boolean))];

  if (fromLat === null || fromLon === null || toLat === null || toLon === null || snap === null || !Number.isInteger(snap)) {
    return fail(400, "InvalidQuery", "Provide both latitude/longitude pairs and an optional integer snap radius of 15–500 m.");
  }
  if (!['driving', 'foot'].includes(profile) || excludes.some(e => !allowedExcludes.has(e))) {
    return fail(400, "InvalidOptions", "Use driving or foot, and only toll, motorway, or ferry exclusions.");
  }
  const start = `${fromLon.toFixed(6)},${fromLat.toFixed(6)}`;
  const end = `${toLon.toFixed(6)},${toLat.toFixed(6)}`;
  if (start === end) return fail(422, "CoincidentEndpoints", "Choose two distinct route endpoints.");

  let provider: ReturnType<typeof chooseProvider>;
  try { provider = chooseProvider(profile); }
  catch { return fail(503, "ProviderConfiguration", "This routing profile is not configured correctly on the server."); }
  const { url, demo } = provider;
  const key = url.host;
  const current = active.get(key) ?? 0;
  if (current >= (demo ? 1 : 4) || (demo && Date.now() - (seenAt.get(key) ?? 0) < MIN_DEMO_INTERVAL_MS)) {
    return fail(429, "ProviderBusy", "The route service is busy. Wait a moment and try again.", { "Retry-After": "2" });
  }
  seenAt.set(key, Date.now());
  active.set(key, current + 1);
  const radiuses = `${snap};${snap}`;
  url.pathname = `${url.pathname.replace(/\/$/, "")}/${start};${end}`;
  url.search = new URLSearchParams({ steps: "true", geometries: "geojson", overview: "false", radiuses, alternatives: "false" }).toString();
  if (excludes.length) url.searchParams.set("exclude", excludes.join(","));

  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": "WatchNavStudio/26 (user-initiated OSM navigation)", Referer: new URL(request.url).origin + "/" },
      redirect: "error",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(11_000)]),
      cache: "no-store",
    });
    if (res.status === 429) return fail(429, "ProviderBusy", "The upstream router is rate limiting requests. Try again shortly.", { "Retry-After": "5" });
    if (res.status >= 500) return fail(503, "ProviderUnavailable", "The online road provider is unavailable. Use a saved itinerary or try again later.");
    if (!res.headers.get("content-type")?.includes("json")) return fail(502, "InvalidProviderResponse", "The router did not return a JSON route.");
    const bytes = await readBounded(new Response(res.body, { headers: res.headers }), MAX_BYTES);
    const body = JSON.parse(new TextDecoder().decode(bytes)) as { code?: string; data_version?: string; routes?: unknown; waypoints?: unknown } | null;
    if (!res.ok || body?.code !== "Ok") {
      const code = body?.code ?? "InvalidProviderResponse";
      const known = Object.hasOwn(providerError, code) ? providerError[code] : null;
      if (known) return fail(known[0], code, known[1]);
      return fail(502, "InvalidProviderResponse", "The road provider could not return a usable route.");
    }
    if (!Array.isArray(body.routes) || !body.routes.length || !Array.isArray(body.waypoints) || body.waypoints.length !== 2) {
      return fail(502, "InvalidProviderResponse", "The road provider omitted the route or endpoint information.");
    }
    const invalidGeometry = validateProviderRoute(body, [fromLon, fromLat], [toLon, toLat], snap);
    if (invalidGeometry) return fail(502, "InvalidProviderGeometry", invalidGeometry);
    const retrieved = new Date().toISOString();
    const headers: Record<string, string> = {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      "X-Route-Provider": key,
      "X-Route-Snap-Radius": radiuses,
      "X-Route-Fetched-At": retrieved,
      "X-Route-Date": retrieved.slice(0, 10),
      "X-Route-Tier": demo ? "public-demo" : "configured",
    };
    if (typeof body.data_version === 'string' && /^\d{4}-\d{2}-\d{2}[0-9T:.Z+\-]{0,24}$/.test(body.data_version)) headers['X-Route-Data-Version'] = body.data_version;
    return new Response(bytes, { headers });
  } catch (error) {
    if (request.signal.aborted) return fail(408, "Canceled", "The client canceled the route request.");
    if (error instanceof Error && error.message.includes("memory budget")) return fail(413, "TooBig", "The full road geometry exceeds the device budget. Prepare shorter legs.");
    if (error instanceof SyntaxError) return fail(502, "InvalidProviderResponse", "The router returned malformed route JSON.");
    return fail(503, "ProviderUnavailable", "The road provider could not be reached. Use a saved itinerary or retry later.");
  } finally {
    if ((active.get(key) ?? 1) <= 1) active.delete(key);
    else active.set(key, active.get(key)! - 1);
  }
}
