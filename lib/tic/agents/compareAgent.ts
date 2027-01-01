/**
 * Compares two versions of a Tic agent on its examples: several runs of each example on each version, alternating, with the
 * results kept in the shared evals store. The judge is asked blind: it gets the expected result and the answer, never the version
 * name. An unclear judgement is "not judged", which is neither a pass nor a fail. Nothing is sent or changed: the runs use the
 * rehearsal's calls.
 */
import { fingerprintOf } from '../../evals/fingerprint';
import { runRepeats, DEFAULT_RUNS, MAX_RUNS, type RepeatRecord, type RunResult } from '../../evals/repeats';
import { changeStore, keepVersion } from '../../evals/store';
import { compareExamples, type ExampleRuns, type Verdict } from '../../evals/verdict';
import { isOutage } from '../../code-space/runtime/goalJudge';

export interface CompareSide { label: string; instructions: string }

export interface CompareOptions {
  /** The item in the evals store, such as `tic:<id>:<agent name>`. */
  itemId: string;
  examples: Array<{ input: string; expected: string }>;
  baseline: CompareSide;
  candidate: CompareSide;
  runs?: number;
  /** Runs the agent on one example with these instructions. Throws on a provider outage (see isOutage). */
  runExample: (instructions: string, input: string, signal: AbortSignal) => Promise<string>;
  /** True when the answer meets the expected result, false when it does not, null when unclear. */
  judge: (expected: string, output: string, signal: AbortSignal) => Promise<boolean | null>;
  signal?: AbortSignal;
  now?: () => number;
}

export interface CompareOutcome {
  verdict: Verdict;
  fingerprints: { baseline: string; candidate: string };
  runsFinished: number;
  runsPlanned: number;
  stopped: boolean;
  stoppedEarly?: string;
  runs: number;
}

export async function compareAgent(options: CompareOptions): Promise<CompareOutcome> {
  const runs = Math.min(MAX_RUNS, Math.max(1, Math.floor(options.runs ?? DEFAULT_RUNS)));
  const fingerprints = { baseline: fingerprintOf(options.baseline.instructions), candidate: fingerprintOf(options.candidate.instructions) };
  const now = options.now ?? Date.now;
  await keepVersion(options.itemId, { fingerprint: fingerprints.baseline, text: options.baseline.instructions, label: options.baseline.label }, now());
  await keepVersion(options.itemId, { fingerprint: fingerprints.candidate, text: options.candidate.instructions, label: options.candidate.label }, now());
  const caseIds = options.examples.map((_, index) => String(index));
  const instructionsOf = (version: string) => (version === fingerprints.baseline ? options.baseline.instructions : options.candidate.instructions);

  const outcome = await runRepeats({
    caseIds,
    versions: [fingerprints.baseline, fingerprints.candidate],
    runs,
    signal: options.signal,
    now,
    sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    run: async (caseId, version, _run, signal): Promise<RunResult> => {
      const example = options.examples[Number(caseId)]!;
      let output: string;
      try {
        output = await options.runExample(instructionsOf(version), example.input, signal);
      } catch (error) {
        if (isOutage(error)) return { outcome: 'outage', judged: false, note: 'The model did not answer.' };
        return { outcome: 'error', judged: false, note: error instanceof Error ? error.message.slice(0, 200) : 'The run failed.' };
      }
      const passed = await options.judge(example.expected, output, signal).catch(() => null);
      if (passed === null) return { outcome: 'unjudged', judged: true, note: 'The judge gave no clear answer.' };
      return { outcome: passed ? 'pass' : 'fail', judged: true };
    },
    onRecord: async (record: RepeatRecord) => {
      await changeStore(options.itemId, (store) => { store.records.push(record); });
    },
  });

  const examples: ExampleRuns[] = options.examples.map((example, index) => {
    const mine = outcome.records.filter((record) => record.caseId === String(index) && (record.outcome === 'pass' || record.outcome === 'fail'));
    return {
      id: String(index),
      label: example.input,
      baseline: mine.filter((record) => record.version === fingerprints.baseline).map((record) => record.outcome === 'pass'),
      candidate: mine.filter((record) => record.version === fingerprints.candidate).map((record) => record.outcome === 'pass'),
      judged: outcome.records.some((record) => record.caseId === String(index) && record.judged),
    };
  });
  const verdict = compareExamples(examples, fingerprints);
  const finished = outcome.records.filter((record) => record.outcome !== 'stopped').length;
  return {
    verdict,
    fingerprints,
    runsFinished: finished,
    runsPlanned: caseIds.length * 2 * runs,
    stopped: outcome.stopped,
    ...(outcome.stoppedEarly ? { stoppedEarly: outcome.stoppedEarly } : {}),
    runs,
  };
}
