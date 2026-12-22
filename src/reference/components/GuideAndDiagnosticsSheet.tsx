import React, { useState } from 'react';
import { BookOpen, CheckCircle2, ClipboardCopy, Mic, Play, ShieldCheck, Sliders, Smartphone, X, AlertTriangle, XCircle } from 'lucide-react';
import { BUILTIN_DEMO_SCENARIOS, computeSectorStreetRoute, getAllAdvOsmSectors } from '../engine/advosmSectorEngine';
import { computeContinentalRoute } from '../engine/continentalRouter';
import { addHgtTile, clearDem } from '../engine/dem';
import { finalizeCalibrationRun } from '../engine/inertialPdr';
import { createSampleObjTemplate, parseObjOrJsonModel } from '../engine/model3dStore';
import { createCam3d } from '../engine/perspective3d';
import { runHapticTest, runHardwareProbes, runVoiceTest, ProbeResult } from '../engine/hardwareProbe';
import { ActionButtonBinding, JcvSettings, UiAppearance } from '../types/navigation';
import { LruTopoTilePool } from '../engine/powerGovernor';

interface GuideAndDiagnosticsSheetProps {
  initialTab?: 'GUIDE' | 'ACTION' | 'TEST';
  uiAppearance: UiAppearance;
  actionBinding: ActionButtonBinding;
  jcvSettings: JcvSettings;
  onChangeActionBinding: (b: ActionButtonBinding) => void;
  onTriggerActionButton: () => void;
  onClose: () => void;
}

export const ACTION_OPTIONS: Array<{ id: ActionButtonBinding; label: string; desc: string }> = [
  { id: 'COLOR_MODE', label: 'Color Mode', desc: 'Cycle the map look (Night, Day, Sygic, Alpine, Contrast, Red)' },
  { id: 'FORCE_AOD', label: 'Force AOD Display', desc: 'Turn the low-power black AOD screen on or off' },
  { id: 'SAVE_LOCATION', label: 'Save Location', desc: 'Drop a named pin at the current position' },
  { id: 'TREK_CHECK', label: 'Trek Landmark Check', desc: 'Check the next landmark and reset drift' },
  { id: 'TOGGLE_FULLSCREEN', label: 'Full Screen Map', desc: 'Hide or show the bottom dock' },
  { id: 'TOGGLE_3D', label: '2D / 3D View', desc: 'Cycle North-Up, Track-Up and 3D perspective' },
  { id: 'TOGGLE_JCV', label: 'Junction View', desc: 'Open or close the highway junction view' },
  { id: 'TOGGLE_ULTRATRAC_AOD', label: 'UltraTrac AOD', desc: 'Toggle power-save GPS bursts with AOD' },
  { id: 'MARK_STEP', label: 'Step Pulse', desc: 'Count one step for dead reckoning' },
  { id: 'REROUTE', label: 'Recalculate Route', desc: 'Route again from the current position' },
];

interface TestItem {
  name: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  detail: string;
}

const PROBE_TO_STATUS: Record<ProbeResult['status'], TestItem['status']> = {
  OK: 'PASS',
  LIMITED: 'WARN',
  MISSING: 'WARN',
  FAIL: 'FAIL',
};

