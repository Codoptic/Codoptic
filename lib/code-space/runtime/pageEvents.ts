import type { AgentSSEEvent } from '@/lib/code-space/agent/types';

/**
 * What a run shows that no stored event carries: the plan card, questions, tool rows, applied files, the words of each turn.
 * The page that started a run gets them as they happen. A page that joins later (a reload, a dropped connection, a run
 * started from a phone, a goal that resumed) has only the run's stored events, so these are stored too, as `page.event`.
 *
 * A stored event is also sent to the live page without its body, only so that its place in the run is known there.
 */
export type PageEvent = Exclude<AgentSSEEvent, { type: 'structured_event' | 'agent_reasoning_delta' | 'terminal_chunk' | 'agent_done' | 'agent_error' }>;

/** Larger than this and it is left out: the tool row and the file on disk still tell the story. */
const MOST_CHARS = 1024 * 1024;

/** Reasoning is not kept, command output has its own stored event, and a run's end is told by run.completed or run.failed. */
const NOT_KEPT = new Set<AgentSSEEvent['type']>(['structured_event', 'agent_reasoning_delta', 'terminal_chunk', 'agent_done', 'agent_error']);

export class PageEventLog {
  private text = '';
  private written = 0;

  /**
   * `save` keeps an event in the run's log, in call order. `unchanged` says whether storing would alter it: the log hides
   * secrets, and a file's text with a part hidden must never come back as the file.
   */
  constructor(private readonly save: (event: PageEvent) => void, private readonly unchanged: (value: unknown) => boolean) {}

  note(event: AgentSSEEvent): void {
    if (event.type === 'text_delta') {
      if (event.newMessage) {
        this.flush();
        this.text = '';
        this.written = 0;
      }
      this.text += event.delta;
      return;
    }
    if (NOT_KEPT.has(event.type)) return;
    this.flush();
    if ((event.type === 'file_applied' || event.type === 'diff_proposed') && !this.unchanged(event)) return;
    if (JSON.stringify(event).length <= MOST_CHARS) this.save(event as PageEvent);
  }

  /** Stores the words said so far in this message, when there are new ones. Always the whole message, never a piece. */
  flush(): void {
    if (this.text.length === this.written) return;
    this.written = this.text.length;
    if (this.text.trim()) this.save({ type: 'text_delta', delta: this.text, whole: true });
  }
}
