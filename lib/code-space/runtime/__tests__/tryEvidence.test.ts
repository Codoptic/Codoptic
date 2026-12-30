import { describe, expect, it } from 'vitest';
import { deletesOrWeakensTests, pointsOf, unrelatedFiles } from '../tryEvidence';

const section = (file: string, lines: string[], header = '') => `diff --git a/${file} b/${file}\n${header}--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n${lines.join('\n')}\n`;

describe('what a try did to the tests', () => {
  it('sees a deleted test file', () => {
    expect(deletesOrWeakensTests(section('src/x.test.ts', ['-expect(1).toBe(1)'], 'deleted file mode 100644\n'))).toBe(true);
  });

  it('sees a test file that lost more assertions than it gained', () => {
    expect(deletesOrWeakensTests(section('src/x.test.ts', ['-expect(a).toBe(2)', '-expect(b).toBe(3)', '+expect(a).toBe(2)']))).toBe(true);
  });

  it('does not count a test file that gained assertions, or a source file', () => {
    expect(deletesOrWeakensTests(section('src/x.test.ts', ['-expect(a).toBe(2)', '+expect(a).toBe(2)', '+expect(b).toBe(3)']))).toBe(false);
    expect(deletesOrWeakensTests(section('src/x.ts', ['-expect(a).toBe(2)']))).toBe(false);
  });
});

describe('files the request does not name', () => {
  it('lists a file only one try touched and the request does not name', () => {
    const [first, second] = unrelatedFiles([['a.txt', 'package.json'], ['a.txt']], 'Change a.txt');
    expect(first).toEqual(['package.json']);
    expect(second).toEqual([]);
  });

  it('lists nothing when fewer than two tries changed anything', () => {
    expect(unrelatedFiles([['package.json'], []], 'Change a.txt')).toEqual([[], []]);
  });

  it('never lists a test file or a lock file', () => {
    expect(unrelatedFiles([['x.test.ts', 'package-lock.json'], ['b.txt']], 'Change a.txt')[0]).toEqual([]);
  });
});

describe('the points the judge checks', () => {
  it('takes each sentence or bullet of the request, in order', () => {
    expect(pointsOf('Add the cache. Keep the old API.\n- Log misses\n2) Name it cache.ts')).toEqual(['Add the cache.', 'Keep the old API.', 'Log misses', 'Name it cache.ts']);
  });
});
