import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { guardPath } from '@/lib/security/pathGuard';
import { toPublicError } from '@/lib/code-space/runtime/publicErrors';
import { importAgentSetup } from '@/lib/code-space/runtime/agentSetupImport';

export const runtime = 'nodejs';

const Body = z.object({
  rootPath: z.string().min(1).max(4096),
  includeHome: z.boolean().optional(),
  items: z
    .array(z.object({ id: z.string().regex(/^[a-f0-9]{24}$/), replace: z.boolean().optional() }))
    .min(1)
    .max(200),
});

/**
 * Imports only the items the person ticked. Each id is matched against a fresh scan on the server, so the browser
 * cannot name a file the scan did not find. Existing items are kept unless the person asked to replace them.
 */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  const guarded = guardPath(parsed.data.rootPath);
  if (!guarded.ok) return NextResponse.json({ error: 'Invalid repository path' }, { status: 400 });
  try {
    const result = await importAgentSetup({
      root: guarded.resolved,
      includeHome: parsed.data.includeHome === true,
      selections: parsed.data.items,
    });
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json({ error: toPublicError(error, 'Could not import the selected items.').message }, { status: 500 });
  }
}
