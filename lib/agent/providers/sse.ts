/**
 * Server-Sent Events reader for OpenAI-style streaming responses.
 *
 * Yields each `data:` payload (joined across multi-line events). `[DONE]` ends the
 * stream. An idle timer aborts when no `data:` event arrives in time. Heartbeat comments
 * do not count: FreeRouter sends ": freerouter keepalive" every 10s while the upstream model
 * produces nothing, which kept a byte-based timer alive forever and hung runs.
 */
export async function* readSseData(
  body: ReadableStream<Uint8Array>,
  opts: { idleTimeoutMs?: number; onIdle?: () => void } = {},
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let dataLines: string[] = [];
  const idleMs = opts.idleTimeoutMs ?? 0;
  let lastDataAt = Date.now();
  try {
    for (;;) {
      const remaining = idleMs ? Math.max(1, idleMs - (Date.now() - lastDataAt)) : 0;
      const { value, done } = await readWithIdle(reader, remaining, idleMs, opts.onIdle);
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (line === '') {
          if (dataLines.length) {
            const data = dataLines.join('\n');
            dataLines = [];
            if (data === '[DONE]') return;
            yield data;
          }
          continue;
        }
        if (line.startsWith(':')) continue; // heartbeat comment
        if (line.startsWith('data:')) {
          lastDataAt = Date.now();
          dataLines.push(line.slice(5).replace(/^ /, ''));
        }
      }
    }
    buffer += decoder.decode();
    if (buffer.startsWith('data:')) dataLines.push(buffer.slice(5).trim());
    if (dataLines.length) {
      const data = dataLines.join('\n');
      if (data !== '[DONE]') yield data;
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* already closed */
    }
  }
}

async function readWithIdle(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  waitMs: number,
  idleMs: number,
  onIdle?: () => void,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (!waitMs) return reader.read();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const idle = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onIdle?.();
      const err = new Error(`Stream sent no data for ${Math.round(idleMs / 1000)}s`) as Error & { status?: number; timedOut?: boolean };
      err.status = 504;
      err.timedOut = true;
      reject(err);
    }, waitMs);
  });
  try {
    return await Promise.race([reader.read(), idle]);
  } finally {
    clearTimeout(timer);
  }
}
