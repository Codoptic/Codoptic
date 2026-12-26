import { openReplyCodes } from './replies';

/**
 * Listens for answers sent from the ntfy app, only while an alert is waiting for one. A button posts its alert's one-time
 * code and the answer; words typed in the reply topic carry no code, so the service works out what they answer.
 */
const RETRY_FIRST_MS = 5_000;
const RETRY_MOST_MS = 5 * 60_000;
/** ntfy sends a keepalive line on a quiet stream. One this silent is dead. */
const SILENT_MS = 3 * 60_000;
const MOST_CHARS = 8_000;

export interface NtfyReply {
  code: string | null;
  text: string;
  /** When ntfy received it, in ms. A word sent before its code was made answers nothing. */
  sentAt: number;
}

export interface NtfySource {
  server: string;
  topic: string;
  token?: string;
}

const CODE = /^([0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){3})\s+/;

export function parseNtfyReply(message: string, sentAt = 0): NtfyReply {
  const match = CODE.exec(message);
  return { code: match?.[1] ?? null, text: message.slice(match?.[0].length ?? 0).trim().slice(0, MOST_CHARS), sentAt };
}

export class NtfyReplies {
  private running: AbortController | null = null;
  /** The newest message handled, so a reconnect repeats none. Starts at the moment listening began. */
  private since = '';
  problem: string | null = null;

  constructor(private readonly deps: { source: () => Promise<NtfySource | null>; onReply: (reply: NtfyReply) => Promise<void>; fetch?: typeof fetch }) {}

  /** Starts listening when something can be answered. Does nothing when already listening. */
  wake(): void {
    if (this.running || !openReplyCodes().length) return;
    this.since ||= String(Math.floor(Date.now() / 1000));
    const running = new AbortController();
    this.running = running;
    void this.listen(running.signal).finally(() => {
      if (this.running === running) this.running = null;
    });
  }

  /** Also reads what was sent since this moment. The next whole second, so the answer that last used a code up is not read again. */
  readFrom(time: number): void {
    this.since ||= String(Math.floor(time / 1000) + 1);
  }

  stop(): void {
    this.running?.abort();
    this.running = null;
    this.problem = null;
  }

  private async listen(signal: AbortSignal): Promise<void> {
    let failures = 0;
    while (!signal.aborted && openReplyCodes().length) {
      const source = await this.deps.source();
      if (!source) return;
      try {
        await this.stream(source, signal, () => {
          failures = 0;
          this.problem = null;
        });
      } catch {
        if (signal.aborted) return;
        failures += 1;
        // One dropped connection is ordinary.
        if (failures > 1) this.problem = 'The ntfy server could not be reached, so answers from your phone are not being read. Trying again.';
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(RETRY_MOST_MS, RETRY_FIRST_MS * 2 ** Math.max(0, failures - 1)));
        timer.unref?.();
        signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
      });
    }
  }

  private async stream(source: NtfySource, signal: AbortSignal, onOpen: () => void): Promise<void> {
    const quiet = new AbortController();
    let timer = setTimeout(() => quiet.abort(), SILENT_MS);
    const heard = () => {
      clearTimeout(timer);
      timer = setTimeout(() => quiet.abort(), SILENT_MS);
      timer.unref?.();
    };
    try {
      const response = await (this.deps.fetch ?? fetch)(`${source.server.replace(/\/+$/, '')}/${source.topic}/json?since=${encodeURIComponent(this.since)}`, {
        redirect: 'error',
        headers: source.token ? { Authorization: `Bearer ${source.token}` } : {},
        signal: AbortSignal.any([signal, quiet.signal]),
      });
      if (!response.ok || !response.body) throw new Error(`ntfy answered ${response.status}`);
      onOpen();
      const decoder = new TextDecoder();
      let rest = '';
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        heard();
        rest += decoder.decode(chunk, { stream: true });
        const lines = rest.split('\n');
        rest = lines.pop() ?? '';
        if (rest.length > 64 * 1024) throw new Error('ntfy sent a line that is too long');
        // A whole line is capped too, not only the part still arriving (F-15).
        for (const line of lines) {
          if (line.length > 64 * 1024) throw new Error('ntfy sent a line that is too long');
          await this.take(line);
        }
        if (!openReplyCodes().length) return;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private async take(line: string): Promise<void> {
    let event: { id?: unknown; event?: unknown; message?: unknown; time?: unknown };
    try {
      event = JSON.parse(line) as typeof event;
    } catch {
      return;
    }
    if (event.event !== 'message' || typeof event.message !== 'string') return;
    // Marked before it is applied: an answer is never taken twice.
    if (typeof event.id === 'string') this.since = event.id;
    const sentAt = typeof event.time === 'number' ? event.time * 1000 : 0;
    await this.deps.onReply(parseNtfyReply(event.message, sentAt));
  }
}
