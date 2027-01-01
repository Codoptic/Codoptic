import { fingerprintOf } from '../../evals/fingerprint';
import { answered, DEFAULT_RUNS, MAX_RUNS, runRepeats, type RepeatRecord, type RunResult } from '../../evals/repeats';
import { changeStore, keepVersion } from '../../evals/store';
import { compareExamples, type ExampleRuns, type Verdict } from '../../evals/verdict';
import { isOutage } from '../runtime/goalJudge';
import type { EvalCase } from './caseStore';
import { runChecks } from './checks';
import { inThrowawayCopy } from './throwawayCopy';

/**
 * Compares two versions of a Code Space agent or skill on its saved examples. Every run happens in its own throwaway copy of the
 * project (or an empty folder for a skill with no project files), and the copy is removed afterwards. A case with code checks is
 * decided by them; otherwise a judge is asked blind, with the expected result and the answer only. An outage is "not run", never
 * a fail. Stop keeps the finished runs and records the rest as stopped.
 */
export interface AttemptJob {
  /** The run's own copy. The attempt writes the version's text into it, if the item needs a file there. */
  dir: string;
  version: string;
  input: string;
  signal: AbortSignal;
}

export interface AttemptResult {
  answer: string;
  toolsUsed?: string[];
  /** The model's tokens for this run, summed over its turns, when the runtime reported them. */
  tokens?: { input: number; output: number };
}

/** Runs the item once. Throws on a provider outage (see isOutage in goalJudge.ts). */
export type Attempt = (job: AttemptJob) => Promise<AttemptResult>;

