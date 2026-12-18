import { describe, expect, it } from 'vitest';
import { readSseStream, SseFrameParser } from '../sseStream';

function streamOf(chunks: Array<string | Uint8Array>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
      controller.close();
    },
  });
}

describe('SseFrameParser', () => {
  it('parses id, event and data frames', () => {
    const frames = new SseFrameParser().push('id: 4\nevent: tick\ndata: {"a":1}\n\n');
    expect(frames).toEqual([{ id: '4', event: 'tick', data: '{"a":1}' }]);
  });

  it('handles frames split across arbitrary chunk boundaries', () => {
    const parser = new SseFrameParser();
    const out = [
      ...parser.push('da'),
      ...parser.push('ta: {"x"'),
      ...parser.push(':1}\n'),
      ...parser.push('\nid: 2\ndata: 2'),
      ...parser.push('\n\n'),
    ];
    expect(out).toEqual([
      { id: undefined, event: undefined, data: '{"x":1}' },
      { id: '2', event: undefined, data: '2' },
    ]);
  });

  it('accepts CRLF and bare CR, including a CRLF split between chunks', () => {
    const parser = new SseFrameParser();
    const out = [...parser.push('data: a\r'), ...parser.push('\n\r'), ...parser.push('\ndata: b\r\r'), ...parser.flush()];
    expect(out.map((frame) => frame.data)).toEqual(['a', 'b']);
  });

  it('joins multi-line data with newlines and ignores comments', () => {
    const frames = new SseFrameParser().push(': keep-alive\ndata: line1\ndata: line2\n\n');
    expect(frames).toEqual([{ id: undefined, event: undefined, data: 'line1\nline2' }]);
  });

  it('strips only a single leading space after the colon', () => {
    expect(new SseFrameParser().push('data:  two\n\n')[0]?.data).toBe(' two');
    expect(new SseFrameParser().push('data:none\n\n')[0]?.data).toBe('none');
  });

  it('flush dispatches an unterminated final frame', () => {
    const parser = new SseFrameParser();
    expect(parser.push('data: tail')).toEqual([]);
    expect(parser.flush()).toEqual([{ id: undefined, event: undefined, data: 'tail' }]);
  });
});

describe('readSseStream', () => {
  it('delivers parsed events and returns the last event id', async () => {
    const seen: unknown[] = [];
    const result = await readSseStream(streamOf(['id: 1\ndata: {"n":1}\n\n', 'id: 2\ndata: {"n":2}\n\n']), {
      onEvent: (data) => void seen.push(data),
    });
    expect(seen).toEqual([{ n: 1 }, { n: 2 }]);
    expect(result).toMatchObject({ lastEventId: '2', eventCount: 2, malformedCount: 0, stopped: false });
  });

  it('keeps multi-byte characters intact across byte chunks', async () => {
    const bytes = new TextEncoder().encode('data: {"t":"héllo ✓"}\n\n');
    const seen: unknown[] = [];
    await readSseStream(streamOf([bytes.slice(0, 13), bytes.slice(13, 14), bytes.slice(14)]), { onEvent: (d) => void seen.push(d) });
    expect(seen).toEqual([{ t: 'héllo ✓' }]);
  });

  it('counts and reports malformed JSON instead of dropping it silently', async () => {
    const malformed: string[] = [];
    const seen: unknown[] = [];
    const result = await readSseStream(streamOf(['data: {oops\n\ndata: {"ok":true}\n\n']), {
      onEvent: (d) => void seen.push(d),
      onMalformed: (info) => malformed.push(`${info.count}:${info.raw}`),
    });
    expect(seen).toEqual([{ ok: true }]);
    expect(malformed).toEqual(['1:{oops']);
    expect(result.malformedCount).toBe(1);
  });

  it('keeps reading after a handler throws and reports it', async () => {
    const errors: unknown[] = [];
    const seen: unknown[] = [];
    const result = await readSseStream(streamOf(['data: 1\n\ndata: 2\n\n']), {
      onEvent: (d) => {
        if (d === 1) throw new Error('boom');
        seen.push(d);
      },
      onHandlerError: (e) => errors.push(e),
    });
    expect(seen).toEqual([2]);
    expect(errors).toHaveLength(1);
    expect(result.handlerErrorCount).toBe(1);
  });

  it('records the id of an id-only frame', async () => {
    const result = await readSseStream(streamOf(['id: 9\n\n']), { onEvent: () => undefined });
    expect(result.lastEventId).toBe('9');
  });

  it('stops reading when stopWhen turns true', async () => {
    let terminal = false;
    const seen: unknown[] = [];
    const result = await readSseStream(streamOf(['id: 1\ndata: 1\n\nid: 2\ndata: 2\n\nid: 3\ndata: 3\n\n']), {
      onEvent: (d) => {
        seen.push(d);
        if (d === 2) terminal = true;
      },
      stopWhen: () => terminal,
    });
    expect(seen).toEqual([1, 2]);
    expect(result).toMatchObject({ stopped: true, lastEventId: '2' });
  });

  it('rejects with an AbortError when the signal aborts mid-stream', async () => {
    const controller = new AbortController();
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (streamController = c) });
    const promise = readSseStream(body, { signal: controller.signal, onEvent: () => undefined });
    streamController.enqueue(new TextEncoder().encode('data: 1\n\n'));
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('rejects immediately for an already aborted signal', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(readSseStream(streamOf(['data: 1\n\n']), { signal: controller.signal, onEvent: () => undefined })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});
