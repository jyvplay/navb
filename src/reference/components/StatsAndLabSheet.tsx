import { NetworkStatus } from './NetworkStatus';
import { CivicMetrics } from './CivicMetrics';
import { useRef as useHelpRef } from 'react';
import { useHelpCollapse } from './useHelpCollapse';
import { BarChart3 as StatsGlyph, Box as ModelGlyph, FlaskConical as LabGlyph } from 'lucide-react';
import { IconTabs } from './IconTabs';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { computeInsideLanePotential, deriveTurnCounts, INSIDE_SCOPE_EVENT, type InsideLineScope } from '../engine/insideLanePotential';
import { INSIDE_SCOPE_ORDER, readInsideLineScope, scopeBadgeLabel, windowKmForScope, writeInsideLineScope } from './LabNavHud';
import { getDataLedger } from '../engine/dataLedger';
import { createInfrastructureModel, type InfrastructureTemplate } from '../engine/infrastructureModels';
import { useVehicleEnvelope } from './VehicleEnvelopeSetup';
import { saveVehicleEnvelope } from '../engine/vehicleEnvelope';
import { conservativeCornerInputs } from '../engine/skidpadEvidence';
import { ground3dStats } from '../engine/ground3d';
import type { MedianCrossoverRecord } from '../engine/medianCrossoverParser';
import {
  Activity,
  Box,
  Cpu,
  Download,
  FlaskConical,
  Gauge,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import {
  addAndPersistModel3D,
  createSampleObjTemplate,
  deleteCustomModel3D,
  getAllModels3D,
  parseObjOrJsonModel,
} from '../engine/model3dStore';
import {
  ComputedRoute,
  JjLabConfig,
  TripStatsSnapshot,
  UiAppearance,
} from '../types/navigation';
import { fmtDist, fmtSpeed, speedUnit, Units } from '../utils/format';
import { getCityChunkCacheBytes } from '../engine/cityStore';
import { getMemoryBudgetProfile } from '../engine/memoryGovernor';
import { sampleTerrainZ } from '../engine/terrainElevation3d';
import { computeDemSlopeAspect } from '../engine/topoContourBackup';
import {
  computeUpcomingCornerAdvisory,
  computeWatchEfficiencyReport,
  exportMedianCrossoversGeoJson,
} from '../engine/watchTelemetryLab';

import type { LocalCoverageSnapshot } from '../engine/localCoverage';
import { fetchLocalCoverage } from '../engine/localCoverage';
type CoverageSnapshot = LocalCoverageSnapshot;

interface StatsAndLabSheetProps {
  initialTab?: 'STATS' | 'LAB' | 'MODELS';
  stats: TripStatsSnapshot;
  route: ComputedRoute | null;
  units: Units;
  uiAppearance: UiAppearance;
  jjLab: JjLabConfig;
  selectedVehicleId?: string;
  userLat: number;
  userLon: number;
  routeProgressKm?: number;
  onUpdateJjLab: (next: JjLabConfig) => void;
  onRecomputeWithLab: () => void;
  onResetTripStats: () => void;
  medianCrossovers?: MedianCrossoverRecord[];
  medianScanBusy?: boolean;
  onScanMedianCrossovers?: () => void;
  onModelsChanged: () => void;
  onJumpToModel3D: (lat: number, lon: number) => void;
  onClose: () => void;
}

export const StatsAndLabSheet: React.FC<StatsAndLabSheetProps> = ({
  initialTab = 'STATS',
  stats,
  route,
  units,
  uiAppearance,
  jjLab,
  selectedVehicleId = 'porsche-911-992',
  userLat,
  userLon,
  routeProgressKm = 0,
  onUpdateJjLab,
  onRecomputeWithLab,
  onResetTripStats,
  medianCrossovers = [],
  medianScanBusy = false,
  onScanMedianCrossovers,
  onModelsChanged,
  onJumpToModel3D,
  onClose,
}) => {
  const [tab, setTab] = useState<'STATS' | 'LAB' | 'MODELS'>(initialTab);
  const vehicleEnvelope = useVehicleEnvelope(selectedVehicleId);
  const cornerInputs = useMemo(
    () => conservativeCornerInputs(selectedVehicleId, vehicleEnvelope),
    [selectedVehicleId, vehicleEnvelope.lateralG, vehicleEnvelope.topMph, vehicleEnvelope.skidpadTestId],
  );
  const helpRef = useHelpRef<HTMLDivElement>(null);
  const helpClick = useHelpCollapse(helpRef);
  const [modelName, setModelName] = useState('Custom Tower');
  const [modelScaleM, setModelScaleM] = useState(38);
  const [modelColor, setModelColor] = useState('#0ea5e9');
  const [modelMsg, setModelMsg] = useState('');
  const [coverageSnapshot, setCoverageSnapshot] = useState<CoverageSnapshot | null>(null);
  const [stateFilter, setStateFilter] = useState('');
  const [showStateRows, setShowStateRows] = useState(false);
  const [medianFilter, setMedianFilter] = useState<'ALL' | 'OSM' | 'AERIAL'>('ALL');
  const [trimMsg, setTrimMsg] = useState('');
  const [tigerAudit, setTigerAudit] = useState<{ hostedCounties?: number; countySourceDirectory?: number; sourceLineFeatures?: number; counties?: { hosted: number; catalog: number }; carRoadKm?: number; coverage?: { countyFilesPct: number; usShareOfNaRoadReferencePct: number }; policies?: Record<string, { lower48HubsConnected: number; lower48Hubs: number; pairs: Array<{ connected: boolean }> }> } | null>(null);
  const [masterMap, setMasterMap] = useState<{ generatedAt: string; totals: { neighborhoodShards: number; geofabrikGraphs?: number; tigerChunks: number; prisecStates: number } } | null>(null);
  useEffect(() => {
    let live = true;
    fetch('/tiger/national-audit.json').then((r) => (r.ok ? r.json() : null)).then((d) => { if (live && (d?.counties || typeof d?.hostedCounties === 'number')) setTigerAudit(d); }).catch(() => {});
    fetch('/master-map.json').then((r) => (r.ok ? r.json() : null)).then((d) => { if (live && d?.totals) setMasterMap(d); }).catch(() => {});
    return () => { live = false; };
  }, []);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetchLocalCoverage(controller.signal)
      .then(data => { if (!controller.signal.aborted) setCoverageSnapshot(data); })
      .catch(() => {
        if (!controller.signal.aborted) {
          setCoverageSnapshot({
            status: 'unavailable', measuredAt: null, verifiedSnapshot: false, postgres: null, realWorldPercentages: null,
            offlineMetros: null, geofabrikRouting: null, buildingCoverage: null, assetAvailability: null,
          });
        }
      });
    return () => controller.abort();
  }, []);

  const [insideScope, setInsideScope] = useState<InsideLineScope>(() => readInsideLineScope());
  useEffect(() => {
    const onScope = (e: Event) => { const d = (e as CustomEvent<InsideLineScope>).detail; if (d) setInsideScope(d); };
    window.addEventListener(INSIDE_SCOPE_EVENT, onScope);
    return () => window.removeEventListener(INSIDE_SCOPE_EVENT, onScope);
  }, []);
  const lanePotential = useMemo(
    () => computeInsideLanePotential(route, routeProgressKm, windowKmForScope(insideScope, units === 'metric' ? 'metric' : 'imperial')),
    [route, routeProgressKm, insideScope, units]
  );
  const turnCounts = useMemo(() => (route ? deriveTurnCounts(route) : null), [route]);
  const cornerAdvisory = useMemo(
    () => computeUpcomingCornerAdvisory(route, routeProgressKm, stats.currentSpeedMps, cornerInputs.effectiveG, cornerInputs.demoTopMph === null ? undefined : cornerInputs.demoTopMph * 0.44704),
    [route, routeProgressKm, stats.currentSpeedMps, cornerInputs.effectiveG, cornerInputs.demoTopMph]
  );
  const efficiencyReport = useMemo(
    () => computeWatchEfficiencyReport(stats, getMemoryBudgetProfile(false), ground3dStats.drapeMs, ground3dStats.renderer),
    [stats]
  );
  const demTopoReport = useMemo(
    () => computeDemSlopeAspect(userLat, userLon, sampleTerrainZ),
    [userLat, userLon]
  );
  const filteredMedians = useMemo(
    () => medianCrossovers.filter((mc) => medianFilter === 'ALL' ? true : medianFilter === 'OSM' ? mc.source === 'OSM_TAGGED' : mc.source !== 'OSM_TAGGED'),
    [medianCrossovers, medianFilter]
  );
  const handleExportMedians = () => {
    const blob = new Blob([exportMedianCrossoversGeoJson(filteredMedians)], { type: 'application/geo+json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `watchnav-median-crossovers-${new Date().toISOString().slice(0, 10)}.geojson`;
    a.click();
    URL.revokeObjectURL(url);
  };
  const handleTrimTransientCaches = async () => {
    try {
      if (typeof caches === 'undefined') {
        setTrimMsg('Browser Cache API unavailable.');
        return;
      }
      const deleted = await caches.delete('watchnav-auto-tiles-v1');
      setTrimMsg(deleted ? 'Cleared transient auto-tiles cache. Saved offline maps untouched.' : 'Transient tile cache already clean.');
    } catch {
      setTrimMsg('Could not clear transient tile cache.');
    }
  };
  const fmtLane = (m: number) => (units === 'imperial' ? `${(m * 3.28084).toFixed(m * 3.28084 < 100 ? 1 : 0)} ft` : `${m.toFixed(1)} m`);

  const isLight = uiAppearance === 'LIGHT';
  const shell = isLight ? 'bg-slate-50 text-slate-900' : 'bg-zinc-950 text-zinc-100';
  const card = isLight
    ? 'bg-white border-slate-200 text-slate-900'
    : 'bg-zinc-900/80 border-zinc-800 text-zinc-100';
  const muted = isLight ? 'text-slate-500' : 'text-zinc-400';
  const hdrBg = isLight ? 'bg-white border-slate-200' : 'bg-zinc-950 border-zinc-800';

  const models = getAllModels3D();

  const toggleLabRouteFlag = (key: keyof JjLabConfig['routing']) => {
    onUpdateJjLab({
      ...jjLab,
      routing: {
        ...jjLab.routing,
        [key]: !jjLab.routing[key],
      },
    });
  };

  const handleImportModelFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.slice(0, 2 * 1024 * 1024).text();
      const raw = parseObjOrJsonModel(text, {
        name: modelName.trim() || file.name.replace(/\.(obj|json)$/i, ''),
        lat: userLat,
        lon: userLon,
        scaleM: modelScaleM,
        color: modelColor,
        accentColor: '#f8fafc',
      });
      const added = await addAndPersistModel3D(raw);
      setModelMsg(`Imported "${added.name}" (${added.vertexCount}v, ${added.faceCount}f)`);
      onModelsChanged();
    } catch (err) {
      setModelMsg(err instanceof Error ? err.message : 'Failed to parse 3D model');
    } finally {
      e.target.value = '';
    }
  };

  const handlePlaceSampleTower = async () => {
    try {
      const raw = parseObjOrJsonModel(createSampleObjTemplate(), {
        name: modelName.trim() || 'Watch Tower',
        lat: userLat + 0.00035,
        lon: userLon + 0.00025,
        scaleM: modelScaleM,
        color: modelColor,
        accentColor: '#fde047',
      });
      const added = await addAndPersistModel3D(raw);
      setModelMsg(`Placed "${added.name}" at your position`);
      onModelsChanged();
    } catch (err) {
      setModelMsg(err instanceof Error ? err.message : 'Error placing model');
    }
  };

  const handleDownloadSampleObj = () => {
    const blob = new Blob([createSampleObjTemplate()], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sample-watch-tower.obj';
    a.click();
    URL.revokeObjectURL(url);
  };

  const fmtKb = (b: number) => (b >= 1024 * 1024 ? `${(b / (1024 * 1024)).toFixed(2)} MB` : `${(b / 1024).toFixed(1)} KB`);
  const fmtClock = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  const totalRamBytes =
    stats.ramBreakdown.basemapBytes +
    stats.ramBreakdown.sectorBytes +
    stats.ramBreakdown.contourBytes +
    stats.ramBreakdown.model3dBytes +
    stats.ramBreakdown.routeBytes +
    stats.ramBreakdown.breadcrumbBytes;

  return (
    <div className={`absolute inset-0 z-30 watch-sheet flex flex-col text-[11.5px] leading-snug ${shell}`}>
      {/* Header */}
      <div className={`flex items-center justify-between px-4 pt-2.5 pb-1.5 border-b shrink-0 ${hdrBg}`}>
        <div className="flex items-center gap-1.5 font-extrabold text-sky-500">
          <Activity className="w-4 h-4" />
          <span>STATS &amp; LAB</span>
        </div>
        <button
          onClick={onClose}
          aria-label="Close"
          className={`w-6 h-6 rounded-full flex items-center justify-center ${
            isLight ? 'bg-slate-200 text-slate-800' : 'bg-zinc-800 text-zinc-200'
          }`}
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Tabs */}
      <IconTabs
        active={tab}
        onChange={setTab}
        className={hdrBg}
        accent="bg-sky-600 text-white"
        idle={isLight ? 'bg-slate-100 text-slate-600' : 'bg-zinc-900 text-zinc-400'}
        tabs={[
          { id: 'STATS', label: 'Stats', icon: <StatsGlyph /> },
          { id: 'LAB', label: 'Lab', icon: <LabGlyph /> },
          { id: 'MODELS', label: '3D', icon: <ModelGlyph /> },
        ]}
      />

      <div ref={helpRef} onClick={helpClick} className="flex-1 overflow-y-auto watch-scroll p-2 space-y-2">
        {tab === 'STATS' && (
          <>
            <NetworkStatus />
            <CivicMetrics civic={coverageSnapshot?.civic} pharmacy24={coverageSnapshot?.pharmacy24} museums={coverageSnapshot?.museums} />
          <div className={`p-2 rounded-lg border space-y-0.5 text-[9.5px] ${isLight ? 'bg-white border-slate-200' : 'bg-zinc-900/80 border-zinc-800'}`} data-data-ledger>
            <div className="text-[10px] font-extrabold text-sky-500">OFFLINE MAP DATABASE + COVERAGE</div>
            {(() => {
              const L = getDataLedger();
              const snap = coverageSnapshot;
              const metros = snap?.offlineMetros;
              const geo = snap?.geofabrikRouting;
              const bld = snap?.buildingCoverage;
              const assets = snap?.assetAvailability;
              const loading = !snap;
              const failed = snap?.status === 'unavailable';
              const stateNote = loading ? 'Loading…' : failed ? 'Indexes unreachable' : snap.verifiedSnapshot && snap.measuredAt ? `Verified ${snap.measuredAt.slice(0, 16).replace('T', ' ')} UTC` : 'Catalog claims, unverified';
              const mib = (b: number) => `${(b / 1048576).toFixed(1)} MiB`;
              const regionList = geo && geo.regionIds.length > 0 ? ` · ${geo.regionIds.join(', ')}` : '';
              const pg = snap?.postgres;
              const rw = snap?.realWorldPercentages;
              const gf = snap?.geofabrikSummary;
              const statesList = snap?.stateCoverage ?? [];
              const q = stateFilter.trim().toLowerCase();
              const usAreas = statesList.filter(s => s.country === 'US' && s.shards > 0).length;
              const caAreas = statesList.filter(s => s.country === 'CA').reduce((n, s) => n + s.shards, 0);
              const mxAreas = statesList.filter(s => s.country === 'MX').reduce((n, s) => n + s.shards, 0);
              const filteredStates = statesList.filter(
                (s) => !q || s.abbr.toLowerCase().includes(q) || s.name.toLowerCase().includes(q) || s.shardCities.some((c) => c.toLowerCase().includes(q))
              );
              const rows: Array<[string, string]> = [
                ['Coverage snapshot', stateNote],
                ['Highway shards', snap?.backbone ? `${snap.backbone.regions} (US ${snap.backbone.byCountry.US} · CA ${snap.backbone.byCountry.CA} · MX ${snap.backbone.byCountry.MX}) · ${snap.backbone.ways.toLocaleString()} ways` : '—'],
                ['Places (POIs in DB)', pg?.pois != null ? `${pg.pois.toLocaleString()} distinct OSM POIs (incl. ${pg.poiByCategory?.pharmacy24?.places?.toLocaleString() ?? 0} 24h pharmacies, ${pg.poiByCategory?.landmark?.places?.toLocaleString() ?? 0} museums/landmarks)` : '—'],
                ['Database', pg ? `${snap?.databaseLive?'Live PostgreSQL':'Last measured snapshot'} · ${pg.regionReceipts} seeded shard areas` : 'Unavailable'],
                ['Actual OSM way rows', pg ? pg.osmWays.toLocaleString() : 'Unknown'],
                ['Actual address-node rows',pg ? `${pg.addresses.toLocaleString()} total · ${rw?.usAddressNodes?.toLocaleString() ?? '—'} US (${rw?.addressPctOfUSDeliveryPoints?.toFixed(4) ?? '—'}% of 167M US; ${rw?.addressPctOfNorthAmerica?.toFixed(4) ?? '—'}% of 218.5M NA)` : 'Unknown'],
                ['Measured mapped road length', snap?.fieldAtlas?.roadKm!=null ? `${snap.fieldAtlas.roadKm.toFixed(1)} km total · ${rw?.usRoadKm?.toFixed(1)??'—'} km US (${rw?.routableRoadKmPctOfUS?.toFixed(4)??'—'}% of US; ${rw?.routableRoadKmPctOfNorthAmerica?.toFixed(4)??'—'}% of NA reference)` : 'Unknown'],
                ['Physical road/address completeness','Unknown — OSM way IDs / address nodes are reference ratios, not completeness.'],
                ['Ready routing excerpts',`${snap?.fieldAtlas?.neighborhoods??0} neighborhoods · ${gf?.installedStatePacks ?? 0} full US states · ${snap?.internationalRegional?.length ?? 0} CA provinces · ${snap?.backbone?.regions ?? 0} hwy backbones`],
                ['Included locations', [
                  ...(gf?.installedStateIds ?? []),
                  ...(snap?.internationalRegional?.map(i => i.id) ?? []),
                  ...(snap?.fieldAtlas?.locations ?? []),
                ].join(' · ') || 'Not measured'],
                ['Residential & other footprints',`${(snap?.fieldAtlas?.bundledBuildings??0).toLocaleString()} excerpt source records; online OSM/FEMA sources may be unavailable or partial.`],
                ['3D starter cells',`${snap?.fieldAtlas?.structureSeedCells ?? 0} small metro-center cells · ${(snap?.fieldAtlas?.structureSeedBuildings ?? 0).toLocaleString()} source records; not full cities.`],
                ['Geofabrik DB pipeline', pg ? `${gf?.installedStatePacks ?? 0} full US states + ${snap?.internationalRegional?.length ?? 0} CA provinces + ${snap?.backbone?.regions ?? 0} hwy backbones · ${pg.highwayMilestones.toLocaleString()} milestones & ${pg.medianCrossovers} openings active in PG` : 'Unavailable'],
                ['Geofabrik installed vs catalog', gf ? `${(gf.installedWayRecords ?? 0).toLocaleString()} installed ways · ${(gf.installedAddressNodes ?? 0).toLocaleString()} addr (${mib(gf.installedBytes ?? 0)}) · ${gf.catalogedWays.toLocaleString()} cataloged ways` : 'Unavailable'],
                ['Remaining unextracted states', gf ? `${gf.remainingStates.length} US states (${gf.remainingStates.map(s=>s.abbr).join(', ')})` : '—'],
                ['TIGER 2024 counties',`${Number(metros?.metrosInstalled ?? 0).toLocaleString()} bundled & verified (${(metros?.totalRoads ?? 0).toLocaleString()} road features) · ${snap?.fieldAtlas?.countySources?.toLocaleString()??'—'} / ${snap?.fieldAtlas?.countyUniverse??3233} Census sources streamable · display/search/planning`],
                ['US street atlas (TIGER audit)', tigerAudit ? (tigerAudit.counties ? `${tigerAudit.counties.hosted.toLocaleString()}/${tigerAudit.counties.catalog.toLocaleString()} counties (${tigerAudit.coverage?.countyFilesPct ?? 0}%) · ${(tigerAudit.carRoadKm ?? 0).toLocaleString()} km distinct car linework` : `${(tigerAudit.hostedCounties ?? 0).toLocaleString()}/${(tigerAudit.countySourceDirectory ?? 3233).toLocaleString()} counties (${(((tigerAudit.hostedCounties ?? 0) / (tigerAudit.countySourceDirectory ?? 3233)) * 100).toFixed(2)}%) · ${(tigerAudit.sourceLineFeatures ?? 0).toLocaleString()} source road features hosted`) : 'Audit unavailable'],
                ['Street-level policy connectivity (US)', tigerAudit?.policies ? (['noInterstate', 'noInterstateNoState', 'localOnly'] as const).map((k) => { const p = tigerAudit.policies![k]; return p ? `${k === 'noInterstate' ? 'No Interstate' : k === 'localOnly' ? 'Local only' : 'No I + no state'}: hubs ${p.lower48HubsConnected}/${p.lower48Hubs}, pairs ${p.pairs.filter((x) => x.connected).length}/${p.pairs.length}` : ''; }).join(' · ') : 'See Census PRISEC + TIGER county policy routes'],
                ['Census state-route graphs (PRISEC)', snap?.prisec ? `${snap.prisec.present}/${snap.prisec.cataloged} verified (${snap.prisec.edges.toLocaleString()} edges · ${(snap.prisec.bytes / 1048576).toFixed(1)} MiB · planning preview)` : 'Unavailable'],
                ['Stored on this watch','See Map library → Saved for verified .bin receipts.'],
                ['Point inventory',pg?`${pg.highwayMilestones.toLocaleString()} milestones · ${pg.towns.toLocaleString()} towns · ${pg.naturalFeatures.toLocaleString()} natural features`:'Unavailable'],
                ['NA road network (JS bundle)', `${L.naNetworkEdges.toLocaleString()} edges · ${L.naNetworkKm.toLocaleString()} km — generalized source geometry (99.96% of reference km) in the Natural Earth 10m NA highway/connector reference (+ 100% of 52 US PRISEC state graphs = 1,545,465 km hosted; highway bundle is ~${((L.naNetworkKm / 8300000) * 100).toFixed(1)}% of the 8.30M km all-local-streets reference, not residential street completeness)`],
                ['Master map (separate layers)', masterMap ? `${masterMap.totals.neighborhoodShards} OSM excerpts + ${masterMap.totals.geofabrikGraphs ?? 0} Geofabrik packs · ${masterMap.totals.tigerChunks} county files · ${masterMap.totals.prisecStates}/52 Census chunks · generalized overview. Layer lengths overlap.` : 'Inventory unavailable'],
                ['Embedded AdvOSM HD + City sectors', `${L.hdSectors} HD (${L.hdSectorRoadWays.toLocaleString()} entries) · ${assets?.citySectorFiles.installed ?? 0}/${assets?.citySectorFiles.cataloged ?? 180} city .bin verified`],
              ];
              return (
                <>
                  {rows.map(([k, v]) => (
                    <div key={k} className="flex justify-between gap-2"><span className={muted}>{k}</span><b className="tabular-nums text-right">{v}</b></div>
                  ))}
                  {statesList.length > 0 && (
                    <div className="pt-1.5 mt-1.5 border-t border-zinc-800/50 space-y-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-extrabold text-[9.5px] text-emerald-400">
                          STATE &amp; GEOFABRIK BREAKDOWN ({statesList.length})
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowStateRows((v) => !v)}
                          className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-200 font-bold text-[8.5px]"
                        >
                          {showStateRows ? 'Hide' : 'Show all'}
                        </button>
                      </div>
                      {showStateRows && (
                        <>
                          <input
                            value={stateFilter}
                            onChange={(e) => setStateFilter(e.target.value)}
                            placeholder="Filter state or city (e.g. CO, Denver, ON)…"
                            className={`w-full px-1.5 py-1 rounded border text-[9.5px] ${isLight ? 'bg-slate-50 border-slate-300 text-slate-900' : 'bg-black/60 border-zinc-700 text-zinc-100'}`}
                          />
                          <div className="max-h-44 overflow-y-auto space-y-1 pr-0.5 tabular-nums">
                            {filteredStates.map((st) => (
                              <div key={`${st.country}:${st.abbr}`} className={`p-1 rounded border text-[8.8px] ${isLight ? 'bg-slate-50 border-slate-200' : 'bg-black/40 border-zinc-800'}`}>
                                <div className="flex justify-between font-bold">
                                  <span>{st.abbr} · {st.name} ({st.shards} {st.shards === 1 ? 'shard' : 'shards'})</span>
                                  <span className={st.geofabrikStatus === 'INSTALLED_VERIFIED' ? 'text-emerald-400' : 'text-amber-400'}>
                                    {st.geofabrikStatus === 'INSTALLED_VERIFIED' ? 'Geofabrik verified' : st.geofabrikStatus === 'RECEIPT_CATALOGED' ? 'Archived receipt' : st.geofabrikStatus === 'PENDING_EXTERNAL_PBF' ? 'Pending State PBF' : st.country}
                                  </span>
                                </div>
                                <div className={muted}>
                                  DB: {st.dbWays.toLocaleString()} ways · {st.dbAddresses.toLocaleString()} addr · {st.dbMilestones} miles · TIGER {st.tigerInstalled ?? 0} bundled / {st.tigerCounties} sources
                                  {st.geofabrikWays > 0 ? ` | Cat: ${(st.geofabrikWays / 1000).toFixed(0)}k ways` : ''}
                                </div>
                                {st.shardCities.length > 0 && (
                                  <div className="text-[8.2px] text-sky-400 truncate">{st.shardCities.join(', ')}</div>
                                )}
                              </div>
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </>
              );
            })()}
          </div>
            {/* Energy & Electricity Card */}
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`}>
              <div className="flex items-center justify-between">
                <span className="font-extrabold text-[10.5px] text-amber-500 flex items-center gap-1">
                  <Zap className="w-3.5 h-3.5" />
                  <span>ENERGY &amp; ELECTRICITY</span>
                </span>
                <span className={`text-[9px] font-mono ${muted}`}>
                  {stats.batteryMeasured ? 'Measured' : 'Est. SiP'}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 tabular-nums text-[10.5px]">
                <div className={`p-1.5 rounded ${isLight ? 'bg-slate-100' : 'bg-black/60'}`}>
                  <div className={`text-[8.5px] font-bold ${muted}`}>WATCH / MILE</div>
                  <div className="font-extrabold text-amber-500">
                    {stats.watchMwhPerMile > 0 ? `${stats.watchMwhPerMile.toFixed(1)} mWh` : '—'}
                  </div>
                </div>
                <div className={`p-1.5 rounded ${isLight ? 'bg-slate-100' : 'bg-black/60'}`}>
                  <div className={`text-[8.5px] font-bold ${muted}`}>WATCH / MIN</div>
                  <div className="font-extrabold text-emerald-500">
                    {stats.watchMwhPerMin.toFixed(2)} mWh
                  </div>
                </div>
                <div className={`p-1.5 rounded ${isLight ? 'bg-slate-100' : 'bg-black/60'}`}>
                  <div className={`text-[8.5px] font-bold ${muted}`}>LIVE DRAW</div>
                  <div className="font-bold">
                    {stats.watchPowerMw} mW ({stats.watchEnergyMwh.toFixed(1)} mWh)
                  </div>
                </div>
                <div className={`p-1.5 rounded ${isLight ? 'bg-slate-100' : 'bg-black/60'}`}>
                  <div className={`text-[8.5px] font-bold ${muted}`}>VEHICLE EV / MI</div>
                  <div className="font-bold text-sky-500">
                    {stats.vehicleWhPerMile > 0 ? `${Math.round(stats.vehicleWhPerMile)} Wh/mi` : '—'}
                  </div>
                </div>
              </div>
            </div>

            {/* Speed & Trip Metrics */}
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`}>
              <div className="flex items-center justify-between">
                <span className="font-extrabold text-[10.5px] text-sky-500 flex items-center gap-1">
                  <Gauge className="w-3.5 h-3.5" />
                  <span>SPEED &amp; TRIP</span>
                </span>
                <button
                  onClick={onResetTripStats}
                  className="text-[9px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-200 font-bold"
                >
                  Reset
                </button>
              </div>
              <div className="grid grid-cols-3 gap-1 text-center tabular-nums">
                <div className={`p-1 rounded ${isLight ? 'bg-slate-100' : 'bg-black/60'}`}>
                  <div className={`text-[8px] font-bold ${muted}`}>NOW</div>
                  <div className="font-extrabold">
                    {fmtSpeed(stats.currentSpeedMps, units)} {speedUnit(units)}
                  </div>
                </div>
                <div className={`p-1 rounded ${isLight ? 'bg-slate-100' : 'bg-black/60'}`}>
                  <div className={`text-[8px] font-bold ${muted}`}>AVG</div>
                  <div className="font-extrabold">
                    {fmtSpeed(stats.avgSpeedMps, units)}
                  </div>
                </div>
                <div className={`p-1 rounded ${isLight ? 'bg-slate-100' : 'bg-black/60'}`}>
                  <div className={`text-[8px] font-bold ${muted}`}>MAX</div>
                  <div className="font-extrabold text-amber-500">
                    {fmtSpeed(stats.maxSpeedMps, units)}
                  </div>
                </div>
              </div>
              <div className={`flex justify-between text-[10px] tabular-nums ${muted}`}>
                <span>Dist: {fmtDist(stats.distanceKm, units)}</span>
                <span>Move {fmtClock(stats.movingSec)} • Stop {fmtClock(stats.stoppedSec)}</span>
              </div>
              <div className="rounded border border-cyan-700/50 bg-cyan-950/20 px-1.5 py-1 text-[9px]" data-glide-evidence-stats>
                <div className="flex items-center justify-between gap-1"><span className="font-black tracking-wide text-cyan-200">TOTAL ACCUMULATED GLIDE DISTANCE</span><Activity className="h-3 w-3 text-cyan-300" aria-label="Linear accelerometer evidence" /></div>
                <div className="mt-0.5 font-extrabold tabular-nums text-cyan-100" data-glide-total-distance>{(stats.totalGlideDistanceKm * 0.621371).toFixed(2)} mi / {stats.totalGlideDistanceKm.toFixed(2)} km · {fmtClock(stats.totalGlideTimeSec)}</div>
                <div className={`text-[8px] leading-snug ${muted}`}>GPS route distance and time during corroborated low-acceleration coast windows. Not fuel or energy saved; no throttle or engine sensor.</div>
              </div>
            </div>

            {/* Traffic Avoidance */}
            <div className={`p-2 rounded-lg border space-y-1 ${card}`}>
              <div className="flex items-center justify-between">
                <span className="font-extrabold text-[10.5px] text-emerald-500">
                  TRAFFIC AVOIDANCE
                </span>
                <span className="text-[9.5px] font-bold">
                  {jjLab.routing.avoidTraffic ? 'ENABLED' : 'OFF'}
                </span>
              </div>
              {route?.analytics?.trafficNotice ? (
                <div className={`text-[9.5px] leading-snug ${muted}`}>
                  {route.analytics.trafficNotice}
                </div>
              ) : (
                <div className="flex justify-between text-[10.5px] tabular-nums">
                  <span>Nearby DOT Roads Considered (&le;250 m): <b>{stats.trafficZonesAvoided}</b></span>
                  <span className="text-emerald-500 font-bold">
                    No measured delay
                  </span>
                </div>
              )}
            </div>

            {/* RAM & Storage Breakdown */}
            <div className={`p-2 rounded-lg border space-y-1 ${card}`}>
              <div className="flex items-center justify-between">
                <span className="font-extrabold text-[10.5px] text-purple-400 flex items-center gap-1">
                  <Cpu className="w-3.5 h-3.5" />
                  <span>MEMORY &amp; STORAGE</span>
                </span>
                <span className="font-mono text-[10px] font-bold">{fmtKb(totalRamBytes)}</span>
              </div>
              <div className={`grid grid-cols-2 gap-x-2 gap-y-0.5 text-[9.5px] font-mono tabular-nums ${muted}`}>
                <div>Basemap: {fmtKb(stats.ramBreakdown.basemapBytes)}</div>
                <div>Streets: {fmtKb(stats.ramBreakdown.sectorBytes)}</div>
                <div>Contours: {fmtKb(stats.ramBreakdown.contourBytes)}</div>
                <div>3D Models: {fmtKb(stats.ramBreakdown.model3dBytes)}</div>
                <div>Route: {fmtKb(stats.ramBreakdown.routeBytes)}</div>
                <div>Trail: {fmtKb(stats.ramBreakdown.breadcrumbBytes)}</div>
              </div>
               <div className={`text-[9px] font-mono pt-0.5 border-t border-zinc-800/40 ${muted}`}>
                 3D Ground: {ground3dStats.renderer === 'webgl-aniso' ? `WebGL Aniso ${ground3dStats.anisotropy}×` : ground3dStats.renderer === 'canvas2d-mip' ? 'Canvas2D Mip' : 'Standby'} · {ground3dStats.drapeMs.toFixed(1)} ms
               </div>
               <div className={`text-[9px] font-mono leading-snug ${muted}`} data-aerial720-stats>
                 Aerial720 output: {ground3dStats.aerialBaseSource ? `${(ground3dStats.aerialBaseOutputPixels / 1_000_000).toFixed(2)} MP (${ground3dStats.aerialBaseOutput720p ? '≥720p pixel count' : 'compact budget'}) · ${ground3dStats.aerialBaseSource} z${ground3dStats.targetImageryZoom} · exact ${ground3dStats.aerialBaseExactTiles}, upscaled ${ground3dStats.aerialBaseUpscaledTiles}, worker refined ${ground3dStats.aerialBaseRefinedTiles} (${ground3dStats.aerialBaseAtlasTilePx}px atlas slots)` : 'No aerial base drawn'}.
                 Display pixels are not native imagery resolution; capture dates and source detail vary.
               </div>
              {stats.ramBreakdown.storageUsedBytes !== null && (
                <div className={`text-[9px] font-mono pt-0.5 border-t border-zinc-800/40 ${muted}`}>
                  Watch Storage: {fmtKb(stats.ramBreakdown.storageUsedBytes)}
                  {stats.ramBreakdown.storageQuotaBytes
                    ? ` / ${fmtKb(stats.ramBreakdown.storageQuotaBytes)}`
                    : ''}
                </div>
              )}
            </div>
          </>
        )}

        {tab === 'LAB' && (
          <>
            {/* JJ's Lab Function #1: Turn & Signal Route Sculptor */}
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`}>
              <div className="flex items-center justify-between">
                <span className="font-extrabold text-[11px] text-fuchsia-500 flex items-center gap-1">
                  <FlaskConical className="w-3.5 h-3.5" />
                  <span>JJ&apos;s Lab #1: Turn &amp; Signal Routing</span>
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1 text-[10px] font-bold">
                {(
                  [
                    ['maximizeRightTurns', 'Max Right Turns'],
                    ['minimizeLeftTurns', 'Min Left Turns'],
                    ['maximizeStopSigns', 'Max Stop Signs'],
                    ['maximizeStopLights', 'Max Stop Lights'],
                    ['hugInsideLane', 'Hug Inside Lane'],
                    ['avoidTraffic', 'Avoid Traffic'],
                    ['avoidUnpaved', 'Avoid Unpaved'],
                  ] as const
                ).map(([key, label]) => {
                  const active = jjLab.routing[key];
                  return (
                    <button
                      key={key}
                      onClick={() => toggleLabRouteFlag(key)}
                      className={`py-1.5 px-1.5 rounded-md border text-left transition-colors ${
                        active
                          ? 'bg-fuchsia-600 text-white border-fuchsia-400'
                          : isLight
                            ? 'bg-slate-100 text-slate-700 border-slate-300'
                            : 'bg-zinc-950 text-zinc-400 border-zinc-800'
                      }`}
                    >
                      {active ? '✓ ' : ''}
                      {label}
                    </button>
                  );
                })}
              </div>

              <div className={`text-[9px] leading-snug ${muted}`}>
                {route?.diagnostics?.algorithm === 'EDGE_BASED_ASTAR' || route?.diagnostics?.algorithm === 'OSM_TILE_ASTAR'
                  ? 'Active on local edge-state A*: turn angles & OSM stop signs/signals actively shape the path.'
                  : route?.diagnostics?.algorithm === 'HYBRID_STREET_HWY'
                    ? 'Hybrid route: turn sculpting shapes the city main-street legs and the signed-highway middle (turn angles only — the NA layer has no stop-sign/signal data to sculpt).'
                  : route?.diagnostics?.algorithm === 'NA_ROADNET_ASTAR'
                    ? 'Signed-highway route: turn sculpting (left/right) applies; stop-sign/signal sculpting needs local OSM packs or a city sector.'
                  : route?.diagnostics?.algorithm === 'OSRM_LIVE_OSM'
                    ? 'Active route is a server OSRM itinerary (turn counts tracked). Download a local road pack or load an HD sector for turn-sculpted rerouting.'
                    : 'Turn & signal sculpting applies automatically whenever local road packs or HD street sectors cover the route.'}
              </div>

              <button
                onClick={onRecomputeWithLab}
                className="w-full py-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-black font-extrabold text-[10.5px] flex items-center justify-center gap-1"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>RECOMPUTE ACTIVE ROUTE</span>
              </button>

              {/* Active Route Turn, Inside-Lane & Signal Breakdown */}
              {route && (
                <div className="space-y-1 pt-0.5">
                  <div className="grid grid-cols-4 gap-1 text-center tabular-nums">
                    <div className={`p-1 rounded ${isLight ? 'bg-slate-100' : 'bg-black/60'}`}>
                      <div className={`text-[8px] ${muted}`}>RIGHT</div>
                      <div className="font-extrabold text-emerald-500">{route.analytics ? route.analytics.rightTurns : turnCounts?.right}</div>
                    </div>
                    <div className={`p-1 rounded ${isLight ? 'bg-slate-100' : 'bg-black/60'}`}>
                      <div className={`text-[8px] ${muted}`}>LEFT</div>
                      <div className="font-extrabold text-rose-500">{route.analytics ? route.analytics.leftTurns : turnCounts?.left}</div>
                    </div>
                    <div className={`p-1 rounded ${isLight ? 'bg-slate-100' : 'bg-black/60'}`}>
                      <div className={`text-[8px] ${muted}`}>STOPS</div>
                      <div className="font-extrabold text-amber-500">{route.analytics && route.analytics.controlsSurveyed === true ? route.analytics.stopSigns : 'n/a'}</div>
                    </div>
                    <div className={`p-1 rounded ${isLight ? 'bg-slate-100' : 'bg-black/60'}`}>
                      <div className={`text-[8px] ${muted}`}>LIGHTS</div>
                      <div className="font-extrabold text-sky-500">{route.analytics && route.analytics.controlsSurveyed === true ? route.analytics.stopLights : 'n/a'}</div>
                    </div>
                  </div>
                  {!route.analytics ? (
                    <div className={`text-[8.5px] leading-snug ${muted}`}>
                      Turn counts come from this route&apos;s manoeuvres. Stop-sign/signal counts need surveyed OSM control nodes (city sectors or downloaded road packs); none are claimed here.
                    </div>
                  ) : route.analytics.controlsSurveyed === false ? (
                    <div className={`text-[8.5px] leading-snug ${muted}`}>
                      This sector has no surveyed stop/signal nodes, so nothing is inferred: STOPS/LIGHTS are n/a and the Max Stop Signs / Max Stop Lights options have no effect here.
                    </div>
                  ) : (
                    <div className={`text-[8.5px] leading-snug ${muted}`}>
                      Stop-sign / signal counts are surveyed OpenStreetMap nodes (highway=stop / traffic_signals) at junctions on this path — not inferred from road class.
                    </div>
                  )}
                  {(
                    <div className={`px-1.5 py-1 rounded text-[9.5px] font-mono space-y-1 ${isLight ? 'bg-emerald-50 text-emerald-800' : 'bg-emerald-950/60 text-emerald-300'}`} data-inside-lane>
                      <div className="flex flex-wrap gap-1 pb-0.5">
                        {INSIDE_SCOPE_ORDER.map((sc) => (
                          <button
                            key={sc}
                            type="button"
                            onClick={() => { setInsideScope(sc); writeInsideLineScope(sc); }}
                            className={`px-1.5 py-0.5 rounded text-[8px] font-bold border ${
                              insideScope === sc
                                ? 'bg-emerald-500 text-black border-emerald-300'
                                : isLight
                                  ? 'bg-white text-emerald-900 border-emerald-300'
                                  : 'bg-black/60 text-emerald-300 border-emerald-800'
                            }`}
                          >
                            {scopeBadgeLabel(sc, units === 'metric' ? 'metric' : 'imperial').replace(/ route$/, '')}
                          </button>
                        ))}
                      </div>
                      <div className="flex justify-between">
                        <span>Selected scope ({scopeBadgeLabel(insideScope, units === 'metric' ? 'metric' : 'imperial', lanePotential?.routeKm)}):</span>
                        <b>
                          {lanePotential
                            ? fmtLane(insideScope === 'ENTIRE_ROUTE' ? lanePotential.totalM : insideScope === 'REMAINING' ? lanePotential.aheadM : lanePotential.windowM)
                            : '—'}
                        </b>
                      </div>
                      <div className="flex justify-between">
                        <span>Entire route / remaining ahead:</span>
                        <b>{lanePotential ? `${fmtLane(lanePotential.totalM)} / ${fmtLane(lanePotential.aheadM)}` : '—'}</b>
                      </div>
                      <div className="flex justify-between opacity-90">
                        <span>Lane-tagged / class-modeled:</span>
                        <b>{lanePotential ? `${fmtLane(lanePotential.surveyedM)} / ${fmtLane(lanePotential.modeledM)}` : '—'}</b>
                      </div>
                      <div className="flex justify-between opacity-90">
                        <span>Curved arc / mean diameter (2R):</span>
                        <b>{lanePotential ? `${fmtDist(lanePotential.totalCurveArcKm, units)} · ${lanePotential.meanCurveDiameterM} m` : '—'}</b>
                      </div>
                      <div className="flex justify-between opacity-90">
                        <span>Curves (OSM / modeled) · slope adj:</span>
                        <b>{lanePotential ? `${lanePotential.bends} (${lanePotential.measuredBends}/${lanePotential.assumedBends}) · ${lanePotential.hasRealDemSlope ? `-${lanePotential.slopeReductionM.toFixed(2)}m` : 'flat model'}` : '—'}</b>
                      </div>
                      <div className={`text-[8px] mt-0.5 ${isLight ? 'text-emerald-800/80' : 'text-emerald-400/80'}`}>
                        3D helical curve physics: ΔS = √(L² + Δz²) − √((L − w·θ)² + Δz²), integrating lane width offset w, curved arc length L, semicircle diameter D = 2R = 2L/θ, and real DEM grade Δz/L. OSM lane counts and modeled counts are reported separately; width is assumed. Slope is used only where DEM resolution and surface coverage support it. Advisory comparison only — never modifies GPS odometer or instructs illegal lane changes.
                      </div>
                    </div>
                  )}
                  {route.analytics?.trafficNotice && (
                    <div className={`text-[9px] leading-snug ${muted}`}>
                      {route.analytics.trafficNotice}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* JJ's Lab Function #2: Eco-Glide & Corner Speed Advisor */}
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`}>
              <div className="flex items-center justify-between">
                <span className="font-extrabold text-[11px] text-emerald-500 flex items-center gap-1">
                  <FlaskConical className="w-3.5 h-3.5" />
                  <span>JJ&apos;s Lab #2: Eco-Glide &amp; Corner HUD</span>
                </span>
                <button
                  onClick={() =>
                    onUpdateJjLab({ ...jjLab, ecoGlideEnabled: !jjLab.ecoGlideEnabled })
                  }
                  className={`px-2 py-0.5 rounded text-[9.5px] font-extrabold ${
                    jjLab.ecoGlideEnabled
                      ? 'bg-emerald-500 text-black'
                      : 'bg-zinc-800 text-zinc-400'
                  }`}
                >
                  {jjLab.ecoGlideEnabled ? 'ON' : 'OFF'}
                </button>
              </div>
              <div className={`text-[10px] ${muted}`}>
                Computes corner curvature from route vertices + grade-adjusted lift-and-coast distances. Terrain source:{' '}
                <b className="text-emerald-400">
                  {route?.diagnostics?.elevationSource === 'SRTM_HGT'
                    ? 'SRTM .HGT (Real)'
                    : route?.diagnostics?.elevationSource === 'TERRARIUM_DEM'
                      ? 'SRTM/NED Terrarium DEM (Real)'
                      : route?.diagnostics?.elevationSource === 'COPERNICUS_DEM_90M'
                        ? 'Copernicus/SRTM 90m DEM (Real)'
                        : route?.diagnostics?.elevationSource === 'HYPSOMETRIC_MODEL'
                          ? 'Terrain Estimate Only (No Coast Cues)'
                          : 'No Terrain DEM'}
                </b>
                .
              </div>
              <div className="grid grid-cols-3 gap-1 text-[9.5px] font-bold">
                {(
                  [
                    [0.10, 'Easy 0.10g'],
                    [0.15, 'Default 0.15g'],
                    [0.18, 'Upper 0.18g'],
                  ] as const
                ).map(([gVal, lbl]) => (
                  <button
                    key={gVal}
                    onClick={() => { onUpdateJjLab({ ...jjLab, cornerWarnG: gVal }); try { saveVehicleEnvelope(selectedVehicleId, { ...vehicleEnvelope, lateralG: gVal, source: 'user' }); } catch { /* setup panel reports storage failures */ } }}
                    className={`py-1 rounded border ${
                      vehicleEnvelope.lateralG === gVal
                        ? 'bg-emerald-500 text-black border-emerald-400'
                        : isLight
                          ? 'bg-slate-100 text-slate-700 border-slate-300'
                          : 'bg-zinc-950 text-zinc-400 border-zinc-800'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <p data-corner-model-source className={`text-[8px] leading-snug ${muted}`}>
                Corner display target: {cornerInputs.effectiveG.toFixed(3)}g · {cornerInputs.matchedTest ? `${cornerInputs.matchedTest.year} ${cornerInputs.matchedTest.testedModel} published dry skidpad ${cornerInputs.matchedTest.measuredG.toFixed(2)}g, capped to 20% of the test` : 'no exact year/trim/tire test selected; default comfort assumption, not an average of all cars'}. Neither predicts maximum safe speed. Posted limits, conditions and sight distance take precedence.
              </p>
              <div className={`px-1.5 py-1 rounded text-[9px] font-mono space-y-0.5 ${isLight ? 'bg-slate-100 text-slate-800' : 'bg-black/50 text-zinc-200'}`} data-ecoglide-readout>
                {cornerAdvisory.available && cornerAdvisory.radiusM !== null ? (
                  <>
                    <div className="flex justify-between">
                      <span>Tightest bend ahead ({cornerAdvisory.aheadMeters} m):</span>
                      <b>R={cornerAdvisory.radiusM} m (Ø={cornerAdvisory.diameterM ?? cornerAdvisory.radiusM * 2} m) · {cornerAdvisory.predictedLateralG}g</b>
                    </div>
                    <div className="flex justify-between">
                      <span>Advisory corner speed:</span>
                      <b className={cornerAdvisory.requiresSlowdown ? 'text-amber-400' : 'text-emerald-400'}>
                        {fmtSpeed(cornerAdvisory.advisorySpeedMps ?? 0, units)} {speedUnit(units)}
                      </b>
                    </div>
                    <div className="flex justify-between">
                      <span>DEM coast-down cue:</span>
                      <b>
                        {cornerAdvisory.demCoastDistanceM !== null
                          ? `${cornerAdvisory.demCoastDistanceM} m (${cornerAdvisory.gradePct ?? 0}% grade)`
                          : cornerAdvisory.demVerified
                            ? 'No slowdown needed'
                            : 'Needs real DEM'}
                      </b>
                    </div>
                  </>
                ) : (
                  <div className={muted}>{cornerAdvisory.reason || 'Activate a route to compute corner curvature.'}</div>
                )}
              </div>
            </div>

            {/* JJ's Lab Function #3: Emergency U-Turn Median Crossovers (Visual Aerial Parser + GPS/Mile-Marker DB) */}
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`} data-median-crossover-lab>
              <div className="flex items-center justify-between gap-1">
                <span className="font-extrabold text-[10.5px] text-amber-500 flex items-center gap-1">
                  <FlaskConical className="w-3.5 h-3.5" />
                  <span>JJ&apos;s Lab #3: Emergency Medians</span>
                </span>
                <span className="text-[9px] font-mono font-bold text-amber-400">
                  {filteredMedians.length}/{medianCrossovers.length} saved
                </span>
              </div>
              <div className={`text-[8.5px] leading-snug ${muted}`}>
                Live aerial parser scans divided-highway center medians for ungrassed paved/bare openings (&ge;4.5 m) and logs absolute GPS + relative highway mile marker to PostgreSQL &amp; offline IndexedDB.
              </div>
              <div className="rounded border border-rose-600/50 bg-rose-950/40 px-1.5 py-1 text-[8px] font-bold text-rose-200 leading-snug">
                OFFICIAL / EMERGENCY VEHICLES ONLY — visual aerial detections are unverified candidates; obey posted signage &amp; traffic laws.
              </div>
              <div className="flex gap-1">
                {onScanMedianCrossovers && (
                  <button
                    onClick={onScanMedianCrossovers}
                    disabled={medianScanBusy}
                    className="flex-1 py-1.5 rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-black font-extrabold text-[9.5px]"
                  >
                    {medianScanBusy ? 'SCANNING…' : 'SCAN MEDIANS'}
                  </button>
                )}
                {filteredMedians.length > 0 && (
                  <button
                    onClick={handleExportMedians}
                    className={`px-2 py-1.5 rounded-md border font-bold text-[9px] flex items-center gap-1 ${isLight ? 'bg-slate-100 border-slate-300 text-slate-700' : 'bg-zinc-950 border-zinc-700 text-zinc-200'}`}
                  >
                    <Download className="w-3 h-3" /> GeoJSON
                  </button>
                )}
              </div>
              {medianCrossovers.length > 0 && (
                <>
                  <div className="grid grid-cols-3 gap-1 text-[8.5px] font-bold">
                    {(['ALL', 'OSM', 'AERIAL'] as const).map((f) => (
                      <button
                        key={f}
                        onClick={() => setMedianFilter(f)}
                        className={`py-0.5 rounded border ${medianFilter === f ? 'bg-amber-500 text-black border-amber-400' : isLight ? 'bg-slate-100 border-slate-300 text-slate-600' : 'bg-zinc-950 border-zinc-800 text-zinc-400'}`}
                      >
                        {f === 'ALL' ? 'All' : f === 'OSM' ? 'OSM Tagged' : 'Aerial Cand.'}
                      </button>
                    ))}
                  </div>
                  <div className="space-y-1 max-h-32 overflow-y-auto watch-scroll">
                    {filteredMedians.slice(0, 12).map((mc, idx) => (
                      <button
                        key={`${mc.lat}-${mc.lon}-${idx}`}
                        onClick={() => { onJumpToModel3D(mc.lat, mc.lon); onClose(); }}
                        className={`w-full text-left p-1.5 rounded border text-[9px] ${isLight ? 'bg-slate-50 border-slate-200' : 'bg-black/50 border-zinc-800'}`}
                      >
                        <div className="flex items-center justify-between font-bold">
                          <span className="text-amber-400">
                            {mc.highwayRef} {mc.direction} {typeof mc.mileMarker === 'number' && Number.isFinite(mc.mileMarker) ? `· MM ${mc.mileMarker.toFixed(1)}` : ''}
                          </span>
                          <span className="font-mono text-[8px] text-zinc-400">
                            {mc.source === 'OSM_TAGGED' ? 'OSM' : `AERIAL ${Math.round(mc.confidence * 100)}%`}
                          </span>
                        </div>
                        <div className={`font-mono text-[8px] tabular-nums ${muted}`}>
                          GPS {mc.lat.toFixed(5)}, {mc.lon.toFixed(5)} · {Number.isFinite(mc.gapWidthM)?`${mc.gapWidthM} m gap`:'Width not surveyed'}{Number.isFinite(mc.vegetationRatio)?` · vegetation ${Math.round(mc.vegetationRatio*100)}%`:''}
                        </div>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>

            {/* JJ's Lab Function #4: Apple Watch RAM & Battery Efficiency Governor */}
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`} data-watch-efficiency-lab>
              <div className="flex items-center justify-between gap-1">
                <span className="font-extrabold text-[10.5px] text-sky-400 flex items-center gap-1">
                  <Cpu className="w-3.5 h-3.5" />
                  <span>JJ&apos;s Lab #4: Watch RAM &amp; Battery</span>
                </span>
                <span className={`text-[8.5px] font-mono font-bold px-1.5 py-0.5 rounded ${efficiencyReport.headroomStatus === 'OPTIMAL' ? 'bg-emerald-950 text-emerald-300' : efficiencyReport.headroomStatus === 'ELEVATED' ? 'bg-amber-950 text-amber-300' : 'bg-rose-950 text-rose-300'}`}>
                  {efficiencyReport.profile} · {efficiencyReport.utilizationPct}%
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1 text-center tabular-nums text-[9.5px]">
                <div className={`p-1 rounded ${isLight ? 'bg-slate-100' : 'bg-black/60'}`}>
                  <div className={`text-[7.5px] font-bold ${muted}`}>3D SAT+DEM</div>
                  <div className="font-extrabold text-amber-400">~{efficiencyReport.enduranceHours.mode3dSat}h</div>
                </div>
                <div className={`p-1 rounded ${isLight ? 'bg-slate-100' : 'bg-black/60'}`}>
                  <div className={`text-[7.5px] font-bold ${muted}`}>2D TOPO</div>
                  <div className="font-extrabold text-emerald-400">~{efficiencyReport.enduranceHours.mode2dTopo}h</div>
                </div>
                <div className={`p-1 rounded ${isLight ? 'bg-slate-100' : 'bg-black/60'}`}>
                  <div className={`text-[7.5px] font-bold ${muted}`}>ULTRA AOD</div>
                  <div className="font-extrabold text-sky-400">~{efficiencyReport.enduranceHours.modeUltraAod}h</div>
                </div>
              </div>
              <div className={`text-[8.5px] font-mono tabular-nums ${muted}`}>
                Tracked JS caches: {fmtKb(efficiencyReport.trackedAppBytes)} / {fmtKb(efficiencyReport.targetBudgetBytes)} · {efficiencyReport.livePowerMw} mW model ({efficiencyReport.batteryCapacityWh} Wh)
              </div>
              <div className={`text-[8px] leading-snug ${muted}`}>
                {efficiencyReport.recommendations[0]} {efficiencyReport.honestyDisclosure}
              </div>
              <button
                onClick={() => void handleTrimTransientCaches()}
                className={`w-full py-1 rounded border text-[9px] font-bold ${isLight ? 'bg-slate-100 border-slate-300 text-slate-700' : 'bg-zinc-950 border-zinc-700 text-zinc-200'}`}
              >
                TRIM TRANSIENT TILE CACHE (KEEP SAVED MAPS)
              </button>
              {trimMsg && <div className="text-[8.5px] font-mono text-emerald-400">{trimMsg}</div>}
            </div>

            {/* JJ's Lab Function #5: Real DEM Topo Slope, Aspect & Local Relief Lab */}
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`} data-topo-dem-lab>
              <div className="flex items-center justify-between gap-1">
                <span className="font-extrabold text-[10.5px] text-emerald-400 flex items-center gap-1">
                  <FlaskConical className="w-3.5 h-3.5" />
                  <span>JJ&apos;s Lab #5: Real DEM Slope &amp; Aspect</span>
                </span>
                <span className="text-[8.5px] font-mono text-zinc-400">
                  {demTopoReport.available ? demTopoReport.gradeClass : 'NO DEM'}
                </span>
              </div>
              {demTopoReport.available ? (
                <div className="grid grid-cols-2 gap-1 text-[9.5px] font-mono tabular-nums">
                  <div className={`p-1 rounded ${isLight ? 'bg-slate-100' : 'bg-black/60'}`}>
                    <div className={`text-[7.5px] ${muted}`}>DEM ELEVATION</div>
                    <div className="font-bold text-emerald-400">
                      {units === 'imperial' ? `${Math.round((demTopoReport.elevationM ?? 0) * 3.28084)} ft` : `${demTopoReport.elevationM} m`}
                    </div>
                  </div>
                  <div className={`p-1 rounded ${isLight ? 'bg-slate-100' : 'bg-black/60'}`}>
                    <div className={`text-[7.5px] ${muted}`}>TERRAIN SLOPE</div>
                    <div className="font-bold text-amber-400">
                      {demTopoReport.slopePct}% ({demTopoReport.slopeDeg}°)
                    </div>
                  </div>
                  <div className={`p-1 rounded ${isLight ? 'bg-slate-100' : 'bg-black/60'}`}>
                    <div className={`text-[7.5px] ${muted}`}>DOWNHILL ASPECT</div>
                    <div className="font-bold text-sky-400">
                      {demTopoReport.aspectCompass ? `${demTopoReport.aspectCompass} (${demTopoReport.aspectDeg}°)` : 'Level'}
                    </div>
                  </div>
                  <div className={`p-1 rounded ${isLight ? 'bg-slate-100' : 'bg-black/60'}`}>
                    <div className={`text-[7.5px] ${muted}`}>300m LOCAL RELIEF</div>
                    <div className="font-bold">
                      {units === 'imperial' ? `${Math.round((demTopoReport.localRelief300mM ?? 0) * 3.28084)} ft` : `${demTopoReport.localRelief300mM} m`}
                    </div>
                  </div>
                </div>
              ) : (
                <div className={`text-[8.5px] leading-snug ${muted}`}>
                  {demTopoReport.reason} No elevation or slope is fabricated without cached Terrarium/SRTM DEM tiles.
                </div>
              )}
              <div className={`text-[8px] leading-snug ${muted}`}>{demTopoReport.sourceNote}</div>
            </div>
          </>
        )}

        {tab === 'MODELS' && (
          <>
            <section data-infrastructure-templates className={`rounded-lg border p-2 space-y-2 ${card}`}>
              <h3 className="font-black text-amber-300">Infrastructure templates</h3>
              <p className="text-[9px]">Illustrative low-poly models, placed only when you request it. Dimensions and location are not surveyed. They do not lift roads or prove a real bridge/toll station exists.</p>
              <div className="grid grid-cols-2 gap-1">
                {(['overpass', 'toll-station'] as InfrastructureTemplate[]).map(kind => <button type="button" key={kind} className="min-h-9 rounded border border-amber-400/40 bg-amber-950/30 p-2 text-[9px] font-bold text-amber-200" onClick={async () => {
                  try { const added = await addAndPersistModel3D(createInfrastructureModel(kind, userLat, userLon)); setModelMsg(`${added.name} placed at the current position. Illustration only—not a mapped structure.`); onModelsChanged(); }
                  catch { setModelMsg('Model could not be persisted. Device storage may be unavailable.'); }
                }}>Place illustrative {kind === 'overpass' ? 'overpass' : 'toll station'} here</button>)}
              </div>
            </section>
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`}>
              <div className="flex items-center justify-between">
                <span className="font-extrabold text-[11px] text-amber-500 flex items-center gap-1">
                  <Box className="w-3.5 h-3.5" />
                  <span>Import 3D Landmarks (.OBJ / .JSON)</span>
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="text"
                  value={modelName}
                  onChange={(e) => setModelName(e.target.value)}
                  placeholder="Model Name"
                  className={`rounded px-1.5 py-1 text-[10.5px] border ${
                    isLight
                      ? 'bg-slate-100 border-slate-300 text-slate-900'
                      : 'bg-zinc-950 border-zinc-700 text-white'
                  }`}
                />
                <div className="flex items-center gap-1">
                  <input
                    type="number"
                    min={10}
                    max={200}
                    value={modelScaleM}
                    onChange={(e) => setModelScaleM(Number(e.target.value))}
                    className={`w-full rounded px-1.5 py-1 text-[10.5px] border tabular-nums ${
                      isLight
                        ? 'bg-slate-100 border-slate-300 text-slate-900'
                        : 'bg-zinc-950 border-zinc-700 text-white'
                    }`}
                  />
                  <span className={`text-[9.5px] ${muted}`}>m</span>
                  <input
                    type="color"
                    value={modelColor}
                    onChange={(e) => setModelColor(e.target.value)}
                    className="w-7 h-6 rounded border-0 bg-transparent cursor-pointer shrink-0"
                  />
                </div>
              </div>

              <input
                ref={fileRef}
                type="file"
                accept=".obj,.OBJ,.json,.JSON"
                onChange={handleImportModelFile}
                className="hidden"
              />

              <div className="grid grid-cols-2 gap-1">
                <button
                  onClick={() => fileRef.current?.click()}
                  className="py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white font-extrabold text-[10px] flex items-center justify-center gap-1"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Import .OBJ</span>
                </button>
                <button
                  onClick={handlePlaceSampleTower}
                  className="py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-black font-extrabold text-[10px] flex items-center justify-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Place Here</span>
                </button>
              </div>

              <button
                onClick={handleDownloadSampleObj}
                className={`w-full py-1 rounded border text-[9.5px] font-bold flex items-center justify-center gap-1 ${
                  isLight
                    ? 'bg-slate-100 border-slate-300 text-slate-700'
                    : 'bg-zinc-950 border-zinc-700 text-zinc-300'
                }`}
              >
                <Download className="w-3 h-3" />
                <span>Download Sample .OBJ Template</span>
              </button>

              {modelMsg && (
                <div className="text-[9.5px] font-mono text-emerald-500">{modelMsg}</div>
              )}
            </div>

            {/* Installed 3D Models List */}
            <div className="space-y-1">
              <div className={`text-[9.5px] font-bold uppercase ${muted}`}>
                Database ({models.length} 3D Models)
              </div>
              {models.map((m) => (
                <div
                  key={m.id}
                  className={`p-1.5 rounded-lg border flex items-center justify-between gap-1.5 ${card}`}
                >
                  <button
                    onClick={() => {
                      onJumpToModel3D(m.lat, m.lon);
                      onClose();
                    }}
                    className="text-left min-w-0 flex-1"
                  >
                    <div className="font-bold text-[10.5px] no-trunc flex items-center gap-1">
                      <span
                        className="inline-block w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: m.color }}
                      />
                      <span>{m.name}</span>
                    </div>
                    <div className={`text-[9px] font-mono ${muted}`}>
                      {m.vertexCount}v • {m.faceCount}f • {m.scaleM}m • {fmtKb(m.bytes)}
                    </div>
                  </button>
                  {!m.isBuiltin && (
                    <button
                      onClick={async () => {
                        await deleteCustomModel3D(m.id);
                        onModelsChanged();
                      }}
                      className="p-1.5 rounded bg-rose-600/20 text-rose-500 hover:bg-rose-600 hover:text-white"
                      aria-label="Delete model"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
