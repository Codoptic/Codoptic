/**
 * Joins the messages of one editor turn the way the terminal prints them (`textAnswer` in lib/code-space/cli/exec.ts):
 * a message the same as the one before it is not shown again, and messages that differ are separated by a blank line.
 *
 * A message is held back only while its text still matches the one before it, so the editor streams everything that is new
 * as it comes. The agent's final answer is often streamed again after the text it already wrote, which is why this is needed.
 */
export class TurnTextJoiner {
  /** The last finished message, trimmed. */
  private previous = '';
  /** The text of the message being read, as it came. */
  private current = '';
  /** `hold`: the text so far matches the message before, so nothing is sent yet; `show`: it is sent as it comes. */
  private status: 'hold' | 'show' = 'hold';
  /** Whether any text has been sent in this turn. */
  private sentSomething = false;

  /** Returns the pieces to send for one streamed piece of text. `newMessage` starts a new message. */
  push(newMessage: boolean, delta: string): string[] {
    const out: string[] = [];
    if (newMessage) {
      out.push(...this.finishMessage());
      this.current = '';
      this.status = 'hold';
    }
    if (!delta) return out;
    this.current += delta;
    if (this.status === 'show') {
      out.push(this.sent(delta));
    } else if (this.status === 'hold') {
      const text = this.current.trim();
      if (this.previous.startsWith(text)) return out;
      this.status = 'show';
      out.push(this.separator(), this.sent(this.current));
    }
    return out.filter(Boolean);
  }

  /** The turn is over: returns what a message still held back adds. */
  end(): string[] {
    const out = this.finishMessage();
    this.current = '';
    return out;
  }

  private finishMessage(): string[] {
    const text = this.current.trim();
    if (!text) return [];
    const out: string[] = [];
    if (this.status === 'hold' && text !== this.previous) {
      // A shorter piece of the message before it is a message of its own, not a repeat.
      out.push(this.separator(), this.sent(this.current));
    }
    this.previous = text;
    return out.filter(Boolean);
  }

  private separator(): string {
    return this.sentSomething ? '\n\n' : '';
  }

  private sent(piece: string): string {
    this.sentSomething = true;
    return piece;
  }
}
