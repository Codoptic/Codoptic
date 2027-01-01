// Round six review, point 4. While a call sends no progress, its line says which server it waits for and for how long.
// The name is the config's; the server's own words are never used for it.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { invokeMcp } from '../tools/integrationTools';
import type { CodeAgentContext } from '../tools/context';
import type { ToolCall } from '@/lib/agent/providers';
import { waitingWords, WAIT_NOTE_MS } from '../mcp/waiting';

afterEach(() => vi.useRealTimers());

const call = { id: 'c1', name: 'mcp__docs__slow', input: {} } as unknown as ToolCall;

describe('the waiting words', () => {
  it('say the server name and the time so far, in seconds or minutes', () => {
    expect(waitingWords('docs', 20_000)).toBe('Waiting for docs · 20 s so far');
    expect(waitingWords('docs', 200_000)).toBe('Waiting for docs · 3 min 20 s so far');
    expect(WAIT_NOTE_MS).toBe(20_000);
  });
});

describe('a call with no progress shows its waiting line', () => {
  it('after 20 seconds of silence, the run is told which server it waits for and how long', async () => {
    vi.useFakeTimers();
    const emitted: Array<[string, Record<string, unknown>]> = [];
    let finish!: (value: unknown) => void;
    const ctx = {
      runId: 'run-wait',
      mcp: { invoke: () => new Promise((resolve) => (finish = resolve)) },
      emitRuntime: async (type: string, payload: Record<string, unknown>) => {
        emitted.push([type, payload]);
      },
    } as unknown as CodeAgentContext;
    const pending = invokeMcp({} as never, call, ctx, 600_000);
    await vi.advanceTimersByTimeAsync(WAIT_NOTE_MS);
    expect(emitted.at(-1)).toEqual(['mcp.call.progress', { toolCallId: 'c1', tool: 'mcp__docs__slow', message: 'Waiting for docs · 20 s so far' }]);
    finish({ text: 'ok', isError: false });
    await pending;
  });

  it('a server that sent progress recently gets no waiting line over its own words', async () => {
    vi.useFakeTimers();
    const emitted: Array<[string, Record<string, unknown>]> = [];
    let finish!: (value: unknown) => void;
    const ctx = {
      runId: 'run-wait',
      mcp: {
        invoke: (_n: string, _a: unknown, options: { onProgress?: (report: unknown) => void }) => {
          setTimeout(() => options.onProgress?.({ message: 'indexing' }), 15_000);
          return new Promise((resolve) => (finish = resolve));
        },
      },
      emitRuntime: async (type: string, payload: Record<string, unknown>) => {
        emitted.push([type, payload]);
      },
    } as unknown as CodeAgentContext;
    const pending = invokeMcp({} as never, call, ctx, 600_000);
    await vi.advanceTimersByTimeAsync(WAIT_NOTE_MS);
    expect(emitted.some(([, payload]) => typeof payload.message === 'string' && payload.message.startsWith('Waiting for'))).toBe(false);
    finish({ text: 'ok', isError: false });
    await pending;
  });
});
