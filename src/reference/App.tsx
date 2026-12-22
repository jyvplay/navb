import { FieldConsole, type StudioDisplayScale } from './components/FieldConsole';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  Activity,
  BatteryCharging,
  BookOpen,
  Box,
  CloudDownload,
  Compass,
  Cpu,
  ExternalLink,
  FlaskConical,
  Footprints,
  Maximize2,
  Minimize2,
  Moon,
  Navigation,
  Palette,
  Play,
  Radio,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sun,
  Watch,
} from 'lucide-react';
import { ACTION_OPTIONS } from './components/GuideAndDiagnosticsSheet';
import { WatchApp, WatchExternalControls } from './components/WatchApp';
import { BUILTIN_DEMO_SCENARIOS } from './engine/advosmSectorEngine';
import { CONTINENTAL_PRESETS } from './components/RouteAndSearchSheet';
import { searchPlacesEverywhere } from './engine/geocoder';
import { PRESET_OTA_LINKS } from './engine/otaMapSync';
import { RouteWeatherReadout } from './components/RouteWeatherReadout';
import {
  ActionButtonBinding,
  MapTheme,
  UiAppearance,
  WatchHardwareProfile,
} from './types/navigation';

const WATCH_DIMENSIONS: Record<
  Exclude<WatchHardwareProfile, 'FULL_BLEED'>,
  {
    label: string;
    sub: string;
    widthPx: number;
    heightPx: number;
    nativeWidthPx: number;
    nativeHeightPx: number;
    radiusPx: number;
    isUltra?: boolean;
  }
> = {
  S6_40: {
    label: 'Series 6 (40mm)',
    sub: 'S6 SiP • 324×394px (1.57") • 24MB Cap',
    widthPx: 256,
    heightPx: 311,
    nativeWidthPx: 324,
    nativeHeightPx: 394,
    radiusPx: 46,
  },
  S6_44: {
    label: 'Series 6 (44mm)',
    sub: 'S6 SiP • 368×448px (1.78") • 24MB Cap',
    widthPx: 276,
    heightPx: 336,
    nativeWidthPx: 368,
    nativeHeightPx: 448,
    radiusPx: 50,
  },
  ULTRA_49: {
    label: 'Watch Ultra 1 (49mm)',
    sub: 'S8 SiP • 410×502px (1.92") • Action Btn',
    widthPx: 308,
    heightPx: 377,
    nativeWidthPx: 410,
    nativeHeightPx: 502,
    radiusPx: 54,
    isUltra: true,
  },
};

const QUICK_LOOKS: Array<[MapTheme, string]> = [
  ['NIGHT', 'Night'],
  ['DAY', 'Day'],
  ['SYGIC_VIBRANT', 'Sygic'],
  ['TOPO_ALPINE', 'Alpine'],
  ['HIGH_CONTRAST', 'Contrast'],
  ['NVG_RED', 'Red'],
];

