import React, { useEffect, useMemo, useState } from 'react';
import { CloudDownload, Crosshair, Globe2, Link2, Pause, Play, Route as RouteIcon, Search, Trash2, X } from 'lucide-react';
import { REGION_CATALOG, RegionDef } from '../data/regionCatalog';
import { searchPlacesEverywhere } from '../engine/geocoder';
import {
  cancelJob,
  deleteJob,
  DownloadJob,
  DownloaderState,
  enqueueBBox,
  enqueueForwardRouteCorridor,
  enqueueRegion,
  estimateBBox,
  loadDownloadJobs,
  pauseDownloads,
  resumeDownloads,
  setSectorsChangedHandler,
  subscribeDownloads,
} from '../engine/regionDownloader';
import { ComputedRoute, GeocodedPlace } from '../types/navigation';

interface RegionDownloadPanelProps {
  isLight: boolean;
  here: { lat: number; lon: number } | null;
  activeRoute?: ComputedRoute | null;
  progressKm?: number;
  lookaheadMiles?: number;
  onDownloadCustomUrl?: (url: string, label?: string) => Promise<void>;
  onSectorsChanged: () => void;
}

const KIND_LABEL: Record<RegionDef['kind'], string> = {
  CITY: 'City',
  AREA: 'Area',
  STATE: 'State',
  COUNTRY: 'Country',
};

function jobProgress(j: DownloadJob): { done: number; total: number; fail: number } {
  let done = 0;
  let fail = 0;
  for (const t of j.tiles) {
    if (t.state === 'done' || t.state === 'skip') done++;
    if (t.state === 'fail') fail++;
  }
  return { done, total: j.tiles.length, fail };
}

