import { NextResponse } from 'next/server';
import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';
import { readPlanVersions } from '@/lib/code-space/runtime/planVersions';

export const runtime = 'nodejs';

const Body = z.object({ projectRoot: z.string().min(1).max(1_000) });

/**
 * The plan versions of one conversation, oldest first, so the page can list earlier versions and say which one is current.
 * Reads the project's plan-thread folder only; no plan file is opened or changed.
 */
export async function POST(req: Request, { params: paramsPromise }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await paramsPromise;
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  const guarded = guardPath(parsed.data.projectRoot);
  if (!guarded.ok) return NextResponse.json({ error: guarded.reason }, { status: 400 });
  const versions = await readPlanVersions(guarded.resolved, sessionId);
  return NextResponse.json({ versions, latest: versions.at(-1)?.filePath ?? null });
}
