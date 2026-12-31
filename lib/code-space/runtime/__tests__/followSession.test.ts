import { beforeEach, describe, expect, it, vi } from 'vitest';

const live = new Set<string>();
const list = vi.fn(async () => [] as Array<{ runId: string; sessionId: string }>);
const last = vi.fn(async (_session: string): Promise<string | null> => null);
const carryOn = vi.fn(async (_session: string, _run: string, _words: string) => ({ ok: true as const, runId: 'run:next' }));
const queue = vi.fn((_run: string, text: string, _how: string) => ({ text }));
const emit = vi.fn(async (_event: unknown) => undefined);
vi.mock('../runIndex', () => ({ listRunRecords: () => list() }));
vi.mock('../runMessages', () => ({ isRunLive: (id: string) => live.has(id) }));
vi.mock('../sessionContinuation', () => ({ latestContinuation: (id: string) => last(id), continueSession: (a: string, b: string, c: string) => carryOn(a, b, c) }));
vi.mock('../steerQueue', () => ({ enqueueSteer: (a: string, b: string, c: string) => queue(a, b, c) }));
vi.mock('../eventStore', () => ({ getEventStore: () => ({ emit }) }));
import { followSession } from '../followSession';

beforeEach(() => {
  live.clear();
  vi.clearAllMocks();
});

describe('followSession', () => {
  it('leaves a conversation with no run to be started', async () => {
    expect(await followSession('s1', 'hello')).toBeNull();
    expect(carryOn).not.toHaveBeenCalled();
  });

  it('gives the words to a run that is still working, and starts no second one', async () => {
    live.add('run:1');
    list.mockResolvedValueOnce([{ runId: 'run:1', sessionId: 's1' }]);
    expect(await followSession('s1', 'also the readme')).toEqual({ ok: true, runId: 'run:1' });
    expect(queue).toHaveBeenCalledWith('run:1', 'also the readme', 'queue');
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'user.steering', runId: 'run:1' }));
    expect(carryOn).not.toHaveBeenCalled();
  });

  it('carries an ended conversation on from its last run, with what was said', async () => {
    list.mockResolvedValueOnce([{ runId: 'run:1', sessionId: 's1' }]);
    last.mockResolvedValueOnce('run:1');
    expect(await followSession('s1', 'now the tests')).toEqual({ ok: true, runId: 'run:next' });
    expect(carryOn).toHaveBeenCalledWith('s1', 'run:1', 'now the tests');
  });

  it('says so when the conversation cannot be carried on, and never starts it with an empty memory', async () => {
    list.mockResolvedValueOnce([{ runId: 'run:1', sessionId: 's1' }]);
    expect(await followSession('s1', 'go on')).toMatchObject({ ok: false, reason: 'gone' });
  });
});
