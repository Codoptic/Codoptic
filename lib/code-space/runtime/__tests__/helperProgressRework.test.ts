import { describe, expect, it } from 'vitest';
import {
  IDLE_END_TURNS,
  IDLE_TELL_TURNS,
  NO_PROGRESS_END_MS,
  commandShape,
  newProgressTracker,
  observeProgress,
  progressFingerprint,
  type ProgressVerdict,
} from '../helperProgress';

const ledger = (files: Record<string, string>) => new Map(Object.entries(files).map(([path, afterContent]) => [path, { afterContent, deleted: false }]));
const same = progressFingerprint({ ledger: ledger({ 'test/api.test.js': 'v1' }), readCount: 4 });
const run = (command: string, output: string, extra: Record<string, unknown> = {}) => ({ name: 'run_command', input: { command, ...extra }, output });
const job = () => ({ name: 'job_kill', input: { jobId: 'job:1' }, output: 'Stopping job job:1' });

/** The 61-minute case: one command, reworded each turn with the same output, each run moved to a background job and stopped. */
const rewordedRuns = (count: number) => {
  const variants = [
    'node --test --test-reporter spec test/api.test.js 2>&1 | head -180',
    'node --test --test-reporter spec test/api.test.js 2>&1 | head -120',
    'node --test test/api.test.js | head -60',
    'node --test --test-reporter=spec test/api.test.js 2>&1 | tail -40',
  ];
  return Array.from({ length: count }, (_, turn) => variants[turn % variants.length]!);
};

describe('what counts as the same command', () => {
  it('sets aside pipes to head or tail, the stderr redirect and reporter flags', () => {
    const plain = commandShape('node --test test/api.test.js');
    expect(commandShape('node --test --test-reporter spec test/api.test.js 2>&1 | head -180')).toBe(plain);
    expect(commandShape('node --test test/api.test.js | tail -40')).toBe(plain);
    expect(commandShape('node --test --test-reporter=spec test/api.test.js')).toBe(plain);
  });

  it('keeps a different test file apart, so a series of real tests is not one command', () => {
    expect(commandShape('node --test test/t1.test.js')).not.toBe(commandShape('node --test test/t2.test.js'));
  });
});

describe('reworded runs of one hanging command', () => {
  it('stops fourteen reworded runs with the same output, and counts them as one attempt', () => {
    const tracker = newProgressTracker();
    const verdicts: ProgressVerdict[] = [];
    for (const command of rewordedRuns(14)) verdicts.push(observeProgress(tracker, same, [run(command, 'not ok 3 - hangs'), job()]));
    expect(verdicts.indexOf('end')).toBeGreaterThan(-1);
    expect(verdicts.indexOf('end')).toBeLessThanOrEqual(IDLE_TELL_TURNS + IDLE_END_TURNS);
  });

  it('does not stop a real series of different test files that each pass and change nothing else', () => {
    const tracker = newProgressTracker();
    const verdicts: ProgressVerdict[] = [];
    for (let turn = 0; turn < 20; turn += 1) verdicts.push(observeProgress(tracker, same, [run(`node --test test/t${turn}.test.js`, `ok ${turn} - suite ${turn} passes`)]));
    expect(verdicts.filter((verdict) => verdict === 'tell' || verdict === 'end')).toEqual([]);
  });

  it('counts a return to an earlier state of the files as no progress', () => {
    const tracker = newProgressTracker();
    const states = ['a', 'b'].map((text) => progressFingerprint({ ledger: ledger({ 'x.ts': text }), readCount: 1 }));
    const verdicts: ProgressVerdict[] = [];
    for (let turn = 0; turn < 40; turn += 1) verdicts.push(observeProgress(tracker, states[turn % 2]!, [{ name: 'edit_file', input: { path: 'x.ts' }, output: "edited x.ts" }]));
    expect(verdicts.indexOf('tell')).toBeGreaterThan(-1);
    expect(verdicts.indexOf('end')).toBeGreaterThan(-1);
  });
});

describe('the clock: no progress for five minutes ends a helper, progress never does', () => {
  it('ends a helper five minutes after its last progress, once it has been told', () => {
    const tracker = newProgressTracker();
    let now = 0;
    const verdicts: ProgressVerdict[] = [];
    verdicts.push(observeProgress(tracker, same, [run('npm test', 'fail 1')], now));
    // Turns take about twenty seconds each, with nothing new: the helper is told, then ended at five minutes.
    for (let turn = 0; turn < 60; turn += 1) {
      now += 20_000;
      verdicts.push(observeProgress(tracker, same, [run(rewordedRuns(turn + 1)[turn]!, 'fail 1'), job()], now));
      if (verdicts[verdicts.length - 1] === 'end') break;
    }
    expect(verdicts).toContain('tell');
    expect(verdicts.at(-1)).toBe('end');
    expect(now).toBeLessThanOrEqual(NO_PROGRESS_END_MS + 20_000);
  });

  it('never ends a helper that makes progress every minute for an hour', () => {
    const tracker = newProgressTracker();
    let now = 0;
    const verdicts: ProgressVerdict[] = [];
    for (let minute = 0; minute < 60; minute += 1) {
      now += 60_000;
      verdicts.push(observeProgress(tracker, progressFingerprint({ ledger: ledger({ 'x.ts': `v${minute}` }), readCount: 1 }), [], now));
    }
    expect(verdicts.filter((verdict) => verdict === 'tell' || verdict === 'end')).toEqual([]);
  });

  it('does not end on the clock alone when no turn has passed since the last progress', () => {
    const tracker = newProgressTracker();
    observeProgress(tracker, same, [], 0);
    expect(observeProgress(tracker, same, [], 10 * 60_000)).toBe('idle');
  });
});

describe('the same calls with no clock keep their old behaviour', () => {
  it('still tells at six idle turns and ends at twelve', () => {
    const tracker = newProgressTracker();
    const verdicts: ProgressVerdict[] = [];
    for (let turn = 0; turn < 30; turn += 1) verdicts.push(observeProgress(tracker, same, [run('npm test', 'fail 1')]));
    expect(verdicts.indexOf('tell')).toBe(IDLE_TELL_TURNS);
    expect(verdicts.indexOf('end')).toBe(IDLE_TELL_TURNS + IDLE_END_TURNS);
  });
});
