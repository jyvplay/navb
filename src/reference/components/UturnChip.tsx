'use client';

import { memo, useMemo } from 'react';
import type { MedianCrossoverRecord } from '../engine/medianCrossoverParser';

/** How far ahead (straight-line, metres) an emergency opening is announced. */
export const UTURN_LOOKAHEAD_M = 3000;
/** Only openings inside this cone around the heading are announced (the median is ahead, not behind). */
export const UTURN_CONE_DEG = 60;

const M_PER_DEG = 111_320;

/** Nearest announced opening ahead of the vehicle, or null. Pure; exported for the UI and tests. */
export function nextUturnAhead(
  crossovers: MedianCrossoverRecord[],
  lat: number,
  lon: number,
  headingDeg: number
): { record: MedianCrossoverRecord; distM: number; offsetDeg: number } | null {
  if (!crossovers.length || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const cos = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  let best: { record: MedianCrossoverRecord; distM: number; offsetDeg: number } | null = null;
  for (const record of crossovers) {
    const dN = (record.lat - lat) * M_PER_DEG;
    const dE = (record.lon - lon) * M_PER_DEG * cos;
    const distM = Math.hypot(dN, dE);
    if (distM < 5 || distM > UTURN_LOOKAHEAD_M) continue;
    const bearing = (Math.atan2(dE, dN) * 180) / Math.PI;
    const offsetDeg = Math.abs(((bearing - headingDeg + 540) % 360) - 180);
    if (offsetDeg > UTURN_CONE_DEG) continue;
    if (!best || distM < best.distM) best = { record, distM, offsetDeg };
  }
  return best;
}

/**
 * Persistent nav cue: "U-TURN 0.6 mi · I 25 MM 183". Every label states its provenance: OSM-tagged openings are
 * shown as OSM; aerial detections are always labelled as unverified candidates. Emergency / official use only.
 */
export const UturnChip = memo(function UturnChip({
  crossovers,
  lat,
  lon,
  headingDeg,
}: {
  crossovers: MedianCrossoverRecord[];
  lat: number;
  lon: number;
  headingDeg: number;
}) {
  const hit = useMemo(() => nextUturnAhead(crossovers, lat, lon, headingDeg), [crossovers, lat, lon, headingDeg]);
  if (!hit) return null;
  const { record, distM } = hit;
  const mi = distM / 1609.344;
  const dist = mi < 0.1 ? '<0.1' : mi.toFixed(1);
  const mm = record.mileMarker !== null && record.mileMarker !== undefined ? ` MM ${record.mileMarker}` : '';
  const provenance = record.verified ? 'OSM' : 'aerial est.';
  return (
    <div
      role="status"
      aria-label={`Emergency U-turn median ${dist} miles ahead. Official use only.`}
      className="mx-auto mb-1 flex w-fit max-w-full items-center gap-1 rounded-full border border-amber-400/80 bg-amber-950/90 px-2 py-0.5 text-[10px] font-black tracking-wide text-amber-300 shadow"
      data-uturn-ahead
      data-source={record.verified ? 'OSM_TAGGED' : 'AERIAL_VISUAL_CANDIDATE'}
    >
      <span aria-hidden="true">↶</span>
      <span>U-TURN {dist} mi</span>
      <span className="truncate font-semibold text-amber-200/90">
        · {record.highwayRef}
        {mm}
      </span>
      <span className="rounded bg-amber-400/20 px-1 text-[8px] font-bold uppercase text-amber-200">{provenance}</span>
    </div>
  );
});
