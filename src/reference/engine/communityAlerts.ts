import {
  AlertChannel,
  AlertPollIntervalSec,
  AlertRelaySettings,
  CommunityAlert,
  CommunityHazardKind,
} from '../types/navigation';
import { loadOfflineRecord, saveOfflineRecord } from './imgGpxParser';

/**
 * Community Hazard Relay — opt-in, anonymous, best-effort.
 *
 * Transport: ntfy.sh (free, no account required, CORS *). Each alert channel maps to a
 * public topic name. Messages are JSON payloads timestamped by the sender and expire.
 *
 * Channels
 *   PUBLIC_US     → advosm26-us            (continental US public feed)
 *   PUBLIC_GLOBAL → advosm26-global        (everywhere)
 *   STATE         → advosm26-state-<XX>    (e.g. advosm26-state-co)
 *   CITY          → advosm26-city-<slug>   (e.g. advosm26-city-golden)
 *   PRIVATE       → advosm26-priv-<key>    (your secret key; nobody else can read it)
 *
 * Honesty notes (shown in the UI and README):
 *   • ntfy.sh is a free public relay. PUBLIC topics are readable by anyone; PRIVATE topics
 *     are only as secret as your key. Do NOT include personal data in a report.
 *   • This is NOT an emergency service. Call 911 / local equivalent for emergencies.
 *   • Delivery is best-effort: messages persist ~24–72h on the relay cache and may be
 *     delayed, dropped, rate-limited, or duplicated. There are no SLAs.
 *   • Reports are self-declared by anonymous users and are NOT verified by authorities.
 *     Treat them as hints, not ground truth.
 */

const CACHE_KEY = 'community_alerts_v1';
const OUTBOX_KEY = 'pending_alert_outbox_v1';

interface PendingOutboxItem {
  topic: string;
  payload: Record<string, unknown>;
  title: string;
  severity: 'LOW' | 'MOD' | 'HIGH';
  ttlSec: number;
  channel: AlertChannel;
}

export const DEFAULT_ALERT_RELAY_SETTINGS: AlertRelaySettings = {
  enabled: false,
  channel: 'PUBLIC_US',
  stateCode: 'CO',
  cityName: 'Golden',
  privateKey: '',
  pollIntervalSec: 30,
  aodOverride: true,
  showOnMap: true,
  includeOpenDataCrashes: false,
};

export const POLL_INTERVAL_OPTIONS: AlertPollIntervalSec[] = [5, 10, 15, 30, 60, 120];

export const HAZARD_META: Record<CommunityHazardKind, { label: string; short: string; severity: 'LOW' | 'MOD' | 'HIGH'; ttlSec: number; color: string }> = {
  SPEED_TRAP: { label: 'Speed Trap', short: 'SPD', severity: 'MOD', ttlSec: 2 * 3600, color: '#f472b6' },
  POLICE: { label: 'Police Vehicle', short: 'POL', severity: 'MOD', ttlSec: 2 * 3600, color: '#38bdf8' },
  BLOCKED_LANE: { label: 'Blocked Lane', short: 'BLK', severity: 'HIGH', ttlSec: 4 * 3600, color: '#fb923c' },
  CONSTRUCTION: { label: 'Construction', short: 'CON', severity: 'LOW', ttlSec: 7 * 24 * 3600, color: '#facc15' },
  POTHOLE: { label: 'Pothole', short: 'PTH', severity: 'LOW', ttlSec: 7 * 24 * 3600, color: '#a78bfa' },
  ACCIDENT: { label: 'Accident', short: 'ACC', severity: 'HIGH', ttlSec: 3 * 3600, color: '#ef4444' },
  ROAD_OBJECT: { label: 'Object on Road', short: 'OBJ', severity: 'MOD', ttlSec: 2 * 3600, color: '#fb7185' },
  FLOOD: { label: 'Flood / Water', short: 'FLD', severity: 'HIGH', ttlSec: 6 * 3600, color: '#22d3ee' },
  WEATHER_ICE: { label: 'Ice / Snow Hazard', short: 'ICE', severity: 'HIGH', ttlSec: 4 * 3600, color: '#bae6fd' },
  OTHER: { label: 'Other Hazard', short: 'OTH', severity: 'MOD', ttlSec: 3 * 3600, color: '#e879f9' },
};