const GUIDE_PAGES = [
  {
    title: '0. Apple Watch quick start (zero installs, watchOS 26+)',
    steps: [
      '1. HOST: deploy the Next.js production build over HTTPS. The service worker caches the app shell, matching scripts and the bundled local packs when supported.',
      '2. SEND: text or email yourself the HTTPS link (or pin it in an Apple Note). On the watch, open Messages/Mail/Notes, tap the link, and if a Reader layout appears choose Web View. The page declares disabled-adaptations=watch + viewport-fit=cover to request a full-bleed layout where the web view permits it.',
      '3. ONE-TAP LAUNCH: on iPhone > Shortcuts, make an "Open URLs" shortcut with the same link, enable Show on Apple Watch, and assign it to the Ultra Action Button (Settings > Action Button > Shortcut) or add it to the Smart Stack. Shortcuts open the page; they do not install an app.',
      '4. PREP ONLINE: open NAV > ROUTE to check the offline shell, then prepare exact itineraries. The bundled road packs cover selected areas only; the signed-road overview is not live guidance.',
      '5. DRILL OFFLINE: fully close the page, turn on Airplane Mode (and Wi-Fi off), relaunch from the same link/shortcut, and verify your saved route plus a fresh city-to-city plan. Repeat this before every trip; browser caches can be evicted by the OS.',
      '6. ENDURANCE: in MAPS > Power pick an UltraTrac profile to request location less often. This is a browser setting, not a promised fix rate, always-on screen, or battery life. Keep another means of navigation.',
    ],
  },
  {
    title: '1. Apple Watch: platform reality',
    steps: [
      'Stock watchOS has no Safari icon and no Add to Home Screen PWA installer. The watch web view is launched only from links (Messages, Mail, Notes, Shortcuts, Smart Stack). This app is built for that path.',
      'The HTTPS app caches its shell and a small Golden starter where supported. Other offline detail needs verified map downloads. Nationwide U.S. Census centrelines and the wider signed-road overview are planning layers, not a complete offline road graph.',
      'What HTML cannot do on a watch: background GPS when the screen sleeps, Digital Crown/side-button capture, guaranteed permanent storage, or always-on display control. The Forced AOD mode here lowers refresh and dims the UI; it cannot keep the OS from sleeping the page.',
      'Street-level turns to a specific address still need either an online OSRM preparation or a downloaded local OSM road pack. Inside a supported offline region, the app reports the distance to the mapped start and destination segments. It rejects endpoints without a connected mapped route, rather than drawing an access link.',
      'For certified life-safety navigation a native watchOS app validated on hardware is required. Carry a paper map and compass; treat this as a capable backup, not the only tool.',
    ],
  },
  {
    title: '2. Pre-trip offline readiness drill',
    steps: [
      'Serve the Next.js production build over HTTPS in a browser supporting Service Workers + IndexedDB (no App Store install required). On iPhone/iPad, Safari Share > Add to Home Screen is optional (iOS only, not Apple Watch).',
      'In browsers that expose Service Workers and IndexedDB, open the app online, confirm the shell cache in NAV > ROUTE, then prepare exact route geometry and turns. Prepare the route ONLINE once: the app downloads a dense (≤ 250 m) USGS 3DEP terrain profile for the whole route and saves it with the route, so Eco Cruise crest/valley cues work offline afterwards. An offline-only plan falls back to a labeled estimate with no cues.',
      'For offline street-level detours in your destination area, switch Offline Preparation to "Full itinerary + surrounding road network" or import an OSM road JSON extract.',
      'Run the Airplane-Mode Drill before every trip: turn on Airplane Mode, reopen the page, reload your saved route from Services & saved routing data, and check GUIDE > TESTS.',
      'OS/browser storage can be evicted under low-disk pressure. Recheck saved routes and calibration before departing; never assume a past cache lasts indefinitely.',
    ],
  },
  {
    title: '3. Download-before-display & Overview',
    steps: [
      'NAV > ROUTE: enter coordinates, a place, or a street address. Exact house numbers are accepted only when the geocoder returns that number and matching street, city and region; otherwise use surveyed coordinates. There is no bundled all-address database.',
      'Download-Before-Display: online routing obtains the complete connected road itinerary and turn geometry before publishing it. An itinerary is not a map of all surrounding roads. DEM sampling is 250 m only on trips short enough for the device budget.',
      'Top-Down Route Confirmation: every prepared route opens in a 2D North-Up Top-Down Overview showing the full path, distance, ETA, climb, and road-follow % so you can review before tapping START NAV.',
      'Offline road guidance uses (1) an exact saved itinerary, (2) downloaded local OSM road packs, (3) available bounded city windows and HD sectors, (4) the built-in continent-wide signed-road network — generalized Natural Earth coverage of mapped signed highways, not every highway or state route within a 12 km disclosed access distance — and (5) the legacy 264-hub backbone within 2.5 km.',
      'No hidden 85 km road jumps: endpoints beyond 2.5 km offline (or 100 m / 1500 m online) fail with a clear coverage gap error; explicit compass navigation is separate.',
    ],
  },
  {
    title: '4. Coverage, JCV RealView, Cruise & Lab',
    steps: [
      'Terrain (Eco Cruise): USGS National Map 3DEP (public domain) — ~30 m seamless bare-earth DEM covering the US, Canada and Mexico — supplies the dense route terrain profile and the 3DEP tinted-hillshade raster layer (MAPS → Satellite & Topo). In areas with few mapped roads the map automatically drapes real topo imagery (trails, contours, hydrography, formations) on the ground. Raster tiles are only offline after you download them for that area (MAPS → ⬇ Topo); nothing here caches a whole continent.',
      'Natural features (offline labels): ~33,000 named peaks, ranges, passes, canyons/valleys, falls, arches, pillars, cliffs, craters, glaciers, rapids, lakes, rivers and NPS units from USGS GNIS and Natural Earth (public domain). GNIS is United States only; Canada and Mexico currently have Natural Earth peaks, rivers, lakes and parks only. They are search-and-label data, not trail geometry.',
      'Bundled map data: the full North America signed-road network (8,848 distinct designations, zero unnamed roads, 449 disclosed data-gap links at international bridges/ferry terminals), a 10,727-town offline gazetteer (GeoNames ≥ 5,000 pop.), 264 hubs / 510 corridors with 499 real Terrarium DEM profiles, and 44 city arterial grids. Residential streets still require online OSRM preparation or local OSM road packs.',
      'Local OSM roads without name/ref show Road [OSM ID] (name not recorded). OSRM steps do not supply OSM way IDs; their unnamed steps show a provider segment number explicitly identified as such.',
      'Junction View: approach distance bar and THEN preview when the following turn is within 500 m. Optional Esri aerial imagery is an overhead backdrop beneath schematic roads, NOT a ground-level photograph or verified lane diagram.',
      'Cruise cues require complete REAL terrain with samples no more than 500 m apart. Coarse real DEM and synthetic hills show no crest prompts. JJ Lab traffic considers only current located DOT reports within 250 m; published delays/savings are not available. Hug Inside Lane is a potential geometric upper bound, not driving instructions or a shorter measured route.',
    ],
  },
  {
    title: '5. Storage & map sources',
    steps: [
      'NAV > ROUTE > Services & saved routing data shows saved routes and road packs, their dates, and storage size. Delete items there to free the 64 MiB routing store.',
      'Each road pack is stored separately. Local graph assembly is capped at 20,000 nodes / 60,000 directed edges. These are software limits, not measured watch RAM guarantees.',
      'Existing MAPS visual-sector downloads are separate from the new topology-preserving routing packs. A picture of a road is not proof of a complete routing graph.',
      'AdvOSM publishes large Garmin IMG files. This web app inspects headers but does not route inside them. Importing an IMG does not install the North American road network.',
      'SRTM HGT imports and cached Terrarium tiles supply real elevation where complete. No DEM coverage means labeled estimate, never a crest cue. No road-name/ref or surveyed lane information is manufactured by the road parser.',
    ],
  },
  {
    title: '6. Sensors, endurance & emergency drill',
    steps: [
      'GUIDE > TEST checks the APIs actually exposed by your browser. API presence alone is not a physical-sensor accuracy or background-operation test.',
      'TREK calibration and landmark checks support estimated dead reckoning only when motion and heading events arrive. Use manual checks if sensors are unavailable. Drift is not a GNSS replacement.',
      'UltraTrac and AOD settings reduce requested page updates and rendering. They cannot force the OS to keep the display or background location active.',
      'Test airplane-mode reopening, the exact saved route, sensor permissions, battery endurance, device reboot, and storage persistence on your actual device before any real trip.',
      'This is not a certified emergency navigation device or emergency-dispatch service. Keep an independent map and an appropriate way to contact emergency services.',
    ],
  },
];

