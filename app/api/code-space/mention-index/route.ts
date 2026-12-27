import { toPublicError } from '@/lib/code-space/runtime/publicErrors';
import { promises as fs } from 'node:fs';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { projectFileList } from '@/lib/code-space/mentions/projectIndex';
import { defaultRepoPath, guardPath } from '@/lib/security/pathGuard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Motivation vs Logic: A real mention picker can't rely on the user-expanded tree to know what's
// in `backend/`. We need a project-wide listing of files (and the folders we can derive from
// them), refreshed on demand. fast-glob is fast, but scanning a large repo on every keystroke
// would be wasteful, so we cache by `rootPath` with a short TTL and provide an explicit
// `?refresh=true` escape hatch. The picker policy lives in `pickerIgnoreGlobs` — separate from
// the agent scanner — so high-value folders like `tests/`, `docs/`, `scripts/` stay in the index.

const Query = z.object({
  rootPath: z.string().optional(),
  refresh: z.enum(['true', 'false']).optional(),
});

export async function GET(req: Request) {
  const url = new URL(req.url);
  const parsed = Query.safeParse({
    rootPath: url.searchParams.get('rootPath') ?? undefined,
    refresh: url.searchParams.get('refresh') ?? undefined,
  });
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid query' }, { status: 400 });
  }

  const rawRoot = parsed.data.rootPath ?? defaultRepoPath();
  const guarded = guardPath(rawRoot);
  if (!guarded.ok) {
    return NextResponse.json({ error: guarded.reason ?? 'Invalid root path' }, { status: 400 });
  }

  try {
    const stat = await fs.stat(guarded.resolved);
    if (!stat.isDirectory()) {
      return NextResponse.json({ error: 'Project root is not a directory' }, { status: 400 });
    }
  } catch {
    return NextResponse.json({ error: 'Project root not found' }, { status: 404 });
  }

  try {
    const payload = await projectFileList(guarded.resolved, { refresh: parsed.data.refresh === 'true' });
    return NextResponse.json(payload, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return NextResponse.json(
      { error: toPublicError(err, 'The mention index could not be built.').message },
      { status: 500 },
    );
  }
}
