import { describe, expect, it } from 'vitest';
import { createSafeSseWriter } from '../safeSseWriter';

describe('createSafeSseWriter', () => {
  it('stops writing, without throwing, once the client has gone', async () => {
    const abort = new AbortController();
    const chunks: string[] = [];
    let writer!: ReturnType<typeof createSafeSseWriter>;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        writer = createSafeSseWriter(controller, abort.signal);
      },
    });
    writer.write('data: one\n\n');
    const reader = stream.getReader();
    chunks.push(new TextDecoder().decode((await reader.read()).value));
    await reader.cancel();
    abort.abort();
    expect(() => writer.write('data: two\n\n')).not.toThrow();
    expect(() => writer.close()).not.toThrow();
    expect(writer.closed).toBe(true);
    expect(chunks).toEqual(['data: one\n\n']);
  });

  it('treats an enqueue failure as a disconnect', () => {
    let writer!: ReturnType<typeof createSafeSseWriter>;
    new ReadableStream<Uint8Array>({
      start(controller) {
        writer = createSafeSseWriter(controller);
        controller.close();
      },
    });
    expect(() => writer.write('x')).not.toThrow();
    expect(writer.closed).toBe(true);
  });
});
