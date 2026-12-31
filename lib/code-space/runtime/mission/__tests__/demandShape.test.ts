/**
 * Whether the words of a goal that a model quoted for "passing tests" really ask for a pass, read from the sentence they sit in.
 * Before the rule (no check), every quote the model gave stood. The model's own answers are not measured here: no model is called.
 */
import { describe, expect, it } from 'vitest';
import { isDemandShaped } from '../demandShape';

/** Requests that ask for the project's tests, or checks, to pass. Each must stay a demand. */
export const DEMANDS: string[] = [
  'Make the tests pass.',
  'Get CI green.',
  'All tests must pass before you finish.',
  'Fix the failing tests.',
  'Fix whatever makes CI fail.',
  'npm test must succeed.',
  'Ensure the existing specs pass.',
  'Make sure all tests pass on CI.',
  'Please make the lint checks pass.',
  'Get the test suite green.',
  'Stop tests from failing on Windows.',
  'Do not change the tests; make the code pass them.',
  'The tests are broken, please fix them.',
  'Keep the tests passing.',
  'Tests must stay green.',
  'Until the tests pass, keep working.',
  'Run the checks and make them succeed.',
  'I need the build and tests to pass.',
  'Make the failing spec green.',
  'All tests are required to pass.',
];

/** Requests that describe the past, or ask for something else, and must not be read as a demand for a pass. */
export const NOT_DEMANDS: string[] = [
  'The previous run passed all the tests, so keep that behaviour.',
  'The tests passed yesterday, so nothing should break now.',
  'All tests passed on my laptop last week.',
  'I fixed the failing tests myself; just review the diff.',
  'The tests were passing before I started the refactor.',
  'Earlier the CI was green, so keep the same settings.',
  'The suite used to pass; we moved the config last month.',
  'Last run had 3 failing tests, and I fixed two of them.',
  'Passing tests are nice to have but not required here.',
  'The failing test in auth.test.ts is a known flake we track elsewhere.',
  'Explain why the tests in auth.test.ts failed last week.',
  'Tests are optional; just ship the page.',
  'The speed test page shows a green bar; make it blue.',
  'Before the change, every check passed; ship it as it is.',
  'Last time the lint checks passed, so do not change the config.',
  'The old pass rate was 90 percent.',
];

/** Checks the rule on a request: the sentence the quote is in must ask for a pass. */
const shaped = (request: string) => isDemandShaped(request, request);

describe('the words that ask for a pass, read from their sentence', () => {
  it.each(DEMANDS)('a demand stays a demand: %s', (request) => {
    expect(shaped(request)).toBe(true);
  });

  it.each(NOT_DEMANDS)('a description of the past, or of something else, is not a demand: %s', (request) => {
    expect(shaped(request)).toBe(false);
  });

  it('reads the sentence that holds the quote, not the whole request', () => {
    expect(isDemandShaped('fix them', 'The tests are broken, please fix them. The old run passed.')).toBe(true);
    expect(isDemandShaped('The previous run passed all the tests', 'The previous run passed all the tests, so keep that behaviour. Make the tests pass.')).toBe(false);
  });

  it('is no without a quote', () => {
    expect(isDemandShaped(null, 'Make the tests pass.')).toBe(false);
  });
});
