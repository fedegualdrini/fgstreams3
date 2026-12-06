import { NextResponse } from 'next/server';
import { getLpfChannelSnapshot } from '@/lib/lpf';
import { jsonWithCache, withErrorResponse } from '@/lib/httpRoute';
import { LPF_CDN_MAX_AGE, LPF_CDN_STALE_WHILE_REVALIDATE } from '@/lib/constants';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const handleRequest = withErrorResponse('LPF channels', 'Unable to refresh LPF links.', async request => {
  // POST is the "refresh now" button. It has to reach the resolver, and its
  // answer belongs to the person who asked for it, so it stays uncached.
  const force = request.method === 'POST';
  const snapshot = await getLpfChannelSnapshot(force);
  if (force) return NextResponse.json(snapshot, { headers: { 'Cache-Control': 'no-store' } });

  // Every open tab polls this on the same interval and every one of them gets
  // the same snapshot, so without a CDN window the fan-out is one invocation
  // per viewer per minute — each of which may wait on the PC relay.
  return jsonWithCache(snapshot, LPF_CDN_MAX_AGE, LPF_CDN_STALE_WHILE_REVALIDATE);
});

export const GET = handleRequest;
export const POST = handleRequest;
