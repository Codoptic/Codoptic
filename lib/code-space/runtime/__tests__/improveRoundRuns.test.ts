import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listRunRecords, readRunRecord, RunRecorder } from '../runIndex';

// V2_H point B: a round of an improve goal is one of the goal's runs, not a conversation of its own. It stays readable by its run id.

let dir: string;
const saved = process.env.CODOPTIC_STATE_DIR;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'improve-round-runs-'));
  process.env.CODOPTIC_STATE_DIR = dir;
});
afterEach(async () => {
  process.env.CODOPTIC_STATE_DIR = saved;
  await rm(dir, { recursive: true, force: true });
});

const notLive = () => false;

describe('improve rounds are not conversations (V2_H point B)', () => {
  it('a round made with the goal is left out of the run list, and its run still opens by id', async () => {
    const round = new RunRecorder({ runId: 'run:round', sessionId: 'goal-session-try-3', projectRoot: '/p', projectName: 'p', mode: 'code', request: '[improve round 3]\nMake the project faster.', improveGoal: 'goal-session' });
    await round.close(false);
    const own = new RunRecorder({ runId: 'run:own', sessionId: 'chat', projectRoot: '/p', projectName: 'p', mode: 'code', request: 'Say hello' });
    await own.close(false);

    const listed = await listRunRecords(notLive, 100);
    expect(listed.map((run) => run.runId)).toEqual(['run:own']);
    expect((await readRunRecord('run:round', notLive))?.title).toBe('[improve round 3]');
  });

  it('a round written before the goal was marked is left out too, by its name and first line', async () => {
    const old = new RunRecorder({ runId: 'run:old', sessionId: 'goal-session-try-1', projectRoot: '/p', projectName: 'p', mode: 'code', request: '[improve round 1]\nMake the project faster.' });
    await old.close(false);
    expect(await listRunRecords(notLive, 100)).toEqual([]);
    expect(await readRunRecord('run:old', notLive)).not.toBeNull();
  });
});
