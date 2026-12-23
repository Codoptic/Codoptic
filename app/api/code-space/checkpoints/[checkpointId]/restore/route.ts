import { toPublicError } from '@/lib/code-space/runtime/publicErrors';
import { NextResponse } from 'next/server';
import { WORKSPACE_BUSY_MESSAGE, whileHoldingWorkspace } from '@/lib/code-space/runtime/workspaceLock';
import { getCodeSpaceStore, getEventStore, ProjectManager, loadFileCheckpoint, restoreFileCheckpoint } from '@/lib/code-space/runtime';

export const runtime = 'nodejs';

export async function POST(_req: Request, { params: paramsPromise }: { params: Promise<{ checkpointId: string }> }) {
  const params = await paramsPromise;
  const data = await getCodeSpaceStore().read();
  const record = data.checkpoints.find((checkpoint) => checkpoint.id === params.checkpointId);
  if (!record) return NextResponse.json({ error: 'Checkpoint not found' }, { status: 404 });
  const project = await new ProjectManager().getProject(record.projectId);
  if (!project) return NextResponse.json({ error: 'Project not found' }, { status: 404 });

  try {
    const checkpoint = await loadFileCheckpoint(record.snapshotRef);
    const held = await whileHoldingWorkspace(project.rootPath, `restore:${record.id}`, () => restoreFileCheckpoint(project.rootPath, checkpoint));
    if (!held) return NextResponse.json({ error: WORKSPACE_BUSY_MESSAGE }, { status: 409 });
    const files = held.result;
    await getEventStore().emit({ type: 'checkpoint.restored', projectId: project.id, runId: record.runId, payload: { checkpointId: record.id, files } });
    return NextResponse.json({ checkpointId: record.id, restoredAt: Date.now(), files });
  } catch (error) {
    return NextResponse.json({ error: toPublicError(error, 'The restore failed.').message }, { status: 500 });
  }
}

