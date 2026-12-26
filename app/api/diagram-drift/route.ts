import { NextResponse } from 'next/server';
import { promises as fs } from 'node:fs';
import { z } from 'zod';
import { publicErrorResponse } from '@/lib/code-space/runtime/publicErrors';
import { checkDrift } from '@/lib/diagram-drift/checkDrift';
import { isCommitId } from '@/lib/diagram-drift/git';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';

export const runtime = 'nodejs';

/**
 * Compares a saved diagram with the code it was drawn from (lib/diagram-drift). The API token is checked for every
 * /api route in the proxy. The root goes through the same path guard as every project route; each source path is
 * checked inside the root when it is read, and git runs with argument arrays and a timeout.
 */
const Body = z.object({
  rootPath: z.string().min(1).max(4096),
  dsl: z.string().max(200_000),
  commit: z.string().nullable().optional(),
  lines: z.record(z.string().max(1_000), z.string().max(64)).nullable().optional(),
});

export async function POST(req: Request): Promise<Response> {
  const read = await readJsonBody(req, BODY_LIMITS.content);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  const { rootPath, dsl, commit, lines } = parsed.data;

  const guarded = guardPath(rootPath);
  if (!guarded.ok) return NextResponse.json({ error: guarded.reason ?? 'Invalid repository path' }, { status: 400 });
  if (commit != null && commit !== '' && !isCommitId(commit)) {
    return NextResponse.json({ error: 'The recorded commit is not a commit id.' }, { status: 400 });
  }
  try {
    const stat = await fs.stat(guarded.resolved);
    if (!stat.isDirectory()) return NextResponse.json({ error: 'The repository path is not a folder.' }, { status: 400 });
  } catch {
    return NextResponse.json({ error: 'The repository path does not exist.' }, { status: 400 });
  }
  try {
    const report = await checkDrift({ root: guarded.resolved, dsl, commit: commit || null, lines });
    return NextResponse.json(report);
  } catch (error) {
    return publicErrorResponse(error, 'The drift check could not run.');
  }
}
