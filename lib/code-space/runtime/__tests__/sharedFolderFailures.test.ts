import { describe, expect, it } from 'vitest';
import { failuresOwnedElsewhere } from '../sharedFolderFailures';

// What the runners print, cut to the lines that matter. In each, a.test belongs to this helper and b.test to another live one.
const ROOT = '/work/proj';
const MINE = 'a.test.mjs';
const B = [{ file: 'b.mjs', label: 'helper b' }, { file: 'b.test.mjs', label: 'helper b' }];
const TEST = [B[1]];
const node = (files: string[], counted = files.length) => [...files.map((file) => `✖ ${file === MINE ? 'adds two numbers' : file} (30.1ms)`), `ℹ tests 2`, `ℹ fail ${counted}`, '', '✖ failing tests:', '', ...files.flatMap((file) => [`test at ${file}:1:1`, `✖ ${file === MINE ? 'adds two numbers' : file} (30.1ms)`])].join('\n');
const tap = (files: string[]) => [...files.flatMap((file, n) => [`not ok ${n + 1} - ${file === MINE ? 'adds two numbers' : file}`, '  ---', `  location: '/private${ROOT}/${file}:1:1'`, '  ...']), `# fail ${files.length}`].join('\n');
const vitest = (files: string[]) => [...files.map((file) => ` FAIL  ${file} > adds`), ` Test Files  ${files.length} failed (2)`, '      Tests  1 failed (1)'].join('\n');
const jest = (files: string[]) => [...files.flatMap((file) => [`FAIL ${file}`, '  ● adds']), `Test Suites: ${files.length} failed, 2 total`, 'Tests:       4 failed, 4 total'].join('\n');
const pytest = (files: string[]) => [...files.map((file) => `FAILED ${file}::test_adds - assert 1 == 2`), `========= ${files.length} failed, 1 passed in 0.10s =========`].join('\n');

describe('failuresOwnedElsewhere: which failing tests belong to another live helper', () => {
  it.each([['node', node], ['tap', tap], ['vitest', vitest], ['jest', jest], ['pytest', pytest]] as const)('%s: only the other helper’s file excuses it, and never beside this helper’s own failure', (_name, print) => {
    expect(failuresOwnedElsewhere(print(['b.test.mjs']), B, ROOT)).toEqual(TEST);
    expect(failuresOwnedElsewhere(print([MINE, 'b.test.mjs']), B, ROOT)).toBeUndefined();
    expect(failuresOwnedElsewhere(print([MINE]), B, ROOT)).toBeUndefined();
  });

  it('excuses nothing when the count says there is a failure the output does not place', () => {
    expect(failuresOwnedElsewhere(node(['b.test.mjs'], 2), B, ROOT)).toBeUndefined();
    expect(failuresOwnedElsewhere('✖ b.test.mjs (30.1ms)', B, ROOT)).toBeUndefined();
    expect(failuresOwnedElsewhere('b.test.mjs:3:1 error TS2304\nnot ok 1 - adds\n# fail 1', B, ROOT)).toBeUndefined();
    // Two runs in one command: the second one's failure is this helper's.
    expect(failuresOwnedElsewhere(`${node(['b.test.mjs'])}\n${node([MINE])}`, B, ROOT)).toBeUndefined();
  });

  it('excuses nothing when nothing failed or nothing is held', () => {
    expect(failuresOwnedElsewhere('', B, ROOT)).toBeUndefined();
    expect(failuresOwnedElsewhere(vitest(['b.test.mjs']), [], ROOT)).toBeUndefined();
    expect(failuresOwnedElsewhere('PASS b.test.mjs\nTests:  0 failed', B, ROOT)).toBeUndefined();
  });

  it('a file of the same name in another folder is another file', () => {
    expect(failuresOwnedElsewhere(vitest(['packages/x/b.test.mjs']), B, ROOT)).toBeUndefined();
    expect(failuresOwnedElsewhere(vitest(['xb.test.mjs']), B, ROOT)).toBeUndefined();
    expect(failuresOwnedElsewhere(vitest([`${ROOT}/b.test.mjs`]), B, ROOT)).toEqual(TEST);
  });
});
