/**
 * Catches a reply that says an action was done when no action of that kind ran and succeeded in the same turn. It reads the
 * reply's own words and the turn's own results, with no model call. It is deliberately narrow: only a plain first-person
 * statement of a finished action counts. Anything negated, conditional, quoted, dated before this turn, or about someone else
 * is left alone, because a wrong correction is worse than a missed one.
 */

const PAST_ACTION = /\bI(?:['’]ve|\s+have|\s+just|\s+had)?(?:\s+(?:now|also|both|just))*\s+(sent|emailed|forwarded|texted|deleted|removed|trashed|added|booked|scheduled|created|saved|installed|moved|shared|cancel+ed|replied)\b/i;
/** A reply that opens with the verb alone: "Sent.", "Deleted!". */
const BARE_ACTION = /^\s*(sent|emailed|deleted|removed|added|booked|scheduled|created|saved|installed|moved|shared|cancel+ed|replied)\s*[.!](?:\s|$)/i;
/** "Sent to Sam.", "Deleted the file.": the verb opens the sentence with no subject. A question or "Sent by ..." is not one. */
const LEADING_ACTION = /^\s*(sent|emailed|deleted|removed|added|booked|scheduled|created|saved|installed|moved|shared|cancel+ed|replied)\s+(?!by\b)\S/i;
/** "Approved and sent both", "Done, sent": an opening word, then the verb, with no subject. */
const OPENING_ACTION = /^\s*(?:approved|done|all done|sorted)\b[^.!?]*?\b(sent|emailed|deleted|removed|added|booked|scheduled|created|saved|installed|moved|shared|cancel+ed)\b/i;
/** Words that make a sentence negated, conditional or unsure. */
const NOT_A_CLAIM = /\b(not|no|never|nothing|none|nobody|neither|cannot|unable|failed|fail|will|would|shall|should|could|might|may|if|once|until|when|ready|going|want|wanted|ask|asked|waiting)\b|n['’]t\b|\bI['’]ll\b|\bI['’]d\b/i;
/** Words that put the action before this turn, which is not a claim about it. */
const EARLIER = /\b(earlier|previous|previously|last|yesterday|ago|before|already|the other day|this morning|last night|january|february|march|april|june|july|august|september|october|november|december)\b/i;
/** Anything in quotation marks is someone else's words, or a quoted reply. */
const QUOTED = /["“”„]/;

/** The sentences of a reply, split at full stops, marks and line breaks. */
const sentences = (text: string): string[] => text.split(/(?<=[.!?])\s+|\n+/u).map((item) => item.trim()).filter(Boolean);

/** Whether one sentence states, in the first person, an action that is already done. */
export function claimsDone(sentence: string): boolean {
  if (QUOTED.test(sentence) || NOT_A_CLAIM.test(sentence) || EARLIER.test(sentence)) return false;
  if (sentence.trimEnd().endsWith('?')) return false;
  return PAST_ACTION.test(sentence) || BARE_ACTION.test(sentence) || LEADING_ACTION.test(sentence) || OPENING_ACTION.test(sentence);
}

/** Whether a reply says, in the first person, that something was done. */
export function claimsAction(text: string): boolean {
  return sentences(text).some(claimsDone);
}

/** The words a reply gets when it claimed an action that did not run. Short, plain, and the same for any channel. */
export function correctionWords(state: { waiting: boolean; failed: boolean }): string {
  if (state.waiting) return 'Correction: that is not done yet. It is waiting for your yes below.';
  if (state.failed) return 'Correction: that did not happen. The action did not go through, so nothing was done.';
  return 'Correction: that did not happen. No action was taken in this reply.';
}