export const RegionDownloadPanel: React.FC<RegionDownloadPanelProps> = ({
  isLight,
  here,
  activeRoute,
  progressKm = 0,
  lookaheadMiles = 10,
  onDownloadCustomUrl,
  onSectorsChanged,
}) => {
  const [state, setState] = useState<DownloaderState>({ jobs: [], activeId: null, message: 'Ready', lastTileMs: 0 });
  const [query, setQuery] = useState('');
  const [worldHits, setWorldHits] = useState<GeocodedPlace[]>([]);
  const [searchingWorld, setSearchingWorld] = useState(false);
  const [customUrl, setCustomUrl] = useState('');
  const [customLabel, setCustomLabel] = useState('');
  const [urlBusy, setUrlBusy] = useState(false);
  const [urlMsg, setUrlMsg] = useState('');

  useEffect(() => {
    setSectorsChangedHandler(onSectorsChanged);
    void loadDownloadJobs();
    return subscribeDownloads(setState);
  }, [onSectorsChanged]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setWorldHits([]);
      return;
    }
    const ctl = new AbortController();
    setSearchingWorld(true);
    const id = window.setTimeout(() => {
      void searchPlacesEverywhere(q, { biasLat: here?.lat, biasLon: here?.lon, limit: 6, signal: ctl.signal })
        .then((res) => setWorldHits(res))
        .catch(() => undefined)
        .finally(() => setSearchingWorld(false));
    }, 320);
    return () => {
      ctl.abort();
      window.clearTimeout(id);
    };
  }, [query, here?.lat, here?.lon]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    return REGION_CATALOG.filter((r) => !q || r.name.toLowerCase().includes(q) || r.group.toLowerCase().includes(q)).slice(0, 20);
  }, [query]);

  const card = isLight ? 'bg-white border-slate-200 text-slate-900' : 'bg-zinc-900/80 border-zinc-800 text-zinc-100';
  const muted = isLight ? 'text-slate-500' : 'text-zinc-400';
  const btn = isLight ? 'bg-slate-100 border-slate-300 text-slate-800' : 'bg-zinc-950 border-zinc-700 text-zinc-200';

  const downloadHere = () => {
    if (!here) return;
    const d = 0.06;
    const cos = Math.max(0.3, Math.cos((here.lat * Math.PI) / 180));
    enqueueBBox(`here-${here.lat.toFixed(2)}-${here.lon.toFixed(2)}`, `My area (${here.lat.toFixed(3)}, ${here.lon.toFixed(3)})`, [
      here.lon - d / cos,
      here.lat - d,
      here.lon + d / cos,
      here.lat + d,
    ]);
  };

  const queueCitiesAndAreas = () => {
    for (const r of REGION_CATALOG) if (r.kind === 'CITY' || r.kind === 'AREA') enqueueRegion(r);
  };

  const active = state.jobs.find((j) => j.id === state.activeId) ?? null;

  return (
    <div className="space-y-2">
      {/* One-tap actions */}
      <div className={`p-2 rounded-lg border space-y-1.5 ${card}`}>
        <div className="text-[10.5px] font-extrabold text-cyan-500 flex items-center gap-1">
          <CloudDownload className="w-3.5 h-3.5" />
          <span>DOWNLOAD MAPS</span>
        </div>
        <div className={`text-[9.5px] leading-snug ${muted}`}>
          Request a bounded area while connected. Saved tiles may be available offline where the browser supports persistent storage; watchOS behavior is not verified. Interrupted jobs can resume.
        </div>
        <div className="grid grid-cols-2 gap-1">
          <button
            disabled={!here}
            onClick={downloadHere}
            className="py-1.5 rounded bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-black text-[10px] font-extrabold flex items-center justify-center gap-1"
          >
            <Crosshair className="w-3 h-3" />
            <span>Download My Area</span>
          </button>
          <button
            onClick={queueCitiesAndAreas}
            className="py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-black text-[10px] font-extrabold"
          >
            Queue Catalog Cities
          </button>
        </div>
        {activeRoute && activeRoute.pointCount >= 2 && (
          <button
            onClick={() => {
              enqueueForwardRouteCorridor(activeRoute, progressKm, lookaheadMiles * 1.60934, `Fwd: ${activeRoute.destLabel || 'Route'}`);
            }}
            className="w-full py-1.5 rounded bg-emerald-500 hover:bg-emerald-400 text-black text-[10px] font-extrabold flex items-center justify-center gap-1"
          >
            <RouteIcon className="w-3 h-3" />
            <span>Predownload Forward Route (+{lookaheadMiles} mi ahead)</span>
          </button>
        )}
        <div className="relative">
          <Search className={`w-3 h-3 absolute left-2 top-2 ${muted}`} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Type ANY city, town, state, country, or lat,lon"
            className={`w-full rounded pl-6 pr-2 py-1 text-[10px] border ${
              isLight ? 'bg-slate-100 border-slate-300 text-slate-900' : 'bg-zinc-950 border-zinc-700 text-white'
            }`}
          />
        </div>
        <div className={`text-[9px] font-mono ${muted}`}>
          {searchingWorld ? 'Searching worldwide OSM places…' : state.message}
        </div>
      </div>

      {/* Custom Map Link Download */}
      {onDownloadCustomUrl && (
        <div className={`p-2 rounded-lg border space-y-1 ${card}`}>
          <div className="text-[9.5px] font-extrabold text-sky-400 flex items-center gap-1">
            <Link2 className="w-3 h-3" />
            <span>CUSTOM MAP URL (OSM / GeoJSON / AdvOSM)</span>
          </div>
          <input
            value={customUrl}
            onChange={(e) => setCustomUrl(e.target.value)}
            placeholder="https://… (.json / geojson / OSM 0.6 bbox link)"
            className={`w-full rounded px-2 py-1 text-[9.5px] border font-mono ${
              isLight ? 'bg-slate-100 border-slate-300 text-slate-900' : 'bg-zinc-950 border-zinc-700 text-white'
            }`}
          />
          <div className="flex gap-1">
            <input
              value={customLabel}
              onChange={(e) => setCustomLabel(e.target.value)}
              placeholder="Optional pack label"
              className={`flex-1 rounded px-2 py-1 text-[9.5px] border ${
                isLight ? 'bg-slate-100 border-slate-300 text-slate-900' : 'bg-zinc-950 border-zinc-700 text-white'
              }`}
            />
            <button
              disabled={urlBusy || !customUrl.trim()}
              onClick={async () => {
                setUrlBusy(true);
                setUrlMsg('Fetching map link…');
                try {
                  await onDownloadCustomUrl(customUrl.trim(), customLabel.trim() || undefined);
                  setUrlMsg('Saved offline to watch database.');
                  setCustomUrl('');
                  onSectorsChanged();
                } catch (err) {
                  setUrlMsg(err instanceof Error ? err.message : 'Download failed');
                } finally {
                  setUrlBusy(false);
                }
              }}
              className="px-2.5 py-1 rounded bg-sky-500 hover:bg-sky-400 disabled:opacity-40 text-black text-[9.5px] font-extrabold shrink-0"
            >
              {urlBusy ? 'Wait…' : 'Fetch'}
            </button>
          </div>
          {urlMsg && <div className={`text-[8.5px] font-mono ${muted}`}>{urlMsg}</div>}
        </div>
      )}

      {/* Worldwide Geocoded City Downloads */}
      {worldHits.length > 0 && (
        <div className="space-y-1">
          <div className={`text-[8.5px] font-bold uppercase flex items-center gap-1 ${muted}`}>
            <Globe2 className="w-3 h-3 text-sky-400" />
            <span>Any City / Area Matches</span>
          </div>
          {worldHits.map((pl) => {
            const d = 0.055;
            const cos = Math.max(0.3, Math.cos((pl.lat * Math.PI) / 180));
            const box: [number, number, number, number] = pl.bbox &&
              Math.abs(pl.bbox[2] - pl.bbox[0]) < 0.35 &&
              Math.abs(pl.bbox[3] - pl.bbox[1]) < 0.35
              ? pl.bbox
              : [pl.lon - d / cos, pl.lat - d, pl.lon + d / cos, pl.lat + d];
            const est = estimateBBox(box);
            return (
              <div key={pl.id} className={`p-1.5 rounded-lg border flex items-center justify-between gap-1.5 ${card}`}>
                <div className="min-w-0 flex-1">
                  <div className="text-[10px] font-bold leading-tight no-trunc">{pl.name}</div>
                  <div className={`text-[8px] font-mono leading-tight no-trunc ${muted}`}>
                    {pl.subtitle} • {est.tiles} tiles (~{est.mb} MB)
                  </div>
                </div>
                <button
                  onClick={() => enqueueBBox(`city-${pl.id}`, pl.name, box)}
                  className="shrink-0 px-2 py-1 rounded bg-sky-500 hover:bg-sky-400 text-black text-[9.5px] font-extrabold"
                >
                  GET
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Catalog */}
      <div className="space-y-1">
        {results.map((r) => {
          const est = estimateBBox(r.bbox);
          return (
            <div key={r.id} className={`p-1.5 rounded-lg border flex items-center justify-between gap-1.5 ${card}`}>
              <div className="min-w-0 flex-1">
                <div className="text-[10px] font-bold leading-tight">{r.name}</div>
                <div className={`text-[8.5px] font-mono leading-tight ${muted}`}>
                  {KIND_LABEL[r.kind]} • {est.tiles} tiles • ~{est.minutes} min • ~{est.mb} MB
                </div>
              </div>
              <button
                onClick={() => enqueueRegion(r)}
                className="shrink-0 px-2 py-1 rounded bg-emerald-500 hover:bg-emerald-400 text-black text-[9.5px] font-extrabold"
              >
                GET
              </button>
            </div>
          );
        })}
      </div>

      {/* Queue & progress */}
      {state.jobs.length > 0 && (
        <div className="space-y-1">
          <div className={`text-[9.5px] font-bold uppercase ${muted}`}>Downloads ({state.jobs.length})</div>
          {state.jobs.map((j) => {
            const p = jobProgress(j);
            const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
            const isActive = active?.id === j.id;
            return (
              <div key={j.id} className={`p-1.5 rounded-lg border space-y-1 ${card}`}>
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[10px] font-bold leading-tight">{j.name}</span>
                  <span className={`text-[8.5px] font-mono font-extrabold shrink-0 ${
                    j.status === 'done' ? 'text-emerald-500' : j.status === 'running' ? 'text-sky-500' : muted
                  }`}>
                    {j.status.toUpperCase()}
                  </span>
                </div>
                <div className={`h-1.5 rounded-full overflow-hidden ${isLight ? 'bg-slate-200' : 'bg-zinc-800'}`}>
                  <div className="h-full bg-cyan-400 transition-[width] duration-300" style={{ width: `${pct}%` }} />
                </div>
                <div className={`text-[8.5px] font-mono ${muted}`}>
                  {p.done}/{p.total} tiles{p.fail ? ` • ${p.fail} failed` : ''}
                  {isActive ? ` • ${state.lastTileMs} ms/tile` : ''}
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {j.status === 'running' && (
                    <button onClick={pauseDownloads} className={`py-1 rounded border text-[9px] font-bold flex items-center justify-center gap-0.5 ${btn}`}>
                      <Pause className="w-2.5 h-2.5" /> Pause
                    </button>
                  )}
                  {(j.status === 'paused' || j.status === 'cancelled') && (
                    <button onClick={() => resumeDownloads(j.id)} className="py-1 rounded bg-emerald-500 text-black text-[9px] font-bold flex items-center justify-center gap-0.5">
                      <Play className="w-2.5 h-2.5" /> Resume
                    </button>
                  )}
                  {(j.status === 'queued' || j.status === 'running') && (
                    <button onClick={() => cancelJob(j.id)} className={`py-1 rounded border text-[9px] font-bold flex items-center justify-center gap-0.5 ${btn}`}>
                      <X className="w-2.5 h-2.5" /> Stop
                    </button>
                  )}
                  <button onClick={() => void deleteJob(j.id)} className="py-1 rounded bg-rose-600/20 text-rose-500 text-[9px] font-bold flex items-center justify-center gap-0.5">
                    <Trash2 className="w-2.5 h-2.5" /> Delete
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

/** Enqueue helper used by other screens (e.g. a region picked from the coverage map). */
export function queueRegionById(id: string): void {
  const r = REGION_CATALOG.find((x) => x.id === id);
  if (r) enqueueRegion(r);
}
