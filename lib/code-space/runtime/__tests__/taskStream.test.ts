import { describe, expect, it } from 'vitest';
import { streamTaskDetail, wantsTaskStream } from '../taskStream';

describe('task conversation stream', () => {
  it('asks for a stream from the query or the Accept header', () => {
    expect(wantsTaskStream(new Request('http://x/tasks?task=h1&stream=1'))).toBe(true);
    expect(wantsTaskStream(new Request('http://x/tasks?task=h1', { headers: { accept: 'text/event-stream' } }))).toBe(true);
    expect(wantsTaskStream(new Request('http://x/tasks?task=h1'))).toBe(false);
  });

  it('sends the first snapshot as an event, then ends when the task is gone', async () => {
    let n = 0;
    const abort = new AbortController();
    const response = streamTaskDetail(new Request('http://x/tasks?task=h1&stream=1', { signal: abort.signal }), async () => {
      n += 1;
      return n === 1 ? { steps: [{ kind: 'said', text: 'Reading.' }] } : null;
    });
    expect(response.headers.get('content-type')).toMatch(/text\/event-stream/);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    for (let i = 0; i < 8 && !text.includes('event: gone'); i += 1) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
    }
    abort.abort();
    expect(text).toContain('Reading.');
    expect(text).toContain('event: gone');
  });

  it('sends a new snapshot as soon as the watcher says the task changed', async () => {
    let text = 'Reading.';
    let notify: (() => void) | undefined;
    const abort = new AbortController();
    const response = streamTaskDetail(
      new Request('http://x/tasks?task=h1&stream=1', { signal: abort.signal }),
      async () => ({ steps: [{ kind: 'said', text }] }),
      (tick) => {
        notify = tick;
        return () => undefined;
      },
    );
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let seen = '';
    const until = async (part: string) => {
      for (let i = 0; i < 20 && !seen.includes(part); i += 1) {
        const chunk = await reader.read();
        if (chunk.done) break;
        seen += decoder.decode(chunk.value, { stream: true });
      }
    };
    await until('Reading.');
    text = 'Still reading.';
    notify?.();
    await until('Still reading.');
    abort.abort();
    expect(seen).toContain('Still reading.');
  });
});
