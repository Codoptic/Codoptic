import { afterEach, describe, expect, it } from 'vitest';
import { isRecognisedCheckCommand } from '../checkCommands';
import { checksIn, clearedByPasses } from '../commandProof';
import { checkStatusOf } from '../helperChecks';
import { commandsSince, forgetRunCommands, noteRunLine } from '../loopJournal/evidence';
import { passVerdict } from '../loopJournal/journal';

// A small to-do task of 2 January 2027: the tests passed, and the journal said ten times that they had not, because the lines that ran
// them did not begin with the test command.
const SESSION = 'checks-in-line';
afterEach(() => forgetRunCommands(SESSION));
const PASS = 'ℹ tests 5\nℹ pass 5\nℹ fail 0\n';
const FAIL = 'ℹ tests 5\nℹ pass 4\nℹ fail 1\n';
const verdict = () => passVerdict(commandsSince(SESSION, 0), 'npm test: 5 passed', {});

describe('a check anywhere in a command line', () => {
  it('is seen after a clean-up, in a folder, with a variable set, and before a printed code', () => {
    for (const line of ['rm -f todo.json && npm test', 'cd app && npm test', 'CI=1 npm test', 'npm test 2>&1', 'rm -f todo.json && npm test && rm -f todo.json']) expect(checksIn({ line, exitCode: 0, output: PASS }).map((check) => check.exitCode), line).toEqual([0]);
    expect(checksIn({ line: 'npm test; echo "EXIT: $?"', exitCode: 0, output: `${PASS}EXIT: 0\n` })).toEqual([{ command: 'npm test', exitCode: 0 }]);
    expect(isRecognisedCheckCommand('cd "my app" && CI=1 npm test')).toBe(true);
  });

  it('never turns a failure into a pass', () => {
    // The line ended with the code of echo; the tests said otherwise.
    expect(checksIn({ line: 'npm test; echo "EXIT: $?"', exitCode: 0, output: 'boom\nEXIT: 1\n' })[0]!.exitCode).toBe(1);
    expect(checksIn({ line: 'npm test; rm -f x', exitCode: 0, output: FAIL })[0]!.exitCode).toBe(1);
    expect(checksIn({ line: 'npm test || true', exitCode: 0, output: '' })[0]!.exitCode).toBeNull();
    expect(checksIn({ line: 'npm test; rm -f x', exitCode: 0, output: '' })[0]!.exitCode).toBeNull();
    expect(checksIn({ line: 'rm -f x && npm test', exitCode: 1, output: FAIL })[0]!.exitCode).toBe(1);
  });

  it('finds none where none ran', () => {
    for (const line of ['echo "npm test"', 'ls && cat package.json', 'git commit -m "npm test passes"', 'node bin/todo.js list']) expect(checksIn({ line, exitCode: 0, output: '' }), line).toEqual([]);
  });

  it('settles an earlier failure in the loop journal', () => {
    noteRunLine(SESSION, { line: 'npm test', exitCode: 1, output: FAIL });
    expect(verdict().counted).toEqual(['npm test']);
    noteRunLine(SESSION, { line: 'rm -f todo.json && npm test; echo "EXIT: $?"; rm -f todo.json', exitCode: 0, output: `${PASS}EXIT: 0\n` });
    expect(verdict().counted).toEqual([]);
  });

  it('keeps a failure standing when the later run failed too, or hid how it ended', () => {
    noteRunLine(SESSION, { line: 'npm test', exitCode: 1, output: FAIL });
    noteRunLine(SESSION, { line: 'npm test; echo "EXIT: $?"', exitCode: 0, output: 'EXIT: 1\n' });
    expect(verdict().counted).toEqual(['npm test']);
    noteRunLine(SESSION, { line: 'npm test || true', exitCode: 0, output: '' });
    expect(verdict().counted).toEqual(['npm test']);
  });

  it('counts for a helper as it does for the main agent', () => {
    expect(checkStatusOf('rm -f x && npm test', PASS, false)).toBe('passed');
    expect(checkStatusOf('npm test; echo "EXIT: $?"', `${FAIL}EXIT: 1\n`, false)).toBe('failed');
    // Nothing says how it ended, so it is no check at all rather than one that passed.
    expect(checkStatusOf('rm -f x; npm test || true', 'no summary', false)).toBeUndefined();
  });

  it('settles a line that failed before only when every check in it has passed since', () => {
    const now = (line: string, output = PASS, exitCode = 0) => checksIn({ line, exitCode, output });
    expect(clearedByPasses(['npm run test'], now('rm -f out.json && npm run test'))).toEqual(['npm run test']);
    expect(clearedByPasses(['npm test', 'npm run lint && npm test', 'npm run build'], now('rm -f x && npm run test'))).toEqual(['npm test']);
    expect(clearedByPasses(['npm run lint && npm test'], now('npm run lint && npm test && rm -f x'))).toEqual(['npm run lint && npm test']);
    // Another folder, another test file, a run that failed, and one that hid how it ended settle nothing.
    expect(clearedByPasses(['npm test'], now('cd app && npm test'))).toEqual([]);
    expect(clearedByPasses(['npm test'], now('npm test -- a.test.js'))).toEqual([]);
    expect(clearedByPasses(['npm test'], now('rm -f x && npm test', FAIL, 1))).toEqual([]);
    expect(clearedByPasses(['npm test'], now('npm test || true', ''))).toEqual([]);
  });
});
