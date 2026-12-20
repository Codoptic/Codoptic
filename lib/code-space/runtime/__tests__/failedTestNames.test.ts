import { describe, expect, it } from 'vitest';
import { failedTestNames } from '../checkCommands';
import { buildCodeCompletionResponse } from '@/lib/code-space/agent/runResponses';

// Live probe P40 (rerun 1): three answers said "2 of 3 tests pass" and named only the passing tests, so the person had to open the run to
// learn which test still fails. The end-of-run line now names the failing tests from the failed command's own output.

describe('failedTestNames', () => {
  it.each([
    ['node --test', '✔ no discount keeps the price (0.2ms)\n✔ 10 percent off 200 (0.04ms)\n✖ loyalty tier pricing (0.29ms)\nℹ tests 3\nℹ fail 1\n✖ failing tests:\n\ntest at test/d.test.mjs:5:1\n✖ loyalty tier pricing (0.29ms)\n  AssertionError', ['loyalty tier pricing']],
    ['vitest', ' FAIL  src/a.test.ts > cart > adds tax\n FAIL  src/a.test.ts > cart > rounds\n Test Files  1 failed (1)', ['cart > adds tax', 'cart > rounds']],
    ['jest', '  ✕ adds tax (3 ms)\n  ✓ rounds (1 ms)\nTests: 1 failed, 1 passed, 2 total', ['adds tax']],
    ['pytest', 'FAILED tests/test_cart.py::test_adds_tax - assert 1 == 2\n=== 1 failed, 3 passed in 0.2s ===', ['tests/test_cart.py::test_adds_tax']],
    ['go', '--- FAIL: TestAddsTax (0.00s)\n--- FAIL: TestRounds (0.00s)\nFAIL', ['TestAddsTax', 'TestRounds']],
  ])('reads the names from %s output', (_name, output, expected) => {
    expect(failedTestNames(output)).toEqual(expected);
  });

  it('gives nothing for a passing run, caps the list at five, and shortens a long name', () => {
    expect(failedTestNames('ℹ tests 3\nℹ pass 3\nℹ fail 0\n')).toEqual([]);
    const many = Array.from({ length: 9 }, (_v, i) => `✖ case ${i} (0.1ms)`).join('\n');
    expect(failedTestNames(many)).toHaveLength(5);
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
