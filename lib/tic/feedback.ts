/**
 * The person's good or bad mark on one of Tic's replies. The mark is kept on this Mac, on the reply's own line in the thread,
 * and goes nowhere else. The reason for a bad mark is the person's own words: the latest few are passed to the model as
 * things to follow. A mark on a private reply is left out of any prompt that goes to a cloud model.
 */
import type { Entry, Feedback } from './types';
import { FEEDBACK_FACTS_MAX, FEEDBACK_REASON_MAX } from './types';
import { readThread, setEntryFeedback } from './store';

export type RateResult = { ok: true } | { ok: false; error: string };

/** Marks a reply good or bad, or clears the mark with null. Only Tic's own replies can be marked. */
export async function rateReply(ticId: string, entryId: string, rating: 'good' | 'bad' | null, reason?: string): Promise<RateResult> {
  const found = (await readThread(ticId)).find((entry) => entry.id === entryId);
  if (!found || found.role !== 'tic') return { ok: false, error: 'That reply cannot be marked.' };
  const words = rating === 'bad' ? cleanReason(reason) : '';
  const feedback: Feedback | null = rating === null ? null : { rating, ...(words ? { reason: words } : {}), at: Date.now() };
  return (await setEntryFeedback(ticId, entryId, feedback)) ? { ok: true } : { ok: false, error: 'That reply cannot be marked.' };
}

function cleanReason(reason: string | undefined): string {
  return (reason ?? '').replace(/\s+/g, ' ').trim().slice(0, FEEDBACK_REASON_MAX);
}

/**
 * The reasons the person gave for bad replies, newest first, for the prompt. Private replies are left out when the model is
 * a cloud one. Bounded to a few short lines, with repeats dropped.
 */
export function feedbackFacts(entries: readonly Entry[], { cloud }: { cloud: boolean }): string[] {
  const reasons: string[] = [];
  for (let index = entries.length - 1; index >= 0 && reasons.length < FEEDBACK_FACTS_MAX; index -= 1) {
    const entry = entries[index]!;
    const mark = entry.feedback;
    if (!mark || mark.rating !== 'bad' || !mark.reason) continue;
    // A reason given on a morning brief goes to the next brief only, from its own list the person can clear.
    if (entry.digest === 'brief') continue;
    if (cloud && entry.private) continue;
    const words = cleanReason(mark.reason);
    if (words && !reasons.includes(words)) reasons.push(words);
  }
  return reasons;
}
