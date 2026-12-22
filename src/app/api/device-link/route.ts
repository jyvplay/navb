import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const RECEIPT_FILE = '.runtime/device-link.json';
const TUNNEL_LOG = '.runtime/cloudflared.log';
const URL_REGEX = /^https:\/\/[a-z0-9-]+\.trycloudflare\.com\/wrist\?wearable=1&entry=complication$/;

interface DeviceLinkReceipt {
  url: string;
  origin: string;
  pid: number;
  createdAt: string;
  verifiedAt?: string;
  verified: boolean;
  reason?: string;
}

function crossOrigin(req: NextRequest) {
  const origin = req.headers.get('origin');
  if (!origin) return false;
  try {
    const host = new URL(origin).host;
    return host !== req.headers.get('host') && host !== req.headers.get('x-forwarded-host');
  } catch { return true; }
}

function findCloudflared(): string | null {
  const candidates = [process.env.CLOUDFLARED_BIN, '/tmp/cloudflared', 'cloudflared'].filter(Boolean) as string[];
  for (const bin of candidates) {
    try {
      execFileSync(bin, ['--version'], { stdio: 'ignore', timeout: 4000 });
      return bin;
    } catch { /* try next */ }
  }
  return null;
}

async function readVerifiedReceipt(): Promise<DeviceLinkReceipt | null> {
  try {
    const r = JSON.parse(await fs.readFile(RECEIPT_FILE, 'utf8')) as DeviceLinkReceipt;
    if (
      r.verified !== true ||
      !URL_REGEX.test(r.url) ||
      !Number.isInteger(r.pid) ||
      r.pid < 2 ||
      !Number.isFinite(Date.parse(r.verifiedAt ?? r.createdAt)) ||
      Date.now() - Date.parse(r.verifiedAt ?? r.createdAt) > 30 * 60 * 1000
    ) return null;
    process.kill(r.pid, 0);
    return r;
  } catch {
    return null;
  }
}

/** Reports an externally verified temporary link, never guesses a public URL from a private preview hostname. */
export async function GET() {
  const active = await readVerifiedReceipt();
  if (active) {
    return NextResponse.json({
      url: active.url,
      verifiedAt: active.verifiedAt ?? active.createdAt,
      temporary: true,
      note: 'Externally verified Cloudflare Quick Tunnel. Available only while this server and tunnel remain running.',
    }, { headers: { 'Cache-Control': 'no-store' } });
  }
  return NextResponse.json({
    url: null,
    temporary: true,
    cloudflaredAvailable: Boolean(findCloudflared()),
    note: 'No externally verified public link. Private preview URLs may be sandbox-gated on hardware. Start a public tunnel or use the portable hardware-test export.',
  }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: NextRequest) {
  // A public web request must not expose the host. Hardware tunnelling is an
  // explicit operator opt-in for local, single-owner hardware test deployments.
  if (process.env.WATCHNAV_ENABLE_HARDWARE_TUNNEL !== '1') return NextResponse.json({
    url: null, verified: false, error: 'Use this deployment’s HTTPS watch link. Temporary hardware tunnels require server-owner opt-in.'
  }, {status: 403, headers: {'Cache-Control': 'no-store'}});
  if (crossOrigin(req)) return NextResponse.json({ error: 'Cross-origin requests are not allowed.' }, { status: 403 });
  const existing = await readVerifiedReceipt();
  if (existing) {
    return NextResponse.json({
      url: existing.url,
      verifiedAt: existing.verifiedAt ?? existing.createdAt,
      temporary: true,
      verified: true,
    }, { headers: { 'Cache-Control': 'no-store' } });
  }
  const bin = findCloudflared();
  if (!bin) {
    return NextResponse.json({
      url: null,
      verified: false,
      error: 'cloudflared is not installed in this runtime. Download the portable hardware-test export instead.',
    }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }

  const port = Number(process.env.PORT || 3000);
  const localBase = `http://127.0.0.1:${Number.isInteger(port) && port > 0 ? port : 3000}`;
  await fs.mkdir('.runtime', { recursive: true });
  const fd = fsSync.openSync(path.resolve(TUNNEL_LOG), 'w');
  const child = spawn(/*turbopackIgnore: true*/ bin, ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--http-host-header', `localhost:${port}`, '--url', localBase], {
    detached: true,
    stdio: ['ignore', fd, fd],
  });
  child.unref();
  fsSync.closeSync(fd);

  let tunnelOrigin: string | undefined;
  for (let i = 0; i < 35; i++) {
    await new Promise(r => setTimeout(r, 1000));
    const logs = await fs.readFile(TUNNEL_LOG, 'utf8').catch(() => '');
    tunnelOrigin = logs.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/g)?.at(-1);
    if (tunnelOrigin) break;
    if (/provisioning failed|Tunnelstore request failed/.test(logs)) break;
  }

  if (!tunnelOrigin) {
    try { if (child.pid) process.kill(child.pid); } catch { /* ignore */ }
    return NextResponse.json({
      url: null,
      verified: false,
      error: 'Cloudflare Quick Tunnel did not provision an origin. Use the portable hardware-test export on your own machine.',
    }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }

  const wristUrl = `${tunnelOrigin}/wrist?wearable=1&entry=complication`;
  const receipt: DeviceLinkReceipt = {
    url: wristUrl,
    origin: tunnelOrigin,
    pid: child.pid ?? 0,
    createdAt: new Date().toISOString(),
    verified: false,
    reason: 'not checked',
  };

  for (let i = 0; i < 8; i++) {
    try {
      const h = await fetch(`${tunnelOrigin}/api/health`, { signal: AbortSignal.timeout(10_000) });
      const data = await h.json() as { ok?: boolean; service?: string };
      const wrist = await fetch(wristUrl, { signal: AbortSignal.timeout(10_000) });
      const html = await wrist.text();
      if (data.ok !== true || data.service !== 'watchnav-studio' || !wrist.ok || !html.includes('WatchNav') || /preview unavailable|only available on arena/i.test(html)) {
        throw new Error('Public origin returned a preview gate or unexpected response.');
      }
      receipt.verified = true;
      receipt.verifiedAt = new Date().toISOString();
      receipt.reason = 'Public health JSON and wrist HTML verified externally.';
      break;
    } catch (e) {
      receipt.reason = e instanceof Error ? e.message : String(e);
      await new Promise(r => setTimeout(r, 1500));
    }
  }

  await fs.writeFile(RECEIPT_FILE, JSON.stringify(receipt, null, 2));
  if (!receipt.verified) {
    try { if (child.pid) process.kill(child.pid); } catch { /* ignore */ }
    return NextResponse.json({
      url: null,
      verified: false,
      error: receipt.reason || 'External tunnel verification failed.',
    }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
  return NextResponse.json({
    url: receipt.url,
    verifiedAt: receipt.verifiedAt,
    temporary: true,
    verified: true,
  }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function DELETE(req: NextRequest) {
  if (crossOrigin(req)) return NextResponse.json({ error: 'Cross-origin requests are not allowed.' }, { status: 403 });
  try {
    const r = JSON.parse(await fs.readFile(RECEIPT_FILE, 'utf8')) as { pid?: number };
    if (Number.isInteger(r.pid) && (r.pid ?? 0) > 1) process.kill(r.pid!);
  } catch { /* ignore */ }
  await fs.rm(RECEIPT_FILE, { force: true }).catch(() => {});
  return NextResponse.json({ stopped: true }, { headers: { 'Cache-Control': 'no-store' } });
}
