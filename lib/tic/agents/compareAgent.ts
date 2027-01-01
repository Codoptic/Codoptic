/**
 * Compares two versions of a Tic agent on its examples. A version is its whole definition (instructions, tools, servers, skills,
 * model, limits, schedule words), fingerprinted as one text; each side runs with its own tools. Several runs of each example on
 * each side, alternating, kept in the shared evals store, so "Run 5 more" adds to the runs already done.
 *
 * Checks come first: identical versions say so without a model run. The judge is blind (only the expected result and the answer).
 * An unclear judgement is "not judged" (dropped). A run that errors with no outage counts as a fail, with its reason kept.
 * An outage, from the agent or from the judge, is retried like any outage and never a fail.
 */
import { fingerprintOf } from '../../evals/fingerprint';
import { runRepeats, DEFAULT_RUNS, MAX_RUNS, type RepeatRecord, type RunOutcome, type RunResult } from '../../evals/repeats';
import { changeStore, keepVersion, loadStore } from '../../evals/store';
import { compareExamples, MAX_LOOKS, ALPHA_PER_LOOK, type ExampleRuns, type Verdict } from '../../evals/verdict';
import { isOutage } from '../../code-space/runtime/goalJudge';

export interface CompareSide {
  label: string;
  /** The whole version as text (canonical JSON of the definition). Its fingerprint identifies the side. */
  text: string;
  /** Runs the agent on one example with this version's own tools. Throws on a provider outage (see isOutage). */
  runExample: (input: string, signal: AbortSignal) => Promise<string>;
}

export interface CompareOptions {
  /** The item in the evals store, such as `tic:<id>:<agent name>`. */
  itemId: string;
  examples: Array<{ input: string; expected: string }>;
  baseline: CompareSide;
  candidate: CompareSide;
  runs?: number;
  /** True for "Run N more": adds to the runs already kept for these two fingerprints, up to MAX_LOOKS looks. */
  more?: boolean;
  /** The first run number of this look. Default: after the last run kept for these two versions. */
  startRun?: number;
  /**
   * True when a comparison that was stopped or cut off by a restart is continued: its finished runs are kept and only the
   * runs not yet finished are run, so the same look is not counted twice.
   */
  resume?: boolean;
  /** True when a judge model scores the answers. */
  judge: (expected: string, output: string, signal: AbortSignal) => Promise<boolean | null>;
  signal?: AbortSignal;
  now?: () => number;
  /** Told after each run is kept: the runs done so far and the runs planned for this look. Shown in Jobs. */
  progress?: (done: number, planned: number) => void;
}

export interface CompareOutcome {
  verdict: Verdict;
  fingerprints: { baseline: string; candidate: string };
  runsFinished: number;
  runsPlanned: number;
  stopped: boolean;
  stoppedEarly?: string;
  runs: number;
  looks: number;
  /** A look is refused when the set has had the most looks allowed. */
  refused?: string;
}

const keyOf = (baseline: string, candidate: string) => `${baseline}:${candidate}`;

/**
 * Each example's run id, from its own text (its input and expected result), not its position. A run kept for one example is
 * then never counted for another: an example edited, removed or moved between a comparison and its Continue keeps only its
 * own runs. Two examples with the same text get a count after the id.
 */
