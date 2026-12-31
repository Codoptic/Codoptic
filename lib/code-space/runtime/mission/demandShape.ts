/**
 * Whether the words a model quoted as asking for passing tests only tell how an earlier run went ("The previous run passed all the
 * tests, so keep that behaviour."). Anything else stands as a demand: most are plain statements ("Done when all tests pass"), and
 * reading one as history would excuse failures the person wants gone.
 */

/** A result told as over. "Have passed" and "until they passed" still ask for it, and are left out below. */
const TOLD = /\b(?:passed|succeeded|(?:was|were)\s+(?:all\s+)?(?:green|passing|working|fine)|used to (?:pass|work|succeed))\b/i;
const STILL_ASKS = /\b(?:until|unless|once|when|if|must|should|shall|need|needs|want|has|have|having|again|back|restore)\b/i;
const RESULT = /\b(?:pass|passes|passed|passing|green|succeeds?|succeeded|working|works?|fail|fails|failed|failing|failures?|broken|break|breaks|breaking|red|errors?)\b/i;

/** True only when every part of the quoted sentence that speaks of a result tells of an earlier run. */
export function tellsOfPastRun(quote: string, request: string): boolean {
  const plain = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();
  const wanted = plain(quote);
  const holding = request.split(/(?<=[.!?])\s+|\n+/u).filter((sentence) => wanted && plain(sentence).includes(wanted));
  const parts = (holding.length ? holding : [quote]).flatMap((sentence) => sentence.split(/[;:]|,|\b(?:so|but|and|then)\b/i));
  const results = parts.filter((part) => RESULT.test(part));
  return results.length > 0 && results.every((part) => TOLD.test(part)) && !parts.some((part) => STILL_ASKS.test(part));
}
