import { listAwayRuns } from '@/lib/code-space/runtime/sessionContinuation';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Runs started from a phone or by email, oldest first, so an open page can show what was said and follow them. */
export async function GET() {
  return Response.json({ runs: await listAwayRuns() });
}
