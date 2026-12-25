/**
 * Records one bench attempt's frames to disk, and replays them offline.
 *
 * A replay runs no server and no model. It reads the recorded frames through the same reader a live run uses (metrics.ts),
 * then checks each counted field against what the live run recorded. A mismatch means the counting or the time split
 * changed, so a harness regression shows up without any quota. The grade is the one recorded live: a replay cannot
 * re-grade a folder it does not have.
 *
 * File format (NDJSON): line 1 is {"kind":"bench.attempt.v1","result":TaskResult}; every other line is one frame.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { summariseFrames, type Frame } from './metrics';
import type { TaskResult } from './runTask';

const KIND = 'bench.attempt.v1';

/** The fields a replay recomputes from frames. Each must match the live run's recording. */
const COUNTED_FIELDS = [
  'toolCalls',
  'toolErrors',
  'recoverableErrors',
  'editFailures',
  'turns',
  'tools',
  'stop',
  'verdict',
  'costUsd',
  'tokensIn',
  'tokensOut',
  'modelsByTurn',
  'outage',
  'outageRetries',
  'outageKinds',
  'timeSplit',
  'repeatedReads',
  'writeCalls',
] as const;

export function attemptFile(dir: string, result: Pick<TaskResult, 'task' | 'attempt' | 'retry'>): string {
  return path.join(dir, `${result.task}-${result.attempt}-r${result.retry ?? 0}.ndjson`);
}

export function writeAttemptFrames(dir: string, result: TaskResult, frames: Frame[]): string {
  mkdirSync(dir, { recursive: true });
  const file = attemptFile(dir, result);
  const lines = [JSON.stringify({ kind: KIND, result }), ...frames.map((frame) => JSON.stringify(frame))];
  writeFileSync(file, `${lines.join('\n')}\n`);
  return file;
}

export function readAttemptFile(file: string): { result: TaskResult; frames: Frame[] } {
  const [header, ...rest] = readFileSync(file, 'utf8').split('\n').filter((line) => line.trim());
  if (!header) throw new Error(`${path.basename(file)} is empty.`);
  const parsed = JSON.parse(header) as { kind?: string; result?: TaskResult };
  if (parsed.kind !== KIND || !parsed.result) throw new Error(`${path.basename(file)} is not a ${KIND} recording.`);
  return { result: parsed.result, frames: rest.map((line) => JSON.parse(line) as Frame) };
}

export interface ReplayedAttempt {
  /** The recorded result with the replayed counts in place of the recorded ones. */
  result: TaskResult;
  /** Counted fields whose replayed value differs from the live recording. Empty when the harness still reads the frames the same way. */
  mismatches: string[];
}

export function replayAttempt(recorded: TaskResult, frames: Frame[]): ReplayedAttempt {
  const metrics = summariseFrames(frames);
  // A client error is set by the live run, not by a frame, so the recording stands for it.
  const stop = recorded.stop.startsWith('client error:') ? recorded.stop : metrics.stop;
  const replayed: Partial<Record<(typeof COUNTED_FIELDS)[number], unknown>> = {
    toolCalls: metrics.tools.length,
    toolErrors: metrics.toolErrors,
    recoverableErrors: metrics.recoverableErrors,
    editFailures: metrics.editFailures,
    turns: metrics.turns,
    tools: metrics.toolCounts,
    stop,
    verdict: metrics.verdict,
    costUsd: typeof metrics.spend.costUsd === 'number' ? metrics.spend.costUsd : undefined,
    tokensIn: typeof metrics.spend.inputTokens === 'number' ? metrics.spend.inputTokens : undefined,
    tokensOut: typeof metrics.spend.outputTokens === 'number' ? metrics.spend.outputTokens : undefined,
    modelsByTurn: metrics.modelsByTurn,
    outage: metrics.outage,
    outageRetries: metrics.outageRetries,
    outageKinds: metrics.outageKinds,
    timeSplit: metrics.timeSplit,
    repeatedReads: metrics.repeatedReads,
    writeCalls: metrics.writeCalls,
  };
  const mismatches = COUNTED_FIELDS.filter((field) => JSON.stringify(replayed[field]) !== JSON.stringify(recorded[field]));
  return { result: { ...recorded, ...replayed } as TaskResult, mismatches: [...mismatches] };
}

/** Replays every recording in a folder (one level deep, as run.ts writes them). */
export function replayDir(dir: string): { results: TaskResult[]; mismatches: Array<{ file: string; fields: string[] }> } {
  const results: TaskResult[] = [];
  const mismatches: Array<{ file: string; fields: string[] }> = [];
  for (const name of readdirSync(dir).filter((entry) => entry.endsWith('.ndjson')).sort()) {
    const file = path.join(dir, name);
    const { result, frames } = readAttemptFile(file);
    const replayed = replayAttempt(result, frames);
    results.push(replayed.result);
    if (replayed.mismatches.length) mismatches.push({ file, fields: replayed.mismatches });
  }
  return { results, mismatches };
}
