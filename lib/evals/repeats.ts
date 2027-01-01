/**
 * Repeated runs of a set of cases on two versions, for one comparison. The two versions alternate within each case, so a slow or
 * failing provider hits both sides alike. An outage is retried, then recorded as an outage: never a fail. Stop ends the queued
 * runs, which are recorded as "stopped" so they read back the same after a restart, and keeps what has finished.
 */

export type RunOutcome = 'pass' | 'fail' | 'unjudged' | 'outage' | 'stopped' | 'error';

export interface RepeatRecord {
  caseId: string;
  /** The version's fingerprint (see fingerprint.ts). */
  version: string;
  run: number;
  outcome: RunOutcome;
  /** True when a judge model scored it. A code check scores with no judge. */
  judged: boolean;
  seconds: number;
  /** A short reason, shown for outages and errors. */
  note?: string;
  /** The model's input and output tokens for this run, when the runtime reported them (E1 point 2: the price estimate). */
  tokens?: RunTokens;
  /** The start of the answer, so a person can see what each version said (E1 point 5). Kept short. */
  answer?: string;
}

export interface RunTokens {
  input: number;
  output: number;
}

/** What one run returns. `outage` means the model did not answer; `unjudged` means the judge's answer was unclear. */
export interface RunResult {
  outcome: Exclude<RunOutcome, 'stopped'>;
  judged: boolean;
  note?: string;
  tokens?: RunTokens;
  answer?: string;
}

export interface RepeatOptions {
  caseIds: string[];
  versions: [string, string];
  runs: number;
  /** The first run number, so a later look continues the count instead of repeating it. */
  startRun?: number;
  run: (caseId: string, version: string, run: number, signal: AbortSignal) => Promise<RunResult>;
  /** Runs already finished, which a continued comparison does not run again. */
  skip?: (caseId: string, version: string, run: number) => boolean;
  signal?: AbortSignal;
  /** Called after each record, so a restart finds what finished. */
  onRecord?: (record: RepeatRecord) => Promise<void> | void;
  /** Tries after the first for one run that ends on an outage. */
  outageRetries?: number;
  outageWaitMs?: number;
  /** Consecutive outages that mean the model looks down. The rest of the queue is then recorded as stopped. */
  outageStop?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface RepeatOutcome {
  records: RepeatRecord[];
  stopped: boolean;
  /** Set when the queue ended early because the model looked down. */
  stoppedEarly?: string;
}

export const MAX_RUNS = 10;
export const DEFAULT_RUNS = 5;

/** A run that produced an answer to count: pass, fail, an error, or an unclear judge. An outage is not a run that finished. */
export function answered(outcome: RunOutcome): boolean {
  return outcome === 'pass' || outcome === 'fail' || outcome === 'error' || outcome === 'unjudged';
}

/** The planned order: for each case, run i on both versions, alternating which one goes first. */
export function plan(caseIds: string[], versions: [string, string], runs: number, startRun = 0): Array<{ caseId: string; version: string; run: number }> {
  const order: Array<{ caseId: string; version: string; run: number }> = [];
  for (const caseId of caseIds) {
    for (let run = startRun; run < startRun + runs; run += 1) {
      const pair = run % 2 === 0 ? versions : [versions[1], versions[0]];
      for (const version of pair) order.push({ caseId, version, run });
    }
  }
  return order;
}

export async function runRepeats(options: RepeatOptions): Promise<RepeatOutcome> {
  const runs = Math.min(MAX_RUNS, Math.max(1, Math.floor(options.runs)));
  const queue = plan(options.caseIds, options.versions, runs, options.startRun ?? 0).filter((item) => !options.skip?.(item.caseId, item.version, item.run));
  const records: RepeatRecord[] = [];
  const retries = options.outageRetries ?? 2;
  const waitMs = options.outageWaitMs ?? 2_000;
  const outageStop = options.outageStop ?? 3;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? Date.now;
  const stopping = () => options.signal?.aborted === true;
  let consecutiveOutages = 0;
  let stoppedEarly: string | undefined;

  const keep = async (record: RepeatRecord) => {
    records.push(record);
    await options.onRecord?.(record);
  };

  for (let index = 0; index < queue.length; index += 1) {
    const item = queue[index]!;
    if (stopping() || stoppedEarly) {
      await keep({ caseId: item.caseId, version: item.version, run: item.run, outcome: 'stopped', judged: false, seconds: 0 });
      continue;
    }
    let record: RepeatRecord = { caseId: item.caseId, version: item.version, run: item.run, outcome: 'stopped', judged: false, seconds: 0 };
    for (let attempt = 0; ; attempt += 1) {
      const started = now();
      let result: RunResult;
      try {
        result = await options.run(item.caseId, item.version, item.run, options.signal ?? new AbortController().signal);
      } catch (error) {
        result = { outcome: 'error', judged: false, note: error instanceof Error ? error.message : 'The run failed.' };
      }
      const seconds = Math.round((now() - started) / 100) / 10;
      if (stopping()) {
        record = { caseId: item.caseId, version: item.version, run: item.run, outcome: 'stopped', judged: false, seconds };
        break;
      }
      record = { caseId: item.caseId, version: item.version, run: item.run, outcome: result.outcome, judged: result.judged, seconds, ...(result.note ? { note: result.note } : {}), ...(result.tokens ? { tokens: result.tokens } : {}), ...(result.answer ? { answer: result.answer } : {}) };
      if (result.outcome !== 'outage') break;
      if (attempt >= retries) break;
      await sleep(waitMs * 2 ** attempt);
      if (stopping()) {
        record = { ...record, outcome: 'stopped' };
        break;
      }
    }
    if (record.outcome === 'outage') consecutiveOutages += 1;
    else consecutiveOutages = 0;
    await keep(record);
    if (record.outcome !== 'stopped' && outageStop > 0 && consecutiveOutages >= outageStop) {
      // E1 point 3: the person is told how far the comparison got. An outage is never counted as a run that finished.
      const finished = records.filter((done) => answered(done.outcome)).length;
      stoppedEarly = `${finished} of ${queue.length} runs finished. The model did not answer in ${consecutiveOutages} runs in a row, so the rest were stopped.`;
    }
  }
  return { records, stopped: stopping(), ...(stoppedEarly ? { stoppedEarly } : {}) };
}
