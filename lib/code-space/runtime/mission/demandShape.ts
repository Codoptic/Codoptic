/**
 * Whether the words a model quoted as asking for passing tests really ask for it, read from the clause they sit in. A description
 * of a past run ("The previous run passed all the tests, so keep that behaviour.") is not a demand. The rule can only turn a yes
 * into a no; it never makes a no into a yes, and no model is called.
 */

/** Words that ask for something to be done to a result. */
const ASKS = /\b(?:make|makes|get|gets|fix|fixes|ensure|ensures|keep|keeps|stop|stops|must|should|need|needs|want|wants|until|require|requires|required|succeed|succeeds)\b/gi;
/** Words about a result: a pass, a green run, a failure to clear. "Passed" is a past report and is left out. */
const RESULT = /\b(?:pass|passes|passing|green|succeed|succeeds|working|fail|fails|failing|failure|failures|broken|red)\b/gi;
/** A negation just before an ask: "not required", "never fix". */
const NEGATED = /\b(?:not|never|no|optional)\b|n['’]t\b/i;

/** Verbs that act on a result: "fix them", "make it pass". Only these may come before their result. */
const ACTS_ON_RESULT = /\b(?:make|makes|get|gets|fix|fixes|stop|stops)\b/i;

/** One clause of a request (split at a full stop, a question mark, an exclamation mark or a semicolon). */
function asksInClause(clause: string): boolean {
  const asks = [...clause.matchAll(ASKS)].filter((match) => !NEGATED.test(clause.slice(Math.max(0, match.index! - 14), match.index!)));
  if (!asks.length) return false;
  const results = [...clause.matchAll(RESULT)].map((match) => match.index!);
  if (!results.length) return false;
  // A result word at or after an ask: "make the tests pass", "fix the failing tests", "Last run failed, so fix the failing tests".
  if (asks.some((ask) => results.some((at) => at >= ask.index!))) return true;
  // A result word before an action on it: "The tests are broken, please fix them." A state verb ("keep") does not count.
  return asks.some((ask) => ACTS_ON_RESULT.test(ask[0]) && results.some((at) => at < ask.index!));
}

/**
 * Whether the sentence that holds the quote asks for a pass. No quote, or a quote that is not in the request, is no.
 */
export function isDemandShaped(quote: string | null, request: string): boolean {
  if (!quote) return false;
  const norm = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();
  const wanted = norm(quote);
  if (wanted.length < 3) return false;
  const sentences = request.split(/(?<=[.!?])\s+|\n+/u).filter((item) => norm(item).includes(wanted));
  const place = sentences.length ? sentences : [quote];
  return place.some((sentence) => sentence.split(/[;.!?]/).some((clause) => asksInClause(clause)));
}
