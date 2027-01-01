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

interface FileRun {
  /** When this file's run of edits began (its first edit since the last check). */
  since: number;
  edits: number;
  told: boolean;
}

/** Counts a helper's edits per file since its last check result. Any check result, passing or not, starts every count again. */
export class SameFileWatch {
  private files = new Map<string, FileRun>();

  /** A write to `file` at `now`. */
  noteEdit(file: string, now: number): void {
    const run = this.files.get(file);
    if (run) run.edits += 1;
    else this.files.set(file, { since: now, edits: 1, told: false });
  }

  /** A check ran: every count starts again. */
  noteCheck(): void {
    this.files = new Map();
  }

  /** The note for the file edited longest without a check, once per file, when it has gone on for the limit. */
  due(now: number): SameFileNote | undefined {
    let best: { file: string; run: FileRun } | undefined;
    for (const [file, run] of this.files) {
      if (run.told || run.edits < 2 || now - run.since < SAME_FILE_NOTE_MS) continue;
      if (!best || run.edits > best.run.edits) best = { file, run };
    }
    if (!best) return undefined;
    best.run.told = true;
    return { file: best.file, edits: best.run.edits, minutes: Math.floor((now - best.run.since) / 60_000) };
  }
}

/** What the main agent is told, in the helper's quiet-note form. */
export function sameFileNoteText(helperId: string, note: SameFileNote): string {
  return `${helperId} has worked on ${note.file} for ${note.minutes} min: ${note.edits} edits, no test result yet. Nothing has been stopped. Wait for it, message it, or stop it.`;
}

/** The files a write tool call names: a path at the top, or in its edits or files list (edit_file, create_files). */
export function pathsWritten(tool: string, input: unknown): string[] {
  if (tool !== 'edit_file' && tool !== 'create_files') return [];
  const given = (input ?? {}) as Record<string, unknown>;
  const paths: unknown[] = [given.path, given.file_path];
  for (const list of [given.edits, given.files, given.files_to_create]) {
    if (Array.isArray(list)) for (const item of list) if (item && typeof item === 'object') paths.push((item as Record<string, unknown>).path, (item as Record<string, unknown>).file_path);
  }
  const clean = paths.filter((value): value is string => typeof value === 'string').map((value) => value.trim().replace(/^(\.\/)+/, '')).filter(Boolean);
  return [...new Set(clean)];
}
