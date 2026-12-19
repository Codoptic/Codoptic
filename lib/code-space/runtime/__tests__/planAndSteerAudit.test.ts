import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PlanningEngine } from '../planningEngine';
import { enqueueSteer, takeUndeliveredSteer } from '../steerQueue';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

describe('plan files are per plan (audit PL-3)', () => {
  it('a later plan in the same session never overwrites the file an earlier build names', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'plan-files-'));
    dirs.push(root);
    const engine = new PlanningEngine();
    const first = await engine.writePlanContent(root, 'session-x', '## Summary\nfirst plan\n');
    const second = await engine.writePlanContent(root, 'session-x', '## Summary\nsecond plan\n');
    expect(second.filePath).not.toBe(first.filePath);
    expect(await readFile(path.join(root, first.filePath), 'utf8')).toContain('first plan');
    expect(await readFile(path.join(root, second.filePath), 'utf8')).toContain('second plan');
  });
});

describe('steering typed during a run is not dropped silently (audit AU-2)', () => {
  it('returns the messages that never reached the model, once', () => {
    const runId = `run:test:${Math.random().toString(36).slice(2)}`;
    enqueueSteer(runId, 'use redis please');
    expect(takeUndeliveredSteer(runId)).toEqual(['use redis please']);
    expect(takeUndeliveredSteer(runId)).toEqual([]);
  });
});
