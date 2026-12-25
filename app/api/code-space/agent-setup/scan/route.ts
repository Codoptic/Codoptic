import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { guardPath } from '@/lib/security/pathGuard';
import { toPublicError } from '@/lib/code-space/runtime/publicErrors';
import { publicCandidates, scanAgentSetup } from '@/lib/code-space/runtime/agentSetupImport';

export const runtime = 'nodejs';

const Body = z.object({ rootPath: z.string().min(1).max(4096), includeHome: z.boolean().optional() });

/**
 * Lists the skills, agents, commands and MCP servers other tools set up for this project. Names, paths and short
 * descriptions only: no file content, and for MCP servers only the names of values the person must set.
 */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  const guarded = guardPath(parsed.data.rootPath);
  if (!guarded.ok) return NextResponse.json({ error: 'Invalid repository path' }, { status: 400 });
  try {
    const result = await scanAgentSetup({ root: guarded.resolved, includeHome: parsed.data.includeHome === true });
    return NextResponse.json({ candidates: publicCandidates(result.items), findings: result.findings });
  } catch (error) {
    return NextResponse.json({ error: toPublicError(error, 'Could not look for other agents\u2019 setup.').message }, { status: 500 });
  }
}
