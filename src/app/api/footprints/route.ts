import { createHash } from 'node:crypto';
import { osmWindow } from '@/lib/osmWindow';
import { readBounded } from '@/lib/boundedFetch';
import { supplementUSStructures, type Box, type FootprintRow } from '@/lib/residentialFootprints';
import { encodeFootprintRows } from '@/reference/engine/buildingCodec';
import { mergeBuildingFootprints } from '@/lib/mergeBuildingFootprints';

export const dynamic = 'force-dynamic';

interface CachedCell {
  bytes: Uint8Array;
  time: number;
  count: number;
  hash: string;
  source: string;
  limited: boolean;
}

const cache = new Map<string, CachedCell>();
const inflight = new Map<string, Promise<CachedCell>>();
let busy = 0;

type El = {
  id: number;
  type: string;
  lat?: number;
  lon?: number;
  nodes?: number[];
  tags?: Record<string, string>;
  members?: { type: string; ref: number }[];
};

const OVERPASS_FALLBACKS = [
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

function extractOsmFootprints(elements: El[]): FootprintRow[] {
  const nodes = new Map(
    elements.filter((n) => n.type === 'node' && Number.isFinite(n.lat) && Number.isFinite(n.lon)).map((n) => [n.id, n])
  );
  const complex = new Set(
    elements
      .filter((e) => e.type === 'relation' && e.tags?.type === 'multipolygon')
      .flatMap((e) => e.members?.filter((m) => m.type === 'way').map((m) => m.ref) ?? [])
  );
  const rows: FootprintRow[] = [];
  for (const e of elements) {
    const t = e.tags, ids = e.nodes;
    if (
      e.type !== 'way' ||
      !t ||
      !((t.building && t.building !== 'no') || (t['building:part'] && t['building:part'] !== 'no')) ||
      complex.has(e.id) ||
      !ids ||
      ids.length < 4 ||
      ids.length > 250 ||
      ids[0] !== ids.at(-1) ||
      ids.some((n) => !nodes.has(n))
    ) {
      continue;
    }
    const tags = Object.fromEntries(
      Object.entries(t).filter(([k]) =>
        ['building', 'building:part', 'height', 'est_height', 'min_height', 'building:levels', 'building:min_level', 'roof:height'].includes(k)
      )
    );
    rows.push([e.id, tags, ids.flatMap((n) => [Math.round(nodes.get(n)!.lat! * 1e7), Math.round(nodes.get(n)!.lon! * 1e7)])]);
  }
  return rows;
}

async function fetchOsmOrOverpass(box: Box, signal: AbortSignal): Promise<{ rows: FootprintRow[]; ok: boolean }> {
  const [w, s, e, n] = box;
  const boxStr = [w, s, e, n].map((v) => v.toFixed(6)).join(',');
  try {
    const { elements } = (await osmWindow(boxStr, signal)) as { elements: El[] };
    if (Array.isArray(elements)) return { rows: extractOsmFootprints(elements), ok: true };
  } catch {
    // Fall back to lean Overpass building query when OSM 0.6 is cooling down or dense
  }
  const ovBox = `${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)}`;
  // Include building multipolygon relations so their member ways can be excluded
  // rather than drawing holes/courtyards as solid simple buildings.
  const query = `[out:json][timeout:10];(way["building"](${ovBox});way["building:part"](${ovBox});relation["type"="multipolygon"]["building"](${ovBox}););(._;>>;);out body;`;
  for (const ep of OVERPASS_FALLBACKS) {
    try {
      const res = await fetch(ep, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': 'WatchNav/26 footprints' },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        cache: 'no-store',
      });
      if (!res.ok) continue;
      const parsed = JSON.parse(new TextDecoder().decode(await readBounded(res, 4 * 1024 * 1024))) as { elements?: El[] };
      if (Array.isArray(parsed.elements)) return { rows: extractOsmFootprints(parsed.elements), ok: true };
    } catch {
      // try next mirror
    }
  }
  return { rows: [], ok: false };
}

