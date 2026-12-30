import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EMPTY_STATE, FAILURE_LIMIT, agentJobSpec, runAgentOnce, runningCount, type AgentItem, type AgentWork, type RunState } from '../agents/runner';

const items: AgentItem[] = [{ id: 'a', title: 'Invoice A' }, { id: 'b', title: 'Invoice B' }, { id: 'c', title: 'Invoice C' }];

/** An in-memory store whose save can be made to fail at a given call, to stand in for the app stopping. */
function store(failAt?: number, start: RunState = EMPTY_STATE) {
  let state: RunState = JSON.parse(JSON.stringify(start));
  let saves = 0;
  return {
    load: async () => JSON.parse(JSON.stringify(state)) as RunState,
    save: async (next: RunState) => {
      saves += 1;
      if (saves === failAt) throw new Error('app stopped');
      state = JSON.parse(JSON.stringify(next));
    },
    peek: () => state,
  };
}

const work = (handled: string[], failing: string[] = []): AgentWork => ({
  listItems: async () => items,
  handle: async (item) => {
    if (failing.includes(item.id)) throw new Error(`cannot do ${item.title}`);
    handled.push(item.id);
    return `Did ${item.title}`;
  },
});

const now = Date.parse('2027-01-10T09:00:00Z');

describe('an agent that runs on its own', () => {
  it('handles new items once, reports each, and never repeats them on the next run', async () => {
    const s = store();
    const done: string[] = [];
    const first = await runAgentOnce({ agentKey: 'one', work: work(done), load: s.load, save: s.save, silent: false, now });
    expect(first).toMatchObject({ status: 'done', handled: 3 });
    const second = await runAgentOnce({ agentKey: 'one', work: work(done), load: s.load, save: s.save, silent: false, now });
    expect(second).toMatchObject({ status: 'nothing', line: 'Nothing new since the last run.' });
    expect(done).toEqual(['a', 'b', 'c']);
  });

  it('stays silent when nothing happened and the agent is set to be silent', async () => {
    const s = store(undefined, { ...EMPTY_STATE, handled: ['a', 'b', 'c'] });
    const outcome = await runAgentOnce({ agentKey: 'quiet', work: work([]), load: s.load, save: s.save, silent: true, now });
    expect(outcome).toMatchObject({ status: 'nothing' });
    expect(outcome.status === 'nothing' && outcome.line).toBeUndefined();
  });

  it('does not repeat finished items after the app stops in the middle of a run', async () => {
    // Saves: 1 start a, 2 finish a, 3 start b, 4 finish b, 5 start c. Stopping at 3 leaves a finished and b not started.
    const s = store(3);
    const done: string[] = [];
    await expect(runAgentOnce({ agentKey: 'crash1', work: work(done), load: s.load, save: s.save, silent: false, now })).rejects.toThrow('app stopped');
    const rerun = store(undefined, s.peek());
    const outcome = await runAgentOnce({ agentKey: 'crash1', work: work(done), load: rerun.load, save: rerun.save, silent: false, now });
    expect(done).toEqual(['a', 'b', 'c']);
    expect(outcome).toMatchObject({ status: 'done', handled: 2 });
  });

  it('reports an item as possibly done, and does not send it again, when the app stops while it is being handled', async () => {
    // Stopping at save 4: b was handled but its finish was not saved, so b is still marked in flight.
    const s = store(4);
    const done: string[] = [];
    await expect(runAgentOnce({ agentKey: 'crash2', work: work(done), load: s.load, save: s.save, silent: false, now })).rejects.toThrow('app stopped');
    const rerun = store(undefined, s.peek());
    const outcome = await runAgentOnce({ agentKey: 'crash2', work: work(done), load: rerun.load, save: rerun.save, silent: false, now });
    expect(done.filter((id) => id === 'b')).toHaveLength(1);
    expect(outcome).toMatchObject({ status: 'done', interrupted: ['Invoice B'] });
  });

  it('stops itself after three failures in a row, and says why', async () => {
    const s = store();
    const outcome = await runAgentOnce({ agentKey: 'fail', work: work([], ['a', 'b', 'c']), load: s.load, save: s.save, silent: false, now });
    expect(FAILURE_LIMIT).toBe(3);
    expect(outcome).toMatchObject({ status: 'stopped', reason: expect.stringContaining('3 failures in a row') });
    const later = await runAgentOnce({ agentKey: 'fail', work: work([]), load: s.load, save: s.save, silent: false, now });
    expect(later).toMatchObject({ status: 'stopped' });
  });

  it('never runs twice at once for one agent', async () => {
    const s = store();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const slow: AgentWork = { listItems: async () => [items[0] as AgentItem], handle: async () => { await gate; return 'done'; } };
    const first = runAgentOnce({ agentKey: 'twice', work: slow, load: s.load, save: s.save, silent: false, now });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(runningCount()).toBe(1);
    const second = await runAgentOnce({ agentKey: 'twice', work: slow, load: s.load, save: s.save, silent: false, now });
    expect(second).toEqual({ status: 'busy' });
    release();
    expect(await first).toMatchObject({ status: 'done' });
  });

  describe('as a job', () => {
    let folder = '';
    beforeAll(async () => {
      folder = await mkdtemp(path.join(os.tmpdir(), 'agent-run-'));
      process.env.CODOPTIC_STATE_DIR = folder;
    });
    afterAll(async () => {
      delete process.env.CODOPTIC_STATE_DIR;
      await rm(folder, { recursive: true, force: true });
    });

    it('runs through the job body and keeps its memory in the Tic folder', async () => {
      const done: string[] = [];
      const spec = agentJobSpec({ ticId: 'tic-jobs', agentName: 'Invoice totals', work: work(done), silent: false, now: () => now });
      const noop = { signal: new AbortController().signal, progress: async () => undefined, trail: async () => undefined };
      expect(await spec.run(noop)).toEqual({ state: 'done', summary: '3 handled, 0 failed.' });
      expect(await spec.run(noop)).toEqual({ state: 'done', summary: 'Nothing new since the last run.' });
      expect(done).toEqual(['a', 'b', 'c']);
    });
  });
});
