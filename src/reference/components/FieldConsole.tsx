import { NetworkStatus } from './NetworkStatus';
import { CivicMetrics } from './CivicMetrics';
import { Landmark as PlacesIcon, Waypoints as BackboneIcon } from 'lucide-react';
import { RouteWeatherReadout } from './RouteWeatherReadout';
import { WorkspacePlanner } from './WorkspacePlanner';
import { SavedJourneys } from './SavedJourneys';
import type { JourneyInput } from '@/lib/journeys';
import { installOfflineMode, isForcedOffline, setForcedOffline, OFFLINE_MODE_EVENT } from '../engine/offlineMode';
import { AUTO_DOWNLOAD_EVENT, refreshAutoDownloadStats } from '../engine/autoDownload';
import { RuntimeDiagnostics } from './RuntimeDiagnostics';
import React, { useEffect, useRef, useState } from 'react';
import {
  Navigation,
  Bookmark,
  Layers,
  Activity,
  ArrowUpRight,
  ChevronDown,
  Watch,
  Maximize2,
  Settings2,
  Flag,
  MapPin,
  Play,
  Pause,
  Orbit,
  Satellite,
  Box,
  Mountain,
  FlaskConical,
  Route,
  Database,
  Check,
  Copy,
  X,
  SlidersHorizontal,
  HardDrive,
  PanelTop,
  Columns2,
  Map,
  Wifi,
  WifiOff,
  ChevronRight,
  ShieldCheck,
  CloudRain,
  Download,
} from 'lucide-react';
import type { WatchExternalControls } from './WatchApp';
import { FieldLibrary } from './FieldLibrary';
import { RADAR_SEVERITY_SCALE } from '../engine/weatherFx';
import { IMAGERY_SOURCE_META } from '../engine/imageryCache';
import { ground3dStats } from '../engine/ground3d';
import { corridorCacheSummary } from '../engine/osmCorridor';

type Connectivity = {
  generatedAt: string;
  graph: { edges: number; signedEdges?: number; unnumberedEdges?: number; totalKm: number; datasetSharePct?: number; components: number; mainComponentPct: number; binaryBytes: number; moduleBytes?: number; roadLengthReferenceKm?: number };
  summary: Record<'US' | 'CA' | 'MX', { jurisdictions: number; reachable: number }>;
  total: { jurisdictions: number; reachable: number; ringRoutesOk: number; ringRoutesTried: number };
  guidance?: { route: string; km: number; steps: number };
  combinedExample?: { route: string; km?: number; inferredLinks?: number; inferredKm?: number; reason?: string };
  noInterstate?: { reachable: number; jurisdictions: number; ringOk: number; ringTried: number; largestPiecePct: number; pieces: number };
  noInterstateNoState?: { reachable: number; jurisdictions: number; byCountry?: Record<string, { jurisdictions: number; reachable: number }>; ringOk: number; ringTried: number; largestPiecePct: number; pieces: number };
  unnumberedLocalOnly?: { activeNodes: number; largestPieceNodes: number; largestPiecePctOfActive: number; pieces: number };
  stateRoutesOnly?: { nodes: number; pieces: number; largestPieceNodes: number; largestPiecePct: number; reachableFromHub: number; jurisdictions: number; sameJurisdictionPairsOk: number; sameJurisdictionPairsTried: number };
  ferryLinks?: Array<{ name: string; km: number; hours: number }>;
  viaModelledFerry?: string[];
  unreachable: Array<{ country: string; code: string; place: string; reason: string }>;
};
type NationalAudit = { generatedAt: string; counties: { hosted: number; catalog: number; missing: Array<{ fips: string; county: string }> }; features: number; vertices: number; carRoadKm: number; coverage: { countyFilesPct: number; usShareOfNaRoadReferencePct: number }; ratios: { carRoadKmPctOfUsReference: number; carRoadKmPctOfNaReference: number }; policies: Record<string, { label: string; allowedKm: number; largestComponentPct: number; lower48HubsConnected: number; lower48Hubs: number; pairs: Array<{ from: string; to: string; connected: boolean }> }> };
import { savedMaps } from '../engine/deviceLibrary';
import { fetchLocalCoverage, type LocalCoverageSnapshot } from '../engine/localCoverage';

type Profile = 'S6_40' | 'S6_44' | 'ULTRA_49';
export type StudioDisplayScale = 'fit' | 'native' | 1.5 | 1.75;

const models: Record<Profile, string> = {
  ULTRA_49: 'Watch Ultra · 49 mm (410×502)',
  S6_44: 'Series 6 · 44 mm (368×448)',
  S6_40: 'Series 6 · 40 mm (324×394)',
};
const pages = ['Navigation', 'Map library', 'Saved routes', 'System stats'] as const;
type Page = (typeof pages)[number];

interface Props {
  ctrl: WatchExternalControls | null;
  model: Profile;
  onModel: (s: Profile) => void;
  displayScale: StudioDisplayScale;
  onChangeDisplayScale: (s: StudioDisplayScale) => void;
  pixelReadout: string;
  onSwitchClassicUi: () => void;
  full: () => void;
  url: string;
  settings: React.ReactNode;
  children: React.ReactNode;
}

function Mark() {
  return (
    <svg width="34" height="34" viewBox="0 0 36 36" aria-hidden="true">
      <rect width="36" height="36" rx="9" fill="#c8f18f" />
      <path d="M5.5 25.5 16.2 7l5.4 9.4 2.4-4.3 7.3 13.4h-5.1l-2.7-5.1-2.9 5.2-5-8.8-5.1 8.7z" fill="#1b281a" /><path d="m13 12.5 3.2-5.5 3.2 5.6-3.1-1.7z" fill="#465b35" />
    </svg>
  );
}

function Switch({
  on,
  change,
  label,
  icon,
  meta,
}: {
  on: boolean;
  change: () => void;
  label: string;
  icon: React.ReactNode;
  meta: string;
}) {
  return (
    <button role="switch" aria-checked={on} onClick={change} className="layer-switch">
      <span className="layer-symbol">{icon}</span>
      <span>
        <b>{label}</b>
        <small>{meta}</small>
      </span>
      <i className={on ? 'toggle on' : 'toggle'}>
        <i />
      </i>
    </button>
  );
}

