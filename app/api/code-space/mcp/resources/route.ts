import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { guardPath } from '@/lib/security/pathGuard';
import { toPublicError } from '@/lib/code-space/runtime/publicErrors';
import { serverResourcesForProject } from '@/lib/code-space/runtime/mcp/serverPrompts';

export const runtime = 'nodejs';

const Body = z.object({ rootPath: z.string().min(1) });

/**
 * The resources the `@` picker offers for a project: names and addresses of approved tool servers' resources. Nothing is read from a
 * server and no server is started here.
 */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  const guarded = guardPath(parsed.data.rootPath);
  if (!guarded.ok) return NextResponse.json({ error: guarded.reason ?? 'Invalid repository path' }, { status: 400 });
  try {
    return NextResponse.json({ resources: await serverResourcesForProject(guarded.resolved) });
  } catch (error) {
    return NextResponse.json({ error: toPublicError(error, 'Could not list the resources.').message }, { status: 500 });
  }
}
