import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changedLineCount, noChecksAsked, noteTestRuns, realTestPass, skipIndependentCheck, SMALL_CHANGE_LINES, testsPassedSince } from '../skipRule';
import { markOf } from '../round';
import { runAndEmitValidation } from '../../run/validationPhase';
import type { ValidationRunResult } from '../../validationRunner';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-skiprule-'));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const entry = (afterContent: string, beforeContent = '', extra: Record<string, unknown> = {}) => ({ beforeContent, afterContent, deleted: false, existedBefore: Boolean(beforeContent), ...extra });
const ledgerOf = (files: Record<string, ReturnType<typeof entry>>) => new Map(Object.entries(files)) as never;
const run = (partial: Partial<ValidationRunResult>): ValidationRunResult => ({ command: 'npm test', kind: 'test', status: 'passed', output: 'Tests  5 passed (5)', durationMs: 10, ...partial } as ValidationRunResult);

describe('the person said not to run anything', () => {
  it.each([
    "Don't run anything.",
    'Do not run any tests.',
    "Please don't execute any commands.",
    'Run nothing, just change the file.',
    'No need to run anything.',
    'Just change the code, no need to run the tests.',
    "Don't run the tests this time, I'll run them myself.",
    "Don't run any commands at all.",
    "Please don't run anything, I'm on a slow connection.",
    'Never run any code here.',
    "You don't need to run the tests.",
    'no tests please, just the edit',
    'pls dont run anything',
    'Skip all checks.',
    'Fix the typo, skip the tests.',
    'Stop running tests.',
    "Don't test it.",
    "Leave the tests, don't run them.",
    "Don't run the tests for now.",
    "Don't run the tests yet.",
  ])('counts "%s"', (text) => {
    expect(noChecksAsked([text])).toBe(true);
  });

  it.each([
    // The brief's list: features, docs and code that only mention running or skipping.
    'Add a --fast flag to skip tests in the build script.',
    'Show a warning to people who don\'t run the tests.',
    'The install hook should avoid running scripts.',
    'Make the worker stop running scripts after a timeout.',
    'Users can skip validation on drafts.',
    'Write a helper to run anything the user types.',
    'Add a button to run everything at once.',
    'The scheduler can run anything; add a limit.',
    'Make the CI skip tests for docs-only changes.',
    'Remove the option to skip tests.',
    'Explain what happens when you skip checks.',
    'Without running code, the sandbox should list its files.',
    'Refactor so we do not run every test twice.',
    'If the user says "do not run anything", respect it.',
    'Fix the bug where the deploy job skips the checks.',
    'Viewers must not run commands, only owners can.',
    // Ordinary sentences about tests, scripts and commands.
    'Add a test for the empty cart case.',
    'The test script should print a summary line.',
    'Please add a lint step before the build.',
    'Update the README with the new test command.',
    'Why do the tests fail on Windows?',
    'Create a script that prints the version.',
    'Make the build command faster.',
    'Commands in the palette should be sorted alphabetically.',
    'Users should not run out of disk space during the build.',
    'The e2e tests take too long, so split them.',
    'Stop the server when the tests finish.',
    'Checks should never block the login page.',
    "Don't commit the generated files.",
    'Do not delete the test fixtures.',
    'Never skip the migration step in production.',
    'Skip the flaky test in CI until it is fixed.',
    'Skip the tests in CI for docs-only changes.',
    "Don't worry about the failing tests, they are known.",
    'No tests exist for this module yet.',
    "Tests don't run on the free tier.",
    'Please keep the test names descriptive.',
    "Please don't change the test fixtures.",
    "Don't run the build, the CI does it.",
    "Don't run anything in production.",
    'Run nothing in production.',
    "Don't run away with this, keep the change small.",
    'Don\'t forget to run the tests.',
    'There are no tests in this repo, so add some.',
    'The tests are not running, fix it.',
    'Add the feature without tests.',
    'Without running anything, we would miss the bug.',
    'no tests, just the edit',
    '',
    'Skip the tests in CI for docs-only changes.',
    'Stop running tests twice in the pre-commit hook.',
  ])('does not count "%s"', (text) => {
    expect(noChecksAsked([text])).toBe(false);
  });

  it('is lifted by a later message that asks for the tests to run', () => {
    expect(noChecksAsked(["Don't run anything.", 'ok, run the tests now.'])).toBe(false);
    expect(noChecksAsked(["Don't run anything.", 'Run the tests now, please.'])).toBe(false);
    expect(noChecksAsked(["Don't run the build, but run the tests."])).toBe(false);
  });

  it('stays in force across later messages that do not mention running', () => {
    expect(noChecksAsked(["Don't run anything.", 'Fix the typo.'])).toBe(true);
    expect(noChecksAsked(["Don't run anything.", 'Thanks, looks good.'])).toBe(true);
  });

  // A real conversation of 1 January 2027: the second request asked for tests, and Codoptic skipped its checks because of the first.
  it('ends with the one edit it was said about, and with a later request for tests', () => {
    const edit = "In price.js, make discount round to whole cents. Don't run anything, just make the edit.";
    expect(noChecksAsked([edit])).toBe(true);
    expect(noChecksAsked([edit, 'Rename total to sum.'])).toBe(false);
    expect(noChecksAsked(["Don't run anything, just fix the typo."])).toBe(true);
    for (const later of ['Add total(prices), with tests.', 'Write a test for the empty list.', 'Add unit tests for total.', 'Fix it and make sure the tests still pass.', 'The tests must pass.'])
      expect(noChecksAsked(["Don't run the tests.", later]), later).toBe(false);
  });

  it('stays in force when a message asks for tests and says not to run them, or only mentions tests', () => {
    expect(noChecksAsked(["Add total with tests. Don't run anything."])).toBe(true);
    for (const later of ['Rename the tests folder.', "Don't add any tests.", 'Add it with no tests.', 'Change the colour of the header.'])
      expect(noChecksAsked(["Don't run the tests.", later]), later).toBe(true);
  });

  it('holds for "this time", "for now" or "yet" only for that message', () => {
    expect(noChecksAsked(["Don't run the tests this time."])).toBe(true);
    expect(noChecksAsked(["Don't run the tests this time.", 'Fix the typo.'])).toBe(false);
    expect(noChecksAsked(["Don't run anything.", "Don't run the tests this time.", 'Fix the typo.'])).toBe(true);
  });
});

