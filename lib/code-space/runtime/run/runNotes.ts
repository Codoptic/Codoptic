/**
 * Notes from Codoptic to the agent, given between two of its turns (W1 review 3). They are information, never the person's words:
 * they reach the conversation as a note, not through personWrote. Each run keeps a few until the loop takes them.
 */
import { CHECK_IN_MEMORY_LINE } from '../memoryManager';

const pending = new Map<string, string[]>();
/** The last text sent for each kind of note in a run, so alternating kinds do not repeat each other (W1 review). */
const lastSent = new Map<string, string>();

/** Queues a note of one kind for the agent of this run, unless it is the same text as the last note of that kind. Returns whether it was queued. */
export function offerAgentNote(runId: string, text: string, kind: 'check' | 'time' | 'stuck' | 'memory'): boolean {
  const key = `${runId}:${kind}`;
  if (lastSent.get(key) === text) return false;
  lastSent.set(key, text);
  pending.set(runId, [...(pending.get(runId) ?? []), text].slice(-5));
  return true;
}

/** The notes waiting for this run, taken once. */
export function takeAgentNotes(runId: string): string[] {
  const notes = pending.get(runId) ?? [];
  pending.delete(runId);
  return notes;
}

const HEADING = 'Note from Codoptic, not from the person. It is information only: no new requirement, and nothing to do when all is well.';

/** Said once in a run, with its first check beside the work: a lesson may be proposed as a memory. It waits for nobody. */
export function memoryNote(): string {
  return `${HEADING}\n- ${CHECK_IN_MEMORY_LINE}`;
}

/** The note for one look at the goal's checks beside the work, or null when there is nothing new to say. */
export function checkNote(input: { failed: string[]; passed: string[]; unchecked: string[]; openRequirements: number; timeLine?: string }): string | null {
  const lines: string[] = [];
  if (input.failed.length) lines.push(`In a copy, while you work, these checks fail now: ${input.failed.join(', ')}.`);
  else if (input.passed.length) lines.push(`In a copy, while you work, these checks pass now: ${input.passed.join(', ')}.`);
  if (input.unchecked.length) lines.push(`These could not be checked beside the work, so they are checked at the end: ${input.unchecked.join(', ')}.`);
  if (input.timeLine) lines.push(input.timeLine);
  if (!input.failed.length && input.passed.length && input.openRequirements === 0 && !input.unchecked.length) lines.push('All checks pass and no requirement is open: you can finish now.');
  return lines.length ? `${HEADING}\n${lines.map((line) => `- ${line}`).join('\n')}` : null;
}

/** Stuck (W1 review 4): the same checks fail at two looks in a row, with no requirement newly shown in between. */
export interface StuckState {
  signature: string;
  shape: number;
  sameInRow: number;
  said: boolean;
}

export function nextStuck(state: StuckState | undefined, failed: string[], shape: number): { state: StuckState; stuck: boolean } {
  const signature = [...failed].sort().join('|');
  const same = failed.length > 0 && state !== undefined && signature === state.signature && shape === state.shape;
  const sameInRow = same ? state!.sameInRow + 1 : failed.length ? 1 : 0;
  const stuck = sameInRow >= 2 && !(state?.said && same);
  return { state: { signature, shape, sameInRow, said: stuck || (same && Boolean(state?.said)) }, stuck };
}

/** What the agent is told when it is stuck, with the failing check's name. */
export function stuckNote(failed: string[]): string {
  return `${HEADING}\n- ${failed.join(', ')} failed at the last two checks, and nothing new has been shown since. Try a different cause, not the same change again.`;
}
