import { NextResponse } from 'next/server';
import { localRunner, stopLocalSetup } from '@/lib/media/localSetup';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Stops the set up step that is running, and the picture program if it is running. Finished steps are kept. */
export async function POST() {
  await stopLocalSetup();
  await localRunner().stop();
  return NextResponse.json({ stopped: true });
}
