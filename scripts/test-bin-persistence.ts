import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { saveMap, savedMaps, verifySavedFiles, type LibraryItem } from '../src/reference/engine/deviceLibrary';

class MemoryCache {
  private entries = new Map<string, Response>();
  private key(input: RequestInfo | URL): string {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, 'https://watchnav.test');
    return `${url.pathname}${url.search}`;
  }
  async match(input: RequestInfo | URL): Promise<Response | undefined> {
    return this.entries.get(this.key(input))?.clone();
  }
  async put(input: RequestInfo | URL, response: Response): Promise<void> {
    this.entries.set(this.key(input), response.clone());
  }
  async delete(input: RequestInfo | URL): Promise<boolean> { return this.entries.delete(this.key(input)); }
  async keys(): Promise<Request[]> {
    return [...this.entries.keys()].map((key) => new Request(new URL(key, 'https://watchnav.test')));
  }
}

class MemoryCacheStorage {
  private stores = new Map<string, MemoryCache>();
  async open(name: string): Promise<MemoryCache> {
    let cache = this.stores.get(name);
    if (!cache) { cache = new MemoryCache(); this.stores.set(name, cache); }
    return cache;
  }
  async keys(): Promise<string[]> { return [...this.stores.keys()]; }
  async delete(name: string): Promise<boolean> { return this.stores.delete(name); }
  async match(input: RequestInfo | URL): Promise<Response | undefined> {
    for (const cache of this.stores.values()) {
      const response = await cache.match(input);
      if (response) return response;
    }
    return undefined;
  }
}

async function main(): Promise<void> {
  const globals = globalThis as typeof globalThis & { caches?: CacheStorage; window?: Window };
  const oldCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const storage = new MemoryCacheStorage();
  Object.defineProperty(globalThis, 'caches', { value: storage as unknown as CacheStorage, configurable: true });
  Object.defineProperty(globalThis, 'navigator', {
    value: { serviceWorker: { controller: {} }, storage: { estimate: async () => ({ quota: 100_000_000, usage: 0 }) } },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'window', { value: { innerWidth: 205 }, configurable: true });

  try {
    const index = JSON.parse(await readFile('public/tiger/index.json', 'utf8')) as {
      counties: Array<{ fips: string; county: string; file?: string; bytes?: number; sha256?: string; installed?: boolean }>;
    };
    const county = index.counties.find((row) => row.fips === '11001' && row.installed && row.file && row.sha256);
    assert.ok(county?.file && county.sha256 && county.bytes, 'a real installed TIGER .bin fixture is required');
    const bytes = new Uint8Array(await readFile(`public${county.file}`));
    const sha = createHash('sha256').update(bytes).digest('hex');
    assert.equal(bytes.byteLength, county.bytes);
    assert.equal(sha, county.sha256, 'fixture file must match its published SHA-256');

    const item: LibraryItem = {
      id: `persistence-real-${county.fips}`,
      label: county.county,
      place: 'Census TIGER/Line · test fixture',
      kind: 'Counties',
      detail: 'Real checksum-verified TIGER chunk; not a synthetic payload.',
      parts: [{ url: county.file, bytes: bytes.byteLength, sha }],
    };
    const receipt = await saveMap(item, new AbortController().signal, () => {}, async () => new Response(bytes), false);
    assert.equal(receipt.bytes, bytes.byteLength);

    // Model the production service-worker activation policy: rotate shell caches,
    // preserve the separate explicit-map and receipt caches.
    await (await storage.open('advosm-watchnav-shell-old')).put('/shell-old', new Response('old'));
    await (await storage.open('advosm-watchnav-shell-current')).put('/shell-current', new Response('current'));
    const sw = await readFile('public/sw.js', 'utf8');
    assert.match(sw, /name\.startsWith\('advosm-watchnav-shell-'\)\s*&&\s*name\s*!==\s*SHELL/);
    for (const name of await storage.keys()) {
      if (name.startsWith('advosm-watchnav-shell-') && name !== 'advosm-watchnav-shell-current') await storage.delete(name);
    }

    const saved = await savedMaps();
    assert.equal(saved.length, 1);
    assert.equal(saved[0].id, item.id);
    const audit = await verifySavedFiles();
    assert.deepEqual(audit, { files: 1, bytes: bytes.byteLength, failed: [] });
    assert.ok((await storage.keys()).includes('watchnav-explicit-maps-v1'));
    assert.ok((await storage.keys()).includes('watchnav-library-receipts-v2'));
    console.log(`PASS real .bin persistence: ${county.county} · ${bytes.byteLength.toLocaleString()} B · SHA-256 readback and saved receipt survive modeled shell-cache rotation. Browser/device eviction is not covered by this harness.`);
  } finally {
    if (oldCaches) Object.defineProperty(globalThis, 'caches', oldCaches); else Reflect.deleteProperty(globals, 'caches');
    if (oldNavigator) Object.defineProperty(globalThis, 'navigator', oldNavigator); else Reflect.deleteProperty(globals, 'navigator');
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow); else Reflect.deleteProperty(globals, 'window');
  }
}

void main().catch((error) => { console.error(error); process.exitCode = 1; });