/**
 * Bounded arbitrary-location 3D building cell endpoint.
 * Supports `grid=10` (0.01° ≈ 1.11 km cells, default for multi-cell frustum streaming) and legacy 0.006° cells.
 * Runs OSM and, within its geographic scope, FEMA/ORNL USA Structures in parallel.
 * These sources are incomplete and sometimes unavailable; missing buildings are never generated.
 */
export async function GET(req: Request) {
  const u = new URL(req.url);
  const keyRaw = u.searchParams.get('cell') || '';
  const gridParam = u.searchParams.get('grid');
  const step = gridParam === '10' ? 0.01 : 0.006;
  const maxX = Math.round(360 / step);
  const maxY = Math.round(180 / step);

  if (!/^\d{1,5},\d{1,5}$/.test(keyRaw)) return new Response('Invalid cell', { status: 400 });
  const [x, y] = keyRaw.split(',').map(Number);
  if (x >= maxX || y >= maxY) return new Response('Cell out of range', { status: 400 });

  const cacheKey = `${step}:${x},${y}`;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.time < 3_600_000) {
    cache.delete(cacheKey);
    cache.set(cacheKey, hit);
    return respondCell(hit);
  }

  let job = inflight.get(cacheKey);
  if (!job) {
    if (busy >= 8) {
      return new Response('Source busy; retry shortly', { status: 429, headers: { 'Retry-After': '3' } });
    }
    busy++;
    job = (async (): Promise<CachedCell> => {
      const w = -180 + x * step;
      const s = -90 + y * step;
      const box: Box = [w, s, w + step, s + step];
      const isUsBox = s >= 17.5 && s + step <= 72 && w >= -179 && w + step <= -64;

      // Fetch the two bounded sources concurrently; either can fail or be incomplete.
      const controller = AbortSignal.timeout(13_000);
      const [osmRes, usRes] = await Promise.allSettled([
        fetchOsmOrOverpass(box, controller),
        isUsBox ? supplementUSStructures(box, [], controller) : Promise.resolve({ rows: [] as FootprintRow[], added: 0, capped: false }),
      ]);

      const osmData = osmRes.status === 'fulfilled' ? osmRes.value : { rows: [] as FootprintRow[], ok: false };
      const usRows = usRes.status === 'fulfilled' ? usRes.value.rows : [];
      const usCapped = usRes.status === 'fulfilled' ? usRes.value.capped : false;

      if (!osmData.ok && usRows.length === 0) {
        throw new Error('Neither structure source supplied geometry');
      }

      // Keep mapped geometry only. Transfer a recorded FEMA height solely for a
      // unique, near-identical OSM outline that has no height of its own.
      const { rows: mergedRows, added: addedFema, enriched: enrichedHeights } = mergeBuildingFootprints(osmData.rows, usRows);

      const bytes = encodeFootprintRows(mergedRows);
      const cellResult: CachedCell = {
        bytes,
        time: Date.now(),
        count: mergedRows.length,
        hash: createHash('sha256').update(bytes).digest('hex'),
        source: addedFema > 0 || enrichedHeights > 0 ? (osmData.rows.length > 0 ? 'OSM + FEMA/ORNL USA Structures' : 'FEMA/ORNL USA Structures') : 'OpenStreetMap',
        // A failed provider or omitted/capped geometries must not be advertised as a complete cell.
        limited: usCapped || !osmData.ok || (isUsBox && usRes.status !== 'fulfilled'),
      };
      cache.set(cacheKey, cellResult);
      while (cache.size > 64) cache.delete(cache.keys().next().value!);
      return cellResult;
    })().finally(() => {
      busy--;
      inflight.delete(cacheKey);
    });
    inflight.set(cacheKey, job);
  }

  try {
    return respondCell(await job);
  } catch {
    return new Response('Building source unavailable; no inferred structures', {
      status: 503,
      headers: { 'Cache-Control': 'no-store' },
    });
  }
}

function respondCell(result: CachedCell): Response {
  return new Response(Buffer.from(result.bytes), {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(result.bytes.byteLength),
      'X-WatchNav-SHA256': result.hash,
      'X-Feature-Count': String(result.count),
      'X-Source': result.source,
      'X-Result-Limited': String(result.limited),
      'X-Fetched-At': new Date(result.time).toISOString(),
      'Cache-Control': 'public, max-age=3600',
    },
  });
}
