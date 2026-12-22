import { readBounded } from './boundedFetch';

export type FootprintRow = [number, Record<string, string>, number[]];
export type Box = [number, number, number, number];
export const US_STRUCTURES =
  'https://services2.arcgis.com/FiaPA4ga0iQKduv3/arcgis/rest/services/USA_Structures_View/FeatureServer/0/query';

function extent(row: FootprintRow): Box {
  let w = 180, s = 90, e = -180, n = -90;
  for (let i = 0; i < row[2].length; i += 2) {
    const la = row[2][i] / 1e7, lo = row[2][i + 1] / 1e7;
    w = Math.min(w, lo); e = Math.max(e, lo);
    s = Math.min(s, la); n = Math.max(n, la);
  }
  return [w, s, e, n];
}

function mapOccupancyToBuildingType(occCls?: string): string {
  const c = (occCls ?? '').toLowerCase().trim();
  if (c === 'residential') return 'house';
  if (c === 'commercial') return 'commercial';
  if (c === 'industrial' || c === 'utility and misc') return 'industrial';
  if (c === 'government' || c === 'education' || c === 'assembly' || c === 'health and medical') return 'civic';
  if (c === 'agriculture') return 'farm';
  return 'yes';
}

/**
 * Queries FEMA / ORNL USA Structures polygons (buildings > 450 sq ft across all 50 US states & territories)
 * and merges every structure not already covered by an OpenStreetMap footprint.
 * Preserves surveyed LiDAR `HEIGHT` (metres) and broad `OCC_CLS` building type; never requests address/owner fields.
 */
export async function supplementUSStructures(box: Box, osm: FootprintRow[], signal: AbortSignal) {
  const [w, s, e, n] = box;
  if (s < 17.5 || n > 72 || w < -179 || e > -64) return { rows: osm, added: 0, capped: false };

  const params = new URLSearchParams({
    f: 'json',
    where: '1=1',
    geometry: box.join(','),
    geometryType: 'esriGeometryEnvelope',
    inSR: '4326',
    outSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    outFields: 'OBJECTID,HEIGHT,OCC_CLS',
    returnGeometry: 'true',
    geometryPrecision: '7',
      orderByFields: 'OBJECTID',
      resultRecordCount: '2000',
  });

  const res = await fetch(`${US_STRUCTURES}?${params}`, {
    cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
  });

  const json = JSON.parse(new TextDecoder().decode(await readBounded(res, 4_000_000))) as {
    features?: Array<{
      attributes: { OBJECTID: number; HEIGHT?: number | null; OCC_CLS?: string | null };
      geometry?: { rings?: number[][][] };
    }>;
    exceededTransferLimit?: boolean;
  };
  if (!Array.isArray(json.features)) throw new Error('Structure source unavailable');

  // Spatial bucket index (~55 m cells) over existing OSM footprints for fast O(1) overlap rejection
  const GRID = 0.0005;
  const buckets = new Map<string, Box[]>();
  for (const row of osm) {
    const b = extent(row);
    const gx0 = Math.floor(b[0] / GRID), gx1 = Math.floor(b[2] / GRID);
    const gy0 = Math.floor(b[1] / GRID), gy1 = Math.floor(b[3] / GRID);
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gy = gy0; gy <= gy1; gy++) {
        const k = `${gx},${gy}`;
        let list = buckets.get(k);
        if (!list) { list = []; buckets.set(k, list); }
        list.push(b);
      }
    }
  }

  const overlapsOsm = (b: Box): boolean => {
    const gx0 = Math.floor(b[0] / GRID), gx1 = Math.floor(b[2] / GRID);
    const gy0 = Math.floor(b[1] / GRID), gy1 = Math.floor(b[3] / GRID);
    // Require meaningful core overlap (inset 15% of footprint box) so adjacent houses never suppress each other
    const dx = (b[2] - b[0]) * 0.15, dy = (b[3] - b[1]) * 0.15;
    const iw0 = b[0] + dx, ie0 = b[2] - dx, is0 = b[1] + dy, in0 = b[3] - dy;
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gy = gy0; gy <= gy1; gy++) {
        const list = buckets.get(`${gx},${gy}`);
        if (!list) continue;
        for (const a of list) {
          if (a[0] < ie0 && a[2] > iw0 && a[1] < in0 && a[3] > is0) return true;
        }
      }
    }
    return false;
  };

  const rows = osm.slice();
  let omittedComplex = 0;
  for (const f of json.features) {
    const rings = f.geometry?.rings;
    const oid = f.attributes?.OBJECTID;
    if (!rings || rings.length === 0 || !Number.isSafeInteger(oid)) continue;
    // WNB1 supports one simple outer ring; never silently model the first ring
    // of a multi-ring building as though its holes and other parts did not exist.
    if (rings.length !== 1) { omittedComplex++; continue; }
    const ring = rings[0];
    if (!ring || ring.length < 4 || ring.length > 250) { omittedComplex++; continue; }
    if (ring[0][0] !== ring.at(-1)![0] || ring[0][1] !== ring.at(-1)![1]) { omittedComplex++; continue; }
    if (ring.some(([lo, la]) => !Number.isFinite(lo) || !Number.isFinite(la) || lo < -180 || lo > 180 || la < -90 || la > 90)) { omittedComplex++; continue; }
    const lonSpan = Math.max(...ring.map(p => p[0])) - Math.min(...ring.map(p => p[0]));
    const latSpan = Math.max(...ring.map(p => p[1])) - Math.min(...ring.map(p => p[1]));
    // Reject implausibly huge/outlier polygons before building the spatial index.
    if (lonSpan > .05 || latSpan > .05) { omittedComplex++; continue; }

    const tags: Record<string, string> = {
      building: mapOccupancyToBuildingType(f.attributes.OCC_CLS ?? undefined),
      source: 'FEMA_ORNL',
    };
    const h = f.attributes.HEIGHT;
    if (typeof h === 'number' && Number.isFinite(h) && h > 0 && h <= 600) {
      // Preserve the source numeric value, not a rounded decimetre.
      tags.height = String(h);
      tags['height:source'] = 'FEMA_ORNL';
    }

    const row: FootprintRow = [-oid, tags, ring.flatMap(([lo, la]) => [Math.round(la * 1e7), Math.round(lo * 1e7)])];
    const b = extent(row);
    if (overlapsOsm(b)) continue;
    rows.push(row);
  }

  // ArcGIS can omit features after its record limit; complex rings are omitted too.
  return { rows, added: rows.length - osm.length, capped: Boolean(json.exceededTransferLimit) || json.features.length >= 2000 || omittedComplex > 0 };
}
