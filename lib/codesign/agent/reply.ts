/**
 * The reply a person reads after a turn that changed the design. The model's own words are kept. When it gave none, code writes
 * a short reply from what changed. Either way, the sample words the boards use are listed, so the person can check them. Pure.
 */
import type { Board, Design } from '../types';

export interface TurnChanges {
  /** Boards this turn added, by name. */
  made: string[];
  /** Existing boards this turn changed, by name. */
  changed: string[];
  /** Sample words per board, as "Board: slot, slot". */
  samples: string[];
}

/** What changed between two reads of the design: new boards, changed boards, and the sample slots on them. */
export function turnChanges(before: Design, after: Design): TurnChanges {
  const was = new Map(before.boards.map((b) => [b.id, b]));
  const made: Board[] = [];
  const changed: Board[] = [];
  for (const b of after.boards) {
    const old = was.get(b.id);
    if (!old) made.push(b);
    else if (JSON.stringify(old) !== JSON.stringify(b)) changed.push(b);
  }
  const samples = [...made, ...changed]
    .filter((b) => (b.fill?.samples?.length ?? 0) > 0)
    .map((b) => `${b.name}: ${b.fill!.samples!.join(', ')}`);
  return { made: made.map((b) => b.name), changed: changed.map((b) => b.name), samples };
}

const CHECK = 'Check the words and figures on each board before you use it.';
/** A sentence that says a board was made or saved. Dropped when nothing was saved. */
const CLAIM = /\b(done|saved|finished|complete|completed|ready|made|created|added|updated|changed)\b/i;
/** The model's own sample lines. The code writes the samples line, so these are dropped. */
const OWN_SAMPLE_LINE = /\b(samples to replace|sample words to replace|check these)\b/i;

/** The sentences of a text. A sentence ends at . ! or ? followed by a space or the end. */
function sentencesOf(text: string): string[] {
  return text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
}

/** A text the stream cut off: its last whole sentence only. A text that ends cleanly is kept as it is. */
export function completeSentences(text: string): string {
  const t = text.trim();
  if (/[.!?)"”’]$/.test(t)) return t;
  return sentencesOf(t).slice(0, -1).join(' ');
}

export interface ReplyInput extends TurnChanges {
  /** The model's words. */
  text: string;
  /** The samples line, written by code from the design. Replaces any the model wrote. */
  invented?: string;
  /** The model's stream broke or was stopped, so its last sentence may be cut off. */
  broken?: boolean;
  /** Whether a change was saved to the design this turn. Defaults to whether any board was made or changed. */
  saved?: boolean;
  /** Boards of the plan that are not on the canvas. */
  missing?: string[];
  /** A line written by code about the pictures (for example, that an attached picture was not read). */
  pictureNote?: string;
}

/** "Problem: facts", "Problem: figure" and "Prices: Rye" read as "Problem (facts and figure), Prices (Rye)". */
export function samplesByBoard(samples: readonly string[]): string {
  const boards = new Map<string, string[]>();
  for (const sample of samples) {
    const cut = sample.indexOf(': ');
    const [board, what] = cut > 0 ? [sample.slice(0, cut), sample.slice(cut + 2)] : [sample, ''];
    const list = boards.get(board) ?? [];
    if (what && !list.includes(what)) list.push(what);
    boards.set(board, list);
  }
  return [...boards].map(([board, list]) => (list.length ? `${board} (${list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0]})` : board)).join(', ');
}

/** The reply for a turn: the model's words, or a short one from the changes, with the picture note, the sample line and a check line. */
export function turnReply(input: ReplyInput): string {
  const changed = input.made.length + input.changed.length > 0;
  const saved = input.saved ?? changed;
  const text = input.broken ? completeSentences(input.text) : input.text.trim();
  // The model's own sample lines go, and any sentence that claims a save goes when nothing was saved.
  const own = sentencesOf(text).filter((s) => !OWN_SAMPLE_LINE.test(s) && (saved || !CLAIM.test(s))).join(' ');
  const parts: string[] = [];
  if (own) parts.push(own);
  else if (!saved) parts.push('Nothing was changed.');
  else {
    if (input.made.length) parts.push(`Made ${input.made.join(', ')}.`);
    if (input.changed.length) parts.push(`Changed ${input.changed.join(', ')}.`);
    if (!changed) parts.push('Changed the look of the whole design.');
  }
  if (input.missing?.length) parts.push(`Not drawn yet: ${input.missing.join(', ')}. Ask for ${input.missing.length === 1 ? 'it' : 'them'} and I will try again.`);
  if (input.pictureNote) parts.push(input.pictureNote);
  // Invented facts, named by board, replace the generic line. Declared sample words keep their own line.
  const sampleLine = input.invented || (input.samples.length ? `Sample words to replace: ${samplesByBoard(input.samples)}.` : '');
  if (sampleLine) parts.push(sampleLine);
  if (saved && changed && !own.includes('Check')) parts.push(CHECK);
  return parts.join(' ');
}
