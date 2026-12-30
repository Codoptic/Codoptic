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

/** The reply for a turn: the model's words, or a short one from the changes, with the sample line and a check line. */
export function turnReply(input: TurnChanges & { text: string; invented?: string }): string {
  const own = input.text.trim();
  const parts: string[] = [];
  if (own) parts.push(own);
  else {
    if (input.made.length) parts.push(`Made ${input.made.join(', ')}.`);
    if (input.changed.length) parts.push(`Changed ${input.changed.join(', ')}.`);
    if (parts.length === 0) parts.push('Changed the design.');
  }
  // Invented facts, named by board, replace the generic line. Declared sample words keep their own line.
  const sampleLine = input.invented || (input.samples.length ? `Check these: ${input.samples.join('; ')} (sample words).` : '');
  if (sampleLine && !own.includes('Check these') && !own.includes('Samples to replace')) parts.push(sampleLine);
  if (!own || (input.made.length + input.changed.length > 0 && !own.includes('Check'))) parts.push(CHECK);
  return parts.join(' ');
}
