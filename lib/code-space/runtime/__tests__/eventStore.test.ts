import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { JsonlEventStore, redactEventPayloadForTest } from '../eventStore';
import { createAgentEvent } from '../events';

let tmpDir: string | null = null;

afterEach(async () => {
  if (tmpDir) {
    await rm(tmpDir, { recursive: true, force: true });
    tmpDir = null;
  }
});

describe('JsonlEventStore', () => {
  it('persists and replays run events in sequence order', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-code-space-events-'));
    const store = new JsonlEventStore(tmpDir);

    await store.append(createAgentEvent({ type: 'run.created', runId: 'run-1', payload: { index: 1 } }));
    await store.append(createAgentEvent({ type: 'run.started', runId: 'run-1', payload: { index: 2 } }));

    const events = await store.list('run-1');
    expect(events.map((event) => event.type)).toEqual(['run.created', 'run.started']);
    expect(events.map((event) => event.sequence)).toEqual([1, 2]);
  });

  it('replays only events after Last-Event-ID', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-code-space-events-'));
    const store = new JsonlEventStore(tmpDir);
    await store.append(createAgentEvent({ type: 'run.created', runId: 'run-2', payload: { index: 1 } }));
    await store.append(createAgentEvent({ type: 'run.started', runId: 'run-2', payload: { index: 2 } }));
    const stream = store.stream('run-2', undefined, '1');
    const reader = stream.getReader();
    const first = await reader.read();
    const text = new TextDecoder().decode(first.value);
    expect(text).toContain('id: 2');
    expect(text).not.toContain('"index":1');
    reader.releaseLock();
  });

  it('redacts secret-like payload keys and values before persistence', async () => {
    expect(
      redactEventPayloadForTest({
        apiKey: 'sk-test-secret-value',
        nested: { token: 'ghp_abcdefghijklmnopqrstuvwxyz' },
        safe: 'visible',
      }),
    ).toEqual({
      apiKey: '[REDACTED]',
      nested: { token: '[REDACTED]' },
      safe: 'visible',
    });
  });
});


describe('event redaction keeps counts', () => {
  it('leaves numeric token counts visible but redacts string tokens', () => {
    const out = redactEventPayloadForTest({ inputTokens: 1200, outputTokens: 40, accessToken: 'abc' }) as Record<string, unknown>;
    expect(out.inputTokens).toBe(1200);
    expect(out.outputTokens).toBe(40);
    expect(out.accessToken).toBe('[REDACTED]');
  });
});

describe('JsonlEventStore keep-alive', () => {
  it('sends a comment frame while a run is quiet and stops after the client leaves', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-code-space-events-'));
    const store = new JsonlEventStore(tmpDir);
    await store.append(createAgentEvent({ type: 'run.created', runId: 'run-ka', payload: {} }));
    const { vi } = await import('vitest');
    vi.useFakeTimers();
    try {
      const abort = new AbortController();
      const reader = store.stream('run-ka', abort.signal).getReader();
      const decoder = new TextDecoder();
      const first = decoder.decode((await reader.read()).value);
      expect(first).toContain('run.created');
      await vi.advanceTimersByTimeAsync(15_000);
      expect(decoder.decode((await reader.read()).value)).toBe(': ping\n\n');
      abort.abort();
      await vi.advanceTimersByTimeAsync(60_000);
      expect((await reader.read()).done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
