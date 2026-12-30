import { describe, expect, it } from 'vitest';
import { IDLE_END_TURNS, IDLE_TELL_TURNS, newProgressTracker, observeProgress, progressFingerprint, readKey } from '../helperProgress';

const ledger = (files: Record<string, string>) => new Map(Object.entries(files).map(([path, afterContent]) => [path, { afterContent, beforeContent: '', deleted: false, existedBefore: true }]));

describe('helper progress', () => {
  it('counts a changed file or a newly read file as progress', () => {
    const tracker = newProgressTracker();
    expect(observeProgress(tracker, progressFingerprint({ ledger: ledger({}), readCount: 1 }))).toBe('progress');
    expect(observeProgress(tracker, progressFingerprint({ ledger: ledger({}), readCount: 2 }))).toBe('progress');
    expect(observeProgress(tracker, progressFingerprint({ ledger: ledger({ 'calc.js': 'x' }), readCount: 2 }))).toBe('progress');
    expect(observeProgress(tracker, progressFingerprint({ ledger: ledger({ 'calc.js': 'y' }), readCount: 2 }))).toBe('progress');
  });

  it('tells the helper once after a run of turns with no change, then ends it', () => {
    const tracker = newProgressTracker();
    const same = progressFingerprint({ ledger: ledger({ 'calc.js': 'fixed' }), readCount: 2 });
    const verdicts: string[] = [];
    for (let turn = 0; turn < 100; turn += 1) verdicts.push(observeProgress(tracker, same));
    expect(verdicts.filter((verdict) => verdict === 'tell')).toHaveLength(1);
    expect(verdicts[IDLE_TELL_TURNS]).toBe('tell');
    expect(verdicts.indexOf('end')).toBe(IDLE_TELL_TURNS + IDLE_END_TURNS);
  });

  it('starts counting again after progress, so an earlier tell does not end a helper that moves on', () => {
    const tracker = newProgressTracker();
    const same = progressFingerprint({ ledger: ledger({}), readCount: 3 });
    for (let turn = 0; turn < IDLE_TELL_TURNS; turn += 1) observeProgress(tracker, same);
    expect(observeProgress(tracker, progressFingerprint({ ledger: ledger({}), readCount: 4 }))).toBe('progress');
    for (let turn = 0; turn < IDLE_TELL_TURNS - 1; turn += 1) expect(observeProgress(tracker, progressFingerprint({ ledger: ledger({}), readCount: 4 }))).not.toBe('end');
  });

  it('tells a read of another part of a file from a repeat of the same read', () => {
    expect(readKey({ path: 'src.ts', startLine: 1, endLine: 2 })).not.toBe(readKey({ path: 'src.ts', startLine: 2, endLine: 3 }));
    expect(readKey({ path: 'src.ts', offset: 10, limit: 50 })).toBe(readKey({ path: 'src.ts', offset: 10, limit: 50 }));
  });
});

describe('helper progress by what a tool returned', () => {
  const same = progressFingerprint({ ledger: ledger({}), readCount: 0 });
  const outcome = (name: string, input: unknown, output: string, extra: Record<string, unknown> = {}) => ({ name, input, output, ...extra });

  it('counts a search with new results as progress, over twenty turns of search and shell', () => {
    const tracker = newProgressTracker();
    const verdicts: string[] = [];
    for (let turn = 0; turn < 20; turn += 1) {
      verdicts.push(observeProgress(tracker, same, [outcome('grep', { pattern: `symbol${turn}` }, `src/a${turn}.ts:1: match`), outcome('run_command', { command: `ls dir${turn}` }, `dir${turn}/x`)]));
    }
    expect(verdicts.filter((verdict) => verdict === 'end' || verdict === 'tell')).toEqual([]);
  });

  it('does not count a repeat of the same call with the same output as progress', () => {
    const tracker = newProgressTracker();
    const verdicts: string[] = [];
    for (let turn = 0; turn < 40; turn += 1) verdicts.push(observeProgress(tracker, same, [outcome('run_command', { command: 'npm test' }, 'fail 1')]));
    expect(verdicts.indexOf('tell')).toBe(IDLE_TELL_TURNS);
    expect(verdicts.indexOf('end')).toBe(IDLE_TELL_TURNS + IDLE_END_TURNS);
  });

  it('ignores times, durations, temporary paths and process ids when it compares outputs', () => {
    const tracker = newProgressTracker();
    const verdicts: string[] = [];
    for (let turn = 0; turn < 30; turn += 1) {
      verdicts.push(observeProgress(tracker, same, [outcome('run_command', { command: 'npm test' }, `fail 1 at 12:0${turn % 10}:33 in ${turn * 13}ms, pid ${1000 + turn}, /private/tmp/run-${turn}/x`)]));
    }
    expect(verdicts).toContain('end');
  });

  it('counts a test run whose failures changed as progress', () => {
    const tracker = newProgressTracker();
    const verdicts: string[] = [];
    for (let turn = 0; turn < 20; turn += 1) verdicts.push(observeProgress(tracker, same, [outcome('run_command', { command: 'npm test' }, `fail ${turn}: expected ${turn * 2}`)]));
    expect(verdicts.filter((verdict) => verdict === 'tell' || verdict === 'end')).toEqual([]);
  });

  it('never ends a helper while a command runs in the background or a wait is pending', () => {
    const tracker = newProgressTracker();
    const verdicts: string[] = [];
    for (let turn = 0; turn < 60; turn += 1) verdicts.push(observeProgress(tracker, same, [outcome('job_output', { jobId: 'j1' }, 'still running')]));
    expect(verdicts.filter((verdict) => verdict === 'tell' || verdict === 'end')).toEqual([]);
  });

  it('counts a journal entry with new facts as progress, and ends one that restates the same facts', () => {
    const fresh = newProgressTracker();
    const freshVerdicts: string[] = [];
    for (let turn = 0; turn < 40; turn += 1) freshVerdicts.push(observeProgress(fresh, same, [outcome('loop_journal', { do: 'record', summary: `fact ${turn}` }, `recorded stage ${turn}`)]));
    expect(freshVerdicts.filter((verdict) => verdict === 'tell' || verdict === 'end')).toEqual([]);

    const tracker = newProgressTracker();
    const verdicts: string[] = [];
    for (let turn = 0; turn < 40; turn += 1) verdicts.push(observeProgress(tracker, same, [outcome('loop_journal', { do: 'record', summary: 'the same fact' }, 'recorded stage')]));
    expect(verdicts.indexOf('tell')).toBe(IDLE_TELL_TURNS);
    expect(verdicts.indexOf('end')).toBe(IDLE_TELL_TURNS + IDLE_END_TURNS);
  });

  it('does not count refused calls as progress', () => {
    const tracker = newProgressTracker();
    const verdicts: string[] = [];
    for (let turn = 0; turn < 40; turn += 1) verdicts.push(observeProgress(tracker, same, [outcome('read_file', { path: `missing-${turn}.txt` }, 'not found', { isError: true })]));
    expect(verdicts).toContain('end');
  });
});
