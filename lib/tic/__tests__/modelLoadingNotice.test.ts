// @vitest-environment node
/** A first reply that waits for the model on this Mac says so, rather than only that Tic is thinking. */
import { describe, expect, it, vi } from 'vitest';
import { endTurn, liveOf, setWaiting, startTurn } from '../live';
import { ensureLocalModel } from '../localServer';

vi.mock('@/lib/agent/freerouter/localServer', () => ({ answers: async () => false, childEnvironment: () => ({}) }));

describe('a model that has to be started', () => {
  it('is announced, and only when there is one to start', async () => {
    const onStart = vi.fn();
    expect(await ensureLocalModel(() => null, onStart)).toBe(false);
    expect(onStart).not.toHaveBeenCalled();
  });

  it('shows on the running reply and goes when it is cleared', () => {
    const turn = startTurn('tic_wait', 'mac');
    setWaiting('tic_wait', 'Loading the model.');
    expect(liveOf('tic_wait')?.waiting).toBe('Loading the model.');
    setWaiting('tic_wait');
    expect(liveOf('tic_wait')?.waiting).toBeUndefined();
    endTurn('tic_wait', turn, 'done');
  });
});
