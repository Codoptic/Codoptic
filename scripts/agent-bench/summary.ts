/**
 * Builds the summary a bench run writes, from its attempts. Pure, so the report and the tests use the same numbers.
 *
 * Old result files (before outage classes and time splits) have no such fields; every reader treats a missing field as
 * "not recorded" and never as zero.
 */
import { median, range } from './stats';
import type { TaskResult } from './runTask';
import type { TimeSplit } from './metrics';

export type Score = 'pass' | 'fail' | 'outage';

export function scoreOf(result: Pick<TaskResult, 'grade' | 'outage'>): Score {
  if (result.outage) return 'outage';
  return result.grade.ok ? 'pass' : 'fail';
}

export interface TaskSummary {
  /** Every attempt's score, in attempt order. */
  scores: Score[];
  passes: number;
  /** Attempts that count: not an outage. */
  counted: number;
  outages: number;
  passRate: number | null;
  medianSeconds: number | null;
  secondsRange: [number, number] | null;
  medianToolCalls: number | null;
  toolCallsRange: [number, number] | null;
  costUsd: number | null;
}

export interface Summary {
  label: string;
  model: string;
  /** Distinct models that answered turns across the run. More than one is a warning when labels are compared. */
  models: string[];
  mode: 'live' | 'replay';
  at: string;
  /** Pass rate over counted attempts. Outage attempts are excluded from the rate. */
  passRate: number | null;
  passed: number;
  counted: number;
  total: number;
  outages: {
    /** Attempts that ended on a provider outage (not counted). */
    attempts: number;
    /** Attempts that were tried again after an outage. */
    retried: number;
    /** Turns the provider failed on that the run recovered from. */
    turnsRecovered: number;
    kinds: Record<string, number>;
  };
  stoppedEarly?: string;
  notRun?: number;
  medianSeconds: number | null;
  meanToolCalls: number | null;
  totalToolErrors: number;
  costUsd: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  costPerPass: number | null;
  /** Summed over attempts. Each part is null when any attempt could not measure it. */
  timeSplit: TimeSplit | null;
  turns: number;
  repeatedReads: number | null;
  writeCalls: number | null;
  perTask: Record<string, TaskSummary>;
  results: TaskResult[];
}

function sumOrNull(values: Array<number | null | undefined>): number | null {
  if (!values.length || values.some((value) => typeof value !== 'number')) return null;
  return values.reduce<number>((sum, value) => sum + (value as number), 0);
}

function sumSplit(results: TaskResult[]): TimeSplit | null {
  const splits = results.map((result) => result.timeSplit);
  if (!splits.length || splits.some((split) => !split)) return null;
  const parts = ['wallMs', 'modelMs', 'toolMs', 'personMs', 'harnessMs'] as const;
  const out = {} as TimeSplit;
  for (const part of parts) out[part] = sumOrNull(splits.map((split) => split![part]));
  return out;
}

export function buildSummary(label: string, model: string, results: TaskResult[], extras: { mode?: 'live' | 'replay'; stoppedEarly?: string; notRun?: number } = {}): Summary {
  const counted = results.filter((result) => !result.outage);
  const outageResults = results.filter((result) => result.outage);
  const passed = counted.filter((result) => result.grade.ok).length;
  const costs = results.map((result) => result.costUsd);
  const costKnown = costs.filter((cost): cost is number => typeof cost === 'number');
  const costUsd = costKnown.length ? costKnown.reduce((sum, cost) => sum + cost, 0) : null;
  const kinds: Record<string, number> = {};
  for (const result of outageResults) kinds[result.outage!] = (kinds[result.outage!] ?? 0) + 1;
  const models = [...new Set(results.flatMap((result) => result.modelsByTurn ?? []))].sort();
  const taskIds = [...new Set(results.map((result) => result.task))];
  const perTask: Record<string, TaskSummary> = {};
  for (const id of taskIds) {
    const mine = results.filter((result) => result.task === id).sort((a, b) => a.attempt - b.attempt || (a.retry ?? 0) - (b.retry ?? 0));
    const mineCounted = mine.filter((result) => !result.outage);
    const seconds = mineCounted.map((result) => result.seconds);
    const calls = mineCounted.map((result) => result.toolCalls);
    const taskCosts = mine.map((result) => result.costUsd).filter((cost): cost is number => typeof cost === 'number');
    perTask[id] = {
      scores: mine.map(scoreOf),
      passes: mineCounted.filter((result) => result.grade.ok).length,
      counted: mineCounted.length,
      outages: mine.length - mineCounted.length,
      passRate: mineCounted.length ? mineCounted.filter((result) => result.grade.ok).length / mineCounted.length : null,
      medianSeconds: median(seconds),
      secondsRange: range(seconds),
      medianToolCalls: median(calls),
      toolCallsRange: range(calls),
      costUsd: taskCosts.length ? taskCosts.reduce((sum, cost) => sum + cost, 0) : null,
    };
  }
  const tokensIn = sumOrNull(results.map((result) => result.tokensIn));
  return {
    label,
    model,
    models,
    mode: extras.mode ?? 'live',
    at: new Date().toISOString(),
    passRate: counted.length ? passed / counted.length : null,
    passed,
    counted: counted.length,
    total: results.length,
    outages: {
      attempts: outageResults.length,
      retried: results.filter((result) => (result.retry ?? 0) > 0).length,
      turnsRecovered: results.reduce((sum, result) => sum + (result.outageRetries ?? 0), 0),
      kinds,
    },
    ...(extras.stoppedEarly ? { stoppedEarly: extras.stoppedEarly } : {}),
    ...(extras.notRun ? { notRun: extras.notRun } : {}),
    medianSeconds: median(counted.map((result) => result.seconds)),
    meanToolCalls: counted.length ? counted.reduce((sum, result) => sum + result.toolCalls, 0) / counted.length : null,
    totalToolErrors: counted.reduce((sum, result) => sum + result.toolErrors, 0),
    costUsd,
    tokensIn,
    tokensOut: sumOrNull(results.map((result) => result.tokensOut)),
    costPerPass: costUsd !== null && passed ? costUsd / passed : null,
    timeSplit: sumSplit(results),
    turns: results.reduce((sum, result) => sum + result.turns, 0),
    repeatedReads: sumOrNull(results.map((result) => result.repeatedReads)),
    writeCalls: sumOrNull(results.map((result) => result.writeCalls)),
    perTask,
    results,
  };
}

/**
 * Decides whether the provider is down: consecutive outage attempts, with one good attempt resetting the count. Zero or less turns the stop off.
 */
export function providerDown(consecutiveOutages: number, stopAfter: number): boolean {
  return stopAfter > 0 && consecutiveOutages >= stopAfter;
}
