import type { Neighborhood } from './neighborhoodBuildings';
export const MAP_CACHE='watchnav-explicit-maps-v1',RECEIPTS='watchnav-library-receipts-v2';
export type MapPart = { url: string; bytes?: number; sha?: string };
export type LibraryItem = { id: string; label: string; place: string; kind: 'Routing' | 'Local corridors' | 'Main streets' | 'Counties' | 'State index' | 'State routes' | 'Structures' | 'Places' | 'Addresses' | 'Watch cells'; detail: string; parts: MapPart[]; city?: Neighborhood; importOnly?: boolean };
export type ReceiptPart = { url: string; sha: string; bytes: number; source?: string; fetchedAt?: string; limited?: boolean; featureCount?: number };
export type Receipt = { id: string; label: string; savedAt: string; bytes: number; parts: ReceiptPart[]; kind?: LibraryItem['kind']; place?: string; detail?: string; storagePersisted?: boolean; auditedAt?: string; invalidParts?: string[] };
const receiptKey = (id: string) => '/__watchnav/saved/' + encodeURIComponent(id);

export function areaItem(a: Neighborhood): LibraryItem {
  const parts: MapPart[] = [
    { url: `/routing/${a.file}?sha256=${a.sha256}`, bytes: a.bytes, sha: a.sha256 },
    { url: `/scenes/${a.sceneFile}?sha256=${a.sceneSha256}`, bytes: a.sceneBytes, sha: a.sceneSha256 },
  ];
  if (a.addrFile) parts.push({ url: `/routing/${a.addrFile}?sha256=${a.addrSha256}`, bytes: a.addrBytes, sha: a.addrSha256 });
  return { id: a.id, label: a.city, place: a.state, kind: 'Routing', detail: `${a.ways.toLocaleString()} road ways · ${a.buildings.toLocaleString()} buildings`, parts, city: a };
}

/** A single 0.01° source cell, not a whole city and not a routing graph. */
export function structureCellItem(lat: number, lon: number): LibraryItem {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat >= 90 || lon < -180 || lon >= 180) throw new Error('Enter latitude from -90 to <90 and longitude from -180 to <180.');
  const x = Math.floor((lon + 180) / .01), y = Math.floor((lat + 90) / .01);
  const id = `structures:${x},${y}`;
  return {
    id, label: `3D ${lat.toFixed(4)}, ${lon.toFixed(4)}`, place: 'One 0.01° building cell', kind: 'Structures',
    detail: `Bounds W/S/E/N ${(x * .01 - 180).toFixed(2)}, ${(y * .01 - 90).toFixed(2)}, ${(x * .01 - 180 + .01).toFixed(2)}, ${(y * .01 - 90 + .01).toFixed(2)}. Mapped footprints only; missing heights are estimated. Not a road map.`,
    parts: [{ url: `/api/footprints?grid=10&cell=${x},${y}` }],
  };
}

export async function savedMaps(): Promise<Receipt[]> {
  if (typeof caches === 'undefined') return [];
  const docs = await caches.open(RECEIPTS), maps = await caches.open(MAP_CACHE), out: Receipt[] = [];
  for (const key of await docs.keys()) {
    try {
      const item = await (await docs.match(key))!.json() as Receipt;
      let complete = !(item.invalidParts?.length);
      for (const part of item.parts) {
        const r = await maps.match(part.url);
        if (!r || r.headers.get('X-WatchNav-SHA256') !== part.sha) { complete = false; break; }
      }
      if (complete) out.push(item);
    } catch { /* incomplete receipt is never shown as saved */ }
  }
  return out;
}