describe('how much changed', () => {
  it('counts added and removed lines in code files only', () => {
    expect(changedLineCount(ledgerOf({ 'a.ts': entry('const a = 2;', 'const a = 1;'), 'README.md': entry('x'.repeat(500)) }))).toBe(2);
    expect(changedLineCount(ledgerOf({ 'a.ts': entry('a\nX\nc', 'a\nb\nc') }))).toBe(2);
  });
  it('counts a new file in full and a deleted one in full', () => {
    expect(changedLineCount(ledgerOf({ 'n.ts': entry('a\nb\nc') }))).toBe(3);
    expect(changedLineCount(ledgerOf({ 'd.ts': { beforeContent: 'a\nb', afterContent: '', deleted: true, existedBefore: true } }))).toBe(2);
  });
});

describe('tests that really passed', () => {
  it.each([
    ['Tests  5 passed (5)', true],
    ['Tests: 2 skipped, 5 passed, 7 total', true],
    ['=== 5 passed, 2 skipped in 0.3s ===', true],
    ['ℹ pass 5\nℹ skipped 2', true],
    ['test result: ok. 5 passed; 0 failed; 2 ignored', true],
    ['Tests  3 skipped (3)', false],
    ['=== 2 skipped in 0.1s ===', false],
    ['No test files found, exiting with code 1', false],
    ['Tests  5 passed (5)\nTests: 1 failed', false],
    ['some output with no summary at all', false],
  ])('%j is a real pass: %s', (output, real) => {
    expect(realTestPass(run({ output }))).toBe(real);
  });
  it('is never a pass when it did not pass', () => {
    expect(realTestPass(run({ status: 'failed' }))).toBe(false);
    expect(realTestPass(run({ status: 'skipped' }))).toBe(false);
  });
});

