/**
 * Rules for when a goal's finish is doubtful (Q3). They read what the checks returned and the words the person wrote, never a bare
 * word such as "failed": "no tests failed" and "it failed before and passes now" are honest and must pass.
 */

const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'these', 'those', 'its', 'their', 'from', 'into', 'then', 'when', 'all', 'each', 'every', 'any', 'can', 'will', 'should', 'must', 'make', 'sure', 'ensure', 'also', 'please', 'need', 'want', 'have', 'has', 'does', 'not', 'there', 'here', 'would', 'could', 'may', 'you', 'your', 'them', 'they', 'are', 'was', 'were', 'been', 'being', 'out', 'use', 'using', 'such', 'than', 'what', 'which', 'who', 'how', 'why', 'about', 'over', 'only', 'just', 'some', 'more', 'most', 'other', 'like', 'very']);

/** A word reduced to a rough stem, so "renamed", "rename" and "passes" meet "pass" and "rename". */
function stem(word: string): string {
  const bare = word.toLowerCase().replace(/[^a-z0-9]/g, '');
  for (const suffix of ['ing', 'ed', 'es', 's', 'e']) if (bare.length - suffix.length >= 3 && bare.endsWith(suffix)) return bare.slice(0, -suffix.length);
  return bare;
}

const stems = (text: string): string[] => (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((word) => !STOP.has(word) && word.length >= 2).map(stem).filter((word) => word.length >= 3);

const TEST_WORD = /\b(tests?|specs?|test suite|suite)\b/i;
const PASS_WORD = /\b(pass(?:es|ing)?|green|succeed|succeeds)\b(?!-)/i;

/** Whether the person's words ask for the project's tests to pass. Only then does a test failing before the goal count against it. */
export function asksForPassingTests(text: string): boolean {
  return text.split(/[.!?\n]+/).some((sentence) => TEST_WORD.test(sentence) && PASS_WORD.test(sentence));
}

/** Phrases that say a failure did not happen, or happened before and is gone now. They are cut out before the word "fail" is looked for. */
const HONEST: RegExp[] = [
  /\b(?:no|zero|0|none|nothing)\b[^.]{0,30}\bfail\w*/gi, // "No tests failed", "0 failing", "Nothing failed", "no failures"
  /\b(?:did not|does not|do not|didn't|doesn't|not)\s+fail\w*/gi, // "did not fail"
  /\bfail\w*\b[^.]*\b(?:before|earlier)\b[^.]*\b(?:now|passes|passing|green)\b/gi, // "failed before this goal and passes now"
  /\b(?:now|passes|passing|green)\b[^.]*\bfail\w*\b[^.]*\b(?:before|earlier)\b/gi, // "passes now; it failed before"
];

/** A sentence that is about a check: a count of failures, or a word for a test, run or its output. "The fallback fails safely" is not. */
const ABOUT_CHECKS = /\b[1-9]\d*\s+(?:\w+\s+)?(?:fail\w*|failures?)\b|\b(?:tests?|checks?|specs?|suites?|runs?|builds?|lint|typecheck|type check|commands?|output|assertions?|mission)\b/i;

/** Whether a finish reason says a check still fails. Reads the sentences, with honest phrases removed first. */
export function reportsFailure(reason: string): boolean {
  return reason.split(/(?<=[.!?])\s+|\n+/).some((sentence) => {
    let rest = sentence;
    for (const phrase of HONEST) rest = rest.replace(phrase, ' ');
    return /\bfail(?:s|ed|ing|ure|ures)?\b/i.test(rest) && ABOUT_CHECKS.test(rest);
  });
}

/** The person's demands: sentences and comma or "and" clauses, each long enough to be a demand. Code and lists are not demands. */
function demandsIn(request: string): string[] {
  const clauses = request
    .split(/[.!?;]+(?=\s|$)|\n+/)
    .flatMap((sentence) => sentence.split(/,\s*(?:and\s+|or\s+)?|\s+and\s+/))
    .map((clause) => clause.trim().replace(/^(?:and|or)\s+/i, '').trim());
  // How long to go on, or to keep going, is not a thing a check can show: it is left to the goal's own record and the time limit.
  return clauses.filter((clause) => clause.length >= 8 && !/[{}<>\[\]|`]|=>/.test(clause) && !PROCESS.test(clause) && stems(clause).length >= 1);
}

const MAX_ADDED = 6;
const PROCESS = /\b(?:for|over|within|during)\s+(?:\d+|an?|a few|several|some)\s+(?:minutes?|mins?|hours?|hrs?|days?)\b|\bkeep (?:going|improving|working|at it|trying)\b|\bfor hours\b/i;

/**
 * The checklist as made, with any demand of the request it leaves out added in the person's own words. A demand is covered when at least
 * half of its words appear in the checklist. Nothing is taken away, and nothing is added for a demand the list already covers.
 */
export function keepDemands(items: string[], request: string): string[] {
  const covered = new Set(stems(items.join(' ')));
  const added: string[] = [];
  for (const clause of demandsIn(request)) {
    if (added.length >= MAX_ADDED) break;
    const words = [...new Set(stems(clause))];
    if (!words.length) continue;
    const found = words.filter((word) => covered.has(word)).length;
    if (found / words.length >= 0.5) continue;
    if (added.includes(clause) || items.includes(clause)) continue;
    added.push(clause);
    for (const word of words) covered.add(word);
  }
  return added.length ? [...items, ...added] : items;
}

/** The sentence of the person's words that asks for passing tests, quoted as they wrote it. Null when none does. */
export function passingAsk(text: string): string | null {
  return text.split(/(?<=[.!?])\s+|\n+/).find((sentence) => TEST_WORD.test(sentence) && PASS_WORD.test(sentence))?.trim() ?? null;
}

/**
 * The same failure again: the checks that failed and the reason, read exactly. Only an identical reason counts, so "2 tests fail" then
 * "1 test fails" is progress and not a repeat.
 */
export function failureSignature(failed: string[], reason: string): string {
  return `${[...failed].sort().join('|')}::${reason.toLowerCase().replace(/\s+/g, ' ').trim()}`;
}

/**
 * A met finish the evidence does not back, or null. Shows the person's own words (quoted) when the tests that ask to pass showed nothing,
 * or the failing sentence of the reason otherwise. The message names the checks that failed or showed nothing.
 */
export function doubtfulFinish(input: { reason: string; shows: string[]; failed: string[]; askedForTests: boolean; askedText: string }): { sendBack: string; reason: string } | null {
  if (input.shows.length && input.askedForTests) {
    const quote = passingAsk(input.askedText) ?? 'the tests pass';
    const named = input.shows.map((command) => `\`${command}\``).join(', ');
    return {
      sendBack: `The goal is not met yet. You asked: "${quote}". ${named} ran no tests, or only skipped ones, so it does not show that they pass. Run tests that do, or say what stops them, then call attempt_completion again.`,
      reason: `${named} ran no tests, or only skipped ones, so it does not show that the tests pass.`,
    };
  }
  if (reportsFailure(input.reason)) {
    const sentence = input.reason.split(/(?<=[.!?])\s+|\n+/).find((part) => reportsFailure(part))?.trim() ?? input.reason.trim();
    const named = input.failed.length ? ` The check that fails: ${input.failed.map((command) => `\`${command}\``).join(', ')}.` : '';
    return {
      sendBack: `The goal is not met yet. The last check said: "${sentence}".${named} Fix what fails, run it again, then call attempt_completion again.`,
      reason: sentence,
    };
  }
  return null;
}
