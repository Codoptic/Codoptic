import { NextResponse } from 'next/server';
import { promises as fs } from 'node:fs';
import { z } from 'zod';
import { readSnippet } from '@/lib/diagram-drift/snippet';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';

export const runtime = 'nodejs';

/** Three lines around a node's declaration, read on request. Nothing is saved. */
const Body = z.object({
  rootPath: z.string().min(1).max(4096),
  source: z.string().min(1).max(4096),
});

export async function POST(req: Request): Promise<Response> {
  const read = await readJsonBody(req, BODY_LIMITS.content);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });

  const guarded = guardPath(parsed.data.rootPath);
  if (!guarded.ok) return NextResponse.json({ error: guarded.reason ?? 'Invalid repository path' }, { status: 400 });
  try {
    const stat = await fs.stat(guarded.resolved);
    if (!stat.isDirectory()) return NextResponse.json({ error: 'The repository path is not a folder.' }, { status: 400 });
  } catch {
    return NextResponse.json({ error: 'The repository path does not exist.' }, { status: 400 });
  }
  const snippet = await readSnippet(guarded.resolved, parsed.data.source);
  if (!snippet) return NextResponse.json({ error: 'That line could not be read.' }, { status: 404 });
  return NextResponse.json(snippet);
}
