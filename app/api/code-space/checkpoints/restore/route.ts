import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { toPublicError } from '@/lib/code-space/runtime/publicErrors';
import { NextResponse } from 'next/server';
import { WORKSPACE_BUSY_MESSAGE, whileHoldingWorkspace } from '@/lib/code-space/runtime/workspaceLock';
import { z } from 'zod';
import { guardPath } from '@/lib/security/pathGuard';
import { loadFileCheckpoint, restoreFileCheckpoint } from '@/lib/code-space/runtime/checkpointManager';

export const runtime = 'nodejs';

const Body = z.object({
  rootPath: z.string().min(1),
  snapshotRef: z.string().min(1),
});

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const json = read.value ?? {};
  const parsed = Body.safeParse(json);
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });

  const guarded = guardPath(parsed.data.rootPath);
  if (!guarded.ok) return NextResponse.json({ error: guarded.reason ?? 'Invalid project root' }, { status: 400 });

  try {
    // loadFileCheckpoint only reads snapshot files from the Code Space checkpoint folder, and
    // restoreFileCheckpoint re-checks every target against the real (symlink-resolved) root.
    const checkpoint = await loadFileCheckpoint(parsed.data.snapshotRef);
    const held = await whileHoldingWorkspace(guarded.resolved, `restore:${checkpoint.id}`, () => restoreFileCheckpoint(guarded.resolved, checkpoint));
    if (!held) return NextResponse.json({ error: WORKSPACE_BUSY_MESSAGE }, { status: 409 });
    const files = held.result;
    return NextResponse.json({ checkpointId: checkpoint.id, restoredAt: Date.now(), files });
  } catch (err) {
    return NextResponse.json({ error: toPublicError(err, 'The restore failed.').message }, { status: 400 });
  }
}
