import { listParkedToolCalls } from '@/lib/code-space/runtime/pendingToolApproval';
import { listActiveRuns } from '@/lib/code-space/runtime/runClients';
import { archivedIds, asListed, pinnedIds } from '@/lib/code-space/runtime/conversationList';
import { listRunRecords } from '@/lib/code-space/runtime/runIndex';
import { redactSecretText } from '@/lib/security/secrets';
import type { ConversationState } from '@/lib/code-space/client/conversationStates';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Conversations the desktop list receives, newest first. */
const SHOWN = 1_000;

/** Where each conversation on this Mac stands, by its latest run, whichever page, phone, schedule or run started it. */
export async function GET() {
  const live = new Set(listActiveRuns().map((run) => run.runId));
  const seen = new Set<string>();
  const conversations: ConversationState[] = [];
  const [archived, pinned] = await Promise.all([archivedIds(), pinnedIds()]);
  for (const run of await asListed(await listRunRecords((id) => live.has(id), Number.POSITIVE_INFINITY))) {
    if (run.comparisonId || seen.has(run.sessionId) || conversations.length >= SHOWN) continue;
    seen.add(run.sessionId);
    conversations.push({
      sessionId: run.sessionId, runId: run.runId, projectRoot: run.projectRoot, projectName: run.projectName, title: redactSecretText(run.title), request: redactSecretText(run.request ?? run.title), mode: run.mode,
      state: live.has(run.runId) && listParkedToolCalls(run.runId).length ? 'waiting' : run.state, startedAt: run.startedAt, updatedAt: run.updatedAt, needsLook: run.needsLook, startedBy: run.startedBy,
      pinned: pinned.has(run.sessionId), archived: archived.has(run.sessionId),
    });
  }
  return Response.json({ conversations });
}
