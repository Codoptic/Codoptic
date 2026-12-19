import { mkdir, mkdtemp, readdir, rm, utimes } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkpointDir, createCheckpointFromSnapshots, loadFileCheckpoint } from '../checkpointManager';

// Checkpoints are the undo history. They must live in the state folder, not $TMPDIR (where the OS may purge them),
// and the count must stay bounded (audit durability F12).

let scratch: string;
let project: string;
const savedState = process.env.CODOPTIC_STATE_DIR;
const savedKeep = process.env.CODE_SPACE_CHECKPOINT_KEEP;

beforeEach(async () => {
  scratch = await mkdtemp(path.join(process.cwd(), '.tmp-checkpoint-store-'));
  project = path.join(scratch, 'repo');
  process.env.CODOPTIC_STATE_DIR = path.join(scratch, 'state');
  delete process.env.CODE_SPACE_CHECKPOINT_KEEP;
  await mkdir(project, { recursive: true });
});

afterEach(async () => {
  if (savedState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = savedState;
  if (savedKeep === undefined) delete process.env.CODE_SPACE_CHECKPOINT_KEEP;
  else process.env.CODE_SPACE_CHECKPOINT_KEEP = savedKeep;
  await rm(scratch, { recursive: true, force: true });
});

function snapshot(index: number) {
  return [{ path: `f${index}.ts`, content: `v${index}`, existed: true }];
}

describe('checkpoint storage (audit F12)', () => {
  it('keeps snapshots in the state folder, not in the operating system temporary folder', async () => {
    const checkpoint = await createCheckpointFromSnapshots({
      projectId: 'p',
      projectRoot: project,
      reason: 'test',
      snapshots: snapshot(1),
    });
    expect(checkpoint.snapshotRef.startsWith(os.tmpdir())).toBe(false);
    expect(checkpoint.snapshotRef.startsWith(path.resolve(process.env.CODOPTIC_STATE_DIR!))).toBe(true);
    const loaded = await loadFileCheckpoint(checkpoint.snapshotRef);
    expect(loaded.files[0]?.content).toBe('v1');
  });

  it('keeps only the newest checkpoints up to the configured count', async () => {
    process.env.CODE_SPACE_CHECKPOINT_KEEP = '5';
    const dir = checkpointDir();
    for (let index = 0; index < 9; index += 1) {
      const checkpoint = await createCheckpointFromSnapshots({
        projectId: 'p',
        projectRoot: project,
        reason: `edit ${index}`,
        snapshots: snapshot(index),
      });
      // Give each file a distinct age so the oldest are unambiguous.
      const when = new Date(Date.now() - (9 - index) * 60_000);
      await utimes(checkpoint.snapshotRef, when, when);
    }
    const files = (await readdir(dir)).filter((name) => name.endsWith('.json'));
    expect(files.length).toBeLessThanOrEqual(5);
    // The newest checkpoint must still be there.
    const newest = await createCheckpointFromSnapshots({ projectId: 'p', projectRoot: project, reason: 'last', snapshots: snapshot(99) });
    expect((await loadFileCheckpoint(newest.snapshotRef)).files[0]?.content).toBe('v99');
  });
});
