import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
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
      // scan: fixture. The values below are fake test literals for the redaction check, not credentials.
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

describe('event stream hands over history and live events without a gap (audit CL-4)', () => {
  it('delivers every event appended while the stream is starting', async () => {
    const dir = await mkdtemp(path.join(process.cwd(), '.tmp-code-space-events-'));
    try {
      const store = new JsonlEventStore(dir);
      await store.append(createAgentEvent({ type: 'run.created', runId: 'run-gap', payload: { index: 0 } }));
      const stream = store.stream('run-gap');
      const reader = stream.getReader();
      // Appends that race with the stream's history read.
      const appends = Array.from({ length: 5 }, (_, index) =>
        store.append(createAgentEvent({ type: 'run.started', runId: 'run-gap', payload: { index: index + 1 } })),
      );
      await Promise.all(appends);
      const decoder = new TextDecoder();
      let text = '';
      // Read until all six frames (1 history + 5 racing appends) have arrived.
      while ((text.match(/^id: /gm) ?? []).length < 6) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += decoder.decode(chunk.value);
      }
      await reader.cancel();
      for (let index = 1; index <= 5; index += 1) expect(text).toMatch(new RegExp(`"index":${index}\\b|index\\\\?":${index}\\b`));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('event store reads past a truncated line (audit CL-6)', () => {
  it('returns the complete events when the last line was cut short', async () => {
    const dir = await mkdtemp(path.join(process.cwd(), '.tmp-code-space-events-'));
    try {
      const store = new JsonlEventStore(dir);
      await store.append(createAgentEvent({ type: 'run.created', runId: 'run-cut', payload: { index: 1 } }));
      await store.append(createAgentEvent({ type: 'run.started', runId: 'run-cut', payload: { index: 2 } }));
      const { readdir, appendFile } = await import('node:fs/promises');
      const file = (await readdir(dir, { recursive: true })).map(String).find((name) => name.endsWith('.jsonl'));
      expect(file).toBeTruthy();
      await appendFile(path.join(dir, file!), '{"id":"event:cut","seq');
      const events = await store.list('run-cut');
      expect(events.map((event) => event.type)).toEqual(['run.created', 'run.started']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('gives concurrent appends on a cold cache distinct sequence numbers (audit CL-7)', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'cl7-'));
    try {
      const store = new JsonlEventStore(dir);
      const stored = await Promise.all(
        Array.from({ length: 20 }, (_, index) => store.emit({ type: 'run.created', runId: 'run-cold', payload: { index } })),
      );
      const sequences = stored.map((event) => event.sequence).sort((a, b) => a - b);
      expect(sequences).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