export const GuideAndDiagnosticsSheet: React.FC<GuideAndDiagnosticsSheetProps> = ({
  initialTab = 'GUIDE',
  uiAppearance,
  actionBinding,
  jcvSettings,
  onChangeActionBinding,
  onTriggerActionButton,
  onClose,
}) => {
  const [tab, setTab] = useState<'GUIDE' | 'ACTION' | 'TEST'>(initialTab);
  const [guidePage, setGuidePage] = useState(0);
  const [copied, setCopied] = useState(false);
  const [items, setItems] = useState<TestItem[]>([]);
  const [running, setRunning] = useState(false);
  const [voiceMsg, setVoiceMsg] = useState('');
  const [hapticMsg, setHapticMsg] = useState('');

  const isLight = uiAppearance === 'LIGHT';
  const shell = isLight ? 'bg-slate-50 text-slate-900' : 'bg-zinc-950 text-zinc-100';
  const card = isLight ? 'bg-white border-slate-200 text-slate-900' : 'bg-zinc-900/80 border-zinc-800 text-zinc-100';
  const muted = isLight ? 'text-slate-600' : 'text-zinc-400';
  const hdrBg = isLight ? 'bg-white border-slate-200' : 'bg-zinc-950 border-zinc-800';

  const shortcutUrl = typeof window !== 'undefined' ? `${window.location.origin}${window.location.pathname}?action=trigger` : '?action=trigger';

  const copyShortcut = () => {
    navigator.clipboard?.writeText(shortcutUrl).catch(() => undefined);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const runEngineChecks = (): TestItem[] => {
    const out: TestItem[] = [];
    const nyla = computeContinentalRoute(1, 55, 'AUTO_FAST');
    out.push({
      name: 'Reference hub-graph NYC to LA (not address-level routing)',
      status: nyla && nyla.totalDistanceKm > 4000 ? 'PASS' : 'FAIL',
      detail: nyla ? `${nyla.totalDistanceKm} km in ${nyla.computeTimeMs} ms` : 'No route',
    });

    const golden = getAllAdvOsmSectors().find((s) => s.id === 'golden_i70');
    if (golden) {
      const sc = BUILTIN_DEMO_SCENARIOS[0];
      const base = computeSectorStreetRoute(golden, sc.from, sc.to, 'AUTO_FAST');
      const lab = computeSectorStreetRoute(golden, sc.from, sc.to, 'AUTO_FAST', { maximizeRightTurns: true, minimizeLeftTurns: true });
      out.push({
        name: "JJ's Lab routing (street)",
        status: base && lab ? 'PASS' : 'FAIL',
        detail: base && lab ? `Standard ${base.analytics?.leftTurns ?? 0} left turns → Lab ${lab.analytics?.leftTurns ?? 0}` : 'Street routing failed',
      });
    }

    const pool = new LruTopoTilePool();
    const tile = pool.getOrBuildTile(Math.floor(-105.2 / 0.06), Math.floor(39.7 / 0.06), 0.06, true);
    out.push({
      name: 'Topo contour generation',
      status: tile.contourVertices.length > 0 ? 'PASS' : 'FAIL',
      detail: `${tile.contourVertices.length / 6} contour segments in one tile`,
    });

    // Synthetic SRTM 1-arc tile: slope from south to north must yield contours
    const n = 1201;
    const buf = new ArrayBuffer(n * n * 2);
    const dv = new DataView(buf);
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) dv.setInt16((r * n + c) * 2, Math.round(2000 + r * 0.6), false);
    const hgt = addHgtTile('N39W106.hgt', buf);
    const demPool = new LruTopoTilePool();
    const demTile = demPool.getOrBuildTile(Math.floor(-105.9 / 0.06), Math.floor(39.5 / 0.06), 0.06, true);
    clearDem();
    out.push({
      name: 'Real-terrain (.hgt) import',
      status: hgt.ok ? 'PASS' : 'FAIL',
      detail: hgt.ok ? `${hgt.message} • ${demTile.contourVertices.length / 6} contour segments` : hgt.message,
    });

    const parsed = parseObjOrJsonModel(createSampleObjTemplate(), { name: 'Self-test', lat: 39.75, lon: -105.22 });
    const cam = createCam3d(308, 328, { lat: 39.75, lon: -105.22, headingDeg: 0, speedMps: 20, turnRateDegPerSec: 0, zoomScale: 1 });
    out.push({
      name: '3D model import & perspective',
      status: parsed.faces.length >= 24 && cam.horizonY > 60 && cam.horizonY < 140 ? 'PASS' : 'FAIL',
      detail: `${parsed.vertices.length / 3} vertices, ${parsed.faces.length / 3} faces • horizon ${cam.horizonY}px`,
    });

    const cal = finalizeCalibrationRun({ protocol: 'STEPS_20', stepsRecorded: 20, elapsedSeconds: 11.2, knownDistanceMeters: 15.2 });
    out.push({
      name: '20-step calibration',
      status: Math.abs(cal.strideLengthM - 0.76) < 0.01 ? 'PASS' : 'FAIL',
      detail: `Stride ${cal.strideLengthM} m • ${cal.calibratedSpeedMps} m/s`,
    });

    const jcvOk = jcvSettings.durationSec >= 5 && jcvSettings.durationSec <= 30 && jcvSettings.sizePct >= 75 && jcvSettings.sizePct <= 85;
    out.push({
      name: 'Junction view limits (75–85%, 5–30 s)',
      status: jcvOk ? 'PASS' : 'FAIL',
      detail: `${jcvSettings.sizePct}% • ${jcvSettings.durationSec} s`,
    });
    return out;
  };

  const runAllChecks = async () => {
    setRunning(true);
    const base = runEngineChecks();
    setItems(base);
    await runHardwareProbes((r) => {
      setItems((prev) => {
        const item: TestItem = { name: r.label, status: PROBE_TO_STATUS[r.status], detail: r.detail };
        return [...prev.filter((p) => p.name !== item.name), item];
      });
    });
    setRunning(false);
  };

  const doVoice = async () => {
    setVoiceMsg('Speaking…');
    const r = await runVoiceTest();
    setVoiceMsg(`${r.status}: ${r.detail}`);
  };

  const doHaptic = () => {
    const r = runHapticTest();
    setHapticMsg(`${r.status}: ${r.detail}`);
  };

  const page = GUIDE_PAGES[guidePage];
  const passCount = items.filter((i) => i.status === 'PASS').length;

  return (
    <div className={`absolute inset-0 z-30 watch-sheet flex flex-col text-[11.5px] leading-snug ${shell}`}>
      <div className={`flex items-center justify-between px-4 pt-2.5 pb-1.5 border-b shrink-0 ${hdrBg}`}>
        <div className="flex items-center gap-1.5 font-extrabold text-amber-500">
          <BookOpen className="w-4 h-4" />
          <span>GUIDE &amp; TESTS</span>
        </div>
        <button onClick={onClose} aria-label="Close" className={`w-6 h-6 rounded-full flex items-center justify-center ${isLight ? 'bg-slate-200 text-slate-800' : 'bg-zinc-800 text-zinc-200'}`}>
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className={`grid grid-cols-3 gap-1 p-1 border-b shrink-0 text-[10.5px] font-bold ${hdrBg}`}>
        {(['GUIDE', 'ACTION', 'TEST'] as const).map((k) => (
          <button key={k} onClick={() => setTab(k)} className={`py-1 rounded-md ${tab === k ? 'bg-amber-500 text-black font-extrabold' : isLight ? 'bg-slate-100 text-slate-600' : 'bg-zinc-900 text-zinc-400'}`}>
            {k === 'ACTION' ? 'ACTION BTN' : k === 'TEST' ? 'TESTS' : k}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto watch-scroll p-2 space-y-2">
        {tab === 'GUIDE' && (
          <>
            <div className="grid grid-cols-3 gap-1 text-[9.5px] font-bold">
              {['Watch', 'Browser', 'Prepare', 'Coverage', 'Storage', 'Sensors'].map((lbl, idx) => (
                <button key={lbl} onClick={() => setGuidePage(idx)} className={`py-1 rounded border ${guidePage === idx ? 'bg-sky-600 text-white border-sky-400' : isLight ? 'bg-white text-slate-700 border-slate-300' : 'bg-zinc-900 text-zinc-400 border-zinc-800'}`}>
                  {lbl}
                </button>
              ))}
            </div>
            <div className={`p-2.5 rounded-lg border space-y-2 ${card}`}>
              <div className="font-extrabold text-[12px] text-amber-500">{page.title}</div>
              <ol className="space-y-1.5 list-decimal list-inside text-[10.5px]">
                {page.steps.map((st) => (
                  <li key={st} className="leading-snug">{st}</li>
                ))}
              </ol>
            </div>
            <div className="flex justify-between gap-1">
              <button disabled={guidePage === 0} onClick={() => setGuidePage((p) => Math.max(0, p - 1))} className={`flex-1 py-1.5 rounded font-bold text-[10px] disabled:opacity-40 ${isLight ? 'bg-slate-200 text-slate-800' : 'bg-zinc-900 text-zinc-200'}`}>← Back</button>
              <button disabled={guidePage === GUIDE_PAGES.length - 1} onClick={() => setGuidePage((p) => Math.min(GUIDE_PAGES.length - 1, p + 1))} className="flex-1 py-1.5 rounded bg-sky-600 text-white font-bold text-[10px] disabled:opacity-40">Next →</button>
            </div>
          </>
        )}

        {tab === 'ACTION' && (
          <>
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`}>
              <div className="flex items-center justify-between">
                <span className="font-extrabold text-[10.5px] text-orange-500 flex items-center gap-1">
                  <Sliders className="w-3.5 h-3.5" /> ACTION BUTTON
                </span>
                <button onClick={onTriggerActionButton} className="px-2 py-0.5 rounded bg-orange-500 text-black font-extrabold text-[9.5px]">Run now</button>
              </div>
              <button onClick={copyShortcut} className={`w-full py-1 px-2 rounded border text-[9px] font-mono break-all text-left flex items-start justify-between gap-1 ${isLight ? 'bg-slate-100 border-slate-300 text-slate-700' : 'bg-black border-zinc-700 text-cyan-300'}`}>
                <span className="min-w-0 flex-1">{copied ? 'Copied to clipboard' : shortcutUrl}</span>
                <ClipboardCopy className="w-3 h-3 shrink-0" />
              </button>
            </div>
            <div className="space-y-1">
              {ACTION_OPTIONS.map((opt) => (
                <button key={opt.id} onClick={() => onChangeActionBinding(opt.id)} className={`w-full text-left p-2 rounded-lg border ${actionBinding === opt.id ? 'bg-orange-500/20 border-orange-500' : card}`}>
                  <div className="flex items-center justify-between text-[10.5px]">
                    <span className="font-bold">{opt.label}</span>
                    {actionBinding === opt.id && <span className="text-[9px] text-orange-500 font-extrabold">ASSIGNED</span>}
                  </div>
                  <div className={`text-[9.5px] ${muted}`}>{opt.desc}</div>
                </button>
              ))}
            </div>
          </>
        )}

        {tab === 'TEST' && (
          <>
            <div className={`p-2 rounded-lg border space-y-1.5 ${card}`}>
              <div className="flex items-center justify-between">
                <span className="font-extrabold text-[10.5px] text-emerald-500 flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5" /> HARDWARE &amp; FEATURE CHECK
                </span>
                {items.length > 0 && <span className="text-[9.5px] font-mono font-bold text-emerald-500">{passCount}/{items.length} PASS</span>}
              </div>
              <div className={`text-[9.5px] ${muted}`}>
                Runs real sensor and browser calls: motion samples, compass, GPS fix, wake lock, storage, IndexedDB, and the
                engines (routing, contours, 3D import, calibration).
              </div>
              <button disabled={running} onClick={runAllChecks} className="w-full py-1.5 rounded-md bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-black font-extrabold text-[10.5px] flex items-center justify-center gap-1">
                <Play className="w-3.5 h-3.5" />
                <span>{running ? 'Checking…' : 'Run hardware check'}</span>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <div className={`p-2 rounded-lg border space-y-1 ${card}`}>
                <button onClick={doVoice} className="w-full py-1.5 rounded bg-sky-600 text-white font-bold text-[10px] flex items-center justify-center gap-1">
                  <Mic className="w-3 h-3" /> Voice test
                </button>
                <div className={`text-[8.5px] font-mono ${muted}`}>{voiceMsg || 'Speaks a sample turn prompt'}</div>
              </div>
              <div className={`p-2 rounded-lg border space-y-1 ${card}`}>
                <button onClick={doHaptic} className="w-full py-1.5 rounded bg-violet-600 text-white font-bold text-[10px] flex items-center justify-center gap-1">
                  <Smartphone className="w-3 h-3" /> Haptic test
                </button>
                <div className={`text-[8.5px] font-mono ${muted}`}>{hapticMsg || 'Pulses the Taptic engine'}</div>
              </div>
            </div>

            <div className="space-y-1">
              {items.map((res) => (
                <div key={res.name} className={`p-1.5 rounded-lg border ${card} space-y-0.5`}>
                  <div className="flex items-start justify-between gap-1 text-[10.5px] font-bold">
                    <span className="min-w-0 flex-1 break-all">{res.name}</span>
                    <span className={`shrink-0 flex items-center gap-0.5 text-[9px] font-mono font-extrabold ${res.status === 'PASS' ? 'text-emerald-500' : res.status === 'WARN' ? 'text-amber-500' : 'text-rose-500'}`}>
                      {res.status === 'PASS' ? <CheckCircle2 className="w-3 h-3" /> : res.status === 'WARN' ? <AlertTriangle className="w-3 h-3" /> : <XCircle className="w-3 h-3" />}
                      {res.status}
                    </span>
                  </div>
                  <div className={`text-[9px] font-mono break-all ${muted}`}>{res.detail}</div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