function Coverage({ snapshot }: { snapshot: LocalCoverageSnapshot | null }) {
  const [geoFilter, setGeoFilter] = useState('');
  const [autoStat, setAutoStat] = useState('Not measured');
  const [net, setNet] = useState<Connectivity | null>(null);
  const [tigerAudit, setTigerAudit] = useState<NationalAudit | null>(null);
  const [masterMap, setMasterMap] = useState<{ totals: { neighborhoodShards: number; geofabrikGraphs?: number; tigerChunks: number; prisecStates: number } } | null>(null);
  const [corr, setCorr] = useState<{ pieces: number; bytes: number; points: number; oldest: string | null } | null | undefined>(undefined);
  useEffect(() => { void corridorCacheSummary().then(setCorr).catch(() => setCorr(null)); }, []);
  useEffect(() => {
    let live = true;
    fetch('/continental-connectivity.json').then((r) => (r.ok ? r.json() : null)).then((d) => { if (live && d?.total) setNet(d as Connectivity); }).catch(() => {});
    fetch('/master-map.json').then((r) => (r.ok ? r.json() : null)).then((d) => { if (live && d?.totals) setMasterMap(d); }).catch(() => {});
    if ((snapshot?.offlineMetros?.metrosInstalled ?? 0) > 0) fetch('/tiger/national-audit.json').then((r) => (r.ok ? r.json() : null)).then((d) => { if (live && d?.counties) setTigerAudit(d as NationalAudit); }).catch(() => {});
    return () => { live = false; };
  }, []);
  useEffect(() => {
    const show = (s: { storedTiles: number; storedBytes: number }) => setAutoStat(`${s.storedTiles.toLocaleString()} USGS imagery/topo tiles · ${(s.storedBytes / 1048576).toFixed(1)} MB (this browser only)`);
    const on = (e: Event) => show((e as CustomEvent).detail);
    addEventListener(AUTO_DOWNLOAD_EVENT, on); void refreshAutoDownloadStats().then(show).catch(() => {});
    return () => removeEventListener(AUTO_DOWNLOAD_EVENT, on);
  }, []);
  const atlas = snapshot?.fieldAtlas,
    pg = snapshot?.postgres,
    gf = snapshot?.geofabrikSummary,
    rw = snapshot?.realWorldPercentages,
    cityAvail = snapshot?.assetAvailability?.citySectorFiles,
    stateRows = snapshot?.stateCoverage ?? [];
  const fq = geoFilter.trim().toLowerCase();
  const visibleStates = stateRows.filter(
    (s) => !fq || s.abbr.toLowerCase().includes(fq) || s.name.toLowerCase().includes(fq) || s.shardCities.some((c) => c.toLowerCase().includes(fq))
  );
  return (
    <div className="coverage-view">
      <div className="coverage-ledger-bar">
        <span><ShieldCheck size={16} /> Current workspace · transparent by design</span>
        <a href="/feature-ledger.md" download>Features &amp; counts <Download size={13} /></a>
        <a href="/task-ledger.md" download>Unfinished tasks <Download size={13} /></a>
      </div>
      <CivicMetrics civic={snapshot?.civic} pharmacy24={snapshot?.pharmacy24} museums={snapshot?.museums} />
      <div className="coverage-tiles">
        {[
          [Database, 'Road way rows', pg?.osmWays],
          [MapPin, 'Address nodes', pg?.addresses],
          [Box, 'Building footprints', atlas?.bundledBuildings],
          [Route, 'Directed shards', snapshot?.directedGraphs?.shards],
          [BackboneIcon, 'Seam groups', snapshot?.directedGraphs?.seamGroups],
          [PlacesIcon, 'Places', pg?.pois],
        ].map(([I, label, n]) => {
          const Icon = I as typeof Database;
          return (
            <div className="coverage-value" key={String(label)}>
              <Icon size={17} />
              <small>{String(label)}</small>
              <b>{typeof n === 'number' ? n.toLocaleString() : '—'}</b>
            </div>
          );
        })}
      </div>
      <section className="console-card coverage-table">
        <h2>
          <Activity size={17} /> Coverage &amp; Geofabrik State Inventory
        </h2>
        <p>Counts distinguish verified server files, PostgreSQL rows, archived source receipts, and maps saved on this device.</p>
        {[
          ['Database', snapshot?.databaseLive ? `Connected · measured PostgreSQL rows (${pg?.regionReceipts ?? 0} seeded shard areas)` : pg ? 'Offline snapshot' : 'Unavailable'],
          ['Directed graph inventory', snapshot?.directedGraphs ? `${snapshot.directedGraphs.shards.toLocaleString()} SHA-256-verified shards (${snapshot.directedGraphs.neighborhoods} neighborhoods + ${snapshot.directedGraphs.regionalAndMetro} regional/metro/backbone packs) · ${snapshot.directedGraphs.seamGroups ?? '—'} connected seam groups · ${snapshot.directedGraphs.verifiedJoins ?? '—'} verified joins. This is installed topology, not complete North America or legal-turn certification.` : 'Inventory unavailable'],
          ['Bundled routing', `${atlas?.neighborhoods ?? '—'} city-center WNG5 excerpts (${stateRows.filter(s => s.country === 'US' && s.shards > 0).length}/51 US jurisdictions + ${stateRows.filter(s => s.country === 'CA').reduce((n,s) => n+s.shards,0)} CA + ${stateRows.filter(s => s.country === 'MX').reduce((n,s) => n+s.shards,0)} MX excerpts) · ${gf?.installedStatePacks ?? '—'} regional Geofabrik packs on server disk`],
          ['Geofabrik DB pipeline', pg ? `${(pg.geofabrikWays ?? 0).toLocaleString()} Geofabrik way rows · ${pg.highwayMilestones.toLocaleString()} milestones & ${pg.medianCrossovers} median openings seeded in PostgreSQL` : 'Unavailable'],
          ['Verified Geofabrik packs', gf ? `${gf.installedStatePacks}/${gf.totalUsJurisdictions} US jurisdictions have a hosted regional pack · ${(gf.installedWayRecords ?? 0).toLocaleString()} source ways · ${(gf.installedAddressNodes ?? 0).toLocaleString()} mapped address nodes · save under Map library → State index` : 'Unavailable'],
          ['Verified Canadian/Mexican regional packs', snapshot?.internationalRegional?.length ? `${snapshot.internationalRegional.length} hosted, SHA-256 checked: ${snapshot.internationalRegional.map(r => `${r.id} (${r.country}): ${r.ways.toLocaleString()} mapped source ways, ${r.addressNodes.toLocaleString()} tagged address nodes`).join(' · ')}. Not additional US jurisdictions; local street data is bounded by each extract, not continent-wide access.` : 'No locally verified Canadian/Mexican regional pack; the overview is planning-only.'],
          ['Highway backbone (OSM)', snapshot?.backbone ? `${snapshot.backbone.regions} verified shards · US ${snapshot.backbone.byCountry.US} · Canada ${snapshot.backbone.byCountry.CA} · Mexico ${snapshot.backbone.byCountry.MX} · ${snapshot.backbone.ways.toLocaleString()} way records · ${snapshot.backbone.edges.toLocaleString()} directed-graph edges · ${(snapshot.backbone.bytes / 1048576).toFixed(1)} MiB. Numbered highways, state/provincial routes and ref'd county roads, with names and one-ways. Not local streets: an address off these roads still needs a local pack or an online route. Regions not listed here are not installed.` : 'No backbone tier measured.'],
          ['Places: colleges · bars/clubs · worship · schools · malls · parks · RV · camp · repair', pg?.poiByCategory ? `${(pg.pois ?? 0).toLocaleString()} PostgreSQL rows — ${Object.entries(pg.poiByCategory).map(([k, v]) => `${k === 'college' ? 'colleges/universities' : k === 'bar' ? 'bars/pubs/clubs' : k === 'school' ? 'high schools' : k === 'mall' ? 'shopping malls' : k === 'park' ? 'named parks' : k === 'rvpark' ? 'RV parks' : k === 'campsite' ? 'campsites' : k === 'autorepair' ? 'auto-repair shops' : k === 'pharmacy24' ? '24-hour pharmacies' : k === 'worship' ? 'places of worship' : k} ${v.places.toLocaleString()} (${v.taggedAddress.toLocaleString()} with a mapper-entered address)`).join(' · ')}. OSM nodes and closed areas only; multipolygon areas are missing; an untagged address stays blank. No census of the real world is used, so no completeness percentage is claimed.` : 'Unavailable'],
          ['Regions pending', gf ? `${gf.remainingStates.length} US jurisdictions without a verified hosted Geofabrik graph. ${gf.catalogedStates} regional receipts are in the catalog (some are archival only).` : '—'],
          ['TIGER county road chunks', `${Number(snapshot?.offlineMetros?.metrosInstalled ?? 0).toLocaleString()} bundled & SHA-256 verified (${((snapshot?.offlineMetros?.bytes ?? 0) / 1048576).toFixed(1)} MB, ${(snapshot?.offlineMetros?.totalRoads ?? 0).toLocaleString()} road features ≈ ${snapshot?.offlineMetros?.usTigerRoadsLayerSharePctApprox ?? 0}% of all 17,864,334 measured US TIGER county road features) · ${atlas?.countySources?.toLocaleString() ?? '—'} of ${atlas?.countyUniverse?.toLocaleString() ?? '—'} Census sources streamable · display/search, not routing`],
          ['US street atlas (TIGER/Line county samples)', `${(snapshot?.offlineMetros?.usCounties ?? 0).toLocaleString()}/${(atlas?.countyUniverse ?? 3233).toLocaleString()} locally verified county chunks · ${(snapshot?.offlineMetros?.totalRoads ?? 0).toLocaleString()} line features across hosted US/other chunks (source classes include ramps and non-public ways). Download only catalog-listed areas; a county-file share is NOT a road completeness percentage. TIGER carries no verified one-way, turn or address-point database, so this layer is display/search/planning only. Canadian regional OSM packs are listed separately above; Mexico has no verified full regional pack here.`],
          ['Street-level policy connectivity (US TIGER audit)', tigerAudit ? `${Object.values(tigerAudit.policies).map((p) => `${p.label}: largest piece ${p.largestComponentPct}% of ${p.allowedKm.toLocaleString()} km · lower-48 hubs ${p.lower48HubsConnected}/${p.lower48Hubs} · coast-to-coast pairs ${p.pairs.filter((x) => x.connected).length}/${p.pairs.length}`).join(' · ')}. Path existence on Census topology measured ${tigerAudit.generatedAt.slice(0, 10)}; TIGER has no one-way, turn-restriction or grade-separation data.` : '—'],
          ['NEXRAD / radar overlay', 'Live only. Provider by tile footprint (NOAA MRMS via Iowa State Mesonet for any tile touching CONUS, RainViewer elsewhere), per-provider frame identity, previous frame kept until each replacement tile decodes, z9/z7 provider ceiling cropped at deeper zooms, radar memory pool ≥ 2× the view. Nothing offline or older than 18 minutes is drawn.'],
          ['Census state-route graphs (PRISEC)', snapshot?.prisec ? `${snapshot.prisec.present}/${snapshot.prisec.cataloged} state chunks SHA-256 verified · ${snapshot.prisec.edges.toLocaleString()} source edges · ${snapshot.prisec.km.toLocaleString()} km · ${(snapshot.prisec.bytes / 1048576).toFixed(1)} MiB · planning previews only; no verified one-ways, turn restrictions or closures · save states in Map library → State routes` : 'Unavailable'],
          ['Continental highway + connector graph (built in)', net ? `${net.graph.edges.toLocaleString()} edges (${net.graph.signedEdges?.toLocaleString() ?? '—'} signed + ${net.graph.unnumberedEdges?.toLocaleString() ?? '0'} unnumbered regional/local) · ${net.graph.totalKm.toLocaleString()} km — source coverage audit: ${net.graph.datasetSharePct ?? 99.96}% of reference km in the Natural Earth 10m NA highway reference (${((net.graph.totalKm / (net.graph.roadLengthReferenceKm ?? 8300000)) * 100).toFixed(1)}% length ratio to the 8.30M km all-local-streets reference, not residential street coverage) · ${net.graph.moduleBytes ? `${(net.graph.moduleBytes / 1048576).toFixed(2)} MiB packed JS` : 'module size unavailable'} · overview audit reached ${net.total.reachable}/${net.total.jurisdictions} jurisdictions (US ${net.summary.US.reachable}/${net.summary.US.jurisdictions}, Canada ${net.summary.CA.reachable}/${net.summary.CA.jurisdictions}, Mexico ${net.summary.MX.reachable}/${net.summary.MX.jurisdictions}) and ${net.total.ringRoutesOk}/${net.total.ringRoutesTried} neighbour-to-neighbour routes · audited ${net.generatedAt.slice(0, 10)}` : 'Audit file unavailable'],
          ['Master map (unified, all tiers)', masterMap ? `T3 ${masterMap.totals.neighborhoodShards} excerpts + ${masterMap.totals.geofabrikGraphs ?? 0} Geofabrik packs · T2 ${masterMap.totals.tigerChunks} county chunks · T1 ${masterMap.totals.prisecStates}/52 Census chunks · T0 generalized highways. Overlapping map layers are not added as coverage.` : 'Building manifest…'],
          ['Why sizes differ', net?.graph.moduleBytes && snapshot?.prisec?.km ? `${(net.graph.moduleBytes / net.graph.totalKm).toFixed(2)} B/km for generalized JS vs ${(snapshot.prisec.bytes / snapshot.prisec.km).toFixed(2)} B/km for Census state files, even after exact compression. Local streets add more geometry, junctions and access data per kilometre; multiplying the overview’s density does not estimate a turn-by-turn corpus.` : 'Compare generalized, planning-only and detailed routing layers separately.'],
          ['Local corridors', 'Map library lists only corridors whose source excerpts are hosted. Directed OSM joins do not prove continent-wide routing or border access.'],
          ['Combined exclusions across the continent', net?.combinedExample?.km ? `${net.combinedExample.route}: ${net.combinedExample.km.toLocaleString()} km overview, no source edges classified Interstate/state/provincial. ${net.combinedExample.inferredLinks ?? 0} inferred links (${net.combinedExample.inferredKm ?? 0} km); federal routes are included, and it is not a verified legal route.` : 'No combined-exclusions example available.'],
          ['On-device OSM centrelines (from your online routes)', corr === undefined ? 'Reading the stored paths…' : corr ? `${corr.pieces} stored road paths · ${(corr.bytes / 1024).toFixed(0)} KiB · ${corr.points.toLocaleString()} vertices · oldest ${corr.oldest ? corr.oldest.slice(0, 10) : '—'}. Stored when a route is planned online (OpenStreetMap via the road service); used to draw the same roads offline. Not a bundled dataset.` : 'Not available in this browser.'],
          ['Routing without Interstates', net?.noInterstate ? `${net.noInterstate.reachable}/${net.noInterstate.jurisdictions} jurisdictions reached from the hub with 0 km of Interstate, ${net.noInterstate.ringOk}/${net.noInterstate.ringTried} neighbour routes; ${net.noInterstate.largestPiecePct}% of junctions stay in one connected piece (${net.noInterstate.pieces.toLocaleString()} pieces). Route option: Interstates.` : '—'],
          ['Non-Interstate + non-state routing', net?.noInterstateNoState ? `${net.noInterstateNoState.reachable}/${net.noInterstateNoState.jurisdictions} jurisdictions reached with 0 km Interstate and 0 km State/Provincial (US ${net.noInterstateNoState.byCountry?.US.reachable ?? '—'}/51, MX ${net.noInterstateNoState.byCountry?.MX.reachable ?? '—'}/32, CA ${net.noInterstateNoState.byCountry?.CA.reachable ?? '—'}/13 — Canada highways are provincial), ${net.noInterstateNoState.ringOk}/${net.noInterstateNoState.ringTried} neighbour routes; ${net.noInterstateNoState.largestPiecePct}% of active junctions connected. Unnumbered-only local connectors (${net.unnumberedLocalOnly?.largestPiecePctOfActive ?? '—'}% largest piece) do not span the continent alone. Route options: Interstates + State / prov. rts.` : '—'],
          ['State / provincial routes only', net?.stateRoutesOnly ? `Not continent-connected: the largest piece holds ${net.stateRoutesOnly.largestPieceNodes.toLocaleString()} of ${net.stateRoutesOnly.nodes.toLocaleString()} junctions (${net.stateRoutesOnly.largestPiecePct}%) among ${net.stateRoutesOnly.pieces.toLocaleString()} pieces; ${net.stateRoutesOnly.reachableFromHub}/${net.stateRoutesOnly.jurisdictions} jurisdictions are reachable from the hub, and ${net.stateRoutesOnly.sameJurisdictionPairsOk}/${net.stateRoutesOnly.sameJurisdictionPairsTried} pairs of the two largest places inside one state, province or Mexican state. Trips fail with the piece sizes instead of using a highway. The open road data omits many state routes and the links between them. Route option: State rts only.` : '—'],
          ['Not reachable by road in this graph', net ? (net.unreachable.length ? net.unreachable.map((u) => `${u.place}, ${u.code} (${u.country}): ${u.reason}`).join(' ') : 'None') : '—'],
          ['Offline guidance level', `Highway-level on the continental graph: signed-route changes and distances on generalized centrelines (about 100 m)${net?.guidance ? `, e.g. ${net.guidance.route}: ${net.guidance.km.toLocaleString()} km in ${net.guidance.steps} steps` : ''}. Ramps, lanes, one-way carriageways, turn restrictions and closures are not mapped. Street-level offline guidance exists only inside saved OSM excerpts; everywhere else it needs an online route.`],
          ['Aerial imagery sources (dual-load)', (['ESRI_SAT', 'USGS_NAIP_PLUS', 'USDA_NAIP', 'USGS_IMAGERY', 'MS_PC_S2', 'EOX_S2', 'NASA_HLS', 'NASA_LANDSAT', 'NASA_GIBS'] as const).map((k, i) => `${i === 0 ? 'Primary' : i <= 4 ? 'Backup' : 'Global backup'}: ${IMAGERY_SOURCE_META[k].label} (max z${IMAGERY_SOURCE_META[k].maxZoom}) — ${IMAGERY_SOURCE_META[k].license}`).join(' · ')],
           ['Aerial720 base (this rendered view)', ground3dStats.aerialBaseSource ? `${ground3dStats.aerialBaseSource} · ${(ground3dStats.aerialBaseOutputPixels / 1_000_000).toFixed(2)} MP output (${ground3dStats.aerialBaseOutput720p ? '≥720p pixel count' : 'compact watch budget'}) · source z${ground3dStats.targetImageryZoom} · L0 exact ${ground3dStats.aerialBaseExactTiles}, upscaled ${ground3dStats.aerialBaseUpscaledTiles}, worker-refined ${ground3dStats.aerialBaseRefinedTiles}, ${ground3dStats.aerialBaseAtlasTilePx}px atlas slots · bounded shader gain ${ground3dStats.aerialBaseShaderGain.toFixed(2)}. Output pixels and edge-aware resampling do not increase native source resolution, survey date, road-map coverage, or address completeness. Esri is online-view-only; saved USGS tiles retain source bytes.` : 'No satellite base currently drawn. Aerial720 does not invent imagery; go online or save source tiles first.'],
           ['City sectors', `${cityAvail?.installed ?? 0} hash-verified .bin packs (${cityAvail?.roads?.toLocaleString() ?? 0} source ways) / ${cityAvail?.cataloged ?? 180} catalog entries; missing entries require an external mirror`],
          ['Graph length (shards)', atlas?.roadKm != null ? `${atlas.roadKm.toFixed(1)} km total · ${rw?.usRoadKm?.toFixed(1) ?? '—'} km US only (${rw?.routableRoadKmPctOfUS?.toFixed(5) ?? '—'}% of 6.76M US km); ${rw?.routableRoadKmPctOfNorthAmerica?.toFixed(5) ?? '—'}% of 8.30M NA km` : 'Unknown'],
          ['Address reference ratio', pg ? `${pg.addresses.toLocaleString()} total nodes · ${rw?.usAddressNodes?.toLocaleString() ?? '—'} US nodes (${rw?.addressPctOfUSDeliveryPoints?.toFixed(5) ?? '—'}% of 167M US delivery points); ${rw?.addressPctOfNorthAmerica?.toFixed(5) ?? '—'}% of 218.5M NA reference` : 'Unknown'],
          ['Physical road and address completeness', 'Unknown — OSM way IDs and address nodes are not physical-road or USPS delivery-point totals.'],
          ['3D starter cells', `${atlas?.structureSeedCells ?? 0} hash-verified small metro-center cells · ${(atlas?.structureSeedBuildings ?? 0).toLocaleString()} source footprint records · ${((atlas?.structureSeedBytes ?? 0) / 1024).toFixed(0)} KiB. Cells can overlap excerpts; source coverage may be partial.`],
          ['Building data', '© OpenStreetMap contributors (ODbL) + FEMA Geospatial Response Office / Oak Ridge National Laboratory USA Structures (CC BY 4.0; source heights where available).'],
          ['Structure height', 'OSM or LiDAR height (m) where recorded; building levels or conservative type estimates otherwise.'],
          ['Auto-downloaded map tiles', autoStat],
          ['Storage guarantee', 'SHA-256 readback and offline browser restart tested in desktop Chromium only. Physical watchOS support and retention are unverified; browser eviction or clearing site data can remove maps.'],
          ['Snapshot time', snapshot?.measuredAt ? new Date(snapshot.measuredAt).toLocaleString() : 'Unavailable'],
        ].map(([l, v]) => (
          <div className="coverage-line" key={l}>
            <span>{l}</span>
            <b>{v}</b>
          </div>
        ))}

        {stateRows.length > 0 && (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginTop: 18, marginBottom: 8, flexWrap: 'wrap' }}>
              <h3 style={{ margin: 0 }}>State &amp; Geofabrik road map stats ({stateRows.length} jurisdictions)</h3>
              <input
                value={geoFilter}
                onChange={(e) => setGeoFilter(e.target.value)}
                placeholder="Filter state, province, or city…"
                style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--line)', background: 'var(--panel2)', color: 'inherit', fontSize: 12, minWidth: 220 }}
              />
            </div>
            <div style={{ maxHeight: 340, overflowY: 'auto', border: '1px solid var(--line)', borderRadius: 8 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
                <thead>
                  <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--line)', color: 'var(--muted)' }}>
                    <th style={{ padding: '7px 9px' }}>State</th>
                    <th style={{ padding: '7px 9px' }}>DB Shards</th>
                    <th style={{ padding: '7px 9px', textAlign: 'right' }}>DB Ways</th>
                    <th style={{ padding: '7px 9px', textAlign: 'right' }}>DB Addr</th>
                    <th style={{ padding: '7px 9px', textAlign: 'right' }}>Milestones</th>
                    <th style={{ padding: '7px 9px', textAlign: 'right' }}>TIGER bundled / sources</th>
                    <th style={{ padding: '7px 9px' }}>Geofabrik State PBF Receipt</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleStates.map((st) => (
                    <tr key={`${st.country}:${st.abbr}`} style={{ borderBottom: '1px solid var(--line)' }}>
                      <td style={{ padding: '6px 9px', fontWeight: 600 }}>{st.abbr} · {st.name}</td>
                      <td style={{ padding: '6px 9px', color: 'var(--soft)' }}>
                        {st.shards} {st.shardCities.length ? `(${st.shardCities.join(', ')})` : ''}
                      </td>
                      <td style={{ padding: '6px 9px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{st.dbWays.toLocaleString()}</td>
                      <td style={{ padding: '6px 9px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{st.dbAddresses.toLocaleString()}</td>
                      <td style={{ padding: '6px 9px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{st.dbMilestones.toLocaleString()}</td>
                      <td style={{ padding: '6px 9px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{(st.tigerInstalled ?? 0).toLocaleString()} / {st.tigerCounties.toLocaleString()}</td>
                      <td style={{ padding: '6px 9px', fontVariantNumeric: 'tabular-nums' }}>
                        {st.geofabrikStatus === 'INSTALLED_VERIFIED'
                          ? `Verified · ${st.geofabrikWays.toLocaleString()} ways`
                          : st.geofabrikStatus === 'RECEIPT_CATALOGED'
                          ? 'Archived receipt only'
                          : st.geofabrikStatus === 'PENDING_EXTERNAL_PBF'
                            ? 'Pending external PBF'
                            : `${st.country} excerpt`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        <h3>Included neighborhoods ({atlas?.locations.length ?? 0})</h3>
        <div className="location-chips">
          {atlas?.locations.map((city) => (
            <span key={city}>
              <MapPin size={11} />
              {city}
            </span>
          ))}
        </div>
      </section>
    </div>
  );
}

export function FieldConsole({
  ctrl,
  model,
  onModel,
  displayScale,
  onChangeDisplayScale,
  pixelReadout,
  onSwitchClassicUi,
  full,
  url,
  settings,
  children,
}: Props) {
  const [page, setPage] = useState<Page>('Navigation'),
    [modal, setModal] = useState<'settings' | 'link' | 'route' | null>(null),
    [copied, setCopied] = useState(false),
    [online, setOnline] = useState(true),
    [coverage, setCoverage] = useState<LocalCoverageSnapshot | null>(null),
    [maps, setMaps] = useState(0);
  const [forcedOff, setForcedOff] = useState(false);
  const [plannerInitial, setPlannerInitial] = useState<JourneyInput | undefined>(undefined);
  const [liveLink, setLiveLink] = useState(url);
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkMsg, setLinkMsg] = useState('');
  const [linkQr, setLinkQr] = useState('');
  useEffect(() => { setLiveLink(url); }, [url]);
  useEffect(() => {
    if (modal !== 'link' || !liveLink) { setLinkQr(''); return; }
    void import('qrcode').then(m => m.default.toDataURL(liveLink, { width: 132, margin: 1, color: { dark: '#052e16', light: '#ffffff' } })).then(setLinkQr).catch(() => setLinkQr(''));
  }, [modal, liveLink]);
  const openPlanner = (journey?: JourneyInput) => { setPlannerInitial(journey); setModal('route'); };
  useEffect(() => {
    installOfflineMode(); setForcedOff(isForcedOffline());
    const on = () => setForcedOff(isForcedOffline());
    addEventListener(OFFLINE_MODE_EVENT, on);
    return () => removeEventListener(OFFLINE_MODE_EVENT, on);
  }, []);
  const dlg = useRef<HTMLDialogElement>(null);
  const studio = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const c = new AbortController();
    fetchLocalCoverage(c.signal)
      .then((v) => {
        if (!c.signal.aborted) setCoverage(v);
      })
      .catch(() => {});
    const net = () => setOnline(navigator.onLine);
    const cache = () => {
      void savedMaps()
        .then((s) => setMaps(s.length))
        .catch(() => {});
    };
    net();
    cache();
    addEventListener('online', net);
    addEventListener('offline', net);
    addEventListener('watchnav-library-change', cache);
    return () => {
      c.abort();
      removeEventListener('online', net);
      removeEventListener('offline', net);
      removeEventListener('watchnav-library-change', cache);
    };
  }, []);

  useEffect(() => {
    if (modal) dlg.current?.showModal();
    else dlg.current?.close();
  }, [modal]);

  const info = ctrl?.routeInfo,
    terrainQa = Boolean(ctrl?.terrainQa),
    playing = !!ctrl?.simActive && !ctrl.simPaused,
    lat = info?.lat ?? 39.7568,
    lon = info?.lon ?? -105.2212;
  const golden = Boolean(info) && Math.abs(lat - 39.7568) < 0.025 && Math.abs(lon + 105.2212) < 0.03;
  const destName = terrainQa ? 'Bluefield ridge preview' : info?.label.split(' (')[0] || 'No destination',
    destSub = terrainQa ? 'East River Mountain · I-77 · WV' : info?.label.match(/\((.+)\)/)?.[1] || 'Mapped destination';
  const nav = (p: Page) => {
    setPage(p);
    studio.current?.scrollTo({ top: 0 });
  };

  return (
    <div ref={studio} className="field-studio" data-appearance={ctrl?.uiAppearance === 'LIGHT' ? 'light' : 'dark'}>
      <header className="studio-header">
        <button className="studio-brand" onClick={() => nav('Navigation')} aria-label="WatchNav navigation home">
          <Mark />
          <span>WatchNav</span>
          <i>STUDIO</i>
        </button>
        <nav className="studio-nav" aria-label="Workspace views">
          {pages.map((v, i) => {
            const I = [Navigation, Layers, Bookmark, Activity][i];
            return (
              <button key={v} aria-current={page === v ? 'page' : undefined} className={page === v ? 'active' : ''} onClick={() => nav(v)}>
                <I size={15} />
                {v}
              </button>
            );
          })}
        </nav>
        <div className="studio-status">
          <button type="button" className="network-control" data-offline-toggle aria-pressed={forcedOff}
            onClick={() => setForcedOffline(!forcedOff)}
            title={forcedOff ? 'Reconnect network requests for this application' : 'Test offline mode without changing device network settings'}>
            {forcedOff || !online ? <WifiOff size={14} /> : <Wifi size={14} />}
            <span>{forcedOff ? 'Offline test active' : online ? 'Online' : 'No network'}</span>
            <span className={'status-led ' + (forcedOff || !online ? 'amber' : '')} />
          </button>
        </div>
        <span className="header-sep" />
        <button className="header-settings" onClick={() => setModal('settings')} aria-label="Open studio settings">
          <Settings2 size={18} />
        </button>
      </header>

      <main className="studio-main">
        <div className="main-heading">
          <div>
            <div className="studio-kicker">
              <i /> FIELD STUDIO <span>/</span> WORKSPACE 01
            </div>
            <h1>{page === 'Navigation' ? 'Navigation console' : page === 'Map library' ? 'Map library' : page === 'Saved routes' ? 'Your next adventures' : 'System diagnostics'}</h1>
            <p>
              {page === 'Navigation'
                ? 'Plan a route, explore the terrain, and preview navigation on your wrist.'
                : page === 'Map library'
                  ? 'Browse map sources and save verified areas before going offline.'
                  : page === 'Saved routes' ? 'A personal collection of places to go and roads to rediscover.'
                  : 'Measured coverage, device storage, and data provenance.'}
            </p>
          </div>
          <div className="heading-actions">
            <label className="device-selector"><Watch size={15} /><select aria-label="Watch hardware profile" value={model} onChange={e => onModel(e.target.value as Profile)}>
              <option value="ULTRA_49">Apple Watch Ultra · 49 mm</option><option value="S6_44">Watch Series 6 · 44 mm</option><option value="S6_40">Watch Series 6 · 40 mm</option>
            </select><ChevronDown size={13} /></label>
            <button className="watch-link-btn" onClick={() => setModal('link')}>
              <Watch size={16} />
              Open on watch <ArrowUpRight size={15} />
            </button>
          </div>
        </div>

        <div style={{ display: page === 'Navigation' ? '' : 'none' }}>
          <div className="workbench-grid">
            <section className="simulator console-card" aria-label="Watch simulator">
              <header className="card-bar">
                <div>
                  <span className="card-icon">
                    <PanelTop size={16} />
                  </span>
                  <h2>Device preview</h2>
                  <span className="small-tag neutral" title={pixelReadout}>{pixelReadout.split(' · ')[0]}</span>
                </div>
                <div className="scale-bar" role="group" aria-label="Display size">
                  {(
                    [
                      ['fit', 'Fit'],
                      ['native', '1:1'],
                      [1.5, '1.5×'],
                      [1.75, '1.75×'],
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={String(val)}
                      type="button"
                      className={displayScale === val ? 'active' : ''}
                      onClick={() => onChangeDisplayScale(val)}
                    >
                      {lbl}
                    </button>
                  ))}
                  <button onClick={full} className="icon-button" aria-label="Fullscreen device preview" title="Fullscreen watch viewport">
                    <Maximize2 size={16} />
                  </button>
                </div>
              </header>

              <div className="instrument-stage">
                <div className="contour-engraving" />
                <div className="stage-fade" />
                <div className="stage-coord">
                  <span><i /> {terrainQa ? 'TERRAIN INSPECTION' : 'NAVIGATION PREVIEW'}</span>
                  <small>{terrainQa ? '37.275° N / 81.143° W' : info ? `${Math.abs(lat).toFixed(3)}° ${lat < 0 ? 'S' : 'N'} / ${Math.abs(lon).toFixed(3)}° ${lon < 0 ? 'W' : 'E'}` : 'NO DESTINATION SELECTED'}</small>
                </div>
                <span className="stage-north">
                  <b>N</b>
                  <Navigation size={16} />
                </span>
                <i className="cross-mark tl" />
                <i className="cross-mark br" />
                {children}
                <div className="stage-signature">
                  <span className="stage-line" /> GOLDEN, CO <i> / </i> TERRAIN PLATE 01
                </div>
                <span className="stage-projection"><Layers size={10} /> {ctrl?.viewOrientation === '3D_DRIVE' ? '3D PERSPECTIVE' : '2D MAP'}</span>
              </div>

              <div className="simulator-foot">
                <div className="device-foot-name"><span className="device-ready-dot" /><b>{model === 'ULTRA_49' ? 'Watch Ultra' : 'Watch Series 6'}</b><span className="foot-divider" />{model === 'ULTRA_49' ? '49' : model === 'S6_44' ? '44' : '40'} mm <span className="oled-tag">OLED</span></div>
                <div className="sim-foot-actions">
                  {ctrl && (
                    <button
                      type="button"
                      onClick={() => ctrl.setGlanceMode(!ctrl.glanceMode)}
                      title="Toggle between full runtime controls and simple watch glance HUD"
                    >
                      <SlidersHorizontal size={14} />
                      <span>{ctrl.glanceMode ? 'Full controls' : 'Simple view'}</span>
                    </button>
                  )}
                  <button onClick={() => setModal('settings')}>
                    <Settings2 size={14} />
                    <span>Settings</span>
                  </button>
                </div>
              </div>
            </section>

            <aside className="mission-stack">
              <section className="console-card route-card">
                <header>
                  <div className="mini-kicker">
                    <Route size={15} /> ROUTE OVERVIEW
                  </div>
                  <span className={'small-tag ' + (playing ? 'live' : 'demo')}>
                    <i />
                    {terrainQa ? 'TERRAIN QA · NO ROUTE' : playing ? 'SIMULATING' : ctrl?.simPaused && ctrl.simActive ? 'PAUSED' : ctrl?.navActive ? 'GUIDANCE' : golden ? 'DEMO ROUTE' : 'PREVIEW'}
                  </span>
                </header>
                <div className="route-title">
                  <h2>{terrainQa ? 'Bluefield, West Virginia' : golden ? 'Golden, Colorado' : destName}</h2>
                  <button className="plan-link" disabled={!ctrl} onClick={() => openPlanner()}>
                    Plan route <ChevronRight size={14} />
                  </button>
                </div>
                <div className="route-stops">
                  <div className="origin-dot" />
                  <div className="stop-copy">
                    <small>{terrainQa ? 'CAMERA LOCATION · NOT GPS' : 'ORIGIN'}</small>
                    <strong>{terrainQa ? '37.275°N, 81.143°W' : info?.origin || 'Select an origin'}</strong>
                  </div>
                  <div className="target-dot">
                    <Flag size={11} fill="currentColor" />
                  </div>
                  <div className="stop-copy dest">
                    <small>{terrainQa ? 'MEASURED TERRAIN' : 'DESTINATION'}</small>
                    <strong>{destName}</strong>
                    <em>{destSub}</em>
                  </div>
                </div>
                <div className="route-numbers">
                  <div>
                    <small>Distance</small>
                    <strong>
                      {info ? (info.km * 0.621371).toFixed(1) : '—'} <em>mi</em>
                    </strong>
                  </div>
                  <div>
                    <small>Est. time</small>
                    <strong>
                      {info ? Math.max(1, Math.round(info.minutes)) : '—'} <em>min</em>
                    </strong>
                  </div>
                  <div>
                    <small>Profile</small>
                    <strong className="profile-value">
                      <Navigation size={14} />
                      {terrainQa ? 'Topo QA' : info?.profile === 'TOPO_TREK' ? 'Trek' : 'Auto'}
                    </strong>
                  </div>
                </div>
                <div className="route-actions">
                  <button className="primary-act" disabled={!ctrl || !info} onClick={() => ctrl?.toggleRouteSim()}>
                    {playing ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
                    {playing ? 'Pause simulation' : ctrl?.simActive ? 'Resume simulation' : 'Start simulation'}
                  </button>
                  <button className={'orbit-act ' + (ctrl?.orbiting ? 'engaged' : '')} disabled={!info} onClick={() => ctrl?.previewDestination()} title="Orbit the selected destination">
                    <Orbit size={16} />
                    {ctrl?.orbiting ? 'End orbit' : '360° orbit'}
                  </button>
                </div>
              </section>

              <section className="console-card layer-card">
                <div className="layer-card-title">
                  <div className="mini-kicker">
                    <Layers size={15} /> MAP LAYERS
                  </div>
                  <span>{[ctrl?.satelliteOn, ctrl?.reliefOn, ctrl?.structuresOn, ctrl?.weatherFxOn].filter(Boolean).length} enabled</span>
                </div>
                <Switch label="Satellite imagery" meta="USGS / NAIP and online imagery" on={!!ctrl?.satelliteOn} change={() => ctrl?.toggleSatellite()} icon={<Satellite size={17} />} />
                <Switch label="Terrain relief" meta="Elevation shading and horizon" on={!!ctrl?.reliefOn} change={() => ctrl?.toggleRelief()} icon={<Mountain size={17} />} />
                <Switch label="3D buildings" meta="Mapped footprints; heights vary" on={!!ctrl?.structuresOn} change={() => ctrl?.toggleStructures()} icon={<Box size={17} />} />
                <Switch
                  label="Weather radar"
                  meta={!ctrl?.weatherFxOn ? 'Off' : ctrl.weatherSeverityLevel > 0 ? `${RADAR_SEVERITY_SCALE[ctrl.weatherSeverityLevel].label} · ${RADAR_SEVERITY_SCALE[ctrl.weatherSeverityLevel].dbz} band` : ctrl.weatherRadarAt ? `${new Date(ctrl.weatherRadarAt).toISOString().slice(11,16)} UTC · no strong local echo shown` : 'Awaiting weather data'}
                  on={!!ctrl?.weatherFxOn}
                  change={() => ctrl?.toggleWeatherAll()}
                  icon={<CloudRain size={17} />}
                />
                {ctrl?.weatherFxOn && (
                  <div className="wx-legend" aria-label="Weather severity colour scale">
                    {RADAR_SEVERITY_SCALE.slice(2).map((band) => (
                      <span key={band.level} data-active={ctrl.weatherSeverityLevel === band.level ? 'true' : undefined} title={`${band.label}: ${band.dbz}; weak echoes are filtered`}>
                        <i style={{ background: band.hex }} />{band.label}
                      </span>
                    ))}
                  </div>
                )}
                <details className="my-2 rounded-lg border border-zinc-700/70 px-2.5 py-2" data-weather-ahead>
                  <summary className="cursor-pointer text-xs font-bold text-lime-200">Weather &amp; terrain tools <span className="forecast-window">72H</span></summary>
                  <div className="mt-2 space-y-2"><button type="button" className="subtle-btn text-xs" onClick={() => void ctrl?.refreshWeather()}>Check route weather</button>
                    <RouteWeatherReadout profile={ctrl?.weatherProfile ?? null} busy={ctrl?.weatherBusy} showVehicle />
                  </div>
                <button
                  type="button"
                  className="terrain-qa-action"
                  onClick={() => ctrl?.jumpToPresetSector('BLUEFIELD_I77')}
                  title="Move only the 3D preview camera to the measured Bluefield/East River Mountain DEM fixture"
                >
                  <Mountain size={14} /> Inspect Bluefield ridge <span>WV · DEM QA, not guidance</span> <ArrowUpRight size={13} />
                </button>
                </details>
              </section>
              <button className="data-status-strip" onClick={() => nav('System stats')}>
                <ShieldCheck size={16} />
                <span><b>Regional map coverage</b><small>{coverage?.fieldAtlas?.neighborhoods != null ? `${coverage.fieldAtlas.neighborhoods} verified neighborhood excerpts · View inventory` : 'Check the measured offline inventory'}</small></span>
                <ChevronRight size={15} />
              </button>
            </aside>
          </div>

          <div className="tools-title">
            <h2>Workspace tools</h2>
            <span>
              03 <i>MODULES</i>
            </span>
          </div>
          <div className="tool-grid">
            <button className="tool-card" onClick={() => nav('Map library')}>
              <span className="tool-glyph sage">
                <Map />
              </span>
              <span>
                <b>Offline maps</b>
                <small>Browse regions &amp; saved areas</small>
              </span>
              <ArrowUpRight size={16} />
            </button>
            <button className="tool-card" onClick={() => ctrl?.openStatsLabSheet('LAB')}>
              <span className="tool-glyph plum">
                <FlaskConical />
              </span>
              <span>
                <b>JJ’s Lab</b>
                <small>Routing &amp; driving experiments</small>
              </span>
              <ArrowUpRight size={16} />
            </button>
            <button className="tool-card" onClick={() => nav('System stats')}>
              <span className="tool-glyph blue">
                <Activity />
              </span>
              <span>
                <b>Diagnostics</b>
                <small>Coverage &amp; system inventory</small>
              </span>
              <ArrowUpRight size={16} />
            </button>
          </div>
        </div>

        {page === 'Map library' && (
          <div className="console-card library-page">
            <FieldLibrary onInspect={() => nav('Navigation')} />
          </div>
        )}
        {page === 'Saved routes' && <SavedJourneys onPlan={openPlanner} />}
        {page === 'System stats' && <><NetworkStatus compact /><RuntimeDiagnostics /><Coverage snapshot={coverage} /></>}

        <footer className="studio-footer">
          <span>
            <i />
            WatchNav Studio <b>26</b>
          </span>
          <span>
            <HardDrive size={12} />
            {maps} saved {maps === 1 ? 'area' : 'areas'} <em>·</em>{' '}
            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
              © OpenStreetMap contributors
            </a>
          </span>
        </footer>
      </main>

      <dialog
        ref={dlg}
        className={'field-dialog ' + (modal === 'link' ? 'link-dialog' : modal === 'route' ? 'planner-dialog' : '')}
        onCancel={() => setModal(null)}
        onClick={(e) => {
          if (e.target === dlg.current) setModal(null);
        }}
      >
        <div className="dialog-inner">
          <div className="dialog-head">
            <div className="mini-kicker">
              {modal === 'link' ? <Watch size={15} /> : modal === 'route' ? <Route size={15} /> : <Settings2 size={15} />} {modal === 'link' ? 'WATCH CONNECTION' : modal === 'route' ? 'ROUTE PLANNER' : 'INSTRUMENT SETTINGS'}
            </div>
            <button className="icon-button" onClick={() => setModal(null)} aria-label="Close dialog">
              <X size={18} />
            </button>
          </div>
          {modal === 'settings' ? (
            <>{settings}<div className="dialog-classic"><button className="quiet-btn" onClick={onSwitchClassicUi}><Columns2 size={15} /> Open Classic workbench</button></div></>
          ) : modal === 'route' ? (
            <WorkspacePlanner ctrl={ctrl} initial={plannerInitial} onClose={() => {setModal(null);nav('Navigation');}} />
          ) : modal === 'link' ? (
            <div className="link-body">
              <h2>Open on your watch</h2>
              <p>{/\.e2b\.app|localhost|127\.0\.0\.1/.test(url) ? 'Private preview: this address may not open on another device. Use the hardware export below, or a verified public link.' : 'Send this link in Messages or Mail. Temporary tunnels work only while their server remains running.'}</p>
              <input aria-label="Watch link" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
              <button
                className="primary-act"
                onClick={async () => {
                  try {
                    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(url);
                    else { const input=dlg.current?.querySelector<HTMLInputElement>('input[aria-label="Watch link"]'); input?.focus(); input?.select(); if (!input || !document.execCommand('copy')) throw Error('Select and copy the displayed link'); }
                    setCopied(true);
                  } catch {
                    setCopied(false);
                  }
                }}
              >
                {copied ? <Check size={16} /> : <Copy size={16} />} {copied ? 'Link copied' : 'Copy watch link'}
              </button>
              <a href={url} className="open-direct">
                Open compact view here <ArrowUpRight size={14} />
              </a>
              <a href="/exports/watchnav-hardware.tar.gz" download className="open-direct"><Download size={14} /> Download hardware-test export</a>
              <small>Extract on your computer, then run <code>bash scripts/hardware-test.sh</code> (Docker required). This runs outside the private preview gateway. A stable domain is needed to retain the same offline origin.</small>
              <small>On watchOS 26, this opens in Apple’s system link viewer where available; fullscreen, location and offline retention are not guaranteed. Use the Home Screen web app on supported iPhone browsers.</small>
            </div>
          ) : null}
        </div>
      </dialog>
    </div>
  );
}
