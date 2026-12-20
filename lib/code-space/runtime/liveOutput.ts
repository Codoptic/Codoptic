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
    const combined = (this.partial[stream] + text).replace(/[^\n]*\r(?!\n|$)/g, '');
    const cut = combined.lastIndexOf('\n');
    if (cut < 0) {
      // A line that never ends is sent in pieces rather than held, so a command printing megabytes with no newline
      // cannot grow this buffer (QA C-1).
      if (combined.length > MAX_UNFINISHED_LINE) {
        this.ready[stream] += `${combined.slice(0, MAX_UNFINISHED_LINE)}\n`;
        this.partial[stream] = combined.slice(MAX_UNFINISHED_LINE);
        this.schedule();
      } else this.partial[stream] = combined;
      return;
    }
    this.ready[stream] += combined.slice(0, cut + 1);
    this.partial[stream] = combined.slice(cut + 1);
    this.schedule();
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
