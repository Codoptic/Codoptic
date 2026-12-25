import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { NextResponse } from 'next/server';
import { latestRewind, restoreRewindFiles } from '@/lib/code-space/runtime/rewindStore';
import { guardPath } from '@/lib/security/pathGuard';
import { z } from 'zod';
import { requestProblem } from '@/lib/security/requestProblem';

export const runtime = 'nodejs';

const Body = z.object({ projectRoot: z.string() });

export async function POST(req: Request, { params: paramsPromise }: { params: Promise<{ runId: string }> }) {
  const params = await paramsPromise;
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return NextResponse.json({ error: requestProblem(parsed.error) }, { status: 400 });
  const guarded = guardPath(parsed.data.projectRoot);
  if (!guarded.ok) return NextResponse.json({ error: guarded.reason }, { status: 400 });
  const snapshot = latestRewind(params.runId);
  if (!snapshot) return NextResponse.json({ error: 'No rewind snapshot for this run.' }, { status: 404 });
  const restored = await restoreRewindFiles(guarded.resolved, snapshot);
  return NextResponse.json({ snapshotId: snapshot.id, restored });
}
