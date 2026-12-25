// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { replayAttempt, replayDir, writeAttemptFrames } from '../replay';
import { summariseFrames, type Frame } from '../metrics';
import type { TaskResult } from '../runTask';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tmp = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bench-replay-'));
  dirs.push(dir);
  return dir;
};

const frames: Frame[] = [
  { t: 0, turn: 0, event: { type: 'tool_start', tool: 'read_file', input: { path: 'a.txt' } } },
  { t: 40, turn: 0, event: { type: 'tool_result', tool: 'read_file', output: 'a' } },
  { t: 100, turn: 0, event: { type: 'structured_event', event: { type: 'model.turn', payload: { ms: 80, model: 'fr-code' } } } },
  { t: 120, turn: 0, event: { type: 'structured_event', event: { type: 'run.completed', payload: {} } } },
];

/** What a live run records for these frames: the same reader, plus the run's own fields. */
function recordedFor(frameList: Frame[]): TaskResult {
  const m = summariseFrames(frameList);
  return {
    task: 'synthetic',
    attempt: 1,
    retry: 0,
    grade: { ok: true, detail: 'graded live' },
    seconds: 1,
    toolCalls: m.tools.length,
    toolErrors: m.toolErrors,
    recoverableErrors: m.recoverableErrors,
    editFailures: m.editFailures,
    turns: m.turns,
    tools: m.toolCounts,
    stop: m.stop,
    modelsByTurn: m.modelsByTurn,
    outage: m.outage,
    outageRetries: m.outageRetries,
    outageKinds: m.outageKinds,
    timeSplit: m.timeSplit,
    repeatedReads: m.repeatedReads,
    writeCalls: m.writeCalls,
    answer: '',
  } as TaskResult;
}

describe('offline replay', () => {
  it('reproduces every counted field of a recorded attempt with no server', () => {
    const dir = tmp();
    writeAttemptFrames(dir, recordedFor(frames), frames);
    const replayed = replayDir(dir);
    expect(replayed.mismatches).toEqual([]);
    expect(replayed.results[0]).toMatchObject({ toolCalls: 1, modelsByTurn: ['fr-code'], stop: 'run.completed', grade: { ok: true } });
  });

  it('reports the field that no longer matches when the harness reads the frames differently', () => {
    const recorded = { ...recordedFor(frames), toolCalls: 7 };
    const replayed = replayAttempt(recorded, frames);
    expect(replayed.mismatches).toEqual(['toolCalls']);
    expect(replayed.result.toolCalls).toBe(1);
  });

  it('keeps a client error the live run recorded, because no frame carries it', () => {
    const recorded = { ...recordedFor(frames), stop: 'client error: socket closed' };
    expect(replayAttempt(recorded, frames).mismatches).toEqual([]);
  });

  it('writes a recording that a person can read line by line', () => {
    const dir = tmp();
    const file = writeAttemptFrames(dir, recordedFor(frames), frames);
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(frames.length + 1);
    expect(JSON.parse(lines[0]!).kind).toBe('bench.attempt.v1');
  });

  it('rejects a file that is not a recording', () => {
    const dir = tmp();
    writeFileSync(path.join(dir, 'x-1-r0.ndjson'), '{"kind":"other"}\n');
    expect(() => replayDir(dir)).toThrow(/not a bench.attempt.v1 recording/);
  });
});
