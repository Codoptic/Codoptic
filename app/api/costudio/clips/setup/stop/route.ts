import { NextResponse } from 'next/server';
import { clipSetupStop } from '@/lib/costudio/clips/setup';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST: stops the step that is running. A later yes carries on. */
export async function POST() {
  const out = await clipSetupStop();
  return NextResponse.json(out.body, { status: out.status });
}
