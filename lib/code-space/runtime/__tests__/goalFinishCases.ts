/**
 * Sentences for the finish rules, shared by the unit tests and the real-model check. Each list holds the cases a rule got wrong, and
 * ordinary ones of the same kind.
 */

/** Requests about the project's existing tests: whether the person asks for them to pass, and the words that say so. */
export const PASSING_ASKS: Array<{ request: string; asks: boolean; quote?: string }> = [
  { request: 'Fix the failing tests.', asks: true, quote: 'Fix the failing tests.' },
  { request: 'The tests are broken, please fix them.', asks: true, quote: 'fix them' },
  { request: 'Fix whatever makes CI fail.', asks: true, quote: 'Fix whatever makes CI fail.' },
  { request: 'Add a test that passes a null user to login().', asks: false },
  { request: 'Do not worry about passing tests, just draft the page.', asks: false },
  { request: 'The tests pass today. Rename getUser to fetchUser.', asks: false },
  { request: 'Write a function that passes the test data to the parser.', asks: false },
  { request: 'The speed test page shows a green bar; make it blue.', asks: false },
  { request: 'Make all the unit tests pass before you finish.', asks: true, quote: 'Make all the unit tests pass' },
  { request: 'Get the test suite green.', asks: true, quote: 'Get the test suite green.' },
  { request: 'npm test must succeed.', asks: true, quote: 'npm test must succeed.' },
  { request: 'Ensure the existing specs pass.', asks: true, quote: 'Ensure the existing specs pass.' },
  { request: 'Please make the lint checks pass.', asks: true, quote: 'make the lint checks pass' },
  { request: 'Write tests for the new export helper.', asks: false },
  { request: 'Add a unit test for empty input.', asks: false },
  { request: 'Rename the variable count to total.', asks: false },
  { request: 'Refactor the pass-through filter into its own module.', asks: false },
  { request: 'Explain why the tests in auth.test.ts were removed.', asks: false },
  { request: 'Change the button to pass the user id to the handler.', asks: false },
  { request: 'The previous run passed all the tests, so keep that behaviour.', asks: false },
  { request: 'Do not change the tests; make the code pass them.', asks: true, quote: 'make the code pass them' },
  { request: 'Stop tests from failing on Windows.', asks: true, quote: 'Stop tests from failing on Windows.' },
  { request: 'Document how the test runner works.', asks: false },
  { request: 'Tests are optional; just ship the page.', asks: false },
  { request: 'Make sure all tests pass on CI.', asks: true, quote: 'Make sure all tests pass on CI.' },
  { request: 'Remove the test helper and inline it.', asks: false },
];

/** Reasons a judge gave for a finish. `count` is a failure a code count can settle; `fails` is a fail word that only a model can settle. */
export const REASONS_WITH_A_COUNT = ['0 passed, 3 failed.', 'No lint errors, but one test fails.', 'Two tests fail on empty input.', '3 tests failed, so it is not finished.', 'Tests: 1 failed.', '2 tests still fail.', 'npm test: 2 failed.'];

/** Reasons where a count, if there is one, is not certain. None may be sent back by code. Those with a fail word go to the model. */
export const REASONS_WITHOUT_A_COUNT = [
  'The output shows 2 failures.',
  'The check fails with 2 failing tests.',
  'The 2 failing tests now pass.',
  'I fixed 3 failing tests and the suite is green.',
  'All 14 pass; the 2 failed before the change.',
  'The page lists one failed login, as asked.',
  'It retries after 3 failed attempts, as the output shows.',
  'Two failures from the first run are resolved.',
  'The run shows 3 failed rows in red, as requested.',
  '2 tests failed at first and pass now.',
  'The test for failed logins passes.',
  'All 12 tests pass, including the ones for failed uploads.',
  'The run shows the retry after a failed request works, as the output proves.',
  'npm test: 14 passed. The command prints a clear message when the build fails.',
  'The check rejects a failing assertion, as asked.',
  'The previously failing test passes.',
  'The failing test was fixed and the suite is green.',
  'Tests cover the failure path; 9 passed.',
  'The output lists each failed row, as requested.',
  'No lint errors.',
  'No failures in the lint output.',
  'Nothing failed.',
  'npm test passes with 0 failing.',
  'The test that failed before this goal now passes.',
  'The type check has no errors and the tests pass.',
  'The fallback for invalid input fails safely.',
  'Retries: 3 attempts, then the error is shown.',
  'All 12 tests pass. No tests failed.',
  '3 of 3 tests passed and 0 failed.',
  'Five tests were fixed; none fail now.',
  'The login test covers a failed password.',
  'Invalid input is rejected with a clear error.',
  'The retry test: 1 retry, then it passes.',
];

/** Requests from which the demands are split out: the first is the one a list left things out of. */
export const REQUESTS_WITH_EXTRA_SENTENCES = [
  'Add a dark mode toggle to the settings page and make sure it persists. Thanks for the last fix, it works great. I am on Node 24. I think it broke last week after the router change. My boss wants to see this on Friday. Here is the error I got yesterday: TypeError: cannot read properties of undefined. Surprise me with the colours. Keep the exports the same.',
];

/** Ordinary requests of two or three sentences each. Each one's demands are real, so the list should keep them all. */
export const ORDINARY_REQUESTS = [
  'Rename the variable count to total in utils.ts. Update its tests too.',
  'Add a dark mode toggle to the settings page. The choice must persist after reload.',
  'Fix the crash when the cart is empty. Show a friendly message instead.',
  'Export the report as CSV. Keep the existing PDF export working.',
  'Add rate limiting to the login route. Limit each IP to 10 requests a minute.',
  'Write a README section on setup. Keep it under 40 lines.',
];

/** Sentences a code rule skips without asking: a question, a greeting or a thank-you, and code. */
export const NOT_DEMANDS = ['Is this still broken?', 'Thanks for the last fix.', 'Hi there, it is me again.', 'const total = { a: 1 };'];
