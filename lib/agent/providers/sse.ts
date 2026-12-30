/**
 * Server-Sent Events reader for OpenAI-style streaming responses.
 *
 * Yields each `data:` payload (joined across multi-line events). `[DONE]` ends the
 * stream and is reported through `onDone`; a stream that simply closes is not marked done, so the caller can tell the two apart. An idle timer aborts when no `data:` event arrives in time.
 *
 * Heartbeat comments alone never keep a stream alive for ever: FreeRouter sends ": freerouter keepalive" every 10 s
 * while the upstream produces nothing, which once kept a byte-based timer alive indefinitely. But FreeRouter also
 * buffers a tool call until it is complete (measured: one 21k-token create_files call arrived as a single delta
 * after 112 s, with only keepalives before it), so a data-only timer killed every long write. With
 * `keepaliveTimeoutMs`, keepalives extend the wait for data up to that cap, as long as they keep arriving within
 * `idleTimeoutMs` of each other.
 *
 * NVIDIA buffers tool calls the same way (measured 26 Dec 2026: a 400-line file came in one piece after 82 s, with a
 * keepalive every 15 s), but its first event comes at once when the model really starts. `keepalivesCountOnceStarted`
 * gives the longer wait only after that event, so a request that never starts is still given up at the idle limit.
 */
export async function* readSseData(
  body: ReadableStream<Uint8Array>,
  opts: { idleTimeoutMs?: number; keepaliveTimeoutMs?: number; keepalivesCountOnceStarted?: boolean; onIdle?: () => void; onDone?: () => void } = {},
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let dataLines: string[] = [];
  const idleMs = opts.idleTimeoutMs ?? 0;
  const keepaliveMs = Math.max(opts.keepaliveTimeoutMs ?? 0, idleMs);
  let lastDataAt = Date.now();
  let lastHeartbeatAt = 0;
  let started = !opts.keepalivesCountOnceStarted;
  const deadline = () => (started && lastHeartbeatAt > lastDataAt ? Math.min(lastDataAt + keepaliveMs, lastHeartbeatAt + idleMs) : lastDataAt + idleMs);
  try {
    for (;;) {
      const remaining = idleMs ? Math.max(1, deadline() - Date.now()) : 0;
      const silentFor = () => (lastHeartbeatAt > lastDataAt ? `${Math.round((Date.now() - lastDataAt) / 1000)}s (keepalives only)` : `${Math.round(idleMs / 1000)}s`);
      const { value, done } = await readWithIdle(reader, remaining, silentFor, opts.onIdle);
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
            if (data === '[DONE]') {
              opts.onDone?.();
              return;
            }
            yield data;
          }
          continue;
        }
        if (line.startsWith(':')) {
          lastHeartbeatAt = Date.now(); // heartbeat comment: extends the wait only up to keepaliveTimeoutMs
          continue;
        }
        if (line.startsWith('data:')) {
          lastDataAt = Date.now();
          started = true;
          dataLines.push(line.slice(5).replace(/^ /, ''));
        }
      }
    }
    buffer += decoder.decode();
    if (buffer.startsWith('data:')) dataLines.push(buffer.slice(5).trim());
    if (dataLines.length) {
      const data = dataLines.join('\n');
      if (data === '[DONE]') opts.onDone?.();
      else yield data;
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
  silentFor: () => string,
  onIdle?: () => void,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (!waitMs) return reader.read();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const idle = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onIdle?.();
      const err = new Error(`Stream sent no data for ${silentFor()}`) as Error & { status?: number; timedOut?: boolean };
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