export function App() {
  // Use the same initial render on server and client; measure the compact WebKit viewport after mount.
  const [isNativeWatchViewport, setIsNativeWatchViewport] = useState(false);
  const [hwProfile, setHwProfile] = useState<WatchHardwareProfile>('ULTRA_49');
  const [uiAppearance, setUiAppearance] = useState<UiAppearance>('DARK');
  const [watchCtrl, setWatchCtrl] = useState<WatchExternalControls | null>(null);
  const [quickDest, setQuickDest] = useState('');
  const [quickBusy, setQuickBusy] = useState(false);
  const [quickMsg, setQuickMsg] = useState('');
  const [workspaceUi, setWorkspaceUi] = useState<'studio' | 'classic'>('studio');
  const [studioScale, setStudioScale] = useState<StudioDisplayScale>('fit');
  // Classic workbench preview zoom ('auto' fits ~82% of browser height; 'native' = exact 1:1 Apple Watch pixels).
  const [previewZoom, setPreviewZoom] = useState<'auto' | 'native' | 1 | 1.5 | 2>('auto');
  const [viewportH, setViewportH] = useState(0);
  const [watchLink, setWatchLink] = useState('');
  const [linkCopied, setLinkCopied] = useState(false);
  const [watchQr, setWatchQr] = useState('');
  const specForZoom = WATCH_DIMENSIONS[hwProfile as keyof typeof WATCH_DIMENSIONS] ?? WATCH_DIMENSIONS.ULTRA_49;
  const nativeZoomRatio = Math.round((specForZoom.nativeWidthPx / specForZoom.widthPx) * 1000) / 1000;
  const effectivePreviewZoom = isNativeWatchViewport
    ? 1
    : previewZoom === 'auto'
      ? Math.max(0.85, Math.min(2.4, Math.round((((viewportH || 900) * 0.82) / (specForZoom.heightPx + 70)) * 100) / 100))
      : previewZoom === 'native'
        ? nativeZoomRatio
        : previewZoom;
  const effectiveStudioZoom = isNativeWatchViewport
    ? 1
    : studioScale === 'fit'
      ? Math.max(0.96, Math.min(1.22, Math.round((((viewportH || 900) * 0.51) / (specForZoom.heightPx + 26)) * 100) / 100))
      : studioScale === 'native'
        ? nativeZoomRatio
        : studioScale;

  const selectWorkspaceUi = useCallback((next: 'studio' | 'classic') => {
    setWorkspaceUi(next);
    try { localStorage.setItem('watchnav.workspace-ui.v1', next); } catch { /* ignore */ }
  }, []);
  const copyWatchLink = useCallback(() => {
    if (navigator.clipboard?.writeText && watchLink) {
      void navigator.clipboard.writeText(watchLink).then(() => {
        setLinkCopied(true);
        window.setTimeout(() => setLinkCopied(false), 1800);
      }).catch(() => undefined);
    }
  }, [watchLink]);

  const [embedRequested, setEmbedRequested] = useState(false);
  useEffect(() => {
    const link = new URL(window.location.href);
    // ?preview=1 (or ?embed=false) forces the desktop bezel preview even on narrow windows.
    // ?embed=true opens the bezel-free watch layout. Neither is sticky: the Exit control clears it.
    const params = link.searchParams;
    const uiParam = params.get('ui');
    if (uiParam === 'classic' || uiParam === 'studio') {
      setWorkspaceUi(uiParam);
      try { localStorage.setItem('watchnav.workspace-ui.v1', uiParam); } catch { /* ignore */ }
    } else {
      try {
        const savedUi = localStorage.getItem('watchnav.workspace-ui.v1');
        if (savedUi === 'classic' || savedUi === 'studio') setWorkspaceUi(savedUi);
      } catch { /* ignore */ }
    }
    const wrist = new URL('/wrist?wearable=1&entry=complication', window.location.origin);
    link.href = wrist.href;
    setWatchLink(wrist.href);
    // Do not load a QR encoder on the watch. Only desktop needs a share link.
    if (window.innerWidth > 540) {
      const qr = (url: string) => { void import('qrcode').then(m => m.default.toDataURL(url, { width: 132, margin: 1, color: { dark: '#052e16', light: '#ffffff' } })).then(setWatchQr).catch(() => setWatchQr('')); };
      qr(wrist.href);
      void fetch('/api/device-link', { cache: 'no-store' }).then(r => r.json()).then(d => {
        if (typeof d.url === 'string' && d.url.startsWith('https://')) { setWatchLink(d.url); qr(d.url); }
      }).catch(() => {});
    }
    let autoProfile = false;
    const onResize = () => {
      const current = new URLSearchParams(window.location.search);
      const forcePreview = current.get('preview') === '1' || current.get('embed') === 'false';
      const wearable = current.get('wearable') === '1' || current.get('entry') === 'complication'
        || window.location.pathname.replace(/\/+$/, '') === '/wrist';
      const embedded = !forcePreview && (current.get('embed') === 'true' || wearable);
      setEmbedRequested(embedded);
      setViewportH(window.innerHeight);
      const watchViewport = /AppleWatch|watchOS/i.test(navigator.userAgent) || (window.innerWidth <= 432 && window.innerHeight <= 540 && matchMedia('(pointer: coarse)').matches);
      const compact = embedded || (!forcePreview && (watchViewport || (window.innerWidth <= 330 && window.innerHeight <= 530)));
      setIsNativeWatchViewport(compact);
      if (compact) setHwProfile(window.innerWidth > 195 ? 'FULL_BLEED' : window.innerWidth <= 175 ? 'S6_40' : 'S6_44');
      else if (autoProfile) setHwProfile('ULTRA_49');
      autoProfile = compact;
    };
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const handleExposeControls = useCallback((ctrl: WatchExternalControls) => {
    setWatchCtrl(ctrl);
  }, []);

  const enterBrowserFullscreenWatch = async () => {
    setHwProfile('FULL_BLEED');
    try {
      if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      // Optional
    }
  };

  const exitFullBleedToBezel = useCallback(async () => {
    // Leave fullscreen, clear ?embed=true so reload/Back stays in bezel preview, and restore the bezel.
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get('embed') === 'true' || url.pathname === '/wrist' || url.searchParams.has('wearable')) {
        url.pathname = '/';
        url.searchParams.delete('wearable'); url.searchParams.delete('entry');
        url.searchParams.delete('embed');
        url.searchParams.set('preview', '1');
        window.history.replaceState(null, '', url.toString());
      }
    } catch { /* non-browser */ }
    setEmbedRequested(false);
    setIsNativeWatchViewport(false);
    setHwProfile('ULTRA_49');
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {
      // Optional
    }
  }, []);

  // Escape always exits full-bleed. Leaving browser fullscreen restores the bezel
  // preview — but only if fullscreen was actually entered (a denied/unsupported
  // requestFullscreen must not kick the user out of the full-bleed watch view).
  const wasFullscreenRef = useRef(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && (hwProfile === 'FULL_BLEED' || embedRequested)) void exitFullBleedToBezel();
    };
    const onFsChange = () => {
      const inFs = Boolean(document.fullscreenElement);
      if (!inFs && wasFullscreenRef.current && hwProfile === 'FULL_BLEED' && !embedRequested) setHwProfile('ULTRA_49');
      wasFullscreenRef.current = inFs;
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('fullscreenchange', onFsChange);
    };
  }, [hwProfile, embedRequested, exitFullBleedToBezel]);

  if (isNativeWatchViewport || hwProfile === 'FULL_BLEED') {
    // Show an exit affordance whenever the viewport is desktop-sized OR the user arrived via
    // ?embed=true / Full Viewport. True tiny watch viewports (<360px, no embed flag) stay chrome-free.
    // Session 7 fix: the largest watches report 410×502 / 422×514 CSS px, so the old ">360" test put this
    // pill on top of the DEMO/pause chips on a real Ultra, advertising an Esc key a watch does not have.
    // Now: always on desktop-class viewports (short side > 540), and on smaller windows only when a
    // hover-capable fine pointer (mouse/trackpad) exists. Touch-only watch viewports stay chrome-free.
    const showExit = typeof window === 'undefined' ? false
      : Math.min(window.innerWidth, window.innerHeight) > 540
        || (window.innerWidth > 360 && window.innerHeight > 360
          && typeof window.matchMedia === 'function' && window.matchMedia('(hover: hover) and (pointer: fine)').matches);
    return (
      <div data-watch-viewport={isNativeWatchViewport ? 'compact' : 'fullscreen'} className="relative w-screen h-dvh bg-black overflow-hidden">
        <WatchApp
          hardwareProfile={hwProfile}
          compactResources={isNativeWatchViewport && Math.min(window.innerWidth, window.innerHeight) <= 540}
          uiAppearanceOverride={uiAppearance}
          onSyncUiAppearance={setUiAppearance}
          onExposeControls={handleExposeControls}
        />
        {showExit && (
          <button
            onClick={() => void exitFullBleedToBezel()}
            title="Exit full-screen watch view and return to the bezel preview (Esc)"
            className="fixed top-0.5 left-1/2 -translate-x-1/2 z-50 px-1.5 py-0.5 rounded-md bg-zinc-900/90 hover:bg-zinc-800 border border-amber-500/50 text-[9px] font-black text-amber-300 flex items-center gap-1 shadow-xl whitespace-nowrap opacity-80 hover:opacity-100"
          >
            <Minimize2 className="w-3.5 h-3.5" />
            <span>⌂ Bezel Preview (Esc)</span>
          </button>
        )}
      </div>
    );
  }

  const spec = WATCH_DIMENSIONS[hwProfile];
  const isLight = uiAppearance === 'LIGHT';
  const cardCls = isLight
    ? 'bg-white border-slate-200 text-slate-900 shadow-sm'
    : 'bg-zinc-900/75 border-zinc-800 text-zinc-100';
  const subBtnCls = isLight
    ? 'bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-800'
    : 'bg-zinc-950 hover:bg-zinc-800 border-zinc-800 text-zinc-300';
  const mutedCls = isLight ? 'text-slate-500' : 'text-zinc-400';

  const currentActionLabel =
    ACTION_OPTIONS.find((a) => a.id === watchCtrl?.actionBinding)?.label ?? 'Color Mode';

  const instruments = (      <aside
        className={`w-full p-4 space-y-3 ${
          isLight ? 'bg-slate-50 border-slate-200' : 'bg-zinc-950/95 border-zinc-800'
        }`}
      >
        {/* Header */}
        <div className={`flex items-start justify-between gap-2 border-b pb-3 ${isLight ? 'border-slate-200' : 'border-zinc-800'}`}>
          <div>
            <div className="flex items-center gap-1.5">
              <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-amber-500 text-[10px] font-mono font-bold">
                watchOS 26+
              </span>
            <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-500 text-[10px] font-mono font-bold">
              REGIONAL OFFLINE
            </span>
            </div>
            <h1 className="text-base font-extrabold mt-1 tracking-tight">AdvOSM Watch</h1>
            <p className={`text-xs ${mutedCls}`}>
              Offline road, trail, 3D, and inertial navigation for Apple Watch.
            </p>
          </div>
          <div className="flex flex-col items-end gap-1 shrink-0">
            {workspaceUi === 'classic' && (
              <button
                type="button"
                onClick={() => selectWorkspaceUi('studio')}
                data-switch-studio-ui
                className="px-2 py-1 rounded border border-lime-500/60 bg-lime-500/20 text-lime-300 hover:bg-lime-500/30 text-[10px] font-bold flex items-center gap-1"
              >
                <span>Studio UI ↗</span>
              </button>
            )}
            <a
              href="https://rex8475.wixsite.com/advosm"
              target="_blank"
              rel="noreferrer"
              className={`px-2 py-1 rounded border text-[10px] font-semibold flex items-center gap-1 shrink-0 ${subBtnCls}`}
            >
              <span>AdvOSM</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        </div>

        {/* Quick Watch Pages Bar */}
        <div className="grid grid-cols-5 gap-1 text-[10.5px] font-bold">
          <button
            onClick={() => watchCtrl?.openStatsLabSheet('STATS')}
            className={`py-1.5 rounded-md border flex flex-col items-center gap-0.5 ${subBtnCls}`}
          >
            <Activity className="w-3.5 h-3.5 text-sky-500" />
            <span>Stats</span>
          </button>
          <button
            onClick={() => watchCtrl?.openStatsLabSheet('LAB')}
            className={`py-1.5 rounded-md border flex flex-col items-center gap-0.5 ${subBtnCls}`}
          >
            <FlaskConical className="w-3.5 h-3.5 text-fuchsia-500" />
            <span>JJ&apos;s Lab</span>
          </button>
          <button
            onClick={() => watchCtrl?.openStatsLabSheet('MODELS')}
            className={`py-1.5 rounded-md border flex flex-col items-center gap-0.5 ${subBtnCls}`}
          >
            <Box className="w-3.5 h-3.5 text-amber-500" />
            <span>3D Obj</span>
          </button>
          <button
            onClick={() => watchCtrl?.openGuideToolsSheet('GUIDE')}
            className={`py-1.5 rounded-md border flex flex-col items-center gap-0.5 ${subBtnCls}`}
          >
            <BookOpen className="w-3.5 h-3.5 text-emerald-500" />
            <span>Guide</span>
          </button>
          <button
            onClick={() => watchCtrl?.openGuideToolsSheet('TEST')}
            className={`py-1.5 rounded-md border flex flex-col items-center gap-0.5 ${subBtnCls}`}
          >
            <ShieldCheck className="w-3.5 h-3.5 text-lime-500" />
            <span>Test</span>
          </button>
        </div>

        {/* Display, Pure Full-Screen Map & Map Looks */}
        <div className={`p-3 rounded-lg border space-y-2 ${cardCls}`}>
          <div className="flex items-center justify-between">
            <div className="text-xs font-bold flex items-center gap-1.5">
              <Palette className="w-3.5 h-3.5 text-amber-500" />
              <span>Display, Map Looks &amp; Full Screen</span>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-1.5 text-[11px] font-bold">
            <button
              onClick={() => watchCtrl?.toggleFullScreenMap()}
              className={`py-1.5 px-2 rounded border ${
                watchCtrl?.fullScreenMap
                  ? 'bg-emerald-500 text-black border-emerald-400'
                  : subBtnCls
              }`}
            >
              {watchCtrl?.fullScreenMap ? 'Full Map: ON' : 'Full Map: OFF'}
            </button>
            <button
              onClick={() => watchCtrl?.toggleUiAppearance()}
              className={`py-1.5 px-2 rounded border ${subBtnCls}`}
            >
              {isLight ? '☀ Light UI' : '☾ Dark UI'}
            </button>
            <button
              onClick={() => watchCtrl?.toggleTextScale()}
              className={`py-1.5 px-2 rounded border ${
                watchCtrl?.textScale === 'LARGE'
                  ? 'bg-sky-600 text-white border-sky-400'
                  : subBtnCls
              }`}
            >
              Text: {watchCtrl?.textScale === 'LARGE' ? 'Large' : 'Std'}
            </button>
          </div>
          <div className="grid grid-cols-6 gap-1 text-[10px] font-bold">
            {QUICK_LOOKS.map(([th, lbl]) => (
              <button
                key={th}
                onClick={() => watchCtrl?.setMapTheme(th)}
                className={`py-1 rounded border ${
                  watchCtrl?.mapTheme === th
                    ? 'bg-amber-500 text-black border-amber-400 font-extrabold'
                    : subBtnCls
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        {/* 3D View, JCV Settings (75-85%, 5-30s) & Route Demo */}
        <div className={`p-3 rounded-lg border space-y-2.5 ${cardCls}`}>
          <div className="flex items-center justify-between">
            <div className="text-xs font-bold flex items-center gap-1.5">
              <Radio className="w-3.5 h-3.5 text-fuchsia-500" />
              <span>3D View, Junction View &amp; Demo</span>
            </div>
            <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/40 text-sky-500 uppercase">
              {watchCtrl?.simActive ? 'DEMO' : `GPS: ${watchCtrl?.gpsStatus ?? 'idle'}`}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-1 text-[11px] font-bold">
            {(
              [
                ['2D_NORTH', '2D North'],
                ['2D_TRACK', '2D Track'],
                ['3D_DRIVE', '3D Drive'],
              ] as const
            ).map(([mode, lbl]) => (
              <button
                key={mode}
                onClick={() => watchCtrl?.setViewOrientation(mode)}
                className={`py-1.5 px-1 rounded border flex items-center justify-center gap-1 ${
                  watchCtrl?.viewOrientation === mode
                    ? 'bg-fuchsia-600 text-white border-fuchsia-400'
                    : subBtnCls
                }`}
              >
                {mode === '3D_DRIVE' && <Box className="w-3 h-3" />}
                <span>{lbl}</span>
              </button>
            ))}
          </div>

          <div className="grid grid-cols-3 gap-1.5 text-[11px] font-extrabold">
            <button
              onClick={() => watchCtrl?.toggleRouteSim()}
              className={`py-1.5 px-2 rounded border ${
                watchCtrl?.simActive
                  ? 'bg-amber-500 border-amber-300 text-black'
                  : 'bg-emerald-500 hover:bg-emerald-400 border-emerald-300 text-black'
              }`}
            >
              {watchCtrl?.simActive ? watchCtrl.simPaused ? '▶ Resume' : '⏸ Pause' : '▶ Simulate'}
            </button>
            <button
              onClick={() => watchCtrl?.toggleJcvPreview()}
              className={`py-1.5 px-2 rounded border ${
                watchCtrl?.jcvPreviewOpen
                  ? 'bg-yellow-400 text-black border-yellow-300'
                  : subBtnCls
              }`}
            >
              Garmin JCV
            </button>
            <button
              onClick={() => watchCtrl?.triggerWrongTurn()}
              className="py-1.5 px-2 rounded bg-rose-600 hover:bg-rose-500 border border-rose-400 text-white"
            >
              ↪ Off-Route
            </button>
          </div>
          <button
            type="button"
            onClick={() => watchCtrl?.jumpToPresetSector('BLUEFIELD_I77')}
            className={`w-full py-1.5 px-2 rounded border text-[10px] font-bold flex justify-between items-center ${subBtnCls}`}
            title="Measured East River Mountain DEM preview; does not start guidance or change GPS"
          >
            <span>⛰ Inspect Bluefield WV ridges</span><span>DEM QA · no navigation</span>
          </button>

          {/* JCV Size (75–85%) & Duration (5–30s) */}
          {watchCtrl && (
            <div className={`p-2 rounded border space-y-1.5 text-[10.5px] ${isLight ? 'bg-slate-50 border-slate-200' : 'bg-zinc-950 border-zinc-800'}`}>
              <div className="flex items-center justify-between">
                <span className="font-bold text-emerald-500">
                  JCV Size ({watchCtrl.jcvSettings.sizePct}%) • Timer ({watchCtrl.jcvSettings.durationSec}s)
                </span>
                <div className="flex gap-1">
                  <button
                    onClick={() =>
                      watchCtrl.setJcvSettings({
                        ...watchCtrl.jcvSettings,
                        position: watchCtrl.jcvSettings.position === 'BOTTOM' ? 'TOP' : 'BOTTOM',
                      })
                    }
                    className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                      watchCtrl.jcvSettings.position === 'BOTTOM'
                        ? 'bg-sky-500 text-black'
                        : 'bg-zinc-800 text-zinc-300'
                    }`}
                  >
                    {watchCtrl.jcvSettings.position === 'BOTTOM' ? 'Bottom' : 'Top'}
                  </button>
                  <button
                    onClick={() =>
                      watchCtrl.setJcvSettings({
                        ...watchCtrl.jcvSettings,
                        expanded: !watchCtrl.jcvSettings.expanded,
                      })
                    }
                    className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                      watchCtrl.jcvSettings.expanded
                        ? 'bg-emerald-500 text-black'
                        : 'bg-zinc-800 text-zinc-300'
                    }`}
                  >
                    {watchCtrl.jcvSettings.expanded ? 'Large ON' : 'Compact'}
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="block">
                  <span className={`text-[9.5px] ${mutedCls}`}>Expanded 75–85%</span>
                  <input
                    type="range"
                    min={75}
                    max={85}
                    value={watchCtrl.jcvSettings.sizePct}
                    onChange={(e) =>
                      watchCtrl.setJcvSettings({
                        ...watchCtrl.jcvSettings,
                        expanded: true,
                        sizePct: Number(e.target.value),
                      })
                    }
                    className="w-full accent-emerald-500"
                  />
                </label>
                <label className="block">
                  <span className={`text-[9.5px] ${mutedCls}`}>Duration 5–30s</span>
                  <input
                    type="range"
                    min={5}
                    max={30}
                    value={watchCtrl.jcvSettings.durationSec}
                    onChange={(e) =>
                      watchCtrl.setJcvSettings({
                        ...watchCtrl.jcvSettings,
                        durationSec: Number(e.target.value),
                      })
                    }
                    className="w-full accent-amber-500"
                  />
                </label>
              </div>
            </div>
          )}

          <div className="flex items-center gap-2">
            <div className="flex gap-1 shrink-0 text-[10px] font-bold">
              {[1, 3, 8].map((m) => (
                <button
                  key={m}
                  onClick={() => watchCtrl?.setSimSpeedMult(m)}
                  className={`px-2 py-0.5 rounded border ${
                    (watchCtrl?.simSpeedMult ?? 2) === m
                      ? 'bg-sky-500 text-black border-sky-300'
                      : subBtnCls
                  }`}
                >
                  {m}×
                </button>
              ))}
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round((watchCtrl?.simProgressFrac ?? 0) * 100)}
              onChange={(e) => watchCtrl?.scrubSimProgress(Number(e.target.value) / 100)}
              className="w-full accent-fuchsia-500 cursor-pointer"
            />
            <span className={`text-[10px] font-mono w-8 text-right tabular-nums ${mutedCls}`}>
              {Math.round((watchCtrl?.simProgressFrac ?? 0) * 100)}%
            </span>
          </div>

          <div className="pt-1 space-y-1">
            <div className={`text-[10px] font-bold uppercase tracking-wider flex items-center gap-1 ${mutedCls}`}>
              <Navigation className="w-3 h-3 text-sky-500" />
              <span>Routes</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 text-xs">
              {BUILTIN_DEMO_SCENARIOS.map((sc) => (
                <button
                  key={sc.id}
                  onClick={() => watchCtrl?.launchDemoScenario(sc)}
                  className={`p-2 rounded border text-left ${subBtnCls}`}
                >
                  <div className="font-bold text-amber-500 truncate text-[11px]">▶ {sc.title}</div>
                  <div className={`text-[9.5px] truncate ${mutedCls}`}>{sc.subtitle}</div>
                </button>
              ))}
              <button
                onClick={() => watchCtrl?.jumpToPresetSector('NYC_LA_VIEW')}
                className={`p-2 rounded border text-left ${subBtnCls}`}
              >
                <div className="font-bold text-sky-500 text-[11px]">NYC → Los Angeles</div>
                <div className={`text-[9.5px] ${mutedCls}`}>Cross-USA 4,496km</div>
              </button>
              <button
                onClick={() => watchCtrl?.jumpToPresetSector('MOAB_S5')}
                className={`p-2 rounded border text-left ${subBtnCls}`}
              >
                <div className="font-bold text-cyan-500 text-[11px]">Moab 4x4 Sector</div>
                <div className={`text-[9.5px] ${mutedCls}`}>Wireless OTA Pack</div>
              </button>
            </div>
          </div>

          {/* Coast-to-Coast, Cruise Support, Objective & Live Feeds */}
          {watchCtrl && (
            <div className={`pt-2 border-t space-y-2 ${isLight ? 'border-slate-200' : 'border-zinc-800'}`}>
              <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider">
                <span className={mutedCls}>Auto Nav &amp; Cruise Support</span>
                <div className="flex gap-1">
                  <button
                    onClick={() => watchCtrl.toggleCruiseEnabled()}
                    className={`px-1.5 py-0.5 rounded border text-[9px] font-bold ${
                      watchCtrl.cruiseEnabled ? 'bg-emerald-500 text-black border-emerald-300' : subBtnCls
                    }`}
                  >
                    Cruise: {watchCtrl.cruiseEnabled ? 'ON' : 'OFF'}
                  </button>
                  <button
                    onClick={() => watchCtrl.cycleCruiseDisplayMode()}
                    className={`px-1.5 py-0.5 rounded border text-[9px] font-bold ${subBtnCls}`}
                  >
                    {watchCtrl.cruiseDisplayMode}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-4 gap-1 text-[9.5px] font-bold">
                {(
                  [
                    ['FASTEST', 'Fastest'],
                    ['SHORTEST', 'Shortest'],
                    ['LOWEST_FUEL', 'Low Fuel'],
                    ['MOST_EV', 'Most EV'],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    onClick={() => watchCtrl.setRouteObjective(k)}
                    className={`py-1 rounded border ${
                      watchCtrl.routeObjective === k ? 'bg-sky-500 text-black border-sky-300' : subBtnCls
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-3 gap-1 text-[9.5px] font-bold">
                {(
                  [
                    ['avoidTolls', 'No Tolls'],
                    ['avoidHighways', 'No Hwys'],
                    ['avoidFerries', 'No Ferries'],
                    ['avoidUnpaved', 'No Dirt'],
                    ['avoidBorders', 'No Borders'],
                    ['avoidTraffic', 'No Traffic'],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    onClick={() => watchCtrl.setRouteAvoid({ ...watchCtrl.routeAvoid, [k]: !watchCtrl.routeAvoid[k] })}
                    className={`py-1 rounded border ${
                      watchCtrl.routeAvoid[k] ? 'bg-amber-500/25 border-amber-400 text-amber-300' : subBtnCls
                    }`}
                  >
                    {watchCtrl.routeAvoid[k] ? '✓ ' : ''}{lbl}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-1 text-[10px]">
                {CONTINENTAL_PRESETS.slice(0, 6).map((pr) => (
                  <button
                    key={pr.id}
                    onClick={() => watchCtrl.selectContinentalRoute(pr.fromId, pr.toId, pr.profile)}
                    className={`p-1.5 rounded border text-left ${subBtnCls}`}
                  >
                    <div className="font-bold text-sky-400 truncate">{pr.label}</div>
                    <div className={`text-[9px] truncate ${mutedCls}`}>{pr.sub}</div>
                  </button>
                ))}
              </div>

              {/* Quick Any-City Route from Bench */}
              <div className="flex gap-1">
                <input
                  value={quickDest}
                  onChange={(e) => setQuickDest(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && quickDest.trim()) {
                      setQuickBusy(true);
                      setQuickMsg('');
                      void searchPlacesEverywhere(quickDest.trim(), {
                        biasLat: watchCtrl.semiGps.estLat,
                        biasLon: watchCtrl.semiGps.estLon,
                        limit: 1,
                      })
                        .then(async (hits) => {
                          if (!hits.length) {
                            setQuickMsg(`No match for "${quickDest.trim()}"`);
                            return;
                          }
                          await watchCtrl.routePlaces(null, { lat: hits[0].lat, lon: hits[0].lon, label: hits[0].name }, 'AUTO_FAST');
                          setQuickMsg(`Routed to ${hits[0].name}`);
                        })
                        .finally(() => setQuickBusy(false));
                    }
                  }}
                  placeholder="Route to ANY city/address (e.g. Boulder, CO)"
                  className={`flex-1 rounded px-2 py-1 text-[10.5px] border ${
                    isLight ? 'bg-slate-100 border-slate-300 text-slate-900' : 'bg-zinc-950 border-zinc-700 text-white'
                  }`}
                />
                <button
                  disabled={quickBusy || !quickDest.trim()}
                  onClick={() => {
                    setQuickBusy(true);
                    setQuickMsg('');
                    void searchPlacesEverywhere(quickDest.trim(), {
                      biasLat: watchCtrl.semiGps.estLat,
                      biasLon: watchCtrl.semiGps.estLon,
                      limit: 1,
                    })
                      .then(async (hits) => {
                        if (!hits.length) {
                          setQuickMsg(`No match for "${quickDest.trim()}"`);
                          return;
                        }
                        await watchCtrl.routePlaces(null, { lat: hits[0].lat, lon: hits[0].lon, label: hits[0].name }, 'AUTO_FAST');
                        setQuickMsg(`Routed to ${hits[0].name}`);
                      })
                      .finally(() => setQuickBusy(false));
                  }}
                  className="px-2.5 py-1 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-black text-[10px] font-extrabold shrink-0"
                >
                  {quickBusy ? '…' : 'Go'}
                </button>
              </div>
              {quickMsg && <div className="text-[9.5px] font-mono text-emerald-400">{quickMsg}</div>}

              <div className="grid grid-cols-3 gap-1 text-[10px] font-bold">
                <button
                  onClick={() => watchCtrl.toggleSatellite()}
                  className={`py-1 rounded border ${
                    watchCtrl.satelliteOn ? 'bg-sky-600 text-white border-sky-400' : subBtnCls
                  }`}
                >
                  Sat: {watchCtrl.satelliteOn ? 'ON' : 'OFF'}
                </button>
                <button
                  onClick={() => watchCtrl.toggleWeather()}
                  className={`py-1 rounded border ${
                    watchCtrl.weatherOn ? 'bg-cyan-600 text-white border-cyan-400' : subBtnCls
                  }`}
                >
                  Weather: {watchCtrl.weatherOn ? 'ON' : 'OFF'}
                </button>
                <button
                  onClick={() => void watchCtrl.refreshLiveFeeds()}
                  className={`py-1 rounded border ${subBtnCls}`}
                >
                  Sync DOT/NWS
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1 text-[9.5px] font-bold">
                <button
                  onClick={() => void watchCtrl.refreshWeather()}
                  className={`py-1 rounded border ${subBtnCls}`}
                >
                  Check weather ahead
                </button>
                <button
                  onClick={() => watchCtrl.openAlertsSheet()}
                  className={`py-1 rounded border text-fuchsia-400 ${subBtnCls}`}
                >
                  Report Hazard / Alerts
                </button>
              </div>
              <RouteWeatherReadout profile={watchCtrl.weatherProfile} showVehicle />
              <div className={`text-[9.5px] font-mono truncate ${mutedCls}`}>{watchCtrl.trafficStatusMsg}</div>
            </div>
          )}
        </div>

        {/* Display: force AOD, font family and size */}
        <div className={`p-3 rounded-lg border space-y-2 ${cardCls}`}>
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-bold flex items-center gap-1.5">
              <Moon className="w-3.5 h-3.5 text-emerald-500" />
              <span>Display &amp; AOD</span>
            </div>
            <button
              onClick={() => watchCtrl?.toggleForceAod()}
              className={`px-2.5 py-1 rounded-md text-[10.5px] font-extrabold border ${
                watchCtrl?.forceAod ? 'bg-emerald-500 text-black border-emerald-300' : subBtnCls
              }`}
            >
              {watchCtrl?.forceAod ? 'AOD forced ON' : 'Force AOD display'}
            </button>
          </div>
          <div className="grid grid-cols-5 gap-1 text-[10px] font-bold">
            {(['SYSTEM', 'ROUNDED', 'CONDENSED', 'MONO', 'SERIF'] as const).map((fid) => (
              <button
                key={fid}
                onClick={() => watchCtrl?.setTypography({ ...(watchCtrl?.typography ?? { family: 'SYSTEM', size: 'M' }), family: fid })}
                className={`py-1 rounded border ${watchCtrl?.typography.family === fid ? 'bg-sky-600 text-white border-sky-400' : subBtnCls}`}
              >
                {fid === 'SYSTEM' ? 'SF' : fid === 'ROUNDED' ? 'Round' : fid === 'CONDENSED' ? 'Cond' : fid === 'MONO' ? 'Mono' : 'Serif'}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-4 gap-1 text-[10px] font-bold">
            {(['S', 'M', 'L', 'XL'] as const).map((sid) => (
              <button
                key={sid}
                onClick={() => watchCtrl?.setTypography({ ...(watchCtrl?.typography ?? { family: 'SYSTEM', size: 'M' }), size: sid })}
                className={`py-1 rounded border ${watchCtrl?.typography.size === sid ? 'bg-amber-500 text-black border-amber-400' : subBtnCls}`}
              >
                {sid}
              </button>
            ))}
          </div>
        </div>

        {/* Action Button Assignment */}
        <div className={`p-3 rounded-lg border space-y-2 ${cardCls}`}>
          <div className="flex items-center justify-between">
            <div className="text-xs font-bold text-orange-500 flex items-center gap-1.5">
              <Sliders className="w-3.5 h-3.5" />
              <span>Action Button Assignment</span>
            </div>
            <button
              onClick={() => watchCtrl?.triggerActionButton()}
              className="px-2.5 py-0.5 rounded bg-orange-500 hover:bg-orange-400 text-black text-[10.5px] font-extrabold"
            >
              Press Button
            </button>
          </div>
          <select
            value={watchCtrl?.actionBinding ?? 'COLOR_MODE'}
            onChange={(e) => watchCtrl?.setActionBinding(e.target.value as ActionButtonBinding)}
            className={`w-full rounded px-2 py-1.5 text-xs font-semibold border ${
              isLight ? 'bg-slate-100 border-slate-300 text-slate-900' : 'bg-zinc-950 border-zinc-700 text-white'
            }`}
          >
            {ACTION_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label} — {opt.desc}
              </option>
            ))}
          </select>
        </div>

        {/* Wireless Map Downloads */}
        <div className={`p-3 rounded-lg border space-y-2 ${cardCls}`}>
          <div className="flex items-center justify-between">
            <div className="text-xs font-bold text-cyan-500 flex items-center gap-1.5">
              <CloudDownload className="w-3.5 h-3.5" />
              <span>Wireless Map Downloads</span>
            </div>
            <button
              onClick={() => watchCtrl?.openOtaSheet()}
              className="px-2 py-0.5 rounded bg-cyan-500/20 border border-cyan-500/40 text-cyan-500 text-[10px] font-bold"
            >
              Manage Maps
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5 text-[10.5px]">
            {PRESET_OTA_LINKS.slice(0, 2).map((lk) => (
              <button
                key={lk.url}
                onClick={() => watchCtrl?.downloadOtaUrl(lk.url, lk.label)}
                className={`p-1.5 rounded border text-left ${subBtnCls}`}
              >
                <div className="font-bold text-cyan-500 truncate">☁ {lk.label.split(',')[0]}</div>
                <div className={`text-[9px] truncate ${mutedCls}`}>{lk.sub}</div>
              </button>
            ))}
          </div>
          {watchCtrl?.forwardStatus && (
            <div className="flex items-center justify-between gap-1 text-[9.5px] font-mono text-cyan-400">
              <span>
                Fwd Cache: {watchCtrl.forwardStatus.tilesAheadCovered}/
                {watchCtrl.forwardStatus.tilesAheadCovered + watchCtrl.forwardStatus.tilesAheadNeeded} segs
                {watchCtrl.forwardStatus.lastForwardTarget ? ` (${watchCtrl.forwardStatus.lastForwardTarget})` : ''}
              </span>
              <button
                onClick={() => watchCtrl.predownloadForwardNow()}
                className="px-1.5 py-0.5 rounded bg-cyan-600/25 border border-cyan-500/40 text-cyan-300 font-bold shrink-0"
              >
                +Fwd Now
              </button>
            </div>
          )}
          {watchCtrl?.otaState.message && (
            <div className="text-[10px] font-mono text-emerald-500 truncate">
              {watchCtrl.otaState.message}
            </div>
          )}
        </div>

        {/* Semi-GPS Wrist Accelerometer & Compass */}
        <div className={`p-3 rounded-lg border space-y-2 ${cardCls}`}>
          <div className="flex items-center justify-between">
            <div className="text-xs font-bold flex items-center gap-1.5">
              <Footprints className="w-3.5 h-3.5 text-emerald-500" />
              <span>Accelerometer &amp; Compass</span>
            </div>
            <button
              onClick={() => watchCtrl?.toggleGpsBlackout()}
              className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold border flex items-center gap-1 ${
                watchCtrl?.semiGps.gpsBlackout
                  ? 'bg-rose-600/20 border-rose-500 text-rose-500'
                  : 'bg-emerald-500/20 border-emerald-500 text-emerald-500'
              }`}
            >
              {watchCtrl?.semiGps.gpsBlackout ? (
                <>
                  <ShieldAlert className="w-3 h-3" />
                  <span>GPS OFF (IMU)</span>
                </>
              ) : (
                <>
                  <Radio className="w-3 h-3" />
                  <span>GNSS ON</span>
                </>
              )}
            </button>
          </div>

          <div className="grid grid-cols-2 gap-1.5 text-xs font-bold">
            <button
              onClick={() => watchCtrl?.openCalibrationSheet()}
              className="py-1.5 px-2 rounded bg-amber-500 hover:bg-amber-400 text-black font-extrabold"
            >
              Calibrate 20-Step / Dist
            </button>
            <button
              onClick={() => watchCtrl?.triggerStepBurst(20)}
              className={`py-1.5 px-2 rounded border ${subBtnCls}`}
            >
              Walk 20 Steps
            </button>
            <button
              onClick={() => watchCtrl?.triggerStepBurst(1)}
              className={`py-1.5 px-2 rounded border ${subBtnCls}`}
            >
              +1 Step ({watchCtrl?.semiGps.sessionSteps ?? 0})
            </button>
            <button
              onClick={() => watchCtrl?.toggleAutoWalkPace()}
              className={`py-1.5 px-2 rounded flex items-center justify-center gap-1 border ${
                watchCtrl?.semiGps.paceAutoWalk
                  ? 'bg-emerald-500 text-black border-emerald-400'
                  : subBtnCls
              }`}
            >
              <Play className="w-3 h-3" />
              <span>{watchCtrl?.semiGps.paceAutoWalk ? 'Walking' : 'Steady Walk'}</span>
            </button>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <span className={`flex items-center gap-1 ${mutedCls}`}>
                <Compass className="w-3 h-3 text-sky-500" />
                <span>Compass Heading</span>
              </span>
              <span className="font-mono font-bold text-sky-500 tabular-nums">
                {watchCtrl?.semiGps.headingDeg ?? 0}°
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={359}
              value={watchCtrl?.semiGps.headingDeg ?? 0}
              onChange={(e) => watchCtrl?.adjustHeading(Number(e.target.value))}
              className="w-full accent-amber-500 cursor-pointer"
            />
          </div>
        </div>

        {/* Battery, UltraTrac AOD & Memory */}
        <div className={`p-3 rounded-lg border space-y-2 ${cardCls}`}>
          <div className="flex items-center justify-between">
            <div className="text-xs font-bold flex items-center gap-1.5">
              <BatteryCharging className="w-3.5 h-3.5 text-lime-500" />
              <span>Battery, UltraTrac AOD &amp; Memory</span>
            </div>
            <span className="text-xs font-mono font-bold text-lime-500 tabular-nums">
              ~{watchCtrl?.telemetry.estimatedHoursRemaining ?? 34}h • {watchCtrl?.stats.watchPowerMw ?? 72}mW
            </span>
          </div>

          <div className="grid grid-cols-5 gap-1 text-[9.5px] font-bold">
            {(
              [
                ['MAX', 'MAX'],
                ['BALANCED', 'BAL'],
                ['ULTRATRAC', 'UTRAC'],
                ['ULTRATRAC_AOD', 'UT+AOD'],
                ['FORCED_AOD', 'AOD'],
              ] as const
            ).map(([pm, label]) => (
              <button
                key={pm}
                onClick={() => watchCtrl?.setPowerMode(pm)}
                className={`py-1.5 px-1 rounded border transition-colors ${
                  watchCtrl?.powerMode === pm
                    ? 'bg-lime-500 text-black border-lime-400 font-extrabold'
                    : subBtnCls
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div
            className={`grid grid-cols-2 gap-1.5 text-[11px] p-2 rounded border font-mono tabular-nums ${
              isLight ? 'bg-slate-50 border-slate-200' : 'bg-zinc-950 border-zinc-800/80'
            }`}
          >
            <div className="flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5 text-sky-500 shrink-0" />
              <span>
                Heap: {((watchCtrl?.telemetry.typedArrayBytes ?? 0) / 1048576).toFixed(1)} MB / {((watchCtrl?.telemetry.ramBudgetBytes ?? 64 * 1048576) / 1048576).toFixed(0)} MB
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
              <span>Draw: {watchCtrl?.telemetry.lastFrameRenderMs ?? 0.6} ms</span>
            </div>
            <div className={mutedCls}>
              Tiles: {watchCtrl?.telemetry.activeTilesCached ?? 0}/
              {watchCtrl?.telemetry.maxTilesAllowed ?? 16} LRU
            </div>
            <div className={mutedCls}>
              Watch: {(watchCtrl?.stats.watchMwhPerMin ?? 1.2).toFixed(2)} mWh/m
            </div>
          </div>
        </div>
      </aside>);

  const displayedW = Math.round(spec.widthPx * effectiveStudioZoom);
  const displayedH = Math.round(spec.heightPx * effectiveStudioZoom);
  const pixelReadout =
    studioScale === 'native'
      ? `${spec.nativeWidthPx}×${spec.nativeHeightPx} px · 1:1 NATIVE`
      : `${spec.nativeWidthPx}×${spec.nativeHeightPx} OLED · ${displayedW}×${displayedH} VIEW`;

  if (workspaceUi === 'classic') {
    const classicW = Math.round(spec.widthPx * effectivePreviewZoom);
    const classicH = Math.round(spec.heightPx * effectivePreviewZoom);
    return (
      <div
        data-classic-workspace
        className={`min-h-dvh lg:h-dvh w-full flex flex-col lg:flex-row overflow-y-auto lg:overflow-hidden transition-colors ${
          isLight ? 'bg-slate-100 text-slate-900' : 'bg-zinc-950 text-zinc-100'
        }`}
      >
        {/* LEFT / CENTER: Classic Apple Watch Hardware Preview Stage */}
        <div
          className={`flex-1 flex flex-col items-center justify-center p-4 lg:p-6 relative ${
            isLight
              ? 'bg-[radial-gradient(circle_at_center,#ffffff_0%,#e2e8f0_75%)]'
              : 'bg-[radial-gradient(circle_at_center,#111827_0%,#030712_72%)]'
          }`}
        >
          <div className="flex flex-wrap items-center justify-center gap-1.5 mb-3 z-10">
            {(['S6_40', 'S6_44', 'ULTRA_49'] as const).map((key) => (
              <button
                key={key}
                onClick={() => setHwProfile(key)}
                className={`px-2.5 py-1 rounded-full text-xs font-bold border transition-all flex items-center gap-1.5 ${
                  hwProfile === key
                    ? 'bg-amber-500 text-black border-amber-400 shadow'
                    : isLight
                      ? 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                      : 'bg-zinc-900/90 text-zinc-300 border-zinc-800 hover:border-zinc-700'
                }`}
              >
                <Watch className="w-3.5 h-3.5" />
                <span>{WATCH_DIMENSIONS[key].label}</span>
              </button>
            ))}
            <button
              onClick={() => watchCtrl?.toggleUiAppearance()}
              className={`px-2.5 py-1 rounded-full text-xs font-bold border flex items-center gap-1.5 ${
                isLight ? 'bg-slate-900 text-white border-slate-800' : 'bg-white text-slate-900 border-slate-200'
              }`}
            >
              {isLight ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
              <span>{isLight ? 'Dark Mode' : 'Light Mode'}</span>
            </button>
            <button
              onClick={enterBrowserFullscreenWatch}
              className="px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-400 flex items-center gap-1.5"
            >
              <Maximize2 className="w-3.5 h-3.5" />
              <span>Full Viewport</span>
            </button>
            <button
              type="button"
              onClick={() => selectWorkspaceUi('studio')}
              data-switch-studio-ui-top
              className="px-2.5 py-1 rounded-full text-xs font-bold bg-lime-400 hover:bg-lime-300 text-zinc-950 border border-lime-300 flex items-center gap-1.5 shadow"
            >
              <span>Studio UI</span>
            </button>
            <div
              className="flex items-center gap-1 rounded-full border border-zinc-700 bg-zinc-900/80 px-1.5 py-0.5 text-[10px] font-bold text-zinc-300"
              title="Preview scale (2× Retina canvas resolution)"
            >
              <span className="px-1">SCALE</span>
              {(['auto', 'native', 1, 1.5, 2] as const).map((z) => (
                <button
                  key={String(z)}
                  onClick={() => setPreviewZoom(z)}
                  className={`rounded-full px-1.5 py-0.5 ${previewZoom === z ? 'bg-emerald-600 text-white' : 'hover:bg-zinc-800'}`}
                >
                  {z === 'auto' ? 'Fit' : z === 'native' ? '1:1 Px' : `${z}×`}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={copyWatchLink}
            title="Click to copy this preview URL, then open it in the watchOS web viewer (Messages/Mail link on the watch)."
            className="mx-auto mb-2 flex max-w-[92vw] items-center gap-2 rounded-full border border-emerald-500/50 bg-emerald-950/70 px-3 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-900/80"
            data-watch-test-link
          >
            <span className="rounded bg-emerald-600 px-1.5 py-px text-[9px] font-black text-white">{linkCopied ? 'COPIED' : 'WATCH LINK'}</span>
            <span className="truncate font-mono">{watchLink || 'resolving…'}</span>
          </button>
          <p className="mx-auto mb-2 max-w-[92vw] text-center text-[9px] leading-snug text-zinc-400" data-watch-link-scope>
            This link uses the current page origin, so it works directly on a real HTTPS deployment. Sandbox preview hosts (for example <code>*.e2b.app</code>) are session-scoped and may show “Preview Unavailable” outside this sandbox; deploy to your own HTTPS domain to test on watch hardware.
          </p>
          {watchQr && (
            <div className="mx-auto mb-2 flex max-w-[92vw] items-center justify-center gap-3" data-watch-qr>
              <img src={watchQr} alt="QR code for the watch link" className="h-[92px] w-[92px] rounded-md border border-emerald-500/40 bg-white p-1" />
              <p className="max-w-[220px] text-left text-[9px] leading-snug text-zinc-400">
                Scan with your phone, then send the link to your watch via Messages or Mail and open it in the watchOS web viewer. On a real HTTPS deployment this opens the fullscreen watch layout.
              </p>
            </div>
          )}

          {/* Classic Physical Bezel */}
          <div className="relative flex items-center justify-center my-1" style={{ zoom: effectivePreviewZoom } as React.CSSProperties}>
            <button
              onClick={() => watchCtrl?.triggerActionButton()}
              title={`Action Button → ${currentActionLabel}`}
              className={`absolute -left-2.5 top-24 w-2.5 h-12 rounded-l-md border cursor-pointer transition-transform active:translate-x-0.5 ${
                spec.isUltra
                  ? 'bg-orange-500 hover:bg-orange-400 border-orange-300 shadow-[0_0_12px_rgba(249,115,22,0.55)]'
                  : 'bg-orange-500/75 hover:bg-orange-400 border-orange-300/70'
              }`}
            />
            <div className="absolute -right-3 top-14 w-3 h-11 rounded-r-md bg-zinc-700 border-y border-r border-zinc-500 shadow-md flex flex-col justify-evenly px-0.5">
              <div className="h-0.5 bg-zinc-400/60 rounded" />
              <div className="h-0.5 bg-zinc-400/60 rounded" />
              <div className="h-0.5 bg-zinc-400/60 rounded" />
              <div className="h-0.5 bg-zinc-400/60 rounded" />
            </div>
            <div className="absolute -right-2 top-32 w-2 h-14 rounded-r bg-zinc-800 border-y border-r border-zinc-600" />
            <div
              style={{
                width: `${spec.widthPx + 24}px`,
                height: `${spec.heightPx + 24}px`,
                borderRadius: `${spec.radiusPx + 8}px`,
              }}
              className={`p-3 shadow-[0_24px_70px_rgba(0,0,0,0.45)] border-2 flex items-center justify-center transition-all duration-200 ${
                spec.isUltra
                  ? 'bg-gradient-to-b from-zinc-600 via-zinc-700 to-zinc-900 border-zinc-400'
                  : 'bg-gradient-to-b from-zinc-800 to-zinc-950 border-zinc-700'
              }`}
            >
              <div
                style={{
                  width: `${spec.widthPx}px`,
                  height: `${spec.heightPx}px`,
                  borderRadius: `${spec.radiusPx - 6}px`,
                }}
                className="overflow-hidden bg-black ring-2 ring-black relative shadow-inner"
              >
                <WatchApp
                  hardwareProfile={hwProfile}
                  uiAppearanceOverride={uiAppearance}
                  onSyncUiAppearance={setUiAppearance}
                  onExposeControls={handleExposeControls}
                />
              </div>
            </div>
          </div>

          <div className="mt-3 text-center space-y-0.5">
            <div className={`text-xs font-bold ${isLight ? 'text-slate-800' : 'text-zinc-200'}`}>
              {spec.sub} • Displayed at {classicW}×{classicH} px (2× Retina Backing)
            </div>
            <div className={`text-[11px] ${mutedCls}`}>
              Action Button: <b className="text-orange-500">{currentActionLabel}</b> • Scroll to zoom • Drag to pan
            </div>
          </div>
        </div>

        {/* RIGHT PANEL: Full Classic Engineering Controls Deck */}
        <div
          className={`w-full lg:w-[420px] xl:w-[450px] border-t lg:border-t-0 lg:border-l overflow-y-auto watch-scroll shrink-0 ${
            isLight ? 'bg-slate-50 border-slate-200' : 'bg-zinc-950/95 border-zinc-800'
          }`}
        >
          {instruments}
        </div>
      </div>
    );
  }

  return (
    <FieldConsole
      ctrl={watchCtrl}
      model={hwProfile}
      onModel={setHwProfile}
      displayScale={studioScale}
      onChangeDisplayScale={setStudioScale}
      pixelReadout={pixelReadout}
      onSwitchClassicUi={() => selectWorkspaceUi('classic')}
      full={enterBrowserFullscreenWatch}
      url={watchLink}
      settings={instruments}
    >
      <div
        className="watch-device"
        style={{
          width: spec.widthPx + 26,
          height: spec.heightPx + 26,
          borderRadius: spec.radiusPx + 10,
          zoom: effectiveStudioZoom,
        } as React.CSSProperties}
      >
        <button
          className="watch-action-key"
          onClick={() => watchCtrl?.triggerActionButton()}
          title={`Action button: ${currentActionLabel}`}
          aria-label={`Watch action: ${currentActionLabel}`}
        />
        <div className="watch-crown" aria-hidden="true" />
        <div className="watch-sleep-key" aria-hidden="true" />
        <div className="watch-inner-frame" style={{ borderRadius: spec.radiusPx + 1 }}>
          <div className="watch-glass" style={{ borderRadius: spec.radiusPx - 4 }}>
            <WatchApp
              hardwareProfile={hwProfile}
              uiAppearanceOverride={uiAppearance}
              onSyncUiAppearance={setUiAppearance}
              onExposeControls={handleExposeControls}
            />
          </div>
        </div>
      </div>
    </FieldConsole>
  );
}
export default App;
