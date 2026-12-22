import { NetworkStatus } from './NetworkStatus';
import { civicManifest, pharmacy24Manifest, museumsManifest } from '../engine/civicPlaces';
import { AutoDownloadPanel } from './AutoDownloadPanel';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Search, Download, MapPin, ArrowUpRight, Check, Trash2, Layers, HardDrive, ShieldCheck, ChevronDown, LoaderCircle, LocateFixed } from 'lucide-react';
import { CITY_SECTOR_INDEX, type CitySectorIndexEntry } from '../data/geo/cityMainStreets.generated';
import { neighborhoods, type Neighborhood } from '../engine/neighborhoodBuildings';
import { hasUnverifiedGoldenApproach } from '../engine/routingSupport';
import { OFFLINE_CORRIDORS } from '../data/offlineCorridors';
import { stateMapPart, type PrsIndexEntry } from '../engine/prisecGraph';
import { buildTripPreflightPlan } from '../engine/preflightPlanner';
import { areaItem, structureCellItem, formatBytes, saveMap, savedMaps, removeMap, verifySavedFiles, uniqueSavedBytes, type Receipt, type LibraryItem } from '../engine/deviceLibrary';
type County = { fips: string; availability?: string; metro: string; county: string; state?: string; liveFile?: string; installed?: boolean; file?: string; sha256?: string; bytes?: number; tigerYear?: number };
type StructureSeed = { path: string; city: string; cell: string; lat: number; lon: number; buildings: number; limited: boolean; source: string; fetchedAt: string };
type Tab = LibraryItem['kind'] | 'Saved';

