import React, { useState } from 'react';
import {
  AlertTriangle,
  BellRing,
  BellOff,
  Building2,
  Earth,
  Globe2,
  KeyRound,
  MapPin,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import { HAZARD_META } from '../engine/communityAlerts';
import {
  AlertChannel,
  AlertPollIntervalSec,
  AlertRelaySettings,
  CommunityAlert,
  CommunityHazardKind,
} from '../types/navigation';
import { haversineKm, initialBearingDeg } from '../engine/continentalRouter';
import { cardinal } from '../utils/format';

const CHANNEL_DEFS: Array<{ id: AlertChannel; label: string; sub: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'PUBLIC_US', label: 'US Public', sub: 'advosm26-us', icon: Earth },
  { id: 'PUBLIC_GLOBAL', label: 'Global Public', sub: 'advosm26-global', icon: Globe2 },
  { id: 'STATE', label: 'My State', sub: 'advosm26-state-xx', icon: Building2 },
  { id: 'CITY', label: 'My City', sub: 'advosm26-city-…', icon: MapPin },
  { id: 'PRIVATE', label: 'Private Key', sub: 'advosm26-priv-…', icon: KeyRound },
];

const POLL_OPTS: AlertPollIntervalSec[] = [5, 10, 15, 30, 60, 120];
const REPORT_KINDS: CommunityHazardKind[] = [
  'SPEED_TRAP',
  'POLICE',
  'BLOCKED_LANE',
  'CONSTRUCTION',
  'POTHOLE',
  'ACCIDENT',
  'ROAD_OBJECT',
  'FLOOD',
  'WEATHER_ICE',
  'OTHER',
];

interface AlertRelaySheetProps {
  userLat: number;
  userLon: number;
  settings: AlertRelaySettings;
  onPatch: (patch: Partial<AlertRelaySettings>) => void;
  alerts: CommunityAlert[];
  syncMsg: string;
  pendingCount?: number;
  onRefresh: () => void;
  onPublish: (kind: CommunityHazardKind, note: string) => void;
  onVote?: (alertId: string, vote: 'CONFIRM' | 'CLEAR') => void;
  onClear: () => void;
  onClose: () => void;
}

