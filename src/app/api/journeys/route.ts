import { randomBytes, randomUUID } from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/db';
import { savedJourneys } from '@/db/schema';
import { validateJourney } from '@/lib/journeys';
import { readBounded } from '@/lib/boundedFetch';

export const dynamic = 'force-dynamic';
const COOKIE = 'watchnav_workspace';

function crossOrigin(req: NextRequest) {
  const origin = req.headers.get('origin');
  if (!origin) return false;
  try {
    const host = new URL(origin).host;
    return host !== req.headers.get('host') && host !== req.headers.get('x-forwarded-host');
  } catch { return true; }
}
function identity(req: NextRequest) {
  const previous = req.cookies.get(COOKIE)?.value;
  return previous && /^[a-f0-9]{64}$/.test(previous) ? previous : randomBytes(32).toString('hex');
}
function reply(data: unknown, owner: string, status = 200) {
  const response = NextResponse.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
  response.cookies.set(COOKIE, owner, {
    httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production',
    maxAge: 60 * 60 * 24 * 365, path: '/',
  });
  return response;
}

export async function GET(req: NextRequest) {
  const owner = identity(req);
  try {
    const journeys = await db.select({
      id: savedJourneys.id, name: savedJourneys.name, origin: savedJourneys.origin,
      destination: savedJourneys.destination, profile: savedJourneys.profile, createdAt: savedJourneys.createdAt,
    }).from(savedJourneys).where(eq(savedJourneys.owner, owner)).orderBy(desc(savedJourneys.createdAt)).limit(50);
    return reply({ journeys }, owner);
  } catch { return reply({ error: 'The route library is temporarily unavailable. Please retry.' }, owner, 503); }
}

export async function POST(req: NextRequest) {
  const owner = identity(req);
  if (crossOrigin(req)) return reply({ error: 'Cross-origin saves are not allowed.' }, owner, 403);
  if (!req.headers.get('content-type')?.includes('application/json')) return reply({ error: 'Use JSON route details.' }, owner, 415);
  if (Number(req.headers.get('content-length') || 0) > 4096) return reply({ error: 'Route details are too large.' }, owner, 413);
  let input;
  try {
    const bytes = await readBounded(new Response(req.body, { headers: req.headers }), 4096);
    input = validateJourney(JSON.parse(new TextDecoder().decode(bytes)));
  } catch (error) {
    const tooLarge = error instanceof Error && error.message.includes('memory budget');
    return reply({ error: tooLarge ? 'Route details are too large.' : 'Provide valid route details.' }, owner, tooLarge ? 413 : 400);
  }
  if (!input) return reply({ error: 'Provide two distinct coordinates, a name, and an Auto or Trek profile.' }, owner, 400);
  try {
    const result = await db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${owner}))`);
      const existing = await tx.select({ id: savedJourneys.id }).from(savedJourneys).where(eq(savedJourneys.owner, owner)).limit(50);
      if (existing.length >= 50) return null;
      const [row] = await tx.insert(savedJourneys).values({ ...input, id: randomUUID(), owner }).returning();
      return row;
    });
    if (!result) return reply({ error: 'This workspace has 50 saved routes. Delete one before saving another.' }, owner, 409);
    return reply({ journey: {
      id: result.id, name: result.name, origin: result.origin, destination: result.destination,
      profile: result.profile, createdAt: result.createdAt,
    } }, owner, 201);
  } catch { return reply({ error: 'The route could not be saved. Please retry.' }, owner, 503); }
}

export async function DELETE(req: NextRequest) {
  const owner = identity(req), id = req.nextUrl.searchParams.get('id');
  if (!id || !/^[a-f0-9-]{36}$/.test(id)) return reply({ error: 'Invalid route ID.' }, owner, 400);
  if (crossOrigin(req)) return reply({ error: 'Cross-origin deletes are not allowed.' }, owner, 403);
  try {
    const rows = await db.delete(savedJourneys).where(and(eq(savedJourneys.id, id), eq(savedJourneys.owner, owner))).returning({ id: savedJourneys.id });
    return rows.length ? reply({ deleted: true }, owner) : reply({ error: 'This route was not found in your workspace.' }, owner, 404);
  } catch { return reply({ error: 'The route could not be deleted.' }, owner, 503); }
}
