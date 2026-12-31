import { describe, expect, it } from 'vitest';
import { HelperChecks, checkStatusOf, type HelperCheckLine } from '../helperChecks';
import { helperFooter } from '../helperFooter';

// The footer must say what a helper really ran, and must leave ordinary work alone (replay table).
describe('checkStatusOf', () => {
  it.each([
    ['node check.js', 'Tests 2 failed', true, 'failed'],
    ['node check.js', 'Tests 2 failed', false, 'failed'],
    ['node check.js', '# pass 3\n# fail 0', false, 'passed'],
    ['python3 scripts/check.py', '5 passed in 0.2s', false, 'passed'],
    ['./check.sh', 'All tests passed', false, 'passed'],
    ['node check.js', '0 tests ran', false, undefined],
    ['npm test 2>&1 | tail -5', 'Tests 2 failed', false, 'failed'],
    ['npm test', 'Tests 3 passed', false, 'passed'],
    ['npm run build', 'built ok', false, 'passed'],
    ['node --test', '# tests 0', false, 'no_tests'],
  ])('%s with output %j (errored %s) is %s', (command, output, errored, expected) => {
    expect(checkStatusOf(command, output, errored)).toBe(expected);
  });

  // Ordinary commands must not turn into checks, even when their output mentions passing.
  it.each([
    ['cat notes.txt', '5 passed last week'],
    ['ls -la', 'check.js'],
    ['node server.mjs', 'listening on 3000'],
    ['git status', 'nothing to commit'],
    ['node check.js', 'hello'],
  ])('%s is not a check', (command, output) => {
    expect(checkStatusOf(command, output, false)).toBeUndefined();
  });
});

describe('HelperChecks', () => {
  it('keeps the last result per command, so a fail then a pass counts as passed', () => {
    const checks = new HelperChecks();
    checks.noteResult('Tests 1 failed', true, 'a');
    checks.noteCommand('tool.failed', { command: 'npm test', toolCallId: 'a' });
    checks.noteResult('Tests 3 passed', false, 'b');
    checks.noteCommand('tool.completed', { command: 'npm test', toolCallId: 'b' });
    expect(checks.lines()).toEqual([{ command: 'npm test', status: 'passed' }]);
  });

  it('ignores a result that is not followed by a command event of its own', () => {
    const checks = new HelperChecks();
    checks.noteResult('Tests 1 failed', true);
    checks.noteCommand('tool.completed', {});
    checks.noteCommand('tool.completed', { command: 'npm test' });
    expect(checks.lines()).toEqual([]);
  });
});

describe('helperFooter', () => {
  const listed = 'src/a.ts';
  it('says none recorded only when no check ran', () => {
    const text = helperFooter({ changed: [], checks: [], state: 'done', listed: '' });
    expect(text).toContain('Checks: none recorded.');
    expect(text).not.toContain('Not verified');
  });

  it('names each check with its result, one per line', () => {
    const text = helperFooter({ changed: ['src/a.ts'], checks: [{ command: 'npm test', status: 'passed' }, { command: 'node check.js', status: 'failed' }], state: 'done', listed });
    expect(text.split('\n')).toEqual([
      'Changed files: src/a.ts.',
      'Check failed: node check.js.',
      'Check passed: npm test.',
      'Not verified: its last check failed.',
      'Not done: nothing it reported as left out.',
    ]);
  });

  it.each<[string, string[], HelperCheckLine[], string, boolean]>([
    ['a claim with changed files and a passing check', ['src/a.ts'], [{ command: 'npm test', status: 'passed' }], 'done', false],
    ['a read-only helper that ran no check and claims success', [], [], 'done', false],
    ['a read-only helper whose check passed', [], [{ command: 'npm test', status: 'passed' }], 'done', false],
    ['a helper that ran no tests but changed nothing', [], [{ command: 'npm test', status: 'no_tests' }], 'done', false],
    ['a helper that changed files and ran no check, claiming success', ['src/a.ts'], [], 'done', true],
    ['a helper that changed files and whose only check ran no tests', ['src/a.ts'], [{ command: 'node --test', status: 'no_tests' }], 'done', true],
    ['a helper whose last check failed, claiming success', [], [{ command: 'npm test', status: 'failed' }], 'done', true],
    ['a stopped helper whose check failed', ['src/a.ts'], [{ command: 'npm test', status: 'failed' }], 'stopped', false],
  ])('%s', (_label, changed, checks, state, flagged) => {
    const text = helperFooter({ changed, checks, state, listed: changed.join(', ') });
    expect(text.includes('Not verified:')).toBe(flagged);
  });
});

