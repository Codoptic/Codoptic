import { listActiveRuns } from '@/lib/code-space/runtime/runClients';

export const runtime = 'nodejs';

/**
 * The runs holding a run slot right now, with how many clients watch each. Lets a person (or a script) see what is
 * using the slots and stop one with POST /api/code-space/runs/{id}/cancel.
 */
export async function GET() {
  return Response.json({ runs: listActiveRuns() });
}
