import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { toPublicError } from '@/lib/code-space/runtime/publicErrors';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { guardPath } from '@/lib/security/pathGuard';
import { loadFileCheckpoint, restoreFileCheckpoint } from '@/lib/code-space/runtime/checkpointManager';

export const runtime = 'nodejs';

const Body = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('restore'),
    rootPath: z.string().min(1),
    checkpointRef: z.string().min(1),
  }),
]);

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.content);
  if (!read.ok) return read.response;
  const json = read.value ?? {};
  const parsed = Body.safeParse(json);
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body', details: parsed.error.issues }, { status: 400 });

  const guarded = guardPath(parsed.data.rootPath);
  if (!guarded.ok) return NextResponse.json({ error: guarded.reason ?? 'Invalid project root' }, { status: 400 });

  let checkpoint;
  try {
    // Only snapshot files inside the checkpoint directory load; anything else is a client error.
    checkpoint = await loadFileCheckpoint(parsed.data.checkpointRef);
  } catch (error) {
    return NextResponse.json({ error: toPublicError(error, 'The checkpoint request failed.').message }, { status: 400 });
  }
  try {
    const existedBefore = new Map(checkpoint.files.map((file) => [file.path, file.existed]));
    const files = await restoreFileCheckpoint(guarded.resolved, checkpoint);
    return NextResponse.json({
      checkpointId: checkpoint.id,
      status: 'restored',
      restored: files.map((file) => ({ path: file, action: existedBefore.get(file) ? 'restored' : 'deleted' })),
      restoredAt: Date.now(),
    });
  } catch (error) {
    const message = toPublicError(error, 'The checkpoint request failed.').message;
    const status = /escapes project root|different project root/.test(message) ? 400 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
