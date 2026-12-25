import { projectRootForRun } from '@/lib/code-space/runtime/approvalRoots';
import { toPublicError } from '@/lib/code-space/runtime/publicErrors';
import { NextResponse } from 'next/server';
import { getCodeSpaceStore, getEventStore, ProjectManager, loadFileCheckpoint, restoreFileCheckpoint } from '@/lib/code-space/runtime';
import { changesSince, restoreSnapshot, snapshotForRun } from '@/lib/code-space/runtime/snapshots/shadowGit';
import { projectForRun } from '@/lib/code-space/runtime/snapshots/runProject';
import { acquireWorkspaceLock, releaseWorkspaceLock, whileHoldingWorkspace, WORKSPACE_BUSY_MESSAGE, workspaceLockOwner } from '@/lib/code-space/runtime/workspaceLock';

export const runtime = 'nodejs';

/** What a rewind of this run would change, without changing anything. */
export async function GET(_req: Request, { params: paramsPromise }: { params: Promise<{ runId: string }> }) {
  const runId = decodeURIComponent((await paramsPromise).runId);
  const project = await projectForRun(runId);
  const snapshot = project ? await snapshotForRun(project.rootPath, runId) : null;
  if (!project || !snapshot) return NextResponse.json({ available: false, files: [] });
  const files = (await changesSince(project.rootPath, snapshot.id)) ?? [];
  return NextResponse.json({ available: true, snapshotId: snapshot.id, takenAt: snapshot.createdAt, files });
}

export async function POST(_req: Request, { params: paramsPromise }: { params: Promise<{ runId: string }> }) {
  const params = await paramsPromise;
  const runId = decodeURIComponent(params.runId);
  const data = await getCodeSpaceStore().read();

  // A whole-tree snapshot taken when the run started wins: it also undoes what the shell changed. The project comes
  // from the server's own records, and the restore is refused while another run is changing the same project.
  const snapshotProject = await projectForRun(runId);
  if (snapshotProject) {
    const snapshot = await snapshotForRun(snapshotProject.rootPath, runId);
    if (snapshot) {
      const owner = workspaceLockOwner(snapshotProject.rootPath);
      // A run holds this lock for as long as it can still act, waiting for a person included, so it alone says who is busy.
      const busy = owner !== undefined && owner !== runId;
      if (busy) return NextResponse.json({ restored: false, error: 'Another run is changing this project right now. Stop it first, then rewind.' }, { status: 409 });
      // Hold the project while the files are put back: a run that starts now is refused by the same lock a run takes, and a
      // second restore sees it too (QA2-7). Checking and taking it happen with no await between them.
      const lockId = `restore:${runId}`;
      try {
        acquireWorkspaceLock(snapshotProject.rootPath, lockId);
      } catch {
        return NextResponse.json({ restored: false, error: 'Another run is changing this project right now. Stop it first, then rewind.' }, { status: 409 });
      }
      let outcome: Awaited<ReturnType<typeof restoreSnapshot>>;
      try {
        outcome = await restoreSnapshot(snapshotProject.rootPath, snapshot.id);
      } finally {
        releaseWorkspaceLock(snapshotProject.rootPath, lockId);
      }
      if (!outcome.ok) return NextResponse.json({ restored: false, error: outcome.reason, ...(outcome.undoSnapshotId ? { undoSnapshotId: outcome.undoSnapshotId } : {}) }, { status: 500 });
      await getEventStore().emit({
        type: 'snapshot.restored',
        projectId: snapshotProject.id,
        runId,
        payload: { snapshotId: snapshot.id, restored: outcome.restored.length, deleted: outcome.deleted.length, skipped: outcome.skipped, undoSnapshotId: outcome.undoSnapshotId },
      });
      return NextResponse.json({ restored: true, snapshotId: snapshot.id, restoredAt: Date.now(), files: outcome.restored, deleted: outcome.deleted, skipped: outcome.skipped, undoSnapshotId: outcome.undoSnapshotId });
    }
  }

  const record = data.checkpoints
    .filter((checkpoint) => checkpoint.runId === runId)
    .sort((a, b) => b.createdAt - a.createdAt)[0];

  if (!record) {
    // Nothing recorded means nothing to undo, and the client may rewind the chat. A run whose events show a snapshot or checkpoint
    // that this server cannot reach is the opposite: the files still carry the change, so the client must not rewind (QA pass 3 QA-03).
    const events = await getEventStore().list(runId).catch(() => []);
    const recorded = events.some((event) => event.type === 'snapshot.created' || event.type === 'checkpoint.created');
    if (recorded) {
      return NextResponse.json({ restored: false, error: 'The snapshot this run recorded could not be found, so its files were not restored.', nothingToRestore: false }, { status: 404 });
    }
    return NextResponse.json({ restored: false, nothingToRestore: true, error: 'Checkpoint not found for run' }, { status: 404 });
  }

  // The run's own record names its folder. The project list holds only projects added through the API.
  const rootPath = (record.runId ? await projectRootForRun(record.runId) : null) ?? (await new ProjectManager().getProject(record.projectId))?.rootPath;
  if (!rootPath) return NextResponse.json({ restored: false, error: 'Project not found' }, { status: 404 });

  try {
    const checkpoint = await loadFileCheckpoint(record.snapshotRef);
    const held = await whileHoldingWorkspace(rootPath, `restore:${record.id}`, () => restoreFileCheckpoint(rootPath, checkpoint));
    if (!held) return NextResponse.json({ restored: false, error: WORKSPACE_BUSY_MESSAGE }, { status: 409 });
    const files = held.result;
    await getEventStore().emit({ type: 'checkpoint.restored', projectId: record.projectId, runId, payload: { checkpointId: record.id, files } });
    return NextResponse.json({ restored: true, checkpointId: record.id, restoredAt: Date.now(), files });
  } catch (error) {
    return NextResponse.json({ restored: false, error: toPublicError(error, 'The restore failed.').message }, { status: 500 });
  }
}
