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

/**
 * A line that is still changing is stored at most this often, and always as it last was. Every tick of a draft or a half-written
 * sentence used to be stored: 81% of the events of a long run, about 1.4 GB in a week of work.
 */
const LINE_EVERY_MS = 5_000;

type StatusLine = Extract<AgentSSEEvent, { type: 'agent_status' }>;

export class PageEventLog {
  /** Lines stored a moment ago, and what each has said since. */
  private lines = new Map<string, { since?: StatusLine; timer: ReturnType<typeof setTimeout> }>();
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
    if (event.type === 'agent_status' && this.wait(event)) return;
    if ((event.type === 'file_applied' || event.type === 'diff_proposed') && !this.unchanged(event)) return;
    if (JSON.stringify(event).length <= MOST_CHARS) this.save(event as PageEvent);
  }

  /** Whether this line is held back for now. One that has ended is stored at once, in place of what was held. */
  private wait(event: StatusLine): boolean {
    const { id, status } = event.status;
    const line = this.lines.get(id);
    if (status === 'running' && line) {
      line.since = event;
      return true;
    }
    if (line) clearTimeout(line.timer);
    this.lines.delete(id);
    if (status === 'running') this.lines.set(id, { timer: this.later(id) });
    return false;
  }

  private later(id: string): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      const since = this.lines.get(id)?.since;
      this.lines.delete(id);
      if (!since) return;
      this.lines.set(id, { timer: this.later(id) });
      this.save(since);
    }, LINE_EVERY_MS);
    timer.unref?.();
    return timer;
  }

  /** The run is over: nothing held is stored after its end. */
  end(): void {
    for (const line of this.lines.values()) clearTimeout(line.timer);
    this.lines.clear();
  }

  /** Stores the words said so far in this message, when there are new ones. Always the whole message, never a piece. */
  flush(): void {
    if (this.text.length === this.written) return;
    this.written = this.text.length;
    if (this.text.trim()) this.save({ type: 'text_delta', delta: this.text, whole: true });
  }
}
