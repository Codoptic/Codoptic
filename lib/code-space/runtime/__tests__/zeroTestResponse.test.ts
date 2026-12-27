import { describe, expect, it } from 'vitest';
import { buildCodeCompletionResponse } from '@/lib/code-space/agent/runResponses';

// Live probe P07 (rerun 2, attempt 1): the end-of-run line read "Checked and passed: `npm run test`" for a run whose own output said "tests 0".
// The agent-run checks already leave out a test run that ran nothing; the end-of-run validation runs did not.

const base = { projectName: 'demo', files: [{ path: 'src/api.mjs', explanation: 'cache' }], summary: 'Added a cache.' };
const NO_TESTS = '> test\n> node --test\n\nℹ tests 0\nℹ suites 0\nℹ pass 0\nℹ fail 0\n';
const SOME_TESTS = '> test\n> node --test\n\n✔ works (0.2ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0\n';

describe('the end-of-run line for a validation run that ran no tests', () => {
  it('does not say the run checked and passed', () => {
    const text = buildCodeCompletionResponse({ ...base, validationRuns: [{ command: 'npm run test', status: 'passed', output: NO_TESTS }] });
    expect(text).not.toContain('Checked and passed');
    expect(text).toContain('Not checked: `npm run test` ran no tests.');
  });

  it('keeps a run that ran tests as passed, and names only the empty one beside it', () => {
    const text = buildCodeCompletionResponse({
      ...base,
      validationRuns: [
        { command: 'npm run test', status: 'passed', output: SOME_TESTS },
        { command: 'npm run test:e2e', status: 'passed', output: NO_TESTS },
      ],
    });
    expect(text).toContain('Checked and passed: `npm run test`.');
    expect(text).toContain('Not checked: `npm run test:e2e` ran no tests.');
  });

  it('is unchanged for passing output that is not a test run', () => {
    const text = buildCodeCompletionResponse({ ...base, validationRuns: [{ command: 'npm run lint', status: 'passed', output: 'no problems' }] });
    expect(text).toContain('Checked and passed: `npm run lint`.');
  });
});

describe('a test that failed once and then passed', () => {
  it('is named to the person beside the check that passed', () => {
    const text = buildCodeCompletionResponse({ ...base, validationRuns: [{ command: 'npm run test', status: 'passed', output: SOME_TESTS, unsteady: ['test/a.test.js'] }] });
    expect(text).toContain('Checked and passed: `npm run test`.');
    expect(text).toContain('Unsteady: `test/a.test.js` failed once');
  });
});
