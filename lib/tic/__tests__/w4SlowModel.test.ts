/** A slow model on this Mac is said to be slow after a minute; one that has stopped for good is given up. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ticModel, SLOW_WORDS, StalledModel, LOCAL_FIRST_WORD_MS } from '../model';
import type { ProviderSession } from '@/lib/agent/providers';

const script = vi.hoisted(() => ({ run: null as null | ((signal: AbortSignal) => AsyncGenerator<unknown>), signal: null as AbortSignal | null }));
vi.mock('@/lib/agent/providers', async (original) => ({
  ...(await original<typeof import('@/lib/agent/providers')>()),
  chatTurnWithToolsStream: (_session: unknown, _messages: unknown, _tools: unknown, options: { signal: AbortSignal }) => {
    script.signal = options.signal;
    return script.run!(options.signal);
  },
}));

const session: ProviderSession = { id: 'local', model: 'local-model', endpoint: 'http://127.0.0.1:9/v1', apiKey: '', thinking: false };
const MINUTE = 60_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

/**
 * Resolves after `ms` on the fake clock; the test moves the clock. Like a real stream, it rejects when the caller aborts, so a
 * turn that gives up on a model is not carried on by a fake that ignores the signal.
 */
const wait = (ms: number) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    script.signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new Error('aborted'));
    }, { once: true });
  });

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

  it('whose first words come at seven minutes is not given up (streamed replies get eight)', async () => {
    script.run = async function* firstWordsLate(): AsyncGenerator<unknown> {
      await wait(7 * MINUTE);
      yield { type: 'text_delta', delta: 'Hi' };
      yield { type: 'final', turn: { text: 'Hi.', toolCalls: [], stopReason: 'end_turn' } };
    };
    const model = ticModel({ local: async () => session, cloud: () => session });
    const outcome = model([{ role: 'user', content: 'hi' }], [], { private: true }).then((value) => ({ value }), (error: unknown) => ({ error }));
    await vi.advanceTimersByTimeAsync(8 * MINUTE);
    expect(await outcome).toEqual({ value: expect.objectContaining({ text: 'Hi.' }) });
  });

  it('that pauses four minutes between words is not given up (streamed gap is five)', async () => {
    script.run = async function* pausing(): AsyncGenerator<unknown> {
      yield { type: 'text_delta', delta: 'One' };
      await wait(4 * MINUTE);
      yield { type: 'final', turn: { text: 'One.', toolCalls: [], stopReason: 'end_turn' } };
    };
    const model = ticModel({ local: async () => session, cloud: () => session });
    const outcome = model([{ role: 'user', content: 'hi' }], [], { private: true }).then((value) => ({ value }), (error: unknown) => ({ error }));
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(await outcome).toEqual({ value: expect.objectContaining({ text: 'One.' }) });
  });

  it('gathered whole, after a status that says so, is given the ten minutes it takes', async () => {
    script.run = async function* gathered(): AsyncGenerator<unknown> {
      yield { type: 'status', message: 'This server takes tool calls as JSON, so the reply comes all at once.' };
      await wait(9 * MINUTE);
      yield { type: 'text_delta', delta: 'All at once.' };
      yield { type: 'final', turn: { text: 'All at once.', toolCalls: [], stopReason: 'end_turn' } };
    };
    const model = ticModel({ local: async () => session, cloud: () => session });
    const outcome = model([{ role: 'user', content: 'hi' }], [], { private: true }).then((value) => ({ value }), (error: unknown) => ({ error }));
    await vi.advanceTimersByTimeAsync(9 * MINUTE + 1);
    expect(await outcome).toEqual({ value: expect.objectContaining({ text: 'All at once.' }) });
  });

  it('gathered and silent for ten minutes is given up', async () => {
    script.run = async function* gatheredHung(signal: AbortSignal): AsyncGenerator<unknown> {
      yield { type: 'status', message: 'This server takes tool calls as JSON, so the reply comes all at once.' };
      await new Promise<void>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
      yield undefined;
    };
    const model = ticModel({ local: async () => session, cloud: () => session });
    const outcome = model([{ role: 'user', content: 'hi' }], [], { private: true }).then((value) => ({ value }), (error: unknown) => ({ error }));
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(await outcome).toEqual({ error: expect.any(StalledModel) });
  });
});
