/**
 * The spoken sound of each shot's line, for the editor's player. A line is said in the film's own voice (the same sound the export
 * uses, from the listen route) once its text has been still for a moment, so typing does not make a sound for every letter. Two
 * sounds are made at a time at most. A line whose sound cannot be made is marked failed, and the player says it with the browser's
 * voice instead, quietly. Nothing here knows about the screen.
 */

export interface ClipResult { asset: string; seconds: number }
export type ClipStatus = 'none' | 'waiting' | 'loading' | 'ready' | 'failed';

export interface VoiceClipsOptions {
  /** Makes the sound for a line's text. Null when it cannot be made. */
  listen: (text: string, tag?: string) => Promise<ClipResult | null>;
  /** Called when a shot's status changes. */
  onChange?: (shot: string, status: ClipStatus, result: ClipResult | null) => void;
  /** How long the text must stay the same before a sound is made. */
  quietMs?: number;
  /** How many sounds are made at once. */
  concurrency?: number;
}

interface Entry {
  /** The line and the voice it is said in: a change to either makes a new sound. */
  key: string;
  text: string;
  /** The tag the line was requested with (its voice and speed). */
  tag: string;
  status: ClipStatus;
  result: ClipResult | null;
  timer: ReturnType<typeof setTimeout> | null;
}

export class VoiceClips {
  private entries = new Map<string, Entry>();
  private queue: string[] = [];
  private busy = 0;
  private readonly quietMs: number;
  private readonly concurrency: number;

  constructor(private readonly opts: VoiceClipsOptions) {
    this.quietMs = opts.quietMs ?? 800;
    this.concurrency = Math.max(1, opts.concurrency ?? 2);
  }

  /**
   * The shot's line as it reads now, and the voice it is said in (`tag`, such as the name and speed). A changed line or voice gets a new
   * sound once it has been still for `quietMs`.
   */
  request(shot: string, text: string, tag = ''): void {
    const clean = text.trim();
    const key = `${tag}\n${clean}`;
    let e = this.entries.get(shot);
    if (!e) {
      e = { key: '', text: '', tag: '', status: 'none', result: null, timer: null };
      this.entries.set(shot, e);
    }
    if (e.key === key && e.status !== 'none') return;
    if (e.timer) clearTimeout(e.timer);
    e.timer = null;
    e.key = key;
    e.text = clean;
    e.tag = tag;
    e.result = null;
    if (!clean) {
      this.setStatus(shot, e, 'none');
      return;
    }
    this.setStatus(shot, e, 'waiting');
    e.timer = setTimeout(() => {
      e.timer = null;
      this.enqueue(shot);
    }, this.quietMs);
  }

  status(shot: string): ClipStatus {
    return this.entries.get(shot)?.status ?? 'none';
  }

  result(shot: string): ClipResult | null {
    return this.entries.get(shot)?.result ?? null;
  }

  /** Keeps the lines of the shots that still exist; forgets the rest and their pending sounds. */
  keep(shots: Set<string>): void {
    for (const [id, e] of [...this.entries]) {
      if (shots.has(id)) continue;
      if (e.timer) clearTimeout(e.timer);
      this.entries.delete(id);
    }
    this.queue = this.queue.filter((id) => shots.has(id));
  }

  /** Stops every pending timer. Sounds already being made finish, and their results are ignored. */
  cancel(): void {
    this.entries.forEach((e) => {
      if (e.timer) clearTimeout(e.timer);
      e.timer = null;
    });
    this.queue = [];
  }

  private enqueue(shot: string): void {
    if (!this.queue.includes(shot)) this.queue.push(shot);
    this.pump();
  }

  private pump(): void {
    while (this.busy < this.concurrency && this.queue.length > 0) {
      const shot = this.queue.shift()!;
      const e = this.entries.get(shot);
      if (!e || e.status !== 'waiting') continue;
      const { text, key, tag } = e;
      this.busy += 1;
      this.setStatus(shot, e, 'loading');
      Promise.resolve()
        // A line with no tag is asked for by its text alone, as before; a tagged line says which voice to use.
        .then(() => (tag ? this.opts.listen(text, tag) : this.opts.listen(text)))
        .catch(() => null)
        .then((result) => this.finish(shot, key, result))
        .finally(() => {
          this.busy -= 1;
          this.pump();
        });
    }
  }

  private finish(shot: string, key: string, result: ClipResult | null): void {
    const e = this.entries.get(shot);
    // The words or the voice changed while the sound was being made: that result is no longer the film's.
    if (!e || e.key !== key || e.status !== 'loading') return;
    e.result = result;
    this.setStatus(shot, e, result ? 'ready' : 'failed');
  }

  private setStatus(shot: string, e: Entry, status: ClipStatus): void {
    e.status = status;
    this.opts.onChange?.(shot, status, e.result);
  }
}
