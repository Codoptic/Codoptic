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
    'Without running tests, just edit it.',
    'Just change the code, no need to run the tests.',
    "Don't run the tests this time, I'll run them myself.",
    'Skip running the checks.',
    "Don't run any commands at all.",
    "Please don't run anything, I'm on a slow connection.",
    'Never run any code here.',
    'Stop running tests.',
    "You don't need to run the tests.",
    'Skip all checks.',
  ])('counts "%s"', (text) => {
    expect(noChecksAsked([text])).toBe(true);
  });

  it.each([
    "Don't run the build.",
    "Don't run away with this, keep the change small.",
    'Run nothing in production.',
    "Don't run anything in production.",
    'Run the tests.',
    'Please run the tests before you finish.',
    'Make sure the tests run.',
    "Don't forget to run the tests.",
    "Don't run the build, I'll run the tests myself.",
    'There are no tests in this repo, so add some.',
    'The tests are not running, fix it.',
    'Add the feature without tests.',
    '',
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
