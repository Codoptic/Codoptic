import { describe, expect, it } from 'vitest';
import { failedTestList, failedTestNames } from '../checkCommands';
import { buildCodeCompletionResponse } from '@/lib/code-space/agent/runResponses';

// Live probe P40 (rerun 1): three answers said "2 of 3 tests pass" and named only the passing tests, so the person had to open the run to
// learn which test still fails. The end-of-run line now names the failing tests from the failed command's own output.

describe('failedTestNames', () => {
  it.each([
    ['node --test', '✔ no discount keeps the price (0.2ms)\n✔ 10 percent off 200 (0.04ms)\n✖ loyalty tier pricing (0.29ms)\nℹ tests 3\nℹ fail 1\n✖ failing tests:\n\ntest at test/d.test.mjs:5:1\n✖ loyalty tier pricing (0.29ms)\n  AssertionError', ['loyalty tier pricing']],
    ['node --test on Node 22', 'TAP version 13\n# Subtest: cart\n    not ok 1 - loyalty tier pricing\n    not ok 2 - later # TODO\nnot ok 1 - cart\n# tests 2\n# fail 1\n', ['loyalty tier pricing', 'cart']],
    ['vitest', ' FAIL  src/a.test.ts > cart > adds tax\n FAIL  src/a.test.ts > cart > rounds\n Test Files  1 failed (1)', ['cart > adds tax', 'cart > rounds']],
    ['jest', '  ✕ adds tax (3 ms)\n  ✓ rounds (1 ms)\nTests: 1 failed, 1 passed, 2 total', ['adds tax']],
    ['pytest', 'FAILED tests/test_cart.py::test_adds_tax - assert 1 == 2\n=== 1 failed, 3 passed in 0.2s ===', ['tests/test_cart.py::test_adds_tax']],
    ['go', '--- FAIL: TestAddsTax (0.00s)\n--- FAIL: TestRounds (0.00s)\nFAIL', ['TestAddsTax', 'TestRounds']],
    ['cargo', 'running 2 tests\ntest cart::adds_tax ... FAILED\ntest cart::rounds ... ok\n\nfailures:\n    cart::adds_tax\n\ntest result: FAILED. 1 passed; 1 failed', ['cart::adds_tax']],
  ])('reads the names from %s output', (_name, output, expected) => {
    expect(failedTestNames(output)).toEqual(expected);
  });

  it('gives nothing for a passing run, keeps up to twenty names, and shortens a long name', () => {
    expect(failedTestNames('ℹ tests 3\nℹ pass 3\nℹ fail 0\n')).toEqual([]);
    const nine = Array.from({ length: 9 }, (_v, i) => `✖ case ${i} (0.1ms)`).join('\n');
    expect(failedTestNames(nine)).toHaveLength(9);
    const many = Array.from({ length: 25 }, (_v, i) => `✖ case ${i} (0.1ms)`).join('\n');
    expect(failedTestNames(many)).toHaveLength(20);
    expect(failedTestList(many)).toMatchObject({ total: 25 });
    expect(failedTestList(many).names[19]).toBe('case 19');
    const long = `✖ ${'x'.repeat(200)} (0.1ms)`;
    expect(failedTestNames(long)[0]!.length).toBeLessThanOrEqual(80);
  });
});

describe('the end-of-run line for a failed validation', () => {
  const base = { projectName: 'demo', files: [{ path: 'src/discount.mjs', explanation: 'fix' }], summary: 'Fixed the percentage.' };

  it('names the failing tests after the command', () => {
    const text = buildCodeCompletionResponse({ ...base, validationRuns: [{ command: 'npm run test', status: 'failed', output: '✖ loyalty tier pricing (0.29ms)\nℹ fail 1\n' }] });
    expect(text).toContain('Validation still needs attention: `npm run test` (failing: loyalty tier pricing).');
  });

  it('is the old line when the output names no test, and does not repeat a name the summary already gives', () => {
    expect(buildCodeCompletionResponse({ ...base, validationRuns: [{ command: 'npm run lint', status: 'failed', output: 'error: unused variable' }] })).toContain('Validation still needs attention: `npm run lint`.');
    const named = buildCodeCompletionResponse({ ...base, summary: 'Fixed it; the "loyalty tier pricing" test still fails.', validationRuns: [{ command: 'npm run test', status: 'failed', output: '✖ loyalty tier pricing (0.29ms)\n' }] });
    expect(named).toContain('Validation still needs attention: `npm run test`.');
    expect(named).not.toContain('(failing:');
  });
});

describe('failedTestList: the count and the names for each runner (F4)', () => {
  it('counts vitest failures across a 12-test run and keeps all twelve names', () => {
    const output = Array.from({ length: 12 }, (_v, i) => ` FAIL  src/cart.test.ts > cart > case ${i + 1}`).join('\n') + '\n Test Files  1 failed (1)\n      Tests  12 failed | 88 passed (100)';
    expect(failedTestList(output)).toEqual({ names: Array.from({ length: 12 }, (_v, i) => `cart > case ${i + 1}`), total: 12 });
  });
  it('counts jest, pytest and cargo failures beyond the twenty shown', () => {
    const jest = Array.from({ length: 22 }, (_v, i) => `  ✕ case ${i} (1 ms)`).join('\n');
    expect(failedTestList(jest)).toMatchObject({ total: 22 });
    expect(failedTestList(jest).names).toHaveLength(20);
    const pytest = Array.from({ length: 21 }, (_v, i) => `FAILED tests/t.py::test_${i} - assert 1 == 2`).join('\n');
    expect(failedTestList(pytest)).toMatchObject({ total: 21 });
    const cargo = Array.from({ length: 3 }, (_v, i) => `test m::t${i} ... FAILED`).join('\n');
    expect(failedTestList(cargo)).toEqual({ names: ['m::t0', 'm::t1', 'm::t2'], total: 3 });
  });
});

describe('failedNamesLine: the names the next turn is told about (F4)', () => {
  it('says how many more failed and where the full output is', async () => {
    const { failedNamesLine } = await import('../checkCommands');
    const names = Array.from({ length: 20 }, (_v, i) => `case ${i}`);
    expect(failedNamesLine({ names, total: 23, artifactId: 'art-9' })).toBe(`${names.join('; ')}; and 3 more, in artifact art-9`);
    expect(failedNamesLine({ names: ['a', 'b'], total: 2 })).toBe('a; b');
  });
});
