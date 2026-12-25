// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getEventStore } from '@/lib/code-space/runtime/eventStore';
import { getCodeSpaceStore } from '@/lib/code-space/runtime/serverStore';
import { acquireWorkspaceLock, releaseWorkspaceLock } from '@/lib/code-space/runtime/workspaceLock';
import { captureSnapshot } from '@/lib/code-space/runtime/snapshots/shadowGit';
import { createFileCheckpoint } from '@/lib/code-space/runtime/checkpointManager';
import { RunRecorder } from '@/lib/code-space/runtime/runIndex';
import { GET, POST } from '../route';

// Rewinding a prompt restores the whole tree as it was when the run started, shell changes included.

let dir: string;
let project: string;
const keys = ['CODE_SPACE_EVENT_STORE_DIR', 'CODE_SPACE_SERVER_STORE_PATH', 'CODOPTIC_STATE_DIR'] as const;
const before: Record<string, string | undefined> = {};

beforeEach(async () => {
  for (const key of keys) before[key] = process.env[key];
  dir = await mkdtemp(path.join(os.tmpdir(), 'restore-route-'));
  project = await mkdtemp(path.join(process.cwd(), '.tmp-restore-route-'));
  process.env.CODE_SPACE_EVENT_STORE_DIR = path.join(dir, 'events');
  process.env.CODE_SPACE_SERVER_STORE_PATH = path.join(dir, 'store.json');
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  await getCodeSpaceStore().upsert('projects', { id: 'p1', name: 'p', rootPath: project, createdAt: 1, updatedAt: 1, settings: {} } as never);
});

afterEach(async () => {
  for (const key of keys) {
    if (before[key] === undefined) delete process.env[key];
    else process.env[key] = before[key];
  }
  await rm(dir, { recursive: true, force: true });
  await rm(project, { recursive: true, force: true });
});

const addRun = (runId: string) => getEventStore().emit({ type: 'run.created', projectId: 'p1', sessionId: 's', runId, payload: {} });
const call = (runId: string) => ({ params: Promise.resolve({ runId }) });
const post = (runId: string) => POST(new Request(`http://localhost/api/code-space/checkpoints/by-run/${runId}/restore`, { method: 'POST' }), call(runId));
const get = (runId: string) => GET(new Request(`http://localhost/api/code-space/checkpoints/by-run/${runId}/restore`), call(runId));

