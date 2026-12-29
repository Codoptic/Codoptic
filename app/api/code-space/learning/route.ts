import { NextResponse } from 'next/server';
import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { addProposal, readLearningStore } from '@/lib/code-space/runtime/learning/learningStore';
import { publicErrorResponse } from '@/lib/code-space/runtime/publicErrors';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';

export const runtime = 'nodejs';

/** What finished runs proposed for this project, waiting for a decision, and the lessons approved so far. Rejected fingerprints are not sent. */
export async function GET(req: Request): Promise<Response> {
  const guarded = guardPath(new URL(req.url).searchParams.get('rootPath') ?? '');
  if (!guarded.ok) return NextResponse.json({ error: guarded.reason ?? 'Invalid repository path' }, { status: 400 });
  try {
    const store = await readLearningStore(guarded.resolved);
    return NextResponse.json({ proposals: store.proposals, lessons: store.lessons });
  } catch (error) {
    return publicErrorResponse(error, 'The learning proposals could not be read.');
  }
}

const KeepReason = z.object({
  rootPath: z.string().min(1),
  runId: z.string().trim().max(200).optional(),
  reason: z.string().trim().min(1).max(500),
});

/**
 * Offers a bad reply's reason as a lesson for the project. It is held as a proposal in Learning: nothing is kept until the
 * person approves it there.
 */
export async function POST(req: Request): Promise<Response> {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = KeepReason.safeParse(read.value);
  if (!parsed.success) return NextResponse.json({ error: 'Give the reason to keep.' }, { status: 400 });
  const guarded = guardPath(parsed.data.rootPath);
  if (!guarded.ok) return NextResponse.json({ error: guarded.reason ?? 'Invalid repository path' }, { status: 400 });
  try {
    const held = await addProposal(guarded.resolved, { runId: parsed.data.runId || 'reply', files: [], lessons: [parsed.data.reason] });
    return NextResponse.json({ ok: true, held: Boolean(held) });
  } catch (error) {
    return publicErrorResponse(error, 'The reason could not be sent to Learning.');
  }
}
