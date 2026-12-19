// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { snapshotsEnabled, takeRunSnapshot } from '../runSnapshot';
import { snapshotForRun } from '../shadowGit';

let root: string;
let state: string;
const keys = ['CODOPTIC_STATE_DIR', 'CODE_SPACE_SNAPSHOTS', 'CODE_SPACE_SNAPSHOT_MAX_FILES'] as const;
const before: Record<string, string | undefined> = {};

beforeEach(async () => {
  for (const key of keys) before[key] = process.env[key];
  root = await mkdtemp(path.join(process.cwd(), '.tmp-run-snap-'));
  state = await mkdtemp(path.join(os.tmpdir(), 'run-snap-state-'));
  process.env.CODOPTIC_STATE_DIR = state;
  process.env.CODE_SPACE_SNAPSHOTS = 'on';
  await writeFile(path.join(root, 'a.txt'), 'a');
});

afterEach(async () => {
  for (const key of keys) {
    if (before[key] === undefined) delete process.env[key];
    else process.env[key] = before[key];
  }
  await rm(root, { recursive: true, force: true });
  await rm(state, { recursive: true, force: true });
});

describe('the snapshot taken when a run starts', () => {
  it('records one for the run and says so', async () => {
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    await takeRunSnapshot(root, 'run-9', '  fix the\n login   bug ', async (type, payload) => void events.push({ type, payload: payload as Record<string, unknown> }));
    expect(events.map((event) => event.type)).toEqual(['snapshot.created']);
    expect(events[0]!.payload).toMatchObject({ runId: 'run-9', files: 1, skippedLarge: 0 });
    expect((await snapshotForRun(root, 'run-9'))?.label).toBe('fix the login bug');
  });

  it('reports a project it cannot snapshot and lets the run go on', async () => {
    process.env.CODE_SPACE_SNAPSHOT_MAX_FILES = '1';
    await writeFile(path.join(root, 'b.txt'), 'b');
    const events: string[] = [];
    await takeRunSnapshot(root, 'run-10', 'x', async (type) => void events.push(type));
    expect(events).toEqual(['snapshot.skipped']);
    expect(await snapshotForRun(root, 'run-10')).toBeNull();
  });

  it('does nothing when switched off, and is off under the test runner unless asked for', async () => {
    process.env.CODE_SPACE_SNAPSHOTS = 'off';
    const events: string[] = [];
    await takeRunSnapshot(root, 'run-11', 'x', async (type) => void events.push(type));
    expect(events).toEqual([]);
    expect(snapshotsEnabled({ VITEST: '1' })).toBe(false);
    expect(snapshotsEnabled({ VITEST: '1', CODE_SPACE_SNAPSHOTS: 'on' })).toBe(true);
    expect(snapshotsEnabled({})).toBe(true);
  });

  it('never throws, even for a folder that does not exist', async () => {
    await expect(takeRunSnapshot(path.join(root, 'nope'), 'run-12', 'x', async () => undefined)).resolves.toBeUndefined();
  });
});
