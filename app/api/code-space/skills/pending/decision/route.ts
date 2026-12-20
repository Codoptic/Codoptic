import { NextResponse } from 'next/server';
import { z } from 'zod';
import { publicErrorResponse } from '@/lib/code-space/runtime/publicErrors';
import { approvePendingSkill, rejectPendingSkill } from '@/lib/code-space/runtime/skillQuarantine';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';

export const runtime = 'nodejs';

const Body = z.object({ rootPath: z.string().min(1), name: z.string().min(1).max(64), decision: z.enum(['approve', 'reject']) });

/**
 * A person's decision on one pending skill. This route needs the approval secret (lib/security/approvalAuthority.ts, checked in the
 * proxy): the agent's shell holds the API token but not that secret, so the agent cannot approve the skill it wrote.
 */
export async function POST(req: Request): Promise<Response> {
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value);
  if (!body.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  const guarded = guardPath(body.data.rootPath);
  if (!guarded.ok) return NextResponse.json({ error: guarded.reason ?? 'Invalid repository path' }, { status: 400 });
  try {
    const result = body.data.decision === 'approve' ? await approvePendingSkill(guarded.resolved, body.data.name) : await rejectPendingSkill(guarded.resolved, body.data.name);
    return result.ok ? NextResponse.json(result) : NextResponse.json({ error: result.reason }, { status: 409 });
  } catch (error) {
    return publicErrorResponse(error, 'The skill could not be updated.');
  }
}
