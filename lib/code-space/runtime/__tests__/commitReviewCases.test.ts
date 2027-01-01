import { describe, expect, it } from 'vitest';
import { WHOLE_FOLDER_REQUEST } from '../tools/vcsTools';
import { createDefaultToolRegistry } from '../toolRegistry';
import { CODE_MODE_TOOL_SPECS } from '../tools/specs';

// The person's "all" is honoured only when the words say what is committed. Each sentence is checked both ways.
describe('git_commit all: only for a request to commit everything', () => {
  const whole = [
    'Commit everything.',
    'commit everything',
    'Please commit everything in the folder.',
    'Commit all my changes.',
    'commit all of my changes',
    'Commit all the changes in this project.',
    'Commit the lot.',
    'Go ahead and commit the lot',
    'commit all our work',
    'commit all the files in this repo.',
    'Commit all of it.',
    'Commit all these edits',
    'commit all in the directory',
    'Commit everything in this repository!',
    'commit all the files in the folder',
    'Commit everything now.',
    'Could you commit all my changes?',
    'please commit the lot!',
    'commit all of the changes',
    'Commit all the files.',
  ];
  const notWhole = [
    'Fix all the failing tests, then commit.',
    'Commit all the failing test fixes.',
    'commit all the fixes',
    'Commit the parser change.',
    'commit the bug fix in parser.js',
    'Commit everything else after the tests pass.',
    'Fix the crash and commit all the tests',
    'Fix all bugs, then commit the change to the button.',
    'Run all the tests and commit if they pass.',
    'Commit all the way through the refactor',
    'commit the changes once the build is green',
    'Fix the error in login, then commit all the code it touches.',
    'Do not commit everything yet.',
    'I will commit everything later',
    'All the tests pass, so commit the fix.',
    'commit my fix for the crash',
    'Fix everything and commit',
    'Commit all the test fixes and push.',
    'commit the regression fix for the parser',
    'Please commit the changes to src/app.ts only',
    'Commit all the updated snapshots.',
    'Make the change, run the checks, commit.',
  ];

  it.each(whole)('takes every changed file for "%s"', (sentence) => {
    expect(WHOLE_FOLDER_REQUEST.test(sentence)).toBe(true);
  });

  it.each(notWhole)('does not take every changed file for "%s"', (sentence) => {
    expect(WHOLE_FOLDER_REQUEST.test(sentence)).toBe(false);
  });
});

describe('the git_commit description matches the spec the model is given', () => {
  it('uses the same wording in the registry as in specs.ts', () => {
    const spec = CODE_MODE_TOOL_SPECS.find((item) => item.name === 'git_commit');
    const registered = createDefaultToolRegistry().get('git_commit');
    expect(spec?.description).toBeTruthy();
    expect(registered?.description).toBe(spec?.description);
  });
});
