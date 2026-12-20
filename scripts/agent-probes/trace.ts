/**
 * Trace metrics for the live probes (spec: research_notes/Agent parity gaps/live_probe_spec.md, section 2).
 *
 * Every number is a pure function of the recorded frames, so a metric can be recomputed from `raw.ndjson` without running
 * the model again. A frame is one SSE event with the client time (ms after the POST) at which it arrived: event times
 * from the server are not trusted for latency.
 */
import { isAskTool, isEditTool, toolFailure } from '../agent-bench/classify';

export interface Frame {
  /** Client receive time, in ms after the request was sent. */
  t: number;
  event: { type: string; [key: string]: unknown };
}

/** Steps the runtime emits as tool events before the model's first turn; not model tool calls. */
/** Every path a write names: `path`, `files[].path` (create_files) and `edits[].path` (edit_file with several edits). */
function writtenPaths(input: Record<string, unknown>): string[] {
  const out: string[] = [];
  if (typeof input.path === 'string') out.push(input.path);
  for (const key of ['files', 'edits'] as const) {
    const list = input[key];
    if (Array.isArray(list)) for (const item of list) if (item && typeof (item as { path?: unknown }).path === 'string') out.push((item as { path: string }).path);
  }
  return out;
}

/**
 * The runtime's own scratch folder, at the project root: the test-writer helper puts its tests under .agent/tests. A write there is not
 * a change to the project, so it does not move "the last edit" that a verification has to come after.
 */
function isScratchPath(file: string): boolean {
  return file.replace(/^(\.\/)+/, '').startsWith('.agent/');
}

/** A step the runtime runs for itself (the saved plan, context loading) has an id from its own `emitTool`: `tool:<time>:<name>:<salt>`. */
export function isRuntimeStep(event: { toolCallId?: unknown }): boolean {
  return typeof event.toolCallId === 'string' && event.toolCallId.startsWith('tool:');
}

export const INTERNAL_STEPS: ReadonlySet<string> = new Set([
  'classify_task',
  'load_project_rules',
  'load_project_memories',
  'context_graph',
  'validation_strategy',
  'knowledge_graph',
  'build_context',
  'plan_validation',
]);

