import React, { useEffect, useState } from 'react';
import { AUTO_DOWNLOAD_EVENT, clearAutoDownloads, getAutoDownloadSettings, getAutoDownloadStatus, networkAllowsAutoDownload, refreshAutoDownloadStats, runAutoDownload, setAutoDownloadSettings, stopAutoDownload, type AutoDownloadStatus } from '../engine/autoDownload';
import { formatBytes } from '../engine/deviceLibrary';

/** Auto-download controls: USGS public-domain satellite + topo road tiles along the route and around the user. */
export function AutoDownloadPanel({ compact = false }: { compact?: boolean }) {
  const [st, setSt] = useState<AutoDownloadStatus>(getAutoDownloadStatus());
  const [cfg, setCfg] = useState(getAutoDownloadSettings());
  useEffect(() => {
    const on = (e: Event) => setSt((e as CustomEvent<AutoDownloadStatus>).detail);
    addEventListener(AUTO_DOWNLOAD_EVENT, on); setCfg(getAutoDownloadSettings()); void refreshAutoDownloadStats();
    return () => removeEventListener(AUTO_DOWNLOAD_EVENT, on);
  }, []);
  const gate = networkAllowsAutoDownload();
  const btn = (active: boolean): React.CSSProperties => ({ fontWeight: active ? 800 : 500, outline: active ? '1px solid currentColor' : 'none', padding: compact ? '2px 6px' : undefined });
  return <div className="library-batch" data-auto-download style={{ display: 'block' }}>
    <b>Auto-download imagery + road map</b>
    <small style={{ display: 'block' }}>USGS public-domain satellite and topo road tiles along the active route and around you (US only; Esri imagery is never stored). {st.storedTiles.toLocaleString()} tiles · {formatBytes(st.storedBytes)} on this device.</small>
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '6px 0' }}>
      {(['off', 'wifi', 'always'] as const).map((m) => <button key={m} className="quiet-btn" aria-pressed={cfg.mode === m} style={btn(cfg.mode === m)} onClick={() => { setAutoDownloadSettings({ mode: m }); setCfg(getAutoDownloadSettings()); }}>{m === 'off' ? 'Off' : m === 'wifi' ? 'Wi-Fi' : 'Always'}</button>)}
      <select aria-label="Auto-download budget" value={cfg.budgetMB} style={{ background: 'transparent', color: 'inherit', border: '1px solid currentColor', borderRadius: 4 }} onChange={(e) => { setAutoDownloadSettings({ budgetMB: Number(e.target.value) }); setCfg(getAutoDownloadSettings()); }}>
        {[30, 60, 120, 250, 500].map((v) => <option key={v} value={v}>{v} MB</option>)}
      </select>
      <button className="quiet-btn" disabled={st.running} onClick={() => void runAutoDownload('manual', true)}>Download now</button>
      {st.running ? <button className="quiet-btn" onClick={stopAutoDownload}>Stop</button> : <button className="quiet-btn" onClick={() => void clearAutoDownloads()}>Clear</button>}
    </div>
    <small style={{ display: 'block' }} role="status">{st.running ? st.phase : `Last run: ${st.lastResult}${st.lastRunAt ? ` · ${new Date(st.lastRunAt).toLocaleTimeString()}` : ''}`} · {st.network || gate.reason}. 120 MB+ adds z15 along the route, 250 MB+ adds z16.</small>
  </div>;
}