export function FieldLibrary({ compact = false, onInspect }: { compact?: boolean; onInspect?: (id: string) => void }) {
  const [stateSelection, setStateSelection] = useState<string[]>([]);
  const [catalogVersion, setCatalogVersion] = useState(0);
  const [cityCatalog, setCityCatalog] = useState<CitySectorIndexEntry[]>(CITY_SECTOR_INDEX);
  const [items, setItems] = useState<LibraryItem[]>([]), [group, setGroup] = useState<Tab>('Routing'), [q, setQ] = useState(''), [limit, setLimit] = useState(compact ? 6 : 9);
  const [saved, setSaved] = useState<Receipt[]>([]), [busy, setBusy] = useState(''), [msg, setMsg] = useState(''), [retained, setRetained] = useState(false), [ready, setReady] = useState(false), [open, setOpen] = useState('');
  const [lat, setLat] = useState(''), [lon, setLon] = useState(''), [prepared, setPrepared] = useState<LibraryItem | null>(null);
  const [areasCatalog, setAreasCatalog] = useState<Neighborhood[]>([]);
  const [prisecCatalog, setPrisecCatalog] = useState<PrsIndexEntry[]>([]);
  const [preflightFrom, setPreflightFrom] = useState('39.7557,-105.2207');
  const [preflightTo, setPreflightTo] = useState('39.7392,-104.9903');
  const [storageSupported, setStorageSupported] = useState<boolean | null>(null);
  const [tigerAudit, setTigerAudit] = useState<{ hostedCounties?: number; countySourceDirectory?: number; sourceLineFeatures?: number; counties?: { hosted: number; catalog: number }; carRoadKm?: number; coverage?: { countyFilesPct: number } } | null>(null);
  useEffect(() => {
    let live = true;
    fetch('/tiger/national-audit.json').then((r) => (r.ok ? r.json() : null)).then((d) => { if (live && (d?.counties || typeof d?.hostedCounties === 'number')) setTigerAudit(d); }).catch(() => {});
    return () => { live = false; };
  }, []);
  const abort = useRef<AbortController | null>(null);
  const refresh = useCallback(() => {
    void savedMaps().then(setSaved).catch(() => setMsg('Cache Storage unavailable on this browser.'));
    const supported = typeof caches !== 'undefined' && 'serviceWorker' in navigator && Boolean(globalThis.crypto?.subtle);
    setStorageSupported(supported);
    setReady(Boolean(supported && navigator.serviceWorker?.controller));
    void navigator.storage?.persisted?.().then(setRetained).catch(() => {});
  }, []);
  useEffect(() => {
    let active = true;
    void Promise.all([neighborhoods(), fetch('/tiger/index.json').then(r => r.json()), fetch('/routing/index.json').then(r => r.json()), fetch('/structure-cells/index.json').then(r => r.ok ? r.json() : {cells: []}).catch(() => ({cells: []})), fetch('/prisec/index.json').then(r => r.ok ? r.json() : {states: []}).catch(() => ({states: []})), fetch('/hosted-assets.json').then(r => r.ok ? r.json() : {paths: []}).catch(() => ({paths: []})), fetch('/city/index.json', { cache: 'no-store' }).then(async r => r.ok ? await r.json() as { sectors?: CitySectorIndexEntry[] } : { sectors: undefined }).catch(() => ({ sectors: undefined }))]).then(async ([areas, t, r, seed, prisec, hosted, city]) => {
      const [civic, rx24, museums] = await Promise.all([civicManifest(), pharmacy24Manifest(), museumsManifest()]);
      if (!active) return;
      const available = new Set<string>(hosted.paths ?? []);
      const cityEntries: CitySectorIndexEntry[] = Array.isArray(city.sectors) ? city.sectors : CITY_SECTOR_INDEX;
      setCityCatalog(cityEntries);
      setAreasCatalog(areas);
      setPrisecCatalog(((prisec.states ?? []) as PrsIndexEntry[]).filter(s => available.has(s.file)));
      const areaById = new Map(areas.map(a => [a.id, areaItem(a)]));
      setItems([
        ...areaById.values(),
        ...(rx24 && available.has(rx24.path) ? [{ id: rx24.id, label: 'North America 24-hour pharmacies', place: `${rx24.records.toLocaleString()} mapped 24/7 pharmacies · ${rx24.withTaggedAddress.toLocaleString()} tagged addresses`, kind: 'Places' as const,
          detail: `${rx24.note} Source snapshot ${rx24.sourceDataAt ?? 'unknown'}; retrieved ${rx24.retrievedAt}. ${formatBytes(rx24.bytes)}; dedicated compact address directory downloaded separately from road data.`,
          parts: [{ url: `${rx24.path}?sha256=${rx24.sha256}`, bytes: rx24.bytes, sha: rx24.sha256 }] }] : []),
        ...(museums && available.has(museums.path) ? [{ id: museums.id, label: 'North America art, history & science museums', place: `${museums.records.toLocaleString()} mapped museums & galleries · ${museums.withTaggedAddress.toLocaleString()} tagged addresses`, kind: 'Places' as const,
          detail: `${museums.note} Snapshot ${museums.sourceDataAt ?? 'unknown'}; retrieved ${museums.retrievedAt}. ${formatBytes(museums.bytes)}; separate checksum-verified museum/address directory.`,
          parts: [{ url: `${museums.path}?sha256=${museums.sha256}`, bytes: museums.bytes, sha: museums.sha256 }] }] : []),
        ...(civic && available.has(civic.path) ? [{ id: civic.id, label: 'US city & town halls', place: `${civic.records.toLocaleString()} mapped places · ${civic.withTaggedAddress.toLocaleString()} tagged addresses`, kind: 'Places' as const,
          detail: `${civic.note} Source snapshot ${civic.sourceDataAt ?? 'unknown'}; retrieved ${civic.retrievedAt}. ${formatBytes(civic.bytes)}; downloaded separately from road data.`,
          parts: [{ url: `${civic.path}?sha256=${civic.sha256}`, bytes: civic.bytes, sha: civic.sha256 }] }] : []),
        ...OFFLINE_CORRIDORS.flatMap(c => {
          const parts = c.shards.map(id => areaById.get(id));
          return parts.every(p => p !== undefined) ? [{ id: `corridor:${c.id}`, label: c.title, place: c.place, kind: 'Local corridors' as const,
            detail: `${parts.length} bounded OSM excerpts. ${hasUnverifiedGoldenApproach(c.shards) ? 'Historic junction-snapped playback; live guidance unavailable.' : c.localOnly ? 'Recomputes using only unnumbered mapped local streets.' : 'Detailed path preview only. Port access, official crossing rules and closures are not verified.'} Saves shared files once.`,
            parts: parts.flatMap(p => p.parts) }] : [];
        }),
        ...cityEntries.filter(c => c.installed && c.asset.sha256 && available.has(c.asset.path)).map(c => ({
          id: `arterials:${c.id}`, label: c.name, place: 'OSM main-street window · bounded', kind: 'Main streets' as const,
          detail: `${c.roads.toLocaleString()} mapped way records in the source window. SHA-256 checked on save. No claim of complete turn restrictions; use the Routing tab for detailed excerpts.`,
          parts: [{ url: `${c.asset.path}?sha256=${c.asset.sha256}`, sha: c.asset.sha256, bytes: c.asset.bytes }],
        })),
        ...((seed.cells ?? []) as StructureSeed[]).filter(c => available.has(c.path)).map(c => {
          const item = structureCellItem(c.lat, c.lon);
          return { ...item, label: `${c.city} · 3D`, place: 'Footprint grid cell · source availability varies', detail: `${item.detail} ${c.buildings} source footprints · ${c.source}${c.limited ? ' · partial source result' : ''} · fetched ${String(c.fetchedAt || '').slice(0,10)}.` };
        }),
        ...(t.counties as County[]).filter(c => c.liveFile || (c.installed && c.file && c.sha256)).map(c => ({ id: c.fips, label: c.county, place: c.metro === c.county ? c.state || 'US' : `${c.metro} · ${c.state}`, kind: 'Counties' as const, detail: c.installed && c.file && c.sha256 ? `Bundled TGR2 (SHA-256 verified, ${Math.round((c.bytes || 0) / 1024)} KB) · Census ${c.tigerYear ?? 'vintage not recorded'} · display & street search; not turn-by-turn routing.` : 'Census 2024, compiled live on save · display & street search; not turn-by-turn routing.', parts: c.installed && c.file && c.sha256 ? [{ url: `${c.file}?sha256=${c.sha256}`, bytes: c.bytes, sha: c.sha256 }] : [{ url: c.liveFile! }] })),
        ...r.regions.filter((s: { addrFile?: string; addrBytes?: number; addrSha256?: string }) => s.addrFile && s.addrSha256 && available.has(`/routing/${s.addrFile}`)).map((s: { id: string; addrFile: string; addrBytes: number; addrSha256: string; addrCount?: number; country?: string }) => ({
          id: `addresses:${s.id}`, label: s.id.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') + ' addresses', place: `${(s.addrCount ?? 0).toLocaleString()} exact OSM tagged address nodes · ${s.country ?? 'regional'}`, kind: 'Addresses' as const,
          detail: 'Exact WNA1 address book, saved separately from roads. Original node IDs, house numbers, street names and coordinates are retained. No range interpolation. These are mapped points, not verified entrances; a connected road graph is also needed for an offline route.',
          parts: [{ url: `/routing/${s.addrFile}?sha256=${s.addrSha256}`, bytes: s.addrBytes, sha: s.addrSha256 }],
        })),
        ...r.regions.filter((s: { scope?: string }) => s.scope !== 'neighborhood' && s.scope !== 'poi-index').map((s: { id: string; scope?: string; tier?: string; parentRegion?: string; country?: string; poiFile?: string; poiSha256?: string; poiBytes?: number; poiCount?: number; peakEstimate?: number; file?: string; bytes?: number; sha256?: string; addrFile?: string; addrSha256?: string; addrBytes?: number; addrRangeFile?: string; addrRangeSha256?: string; addrRangeBytes?: number; addrRangeSavingsPct?: number; installed?: boolean; regionName?: string; bbox?: number[] }) => {
          const graph = s.file && s.sha256 ? { url: `/routing/${s.file}?sha256=${s.sha256}`, sha: s.sha256, bytes: s.bytes } : undefined;
          const hosted = !!(graph && s.installed && available.has(`/routing/${s.file}`));
          // Navigation saves exact WNA1 node addresses, never interpolated WNR1 ranges.
          const useRangeAddr = false;
          const chosenAddrFile = useRangeAddr ? s.addrRangeFile : s.addrFile;
          const chosenAddrSha = useRangeAddr ? s.addrRangeSha256 : s.addrSha256;
          const chosenAddrBytes = useRangeAddr ? s.addrRangeBytes : s.addrBytes;
          const includeAddr = chosenAddrFile && chosenAddrSha && (!hosted || available.has(`/routing/${chosenAddrFile}`));
          const title = (id: string) => id.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
          const backbone = s.scope === 'backbone';
          const poiPart = s.poiFile && s.poiSha256 && (!hosted || available.has(`/routing/${s.poiFile}`)) ? [{ url: `/routing/${s.poiFile}?sha256=${s.poiSha256}`, sha: s.poiSha256, bytes: s.poiBytes }] : [];
          return { id: s.id, label: s.regionName ? `${s.regionName}${backbone ? ' highways' : ''}` : backbone ? `${title(s.parentRegion ?? s.id)} highways` : title(s.id),
            place: hosted ? (backbone ? `Highway backbone · ${s.country ?? ''} · ${(s.poiCount ?? 0).toLocaleString()} places` : s.scope === 'subregion' ? `Bounded Geofabrik OSM · ${s.country ?? 'region'} · Compact routing pack` : `Hosted Geofabrik OSM · ${s.country ?? 'region'} · Save for offline${s.addrRangeSavingsPct ? ` · WNR1 range index is interpolated, not exact` : ''}`) : `Archived regional source receipt · ${s.country ?? 'region'}`, kind: (s.tier === 'watch-cell' ? 'Watch cells' : 'State index') as LibraryItem['kind'], importOnly: !hosted,
            detail: hosted ? `${backbone ? 'Numbered highways, state/provincial routes and ref’d county roads with names, one-ways and simple turn restrictions; local streets are not included. Also saves tagged colleges, bars/clubs, places of worship, high schools, shopping malls, named parks, RV parks, campsites and auto-repair shops (new classes only where the pack lists them). ' : ''}${s.scope === 'subregion' ? `Estimated peak graph use ${((s.peakEstimate ?? 0) / 1048576).toFixed(1)} MiB, not measured device RAM. ` : ''}${s.bbox ? `Bounds S/W/N/E: ${s.bbox.map(n => n.toFixed(4)).join(', ')}. ` : ''}${s.tier === 'watch-cell' ? 'Exact parent-graph partition; whole ways overlap cells and restriction-target closure is retained. This does not add missing roads. ' : ''}SHA-256 checked when saved. Mapped road geometry and represented restrictions only; live closures are not verified. Device route budgets apply.` : 'Not hosted here. A matching supported graph can be imported; the catalogue alone gives no coverage.',
            parts: graph ? [graph, ...(includeAddr ? [{ url: `/routing/${chosenAddrFile}?sha256=${chosenAddrSha}`, sha: chosenAddrSha, bytes: chosenAddrBytes }] : []), ...poiPart] : [] };
        }).sort((x: LibraryItem, y: LibraryItem) => Number(x.importOnly) - Number(y.importOnly)),
        ...((prisec.states ?? []) as PrsIndexEntry[]).filter(s => available.has(s.file)).map(s => ({ id: `prisec:${s.state}`, label: `${s.state} state routes`, place: `Census TIGER/Line ${s.tigerYear ?? '(vintage not recorded)'} PRISECROADS`, kind: 'State routes' as const, detail: `${s.edges.toLocaleString()} source edges · ${s.km.toLocaleString()} km · Interstate/US/state/county source classifications. SHA-256 checked on save. Planning previews only: no verified one-ways, turn restrictions, lanes or closures.`, parts: [stateMapPart(s)] })),
      ]);
    }).catch(() => setMsg('The map catalog could not be loaded. Reconnect to open it for the first time.'));
    refresh(); navigator.serviceWorker?.addEventListener('controllerchange', refresh); window.addEventListener('watchnav-library-change', refresh);
    return () => { active = false; abort.current?.abort(); window.removeEventListener('watchnav-library-change', refresh); navigator.serviceWorker?.removeEventListener('controllerchange', refresh); };
  }, [refresh, catalogVersion]);
  const ids = useMemo(() => new Set(saved.map(r => r.id)), [saved]);
  // Arbitrary structure cells are reconstructed from their saved receipt after a cold restart.
  const allItems = useMemo(() => {
    const known = new Set(items.map(item => item.id));
    const extra: LibraryItem[] = saved.filter(r => r.kind && !known.has(r.id)).map(r => ({ id: r.id, label: r.label, place: r.place || 'Previously saved', detail: r.detail || 'Saved snapshot; current catalog may differ.', kind: r.kind!, parts: r.parts }));
    if (prepared && !extra.some(i => i.id === prepared.id)) extra.unshift(prepared);
    return [...extra, ...items.filter(item => !extra.some(e => e.id === item.id))];
  }, [saved, prepared, items]);
  const matches = useMemo(() => allItems.filter(i => (group === 'Saved' ? ids.has(i.id) : i.kind === group) && `${i.label} ${i.place} ${i.id} ${i.city?.abbr || ''}`.toLowerCase().includes(q.toLowerCase().trim())), [allItems, group, ids, q]);
  async function save(item: LibraryItem) {
    if (abort.current) return;
    const a = new AbortController(); abort.current = a; setBusy(item.id);
    try {
      const r = await saveMap(item, a.signal, setMsg);
      setMsg(`${item.label} saved · ${formatBytes(r.bytes)} verified${r.parts.some(p => p.limited) ? ' · partial source result: some structures may be missing.' : ''}`);
      refresh();
    } catch (e) { setMsg(a.signal.aborted ? 'Download cancelled.' : e instanceof Error ? e.message : 'Download failed.'); }
    finally { setBusy(''); abort.current = null; }
  }
  async function importFiles(item: LibraryItem, files: File[]) {
    if (busy || !files.length) return;
    const ctrl = new AbortController(); abort.current = ctrl; setBusy(item.id);
    try {
      const matches = new Map<string, File>();
      for (const file of files) {
        if (file.size > (window.innerWidth <= 240 ? 8 : 24) * 1048576) throw Error('File exceeds this device’s memory budget.');
        const b = await file.arrayBuffer(), hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), n => n.toString(16).padStart(2, '0')).join('');
        const part = item.parts.find(p => p.sha === hash); if (!part) throw Error('File does not match this source receipt.'); matches.set(part.url, file);
      }
      if (!matches.has(item.parts[0].url)) throw Error('Select the matching routing graph; an address pack alone is not routable.');
      await saveMap({ ...item, parts: item.parts.filter(p => matches.has(p.url)) }, ctrl.signal, setMsg, async p => new Response(matches.get(p.url)!));
      setMsg(`${item.label} imported and verified on this device.`); refresh();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Import failed'); }
    finally { setBusy(''); abort.current = null; }
  }
  const unsaved = items.filter(i => i.kind === 'Routing' && !ids.has(i.id));
  const batchBytes = unsaved.reduce((n, i) => n + i.parts.reduce((sum, p) => sum + (p.bytes || 0), 0), 0);
  const stateBatch = items.filter(i => i.kind === (group === 'Watch cells' ? 'Watch cells' : 'State routes') && !ids.has(i.id) && stateSelection.includes(i.id));
  const stateBytes = stateBatch.reduce((n, i) => n + (i.parts[0]?.bytes ?? 0), 0);
  const batchCap = (compact ? 8 : 32) * 1048576;
  async function saveBatch(list: LibraryItem[], bytes: number, unit: string) {
    if (abort.current || !ready || !list.length || bytes > batchCap) return;
    const c = new AbortController(); abort.current = c; setBusy('batch'); let done = 0;
    try { for (const i of list) { c.signal.throwIfAborted(); await saveMap(i, c.signal, () => setMsg(`Saving ${i.label} · ${done + 1} of ${list.length}`), undefined, false); done++; } setMsg(`${done} ${unit} saved and verified.`); }
    catch (e) { setMsg(`${done} complete areas retained. ${c.signal.aborted ? 'Download stopped.' : e instanceof Error ? e.message : 'Source unavailable.'}`); }
    finally { abort.current = null; setBusy(''); dispatchEvent(new Event('watchnav-library-change')); refresh(); }
  }
  const preflightPlan = useMemo(() => {
    if (group !== 'Local corridors' || (!areasCatalog.length && !prisecCatalog.length)) return null;
    const parseCoord = (s: string) => {
      const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(s);
      if (!m) return null;
      const la = Number(m[1]), lo = Number(m[2]);
      return Number.isFinite(la) && Number.isFinite(lo) && Math.abs(la) <= 90 && Math.abs(lo) <= 180 ? { lat: la, lon: lo } : null;
    };
    const f = parseCoord(preflightFrom), t = parseCoord(preflightTo);
    if (!f || !t) return null;
    return buildTripPreflightPlan(f, t, {
      areas: areasCatalog,
      prisecStates: prisecCatalog,
      citySectors: cityCatalog,
      savedReceipts: saved,
    });
  }, [group, areasCatalog, prisecCatalog, cityCatalog, preflightFrom, preflightTo, saved]);
  const preflightMissing = useMemo(
    () => (preflightPlan ? preflightPlan.parts.filter(p => !p.alreadySaved).map(p => p.item) : []),
    [preflightPlan],
  );
  const routingItems = items.filter(i => i.kind === 'Routing');
  const explain = group === 'Watch cells' ? 'Small exact partitions of verified parent graphs. Original road names, geometry, direction flags and represented restrictions are retained; neighboring cells deliberately overlap. Estimated RAM is checked by the router, but watchOS heap limits still require hardware testing.' : group === 'Addresses' ? 'Exact address nodes in compact, losslessly compressed .bin books. Save separately from road graphs. Source coverage is incomplete; absent addresses and entrances are never invented.' : group === 'Places' ? 'Compact place/address indexes. A mapped location is not a verified entrance or proof of an offline route. No address is invented.' : group === 'Routing' ? 'Street-level routing, addresses, and mapped buildings in a bounded downtown area.' : group === 'Local corridors' ? 'Save connected excerpts as one group and rerun the route offline. These are tested trips, not a continuous regional road network.' : group === 'Main streets' ? 'Verified bounded OSM city linework. Not a complete routing package for every street or maneuver.' : group === 'Counties' ? `${tigerAudit ? (tigerAudit.counties ? `${tigerAudit.counties.hosted.toLocaleString()} of ${tigerAudit.counties.catalog.toLocaleString()} US county files hosted (${tigerAudit.coverage?.countyFilesPct ?? 0}% of county files · ${(tigerAudit.carRoadKm ?? 0).toLocaleString()} km distinct car-road linework). ` : `${(tigerAudit.hostedCounties ?? 0).toLocaleString()} of ${(tigerAudit.countySourceDirectory ?? 3233).toLocaleString()} US county files hosted (${(((tigerAudit.hostedCounties ?? 0) / (tigerAudit.countySourceDirectory ?? 3233)) * 100).toFixed(2)}% · ${(tigerAudit.sourceLineFeatures ?? 0).toLocaleString()} source road features). `) : ''}Save counties for offline display, street search and street-level planning previews (local-only / no-Interstate policies). Census linework is not turn-by-turn guidance.` : group === 'State routes' ? 'Save a Census primary/secondary road graph for planning previews. Road access and legal turns are not verified; these files are not turn-by-turn navigation.' : group === 'Structures' ? 'Bundled starter cells cover only small downtown windows. Save one cell for offline viewing; it is not a road map, and missing structures/heights are not guaranteed.' : group === 'Saved' ? 'These files have receipts in this browser’s storage. Verify their bytes below.' : 'Use matching .bin or .deflate files from your own archive. A catalog receipt alone is not a routable map.';
  function prepareCell(latitude: number, longitude: number) {
    try { const item = structureCellItem(latitude, longitude); setPrepared(item); setQ(''); setOpen(item.id); setMsg(`Cell ready: ${item.label}. Save to retain it on this device; unbundled cells require a connection.`); }
    catch (e) { setMsg(e instanceof Error ? e.message : 'Invalid coordinates.'); }
  }
  return <section className={`field-library ${compact ? 'is-compact' : ''}`} aria-label="Offline map library">
    <div className="library-summary"><div><HardDrive size={18}/><span><b>{saved.length} saved {saved.length === 1 ? 'area' : 'areas'}</b><small>{formatBytes(uniqueSavedBytes(saved))} on this device</small></span></div><button className="quiet-btn" onClick={async () => { const granted = await navigator.storage?.persist?.().catch(() => false); setRetained(!!granted); setMsg(granted ? 'Persistent storage granted. Clearing website data still removes maps.' : 'Retention not granted; the browser may evict saved data under storage pressure.'); }}><ShieldCheck size={15}/>{retained ? 'Retention granted' : 'Protect storage'}</button></div>
    <NetworkStatus compact onRefresh={() => setCatalogVersion(v => v + 1)} onPickRegion={(name, cells) => { setGroup(cells ? 'Watch cells' : 'State index'); setQ(name); setLimit(12); }} />
    <AutoDownloadPanel compact={compact} />
    <p className="atlas-explainer" data-aerial720-download-note>Aerial720 is display-only reconstruction of real aerial tiles. The browser saves original hash-checked USGS/USDA imagery for offline use; Esri World Imagery is live-view-only and is never stored as an offline map. A 720p output grid does not add missing ground detail, roads, or address coverage.</p>
    <div className="atlas-tabs">{(['Routing', 'Local corridors', 'Main streets', 'Counties', 'State routes', 'Structures', 'Places', 'Addresses', 'Watch cells', 'State index', 'Saved'] as const).map(v => <button aria-pressed={v === group} className={v === group ? 'selected' : ''} key={v} onClick={() => { setGroup(v); setLimit(compact ? 6 : 9); setOpen(''); }}>{v}</button>)}</div>
    <label className="atlas-search"><Search size={15}/><input value={q} onChange={e => { setQ(e.target.value); setLimit(9); }} placeholder="Search city, state, or county…" aria-label="Search map library"/></label>
    <p className="atlas-explainer">{explain}</p>
    {storageSupported === false && <p className="atlas-explainer" role="alert">Offline saving is unavailable in this browser: Service Worker, Cache Storage and secure-context cryptography are required. Apple Watch support has not been verified.</p>}
    {group === 'Structures' && <div className="library-batch" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
      <label>Latitude <input aria-label="Structure latitude" type="number" step="any" min="-90" max="90" value={lat} onChange={e => setLat(e.target.value)} style={{ width: 100, color: 'inherit', background: 'transparent', border: '1px solid currentColor', borderRadius: 4, padding: 5 }}/></label>
      <label>Longitude <input aria-label="Structure longitude" type="number" step="any" min="-180" max="180" value={lon} onChange={e => setLon(e.target.value)} style={{ width: 100, color: 'inherit', background: 'transparent', border: '1px solid currentColor', borderRadius: 4, padding: 5 }}/></label>
      <button className="quiet-btn" onClick={() => lat.trim() && lon.trim() ? prepareCell(Number(lat), Number(lon)) : setMsg('Enter both latitude and longitude.')}>Find 3D cell</button>
      <button className="quiet-btn" onClick={() => { if (!navigator.geolocation) { setMsg('Location unavailable in this browser.'); return; } setMsg('Requesting location permission…'); navigator.geolocation.getCurrentPosition(p => { setLat(String(p.coords.latitude)); setLon(String(p.coords.longitude)); prepareCell(p.coords.latitude, p.coords.longitude); }, e => setMsg(`Location unavailable: ${e.message}`), { enableHighAccuracy: false, timeout: 15000, maximumAge: 60000 }); }}><LocateFixed size={13}/>Use current location</button>
    </div>}
    {group === 'Routing' && <p className="atlas-explainer">Catalog: {routingItems.length} bounded locations · {routingItems.reduce((n, i) => n + (i.city?.ways || 0), 0).toLocaleString()} source way records · {routingItems.reduce((n, i) => n + (i.city?.addrCount || 0), 0).toLocaleString()} tagged addresses. Overlapping excerpts can duplicate records; System stats counts unique database IDs. Only Saved files are on this device.</p>}
    {group === 'Saved' && <button className="quiet-btn" disabled={!!busy} onClick={async () => { setBusy('verify'); try { const v = await verifySavedFiles(setMsg); await savedMaps().then(setSaved); setMsg(`${v.files} files · ${formatBytes(v.bytes)} verified from this device. ${v.failed.length} missing or corrupt. No network repair attempted.`); } catch (e) { setMsg(e instanceof Error ? e.message : 'Audit failed'); } finally { setBusy(''); } }}>Verify saved files</button>}
    {group === 'Local corridors' && <div className="library-batch" data-preflight-planner style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'stretch' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <b>Trip Preflight Partition Planner</b>
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {([
            ['Golden → Denver', '39.7557,-105.2207', '39.7392,-104.9903'],
            ['Columbus → Indy', '39.9612,-82.9988', '39.7684,-86.1581'],
            ['Texarkana TX→AR', '33.4340,-94.0561', '33.4284,-94.0405'],
          ] as const).map(([lbl, a, b]) => (
            <button key={lbl} type="button" className="quiet-btn" onClick={() => { setPreflightFrom(a); setPreflightTo(b); }}>{lbl}</button>
          ))}
        </div>
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <label style={{ flex: 1, minWidth: 120 }}><small>Origin lat,lon</small><input aria-label="Preflight origin coordinates" value={preflightFrom} onChange={e => setPreflightFrom(e.target.value)} style={{ width: '100%', color: 'inherit', background: 'transparent', border: '1px solid currentColor', borderRadius: 4, padding: '4px 6px', fontSize: 11 }}/></label>
        <label style={{ flex: 1, minWidth: 120 }}><small>Destination lat,lon</small><input aria-label="Preflight destination coordinates" value={preflightTo} onChange={e => setPreflightTo(e.target.value)} style={{ width: '100%', color: 'inherit', background: 'transparent', border: '1px solid currentColor', borderRadius: 4, padding: '4px 6px', fontSize: 11 }}/></label>
      </div>
      {preflightPlan ? <>
        <small>{preflightPlan.honestSummary}</small>
        <small style={{ color: '#f8c87e' }}>Download planning is not a verified route. Bbox overlap cannot prove legal/directed travel. Only a graph-routed itinerary with STREET guidance may start street-level navigation.</small>
        {preflightPlan.warnings.map((warning, index) => <small key={index} style={{ color: '#bac7b1' }}>{warning}</small>)}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <small>
            {preflightPlan.parts.length} partition{preflightPlan.parts.length === 1 ? '' : 's'} ({preflightPlan.parts.filter(p => p.layer === 'EXCERPT').length} WNG5 · {preflightPlan.parts.filter(p => p.layer === 'MAIN_STREETS').length} city · {preflightPlan.parts.filter(p => p.layer === 'STATE_ROUTES').length} state) · {formatBytes(preflightPlan.remainingDownloadBytes)} to download · Watch RAM est. {(preflightPlan.estimatedWorkingRamBytes / 1048576).toFixed(1)} MiB ({preflightPlan.fitsWatchS6Budget ? 'S6+Ultra OK' : preflightPlan.fitsWatchUltraBudget ? 'Ultra OK / split on S6' : 'Split leg on watch'})
          </small>
          <button
            type="button"
            className="area-save"
            disabled={!ready || !!busy || !preflightMissing.length || preflightPlan.remainingDownloadBytes > batchCap}
            onClick={() => void saveBatch(preflightMissing, preflightPlan.remainingDownloadBytes, 'trip partitions')}
          >
            <Download size={13}/>{preflightMissing.length ? `Save ${preflightMissing.length} missing (${formatBytes(preflightPlan.remainingDownloadBytes)})` : 'Trip partitions saved'}
          </button>
        </div>
      </> : <small>Enter valid decimal lat,lon pairs (e.g. 39.7557,-105.2207) to inspect offline trip partitions.</small>}
    </div>}
    {(group === 'State routes' || group === 'Watch cells') && <div className="library-batch"><span><b>{stateBatch.length} {group === 'Watch cells' ? 'cells' : 'states'} selected</b><small>{formatBytes(stateBytes)} · {formatBytes(batchCap)} limit per batch</small></span><button className="area-save" disabled={!ready || !!busy || !stateBatch.length || stateBytes > batchCap} onClick={() => void saveBatch(stateBatch, stateBytes, group === 'Watch cells' ? 'graph cells' : 'state graphs')}><Download size={13}/>Save selected {group === 'Watch cells' ? 'cells' : 'states'}</button></div>}
    {group === 'Routing' && !q && unsaved.length > 0 && <div className="library-batch"><span><b>Offline starter library</b><small>{unsaved.length} unsaved neighborhood excerpts · {formatBytes(batchBytes)}</small></span><button className="area-save" disabled={!ready || !!busy || batchBytes > batchCap} onClick={() => void saveBatch(unsaved, batchBytes, 'neighborhood excerpts')}><Download size={13}/>Save all excerpts</button></div>}
    <div className="atlas-list-info">{matches.length.toLocaleString()} {group === 'Saved' ? 'SAVED AREAS' : group === 'Counties' ? 'COUNTY SOURCES' : group === 'Structures' ? 'STRUCTURE CELLS' : 'REGIONS'}<span>{ready ? 'OFFLINE SHELL READY' : storageSupported === false ? 'OFFLINE UNSUPPORTED HERE' : 'PREPARING OFFLINE SHELL'}</span></div>
    <div className="atlas-list">{matches.slice(0, limit).map(item => { const rec = saved.find(r => r.id === item.id); const currentReceipt = !!rec && item.parts.every(p => rec.parts.some(r => r.url === p.url && (!p.sha || r.sha === p.sha))); const exceedsDevicePartBudget = !!(!item.importOnly && item.parts.some(part => (part.bytes ?? 0) > (compact ? 8 : 24) * 1048576)); return <div className="atlas-row" key={item.id}>
      <button className="area-details" onClick={() => setOpen(open === item.id ? '' : item.id)} aria-expanded={open === item.id}><span className="area-icon">{item.city ? <MapPin/> : <Layers/>}</span><span><strong>{item.label}</strong><small>{item.place}</small></span></button>
      {!rec && (group === 'State routes' || group === 'Watch cells') && <button className="quiet-btn" type="button" aria-label={`Select ${item.label}`} aria-pressed={stateSelection.includes(item.id)} disabled={!!busy} onClick={() => setStateSelection(s => s.includes(item.id) ? s.filter(v => v !== item.id) : [...s, item.id])}>{stateSelection.includes(item.id) ? 'Selected' : 'Select'}</button>}
      {rec && currentReceipt ? <button className="area-save is-saved" title={`Saved details for ${item.label}`} onClick={() => setOpen(open === item.id ? '' : item.id)}><Check size={13}/><span>Saved</span></button> : exceedsDevicePartBudget ? <small className="unavailable-tag" title="At least one required file exceeds the compact device's 8 MiB verified-save budget. Choose a bounded nearby subregion instead.">Desktop size · use compact cell</small> : item.kind === 'State index' && item.importOnly !== false && item.parts.length ? <label className="area-save" style={{ cursor: 'pointer' }}><Download size={13}/>Import files<input aria-label={`Import ${item.label} map files`} type="file" accept=".bin,.deflate" hidden multiple disabled={!!busy || !ready} onChange={e => { void importFiles(item, Array.from(e.target.files || [])); e.target.value = ''; }}/></label> : item.parts.length ? <button className="area-save" aria-label={`Save ${item.label}`} disabled={!ready || !!busy} onClick={() => void save(item)}>{busy === item.id ? <LoaderCircle size={14} className="spin"/> : <Download size={14}/>}<span>{rec ? 'Update' : 'Save'}</span></button> : <small className="unavailable-tag">Catalog only</small>}
      {open === item.id && <div className="area-expanded"><p>{item.detail}</p>{rec && !currentReceipt && <p>Older verified snapshot saved. Update to the current source, or keep the existing offline files.</p>}{rec && <button className="quiet-btn" aria-label={`Remove saved ${item.label}`} onClick={async () => { if (!window.confirm(`Remove the saved ${item.label} files from this device?`)) return; await removeMap(item.id); refresh(); setMsg(`${item.label} removed from saved maps.`); }}><Trash2 size={12}/>Remove download</button>}{item.city && <><p>{item.city.addrCount || 0} tagged address nodes · source fetched {item.city.fetchedAt.slice(0, 10)}</p><p>Bundle: {formatBytes(item.parts.reduce((n, p) => n + (p.bytes || 0), 0))}. Coverage is limited to this neighborhood.</p><p>Exact bounds W/S/E/N: {item.city.bounds.map(n => n.toFixed(6)).join(', ')}. This is not a whole-city map.</p><button className="quiet-btn" onClick={() => { onInspect?.(item.id); window.dispatchEvent(new CustomEvent('watchnav:preview-shard', { detail: item.id })); }}>Preview local route <ArrowUpRight size={12}/></button></>}{rec && <><p>Saved {new Date(rec.savedAt).toLocaleDateString()} · {formatBytes(rec.bytes)} · SHA-256 verified</p>{item.kind === 'State routes' && rec.parts[0]?.url !== item.parts[0]?.url && <p>Previously saved representation. Compatible preview graphs remain usable after lossless repacking.</p>}{item.kind === 'Local corridors' && <button className="quiet-btn" onClick={() => { onInspect?.(item.id); window.dispatchEvent(new CustomEvent('watchnav:preview-corridor', { detail: item.id.slice('corridor:'.length) })); }}>Preview saved corridor <ArrowUpRight size={12}/></button>}{rec.kind === 'Structures' && rec.parts.map(p => <p key={p.url}>{p.featureCount ?? 'Unknown'} mapped footprints · {p.source || 'source not recorded'}{p.limited ? ' · partial source result, some features omitted' : ' · source coverage may still be incomplete'}</p>)}</>}</div>}
    </div>; })}</div>
    {!matches.length && <div className="atlas-empty"><Layers size={24}/><b>{group === 'Saved' ? 'No saved areas yet' : group === 'Structures' ? 'No structure cells yet' : 'No matching areas'}</b><span>{group === 'Structures' ? 'Enter coordinates or use your current location.' : group === 'Saved' ? 'Save a routing area to use it offline.' : 'Try another city, state, or county name.'}</span></div>}
    {matches.length > limit && <button className="atlas-more" onClick={() => setLimit(n => n + 12)}>Show more <ChevronDown size={14}/></button>}
    {msg && <div className="atlas-message" role="status">{msg}{busy && <button onClick={() => abort.current?.abort()}>Cancel</button>}</div>}
    <div className="atlas-credit">© OpenStreetMap contributors · U.S. Census TIGER/Line (vintage by file) · FEMA/ORNL USA Structures</div>
  </section>;
}