export const AlertRelaySheet: React.FC<AlertRelaySheetProps> = ({
  userLat,
  userLon,
  settings,
  onPatch,
  alerts,
  syncMsg,
  pendingCount = 0,
  onRefresh,
  onPublish,
  onVote,
  onClear,
  onClose,
}) => {
  const [note, setNote] = useState('');
  const sorted = [...alerts].sort(
    (a, b) =>
      haversineKm(userLat, userLon, a.lat, a.lon) - haversineKm(userLat, userLon, b.lat, b.lon)
  );

  return (
    <div className="absolute inset-0 z-30 watch-sheet bg-zinc-950/97 backdrop-blur flex flex-col text-[11px] leading-tight">
      {/* Header */}
      <div className="flex items-center justify-between px-4 pt-2.5 pb-1.5 border-b border-zinc-800 shrink-0">
        <div className="flex items-center gap-1.5 font-extrabold text-fuchsia-400">
          <ShieldAlert className="w-4 h-4" />
          <span>COMMUNITY HAZARDS</span>
        </div>
        <button
          onClick={onClose}
          aria-label="Close"
          className="w-6 h-6 rounded-full bg-zinc-800 hover:bg-zinc-700 flex items-center justify-center text-zinc-200"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto watch-scroll p-2 space-y-2">
        {/* Master toggle */}
        <div className="p-2 rounded-lg bg-fuchsia-950/30 border border-fuchsia-700/50 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[10px] font-extrabold text-fuchsia-300 flex items-center gap-1">
              {settings.enabled ? <BellRing className="w-3 h-3" /> : <BellOff className="w-3 h-3" />}
              <span>HAZARD RELAY {settings.enabled ? 'ON' : 'OFF'}</span>
            </div>
            <div className="text-[8px] text-fuchsia-200/70 leading-snug mt-0.5">
              Free ntfy.sh topics · anonymous · off by default · not an emergency service
              {pendingCount > 0 && (
                <span className="ml-1 text-amber-300 font-bold">· {pendingCount} queued offline</span>
              )}
            </div>
          </div>
          <button
            onClick={() => onPatch({ enabled: !settings.enabled })}
            className={`shrink-0 w-11 h-6 rounded-full transition-colors relative ${
              settings.enabled ? 'bg-fuchsia-600' : 'bg-zinc-700'
            }`}
            aria-label="Toggle community hazard relay"
          >
            <span
              className={`absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all ${
                settings.enabled ? 'left-[22px]' : 'left-0.5'
              }`}
            />
          </button>
        </div>

        {/* Channel picker */}
        <div className="p-2 rounded-lg bg-zinc-900/60 border border-zinc-800 space-y-1.5">
          <div className="text-[8.5px] font-bold uppercase text-zinc-400">Channel</div>
          <div className="grid grid-cols-5 gap-1">
            {CHANNEL_DEFS.map((c) => {
              const Icon = c.icon;
              const active = settings.channel === c.id;
              return (
                <button
                  key={c.id}
                  onClick={() => onPatch({ channel: c.id })}
                  className={`flex flex-col items-center gap-0.5 py-1.5 rounded border ${
                    active
                      ? 'border-fuchsia-400 bg-fuchsia-600/25 text-fuchsia-200'
                      : 'border-zinc-800 bg-zinc-950 text-zinc-500'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span className="text-[7px] font-bold leading-tight text-center">{c.label}</span>
                </button>
              );
            })}
          </div>
          {settings.channel === 'STATE' && (
            <label className="block text-[8.5px] text-zinc-400">
              State code (e.g. CO, TX, ON)
              <input
                value={settings.stateCode}
                maxLength={2}
                onChange={(e) => onPatch({ stateCode: e.target.value.toUpperCase().replace(/[^A-Z]/g, '') })}
                className="mt-0.5 w-20 bg-zinc-950 border border-zinc-800 rounded px-2 py-1 text-white font-mono uppercase"
              />
            </label>
          )}
          {settings.channel === 'CITY' && (
            <label className="block text-[8.5px] text-zinc-400">
              City name
              <input
                value={settings.cityName}
                onChange={(e) => onPatch({ cityName: e.target.value })}
                placeholder="Golden"
                className="mt-0.5 w-full bg-zinc-950 border border-zinc-800 rounded px-2 py-1 text-white"
              />
            </label>
          )}
          {settings.channel === 'PRIVATE' && (
            <label className="block text-[8.5px] text-zinc-400">
              Private channel key (min 6 chars — share only with your group)
              <input
                value={settings.privateKey}
                onChange={(e) => onPatch({ privateKey: e.target.value })}
                placeholder="e.g. team-red-mountain-ride"
                type="password"
                autoComplete="off"
                className="mt-0.5 w-full bg-zinc-950 border border-zinc-800 rounded px-2 py-1 text-white font-mono"
              />
              {settings.privateKey.trim().length > 0 && settings.privateKey.trim().length < 6 && (
                <span className="text-rose-400">Key too short — private channel disabled until ≥ 6 chars.</span>
              )}
            </label>
          )}
        </div>

        {/* Poll cadence 5s…120s */}
        <div className="p-2 rounded-lg bg-zinc-900/60 border border-zinc-800 space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-[8.5px] font-bold uppercase text-zinc-400">Check every</span>
            <span className="text-[8.5px] font-mono text-fuchsia-300">{settings.pollIntervalSec}s</span>
          </div>
          <div className="grid grid-cols-6 gap-1">
            {POLL_OPTS.map((sec) => (
              <button
                key={sec}
                onClick={() => onPatch({ pollIntervalSec: sec })}
                className={`py-1.5 rounded border text-[9px] font-extrabold ${
                  settings.pollIntervalSec === sec
                    ? 'bg-fuchsia-600 border-fuchsia-400 text-white'
                    : 'border-zinc-800 bg-zinc-950 text-zinc-500'
                }`}
              >
                {sec}s
              </button>
            ))}
          </div>
          <div className="text-[7.5px] text-zinc-500 leading-snug">
            5–15s live driving · 30–60s normal · 120s matches UltraTrac battery mode. A fresh report always flashes the AOD banner immediately.
          </div>
          <label className="flex items-center justify-between gap-2 text-[9px] font-bold text-zinc-300 border-t border-zinc-800 pt-1.5">
            <span>AOD override (flash banner + force redraw)</span>
            <input
              type="checkbox"
              checked={settings.aodOverride}
              onChange={(e) => onPatch({ aodOverride: e.target.checked })}
              className="accent-fuchsia-500 w-4 h-4"
            />
          </label>
          <label className="flex items-center justify-between gap-2 text-[9px] font-bold text-zinc-300">
            <span>Show hazards on map</span>
            <input
              type="checkbox"
              checked={settings.showOnMap}
              onChange={(e) => onPatch({ showOnMap: e.target.checked })}
              className="accent-fuchsia-500 w-4 h-4"
            />
          </label>
          <button
            onClick={onRefresh}
            className="w-full py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-[9px] font-extrabold text-zinc-100 flex items-center justify-center gap-1"
          >
            <RefreshCw className="w-3 h-3" />
            <span>SYNC NOW</span>
          </button>
          <div className="text-[8px] text-center text-fuchsia-300/80 min-h-[12px]">{syncMsg}</div>
        </div>

        {/* One-tap report */}
        <div className="p-2 rounded-lg bg-zinc-900/60 border border-zinc-800 space-y-1.5">
          <div className="text-[8.5px] font-bold uppercase text-zinc-400 flex items-center gap-1">
            <AlertTriangle className="w-3 h-3 text-amber-400" />
            <span>Report at my location</span>
          </div>
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional note (e.g. ‘left lane’)"
            maxLength={140}
            className="w-full bg-zinc-950 border border-zinc-800 rounded px-2 py-1 text-[9.5px] text-white"
          />
          <div className="grid grid-cols-3 gap-1">
            {REPORT_KINDS.map((kind) => {
              const meta = HAZARD_META[kind];
              return (
                <button
                  key={kind}
                  disabled={!settings.enabled}
                  onClick={() => {
                    onPublish(kind, note.trim());
                    setNote('');
                  }}
                  className="flex flex-col items-center gap-0.5 py-1.5 rounded border border-zinc-800 disabled:opacity-35 bg-zinc-950 hover:border-fuchsia-500/60"
                >
                  <span className="w-2.5 h-2.5 rounded-full" style={{ background: meta.color }} />
                  <span className="text-[7px] font-bold text-zinc-200 leading-tight text-center">
                    {meta.label}
                  </span>
                </button>
              );
            })}
          </div>
          {!settings.enabled && (
            <div className="text-[8px] text-zinc-500">Enable the relay above to report.</div>
          )}
        </div>

        {/* Nearby list */}
        <div className="p-2 rounded-lg bg-zinc-900/60 border border-zinc-800 space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-[8.5px] font-bold uppercase text-zinc-400">
              Active reports ({sorted.length})
            </span>
            {sorted.length > 0 && (
              <button onClick={onClear} className="text-[8px] text-zinc-500 hover:text-rose-400 flex items-center gap-0.5">
                <Trash2 className="w-2.5 h-2.5" />
                <span>Clear</span>
              </button>
            )}
          </div>
          {sorted.length === 0 ? (
            <div className="text-[8.5px] text-zinc-500 py-1">No active reports on this channel.</div>
          ) : (
            sorted.slice(0, 25).map((a) => {
              const d = haversineKm(userLat, userLon, a.lat, a.lon);
              const brg = Math.round(initialBearingDeg(userLat, userLon, a.lat, a.lon));
              const minLeft = Math.max(0, Math.round((a.expiresAt - Date.now()) / 60000));
              const meta = HAZARD_META[a.kind];
              return (
                <div
                  key={a.id}
                  className="p-1 rounded border border-zinc-800/80 bg-zinc-950 space-y-1"
                >
                  <div className="flex items-center gap-1.5">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ background: meta.color }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-[8.5px] font-bold text-zinc-100 no-trunc">
                        {a.title}
                        {a.pendingSync && <span className="ml-1 text-[7px] text-amber-300 font-mono">[QUEUED]</span>}
                      </div>
                      {a.note ? <div className="text-[7.5px] text-zinc-500 no-trunc">“{a.note}”</div> : null}
                    </div>
                    <div className="text-right shrink-0 leading-tight">
                      <div className="text-[8.5px] font-mono text-amber-400 tabular-nums">
                        {d < 1 ? `${Math.round(d * 1000)}m` : `${d.toFixed(1)}km`} · {brg}° {cardinal(brg)}
                      </div>
                      <div className="text-[7px] text-zinc-500 tabular-nums">
                        {a.confirmations ?? 1} conf · exp {minLeft}m
                      </div>
                    </div>
                  </div>
                  {onVote && (
                    <div className="grid grid-cols-2 gap-1 text-[8px] font-bold">
                      <button
                        onClick={() => onVote(a.id, 'CONFIRM')}
                        className="py-0.5 rounded bg-emerald-950/60 hover:bg-emerald-900/60 border border-emerald-700/50 text-emerald-300"
                      >
                        👍 Still There ({a.confirmations ?? 1})
                      </button>
                      <button
                        onClick={() => onVote(a.id, 'CLEAR')}
                        className="py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-400"
                      >
                        ✓ Gone ({a.clearedVotes ?? 0}/2)
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        <div className="text-[7px] leading-snug text-zinc-600 px-1">
          Honest limits: ntfy.sh is a free public relay — PUBLIC topics are readable by anyone and
          messages can be dropped, delayed, duplicated or rate-limited. Reports are self-declared and
          unverified. PRIVATE topics are only as secret as your key. Never share personal data.
          For genuine emergencies call 911 (US) / your local emergency number.
        </div>
      </div>
    </div>
  );
};