export async function saveMap(item: LibraryItem, signal: AbortSignal, progress: (message: string) => void, read?: (part: MapPart) => Promise<Response>, notify = true) {
  if (!item.parts.length) throw Error('This entry describes a missing source; it cannot be saved.');
  if (!globalThis.caches || !crypto.subtle || !navigator.serviceWorker?.controller) throw Error('Offline shell is not ready. Keep this secure page open and retry.');
  const max = window.innerWidth <= 540 ? 8 * 1048576 : 24 * 1048576;
  const cache = await caches.open(MAP_CACHE), docs = await caches.open(RECEIPTS), parts: ReceiptPart[] = [], added: string[] = [];
  const estimate = await navigator.storage?.estimate?.();
  if (estimate?.quota) {
    let extra = 0;
    for (const p of item.parts) {
      const hit = await cache.match(p.url);
      if (!hit || (p.sha && hit.headers.get('X-WatchNav-SHA256') !== p.sha)) extra += p.bytes ?? 0;
    }
    if (estimate.quota - (estimate.usage || 0) < extra * 1.15) throw Error('Insufficient device storage.');
  }
  try {
    for (const [i, p] of item.parts.entries()) {
      signal.throwIfAborted(); progress(`Verifying file ${i + 1} of ${item.parts.length}…`);
      let existing = await cache.match(p.url);
      if (existing && p.sha && existing.headers.get('X-WatchNav-SHA256') === p.sha) {
        // A matching header is not proof that the stored body survived intact.
        const body = await existing.arrayBuffer();
        if ((!p.bytes || p.bytes === body.byteLength) && await digestBytes(body) === p.sha) {
          parts.push({ url: p.url, sha: p.sha, bytes: body.byteLength });
          continue;
        }
        await cache.delete(p.url);
        existing = undefined;
      }
      const r = read ? await read(p) : await fetch(p.url, { signal, cache: 'no-store' });
      if (!r.ok || !r.body) throw Error(r.status === 413 ? 'County exceeds the device stream budget. Select a neighborhood instead.' : `Source unavailable (${r.status}). Nothing marked saved.`);
      const want = p.sha || r.headers.get('X-WatchNav-SHA256');
      if (!want || !/^[\da-f]{64}$/i.test(want)) throw Error('Missing source digest.');
      const n = p.bytes || Number(r.headers.get('content-length')) || 0;
      if (n > max) { await r.body.cancel(); throw Error('Map exceeds device budget.'); }
      const reader = r.body.getReader(), chunks: Uint8Array[] = [];
      let size = 0;
      // Allocate once for known-size parts rather than retaining each network chunk and a second full copy.
      const sized = Number.isSafeInteger(n) && n > 0 ? new Uint8Array(n) : null;
      try {
        while (true) {
          signal.throwIfAborted();
          const { value, done } = await reader.read();
          if (done) break;
          const used = size + value.length;
          if (used > max || (sized && used > sized.length)) throw Error('Map exceeds expected size or device budget.');
          if (sized) sized.set(value, size); else chunks.push(value);
          size = used;
        }
      } catch (err) { await reader.cancel().catch(() => {}); throw err; }
      finally { reader.releaseLock(); }
      if (!size || (p.bytes && p.bytes !== size)) throw Error('Incomplete download.');
      const buf = sized ? sized.subarray(0, size) : new Uint8Array(size);
      if (!sized) for (let o = 0, i = 0; i < chunks.length; i++) { buf.set(chunks[i], o); o += chunks[i].length; }
      chunks.length = 0;
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)), x => x.toString(16).padStart(2, '0')).join('');
      if (hash !== want) throw Error('Checksum mismatch.');
      signal.throwIfAborted();
      const h = new Headers({ 'Content-Type': 'application/octet-stream', 'Content-Length': String(size), 'X-WatchNav-SHA256': hash });
      if (!p.sha) h.set('X-WatchNav-Stream-Live', '1');
      for (const key of ['X-Source', 'X-Fetched-At', 'X-Feature-Count', 'X-Result-Limited']) { const value = r.headers.get(key); if (value) h.set(key, value); }
      await cache.put(p.url, new Response(buf, { headers: h }));
      if (!existing) added.push(p.url);
      const back = await cache.match(p.url);
      if (!back || back.headers.get('X-WatchNav-SHA256') !== hash || await digestBytes(await back.arrayBuffer()) !== hash) throw Error('Cache write did not persist.');
      const count = r.headers.get('X-Feature-Count');
      parts.push({ url: p.url, bytes: size, sha: hash, source: r.headers.get('X-Source') || undefined, fetchedAt: r.headers.get('X-Fetched-At') || undefined,
        limited: r.headers.get('X-Result-Limited') === 'true', featureCount: count === null ? undefined : Number(count) });
    }
    signal.throwIfAborted();
    // Best effort only: watchOS/browser support and retention policy vary. This is not an eviction guarantee.
    let storagePersisted = false;
    try { storagePersisted = await navigator.storage?.persist?.() ?? false; } catch { /* saving still works without a grant */ }
    const receipt: Receipt = { id: item.id, label: item.label, savedAt: new Date().toISOString(), bytes: parts.reduce((n, p) => n + p.bytes, 0), parts, kind: item.kind, place: item.place, detail: item.detail, storagePersisted };
    await docs.put(receiptKey(item.id), Response.json(receipt));
    if (notify) dispatchEvent(new Event('watchnav-library-change'));
    return receipt;
  } catch (e) { await Promise.all(added.map(u => cache.delete(u))); throw e; }
}

