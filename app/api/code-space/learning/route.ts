import { NextResponse } from 'next/server';
import { readLearningStore } from '@/lib/code-space/runtime/learning/learningStore';
import { publicErrorResponse } from '@/lib/code-space/runtime/publicErrors';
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