// Six cases the footer must get right.
describe('footer accuracy', () => {
  const ledgerWith = (files: Record<string, string>) =>
    new Map(Object.entries(files).map(([file, afterContent]) => [file, { beforeContent: '', afterContent, deleted: false, existedBefore: true }]));

  // 1. Pairing by the tool call's id, when results and command events interleave.
  it('pairs each result with its own command when the results finish in another order', () => {
    const checks = new HelperChecks(new Map());
    checks.noteResult('Tests 3 passed', false, 'call-a');
    checks.noteResult('Tests 1 failed', true, 'call-b');
    checks.noteCommand('tool.completed', { command: 'npm test', toolCallId: 'call-a' });
    checks.noteCommand('tool.failed', { command: 'node check.js', toolCallId: 'call-b' });
    expect(checks.lines()).toEqual([
      { command: 'npm test', status: 'passed' },
      { command: 'node check.js', status: 'failed' },
    ]);
  });

  // 2. A pass that an edit to code has overtaken.
  it('says which code changed after the last passing check, and ignores prose edits', () => {
    const ledger = ledgerWith({ 'src/a.ts': 'old' });
    const checks = new HelperChecks(ledger);
    checks.noteResult('Tests 3 passed', false, 'c1');
    checks.noteCommand('tool.completed', { command: 'npm test', toolCallId: 'c1' });
    ledger.set('src/a.ts', { beforeContent: 'old', afterContent: 'new', deleted: false, existedBefore: true });
    ledger.set('SPEC.md', { beforeContent: '', afterContent: 'prose', deleted: false, existedBefore: true });
    const text = helperFooter({ ...checks.report(), changed: ['src/a.ts', 'SPEC.md'], state: 'done', listed: 'src/a.ts, SPEC.md' });
    expect(text).toContain('Changed after its last check: src/a.ts.');
    expect(text).not.toContain('Changed after its last check: src/a.ts, SPEC.md');
  });

  // 3. The check that ran last decides, not any check that failed.
  it('does not flag a helper whose later full run passed after an earlier targeted run failed', () => {
    const checks = new HelperChecks(new Map());
    checks.noteResult('Tests 1 failed', true, 'c1');
    checks.noteCommand('tool.failed', { command: 'npm test -- a.test.ts', toolCallId: 'c1' });
    checks.noteResult('Tests 9 passed', false, 'c2');
    checks.noteCommand('tool.completed', { command: 'npm test', toolCallId: 'c2' });
    const text = helperFooter({ ...checks.report(), changed: ['src/a.ts'], state: 'done', listed: 'src/a.ts' });
    expect(text).toContain('Check failed: npm test -- a.test.ts.');
    expect(text).toContain('Check passed: npm test.');
    expect(text).not.toContain('Not verified');
  });

  it('flags a success claim whose most recent check failed, even after an earlier pass', () => {
    const checks = new HelperChecks(new Map());
    checks.noteResult('Tests 9 passed', false, 'c1');
    checks.noteCommand('tool.completed', { command: 'npm test', toolCallId: 'c1' });
    checks.noteResult('Tests 1 failed', true, 'c2');
    checks.noteCommand('tool.failed', { command: 'npm test -- a.test.ts', toolCallId: 'c2' });
    const text = helperFooter({ ...checks.report(), changed: ['src/a.ts'], state: 'done', listed: 'src/a.ts' });
    expect(text).toContain('Not verified: its last check failed.');
  });

  // 4. A command that never ran is not a failed check.
  it('reports a refused command as did not run, not as failed', () => {
    const checks = new HelperChecks(new Map());
    checks.noteResult('Command refused (blocked at every autonomy level): rm -rf', true, 'c1');
    checks.noteCommand('tool.failed', { command: 'npm test', toolCallId: 'c1' });
    const text = helperFooter({ ...checks.report(), changed: [], state: 'done', listed: '' });
    expect(text).toContain('Check did not run: npm test.');
    expect(text).not.toContain('Check failed');
  });

  // 5. A command moved to the background is not a pass.
  it('does not read a command still running in the background as passed', () => {
    const checks = new HelperChecks(new Map());
    checks.noteResult('npm test\nStill running after 120s, so it moved to background job job_3 and was not stopped. Its output so far:\n...', false, 'c1');
    checks.noteCommand('tool.completed', { command: 'npm test', toolCallId: 'c1' });
    const text = helperFooter({ ...checks.report(), changed: ['src/a.ts'], state: 'done', listed: 'src/a.ts' });
    expect(text).toContain('Check did not finish here: npm test.');
    expect(text).not.toContain('Check passed');
    expect(text).toContain('Not verified: it changed files and no check passed.');
  });

  // 6. Long commands and many checks stay short.
  it('cuts a long command to about 120 characters and shows at most eight checks, failed first', () => {
    const checks = new HelperChecks(new Map());
    const long = `node check.js ${'x'.repeat(300)}`;
    checks.noteResult('Tests 1 failed', true, 'l1');
    checks.noteCommand('tool.failed', { command: long, toolCallId: 'l1' });
    for (let i = 0; i < 9; i += 1) {
      checks.noteResult(`Tests ${i} passed`, false, `p${i}`);
      checks.noteCommand('tool.completed', { command: `npm test -- part${i}.test.ts`, toolCallId: `p${i}` });
    }
    const text = helperFooter({ ...checks.report(), changed: [], state: 'stopped', listed: '' });
    const lines = text.split('\n');
    const checkLines = lines.filter((line) => line.startsWith('Check '));
    expect(checkLines.length).toBe(8);
    expect(checkLines[0] ?? '').toMatch(/^Check failed: node check\.js x+…\.$/);
    expect((checkLines[0] ?? '').length).toBeLessThanOrEqual(140);
    expect(lines).toContain('and 2 more checks.');
  });
});
