import { existsSync } from 'node:fs';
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
  const there = new Map<string, boolean>();
  const isThere = (root: string) => there.get(root) ?? (there.set(root, existsSync(root)), there.get(root)!);
  const [archived, pinned] = await Promise.all([archivedIds(), pinnedIds()]);
  for (const run of await asListed(await listRunRecords((id) => live.has(id), Number.POSITIVE_INFINITY))) {
    if (run.comparisonId || seen.has(run.sessionId) || conversations.length >= SHOWN) continue;
    seen.add(run.sessionId);
    // A run in its own copy belongs to the project the copy was made from. The copy goes when it is merged, and the conversation then opened on a folder that was not there.
    const projectRoot = run.homeRoot ?? run.projectRoot;
    conversations.push({
      sessionId: run.sessionId, runId: run.runId, projectRoot, ...(isThere(projectRoot) ? {} : { folderGone: true }), projectName: run.projectName, title: redactSecretText(run.title), request: redactSecretText(run.request ?? run.title), mode: run.mode,
      state: live.has(run.runId) && listParkedToolCalls(run.runId).length ? 'waiting' : run.state, startedAt: run.startedAt, updatedAt: run.updatedAt, needsLook: run.needsLook, agent: run.agent, startedBy: run.startedBy,
      pinned: pinned.has(run.sessionId), archived: archived.has(run.sessionId),
    });
  }
  return Response.json({ conversations });
}
