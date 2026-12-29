import { describe, expect, it } from 'vitest';
import { ranNoTests } from '../checkCommands';

// Live probe P07 (rerun 1): the final answer said "Checked and passed: npm run test" for a run whose own output read "tests 0". A test
// command that found nothing to run checked nothing, so it does not count toward "verified".

describe('a test run that ran no tests', () => {
  it.each([
    ['node --test', '> fixture@1.0.0 test\n> node --test\n\nℹ tests 0\nℹ suites 0\nℹ pass 0\nℹ fail 0\n'],
    ['node --test on Node 22', 'TAP version 13\n1..0\n# tests 0\n# suites 0\n# pass 0\n# fail 0\n'],
    ['vitest', 'No test files found, exiting with code 1'],
    ['vitest', ' Test Files  no tests\n      Tests  no tests'],
    ['jest', 'No tests found, exiting with code 0'],
    ['pytest', '============ no tests ran in 0.01s ============'],
    ['pytest', 'collected 0 items\n\n============ no tests ran in 0.01s'],
    ['mocha', '\n  0 passing (1ms)\n'],
    ['python -m unittest', 'Ran 0 tests in 0.000s\n\nOK'],
    ['go test ./...', 'ok  \texample.com/x\t0.002s [no tests to run]'],
    ['go test ./...', '?   \texample.com/x\t[no test files]'],
    ['cargo test', 'running 0 tests\n\ntest result: ok. 0 passed; 0 failed; 0 ignored'],
  ])('is detected for %s', (_name, output) => {
    expect(ranNoTests(output)).toBe(true);
  });

  it('is not claimed for a run that ran tests, or for output that only mentions the word', () => {
    expect(ranNoTests('ℹ tests 12\nℹ pass 12\nℹ fail 0\n')).toBe(false);
    expect(ranNoTests(' Test Files  3 passed (3)\n      Tests  21 passed (21)')).toBe(false);
    expect(ranNoTests('collected 5 items\n5 passed in 0.2s')).toBe(false);
    expect(ranNoTests('  12 passing (30ms)\n  0 failing')).toBe(false);
    expect(ranNoTests('Ran 3 tests in 0.001s\n\nOK')).toBe(false);
    expect(ranNoTests('src/tests/zero.test.ts ✓ handles 0 tests in the list')).toBe(false);
    expect(ranNoTests('')).toBe(false);
  });
});

describe('a run narrowed to related tests', () => {
  it('checked nothing when no test imports the changed files', () => {
    expect(ranNoTests('No affected test files found, exiting with code 0')).toBe(true);
  });
});
