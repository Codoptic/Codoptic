/**
 * The rules for when a goal's finish is doubtful. Code decides only what is certain: a count of failures in a sentence, a word of the
 * person's quoted back, a question or a greeting. Anything else is a model's yes or no, one sentence at a time, because the free models
 * judge a single line reliably and a list poorly.
 */

/** The words of a text as written, lower-cased and with single spaces, so a quote can be found in it word for word. */
const plain = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();

/** Whether the quote the model gave is really in the person's words. An answer whose quote is not found is no answer. */
export function quoteIsInRequest(quote: string, request: string): boolean {
  const wanted = plain(quote);
  return wanted.length >= 3 && plain(request).includes(wanted);
}

/** The sentences of a text, split only where a full stop, question mark or new line is followed by a space or the end. */
export function sentencesOf(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n+/).map((part) => part.trim()).filter(Boolean);
}

/** Failure counts that are certain by themselves: "3 failed, 9 passed", "one test fails", "2 tests still fail". */
const NUMBER = '(?:[1-9]\\d*|one|two|three|four|five|six|seven|eight|nine|ten)';
const TESTS_FAIL = new RegExp(`\\b${NUMBER}\\s+(?:unit\\s+)?(?:tests?|specs?|checks?|suites?|test files?)\\s+(?:still\\s+|are\\s+|is\\s+)*(?:fails?|failed|failing)\\b`, 'i');
const RUN_SUMMARY = /\b[1-9]\d*\s+failed\s*(?:[,.;|)]|$)/i;
/** Words that put the failure in the past or say it was put right: "the 2 failing tests now pass". The model reads those. */
const PUT_RIGHT = /\b(?:now|before|earlier|previous(?:ly)?|originally|initially|at first|first run|used to|no longer|fixed|repaired|resolved)\b/i;

/** Whether a finish reason states a failure in a number, which is certain without asking a model. "No failures" is not one. */
export function countsFailure(reason: string): boolean {
  return sentencesOf(reason).some((sentence) => !PUT_RIGHT.test(sentence) && (TESTS_FAIL.test(sentence) || RUN_SUMMARY.test(sentence)));
}

/** The sentences of a reason with a fail word in them, which a model is asked about one at a time. */
export function failSentences(reason: string): string[] {
  return sentencesOf(reason).filter((sentence) => /\bfail/i.test(sentence));
}

/** A question, a greeting or a thank-you is not a demand: it is skipped in code, the one case where code is certain. */
const NOT_A_DEMAND = /^(?:hi|hello|hey|thanks|thank you|cheers|good (?:morning|afternoon|evening))\b/i;

/**
 * The sentences of the person's words that might be demands, in order. A request of one sentence has nothing to split, so it has none to
 * ask about. Code, shown by braces, arrows or semicolons, is not a demand either.
 */
export function demandSentences(request: string): string[] {
  const sentences = sentencesOf(request);
  if (sentences.length <= 1) return [];
  return sentences.filter((sentence) => sentence.length >= 8 && !sentence.endsWith('?') && !NOT_A_DEMAND.test(sentence) && !/[{}<>\[\]|`;]|=>/.test(sentence));
}

/** Most demands a list can take from a request that the model did not make. */
export const MAX_ADDED_DEMANDS = 6;

/**
 * Adds each demand of the person's words that the checklist leaves out. The model is asked about every candidate sentence together, with
 * the whole request and the list in view, and a sentence is added only on two clear yeses. No answer, or a doubt, adds nothing.
 */
export async function addMissingDemands(
  items: string[],
  request: string,
  ask: (sentence: string) => Promise<{ mustHold: boolean; missing: boolean }>,
): Promise<string[]> {
  const candidates = demandSentences(request).slice(0, MAX_ADDED_DEMANDS * 2);
  if (!candidates.length) return items;
  const answers = await Promise.all(candidates.map((sentence) => ask(sentence).catch(() => ({ mustHold: false, missing: false }))));
  const added: string[] = [];
  candidates.forEach((sentence, index) => {
    const answer = answers[index]!;
    if (answer.mustHold && answer.missing && added.length < MAX_ADDED_DEMANDS && !items.includes(sentence)) added.push(sentence);
  });
  return added.length ? [...items, ...added] : items;
}

/** The same failure again: the checks that failed and the reason, read exactly. Only an identical reason counts. */
export function failureSignature(failed: string[], reason: string): string {
  return `${[...failed].sort().join('|')}::${reason.toLowerCase().replace(/\s+/g, ' ').trim()}`;
}

/**
 * A met finish the evidence does not back, or null. When the tests that the person asked to pass showed nothing, that is sent back with
 * the person's quoted words. A reason that states a failure in a certain count is sent back. Any other sentence with a fail word is
 * asked about, and sent back only on a yes.
 */
export async function doubtfulFinish(input: {
  reason: string;
  shows: string[];
  failed: string[];
  askedForTests: boolean;
  /** The person's words that ask for passing tests, quoted exactly; null when none. */
  quote: string | null;
  askFails: (sentence: string) => Promise<boolean>;
}): Promise<{ sendBack: string; reason: string } | null> {
  if (input.shows.length && input.askedForTests && input.quote) {
    const named = input.shows.map((command) => `\`${command}\``).join(', ');
    return {
      sendBack: `The goal is not met yet. You asked: "${input.quote}". ${named} ran no tests, or only skipped ones, so it does not show that they pass. Run tests that do, or say what stops them, then call attempt_completion again.`,
      reason: `${named} ran no tests, or only skipped ones, so it does not show that the tests pass.`,
    };
  }
  const named = input.failed.length ? ` The check that fails: ${input.failed.map((command) => `\`${command}\``).join(', ')}.` : '';
  const certain = sentencesOf(input.reason).find((sentence) => countsFailure(sentence));
  const sentence = certain ?? (await firstYes(failSentences(input.reason), input.askFails));
  if (!sentence) return null;
  return {
    sendBack: `The goal is not met yet. The last check said: "${sentence}".${named} Fix what fails, run it again, then call attempt_completion again.`,
    reason: sentence,
  };
}

/** The first sentence the model says still fails, asked one at a time; at most three are asked. */
async function firstYes(sentences: string[], ask: (sentence: string) => Promise<boolean>): Promise<string | null> {
  for (const sentence of sentences.slice(0, 3)) if (await ask(sentence).catch(() => false)) return sentence;
  return null;
}
