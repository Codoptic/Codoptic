/**
 * Pure Server-Sent Events reader. The Code Space agent, validation and resume endpoints all speak
 * `id:` / `event:` / `data:` frames; this module parses them from a byte stream so the workspace
 * never hand-rolls line splitting again. It has no React or fetch dependency.
 */

export interface SseFrame {
  /** Event id sent with this frame, if any. */
  id?: string;
  event?: string;
  /** Data lines joined with "\n" as the SSE spec requires. */
  data: string;
}

/** Incremental frame parser: tolerant of arbitrary chunk boundaries, CRLF, CR and multi-line data. */
export class SseFrameParser {
  private buffer = '';
  private dataLines: string[] = [];
  private id: string | undefined;
  private event: string | undefined;

  push(chunk: string): SseFrame[] {
    const text = this.buffer + chunk;
    const frames: SseFrame[] = [];
    let start = 0;
    for (let i = 0; i < text.length; i += 1) {
      const char = text[i];
      if (char === '\n') {
        this.consumeLine(text.slice(start, i), frames);
        start = i + 1;
      } else if (char === '\r') {
        // A trailing CR may be the first half of a CRLF split across chunks: hold it back.
        if (i === text.length - 1) break;
        this.consumeLine(text.slice(start, i), frames);
        if (text[i + 1] === '\n') i += 1;
        start = i + 1;
      }
    }
    this.buffer = text.slice(start);
    return frames;
  }

  /** End of stream: process any unterminated final line and dispatch a pending frame leniently. */
  flush(): SseFrame[] {
    const frames: SseFrame[] = [];
    if (this.buffer) {
      this.consumeLine(this.buffer.replace(/\r$/, ''), frames);
      this.buffer = '';
    }
    this.dispatch(frames);
    return frames;
  }

  private consumeLine(line: string, frames: SseFrame[]): void {
    if (line === '') {
      this.dispatch(frames);
      return;
    }
    if (line.startsWith(':')) return; // comment / keep-alive
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') this.dataLines.push(value);
    else if (field === 'id') {
      if (!value.includes('\0')) this.id = value;
    } else if (field === 'event') this.event = value;
  }

  private dispatch(frames: SseFrame[]): void {
    if (this.dataLines.length > 0 || this.id !== undefined) {
      frames.push({ id: this.id, event: this.event, data: this.dataLines.join('\n') });
    }
    this.dataLines = [];
    this.id = undefined;
    this.event = undefined;
  }
}

export interface MalformedSseInfo {
  raw: string;
  error: unknown;
  /** Running total of malformed frames in this read. */
  count: number;
}

export interface ReadSseOptions {
  signal?: AbortSignal;
  /** Called for every frame whose data parsed as JSON. May be async; frames are handled in order. */
  onEvent: (data: unknown, frame: SseFrame) => void | Promise<void>;
  /** Called instead of silently dropping a frame whose data is not valid JSON. */
  onMalformed?: (info: MalformedSseInfo) => void;
  /** Called when the event handler throws; the stream keeps going. */
  onHandlerError?: (error: unknown, frame: SseFrame) => void;
  /** Called as soon as a frame with an id has been handled, so callers keep it even if the read later fails. */
  onLastEventId?: (id: string) => void;
  /** Checked after each frame: return true to stop reading (e.g. after a terminal event). */
  stopWhen?: () => boolean;
}

export interface ReadSseResult {
  /** Id of the last frame handled, or the id passed in `initialLastEventId`. */
  lastEventId: string | null;
  eventCount: number;
  malformedCount: number;
  handlerErrorCount: number;
  /** True when `stopWhen` ended the read rather than the stream closing. */
  stopped: boolean;
}

export function createAbortError(message = 'The operation was aborted.'): Error {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

export async function readSseStream(
  body: ReadableStream<Uint8Array>,
  options: ReadSseOptions & { initialLastEventId?: string | null },
): Promise<ReadSseResult> {
  const { signal, onEvent, onMalformed, onHandlerError, onLastEventId, stopWhen } = options;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseFrameParser();
  const result: ReadSseResult = {
    lastEventId: options.initialLastEventId ?? null,
    eventCount: 0,
    malformedCount: 0,
    handlerErrorCount: 0,
    stopped: false,
  };

  const onAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  if (signal?.aborted) {
    onAbort();
    throw createAbortError();
  }
  signal?.addEventListener('abort', onAbort, { once: true });

  const handleFrames = async (frames: SseFrame[]): Promise<boolean> => {
    for (const frame of frames) {
      if (frame.data !== '') {
        let parsed: unknown;
        let ok = true;
        try {
          parsed = JSON.parse(frame.data);
        } catch (error) {
          ok = false;
          result.malformedCount += 1;
          onMalformed?.({ raw: frame.data, error, count: result.malformedCount });
        }
        if (ok) {
          try {
            await onEvent(parsed, frame);
            result.eventCount += 1;
          } catch (error) {
            result.handlerErrorCount += 1;
            onHandlerError?.(error, frame);
          }
        }
      }
      if (frame.id !== undefined) {
        result.lastEventId = frame.id;
        onLastEventId?.(frame.id);
      }
      if (stopWhen?.()) {
        result.stopped = true;
        return true;
      }
    }
    return false;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (signal?.aborted) throw createAbortError();
      if (done) break;
      if (await handleFrames(parser.push(decoder.decode(value, { stream: true })))) {
        await reader.cancel().catch(() => undefined);
        return result;
      }
    }
    const tail = decoder.decode();
    const frames = tail ? parser.push(tail) : [];
    frames.push(...parser.flush());
    await handleFrames(frames);
    return result;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    try {
      reader.releaseLock();
    } catch {
      // A pending read after cancel can keep the lock; the stream is already finished.
    }
  }
}
