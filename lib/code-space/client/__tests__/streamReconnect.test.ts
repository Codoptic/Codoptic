import { describe, expect, it, vi } from 'vitest';
import { backoffDelayMs, streamWithReconnect, type StreamConnectionState } from '../streamReconnect';

function sseResponse(chunks: string[], opts: { failAfter?: boolean; hang?: boolean } = {}): Response {
  const encoder = new TextEncoder();
  const queue = [...chunks];
  // error() discards queued chunks, so deliver them through pull() and fail only once they are read.
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = queue.shift();
      if (next !== undefined) {
        controller.enqueue(encoder.encode(next));
        return;
      }
      if (opts.failAfter) controller.error(new Error('network down'));
      else if (!opts.hang) controller.close();
    },
  });
  return new Response(body, { status: 200 });
}

const noSleep = async () => undefined;

function harness(overrides: Partial<Parameters<typeof streamWithReconnect>[0]> = {}) {
  const events: Array<{ data: unknown; source: string }> = [];
  const states: StreamConnectionState[] = [];
  let terminal = false;
  const resumeIds: Array<string | null> = [];
  const options = {
    openInitial: async () => sseResponse(['id: 1\ndata: {"n":1}\n\n'], { failAfter: true }),
    openResume: async (id: string | null) => {
      resumeIds.push(id);
      return sseResponse(['id: 2\ndata: {"n":2}\n\n', 'id: 3\ndata: {"type":"done"}\n\n']);
    },
    canResume: () => true,
    onEvent: (data: unknown, _frame: unknown, source: 'initial' | 'resume') => {
      events.push({ data, source });
      if ((data as { type?: string }).type === 'done') terminal = true;
    },
    isTerminal: () => terminal,
    onConnectionState: (s: StreamConnectionState) => states.push(s),
    signal: new AbortController().signal,
    sleep: noSleep,
    random: () => 0.5,
    ...overrides,
  };
  return { options, events, states, resumeIds, setTerminal: () => (terminal = true) };
}

describe('backoffDelayMs', () => {
  it('grows exponentially with jitter and is capped', () => {
    const policy = { maxAttempts: 5, baseDelayMs: 500, maxDelayMs: 4000 };
    expect(backoffDelayMs(1, policy, () => 1)).toBe(500);
    expect(backoffDelayMs(2, policy, () => 1)).toBe(1000);
    expect(backoffDelayMs(3, policy, () => 1)).toBe(2000);
    expect(backoffDelayMs(10, policy, () => 1)).toBe(4000);
    expect(backoffDelayMs(3, policy, () => 0)).toBe(0);
  });
});

