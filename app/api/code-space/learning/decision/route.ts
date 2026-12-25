import { NextResponse } from 'next/server';
import { z } from 'zod';
import { decideProposalItem } from '@/lib/code-space/runtime/learning/learningDecisions';
import { deleteLesson, updateLesson } from '@/lib/code-space/runtime/learning/learningStore';
import { publicErrorResponse } from '@/lib/code-space/runtime/publicErrors';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';

export const runtime = 'nodejs';

const Id = z.string().min(1).max(80);
const Text = z.string().max(8_000);
const Body = z.discriminatedUnion('op', [
  z.object({ op: z.literal('decide'), rootPath: z.string().min(1), proposalId: Id, itemId: Id, decision: z.enum(['approve', 'reject']), text: Text.optional() }),
  z.object({ op: z.literal('updateLesson'), rootPath: z.string().min(1), lessonId: Id, text: Text.min(1) }),
  z.object({ op: z.literal('deleteLesson'), rootPath: z.string().min(1), lessonId: Id }),
]);

/**
 * A person's decision on a learning proposal, or an edit or delete of an approved lesson. Like the skill decision route it
 * needs the approval cookie (lib/security/approvalAuthority.ts, checked in the proxy), so the agent's shell cannot approve
 * its own lesson. Errors name what is wrong and never a file path.
 */
export async function POST(req: Request): Promise<Response> {
  const read = await readJsonBody(req, BODY_LIMITS.learning);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value);
  if (!body.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  const guarded = guardPath(body.data.rootPath);
  if (!guarded.ok) return NextResponse.json({ error: guarded.reason ?? 'Invalid repository path' }, { status: 400 });
  try {
    const data = body.data;
    const result =
      data.op === 'decide'
        ? await decideProposalItem(guarded.resolved, data.proposalId, data.itemId, data.decision === 'approve' ? { action: 'approve', text: data.text } : { action: 'reject' })
        : data.op === 'updateLesson'
          ? await updateLesson(guarded.resolved, data.lessonId, data.text)
          : await deleteLesson(guarded.resolved, data.lessonId);
    return result.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: result.reason }, { status: 409 });
  } catch (error) {
    return publicErrorResponse(error, 'The lesson could not be updated.');
  }
}
