// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { RunIndexRecord } from '@/lib/code-space/runtime/runIndex';
import { recapSince } from '../recap';

const run = (over: Partial<RunIndexRecord>): RunIndexRecord => ({
  version: 1, runId: 'r', sessionId: 's', projectRoot: '/p', projectName: 'app', title: 'Fix login', mode: 'code', state: 'done', startedAt: 1_000, updatedAt: 5_000, endedAt: 5_000, tokens: 10, turns: 2, pid: 1, ...over,
});

describe('what happened while the phone was away', () => {
  it('names each finished, failed, stopped, cut-off and waiting run once, newest first, and skips runs still working', () => {
    const lines = recapSince([
      run({ runId: 'a', state: 'done', endedAt: 9_000 }),
      run({ runId: 'b', state: 'failed', endedAt: 8_000, title: 'Build' }),
      run({ runId: 'c', state: 'waiting', updatedAt: 7_000, note: 'Approve or refuse: edit' }),
      run({ runId: 'd', state: 'working', updatedAt: 9_500 }),
      run({ runId: 'e', state: 'stopped', endedAt: 6_000 }),
      run({ runId: 'f', state: 'interrupted', updatedAt: 6_500, endedAt: 6_500 }),
    ], 1_000);
    expect(lines.map((line) => [line.runId, line.tone, line.text])).toEqual([
      ['a', 'good', 'Finished: Fix login (app)'],
      ['b', 'bad', 'Failed: Build (app)'],
      ['c', 'wait', 'Needs your answer: Fix login (app)'],
      ['f', 'wait', 'Cut off: Fix login (app)'],
      ['e', 'plain', 'Stopped: Fix login (app)'],
    ]);
  });

  it('shows nothing that ended before the phone last looked', () => {
    expect(recapSince([run({ endedAt: 4_000, updatedAt: 4_000 })], 4_000)).toEqual([]);
  });

  it('asks the person to check a run that finished without all its checks passing', () => {
    expect(recapSince([run({ needsLook: true })], 1_000)[0]).toMatchObject({ tone: 'wait', text: 'Finished, check the result: Fix login (app)' });
  });

  it('cuts a long title and never lists more than thirty lines', () => {
    const many = Array.from({ length: 40 }, (_, index) => run({ runId: `n${index}`, endedAt: 2_000 + index, title: 'x'.repeat(200) }));
    const lines = recapSince(many, 1_000);
    expect(lines).toHaveLength(30);
    expect(lines[0]!.text.length).toBeLessThan(140);
  });
});
