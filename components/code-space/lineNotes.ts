import { diffRows } from './diffRows';

/** A line of a change as the person sees it: the line of the file it stands on, and its text. */
export interface CommentRow { line: number; text: string; /** Where the row sits in the diff's own list, so the view can point back at it. */ at: number }

/** One note on a range of changed lines. The quoted lines are kept, so a note can say when its line has moved on. */
export interface LineNote { id: string; path: string; from: number; to: number; quoted: Array<Pick<CommentRow, 'line' | 'text'>>; text: string }

export type NoteStatus = 'current' | 'changed' | 'gone';

export const NOTE_MAX = 1_000;
export const NOTE_OPENING = 'My comments on your changes. Deal with each one, then tell me what you did about it.';

/** The rows a person can comment on: every changed line, with the line it stands on. Gaps between hunks are left out. */
export function commentRows(diff: string): CommentRow[] {
  const out: CommentRow[] = [];
  diffRows(diff).forEach((row, at) => {
    if (row.kind === 'gap') return;
    const line = row.now ?? row.old;
    if (line !== undefined) out.push({ line, text: row.text, at });
  });
  return out;
}

/** The rows between two picked rows, in either order. Indexes are into the list from commentRows. */
export function selectionRows(rows: CommentRow[], anchor: number, cursor: number): CommentRow[] {
  const from = Math.max(0, Math.min(anchor, cursor));
  const to = Math.min(rows.length - 1, Math.max(anchor, cursor));
  return rows.slice(from, to + 1);
}

/** Whether a note's quoted lines are still in the change, on the same line. No diff for the file means it is gone. */
export function noteStatus(note: LineNote, diff: string | undefined): NoteStatus {
  if (diff === undefined) return 'gone';
  const rows = commentRows(diff);
  const present = note.quoted.every((quoted) => rows.some((row) => row.line === quoted.line && row.text === quoted.text));
  return present ? 'current' : 'changed';
}

function fence(lines: string[]): string {
  const longest = Math.max(0, ...lines.map((line) => (line.match(/`+/g) ?? []).reduce((most, run) => Math.max(most, run.length), 0)));
  return '`'.repeat(Math.max(3, longest + 1));
}

/** The text that goes with the next message: file, line range, quoted lines and the note, under the same opening as the phone. */
export function lineNoteMessage(notes: LineNote[], diffs: ReadonlyMap<string, string>): string {
  const entries = notes.map((note, index) => {
    const status = noteStatus(note, diffs.get(note.path));
    const where = status === 'gone'
      ? `${note.path} (no longer in the changes)`
      : status === 'changed'
        ? `${note.path} (this line has changed since the note, so no line is given)`
        : note.from === note.to ? `${note.path}, line ${note.from}` : `${note.path}, lines ${note.from}-${note.to}`;
    const quoted = note.quoted.map((row) => row.text);
    const marks = fence(quoted);
    return `${index + 1}. ${where}\n${marks}\n${quoted.join('\n')}\n${marks}\n${note.text}`;
  });
  return `${NOTE_OPENING}\n\n${entries.join('\n\n')}`;
}
