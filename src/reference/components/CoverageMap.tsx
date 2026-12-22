import React, { useMemo } from 'react';
import { DecodedAdvOsmSector } from '../engine/advosmSectorEngine';
import { getGeoLayer } from '../engine/geoLayers';
import { mercY } from '../engine/viewport';
import type { GeofabrikRegionCatalog, TigerCountyCatalog } from '../engine/tigerStreets';

/**
 * Mini coverage map: shows ALL offline map assets genuinely present on disk:
 *   - Violet polygons = Geofabrik full state signed-road routing shards (CO, UT, WY)
 *   - Emerald rects = US Census TIGER/Line 2024 + CA/MX metro street chunks (203 metros)
 *   - Amber rects = Built-in HD AdvOSM sectors
 *   - Cyan rects = OTA downloaded sectors
 *   - Red dot = current position
 */
const MY_TOP = mercY(76);
const MY_BOT = mercY(-56);
const W = 1000;
const H = 500;

function proj(lon: number, lat: number): [number, number] {
  return [((lon + 180) / 360) * W, ((MY_TOP - mercY(lat)) / (MY_TOP - MY_BOT)) * H];
}

let landCache: string | null = null;
function landPath(): string {
  if (landCache) return landCache;
  const L = getGeoLayer('landLo');
  const parts: string[] = [];
  for (let r = 0; r < L.ringCount; r++) {
    const st = L.ringStart[r];
    const len = L.ringLen[r];
    for (let i = 0; i < len; i += 2) {
      const v = (st + i) * 2;
      const x = ((L.xy[v] + 180) / 360) * W;
      const y = ((MY_TOP - L.xy[v + 1]) / (MY_TOP - MY_BOT)) * H;
      parts.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`);
    }
    parts.push('Z');
  }
  landCache = parts.join('');
  return landCache;
}

interface CoverageMapProps {
  sectors: DecodedAdvOsmSector[];
  tigerCounties?: TigerCountyCatalog[];
  geofabrikRegions?: GeofabrikRegionCatalog[];
  userLat: number;
  userLon: number;
  isLight: boolean;
  version: number;
}

export const CoverageMap: React.FC<CoverageMapProps> = ({
  sectors,
  tigerCounties = [],
  geofabrikRegions = [],
  userLat,
  userLon,
  isLight,
  version,
}) => {
  const land = useMemo(() => landPath(), []);

  const view = useMemo(() => {
    // Frame North America cleanly whenever metro chunks or state shards are installed
    if (tigerCounties.length > 10 || geofabrikRegions.length > 0) {
      const [a, b] = proj(-130, 54);
      const [c, d] = proj(-64, 17);
      return { x: Math.min(a, c), y: Math.min(b, d), w: Math.abs(c - a), h: Math.abs(d - b) };
    }
    if (sectors.length === 0) return { x: 0, y: 0, w: W, h: H };
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const s of sectors) {
      const [a, b] = proj(s.bbox[1], s.bbox[2]);
      const [c, d] = proj(s.bbox[3], s.bbox[0]);
      x0 = Math.min(x0, a, c);
      y0 = Math.min(y0, b, d);
      x1 = Math.max(x1, a, c);
      y1 = Math.max(y1, b, d);
    }
    const pad = Math.max(30, (x1 - x0) * 0.25, (y1 - y0) * 0.25);
    const w = Math.max(90, x1 - x0 + pad * 2);
    const h = Math.max(60, y1 - y0 + pad * 2);
    return { x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - h / 2, w, h };
  }, [sectors, tigerCounties.length, geofabrikRegions.length, version]);

  const [ux, uy] = proj(userLon, userLat);
  const sea = isLight ? '#dbeafe' : '#0b1a2e';
  const landFill = isLight ? '#f1f5f9' : '#1e293b';

  return (
    <svg
      viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
      className="w-full h-32 rounded-lg border"
      style={{ borderColor: isLight ? '#cbd5e1' : '#334155', background: sea }}
      role="img"
      aria-label={`Downloaded map coverage: ${tigerCounties.length} metros, ${geofabrikRegions.length} state routing shards, ${sectors.length} street sectors`}
    >
      <path d={land} fill={landFill} stroke={isLight ? '#94a3b8' : '#475569'} strokeWidth={view.w / 260} />

      {/* Geofabrik state signed-road routing shards (violet) */}
      {geofabrikRegions.map((g) => {
        const [a, b] = proj(g.bbox[1], g.bbox[2]);
        const [c, d] = proj(g.bbox[3], g.bbox[0]);
        return (
          <rect
            key={`geo-${g.id}`}
            x={Math.min(a, c)}
            y={Math.min(b, d)}
            width={Math.max(view.w / 90, Math.abs(c - a))}
            height={Math.max(view.h / 90, Math.abs(d - b))}
            fill="rgba(168,85,247,0.32)"
            stroke="#c084fc"
            strokeWidth={view.w / 240}
          >
            <title>{`${g.id.toUpperCase()} Geofabrik Routing (${g.edges.toLocaleString()} edges)`}</title>
          </rect>
        );
      })}

      {/* 203 Offline Metro Street Chunks (US TIGER/Line 2024 + Toronto, Mexico City, Vancouver — emerald) */}
      {tigerCounties.map((t) => {
        const [a, b] = proj(t.bbox[1], t.bbox[2]);
        const [c, d] = proj(t.bbox[3], t.bbox[0]);
        const rw = Math.max(view.w / 105, Math.abs(c - a));
        const rh = Math.max(view.h / 75, Math.abs(d - b));
        return (
          <rect
            key={`tgr-${t.fips}`}
            x={(a + c) / 2 - rw / 2}
            y={(b + d) / 2 - rh / 2}
            width={rw}
            height={rh}
            rx={view.w / 400}
            fill={t.country && t.country !== 'US' ? 'rgba(56,189,248,0.72)' : 'rgba(16,185,129,0.72)'}
            stroke={t.country && t.country !== 'US' ? '#7dd3fc' : '#34d399'}
            strokeWidth={view.w / 420}
          >
            <title>{`${t.metro} (${t.county}) · ${t.roads.toLocaleString()} roads`}</title>
          </rect>
        );
      })}

      {/* Built-in HD (amber) & OTA downloaded (cyan) street sectors */}
      {sectors.map((s) => {
        const [a, b] = proj(s.bbox[1], s.bbox[2]);
        const [c, d] = proj(s.bbox[3], s.bbox[0]);
        const fill = s.isOta ? 'rgba(34,211,238,0.5)' : 'rgba(251,191,36,0.65)';
        const stroke = s.isOta ? '#06b6d4' : '#f59e0b';
        return (
          <rect
            key={s.id}
            x={Math.min(a, c)}
            y={Math.min(b, d)}
            width={Math.max(view.w / 110, Math.abs(c - a))}
            height={Math.max(view.h / 80, Math.abs(d - b))}
            fill={fill}
            stroke={stroke}
            strokeWidth={view.w / 240}
          >
            <title>{s.name}</title>
          </rect>
        );
      })}

      <circle cx={ux} cy={uy} r={view.w / 58} fill="#f43f5e" stroke="#ffffff" strokeWidth={view.w / 260} />
    </svg>
  );
};
