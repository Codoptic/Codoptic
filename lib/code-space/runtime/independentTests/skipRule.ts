import { ranNoTests, testsFailedInOutput } from '../checkCommands';
import { isTestPath } from '../completionEvidence';
import { isNonCode } from '../validationBaseline';
import type { ValidationRunResult } from '../validationRunner';

/**
 * When the second check on an edit can be skipped, and when the person has said not to run anything.
 *
 * The skip is only for a small change (under SMALL_CHANGE_LINES lines added or removed over the whole run) that the project's own tests
 * passed after its last edit, with at least one test really run and no earlier test rewritten in the same run. Anything else is checked as before. A goal's own ending uses the check,
 * so a goal run is never skipped.
 */
export const SMALL_CHANGE_LINES = 20;

type LedgerLike = ReadonlyMap<string, { beforeContent?: string; afterContent: string; deleted?: boolean; existedBefore?: boolean }>;

/* ---------- what the person said ---------- */

// Only an instruction spoken to the agent counts: the clause itself starts with the negation, after a few words such as "please" or "you".
// Quoted text, code and pasted blocks are removed first, and "when in doubt" means no: an unwanted check is a small harm, a missing one is a big harm.
const QUOTED = /```[\s\S]*?```|<pasted_content[\s\S]*?<\/pasted_content>|"[^"\n]*"|\u201c[^\u201d\n]*\u201d|`[^`\n]*`/g;
const FILLERS = /^(?:(?:please|pls|just|and|but|you|also|now|so|ok|okay|yes|then|simply|can\s+you|could\s+you)\s+)*/i;
const DONT = "(?:don['\u2019]?t|do\\s+not|never|please\\s+don['\u2019]?t|please\\s+do\\s+not|needn['\u2019]?t|no\\s+need\\s+to|(?:don['\u2019]?t|do\\s+not)\\s+(?:need|have|want)(?:\\s+you)?\\s+to)";
const NEGATED_RUN = new RegExp(`^${DONT}\\s+(?:(?:this\\s+time|for\\s+now|yet|now|at\\s+all|ever|be)\\s+)*(run|running|runs|execute|executing|launch|launching|test|testing)\\b(.*)$`, 'i');
// What is not run must be all of it, or the checks themselves. "The build" is not in the list, so "don't run the build" leaves the tests on.
const ALL_OR_CHECKS = /^\s*(?:(?:any|all|of|the|these|those|your|every|this|that|my|our)\s+)*(?:anything|everything|nothing|commands?|checks?|tests?|test\s+suite|testing|validation|code|scripts?|programs?)(?![\w-])/i;
const RUN_NOTHING = /^(?:run|execute|launch)\s+(?:nothing|anything)(?:\s+(?:at\s+all|else|here|please))?\s*$/i;
const ASKS_TO_RUN = /^(?:run|execute|launch|re-?run)\b/i;
const NO_TESTS_PLEASE = /^no\s+(?:tests?|checks?|testing|validation)\s+please\b/i;
const WITHOUT_RUNNING_ANYTHING = /^without\s+running\s+anything\b/i;
// The whole clause and nothing more: "skip tests in CI" is a feature, not an instruction to the agent.
const SKIP_ALL = /^(?:skip|stop\s+running)\s+(?:(?:all|any|the)\s+)*(?:checks?|tests?|testing|validation)$/i;
const EDIT_ASKED = /\b(?:edit|change|fix|update|rename|modify|rewrite)\b/i;
const LIMITED = /\b(?:this\s+time|for\s+now|yet)\b/i;
// "Just make the edit" is about the edit asked for in that message, so what was said with it ends with it.
const THIS_EDIT_ONLY = /\b(?:just|only|simply)\s+(?:(?:make|do|apply)\s+(?:the|this|that|these|those)\s+(?:\w+\s+)?(?:edits?|changes?|fix(?:es)?|updates?|renames?)|(?:edit|change|fix|update|rename)\s+(?:it|the|this|that))\b/i;
// A later request for tests, or for passing ones, wants them run. In the message that says not to run anything, that word still wins.
const WANTS_TESTS = /\b(?:(?:with|add|write|include|update|extend)\s+(?:(?!no\b|any\b)\w+\s+){0,2}tests\b|(?:add|write|include)\s+a\s+(?:\w+\s+)?test\s+(?:for|that|to)\b|tests?\s+(?:must|should|have\s+to|has\s+to|need\s+to|needs\s+to)\s+pass\b|(?:sure|until)\s+(?:\w+\s+){0,3}tests?\s+(?:still\s+)?pass)/i;
// Where the run is meant: production or a server is not the person's own checks here.
const SCOPED_ELSEWHERE = /\b(?:in|on|against|to)\s+(?:the\s+)?(?:production|prod|live|staging|server|remote|customers?)\b/i;