export function caseIdsOf(examples: ReadonlyArray<{ input: string; expected: string }>): string[] {
  const seen = new Map<string, number>();
  return examples.map((example) => {
    const base = fingerprintOf(JSON.stringify([example.input, example.expected])).slice(0, 16);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}.${count}`;
  });
}

/** Outcomes that count as a run finished: it is not run again when a comparison is continued. */
const FINISHED: ReadonlySet<RunOutcome> = new Set<RunOutcome>(['pass', 'fail', 'error', 'unjudged']);

/** The first run number for a new look: after the last run kept for either version. */
export function nextRunOf(records: RepeatRecord[], fingerprints: { baseline: string; candidate: string }): number {
  return records.filter((record) => record.version === fingerprints.baseline || record.version === fingerprints.candidate).reduce((max, record) => Math.max(max, record.run + 1), 0);
}

/** How many runs of one look have finished, out of those planned: what a restart says to the chat. */
export function finishedOf(records: RepeatRecord[], fingerprints: { baseline: string; candidate: string }, startRun: number, runs: number, caseIds: readonly string[]): { finished: number; planned: number } {
  const planned = caseIds.length * 2 * runs;
  let finished = 0;
  for (const caseId of caseIds) {
    for (const version of [fingerprints.baseline, fingerprints.candidate]) {
      for (let run = startRun; run < startRun + runs; run += 1) {
        if (records.some((record) => record.caseId === caseId && record.version === version && record.run === run && FINISHED.has(record.outcome))) finished += 1;
      }
    }
  }
  return { finished, planned };
}

/**
 * Said at once, before any job starts, when a "more" comparison has had every look allowed. Undefined when it may go on.
 * Kept in step with compareAgent's own refusal, which still guards the run itself.
 */
export async function lookRefusal(itemId: string, baselineText: string, candidateText: string, more: boolean): Promise<string | undefined> {
  if (!more) return undefined;
  const fingerprints = { baseline: fingerprintOf(baselineText), candidate: fingerprintOf(candidateText) };
  if (fingerprints.baseline === fingerprints.candidate) return undefined;
  const looks = (await loadStore(itemId)).looks?.[keyOf(fingerprints.baseline, fingerprints.candidate)] ?? 0;
  return looks >= MAX_LOOKS ? `This comparison has had its ${MAX_LOOKS} looks. Change the agent or its examples to compare again.` : undefined;
}

export async function compareAgent(options: CompareOptions): Promise<CompareOutcome> {
  const runs = Math.min(MAX_RUNS, Math.max(1, Math.floor(options.runs ?? DEFAULT_RUNS)));
  const fingerprints = { baseline: fingerprintOf(options.baseline.text), candidate: fingerprintOf(options.candidate.text) };
  const now = options.now ?? Date.now;
  const key = keyOf(fingerprints.baseline, fingerprints.candidate);
  const none = (verdict: Verdict, looks: number, refused?: string): CompareOutcome => ({ verdict, fingerprints, runsFinished: 0, runsPlanned: 0, stopped: false, runs, looks, ...(refused ? { refused } : {}) });

  // Identical versions: said at once, with no model run.
  if (fingerprints.baseline === fingerprints.candidate) return none(compareExamples([], fingerprints), 0);

  const before = await loadStore(options.itemId);
  const looksSoFar = before.looks?.[key] ?? 0;
  if (options.more && looksSoFar >= MAX_LOOKS) {
    return none(compareExamples([], fingerprints), looksSoFar, `This comparison has had its ${MAX_LOOKS} looks. Change the agent or its examples to compare again.`);
  }
  if (!options.more && looksSoFar > 0 && !options.resume) {
    // A comparison already has runs for these two versions: its verdict is read again from them, without new runs.
    return finish(options, fingerprints, key, looksSoFar, runs);
  }

  await keepVersion(options.itemId, { fingerprint: fingerprints.baseline, text: options.baseline.text, label: options.baseline.label }, now());
  await keepVersion(options.itemId, { fingerprint: fingerprints.candidate, text: options.candidate.text, label: options.candidate.label }, now());
  const caseIds = caseIdsOf(options.examples);
  const startRun = options.startRun ?? nextRunOf(before.records, fingerprints);
  const sides = { [fingerprints.baseline]: options.baseline, [fingerprints.candidate]: options.candidate };

  const planned = options.examples.length * 2 * runs;
  let done = 0;
  const outcome = await runRepeats({
    caseIds,
    versions: [fingerprints.baseline, fingerprints.candidate],
    runs,
    startRun,
    // A continued look runs only what did not finish: the runs kept as finished are never run again.
    ...(options.resume ? { skip: (caseId: string, version: string, run: number) => before.records.some((record) => record.caseId === caseId && record.version === version && record.run === run && FINISHED.has(record.outcome)) } : {}),
    signal: options.signal,
    now,
    sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    run: async (caseId, version, _run, signal): Promise<RunResult> => {
      const example = options.examples[caseIds.indexOf(caseId)]!;
      let output: string;
      try {
        output = await sides[version]!.runExample(example.input, signal);
      } catch (error) {
        if (isOutage(error)) return { outcome: 'outage', judged: false, note: 'The model did not answer.' };
        return { outcome: 'error', judged: false, note: error instanceof Error ? error.message.slice(0, 200) : 'The run failed.' };
      }
      let passed: boolean | null;
      try {
        passed = await options.judge(example.expected, output, signal);
      } catch (error) {
        // A judge outage is retried like the agent's: the whole run is tried again.
        if (isOutage(error)) return { outcome: 'outage', judged: true, note: 'The judge did not answer.' };
        passed = null;
      }
      if (passed === null) return { outcome: 'unjudged', judged: true, note: 'The judge gave no clear answer.' };
      return { outcome: passed ? 'pass' : 'fail', judged: true };
    },
    onRecord: async (record: RepeatRecord) => {
      await changeStore(options.itemId, (store) => { store.records.push(record); });
      done += 1;
      options.progress?.(done, planned);
    },
  });

  const looks = looksSoFar + 1;
  await changeStore(options.itemId, (store) => { store.looks = { ...(store.looks ?? {}), [key]: looks }; });
  const result = await finish(options, fingerprints, key, looks, runs, outcome.stopped, outcome.stoppedEarly);
  return result;
}

/** Reads the verdict from every kept run of these two fingerprints. Errors count as fails, with their reason kept. */
async function finish(options: CompareOptions, fingerprints: { baseline: string; candidate: string }, key: string, looks: number, runs: number, stopped = false, stoppedEarly?: string): Promise<CompareOutcome> {
  const store = await loadStore(options.itemId);
  const caseIds = caseIdsOf(options.examples);
  // Only runs of the examples as they are now: a run kept for an example since edited or removed is not counted.
  const mine = store.records.filter((record) => (record.version === fingerprints.baseline || record.version === fingerprints.candidate) && caseIds.includes(record.caseId));
  const examples: ExampleRuns[] = options.examples.map((example, index) => {
    const rows = mine.filter((record) => record.caseId === caseIds[index]);
    const counted = (version: string) => rows.filter((record) => record.version === version && (record.outcome === 'pass' || record.outcome === 'fail' || record.outcome === 'error'))
      .map((record) => record.outcome === 'pass');
    return { id: caseIds[index]!, label: example.input, baseline: counted(fingerprints.baseline), candidate: counted(fingerprints.candidate), judged: rows.some((record) => record.judged) };
  });
  const verdict = compareExamples(examples, fingerprints, ALPHA_PER_LOOK, looks);
  const planned = options.examples.length * 2 * runs * looks;
  const finished = mine.filter((record) => record.outcome !== 'stopped' && record.outcome !== 'outage').length;
  void key;
  return {
    verdict,
    fingerprints,
    runsFinished: finished,
    runsPlanned: planned,
    stopped,
    ...(stoppedEarly ? { stoppedEarly } : {}),
    runs,
    looks,
  };
}
