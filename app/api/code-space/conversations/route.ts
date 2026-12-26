import { z } from 'zod';
import { moveConversations, removeConversations, renameConversation } from '@/lib/code-space/runtime/conversationList';
import { publicErrorResponse } from '@/lib/code-space/runtime/publicErrors';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const Id = z.string().min(1).max(200);
const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('remove'), sessionIds: z.array(Id).max(1_000) }),
  z.object({ action: z.literal('rename'), sessionId: Id, title: z.string().trim().min(1).max(200) }),
  z.object({ action: z.literal('move'), from: z.string().startsWith('/').max(4_096), to: z.string().startsWith('/').max(4_096) }),
]);

/** Changes to the list of conversations. No file in a project is touched. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'That change to the list is not valid.' }, { status: 400 });
  const input = parsed.data;
  try {
    if (input.action === 'remove') await removeConversations(input.sessionIds);
    else if (input.action === 'rename') await renameConversation(input.sessionId, input.title);
    else await moveConversations(input.from, input.to);
    return Response.json({ ok: true });
  } catch (error) {
    return publicErrorResponse(error);
  }
}
