import { promises as fs } from 'node:fs';
import { guardPath } from '@/lib/security/pathGuard';
import { workflowRunsDir } from '@/lib/code-space/runtime/workflows/workflowChat';
import { loadRun, RUN_ID } from '@/lib/code-space/runtime/workflows/workflowStore';
import { workflowUndoState } from '@/lib/code-space/runtime/workflows/workflowUndo';

export const runtime = 'nodejs';

/**
 * Whether a saved workflow run is undone, read from the project's history. Read only: it changes nothing. The card asks it
 * after a reload, so "Undone" and Redo are shown from the repository, not from memory.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const runId = url.searchParams.get('runId') ?? '';
  const guarded = guardPath(url.searchParams.get('projectRoot') ?? '');
  const isFolder = guarded.ok && (await fs.stat(guarded.resolved).then((info) => info.isDirectory(), () => false));
  if (!RUN_ID.test(runId) || !guarded.ok || !isFolder) return Response.json({ ok: false, reason: 'That workflow run or project folder was not found.' }, { status: 400 });
  const loaded = loadRun(workflowRunsDir(guarded.resolved), runId);
  if (!loaded) return Response.json({ ok: false, reason: 'That workflow run was not found.' }, { status: 404 });
  return Response.json({ ok: true, state: workflowUndoState(guarded.resolved, loaded.run.workflow, runId) });
}
