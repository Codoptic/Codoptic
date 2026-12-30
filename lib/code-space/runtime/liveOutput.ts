/**
 * Shows a command's output while it runs (parity audit, Claude Code row 2).
 *
 * The terminal runner hands over raw chunks. This groups them into whole lines, sends a group at most every
 * `intervalMs`, hides the harness's own directory trailer, and stops after `maxBytes` with one notice, so a noisy
 * build cannot flood the event stream. The full output is still saved and returned when the command ends; this is
 * only the live view. A failure to send never reaches the command.
 */
export type LiveStream = 'stdout' | 'stderr';

export interface LiveOutputOptions {
  /** The nonce-bearing marker line the shell prints at the end to report its directory. Never shown. */
  marker: string;
  emit: (chunk: string, stream: LiveStream) => void | Promise<void>;
  intervalMs?: number;
  maxBytes?: number;
}

const DEFAULT_INTERVAL_MS = 250;
const DEFAULT_MAX_BYTES = 200_000;
/** The longest unfinished line held back, in characters. */
const MAX_UNFINISHED_LINE = 4096;

/**
 * A progress bar that rewrites its line with a carriage return shows its last frame; a \r\n line ending stays. Read line by
 * line, so the cost grows with the text and not with its square.
 */
export function collapseCarriageReturns(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      const crlf = line.endsWith('\r');
      const body = crlf ? line.slice(0, -1) : line;
      const last = body.lastIndexOf('\r');
      return (last >= 0 ? body.slice(last + 1) : body) + (crlf ? '\r' : '');
    })
    .join('\n');
}

export class LiveOutput {
  private readonly marker: string;
  private readonly emitChunk: LiveOutputOptions['emit'];
  private readonly intervalMs: number;
  private readonly maxBytes: number;
  /** Complete lines waiting to be sent, and the unfinished line after them, per stream. */
  private readonly ready: Record<LiveStream, string> = { stdout: '', stderr: '' };
  private readonly partial: Record<LiveStream, string> = { stdout: '', stderr: '' };
  private timer: ReturnType<typeof setTimeout> | undefined;
  private sent = 0;
  private capped = false;

  constructor(options: LiveOutputOptions) {
    this.marker = options.marker;
    this.emitChunk = options.emit;
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  }

  push(stream: LiveStream, raw: string): void {
    if (this.capped || !raw) return;
    // What reaches the chat is text: colour and cursor codes and NUL bytes out, and a progress bar that rewrites its line
    // with a carriage return shows its last frame. A \r\n line ending stays.
    // eslint-disable-next-line no-control-regex
    const text = raw.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007|\u0000/g, '');
    if (!text) return;
    const joined = this.partial[stream] + text;
    const combined = joined.includes('\r') ? collapseCarriageReturns(joined) : joined;
    const cut = combined.lastIndexOf('\n');
    if (cut >= 0) this.ready[stream] += combined.slice(0, cut + 1);
    // A line that never ends is sent in pieces rather than held, so a command printing megabytes with no newline cannot
    // grow this buffer (QA C-1). The slices are taken in one pass: cutting from the front of a shrinking string
    // copies it again each time (QA2 F1).
    let offset = cut + 1;
    let moved = false;
    while (combined.length - offset > MAX_UNFINISHED_LINE) {
      // No newline is added: the piece is sent as it is and the rest of the line follows, so the screen shows the line the
      // command printed (QA pass 3 X4). Only what is held back stays bounded.
      this.ready[stream] += combined.slice(offset, offset + MAX_UNFINISHED_LINE);
      offset += MAX_UNFINISHED_LINE;
      moved = true;
    }
    this.partial[stream] = combined.slice(offset);
    if (cut >= 0 || moved) {
      // Past the cap already: say so now instead of holding megabytes until the timer fires.
      if (this.sent + this.ready.stdout.length + this.ready.stderr.length > this.maxBytes) this.flush();
      else this.schedule();
    }
  }

  /** The command ended: send what is left, including an unfinished last line. */
  finish(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.capped) for (const stream of ['stdout', 'stderr'] as const) this.ready[stream] += this.partial[stream];
    this.partial.stdout = '';
    this.partial.stderr = '';
    this.flush();
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.flush();
    }, this.intervalMs);
    this.timer.unref?.();
  }

  private flush(): void {
    for (const stream of ['stdout', 'stderr'] as const) {
      const visible = this.withoutTrailer(this.ready[stream]);
      this.ready[stream] = '';
      if (!visible) continue;
      if (this.capped) continue;
      let text = visible;
      if (this.sent + text.length > this.maxBytes) {
        text = `${text.slice(0, Math.max(0, this.maxBytes - this.sent))}\n[more output is not shown live; the full log is kept when the command ends]\n`;
        this.capped = true;
      }
      this.sent += text.length;
      this.send(text, stream);
    }
  }

  /** Drops the trailer line, and anything that could be its first half, so the nonce never reaches the screen. */
  private withoutTrailer(text: string): string {
    if (!text) return text;
    const stem = this.marker.slice(0, this.marker.indexOf('CWD_') + 4);
    return text
      .split('\n')
      .filter((line, index, all) => {
        if (line.includes(stem)) return false;
        // A last line that is cut off inside the marker is held back by push(); on finish() it is dropped here.
        return !(index === all.length - 1 && line.length > 0 && this.marker.startsWith(line));
      })
      .join('\n');
  }

  private send(text: string, stream: LiveStream): void {
    try {
      const result = this.emitChunk(text, stream);
      if (result && typeof (result as Promise<void>).catch === 'function') (result as Promise<void>).catch(() => undefined);
    } catch {
      /* the live view is optional; the command and its saved output are not affected */
    }
  }
}