describe('restore by run', () => {
  it('previews, then restores the tree from before the prompt, including files the shell made and deleted', async () => {
    await writeFile(path.join(project, 'keep.txt'), 'original');
    await writeFile(path.join(project, 'doomed.txt'), 'still here');
    await addRun('run-1');
    expect((await captureSnapshot(project, { runId: 'run-1', label: 'prompt' })).ok).toBe(true);
    await writeFile(path.join(project, 'keep.txt'), 'edited');
    await rm(path.join(project, 'doomed.txt'));
    await mkdir(path.join(project, 'build'));
    await writeFile(path.join(project, 'build', 'made-by-shell.txt'), 'x');

    const preview = await (await get('run-1')).json();
    expect(preview.available).toBe(true);
    expect(preview.files).toEqual([
      { path: 'build/made-by-shell.txt', status: 'added' },
      { path: 'doomed.txt', status: 'deleted' },
      { path: 'keep.txt', status: 'modified' },
    ]);

    const response = await post('run-1');
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.restored).toBe(true);
    expect(body.undoSnapshotId).toMatch(/^[0-9a-f]{40}$/);
    expect(await readFile(path.join(project, 'keep.txt'), 'utf8')).toBe('original');
    expect(await readFile(path.join(project, 'doomed.txt'), 'utf8')).toBe('still here');
    await expect(readFile(path.join(project, 'build', 'made-by-shell.txt'))).rejects.toThrow();
  });

  it('finds the project from the run\'s events when the run has no record, as for a run the agent route started', async () => {
    await writeFile(path.join(project, 'a.txt'), 'before');
    await getEventStore().emit({ type: 'run.created', projectId: 'p1', sessionId: 's', runId: 'run-ev', payload: {} });
    await captureSnapshot(project, { runId: 'run-ev', label: 'prompt' });
    await writeFile(path.join(project, 'a.txt'), 'after');
    expect((await (await get('run-ev')).json()).files).toEqual([{ path: 'a.txt', status: 'modified' }]);
    expect((await post('run-ev')).status).toBe(200);
    expect(await readFile(path.join(project, 'a.txt'), 'utf8')).toBe('before');
  });

  it('rewinds a run in a folder that is not a registered project, using the root the server recorded when it took the snapshot', async () => {
    // `codoptic exec` runs in any folder; it has no project record, and its events name only a derived project id.
    await writeFile(path.join(project, 'a.txt'), 'before');
    await getEventStore().emit({ type: 'run.created', projectId: 'unregistered-folder', sessionId: 's', runId: 'run-cli', payload: {} });
    await captureSnapshot(project, { runId: 'run-cli', label: 'prompt' });
    await getEventStore().emit({ type: 'snapshot.created', projectId: 'unregistered-folder', sessionId: 's', runId: 'run-cli', payload: { runId: 'run-cli', snapshotId: 'x', files: 1, skippedLarge: 0, root: project } });
    await writeFile(path.join(project, 'a.txt'), 'after');
    await writeFile(path.join(project, 'made.txt'), 'new');
    const preview = await (await get('run-cli')).json();
    expect(preview.available).toBe(true);
    expect(preview.files).toEqual([{ path: 'a.txt', status: 'modified' }, { path: 'made.txt', status: 'added' }]);
    expect((await post('run-cli')).status).toBe(200);
    expect(await readFile(path.join(project, 'a.txt'), 'utf8')).toBe('before');
    await expect(readFile(path.join(project, 'made.txt'), 'utf8')).rejects.toThrow();
  });

  it('does not trust a root in an event when that folder holds no snapshot for the run', async () => {
    await getEventStore().emit({ type: 'snapshot.created', projectId: 'unregistered-folder', sessionId: 's', runId: 'run-forged', payload: { runId: 'run-forged', snapshotId: 'x', files: 1, skippedLarge: 0, root: os.tmpdir() } });
    expect((await (await get('run-forged')).json()).available).toBe(false);
    expect((await post('run-forged')).status).toBe(404);
  });

  it('refuses while a run that is still going holds the project, even without a stored record', async () => {
    await writeFile(path.join(project, 'a.txt'), 'a');
    await getEventStore().emit({ type: 'run.created', projectId: 'p1', sessionId: 's', runId: 'run-old', payload: {} });
    await captureSnapshot(project, { runId: 'run-old', label: 'prompt' });
    await writeFile(path.join(project, 'a.txt'), 'changed');
    acquireWorkspaceLock(project, 'run-live');
    try {
      expect((await post('run-old')).status).toBe(409);
      expect(await readFile(path.join(project, 'a.txt'), 'utf8')).toBe('changed');
    } finally {
      releaseWorkspaceLock(project, 'run-live');
    }
  });

  it('falls back to the file checkpoint path when the run has no snapshot', async () => {
    await addRun('run-3');
    expect((await (await get('run-3')).json()).available).toBe(false);
    const response = await post('run-3');
    expect(response.status).toBe(404);
    const body = await response.json();
    expect(body.error).toMatch(/checkpoint not found/i);
    // The run recorded nothing, so the client may rewind the chat (QA pass 3 QA-03).
    expect(body.nothingToRestore).toBe(true);
  });

  it('does not say there is nothing to restore when the run recorded a snapshot that cannot be reached (QA pass 3 QA-03)', async () => {
    // The run's events show a snapshot was taken, but no project record, event project or folder leads back to it.
    await getEventStore().emit({ type: 'snapshot.created', projectId: 'ghost', runId: 'run-ghost', payload: { runId: 'run-ghost', snapshotId: 'abc', files: 3 } });
    const response = await post('run-ghost');
    expect(response.status).toBe(404);
    const body = await response.json();
    expect(body.nothingToRestore).not.toBe(true);
    expect(body.error).toMatch(/recorded.*could not be found|not restored/i);
  });

  it('says there is nothing to restore for a run with no events at all', async () => {
    const response = await post('run-never-ran');
    expect(response.status).toBe(404);
    expect((await response.json()).nothingToRestore).toBe(true);
  });
});

describe('a restore holds the workspace lock (QA2-7)', () => {
  it('refuses a second restore, or a run, that starts while the files are being put back, and frees the lock afterwards', async () => {
    await writeFile(path.join(project, 'keep.txt'), 'original');
    await addRun('run-1');
    await addRun('run-2'); // the server store is a process singleton: clear what an earlier test left running
    expect((await captureSnapshot(project, { runId: 'run-1', label: 'prompt' })).ok).toBe(true);
    await writeFile(path.join(project, 'keep.txt'), 'edited');
    const [first, second] = await Promise.all([post('run-1'), post('run-1')]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    // The lock is released once the restore ends, so a run (or a later restore) can start.
    expect(() => acquireWorkspaceLock(project, 'run-next')).not.toThrow();
    releaseWorkspaceLock(project, 'run-next');
  });
});

describe('a run with file checkpoints and no snapshot', () => {
  it('is restored in the folder the run recorded, though the project was only ever opened in the browser', async () => {
    await writeFile(path.join(project, 'a.txt'), 'before');
    await new RunRecorder({ runId: 'run-files', sessionId: 's', projectRoot: project, projectName: 'p', mode: 'code', request: 'x' }).close(false);
    const saved = await createFileCheckpoint({ projectId: 'project:opened-in-browser', runId: 'run-files', projectRoot: project, reason: 'edit', files: ['a.txt'] });
    await getCodeSpaceStore().upsert('checkpoints', { id: saved.id, projectId: saved.projectId, runId: 'run-files', reason: 'edit', snapshotRef: saved.snapshotRef, createdAt: saved.createdAt } as never);
    await writeFile(path.join(project, 'a.txt'), 'after');
    const response = await post('run-files');
    expect(await response.json()).toMatchObject({ restored: true });
    expect(await readFile(path.join(project, 'a.txt'), 'utf8')).toBe('before');
  });
});
