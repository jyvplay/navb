import { serveLocalMapAsset } from '@/lib/localMapAsset';
import {neighborhoodPart} from '@/lib/neighborhoods';
import { NextRequest } from "next/server";
import { StreamBudgetError,streamCitySectorDeflate, streamTerrainTile, streamTigerCountyTgr2 } from "@/lib/streamMapAsset";

export const dynamic = "force-dynamic";

const ALLOWED_PREFIX = /^(routing|tiger|scenes|city|packs|terrain|prisec)\//;
const SAFE_NAME = /^[a-z0-9._-]+$/i;

function joinUrl(base: string, rel: string): string {
  return `${base.replace(/\/+$/, "")}/${rel.replace(/^\/+/, "")}`;
}

async function serve(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const rel = path.join("/");
  if (!ALLOWED_PREFIX.test(rel) || path.some((p) => !SAFE_NAME.test(p) || p === "..")) {
    return new Response("Invalid asset path", { status: 400 });
  }

  const local = await serveLocalMapAsset(rel, req.nextUrl.searchParams.get('sha256'), req.method);
  if (local) return local;

  if (path.length===2 && ['scenes','routing'].includes(path[0])) {
    const bytes=await neighborhoodPart(path[1]);
    if(bytes){const {createHash}=await import('node:crypto');const digest=createHash('sha256').update(bytes).digest('hex');
      const want=req.nextUrl.searchParams.get('sha256');if(want&&want!==digest)return new Response('Snapshot digest changed',{status:409});
      return new Response(new Uint8Array(bytes),{headers:{'Content-Type':'application/octet-stream','Content-Length':String(bytes.length),'X-WatchNav-SHA256':digest,'X-WatchNav-Asset-Source':'neighborhood-snapshot','Cache-Control':want?'public,max-age=31536000,immutable':'no-cache'}});}
  }
  // 1. If a dedicated static CDN / object-store mirror is configured, stream directly through without touching server disk.
  const upstreamBase = process.env.MAP_ASSET_UPSTREAM_BASE;
  if (upstreamBase) {
    const upstreamUrl = joinUrl(upstreamBase, rel);
    const headers: Record<string, string> = { "User-Agent": "AdvOSM-WatchNav/26 (streaming-proxy)" };
    const range = req.headers.get("range");
    if (range) headers.Range = range;
    const sha = req.nextUrl.searchParams.get("sha256");
    const url = sha ? `${upstreamUrl}?sha256=${encodeURIComponent(sha)}` : upstreamUrl;
    try {
      const res = await fetch(url, { headers, cache: "no-store", signal: AbortSignal.timeout(120_000) });
      if (res.ok || res.status === 206) {
        const outHeaders = new Headers();
        outHeaders.set("Content-Type", res.headers.get("content-type") || "application/octet-stream");
        for (const h of ["content-length", "content-range", "accept-ranges"]) {
          const v = res.headers.get(h);
          if (v) outHeaders.set(h, v);
        }
        outHeaders.set(
          "Cache-Control",
          sha && /^[a-f0-9]{64}$/i.test(sha) ? "public, max-age=31536000, immutable" : "public, max-age=300",
        );
        outHeaders.set("X-WatchNav-Asset-Source", "upstream-stream");
        return new Response(res.body, { status: res.status, headers: outHeaders });
      }
    } catch {
      // Fall through to live in-memory streamers below
    }
  }

  // 2. Serve prebuilt local TIGER county file if present on disk (even when requested via .live.tgr.bin from a cached catalog),
  //    falling back to the live Census streamer when not yet built on disk.
  const tigerMatch = /^tiger\/(\d{5})\.(?:live|[a-f0-9]{12})\.tgr\.(?:bin|deflate)$/i.exec(rel);
  if (tigerMatch) {
    // Resolve a live/legacy alias through the current catalog, never the first matching directory entry.
    try {
      const { readPublicJson } = await import('@/db/bootstrap');
      const catalog = await readPublicJson<{counties:Array<{fips:string;file?:string;installed?:boolean}>}>('tiger/index.json');
      const entry = catalog?.counties.find(c => c.fips === tigerMatch[1] && c.installed && c.file);
      if (entry?.file) {
        const stored = await serveLocalMapAsset(entry.file.replace(/^\//, ''), req.nextUrl.searchParams.get('sha256'), req.method);
        if (stored) return stored;
      }
    } catch { /* A bounded live source compiler remains available below. */ }

    const streamed = await streamTigerCountyTgr2(tigerMatch[1]);
    if (streamed) {
      return new Response(Buffer.from(streamed.bytes), {
        status: 200,
        headers: {
          "Content-Type": streamed.contentType,
          "Content-Length": String(streamed.bytes.byteLength),
          "Cache-Control": "public, max-age=86400",
          "X-WatchNav-Asset-Source": streamed.source,
          "X-WatchNav-SHA256": streamed.sha256,
          "X-WatchNav-Stream-Live": "1",
        },
      });
    }
  }

  const cityMatch = /^city\/(city_[a-z0-9_]+)\.live\.deflate$/i.exec(rel);
  if (cityMatch) {
    const streamed = await streamCitySectorDeflate(cityMatch[1]);
    if (streamed) {
      return new Response(Buffer.from(streamed.bytes), {
        status: 200,
        headers: {
          "Content-Type": streamed.contentType,
          "Content-Length": String(streamed.bytes.byteLength),
          "Cache-Control": "public, max-age=86400",
          "X-WatchNav-Asset-Source": streamed.source,
          "X-WatchNav-SHA256": streamed.sha256,
          "X-WatchNav-Stream-Live": "1",
        },
      });
    }
  }

  const terrainMatch = /^terrain\/(\d+)\/(\d+)\/(\d+)\.png$/i.exec(rel);
  if (terrainMatch) {
    const streamed = await streamTerrainTile(Number(terrainMatch[1]), Number(terrainMatch[2]), Number(terrainMatch[3]));
    if (streamed) {
      return new Response(Buffer.from(streamed.bytes), {
        status: 200,
        headers: {
          "Content-Type": streamed.contentType,
          "Content-Length": String(streamed.bytes.byteLength),
          "Cache-Control": "public, max-age=31536000, immutable",
          "X-WatchNav-Asset-Source": streamed.source,
          "X-WatchNav-SHA256": streamed.sha256,
          "X-WatchNav-Stream-Live": "1",
        },
      });
    }
  }

  return new Response(
    "Map asset is not installed here and no supported source is available. Refresh the measured catalog or configure an authorized MAP_ASSET_UPSTREAM_BASE mirror.",
    { status: 404, headers: { "Cache-Control": "no-store", "X-WatchNav-Asset-Source": "unavailable" } },
  );
}

export async function GET(req:NextRequest,ctx:{params:Promise<{path:string[]}>}){try{return await serve(req,ctx);}catch(err){if(err instanceof StreamBudgetError)return new Response(err.message,{status:err.status,headers:{'Cache-Control':'no-store','Retry-After':'10'}});return new Response('Map source temporarily unavailable',{status:503,headers:{'Cache-Control':'no-store'}});}}
