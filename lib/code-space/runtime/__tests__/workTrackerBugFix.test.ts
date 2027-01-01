import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createImplementationContract } from '../implementationContract';
import { WorkTracker } from '../workTracker';

// A named file is not a reason to skip the hold when the request reads as a bug fix: the bug must be seen failing first.
let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'bugfix-hold-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
const fresh = () => createImplementationContract('Change the parser', '');

describe('declare hold for a named file that is a bug fix', () => {
  const held = [
    'Fix the crash in parser.js',
    'In parser.js, fix the off-by-one error.',
    'parser.js throws on an empty file, please fix it.',
    'Fix the failing parse in parser.js',
    'parser.js has a bug where tabs are dropped; fix that.',
    'Fix the hang in parser.js when the input ends early',
    'In parser.js the regression broke nested quotes. Repair it.',
    'parser.js gives a wrong answer for negative numbers',
    'Fix the exception raised by parser.js on line 4',
    'The stack trace points at parser.js; fix it',
  ];
  it.each(held)('keeps the hold for "%s"', async (message) => {
    const tracker = await WorkTracker.open(root, `s-${Math.random()}`, fresh());
    expect(tracker.editHold('edit_file', ['src/parser.js'], message)).toMatch(/declare_work/);
  });
});

describe('named single-file edits that are not bug fixes are still not held', () => {
  const ordinary = [
    'In parser.js, rename the variable tokens to tokenList.',
    'Change the button label from Save to Done in src/parser.js.',
    'In parser.js, add a comment above the main function.',
    'Update the copyright year in parser.js to 2027.',
    'Rename parseLine to readLine in parser.js.',
    'In parser.js, change the default indent from 2 to 4.',
    'Add a trailing newline to parser.js.',
  ];
  it.each(ordinary)('does not hold "%s"', async (message) => {
    const tracker = await WorkTracker.open(root, `s-${Math.random()}`, fresh());
    expect(tracker.editHold('edit_file', ['src/parser.js'], message)).toBeNull();
  });
});