describe('skip the second check on a small tested change', () => {
  const holder = () => ({});
  const small = () => ledgerOf({ 'a.ts': entry('const a = 2;', 'const a = 1;') });

  it('skips when under the line limit and the tests passed after the last edit', () => {
    const ctx = { ledger: small() } as never as object;
    noteTestRuns(ctx, 'M1', [run({})]);
    expect(skipIndependentCheck({ ledger: small() } as never, ctx as never, 'M1')).toMatch(/2 changed lines, and the project's tests passed/);
  });

  it('is not skipped at or over the limit, nor when there is no ledger change to test', () => {
    const big = Array.from({ length: SMALL_CHANGE_LINES }, (_, i) => `line ${i}`).join('\n');
    const ctx = { ledger: ledgerOf({ 'a.ts': entry(big) }) } as never as object;
    noteTestRuns(ctx, 'M1', [run({})]);
    expect(skipIndependentCheck({ ledger: ledgerOf({ 'a.ts': entry(big) }) } as never, ctx as never, 'M1')).toBeNull();
  });

  it('is not skipped when the tests ran before the last edit', () => {
    const h = holder();
    noteTestRuns(h, 'M1', [run({})]);
    expect(testsPassedSince(h, 'M2')).toBe(false);
    expect(testsPassedSince(h, 'M1')).toBe(true);
  });

  it('is not skipped when only a typecheck or lint passed, or when a test failed or did not really run', () => {
    const h1 = holder();
    noteTestRuns(h1, 'M1', [run({ kind: 'typecheck', command: 'npm run typecheck' }), run({ kind: 'lint', command: 'npm run lint' })]);
    expect(testsPassedSince(h1, 'M1')).toBe(false);
    const h2 = holder();
    noteTestRuns(h2, 'M1', [run({}), run({ status: 'failed' })]);
    expect(testsPassedSince(h2, 'M1')).toBe(false);
    const h3 = holder();
    noteTestRuns(h3, 'M1', [run({ output: 'Tests  3 skipped (3)' })]);
    expect(testsPassedSince(h3, 'M1')).toBe(false);
  });

  // The tests that passed have to be the project's own. Fitted to the code, they pass whatever it does.
  it.each([
    ['an expectation was rewritten', { 'price.test.ts': entry('expect(total(2)).toBe(5 - 1);', 'expect(total(2)).toBe(5);') }],
    ['a test was switched off', { 'src/__tests__/price.ts': entry("it.skip('adds', () => {});\nit('b', () => {});", "it('adds', () => {});\nit('b', () => {});") }],
    ['a Python test was rewritten', { 'tests/test_price.py': entry('assert total(2) == 4', 'assert total(2) == 5') }],
    ['a test file was deleted', { 'price.test.ts': entry('', "it('adds', () => {});", { deleted: true }) }],
    ['a stored snapshot was replaced', { 'src/__snapshots__/price.snap': entry('total: 4', 'total: 5') }],
  ])('is not skipped when %s in the same run', (_what, tests) => {
    const ledger = ledgerOf({ 'price.ts': entry('const a = 2;', 'const a = 1;'), ...(tests as Record<string, ReturnType<typeof entry>>) });
    const h = holder();
    noteTestRuns(h, 'M1', [run({})]);
    expect(skipIndependentCheck({ ledger } as never, h, 'M1')).toBeNull();
  });

  it.each([
    ['a new test file', { 'price.test.ts': entry("it('adds', () => {});") }],
    ['a test added to an existing file', { 'price.test.ts': entry("it('a', () => {});\nit('b', () => {});\n", "it('a', () => {});\n") }],
  ])('is still skipped with %s, since every test that was there still holds', (_what, tests) => {
    const ledger = ledgerOf({ 'price.ts': entry('const a = 2;', 'const a = 1;'), ...(tests as Record<string, ReturnType<typeof entry>>) });
    const h = holder();
    noteTestRuns(h, 'M1', [run({})]);
    expect(skipIndependentCheck({ ledger } as never, h, 'M1')).toMatch(/the project's tests passed/);
  });

  it('is never skipped in a goal run, whose own ending uses the check', () => {
    const ctx = { ledger: small(), goalEvidence: {} } as never as object;
    noteTestRuns(ctx, 'M1', [run({})]);
    expect(skipIndependentCheck({ ledger: small(), goalEvidence: {} } as never, ctx as never, 'M1')).toBeNull();
  });
});

describe('through the validation run', () => {
  const cmd = { kind: 'test', command: 'npm', args: ['test'], cwd: '.', reason: 'test', timeoutMs: 1000 } as never;
  const emit = vi.fn();
  const emitRuntime = vi.fn(async () => undefined);
  const contextFor = (personSaid: string[]) => ({ runId: 'r', ledger: new Map([['a.ts', entry('const a = 2;', 'const a = 1;')]]), personSaid }) as never;
  const hostReturning = (results: ValidationRunResult[]) => ({ validation: { runValidationCommands: vi.fn(async () => results) } }) as never as { validation: { runValidationCommands: ReturnType<typeof vi.fn> } };

  it('runs no command when the person asked for no checks', async () => {
    const host = hostReturning([run({})]);
    expect(await runAndEmitValidation(host as never, root, 'r', [cmd], undefined, emit, emitRuntime, contextFor(["Don't run anything."]))).toEqual([]);
    expect(host.validation.runValidationCommands).not.toHaveBeenCalled();
  });

  it('records a passing test run on the change it ran on, so a small change is skipped after it', async () => {
    const ctx = contextFor(['Fix the typo in a.ts.']);
    await runAndEmitValidation(hostReturning([run({})]) as never, root, 'r', [cmd], undefined, emit, emitRuntime, ctx);
    expect(skipIndependentCheck(ctx, ctx, markOf(ctx))).toMatch(/2 changed lines, and the project's tests passed/);
  });

  it('does not skip when the only run was a typecheck', async () => {
    const ctx = contextFor(['Fix the typo in a.ts.']);
    await runAndEmitValidation(hostReturning([run({ kind: 'typecheck', command: 'npm run typecheck' })]) as never, root, 'r', [cmd], undefined, emit, emitRuntime, ctx);
    expect(skipIndependentCheck(ctx, ctx, markOf(ctx))).toBeNull();
  });
});
