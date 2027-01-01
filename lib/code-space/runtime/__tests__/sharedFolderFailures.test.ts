import { describe, expect, it } from 'vitest';
import { failuresOwnedElsewhere } from '../sharedFolderFailures';

const BSRC = { file: 'b.mjs', label: 'helper b' };
const BTEST = { file: 'b.test.mjs', label: 'helper b' };
const B = [BSRC, BTEST];
const VITEST_FAIL = 'RUN  v1\n\n✓ a.test.ts > adds\n FAIL  lib/x/b.test.ts > suite > still being written\nTests  1 failed | 1 passed (2)';

describe('failuresOwnedElsewhere: which failing tests belong to another live helper', () => {
  it('excuses a failure that is only in files another live helper holds, and names that helper', () => {
    expect(failuresOwnedElsewhere(VITEST_FAIL, [{ file: 'lib/x/b.test.ts', label: 'helper b' }])).toEqual([{ file: 'lib/x/b.test.ts', label: 'helper b' }]);
    expect(failuresOwnedElsewhere('FAIL  b.test.mjs > suite\nTests  1 failed', B)).toEqual([BTEST]);
  });

  it('never excuses a failure in a file this helper owns, or in a file nobody holds', () => {
    // The helper's own file (not in the other helper's claims) fails too: nothing is excused.
    expect(failuresOwnedElsewhere('FAIL  a.test.mjs > x\nFAIL  b.test.mjs > y\nTests  2 failed', [BTEST])).toBeUndefined();
    // An unowned file fails beside the other helper's: not excused.
    expect(failuresOwnedElsewhere('FAIL  c.test.mjs > z\nFAIL  b.test.mjs > y', [BTEST])).toBeUndefined();
  });

  it('does not excuse when no file is named or nothing is held', () => {
    expect(failuresOwnedElsewhere('not ok 1 - adds\n# fail 1', B)).toBeUndefined();
    expect(failuresOwnedElsewhere('FAIL  b.test.mjs > suite', [])).toBeUndefined();
    expect(failuresOwnedElsewhere('', B)).toBeUndefined();
  });

  it('matches an absolute path printed for a relative claim, and not a file whose name only ends the same way', () => {
    expect(failuresOwnedElsewhere('FAIL  /work/proj/lib/x/b.test.mjs > s', [BTEST])).toEqual([BTEST]);
    expect(failuresOwnedElsewhere('FAIL  xb.test.mjs > s', [BTEST])).toBeUndefined();
  });

  it('ignores passing lines and summary lines that name no file', () => {
    expect(failuresOwnedElsewhere('PASS  a.test.mjs\nTests  0 failed | 1 passed', B)).toBeUndefined();
  });
});
