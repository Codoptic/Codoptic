import { describe, expect, it, vi } from 'vitest';
import { MODEL_CALL_REQUESTS } from '../providers/requestBudget';

// The stream attempt and the non-stream retries of one model call share one budget of requests (audit tool-loop F7; now 12, see requestBudget.ts).
// A provider that fails every time is driven through chatTurnWithToolsStream, and the attempts it receives are counted.

const calls = { stream: 0, turn: 0 };

vi.mock('../providers/openai', () => ({
  OpenAIProvider: class {
    readonly id = 'openai';
    async *chatWithToolsStream() {
      calls.stream += 1;
      throw Object.assign(new Error('500 upstream error'), { status: 500 });
    }
    async chatWithTools() {
      calls.turn += 1;
      throw Object.assign(new Error('500 upstream error'), { status: 500 });
    }
  },
}));

describe('one budget per model call (F7)', () => {
  it('makes twelve requests in all: one stream attempt and eleven non-stream retries', async () => {
    vi.useFakeTimers();
    try {
      const { chatTurnWithToolsStream } = await import('../providers');
      const session = { id: 'openai', model: 'test-model', apiKey: 'k', endpoint: undefined } as never;
      const drain = async () => {
        for await (const event of chatTurnWithToolsStream(session, [{ role: 'user', content: 'hi' }] as never, [], { toolChoice: 'auto' })) {
          void event;
        }
      };
      // The backoff waits are fake time: advance past the whole schedule so every retry runs.
      const outcome = drain().then(() => null, (error: unknown) => error);
      await vi.advanceTimersByTimeAsync(30 * 60_000);
      const error = await outcome;
      expect(String((error as Error)?.message)).toMatch(/500/);
      expect(calls.stream).toBe(1);
      expect(calls.stream + calls.turn).toBe(MODEL_CALL_REQUESTS);
    } finally {
      vi.useRealTimers();
    }
  });
});
