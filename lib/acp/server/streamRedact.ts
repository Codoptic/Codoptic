/**
 * Redacts a streamed answer without letting a secret through in two pieces. A key cut between one piece and the next is not
 * found when each piece is scrubbed alone. So the last HOLD_WORDS words are kept back until more text arrives or the answer
 * ends: a key is one word, and a pair such as "Bearer <token>" or "token = <value>" is at most HOLD_WORDS words. Text that
 * runs on without a space is held to HOLD_CHARS, so a long run of characters cannot wait for ever.
 */
export const HOLD_WORDS = 3;
export const HOLD_CHARS = 512;

export class StreamRedactor {
  private pending = '';

  constructor(private readonly redact: (value: string) => string) {}

  /** The text that is safe to send now. Everything else waits in the hold-back. */
  push(chunk: string): string {
    this.pending += chunk;
    const starts: number[] = [];
    for (const match of this.pending.matchAll(/\S+/g)) starts.push(match.index ?? 0);
    const firstHeld = starts.length > HOLD_WORDS ? starts[starts.length - HOLD_WORDS] : undefined;
    let cut: number = firstHeld ?? 0;
    if (this.pending.length - cut > HOLD_CHARS) {
      // Too much held without a space: cut at the last space before the cap, or at the cap itself.
      const space = this.pending.lastIndexOf(' ', this.pending.length - HOLD_CHARS);
      cut = space > 0 ? space : this.pending.length - HOLD_CHARS;
    }
    if (cut <= 0) return '';
    const safe = this.pending.slice(0, cut);
    this.pending = this.pending.slice(cut);
    return this.redact(safe);
  }

  /** The held text, redacted, at the end of the answer. */
  flush(): string {
    const rest = this.pending;
    this.pending = '';
    return rest ? this.redact(rest) : '';
  }
}
