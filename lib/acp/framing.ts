/**
 * The line framing the Agent Client Protocol uses over stdio: one JSON-RPC message per line. Shared by the client that
 * Codoptic uses to drive outside agents (lib/agents/outside) and by the server that an editor starts (codoptic acp),
 * so the two cannot disagree about where a message ends.
 */

/** The most a single message may hold. A line longer than this is dropped whole and reported once. */
export const MAX_LINE_CHARS = 16 * 1024 * 1024;

export type FramedItem = { kind: 'line'; text: string } | { kind: 'oversize' };

/**
 * Cuts text from a stream into whole lines. A line longer than the limit is not kept: it is reported once as `oversize`
 * and everything up to its end is skipped, so the next message still reads correctly.
 */
export class LineReader {
  private buffer = '';
  private discarding = false;

  constructor(private readonly limit: number = MAX_LINE_CHARS) {}

  push(chunk: string): FramedItem[] {
    const out: FramedItem[] = [];
    let start = 0;
    for (;;) {
      const end = chunk.indexOf('\n', start);
      if (end === -1) {
        if (!this.discarding) {
          this.buffer += chunk.slice(start);
          if (this.buffer.length > this.limit) {
            this.buffer = '';
            this.discarding = true;
            out.push({ kind: 'oversize' });
          }
        }
        return out;
      }
      const head = chunk.slice(start, end);
      start = end + 1;
      if (this.discarding) {
        // The end of a line already reported as too long.
        this.discarding = false;
        continue;
      }
      // The limit counts the raw line, as the check while it is still arriving does, so the split point does not change the answer.
      const raw = this.buffer + head;
      this.buffer = '';
      if (raw.length > this.limit) out.push({ kind: 'oversize' });
      else {
        const line = raw.replace(/\r$/, '');
        if (line.trim()) out.push({ kind: 'line', text: line });
      }
    }
  }
}

/** One message as a line: JSON with no raw newline in it, and the newline that ends it. */
export function encodeMessage(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}
