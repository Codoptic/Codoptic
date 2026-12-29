import { NextResponse } from 'next/server';
import { needsYou } from '@/lib/needsYou/collect';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Everything waiting for the person, in three groups. Read only. */
export async function GET() {
  return NextResponse.json(await needsYou());
}