function clauses(text: string): string[] {
  return text.split(/[.!?;\n]+|,/).map((part) => part.trim()).filter(Boolean);
}

function negatedRunOf(body: string): boolean {
  const match = NEGATED_RUN.exec(body);
  if (!match) return false;
  const rest = match[2] ?? '';
  if (ALL_OR_CHECKS.test(rest)) return true;
  // "don't test it" and "don't run them" are about the same checks; "it" is not allowed after "run", which may mean the app.
  return /^test/i.test(match[1] ?? '') ? /^\s*(?:it|them)\b/i.test(rest) : /^\s*them\b/i.test(rest);
}

/** "stop" or "run" when a message decides it, null when it says nothing either way. Lifted by a request to run, or for tests; "this time", "for now", "yet" and "just make the edit" limit a stop to that message. */
function verdictOf(message: string): { verdict: 'stop' | 'run' | null; limited: boolean } {
  const plain = message.replace(QUOTED, ' ');
  const editAsked = EDIT_ASKED.test(plain);
  let stop = false;
  let wantsTests = false;
  for (const clause of clauses(plain)) {
    const body = clause.replace(FILLERS, '');
    if (ASKS_TO_RUN.test(body) && !RUN_NOTHING.test(body)) return { verdict: 'run', limited: false };
    if (SCOPED_ELSEWHERE.test(clause)) continue;
    const stops = negatedRunOf(body) || RUN_NOTHING.test(body) || SKIP_ALL.test(body) || (editAsked && (NO_TESTS_PLEASE.test(body) || WITHOUT_RUNNING_ANYTHING.test(body)));
    if (stops) stop = true;
    else if (WANTS_TESTS.test(body) && !new RegExp(`^${DONT}\\b`, 'i').test(body)) wantsTests = true;
  }
  return { verdict: stop ? 'stop' : wantsTests ? 'run' : null, limited: LIMITED.test(plain) || THIS_EDIT_ONLY.test(plain) };
}

/** True when the person's latest word on running says not to run anything (or the checks). Read from the person's own messages only, latest first. */
export function noChecksAsked(messages: readonly string[] = []): boolean {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const { verdict, limited } = verdictOf(messages[index] ?? '');
    if (verdict === 'run') return false;
    if (verdict === 'stop') {
      // "this time", "for now", "yet" and "just make the edit" hold for that message only: a later message starts fresh.
      if (limited && index !== messages.length - 1) continue;
      return true;
    }
  }
  return false;
}

const commandRecords = new WeakSet<object>();
/** Records that a command actually ran in this run (the agent's own run_command, or a check). Read when the closing words are written. */
export function noteCommandRun(holder: object): void {
  commandRecords.add(holder);
}
export function commandRanIn(holder: object): boolean {
  return commandRecords.has(holder);
}

/* ---------- how much changed ---------- */

function lineCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  // A final newline ends the last line; it does not start another.
  const body = text.endsWith('\n') ? text.slice(0, -1) : text;
  if (!body) return counts;
  for (const line of body.split('\n')) counts.set(line, (counts.get(line) ?? 0) + 1);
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

const SNAPSHOT = /(?:^|\/)__snapshots__\/|\.snap$/;

/**
 * True when the run took away or rewrote a line of a test, or a stored snapshot, that was there before it. Its pass then says what the
 * author made it say: on 26 December 2026 a test was rewritten to suit wrong code, and the green run was believed. A new test, or one
 * added beside the old ones, leaves every earlier expectation standing and does not count.
 */
export function rewroteTests(ledger: LedgerLike): boolean {
  for (const [file, entry] of ledger) {
    if (entry.existedBefore === false || !(isTestPath(file) || SNAPSHOT.test(file.replace(/\\/g, '/')))) continue;
    if (entry.deleted) return true;
    const now = lineCounts(entry.afterContent);
    for (const [line, count] of lineCounts(entry.beforeContent ?? '')) if (line.trim() && (now.get(line) ?? 0) < count) return true;
  }
  return false;
}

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
  if (rewroteTests(ctx.ledger)) return null;
  if (!testsPassedSince(holder, mark)) return null;
  return `${lines} changed line${lines === 1 ? '' : 's'}, and the project's tests passed after the last edit`;
}
