/** Serve public binary imports that arrived after Next's startup-time public-file scan. */
import { open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
const hashes = new Map<string, { stamp: string; sha: string }>();
export async function serveLocalMapAsset(rel: string, expectedSha: string | null, method = 'GET'): Promise<Response | null> {
  if (!/^(routing|tiger|scenes|city|packs|terrain|prisec)\/(?:[a-z0-9_-]+\/)*[a-z0-9_.-]+\.(bin|deflate|png|jpgs|wnz|prz2)$/i.test(rel)) return null;
  if (expectedSha && !/^[a-f0-9]{64}$/i.test(expectedSha)) return new Response('Invalid source digest', { status: 400 });
  const root = await realpath(path.join(process.cwd(), 'public'));
  let file: string;
  try { file = await realpath(path.join(root, rel)); } catch { return null; }
  if (!file.startsWith(root + path.sep)) return new Response('Invalid asset path', { status: 400 });
  const handle = await open(file, 'r'); let handedOff = false;
  try {
    const stat = await handle.stat(), limit = (rel.startsWith('routing/') ? 96 : 8) * 1048576;
    if (!stat.isFile() || stat.size < 1 || stat.size > limit) return new Response('Asset exceeds the serving budget', { status: 413 });
    const stamp = `${stat.ino}:${stat.size}:${stat.mtimeMs}`, prior = hashes.get(rel);
    let sha = prior?.stamp === stamp ? prior.sha : '';
    if (!sha) {
      const hash = createHash('sha256');
      for await (const b of handle.createReadStream({ start: 0, autoClose: false, highWaterMark: 256 * 1024 })) hash.update(b);
      sha = hash.digest('hex'); hashes.set(rel, { stamp, sha });
      if (hashes.size > 512) hashes.delete(hashes.keys().next().value!);
    }
    if (expectedSha && expectedSha.toLowerCase() !== sha) return new Response('Source snapshot changed; refresh the catalog', { status: 409, headers: { 'Cache-Control': 'no-store' } });
    const headers = { 'Content-Type': rel.endsWith('.png') ? 'image/png' : 'application/octet-stream', 'Content-Length': String(stat.size), 'X-WatchNav-SHA256': sha, 'X-WatchNav-Asset-Source': 'local-file-bytes', 'Cache-Control': expectedSha ? 'public, max-age=31536000, immutable' : 'no-cache' };
    if (method === 'HEAD') return new Response(null, { headers });
    // The same open descriptor is hashed and streamed, so an atomic importer rename cannot swap the body mid-request.
    const stream = handle.createReadStream({ start: 0, autoClose: true, highWaterMark: 256 * 1024 });
    handedOff = true;
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { headers });
  } finally { if (!handedOff) await handle.close().catch(() => {}); }
}
