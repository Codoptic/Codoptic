import { describe, expect, it } from 'vitest';
import { fitLine, fitOps } from '../fit';
import { project, shot } from '../../__tests__/fixtures';

describe('fitLine', () => {
  it('leaves a line that fits its shot as it is', () => {
    expect(fitLine('Short one.', 5, 170)).toBe('Short one.');
  });

  it('cuts a long line back to its first whole sentences that fit, at the voice rate', () => {
    // 5 seconds at 170 words a minute is 14 words: the first two sentences (7 words) fit, the third (13 more) does not.
    expect(fitLine('The cat waits. The boat is late. It comes at last when the tide turns and the light is on.', 5, 170)).toBe('The cat waits. The boat is late.');
  });

  it('leaves a line whose first sentence alone is too long, so the check can still refuse it', () => {
    const long = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen.';
    expect(fitLine(long, 5, 170)).toBe(long);
  });
});

describe('fitOps', () => {
  const current = project({ shots: [shot('s1', { seconds: 4 })] });

  it('fits a set_shot line to the shot it changes, and an add_shot line to its own length', () => {
    const long = 'The cat waits. The boat is late. It comes at last when the tide turns and the light is on.';
    const out = fitOps(
      [
        { op: 'set_shot', id: 's1', fields: { line: long } },
        { op: 'add_shot', shot: { name: 'n', line: long, seconds: 5 } },
      ],
      current,
      170,
    );
    expect(out[0]).toEqual({ op: 'set_shot', id: 's1', fields: { line: 'The cat waits. The boat is late.' } });
    expect(out[1]).toEqual({ op: 'add_shot', shot: { name: 'n', line: 'The cat waits. The boat is late.', seconds: 5 } });
  });

  it('leaves ops with no line as they are', () => {
    const ops = [{ op: 'set_shot' as const, id: 's1', fields: { move: 'pan_left' as const } }];
    expect(fitOps(ops, current, 170)).toEqual(ops);
  });
});
