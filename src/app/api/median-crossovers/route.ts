import { databaseQueries } from "@/db/query";
import { ensureTables } from "@/db/bootstrap";

export const dynamic = "force-dynamic";

const finite = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;

export async function GET(req: Request) {
  const u = new URL(req.url);
  const limit = Math.max(1, Math.min(500, Number(u.searchParams.get("limit")) || 120));
  const box = ["west", "south", "east", "north"].map((k) => Number(u.searchParams.get(k)));
  try {
    await ensureTables();
    const hasBox = ["west","south","east","north"].every(k=>u.searchParams.has(k)) && box.every(Number.isFinite);
    const { rows } = await databaseQueries().query<{ id: number; data: Record<string, unknown> }>(
      hasBox
        ? "SELECT id, data || jsonb_build_object('lat',lat,'lon',lon,'highwayRef',highway_ref,'highwayName',coalesce(highway_name,highway_ref),'direction',coalesce(direction,''),'mileMarker',mile_marker,'source',case when source='OSM_TAGGED' then 'OSM_TAGGED' else 'AERIAL_VISUAL_CANDIDATE' end) AS data FROM median_crossovers WHERE lon BETWEEN $1 AND $3 AND lat BETWEEN $2 AND $4 ORDER BY created_at DESC LIMIT $5"
        : "SELECT id, data || jsonb_build_object('lat',lat,'lon',lon,'highwayRef',highway_ref,'highwayName',coalesce(highway_name,highway_ref),'direction',coalesce(direction,''),'mileMarker',mile_marker,'source',case when source='OSM_TAGGED' then 'OSM_TAGGED' else 'AERIAL_VISUAL_CANDIDATE' end) AS data FROM median_crossovers ORDER BY created_at DESC LIMIT $1",
      hasBox ? [...box, limit] : [limit],
    );
    return Response.json({ crossovers: rows.map((r) => ({ ...r.data, id: r.id })) }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return Response.json({ crossovers: [], error: String((err as Error).message ?? err) }, { status: 503 });
  }
}

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    const text = await req.text();
    if (text.length > 16_384) return Response.json({ error: "Record too large" }, { status: 413 });
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (!finite(body.lat, -90, 90) || !finite(body.lon, -180, 180) || typeof body.highwayRef !== "string" || !body.highwayRef.trim()) {
    return Response.json({ error: "lat, lon and highwayRef are required" }, { status: 400 });
  }
  const lat = body.lat as number, lon = body.lon as number;
  try {
    await ensureTables();
    // De-duplicate: the same opening reported again within ~60 m on the same highway updates the record.
    const near = await databaseQueries().query<{ id: number }>(
      "SELECT id FROM median_crossovers WHERE highway_ref = $1 AND abs(lat - $2) < 0.00055 AND abs(lon - $3) < 0.0007 LIMIT 1",
      [String(body.highwayRef).slice(0, 40), lat, lon],
    );
    const { id: _ignored, ...data } = body;
    void _ignored;
    if (near.rows[0]) {
      await databaseQueries().query("UPDATE median_crossovers SET data = $2, created_at = now() WHERE id = $1", [near.rows[0].id, data]);
      return Response.json({ ok: true, id: near.rows[0].id, updated: true });
    }
    const mile = typeof body.mileMarker === "number" && Number.isFinite(body.mileMarker) ? body.mileMarker : null;
    const { rows } = await databaseQueries().query<{ id: number }>(
      `INSERT INTO median_crossovers (lat, lon, highway_ref, highway_name, direction, mile_marker, source, data)
       VALUES ($1, $2, $3, $4, $5, $6, 'WATCH_DETECTION', $7) RETURNING id`,
      [lat, lon, String(body.highwayRef).slice(0, 40), typeof body.highwayName === "string" ? body.highwayName.slice(0, 120) : null,
        typeof body.direction === "string" ? body.direction.slice(0, 24) : null, mile, data],
    );
    return Response.json({ ok: true, id: rows[0].id }, { status: 201 });
  } catch (err) {
    return Response.json({ error: String((err as Error).message ?? err) }, { status: 503 });
  }
}
