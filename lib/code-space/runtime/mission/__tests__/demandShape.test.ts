import { describe, expect, it } from 'vitest';
import { tellsOfPastRun } from '../demandShape';

const DEMANDS = [
  'Make the tests pass.', 'Get CI green.', 'All tests must pass before you finish.', 'Fix the failing tests.', 'npm test must succeed.',
  'Please make the lint checks pass.', 'Stop tests from failing on Windows.', 'The tests are broken, please fix them.', 'Keep the tests passing.',
  'Until the tests pass, keep working.', 'All tests are required to pass.', 'Refactor the parser. Done when all tests pass.',
  'It is finished when: npm test passes', 'Split the module, tests green at the end.', 'Goal: all tests passing.', "Clean this up but don't break the tests.",
  'The suite has to be green.', 'I expect no failing tests.', 'Do not let the tests fail.', 'Stop only once every test has passed.',
  'The tests passed before my change, get them back to that.', 'The tests were green yesterday, make them green again.',
  'Last run failed, so fix the failing tests.', 'The build passed but the tests fail.', 'Work until all the tests passed.',
];

const HISTORY = [
  'The previous run passed all the tests, so keep that behaviour.', 'All tests passed on my laptop last week.', 'The tests were passing before I started the refactor.',
  'The previous run was green, so make the same change.', 'Before the change, every check passed; ship it as it is.', 'Last time the lint checks passed, so do not change the config.',
  'The suite used to pass; we moved the config last month.',
];

describe('words about passing tests that only tell how an earlier run went', () => {
  it.each(DEMANDS)('stands as a demand: %s', (request) => expect(tellsOfPastRun(request, request)).toBe(false));
  it.each(HISTORY)('is history: %s', (request) => expect(tellsOfPastRun(request, request)).toBe(true));

  it('reads the whole sentence that holds the quote, and only that one', () => {
    expect(tellsOfPastRun('all tests pass', 'The old run passed. Done when all tests pass.')).toBe(false);
    expect(tellsOfPastRun('passed all the tests', 'The previous run passed all the tests, so keep that behaviour. Rename the page.')).toBe(true);
    expect(tellsOfPastRun('The build passed', 'The build passed but the tests fail.')).toBe(false);
  });
});