describe('streamWithReconnect', () => {
  it('does not reconnect when the stream ends with a terminal event', async () => {
    const h = harness({ openInitial: async () => sseResponse(['id: 1\ndata: {"type":"done"}\n\n']) });
    const result = await streamWithReconnect(h.options);
    expect(result.outcome).toBe('terminal');
    expect(h.resumeIds).toEqual([]);
  });

  it('resumes after a drop with the last event id and replays only newer events', async () => {
    const h = harness();
    const result = await streamWithReconnect(h.options);
    expect(h.resumeIds).toEqual(['1']);
    expect(h.events.map((e) => [e.source, (e.data as { n?: number }).n ?? 'done'])).toEqual([
      ['initial', 1],
      ['resume', 2],
      ['resume', 'done'],
    ]);
    expect(result).toMatchObject({ outcome: 'terminal', lastEventId: '3', reconnectAttempts: 1 });
    expect(h.states[0]).toMatchObject({ kind: 'reconnecting', attempt: 1 });
    expect(h.states.at(-1)).toEqual({ kind: 'live' });
  });

  it('gives up after the retry budget and reports resume_failed', async () => {
    const openResume = vi.fn(async () => {
      throw new Error('connection refused');
    });
    const h = harness({ openResume, policy: { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 1 } });
    const result = await streamWithReconnect(h.options);
    expect(result.outcome).toBe('resume_failed');
    expect(openResume).toHaveBeenCalledTimes(3);
    expect((result.lastError as Error).message).toBe('connection refused');
  });

  it('resets the budget when a resumed connection makes progress', async () => {
    let call = 0;
    const openResume = vi.fn(async () => {
      call += 1;
      if (call < 4) return sseResponse([`id: ${call + 1}\ndata: {"n":${call + 1}}\n\n`], { failAfter: true });
      return sseResponse(['id: 9\ndata: {"type":"done"}\n\n']);
    });
    const h = harness({ openResume, policy: { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 1 } });
    const result = await streamWithReconnect(h.options);
    expect(result.outcome).toBe('terminal');
    expect(openResume).toHaveBeenCalledTimes(4);
  });

  it('does not retry a non-retryable HTTP status such as 404', async () => {
    const openResume = vi.fn(async () => new Response('nope', { status: 404 }));
    const h = harness({ openResume });
    const result = await streamWithReconnect(h.options);
    expect(result.outcome).toBe('resume_failed');
    expect(openResume).toHaveBeenCalledTimes(1);
  });

  it('retries a 503', async () => {
    let call = 0;
    const openResume = vi.fn(async () => {
      call += 1;
      return call === 1 ? new Response('busy', { status: 503 }) : sseResponse(['id: 4\ndata: {"type":"done"}\n\n']);
    });
    const result = await streamWithReconnect(harness({ openResume }).options);
    expect(result.outcome).toBe('terminal');
    expect(openResume).toHaveBeenCalledTimes(2);
  });

  it('reports ended_without_terminal when no run id is known to resume', async () => {
    const h = harness({ canResume: () => false, openInitial: async () => sseResponse(['data: {"n":1}\n\n']) });
    const result = await streamWithReconnect(h.options);
    expect(result.outcome).toBe('ended_without_terminal');
    expect(h.resumeIds).toEqual([]);
  });

  it('never retries the initial request', async () => {
    const openInitial = vi.fn(async () => {
      throw new Error('boom');
    });
    await expect(streamWithReconnect(harness({ openInitial }).options)).rejects.toThrow('boom');
    expect(openInitial).toHaveBeenCalledOnce();
  });

  it('propagates an abort during backoff', async () => {
    const controller = new AbortController();
    const h = harness({
      signal: controller.signal,
      sleep: async () => {
        controller.abort();
        const error = new Error('aborted');
        error.name = 'AbortError';
        throw error;
      },
    });
    await expect(streamWithReconnect(h.options)).rejects.toMatchObject({ name: 'AbortError' });
    expect(h.resumeIds).toEqual([]);
  });

  it('counts malformed frames across connections', async () => {
    const malformed: string[] = [];
    const h = harness({
      openInitial: async () => sseResponse(['data: {bad\n\n'], { failAfter: true }),
      onMalformed: (info) => malformed.push(info.raw),
    });
    const result = await streamWithReconnect(h.options);
    expect(malformed).toEqual(['{bad']);
    expect(result.malformedCount).toBe(1);
  });

  describe('resumeFirst (reattach after a page reload)', () => {
    it('skips the initial POST, resumes at once from the given cursor and stops at the terminal event', async () => {
      const h = harness({
        openInitial: undefined,
        resumeFirst: true,
        initialLastEventId: '5',
        openResume: async (id: string | null) => {
          h.resumeIds.push(id);
          return sseResponse(['id: 6\ndata: {"n":6}\n\n', 'id: 7\ndata: {"type":"done"}\n\n'], { hang: true });
        },
      });
      const result = await streamWithReconnect(h.options);
      expect(h.resumeIds).toEqual(['5']);
      expect(h.events.map((e) => e.source)).toEqual(['resume', 'resume']);
      expect(h.states).toEqual([{ kind: 'live' }]); // no "reconnecting" flash for the first attach
      expect(result).toMatchObject({ outcome: 'terminal', lastEventId: '7' });
    });

    it('a failing first attach counts against the retry budget like any resume', async () => {
      const open = vi.fn(async () => new Response('x', { status: 503 }));
      const h = harness({ openInitial: undefined, resumeFirst: true, openResume: open, policy: { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 1 } });
      const result = await streamWithReconnect(h.options);
      expect(result.outcome).toBe('resume_failed');
      expect(open).toHaveBeenCalledTimes(3);
    });
  });
});

describe('wake and offline handling', () => {
  it('retries at once when the browser wakes, instead of finishing a backoff that a sleeping laptop never completes', async () => {
    // The backoff timer never fires (the machine was asleep); the wake signal does.
    const { options, resumeIds } = harness({ sleep: () => new Promise<void>(() => undefined), waitForWake: async () => undefined });
    const result = await streamWithReconnect(options);
    expect(result.outcome).toBe('terminal');
    expect(resumeIds).toEqual(['1']);
  });

  it('pauses while offline without using up attempts, then resumes when the network is back', async () => {
    let offline = true;
    let waits = 0;
    const { options } = harness({
      policy: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 },
      isOffline: () => offline,
      waitForOnline: async () => {
        waits += 1;
        if (waits === 3) offline = false;
      },
    });
    const result = await streamWithReconnect(options);
    expect(waits).toBe(3);
    expect(result.outcome).toBe('terminal');
  });

  it('still gives up after the attempts when the network is up but the server is not answering', async () => {
    const { options } = harness({
      policy: { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 1 },
      isOffline: () => false,
      openResume: async () => {
        throw new Error('connection refused');
      },
    });
    const result = await streamWithReconnect(options);
    expect(result.outcome).toBe('resume_failed');
  });

  it('is more patient by default than a few seconds', async () => {
    const { DEFAULT_RECONNECT_POLICY } = await import('../streamReconnect');
    expect(DEFAULT_RECONNECT_POLICY.maxAttempts).toBeGreaterThanOrEqual(10);
    expect(DEFAULT_RECONNECT_POLICY.maxDelayMs).toBeGreaterThanOrEqual(15_000);
  });
});
