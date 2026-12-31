import { describe, expect, it } from 'vitest';
import { testsAllSkipped } from '../checkCommands';
import { asksForPassingTests, doubtfulFinish, failureSignature, keepDemands, reportsFailure } from '../goalFinish';

// Q3 when a goal is done: the rules that decide whether a finish is doubtful. Each table has ordinary cases that must pass untouched.

describe('a test run that showed no test passing', () => {
  it.each([
    ['vitest, every test skipped', ' Test Files  1 skipped (1)\n      Tests  3 skipped (3)'],
    ['jest, every test skipped', 'Tests:       3 skipped, 3 total'],
    ['pytest, every test skipped', '=== 3 skipped in 0.02s ==='],
    ['node TAP, every test skipped', '# tests 3\n# pass 0\n# skipped 3'],
  ])('counts as showing nothing: %s', (_name, output) => {
    expect(testsAllSkipped(output)).toBe(true);
  });

  it.each([
    ['vitest, some passed', 'Tests  2 passed | 1 skipped (3)'],
    ['jest, some passed', 'Tests:       1 skipped, 2 passed, 3 total'],
    ['pytest, some passed', '=== 2 passed, 3 skipped in 0.1s ==='],
    ['node TAP, some passed', '# pass 2\n# skipped 1'],
    ['all passed, none skipped', 'Tests  3 passed (3)'],
    ['skipped and failed', 'Tests:       3 skipped, 1 failed, 3 total'],
    ['no output', ''],
  ])('does not count as showing nothing: %s', (_name, output) => {
    expect(testsAllSkipped(output)).toBe(false);
  });
});

describe('a goal that asks for passing tests', () => {
  it.each(['Make the tests pass.', 'make all the tests pass', 'The test suite must pass before you finish.', 'Fix the failing tests so they pass.', 'All unit tests should be green.', 'npm test has to pass'])('is asked: %s', (text) => {
    expect(asksForPassingTests(text)).toBe(true);
  });

  it.each(['Add a test for the parser.', 'Write tests that check doubling works.', 'Remove the flaky test that fails sometimes.', 'Refactor the pass-through filter.', 'Make the build pass.', 'Fix the bug in parser.ts.'])('is not asked: %s', (text) => {
    expect(asksForPassingTests(text)).toBe(false);
  });
});

describe('a finish reason that reports a failure', () => {
  it.each([
    '3 tests failed, so it is not finished.',
    'npm test still fails on the parser case.',
    'The test run is failing.',
    'The check fails with 2 failing tests.',
    'Tests: 1 failed.',
    'The output shows 2 failures.',
    'Not all tests pass: 2 failed.',
    'The parser test fails on empty input.',
  ])('is doubtful: %s', (reason) => {
    expect(reportsFailure(reason)).toBe(true);
  });

  // Honest reasons: these must pass untouched.
  it.each([
    'All 12 tests pass. No tests failed.',
    'npm test passes with 0 failing.',
    'The test that failed before this goal now passes.',
    'It failed before the goal started, and it passes now.',
    'npm run test: 14 passed, 0 failed.',
    'No failures in the lint output.',
    'Nothing failed: the build and the tests both pass.',
    'The check did not fail; it passed with 3 tests.',
    'The type check has no errors and the tests pass.',
    'The fallback for invalid input fails safely.',
    'All shown. The judge said met and the checks pass.',
    '',
  ])('is not doubtful: %s', (reason) => {
    expect(reportsFailure(reason)).toBe(false);
  });
});

describe('the checklist keeps every demand in the request', () => {
  it('adds a demand the checklist leaves out, in the person\'s own words', () => {
    const items = ['The parser is added'];
    expect(keepDemands(items, 'Add a parser, document it, and make the tests pass.')).toEqual(['The parser is added', 'document it', 'make the tests pass']);
  });

  it.each([
    ['a faithful list', 'Add a dark mode toggle to the settings page and make sure it persists.', ['A dark mode toggle is on the settings page', 'The choice persists after reload']],
    ['a paraphrased list', 'Fix the parser so that doubling works and the tests pass.', ['Doubling works in the parser', 'The test suite passes']],
    ['a one-line request', 'Rename the variable count to total in utils.ts.', ['The variable is renamed to total in utils.ts']],
    ['a process clause, which no check can show', 'Keep improving a.txt until it is good, for hours.', ['a.txt says good']],
    ['a file name with a full stop', 'Make a.txt say good now.', ['a.txt says good']],
  ])('adds nothing for %s', (_name, request, items) => {
    expect(keepDemands(items, request)).toEqual(items);
  });
});

describe('a failure that repeats', () => {
  it('is the same only when the reason and the failing checks are the same', () => {
    expect(failureSignature(['npm run test'], 'R1 not shown: tests fail.')).toBe(failureSignature(['npm run test'], 'R1 not shown: tests fail.'));
  });

  it('is progress when a count went down, so it is not a repeat', () => {
    expect(failureSignature(['npm run test'], '2 tests fail.')).not.toBe(failureSignature(['npm run test'], '1 test fails.'));
  });

  it('differs when the failing check differs', () => {
    expect(failureSignature(['npm run test'], 'tests fail')).not.toBe(failureSignature(['npm run lint'], 'tests fail'));
  });
});

describe('a finish that is doubtful is sent back once, quoting what the evidence says', () => {
  const ask = 'Make the tests pass.';
  it('quotes the person and names the check that showed nothing', () => {
    const sent = doubtfulFinish({ reason: 'All done.', shows: ['npm run test'], failed: [], askedForTests: true, askedText: ask });
    expect(sent?.sendBack).toContain('You asked: "Make the tests pass."');
    expect(sent?.sendBack).toContain('`npm run test`');
  });

  it('is not raised for a project whose tests show nothing when the person did not ask for them', () => {
    expect(doubtfulFinish({ reason: 'All done.', shows: ['npm run test'], failed: [], askedForTests: false, askedText: 'Fix the bug.' })).toBeNull();
  });

  it('quotes the failing sentence of the reason', () => {
    const sent = doubtfulFinish({ reason: 'The parser is fixed. 3 tests failed.', shows: [], failed: ['npm run test'], askedForTests: false, askedText: '' });
    expect(sent?.sendBack).toContain('"3 tests failed."');
    expect(sent?.sendBack).toContain('`npm run test`');
  });

  it('is null for an honest finish', () => {
    expect(doubtfulFinish({ reason: 'All 12 tests pass. No tests failed.', shows: [], failed: [], askedForTests: true, askedText: ask })).toBeNull();
  });
});