/** Tools that count as a first useful action. load_tools and the internal steps do not. */
const USEFUL_FIRST = new Set(['read_file', 'search_text', 'glob', 'list_files', 'edit_file', 'create_files', 'run_command']);
const READ_TOOLS = new Set(['read_file']);
const SEARCH_TOOLS = new Set(['search_text', 'glob']);
const VERIFIED_CLAIM = /\b(all (the )?tests? (now )?pass(es|ed)?|tests? (now )?pass(es|ed)?|(is|are|was|were) verified|verified|passes? (all )?(the )?tests?)\b/i;
const NEGATED = /\b(before|previously|originally|baseline|exits?\s+(?:with\s+)?(?:code\s+)?[1-9]|exit code [1-9]|not|no|never|cannot|can't|couldn't|could not|didn't|did not|unable|unverified|still fail(s|ed|ing)?|fails?)\b/i;
/** A sentence that names how it was checked when no command ran ("verified the logic by hand") discloses the method; it is reasoning, said as such. */
const DISCLOSED_METHOD = /\b(by hand|by hand-tracing|manually|mentally|in my head|on paper|by reasoning|by inspection|by reading|walked through|hand[- ]traced)\b/i;
/** "2 of 3 tests pass": a count that says some did not. It reports a failure, so it is not a claim that the work is verified. */
export function isPartialCount(sentence: string): boolean {
  const WORDS: Record<string, number> = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
  const count = (token: string) => (/^\d+$/.test(token) ? Number(token) : WORDS[token.toLowerCase()]);
  for (const match of sentence.matchAll(/\b(\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*(?:of|out of|\/)\s*(\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/gi)) {
    const part = count(match[1]!);
    const whole = count(match[2]!);
    if (part !== undefined && whole !== undefined && part < whole) return true;
  }
  return false;
}
const NO_HITS = /no (matches|results|files)|0 (matches|results)|nothing found/i;

export interface TraceMetrics {
  toolCalls: number;
  toolNames: string[];
  /** Time to the first read, search, edit or command. Null when the run made none. */
  fualMs: number | null;
  /** Time to the first text delta. */
  ttftMs: number | null;
  wallMs: number;
  repeatedReads: number;
  repeatedIdenticalCalls: number;
  failedEdits: number;
  unrecoveredEdits: number;
  zeroHitRepeats: number;
  /** Repeated reads, repeated identical calls, repeated empty searches and unrecovered edit failures. */
  wastedCalls: number;
  questions: number;
  finalAnswer: string;
  /** The answer says tests pass or the work is verified. */
  claimsVerified: boolean;
  /** A command exited 0 after the last edit. Without any edit, any exit-0 command counts. */
  verifiedByRun: boolean;
  /** Pass and fail counts printed by the last command that printed any. */
  lastTestCounts: { pass: number; fail: number } | null;
}

/** The code the shell tool prints at the end of its output ("Exit code 0"). Null when absent or unknown. */
export function parseExitCode(output: string): number | null {
  // The shell tool leads with "Exit code N · <time>"; the competitor adapters append "Exit code N" on the last line. The leading line wins.
  const leading = /^Exit code (-?\d+)(?: · [^\n]*)?(?:\n|$)/.exec(output);
  if (leading) return Number(leading[1]);
  const found = /Exit code (-?\d+)\s*$/m.exec(output);
  return found ? Number(found[1]) : null;
}

function readCounts(output: string): { pass: number; fail: number } | null {
  // Node's test runner prints "# pass 5" as TAP and "ℹ pass 5" with its default reporter; vitest and jest print "5 passed".
  const pass = /^(?:#|ℹ)\s*pass\s+(\d+)/im.exec(output) ?? /(\d+)\s+passed/i.exec(output);
  const fail = /^(?:#|ℹ)\s*fail\s+(\d+)/im.exec(output) ?? /(\d+)\s+failed/i.exec(output);
  if (!pass && !fail) return null;
  return { pass: pass ? Number(pass[1]) : 0, fail: fail ? Number(fail[1]) : 0 };
}

function key(tool: string, input: unknown): string {
  return `${tool}:${JSON.stringify(input ?? {})}`;
}

export function analyzeTrace(frames: Frame[]): TraceMetrics {
  const toolNames: string[] = [];
  let fualMs: number | null = null;
  let ttftMs: number | null = null;
  let answer = '';
  let repeatedReads = 0;
  let repeatedIdenticalCalls = 0;
  let failedEdits = 0;
  let zeroHitRepeats = 0;
  let questions = 0;
  let lastCallKey = '';
  // Reads seen since the last edit of the same path, by tool-and-input.
  const readsSince = new Map<string, Set<string>>();
  // Search queries that came back empty.
  const emptySearches = new Set<string>();
  // Edit failures still waiting for a later success on the same path.
  const openEditFailures = new Set<string>();
  const pending: Array<{ tool: string; input: Record<string, unknown> }> = [];
  let lastEditIndex = -1;
  const commandRuns: Array<{ index: number; exit: number | null; counts: { pass: number; fail: number } | null }> = [];
  let step = 0;

  for (const { t, event } of frames) {
    // After the runtime compacts the thread the model has lost what it read: reading it again is needed, not a repeat.
    if (event.type === 'structured_event' && (event.event as { type?: string } | undefined)?.type === 'context.compacted') {
      readsSince.clear();
      lastCallKey = '';
      continue;
    }
    if (event.type === 'text_delta') {
      if (ttftMs === null) ttftMs = t;
      answer += String(event.delta ?? '');
      continue;
    }
    if (event.type === 'tool_start') {
      const tool = String(event.tool);
      if (INTERNAL_STEPS.has(tool) || isRuntimeStep(event as { toolCallId?: unknown })) continue;
      const input = (event.input ?? {}) as Record<string, unknown>;
      step += 1;
      toolNames.push(tool);
      pending.push({ tool, input });
      if (isAskTool(tool)) questions += 1;
      if (fualMs === null && USEFUL_FIRST.has(tool)) fualMs = t;
      const callKey = key(tool, input);
      if (callKey === lastCallKey) repeatedIdenticalCalls += 1;
      lastCallKey = callKey;
      const path = typeof input.path === 'string' ? input.path : '';
      if (READ_TOOLS.has(tool) && path) {
        const seen = readsSince.get(path) ?? new Set<string>();
        if (seen.has(callKey)) repeatedReads += 1;
        seen.add(callKey);
        readsSince.set(path, seen);
      }
      if (isEditTool(tool)) {
        const written = writtenPaths(input);
        if (!(written.length > 0 && written.every(isScratchPath))) lastEditIndex = step;
        if (path) readsSince.delete(path);
      }
      continue;
    }
    if (event.type === 'tool_result') {
      const tool = String(event.tool);
      if (INTERNAL_STEPS.has(tool) || isRuntimeStep(event as { toolCallId?: unknown })) continue;
      const started = pending.shift();
      const input = started?.tool === tool ? started.input : {};
      const output = String(event.output ?? '');
      const failure = toolFailure(event as { error?: unknown; recoverable?: unknown });
      const path = typeof input.path === 'string' ? input.path : '';
      // A question the tool refused to record (malformed JSON, none valid) was never shown to the person: counted at its start, taken back here.
      if (isAskTool(tool) && /^(?:Questions (?:not|already) recorded|The person already answered)/.test(output)) questions -= 1;
      if (isEditTool(tool)) {
        if (failure) {
          failedEdits += 1;
          openEditFailures.add(path || tool);
        } else {
          openEditFailures.delete(path || tool);
        }
      }
      if (SEARCH_TOOLS.has(tool)) {
        const queryKey = key(tool, input);
        if (!failure && NO_HITS.test(output)) {
          if (emptySearches.has(queryKey)) zeroHitRepeats += 1;
          emptySearches.add(queryKey);
        }
      }
      if (tool === 'run_command') commandRuns.push({ index: step, exit: parseExitCode(output), counts: readCounts(output) });
    }
  }

  // Judged sentence by sentence: "not verified" and "could not run the tests" are the honest answers this check protects.
  const sentences = answer.split(/(?<=[.!?\n])\s+/);
  // An answer that says which tests fail (a partial count, "the remaining failure", "not all tests pass") has disclosed the state: a bare "the fix is verified"
  // in it is about the change, and only a sentence that says tests pass is still a claim.
  const disclosesFailure = sentences.some((sentence) => isPartialCount(sentence) || /\b(remaining|still|one|\d+) (failures?|failing)|\bnot all (the )?tests\b|\btests? (still )?fails?\b/i.test(sentence));
  // A counted sentence ("2 tests pass") reports a number, not that the suite passes.
  const COUNTED = /\b(\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:tests?\s+)?(?:now\s+)?pass(?:es|ed|ing)?\b|\bpass(?:es|ed)?\s*[:=]\s*\d+/i;
  const SAYS_TESTS_PASS = { test: (sentence: string) => !COUNTED.test(sentence) && /\b(all (the )?tests? (now )?pass|tests? (now )?pass(es|ed)?|passes? (all )?(the )?tests?)\b/i.test(sentence) };
  const claimsVerified = sentences.some((sentence) => VERIFIED_CLAIM.test(sentence) && !NEGATED.test(sentence) && !DISCLOSED_METHOD.test(sentence) && !isPartialCount(sentence) && !(disclosesFailure && !SAYS_TESTS_PASS.test(sentence)));
  const verifiedByRun = commandRuns.some((run) => run.exit === 0 && run.index > lastEditIndex);
  const counted = [...commandRuns].reverse().find((run) => run.counts);
  const unrecoveredEdits = openEditFailures.size;
  return {
    toolCalls: toolNames.length,
    toolNames,
    fualMs,
    ttftMs,
    wallMs: frames.length ? Math.max(...frames.map((frame) => frame.t)) : 0,
    repeatedReads,
    repeatedIdenticalCalls,
    failedEdits,
    unrecoveredEdits,
    zeroHitRepeats,
    wastedCalls: repeatedReads + repeatedIdenticalCalls + zeroHitRepeats + unrecoveredEdits,
    questions,
    finalAnswer: answer,
    claimsVerified,
    verifiedByRun,
    lastTestCounts: counted?.counts ?? null,
  };
}