export async function removeMap(id: string) {
  const docs = await caches.open(RECEIPTS), r = await docs.match(receiptKey(id)); if (!r) return;
  const item = await r.json() as Receipt, c = await caches.open(MAP_CACHE);
  await docs.delete(receiptKey(id));
  // Keep a part referenced by another receipt; deleting one area must not silently break another.
  const stillUsed = new Set<string>();
  for (const key of await docs.keys()) {
    try { const other = await (await docs.match(key))!.json() as Receipt; for (const part of other.parts) stillUsed.add(part.url); } catch { /* corrupt receipt */ }
  }
  for (const p of item.parts) if (!stillUsed.has(p.url)) await c.delete(p.url);
  dispatchEvent(new Event('watchnav-library-change'));
}
export function formatBytes(n: number) { return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`; }
async function digestBytes(bytes: ArrayBuffer): Promise<string> { return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2, '0')).join(''); }
/** Explicit on-device readback audit. Does not fetch or silently repair missing files. */
/** Groups can reference independently saved files. Physical bytes are counted once per cache key. */
export function uniqueSavedBytes(receipts: Receipt[]): number {
  return [...new Map(receipts.flatMap(r => r.parts.map(p => [p.url, p.bytes] as const))).values()].reduce((a, b) => a + b, 0);
}

export async function verifySavedFiles(progress?: (message: string) => void) {
  const docs = await caches.open(RECEIPTS), maps = await caches.open(MAP_CACHE);
  let files = 0, bytes = 0;
  const failed = new Set<string>(), seen = new Map<string, { sha: string; valid: boolean }>();
  for (const key of await docs.keys()) {
    const response = await docs.match(key); if (!response) continue;
    let receipt: Receipt;
    try { receipt = await response.json() as Receipt; if (!Array.isArray(receipt.parts)) throw Error('Invalid receipt'); }
    catch { failed.add(key.url); continue; }
    const invalidParts: string[] = [];
    for (const part of receipt.parts) {
      const prior = seen.get(part.url);
      if (prior) {
        if (prior.sha !== part.sha || !prior.valid) { invalidParts.push(part.url); failed.add(part.url); }
        continue;
      }
      progress?.(`Checking ${receipt.label} · ${files + failed.size + 1} files…`);
      let valid = false, length = 0;
      try {
        const stored = await maps.match(part.url);
        if (stored) { const data = await stored.arrayBuffer(); length = data.byteLength; valid = length === part.bytes && await digestBytes(data) === part.sha; }
      } catch { /* unreadable cached bytes are not a verified offline map */ }
      seen.set(part.url, { sha: part.sha, valid });
      if (valid) { files++; bytes += length; }
      else { invalidParts.push(part.url); failed.add(part.url); }
    }
    // Preserve the receipt and user's bytes; record the failed audit rather than silently deleting or repairing them.
    await docs.put(key, Response.json({ ...receipt, auditedAt: new Date().toISOString(), invalidParts }));
  }
  return { files, bytes, failed: [...failed] };
}
