import { databaseQueries } from "@/db/query";
import type {Neighborhood} from "@/reference/engine/neighborhoodBuildings";
import { readPublicJson, ensureTables, installedRegions, loadAddressPack } from "@/db/bootstrap";

export const dynamic = "force-dynamic";

type AddressRecord = { id: number | null; number: string; street: string; city?: string | null; region?: string | null; postcode?: string | null; lat: number; lon: number; placeName?: string | null; category?: string | null };

const clean = (s: string | null, max = 80) => (s ?? "").normalize("NFC").trim().slice(0, max);
/** First significant street token, e.g. "N Main Street" → "main" (prefix match; the client filters exactly). */
function streetToken(street: string): string {
  const words = street.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, " ").split(/\s+/).filter(Boolean);
  const skip = new Set(["n", "s", "e", "w", "ne", "nw", "se", "sw", "north", "south", "east", "west", "old"]);
  return words.find((w) => !skip.has(w)) ?? words[0] ?? "";
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const number = clean(url.searchParams.get("number"), 16);
  const street = clean(url.searchParams.get("street"));
  const city = clean(url.searchParams.get("city"));
  const postcode = clean(url.searchParams.get("postcode"), 10);
  const region = clean(url.searchParams.get("region"), 40);
  const areas=await readPublicJson<Neighborhood[]>('neighborhoods.json')||[];
  const regionKey = region.toLowerCase().replace(/\s+/g, '-');
  const slug = (name: string) => name.toLowerCase().replace(/\s+/g, '-');
  const matching = areas.filter(a => slug(a.state) === regionKey || a.abbr === region.toUpperCase());
  const regionIds = region ? [...new Set([regionKey, ...matching.flatMap(a => [a.id, slug(a.state)])])] : [];

  const token = streetToken(street);
  if (!number || !token) return Response.json({ items: [], error: "number and street are required" }, { status: 400 });

  // 1) PostgreSQL cache of the hash-verified address packs.
  try {
    await ensureTables();
    const params: unknown[] = [number, `%${token}%`];
    let where = "number = $1 AND street_norm LIKE $2";
    if (region) { params.push(regionIds); where += ` AND region = ANY($${params.length}::text[])`; }
    if (postcode) { params.push(postcode); where += ` AND (postcode IS NULL OR postcode = $${params.length})`; }
    if (city) { params.push(city.toLowerCase()); where += ` AND (city_key IS NULL OR lower(city_key) = $${params.length})`; }
    const { rows } = await databaseQueries().query<{ osm_node_id: string; number: string; street: string; city_key: string | null; postcode: string | null; region: string; lat: number; lon: number }>(
      `SELECT osm_node_id, number, street, city_key, postcode, region, lat, lon FROM addresses WHERE ${where} ORDER BY osm_node_id LIMIT 40`,
      params,
    );
    // Also include mapped addresses of schools, malls, parks, RV parks, campsites and auto-repair shops.
    let poiRows: Array<{ osm_id: string; housenumber: string; street: string; city: string | null; postcode: string | null; region: string; lat: number; lon: number; name: string | null; category: string }> = [];
    try {
      const pParams: unknown[] = [number, `%${token}%`];
      let pWhere = "housenumber = $1 AND lower(street) LIKE $2 AND category IN ('school', 'mall', 'park', 'college', 'rvpark', 'campsite', 'autorepair', 'pharmacy24', 'cityhall')";
      if (region) { pParams.push(regionIds); pWhere += ` AND region = ANY($${pParams.length}::text[])`; }
      const res = await databaseQueries().query<{ osm_id: string; housenumber: string; street: string; city: string | null; postcode: string | null; region: string; lat: number; lon: number; name: string | null; category: string }>(
        `SELECT osm_id, housenumber, street, city, postcode, region, lat, lon, name, category FROM poi_places WHERE ${pWhere} ORDER BY osm_id LIMIT 20`,
        pParams,
      );
      poiRows = res.rows;
    } catch { /* best effort */ }

    if (rows.length || poiRows.length) {
      const items: AddressRecord[] = [
        ...poiRows.map((p) => ({
          id: Number(p.osm_id),
          number: p.housenumber,
          street: p.street,
          city: p.city,
          region: areas.find(a => a.id === p.region)?.abbr || p.region,
          postcode: p.postcode,
          lat: p.lat,
          lon: p.lon,
          placeName: p.name,
          category: p.category,
        })),
        ...rows.map((r) => ({
          id: Number(r.osm_node_id),
          number: r.number,
          street: r.street,
          city: r.city_key,
          region: areas.find(a => a.id === r.region)?.abbr || r.region,
          postcode: r.postcode,
          lat: r.lat,
          lon: r.lon,
        })),
      ].slice(0, 40);
      return Response.json({ items, source: "postgresql" });
    }
  } catch {
    // fall through to the offline packs
  }

  // 2) Direct scan of the shipped WNA1 packs (works even before/without database seeding).
  const items: AddressRecord[] = [];
  const seen = new Set<number>();
  const regions = (await installedRegions()).filter((r) => !region || regionIds.includes(r.id));
  for (const r of regions) {
    if (items.length >= 40) break;
    const pack = await loadAddressPack(r).catch(() => null);
    if (!pack) continue;
    for (let i = 0; i < pack.count && items.length < 40; i++) {
      if (pack.numbers[i] !== number || seen.has(pack.osmNodeId[i])) continue;
      const s = pack.streets[pack.streetIdx[i]] ?? "";
      if (!s.toLowerCase().includes(token)) continue;
      const pc = pack.postcodes[pack.postcodeIdx[i]] || null;
      if (postcode && pc && pc !== postcode) continue;
      const cityName=pack.cities[pack.cityIdx[i]];if(city&&cityName&&cityName.toLowerCase()!==city.toLowerCase())continue;
      seen.add(pack.osmNodeId[i]);
      items.push({ id: pack.osmNodeId[i], number, street: s, city: pack.cities[pack.cityIdx[i]] || null, region: r.id, postcode: pc, lat: pack.lat[i], lon: pack.lon[i] });
    }
  }
  return Response.json({ items, source: "address-pack" });
}