export function topicForSettings(s: AlertRelaySettings): string {
  const slug = (raw: string) =>
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'x';
  switch (s.channel) {
    case 'PUBLIC_US':
      return 'advosm26-us';
    case 'PUBLIC_GLOBAL':
      return 'advosm26-global';
    case 'STATE':
      return `advosm26-state-${slug(s.stateCode).slice(0, 2)}`;
    case 'CITY':
      return `advosm26-city-${slug(s.cityName)}`;
    case 'PRIVATE': {
      const key = slug(s.privateKey);
      return key.length >= 6 ? `advosm26-priv-${key}` : 'advosm26-priv-unset';
    }
  }
}

function isExpired(a: CommunityAlert, now = Date.now()): boolean {
  return Number.isFinite(a.expiresAt) && now > a.expiresAt;
}

export async function loadCachedCommunityAlerts(): Promise<CommunityAlert[]> {
  const cached = await loadOfflineRecord<CommunityAlert[]>(CACHE_KEY);
  const now = Date.now();
  return (Array.isArray(cached) ? cached : []).filter((a) => !isExpired(a, now));
}

async function persist(alerts: CommunityAlert[]): Promise<CommunityAlert[]> {
  const now = Date.now();
  const dedup = new Map<string, CommunityAlert>();
  for (const a of alerts) {
    if (isExpired(a, now)) continue;
    const prev = dedup.get(a.id);
    if (!prev || a.reportedAt > prev.reportedAt) dedup.set(a.id, a);
  }
  const clean = [...dedup.values()]
    .sort((a, b) => b.reportedAt - a.reportedAt)
    .slice(0, 200);
  await saveOfflineRecord(CACHE_KEY, clean);
  return clean;
}

