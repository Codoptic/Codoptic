import { ranNoTests, testsFailedInOutput } from '../checkCommands';
import { isNonCode } from '../validationBaseline';
import type { ValidationRunResult } from '../validationRunner';

/**
 * When the second check on an edit can be skipped, and when the person has said not to run anything.
 *
 * The skip is only for a small change (under SMALL_CHANGE_LINES lines added or removed over the whole run) that the project's own tests
 * passed after its last edit, with at least one test really run. Anything else is checked as before. A goal's own ending uses the check,
 * so a goal run is never skipped.
 */
export const SMALL_CHANGE_LINES = 20;

type LedgerLike = ReadonlyMap<string, { beforeContent?: string; afterContent: string; deleted?: boolean; existedBefore?: boolean }>;

/* ---------- what the person said ---------- */

// A negation right before a run word, with the thing not run after it. "Don't run away" has no such object, so it does not count.
const NEGATED_RUN = /\b(?:(?:don['’]?t|do\s+not|never|please\s+don['’]?t|please\s+do\s+not|needn['’]?t)(?:\s+(?:need|have|want)(?:\s+you)?\s+to)?|no\s+need\s+to|not\s+to|without|skip(?:ping)?|avoid(?:ing)?|stop|refrain\s+from)\s+(?:this\s+time\s+|now\s+|at\s+all\s+|yet\s+|ever\s+|be\s+)?(?:run|running|runs|execute|executing|launch|launching|start|starting)\b/i;
// "Run nothing", "run anything": the same negation written the other way round.
const RUN_NOTHING = /\b(?:run|execute|launch)\s+(?:nothing|anything|everything)\b/i;
// What is not run must be all of it, or the checks themselves. "The build" is not in the list, so "don't run the build" leaves the tests on.
const ALL_OR_CHECKS = /^\s*(?:(?:any|all|of|the|these|those|your|every|this|that|my|our)\s+)*(?:anything|everything|nothing|commands?|checks?|tests?|test\s+suite|testing|validation|code|scripts?|programs?)(?![\w-])/i;
const SKIP_CHECKS = /\bskip\s+(?:all\s+|any\s+|the\s+)?(?:checks?|tests?|testing|validation)\b/i;
// A request to run something, at the start of a clause, after words like "ok" or "please". Never a negated one.
const ASKS_TO_RUN = /^\s*(?:(?:ok|okay|yes|yeah|now|please|and|then|also|just|so|can\s+you|could\s+you|would\s+you|you\s+can|you\s+should|go\s+ahead\s+and|feel\s+free\s+to|let'?s|let\s+us|i\s+want\s+you\s+to|i\s+need\s+you\s+to|do|go\s+and)\s+)*(?:run|execute|launch|re-?run)\b/i;
// Where the run is meant: production or a server is not the person's own checks here.
const SCOPED_ELSEWHERE = /\b(?:in|on|against|to)\s+(?:the\s+)?(?:production|prod|live|staging|server|remote|customers?)\b/i;

function clauses(text: string): string[] {
  return text.split(/[.!?;\n]+|,|\bbut\b/i).map((part) => part.trim()).filter(Boolean);
}

function stopsAllRuns(clause: string): boolean {
  if (SCOPED_ELSEWHERE.test(clause)) return false;
  if (SKIP_CHECKS.test(clause)) return true;
  if (RUN_NOTHING.test(clause)) return true;
  const negated = NEGATED_RUN.exec(clause);
  return Boolean(negated && ALL_OR_CHECKS.test(clause.slice(negated.index + negated[0].length)));
}

/** "stop" or "run" when a message decides it, null when it says nothing either way. A request to run wins over a negation in the same message. */
function verdictOf(text: string): 'stop' | 'run' | null {
  let stop = false;
  for (const clause of clauses(text)) {
    if (ASKS_TO_RUN.test(clause) && !RUN_NOTHING.test(clause)) return 'run';
    if (stopsAllRuns(clause)) stop = true;
  }
  return stop ? 'stop' : null;
}

/** True when the person's latest word on running says not to run anything (or the checks). Read from the person's own messages only. */
export function noChecksAsked(messages: readonly string[] = []): boolean {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const verdict = verdictOf(messages[index] ?? '');
    if (verdict) return verdict === 'stop';
  }
  return false;
}

/* ---------- how much changed ---------- */

function lineCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  if (!text) return counts;
  for (const line of text.split('\n')) counts.set(line, (counts.get(line) ?? 0) + 1);
  return counts;
}

/** Lines added plus lines removed, as a multiset difference. A moved line counts twice, which only makes the check run more often. */
function lineDelta(before: string, after: string): number {
  const was = lineCounts(before);
  const now = lineCounts(after);
  let total = 0;
  for (const [line, count] of now) total += Math.max(0, count - (was.get(line) ?? 0));
  for (const [line, count] of was) total += Math.max(0, count - (now.get(line) ?? 0));
  return total;
}

/** Changed lines over the whole run, in code files only. Prose, images and settings are left out, as the check leaves them out. */
export function changedLineCount(ledger: LedgerLike): number {
  let total = 0;
  for (const [file, entry] of ledger) {
    if (isNonCode(file)) continue;
    const before = entry.existedBefore === false ? '' : (entry.beforeContent ?? '');
    const after = entry.deleted ? '' : entry.afterContent;
    total += lineDelta(before, after);
  }
  return total;
}

/* ---------- the project's tests ---------- */

/** How many tests passed, from the summary line the runner printed. Null when no summary is recognised: then the check is not skipped. */
function passedCount(output: string): number | null {
  const counts: number[] = [];
  for (const match of output.matchAll(/(\d+)\s+passed\b/gi)) counts.push(Number(match[1]));
  for (const match of output.matchAll(/^\s*(?:ℹ|#)\s+pass\s+(\d+)\s*$/gm)) counts.push(Number(match[1]));
  if (!counts.length) return null;
  return Math.max(...counts);
}

/** A test run that passed and really ran at least one test: not failed, not all skipped, not "no tests found". */
export function realTestPass(run: ValidationRunResult): boolean {
  if (run.status !== 'passed' || testsFailedInOutput(run.output) || ranNoTests(run.output)) return false;
  const passed = passedCount(run.output);
  return passed !== null && passed > 0;
}

const TEST_KINDS = new Set(['test', 'e2e']);
const testRecords = new WeakMap<object, { mark: string; runs: ValidationRunResult[] }>();

/** Keeps the project's test runs against the state of the change they ran on. A run on an older state is dropped when the change moves on. */
export function noteTestRuns(holder: object, mark: string, runs: readonly ValidationRunResult[]): void {
  const tests = runs.filter((run) => TEST_KINDS.has(run.kind));
  if (!tests.length) return;
  const prior = testRecords.get(holder);
  const kept = prior && prior.mark === mark ? prior.runs : [];
  testRecords.set(holder, { mark, runs: [...kept, ...tests] });
}

/** True when the project's tests passed on exactly this state of the change, nothing failed on it, and at least one test really ran. */
export function testsPassedSince(holder: object, mark: string): boolean {
  const record = testRecords.get(holder);
  if (!record || record.mark !== mark || !record.runs.length) return false;
  if (record.runs.some((run) => run.status === 'failed')) return false;
  return record.runs.some(realTestPass);
}

/** Why the second check is skipped, or null when it must run. Read from facts already on the run; any unknown fact means it runs. */
export function skipIndependentCheck(ctx: { ledger: LedgerLike; goalEvidence?: unknown }, holder: object, mark: string): string | null {
  if (ctx.goalEvidence) return null;
  const lines = changedLineCount(ctx.ledger);
  if (lines >= SMALL_CHANGE_LINES) return null;
  if (!testsPassedSince(holder, mark)) return null;
  return `${lines} changed line${lines === 1 ? '' : 's'}, and the project's tests passed after the last edit`;
}
