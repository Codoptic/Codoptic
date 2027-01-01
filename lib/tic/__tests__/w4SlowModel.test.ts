/** A slow model on this Mac is said to be slow after a minute; one that has stopped for good is given up. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ticModel, SLOW_WORDS, StalledModel, LOCAL_FIRST_WORD_MS } from '../model';
import type { ProviderSession } from '@/lib/agent/providers';

const script = vi.hoisted(() => ({ run: null as null | ((signal: AbortSignal) => AsyncGenerator<unknown>) }));
vi.mock('@/lib/agent/providers', async (original) => ({
  ...(await original<typeof import('@/lib/agent/providers')>()),
  chatTurnWithToolsStream: (_session: unknown, _messages: unknown, _tools: unknown, options: { signal: AbortSignal }) => script.run!(options.signal),
}));

const session: ProviderSession = { id: 'local', model: 'local-model', endpoint: 'http://127.0.0.1:9/v1', apiKey: '', thinking: false };
const MINUTE = 60_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

/** Resolves after `ms` on the fake clock; the test moves the clock. */
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function* hung(signal: AbortSignal): AsyncGenerator<unknown> {
  await new Promise<void>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
  yield undefined;
}

describe('a reply from a model on this Mac', () => {
  it('that has stopped sending words is given up, and the person is told it was slow first', async () => {
    script.run = hung;
    const slow: boolean[] = [];
    const model = ticModel({ local: async () => session, cloud: () => session, onSlow: (value) => slow.push(value) });
    const outcome = model([{ role: 'user', content: 'hi' }], [], { private: true }).then((value) => ({ value }), (error: unknown) => ({ error }));
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(slow).toEqual([true]);
    await vi.advanceTimersByTimeAsync(LOCAL_FIRST_WORD_MS);
    const result = await outcome;
    expect(result).toEqual({ error: expect.any(StalledModel) });
    expect(slow).toEqual([true, false]);
  });

  it('that is slow but keeps going is not given up, and the slow note clears when words come', async () => {
    script.run = async function* slowWorking(): AsyncGenerator<unknown> {
      await wait(4 * MINUTE);
      yield { type: 'text_delta', delta: 'Hello' };
      await wait(90_000);
      yield { type: 'final', turn: { text: 'Hello there.', toolCalls: [], stopReason: 'end_turn' } };
    };
    const slow: boolean[] = [];
    const model = ticModel({ local: async () => session, cloud: () => session, onSlow: (value) => slow.push(value) });
    const outcome = model([{ role: 'user', content: 'hi' }], [], { private: true }).then((value) => ({ value }), (error: unknown) => ({ error }));
    await vi.advanceTimersByTimeAsync(6 * MINUTE);
    expect(await outcome).toEqual({ value: expect.objectContaining({ text: 'Hello there.' }) });
    expect(slow).toEqual([true, false]);
  });

  it('shows the slow words exactly as the chat will say them', () => {
    expect(SLOW_WORDS).toBe('Still working on it on this Mac. It is slow here, so this can take a few minutes.');
  });
});
