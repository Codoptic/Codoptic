/**
 * A helper that keeps changing one file without any check moving. It is not ended for this: after this long the main agent is
 * told once, and chooses whether to wait, message or stop it (audit F2, F9 of the round six plan).
 */
export const SAME_FILE_NOTE_MS = 30 * 60_000;

export interface SameFileNote {
  file: string;
  edits: number;
  minutes: number;
}

/** Counts a helper's edits to one file since its last check result. Any check result, passing or not, starts the count again. */
export class SameFileWatch {
  private since?: number;
  private counts = new Map<string, number>();
  private told = false;

  /** A write to `file` at `now`. */
  noteEdit(file: string, now: number): void {
    if (this.since === undefined) this.since = now;
    this.counts.set(file, (this.counts.get(file) ?? 0) + 1);
  }

  /** A check ran: the count starts again. */
  noteCheck(): void {
    this.since = undefined;
    this.counts = new Map();
    this.told = false;
  }

  /** The note, once, when the same file has gone on for the limit without a check. */
  due(now: number): SameFileNote | undefined {
    if (this.told || this.since === undefined || now - this.since < SAME_FILE_NOTE_MS) return undefined;
    const [file, edits] = [...this.counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? [];
    if (!file || edits === undefined || edits < 2) return undefined;
    this.told = true;
    return { file, edits, minutes: Math.floor((now - this.since) / 60_000) };
  }
}

/** What the main agent is told, in the helper's quiet-note form. */
export function sameFileNoteText(helperId: string, note: SameFileNote): string {
  return `${helperId} has worked on ${note.file} for ${note.minutes} min: ${note.edits} edits, no test result yet. Nothing has been stopped. Wait for it, message it, or stop it.`;
}
