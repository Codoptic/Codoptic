import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { promises as fsPromises } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { redactSecretText } from '@/lib/security/secrets';
import { JsonlEventStore, lastSequenceInFile, redactEventPayloadForTest, storesUnchanged } from '../eventStore';
import { createAgentEvent } from '../events';

let tmpDir: string | null = null;

afterEach(async () => {
  if (tmpDir) {
    await rm(tmpDir, { recursive: true, force: true });
    tmpDir = null;
  }
});

describe('the last sequence of a run (QA M10, L6)', () => {
  const line = (sequence: number, filler = '') => `${JSON.stringify({ type: 'run.started', sequence, createdAt: sequence, payload: { filler } })}\n`;

  it('is read from the end of the file, so a long run is not read in full to append one event', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-code-space-events-'));
    const file = path.join(tmpDir, 'run.jsonl');
    let body = '';
    for (let i = 1; i <= 3000; i += 1) body += line(i, 'x'.repeat(200));
    await writeFile(file, body);
    const reads: Array<number | undefined> = [];
    const realOpen = fsPromises.open.bind(fsPromises);
    const spy = vi.spyOn(fsPromises, 'open').mockImplementation(async (...args) => {
      const handle = await realOpen(...(args as Parameters<typeof realOpen>));
      const realRead = handle.read.bind(handle) as (...inner: unknown[]) => Promise<{ bytesRead: number }>;
      (handle as unknown as { read: typeof realRead }).read = async (...inner: unknown[]) => {
        const result = await realRead(...inner);
        reads.push(result.bytesRead);
        return result;
      };
      return handle;
    });
    try {
      expect(await lastSequenceInFile(file)).toBe(3000);
    } finally {
      spy.mockRestore();
    }
    expect(reads.reduce<number>((sum, bytes) => sum + (bytes ?? 0), 0)).toBeLessThan(200_000);
  });

  it('skips a torn last line, finds an event bigger than the tail, and is 0 for a missing or empty file', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-code-space-events-'));
    const file = path.join(tmpDir, 'run.jsonl');
    await writeFile(file, `${line(1)}${line(2)}{"type":"run.sta`);
    expect(await lastSequenceInFile(file)).toBe(2);
    await writeFile(file, `${line(1)}${line(2, 'y'.repeat(300_000))}`);
    expect(await lastSequenceInFile(file)).toBe(2);
    await writeFile(file, '');
    expect(await lastSequenceInFile(file)).toBe(0);
    expect(await lastSequenceInFile(path.join(tmpDir, 'none.jsonl'))).toBe(0);
  });

  it('does not move the counter when the write fails, so there is no gap', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-code-space-events-'));
    const store = new JsonlEventStore(tmpDir);
    await store.append(createAgentEvent({ type: 'run.created', runId: 'run-gap', payload: {} }));
    const spy = vi.spyOn(fsPromises, 'appendFile').mockRejectedValueOnce(new Error('disk full'));
    await expect(store.append(createAgentEvent({ type: 'run.started', runId: 'run-gap', payload: {} }))).rejects.toThrow('disk full');
    spy.mockRestore();
    const next = await store.append(createAgentEvent({ type: 'run.started', runId: 'run-gap', payload: {} }));
    expect(next.sequence).toBe(2);
    expect((await store.list('run-gap')).map((event) => event.sequence)).toEqual([1, 2]);
    await appendFile(path.join(tmpDir, 'unused'), '').catch(() => undefined);
  });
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

  it('hides a key inside a text and keeps the words around it', () => {
    const kept = 'Build the task-management-system, then run npm test.';
    expect(storesUnchanged(kept)).toBe(true);
    expect(redactSecretText('Read `API_KEY=sk-test-1234567890abcdef` from config, then test.')).toBe('Read `API_KEY=[REDACTED]` from config, then test.');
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

describe('a Last-Event-ID that is not a sequence number (QA2 F2)', () => {
  // Number('abc') is NaN, and `sequence > NaN` is false: the whole history was skipped and the client got nothing it had missed.
  it.each(['abc', '', '-3', '1e9', '2.5', ' ', 'NaN', 'Infinity', '9007199254740993'])('replays the whole history for %j', async (value) => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-code-space-events-'));
    const store = new JsonlEventStore(tmpDir);
    await store.append(createAgentEvent({ type: 'run.created', runId: 'run-bad-id', payload: { index: 1 } }));
    await store.append(createAgentEvent({ type: 'run.started', runId: 'run-bad-id', payload: { index: 2 } }));
    const reader = store.stream('run-bad-id', undefined, value).getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('"index":1');
    await reader.cancel();
  });
});

describe('a long run is stored in segments (QA pass 1 M10, F9)', () => {
  const emit = (store: JsonlEventStore, index: number) =>
    store.emit({ type: 'tool.completed', runId: 'run:seg', payload: { index, filler: 'x'.repeat(300) } });

  it('seals the active file once it is big enough, and sequences run on without a gap', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-code-space-events-'));
    const store = new JsonlEventStore(tmpDir, { segmentBytes: 4_000 });
    const sequences: number[] = [];
    for (let index = 0; index < 60; index += 1) sequences.push((await emit(store, index)).sequence);
    expect(sequences).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
    const { readdir } = await import('node:fs/promises');
    const names = await readdir(tmpDir);
    expect(names.filter((name) => /\.seg-\d+\.jsonl$/.test(name)).length).toBeGreaterThanOrEqual(3);
    const all = await store.list('run:seg');
    expect(all.map((event) => event.sequence)).toEqual(sequences);
  });

  it('lists only what comes after a sequence, without reading the sealed segments before it', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-code-space-events-'));
    const store = new JsonlEventStore(tmpDir, { segmentBytes: 4_000 });
    for (let index = 0; index < 60; index += 1) await emit(store, index);
    const opened: string[] = [];
    const realReadFile = fsPromises.readFile.bind(fsPromises);
    const spy = vi.spyOn(fsPromises, 'readFile').mockImplementation(((file: unknown, ...rest: unknown[]) => {
      opened.push(String(file));
      return (realReadFile as (...args: unknown[]) => Promise<unknown>)(file, ...rest);
    }) as typeof fsPromises.readFile);
    try {
      const tail = await store.list('run:seg', 55);
      expect(tail.map((event) => event.sequence)).toEqual([56, 57, 58, 59, 60]);
      expect(opened.filter((file) => file.includes('.seg-')).length).toBeLessThan(
        (await (await import('node:fs/promises')).readdir(tmpDir)).filter((name) => name.includes('.seg-')).length,
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('a second store (a restart) carries on from the last sequence, also when the active file is empty', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-code-space-events-'));
    const first = new JsonlEventStore(tmpDir, { segmentBytes: 4_000 });
    for (let index = 0; index < 30; index += 1) await emit(first, index);
    // Force an empty active file by sealing it: write until just rotated is hard to time, so remove the active file instead.
    const { rm: remove } = await import('node:fs/promises');
    await remove(path.join(tmpDir, `${encodeURIComponent('run:seg')}.jsonl`), { force: true });
    const second = new JsonlEventStore(tmpDir, { segmentBytes: 4_000 });
    const next = await emit(second, 99);
    const sealedLast = Math.max(...(await (await import('node:fs/promises')).readdir(tmpDir)).map((name) => Number(/\.seg-(\d+)\.jsonl$/.exec(name)?.[1] ?? 0)));
    expect(next.sequence).toBe(sealedLast + 1);
  });

  it('a reconnecting stream gets what it missed, across a segment boundary, and nothing it already has', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-code-space-events-'));
    const store = new JsonlEventStore(tmpDir, { segmentBytes: 4_000 });
    for (let index = 0; index < 40; index += 1) await emit(store, index);
    const controller = new AbortController();
    const reader = store.stream('run:seg', controller.signal, '10').getReader();
    const seen: number[] = [];
    const decoder = new TextDecoder();
    while (seen.length < 30) {
      const { value, done } = await reader.read();
      if (done) break;
      for (const match of decoder.decode(value).matchAll(/^id: (\d+)$/gm)) seen.push(Number(match[1]));
    }
    controller.abort();
    expect(seen.slice(0, 30)).toEqual(Array.from({ length: 30 }, (_, i) => i + 11));
  });
});
