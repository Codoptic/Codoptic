import { conversationNames, givenNames } from '@/lib/code-space/runtime/conversationList';
import { listActiveRuns } from '@/lib/code-space/runtime/runClients';
import { listRunRecords } from '@/lib/code-space/runtime/runIndex';

export const runtime = 'nodejs';

/**
 * The runs holding a run slot right now, with how many clients watch each. Lets a person (or a script) see what is
 * using the slots and stop one with POST /api/code-space/runs/{id}/cancel.
 */
export async function GET() {
  const active = listActiveRuns();
  const live = new Set(active.map((run) => run.runId));
  const [records, titles] = await Promise.all([listRunRecords((id) => live.has(id), 300), givenNames()]);
  const names = conversationNames(records, titles);
  const sessionOf = new Map(records.map((record) => [record.runId, record.sessionId]));
  return Response.json({
    runs: active.map((run) => {
      const sessionId = sessionOf.get(run.runId);
      return { ...run, name: (sessionId && names.get(sessionId)) || run.projectName };
    }),
  });
}
