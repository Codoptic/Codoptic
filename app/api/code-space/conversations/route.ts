import { z } from 'zod';
import { stat } from 'node:fs/promises';
import { archiveConversations, moveConversations, nameConversation, pinConversation, placeConversation, removeConversations, renameConversation, unarchiveConversations } from '@/lib/code-space/runtime/conversationList';
import { publicErrorResponse } from '@/lib/code-space/runtime/publicErrors';
import { listActiveRuns } from '@/lib/code-space/runtime/runClients';
import { listRunRecords } from '@/lib/code-space/runtime/runIndex';
import { moveSessionThread } from '@/lib/code-space/runtime/sessionThreadStore';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';

export const runtime = 'nodejs';

const Id = z.string().min(1).max(200);
const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('remove'), sessionIds: z.array(Id).max(1_000) }),
  z.object({ action: z.literal('mark'), sessionId: Id, pinned: z.boolean().optional(), archived: z.boolean().optional() }),
  z.object({ action: z.literal('rename'), sessionId: Id, title: z.string().trim().min(1).max(200) }),
  // The short name made from the first message; a name the person gave comes before it.
  z.object({ action: z.literal('name'), sessionId: Id, title: z.string().trim().min(1).max(200) }),
  z.object({ action: z.literal('place'), sessionId: Id, root: z.string().startsWith('/').max(4_096) }),
  z.object({ action: z.literal('move'), from: z.string().startsWith('/').max(4_096), to: z.string().startsWith('/').max(4_096) }),
]);

const UNFINISHED: ReadonlySet<string> = new Set(['working', 'queued', 'blocked', 'waiting', 'asleep']);

/** Changes to the list of conversations. No file in a project is touched. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'That change to the list is not valid.' }, { status: 400 });
  const input = parsed.data;
  try {
    if (input.action === 'remove') await removeConversations(input.sessionIds);
    else if (input.action === 'mark') {
      if (input.pinned !== undefined) await pinConversation(input.sessionId, input.pinned);
      if (input.archived !== undefined) await (input.archived ? archiveConversations : unarchiveConversations)([input.sessionId]);
    } else if (input.action === 'rename') await renameConversation(input.sessionId, input.title);
    else if (input.action === 'name') await nameConversation(input.sessionId, input.title);
    else if (input.action === 'place') {
      const guarded = guardPath(input.root);
      if (!guarded.ok) return Response.json({ error: guarded.reason }, { status: 400 });
      if (!(await stat(guarded.resolved).catch(() => null))?.isDirectory()) return Response.json({ error: 'That project folder is not there any more.' }, { status: 404 });
      // A run that works, sleeps or waits for an answer goes on in the folder it began in.
      const live = new Set(listActiveRuns().map((run) => run.runId));
      const last = (await listRunRecords((id) => live.has(id), 2_000)).filter((run) => run.sessionId === input.sessionId).sort((a, b) => b.startedAt - a.startedAt)[0];
      if (last && UNFINISHED.has(last.state)) return Response.json({ error: 'Stop its run first.' }, { status: 409 });
      await moveSessionThread(input.sessionId, guarded.resolved);
      await placeConversation(input.sessionId, guarded.resolved);
    } else await moveConversations(input.from, input.to);
    return Response.json({ ok: true });
  } catch (error) {
    return publicErrorResponse(error);
  }
}