export function alertFromPayload(raw: unknown, fallbackChannel: AlertChannel): CommunityAlert | null {
  try {
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (obj?.vote) return null; // vote event handled separately
    const kind = String(obj?.kind || 'OTHER').toUpperCase() as CommunityHazardKind;
    const meta = HAZARD_META[kind in HAZARD_META ? kind : 'OTHER'];
    const lat = Number(obj?.lat);
    const lon = Number(obj?.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const reportedAt = Number(obj?.ts) || Date.now();
    const ttlMs = (Number(obj?.ttlSec) || meta.ttlSec) * 1000;
    return {
      id: String(obj?.id || `ca-${reportedAt}-${Math.round(lat * 1000)}-${Math.round(lon * 1000)}`),
      kind: kind in HAZARD_META ? kind : 'OTHER',
      title: String(obj?.title || meta.label).slice(0, 64),
      note: String(obj?.note || '').slice(0, 140),
      lat,
      lon,
      severity: meta.severity,
      channel: fallbackChannel,
      reportedAt,
      expiresAt: reportedAt + ttlMs,
      source: 'COMMUNITY',
      confirmations: 1,
      clearedVotes: 0,
    };
  } catch {
    return null;
  }
}

async function postToRelay(topic: string, payload: Record<string, unknown>, title: string, severity: 'LOW' | 'MOD' | 'HIGH', ttlSec: number): Promise<boolean> {
  const res = await fetch(`https://ntfy.sh/${topic}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Title: title,
      Tags: 'warning',
      Priority: severity === 'HIGH' ? '4' : '3',
      'Cache-Control': `max-age=${ttlSec}`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000),
  });
  return res.ok;
}

export async function getPendingOutboxCount(): Promise<number> {
  const q = (await loadOfflineRecord<PendingOutboxItem[]>(OUTBOX_KEY)) || [];
  return q.length;
}

export async function flushPendingAlerts(): Promise<{ sent: number; remaining: number }> {
  const q = (await loadOfflineRecord<PendingOutboxItem[]>(OUTBOX_KEY)) || [];
  if (q.length === 0) return { sent: 0, remaining: 0 };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { sent: 0, remaining: q.length };

  const keep: PendingOutboxItem[] = [];
  let sent = 0;
  const cached = await loadCachedCommunityAlerts();
  let updatedAlerts = [...cached];

  for (const item of q) {
    try {
      const ok = await postToRelay(item.topic, item.payload, item.title, item.severity, item.ttlSec);
      if (ok) {
        sent++;
        const id = String(item.payload.id || '');
        updatedAlerts = updatedAlerts.map((a) => (a.id === id ? { ...a, pendingSync: false } : a));
      } else {
        keep.push(item);
      }
    } catch {
      keep.push(item);
    }
  }
  await saveOfflineRecord(OUTBOX_KEY, keep);
  if (sent > 0) await persist(updatedAlerts);
  return { sent, remaining: keep.length };
}

export async function publishCommunityAlert(
  s: AlertRelaySettings,
  kind: CommunityHazardKind,
  lat: number,
  lon: number,
  note: string
): Promise<{ ok: boolean; queuedOffline?: boolean; message: string }> {
  if (!s.enabled) return { ok: false, message: 'Community relay is off. Enable it first.' };
  const meta = HAZARD_META[kind];
  const topic = topicForSettings(s);
  if (s.channel === 'PRIVATE' && s.privateKey.trim().length < 6) {
    return { ok: false, message: 'Private channel key must be at least 6 characters.' };
  }
  const id = `ca-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
  const payload = {
    v: 1,
    id,
    kind,
    title: meta.label,
    note: note.slice(0, 140),
    lat: Math.round(lat * 10000) / 10000,
    lon: Math.round(lon * 10000) / 10000,
    ts: Date.now(),
    ttlSec: meta.ttlSec,
  };
  const title = `AdvOSM: ${meta.label}`;
  const mine = alertFromPayload(payload, s.channel);

  try {
    const ok = await postToRelay(topic, payload, title, meta.severity, meta.ttlSec);
    if (!ok) {
      return { ok: false, message: `Relay rejected the report. Retry shortly.` };
    }
    if (mine) {
      const cached = await loadCachedCommunityAlerts();
      await persist([mine, ...cached]);
    }
    return { ok: true, message: `Reported “${meta.label}” to ${topic}.` };
  } catch {
    // Offline: save locally AND queue explicitly in outbox so it sends on reconnect!
    const outbox = (await loadOfflineRecord<PendingOutboxItem[]>(OUTBOX_KEY)) || [];
    outbox.push({ topic, payload, title, severity: meta.severity, ttlSec: meta.ttlSec, channel: s.channel });
    await saveOfflineRecord(OUTBOX_KEY, outbox.slice(-30));
    if (mine) {
      const cached = await loadCachedCommunityAlerts();
      await persist([{ ...mine, pendingSync: true }, ...cached]);
    }
    return { ok: true, queuedOffline: true, message: `Offline — “${meta.label}” queued (${outbox.length} pending upload)` };
  }
}

/** Broadcasts a 👍 Confirm ("Still there") or ✓ Clear ("Gone") vote for an active alert. */
export async function voteCommunityAlert(
  s: AlertRelaySettings,
  targetId: string,
  vote: 'CONFIRM' | 'CLEAR'
): Promise<{ alerts: CommunityAlert[]; message: string }> {
  const cached = await loadCachedCommunityAlerts();
  let updated = cached.map((a) => {
    if (a.id !== targetId) return a;
    if (vote === 'CONFIRM') {
      return { ...a, confirmations: (a.confirmations ?? 1) + 1, expiresAt: Math.max(a.expiresAt, Date.now() + 45 * 60 * 1000) };
    }
    return { ...a, clearedVotes: (a.clearedVotes ?? 0) + 1 };
  });
  // Remove if cleared votes outweigh confirmations
  updated = updated.filter((a) => (a.clearedVotes ?? 0) < 2 || (a.confirmations ?? 1) > (a.clearedVotes ?? 0) + 1);
  const clean = await persist(updated);

  if (s.enabled) {
    const topic = topicForSettings(s);
    try {
      await postToRelay(topic, { v: 1, vote, targetId, ts: Date.now() }, `AdvOSM Vote: ${vote}`, 'LOW', 3600);
    } catch {
      /* local vote still saved */
    }
  }
  return { alerts: clean, message: vote === 'CONFIRM' ? 'Confirmed still there (+1)' : 'Marked cleared' };
}

/** Pulls messages published since `sinceMs` (or the relay's cache window) and merges with local cache. */
export async function pollCommunityAlerts(
  s: AlertRelaySettings,
  sinceMs: number | null
): Promise<{ alerts: CommunityAlert[]; liveOnline: boolean; message: string }> {
  if (s.enabled) {
    await flushPendingAlerts().catch(() => undefined);
  }
  const cached = await loadCachedCommunityAlerts();
  if (!s.enabled) {
    return { alerts: cached, liveOnline: false, message: 'Community relay off' };
  }
  const topic = topicForSettings(s);
  try {
    const sinceSec = sinceMs ? Math.max(0, Math.floor(sinceMs / 1000)) : Math.floor((Date.now() - 6 * 3600 * 1000) / 1000);
    const res = await fetch(`https://ntfy.sh/${topic}/json?poll=1&since=${sinceSec}`, {
      signal: AbortSignal.timeout(8000),
      headers: { Accept: 'application/x-ndjson' },
    });
    if (!res.ok) {
      return { alerts: cached, liveOnline: false, message: `Relay unreachable (HTTP ${res.status}) — showing cached reports` };
    }
    const text = await res.text();
    const byId = new Map(cached.map((a) => [a.id, a]));
    let fresh = 0;
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const envelope = JSON.parse(trimmed) as { event?: string; message?: string };
        if (envelope?.event === 'message' && envelope.message) {
          const rawObj = JSON.parse(envelope.message) as { vote?: string; targetId?: string };
          if (rawObj?.vote && rawObj.targetId) {
            const existing = byId.get(rawObj.targetId);
            if (existing) {
              if (rawObj.vote === 'CONFIRM') existing.confirmations = (existing.confirmations ?? 1) + 1;
              else if (rawObj.vote === 'CLEAR') existing.clearedVotes = (existing.clearedVotes ?? 0) + 1;
            }
            continue;
          }
          const alert = alertFromPayload(envelope.message, s.channel);
          if (alert && !byId.has(alert.id)) {
            byId.set(alert.id, alert);
            fresh++;
          }
        }
      } catch {
        // Ignore malformed relay lines — never trust unverified payloads blindly.
      }
    }
    const activeOnly = [...byId.values()].filter(
      (a) => (a.clearedVotes ?? 0) < 2 || (a.confirmations ?? 1) > (a.clearedVotes ?? 0) + 1
    );
    const clean = await persist(activeOnly);
    return {
      alerts: clean,
      liveOnline: true,
      message: fresh > 0 ? `${fresh} new community report${fresh === 1 ? '' : 's'} on ${topic}` : `Synced — ${clean.length} active on ${topic}`,
    };
  } catch {
    return { alerts: cached, liveOnline: false, message: 'Offline — showing cached community reports' };
  }
}

export async function clearCommunityAlerts(): Promise<CommunityAlert[]> {
  await saveOfflineRecord(CACHE_KEY, []);
  await saveOfflineRecord(OUTBOX_KEY, []);
  return [];
}
