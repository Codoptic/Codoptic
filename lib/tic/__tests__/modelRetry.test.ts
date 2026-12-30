import { describe, expect, it, vi } from 'vitest';

const attempts: Array<() => AsyncGenerator<unknown>> = [];

vi.mock('@/lib/agent/providers', () => ({
  chatTurnWithToolsStream: () => {
    const next = attempts.shift();
    if (!next) throw new Error('no attempt scripted');
    return next();
  },
}));

async function* broken(words: string, error: Error): AsyncGenerator<unknown> {
  yield { type: 'text_delta', delta: words };
  throw error;
}

async function* whole(words: string): AsyncGenerator<unknown> {
  yield { type: 'text_delta', delta: words };
  yield { type: 'final', turn: { text: words, toolCalls: [], stopReason: 'end_turn' } };
}

describe('Tic model replies', () => {
  it('asks again after a transient failure that came after words, and takes the old words off the screen', async () => {
    const { ticModel } = await import('../model');
    attempts.push(() => broken('The answer is in the midd', Object.assign(new Error('stream reset'), { status: 502 })), () => whole('The answer is in the middle.'));
    const shown: string[] = [];
    const retries = vi.fn();
    const model = ticModel({
      local: async () => null,
      cloud: () => ({ id: 'freerouter', model: 'm', apiKey: '' }),
      onDelta: (delta) => shown.push(delta),
      onRetry: retries,
    });
    const turn = await model([{ role: 'user', content: 'hi' }], [], { private: false });
    expect(turn.text).toBe('The answer is in the middle.');
    expect(retries).toHaveBeenCalledTimes(1);
    expect(shown).toEqual(['The answer is in the midd', 'The answer is in the middle.']);
  }, 10_000);

  it('does not ask again for a failure that is not transient', async () => {
    const { ticModel } = await import('../model');
    attempts.push(() => broken('Partly', Object.assign(new Error('bad request'), { status: 400 })));
    const retries = vi.fn();
    const model = ticModel({ local: async () => null, cloud: () => ({ id: 'freerouter', model: 'm', apiKey: '' }), onRetry: retries });
    await expect(model([{ role: 'user', content: 'hi' }], [], { private: false })).rejects.toThrow('bad request');
    expect(retries).not.toHaveBeenCalled();
  });
});
