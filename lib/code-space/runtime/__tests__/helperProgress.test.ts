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