export interface CodeSpaceCompareOptions {
  /** The item's key in the shared results store, such as `code-space:agent:<name>`. */
  itemId: string;
  /** The project, or null for an item with no project files. */
  projectRoot: string | null;
  cases: EvalCase[];
  baseline: { label: string; text: string };
  candidate: { label: string; text: string };
  runs?: number;
  /** B8: apply the person's tracked unsaved changes to each copy. Off by default: the copy is the last commit. */
  withUnsaved?: boolean;
  /** C15: told after each run is kept, so a job can show its progress. */
  onProgress?: (runsFinished: number, runsPlanned: number) => void;
  attempt: Attempt;
  /** True when the answer meets the expected result, false when it does not, null when unclear. */
  judge: (expected: string, answer: string, signal: AbortSignal) => Promise<boolean | null>;
  signal?: AbortSignal;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface CodeSpaceCompareOutcome {
  verdict: Verdict;
  fingerprints: { baseline: string; candidate: string };
  runsFinished: number;
  runsPlanned: number;
  stopped: boolean;
  stoppedEarly?: string;
  runs: number;
}

export async function compareCodeSpaceItem(options: CodeSpaceCompareOptions): Promise<CodeSpaceCompareOutcome> {
  const runs = Math.min(MAX_RUNS, Math.max(1, Math.floor(options.runs ?? DEFAULT_RUNS)));
  const now = options.now ?? Date.now;
  const fingerprints = { baseline: fingerprintOf(options.baseline.text), candidate: fingerprintOf(options.candidate.text) };
  if (fingerprints.baseline === fingerprints.candidate) {
    return { verdict: compareExamples([], fingerprints), fingerprints, runsFinished: 0, runsPlanned: 0, stopped: false, runs };
  }
  await keepVersion(options.itemId, { fingerprint: fingerprints.baseline, text: options.baseline.text, label: options.baseline.label }, now());
  await keepVersion(options.itemId, { fingerprint: fingerprints.candidate, text: options.candidate.text, label: options.candidate.label }, now());
  const textOf = (version: string) => (version === fingerprints.baseline ? options.baseline.text : options.candidate.text);
  const caseById = new Map(options.cases.map((item) => [item.id, item]));
  const caseIds = options.cases.map((item) => item.id);

  let finished = 0;
  const planned = caseIds.length * 2 * runs;
  const outcome = await runRepeats({
    caseIds,
    versions: [fingerprints.baseline, fingerprints.candidate],
    runs,
    signal: options.signal,
    now,
    sleep: options.sleep,
    run: async (caseId, version, _run, signal): Promise<RunResult> => {
      const item = caseById.get(caseId)!;
      let scored;
      try {
        scored = await inThrowawayCopy(options.projectRoot, async (dir) => {
          const attempted = await options.attempt({ dir, version: textOf(version), input: item.input, signal });
          const answer = attempted.answer;
          const checks = item.checks.length ? runChecks(item.checks, { answer, toolsUsed: attempted.toolsUsed ?? [], dir }) : null;
          return { answer, checks, tokens: attempted.tokens };
        }, { withUnsaved: options.withUnsaved });
      } catch (error) {
        if (isOutage(error)) return { outcome: 'outage', judged: false, note: 'The model did not answer.' };
        return { outcome: 'error', judged: false, note: error instanceof Error ? error.message.slice(0, 200) : 'The run failed.' };
      }
      // The run's own tokens. The judge's tokens are not counted: they are a check, not the example's run.
      const tokens = scored.tokens;
      // The start of the answer is kept, so a person can see what each version said.
      const answer = scored.answer.trim().slice(0, 300);
      if (scored.checks) {
        if (scored.checks.passed) return { outcome: 'pass', judged: false, tokens, answer };
        return { outcome: 'fail', judged: false, note: `Failed: ${scored.checks.failed.join('; ')}`.slice(0, 200), tokens, answer };
      }
      const passed = await options.judge(item.expected, scored.answer, signal).catch(() => null);
      if (passed === null) return { outcome: 'unjudged', judged: true, note: 'The judge gave no clear answer.', tokens, answer };
      return { outcome: passed ? 'pass' : 'fail', judged: true, tokens, answer };
    },
    onRecord: async (record: RepeatRecord) => {
      await changeStore(options.itemId, (store) => { store.records.push(record); });
      // An outage is not a run that finished: the progress and the "N of M runs finished" line do not count it.
      if (answered(record.outcome)) options.onProgress?.(++finished, planned);
    },
  });

  const examples: ExampleRuns[] = options.cases.map((item) => {
    // An error is a run that did not meet the example, so it counts as a fail. An outage and an unclear judge are left out.
    const mine = outcome.records.filter((record) => record.caseId === item.id && (record.outcome === 'pass' || record.outcome === 'fail' || record.outcome === 'error'));
    return {
      id: item.id,
      label: item.input,
      baseline: mine.filter((record) => record.version === fingerprints.baseline).map((record) => record.outcome === 'pass'),
      candidate: mine.filter((record) => record.version === fingerprints.candidate).map((record) => record.outcome === 'pass'),
      judged: outcome.records.some((record) => record.caseId === item.id && record.judged),
    };
  });
  const decided = compareExamples(examples, fingerprints);
  // Nothing counted: the headline says why, so an unclear judge is never reported as a model that did not answer.
  const verdict = decided.overall === 'not run' ? { ...decided, headline: notRunHeadline(outcome.records) } : decided;
  return {
    verdict,
    fingerprints,
    runsFinished: outcome.records.filter((record) => answered(record.outcome)).length,
    runsPlanned: caseIds.length * 2 * runs,
    stopped: outcome.stopped,
    ...(outcome.stoppedEarly ? { stoppedEarly: outcome.stoppedEarly } : {}),
    runs,
  };
}

/** Why nothing was counted, in the person's words. An outage, an unclear judge and an error are not the same fault. */
function notRunHeadline(records: Array<{ outcome: string }>): string {
  if (records.some((record) => record.outcome === 'outage')) return 'Not run: no model answered, so nothing was counted.';
  if (records.some((record) => record.outcome === 'unjudged')) return 'Not judged: the judge gave no clear answer, so nothing was counted.';
  return 'Not run: the runs failed with an error, so nothing was counted.';
}
