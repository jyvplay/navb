import { Info, WifiOff } from 'lucide-react';
import { GlanceNote } from './GlanceNote';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, CloudDownload, Loader2, Trash2, Upload, X } from 'lucide-react';
import { isPreparing } from '../engine/prepareRoadRoute';
import type { RoutePreparationState, RoutingPreferences } from '../engine/prepareRoadRoute';
import { compileRoadTile, storeRoadTile } from '../engine/roadNetwork';
import type { OsmElement } from '../engine/roadNetwork';
import { deleteRoutingRecord, listRoutingRecords } from '../engine/routingDatabase';
import type { RoutingMetadata } from '../engine/routingDatabase';
import { loadPreparedRoute } from '../engine/routingDatabase';
import type { ComputedRoute } from '../types/navigation';

interface Props {
  state: RoutePreparationState;
  preferences: RoutingPreferences;
  onChange: (preferences: RoutingPreferences) => void;
  onCancel: () => void;
  onOpenSaved: (route: ComputedRoute) => void;
}

export function RoutingPreparationPanel({ state, preferences, onChange, onCancel, onOpenSaved }: Props) {
  const busy = isPreparing(state);
  const [records, setRecords] = useState<RoutingMetadata[]>([]);
  const [storageMessage, setStorageMessage] = useState('');
  const [shellStatus, setShellStatus] = useState('Checking this browser for offline reopening...');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let active = true;
    const probe = async () => {
      let message: string;
      try {
        if (!('indexedDB' in window)) message = 'Offline storage unavailable in this web view. No emergency offline claim is possible.';
        else if (!('serviceWorker' in navigator) || !('caches' in window)) message = 'Offline reopening unavailable: this web view exposes no Service Worker/Cache API. Saving a route will not make the app launch offline.';
        else {
          const registration = await navigator.serviceWorker.getRegistration();
          const shell = registration?.active && navigator.serviceWorker.controller && await caches.match(registration.scope);
          const packIndex = registration?.active && await caches.match(new URL('packs/index.json', registration.scope).href);
          message = shell && packIndex
            ? 'Shell and pack index cached in this browser, not hardware-verified. Disconnect, close the page, and reopen it to test offline.'
            : 'Shell not confirmed cached yet. Reload after service-worker activation, then perform an airplane-mode reopening test.';
        }
      } catch {
        message = 'Offline reopening could not be verified in this browser. Do not rely on this page as your only map.';
      }
      if (active) setShellStatus(message);
    };
    void probe();
    return () => { active = false; };
  }, [state.stage]);
  const openSaved = async (key: string) => {
    try {
      const route = await loadPreparedRoute(key);
      if (!route?.diagnostics?.requestedFrom || !route.diagnostics.requestedTo) throw new Error('This saved record is missing its original request. Re-enter its endpoints.');
      onOpenSaved(route);
    } catch (error) { setStorageMessage(error instanceof Error ? error.message : 'Saved route could not be opened.'); }
  };
  const refresh = useCallback(() => {
    void listRoutingRecords().then(setRecords).catch(e => setStorageMessage(e instanceof Error ? e.message : 'Storage unavailable.'));
  }, []);
  useEffect(refresh, [refresh, state.stage]);
  const importRoads = async (file: File) => {
    try {
      if (file.size > 3 * 1024 * 1024) throw new Error('Import a road-only OSM JSON extract smaller than 3 MiB per file.');
      const json = JSON.parse(await file.text()) as { elements?: OsmElement[] };
      const tile = compileRoadTile(json.elements!);
      const lons = tile.nodes.map(n => n[2]), lats = tile.nodes.map(n => n[1]);
      const min = (a: number[]) => a.reduce((v, n) => Math.min(v, n), Infinity);
      const max = (a: number[]) => a.reduce((v, n) => Math.max(v, n), -Infinity);
      await storeRoadTile(`roads-import:${file.name}:${file.size}:${file.lastModified}`, [min(lons), min(lats), max(lons), max(lats)], tile);
      setStorageMessage(`Saved ${tile.ways.length} OSM roads with topology. Completeness depends on your extract.`);
      refresh();
    } catch (error) { setStorageMessage(error instanceof Error ? error.message : 'Import failed.'); }
  };
  return (
    <section aria-label="Route preparation" className="space-y-2 border-b border-zinc-700 pb-3 text-[10px]">
      <GlanceNote tone="warn" icon={<CloudDownload />} title="Save before you go">
        Live guidance uses a checked, saved detailed path. Generalized routes are labeled planning previews and cannot start live guidance.
      </GlanceNote>
      <GlanceNote tone={/^Shell and pack index cached/.test(shellStatus) ? 'ok' : 'warn'} icon={/^Shell and pack index cached/.test(shellStatus) ? <CheckCircle2 /> : <WifiOff />} title={/^Shell and pack index cached/.test(shellStatus) ? 'App cached' : 'Offline not proven'}>
        <span role="status">{shellStatus}</span>
      </GlanceNote>
      <label className="block space-y-1">
        <span className="font-bold text-zinc-300">Offline preparation</span>
        <select aria-label="Offline preparation" disabled={busy} value={preferences.mode} onChange={e => onChange({ ...preferences, mode: e.target.value as RoutingPreferences['mode'] })} className="w-full rounded border border-zinc-600 bg-zinc-950 px-1.5 py-2 text-white">
          <option value="ITINERARY">Full itinerary: path + every turn</option>
          <option value="CORRIDOR">Full itinerary + surrounding road network</option>
        </select>
      </label>
      <GlanceNote tone="info" icon={<Info />} title={preferences.mode === 'ITINERARY' ? 'Path + turns' : 'Path + roads'}>{preferences.mode === 'ITINERARY' ? 'Best for long trips. Follows the saved route offline; arbitrary detours need road-network downloads.' : 'Downloads every corridor tile first, with a 400 m margin. Bounded by device limits; never marks a partial corridor ready. Long trips need shorter legs or itinerary mode.'}</GlanceNote>
      {state.stage !== 'idle' && (
        <div role={state.stage === 'error' ? 'alert' : 'status'} aria-live="polite" className={`space-y-1.5 border-l-2 pl-2 ${state.stage === 'error' ? 'border-rose-400 text-rose-300' : 'border-emerald-400 text-emerald-300'}`}>
          <div className="flex items-start gap-1.5">
            {busy ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" /> : state.stage === 'ready' ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> : null}
            <span className="leading-relaxed">{state.message}</span>
          </div>
          {state.total > 0 && <progress aria-label="Road network download" value={state.completed} max={state.total} className="w-full accent-emerald-400" />}
          {state.bytes > 0 && <div className="font-mono text-[9px] text-zinc-400">{(state.bytes / 1024).toFixed(0)} KiB prepared{state.total ? ` / ${state.completed} of ${state.total} road tiles` : ''}</div>}
          {busy && <button onClick={onCancel} className="flex min-h-9 w-full items-center justify-center gap-1 rounded border border-zinc-600 text-zinc-200"><X className="h-3 w-3" /> Cancel preparation</button>}
        </div>
      )}
      <details className="text-zinc-400">
        <summary className="cursor-pointer py-1 font-bold text-sky-300">Services &amp; saved routing data</summary>
        <div className="mt-2 space-y-2">
          <p className="leading-relaxed text-[9px]">Public services are for light interactive use, have no SLA, and receive your endpoints. Production deployments need licensed or self-hosted services with CORS enabled. Car and walking endpoints must use the correct server-side profiles.</p>
          {([['routerUrl', 'Car OSRM route endpoint', 'https://your-server/route/v1/driving'], ['footRouterUrl', 'Foot OSRM route endpoint', 'https://your-foot-server/route/v1/foot'], ['roadUrl', 'Overpass endpoint (required for bulk)', 'https://your-server/api/interpreter']] as const).map(([key, title, placeholder]) => (
            <label key={key} className="block space-y-1"><span>{title}</span><input aria-label={title} type="url" value={preferences[key]} disabled={busy} onChange={e => onChange({ ...preferences, [key]: e.target.value.trim() })} placeholder={placeholder} className="w-full rounded border border-zinc-700 bg-zinc-950 px-1.5 py-1.5 text-[9px] text-white" /></label>
          ))}
          <div className="flex items-center justify-between"><span>{records.filter(r => r.kind === 'route').length} routes / {records.filter(r => r.kind === 'roads').length} road packs</span><span>{(records.reduce((n, r) => n + r.bytes, 0) / 1048576).toFixed(1)} / 64 MiB</span></div>
          <button disabled={busy} onClick={() => input.current?.click()} className="flex min-h-9 w-full items-center justify-center gap-1 rounded border border-zinc-600 text-white"><Upload className="h-3 w-3" /> Import OSM roads (.json)</button>
          <input ref={input} aria-label="Import OSM roads" className="hidden" type="file" accept=".json,application/json" onChange={e => { const file = e.target.files?.[0]; if (file) void importRoads(file); e.target.value = ''; }} />
          {storageMessage && <p role="status" className="text-[9px] leading-relaxed text-amber-300">{storageMessage}</p>}
          <div className="max-h-32 divide-y divide-zinc-800 overflow-y-auto">
            {records.map(record => <div key={record.key} className="flex items-center gap-1 py-1"><div className="min-w-0 flex-1 break-all text-[8px]">{record.kind === 'route' ? <button disabled={busy} aria-label={`Open saved route to ${record.label || 'destination'}`} onClick={() => void openSaved(record.key)} className="min-h-9 w-full text-left text-sky-300 underline">{record.label || 'Saved road itinerary'}</button> : <span>Roads: {record.key.replace(/^roads-v1:/, '')}</span>}<br />{new Date(record.savedAt).toLocaleDateString()} / {(record.bytes / 1024).toFixed(0)} KiB</div><button aria-label={`Delete ${record.key}`} disabled={busy} onClick={() => { void deleteRoutingRecord(record.key).then(refresh).catch(e => setStorageMessage(String(e))); }} className="flex h-9 w-9 shrink-0 items-center justify-center rounded text-rose-300 hover:bg-zinc-800"><Trash2 className="h-3.5 w-3.5" /></button></div>)}
          </div>
          <p className="text-[8px]">OSM data: <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="underline">OpenStreetMap contributors (ODbL)</a>. <a href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noreferrer" className="underline">Fix map data</a>. Map names are never invented when the source has none.</p>
        </div>
      </details>
    </section>
  );
}