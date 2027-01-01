// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { copyRunRecord, listRunRecords, listSessionRunRecords, type RunIndexRecord } from '../runIndex';

// `codoptic export` reads one conversation's runs. The board's general list holds only the newest 100 runs, so an old
// conversation must be found by its own list, however many runs came after it.
let state: string;
let savedState: string | undefined;

beforeEach(async () => {
  state = await mkdtemp(path.join(os.tmpdir(), 'run-index-session-'));
  savedState = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = state;
});

afterEach(async () => {
  if (savedState === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = savedState;
  await rm(state, { recursive: true, force: true });
});

function record(runId: string, sessionId: string, startedAt: number): RunIndexRecord {
  return {
    runId,
    sessionId,
    projectRoot: '/tmp/project',
    projectName: 'project',
    title: runId,
    mode: 'code',
    state: 'done',
    version: 1,
    startedAt,
    updatedAt: startedAt,
    tokens: 0,
    turns: 1,
    pid: 0,
  } as RunIndexRecord;
}

describe('listing one conversation', () => {
  it('finds every run of an old conversation, with 300 newer runs in other conversations', async () => {
    const base = Date.UTC(2026, 0, 1);
    // The old conversation: two runs, the oldest of all.
    await copyRunRecord(record('run-old-1', 'old-session', base), 'run-old-1', 'old-session');
    await copyRunRecord(record('run-old-2', 'old-session', base + 1), 'run-old-2', 'old-session');
    for (let index = 0; index < 300; index += 1) {
      await copyRunRecord(record(`run-new-${index}`, 'new-session', base + 1_000 + index), `run-new-${index}`, 'new-session');
    }
    const never = () => false;

    const general = await listRunRecords(never);
    expect(general.length).toBe(100);
    expect(general.some((run) => run.sessionId === 'old-session')).toBe(false);

    const own = await listSessionRunRecords('old-session', never);
    expect(own.map((run) => run.runId).sort()).toEqual(['run-old-1', 'run-old-2']);
  });
});
