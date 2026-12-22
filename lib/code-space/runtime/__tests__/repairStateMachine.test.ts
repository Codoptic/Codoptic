import { describe, expect, it } from 'vitest';
import { RepairStateMachine } from '../repairStateMachine';
import type { ValidationRunResult } from '../validationRunner';

function failed(output: string): ValidationRunResult {
  return {
    kind: 'typecheck',
    command: 'npm run typecheck',
    status: 'failed',
    output,
    durationMs: 10,
  };
}

describe('RepairStateMachine', () => {
  it('escalates repeated identical validation failures', () => {
    const machine = new RepairStateMachine(2);
    expect(machine.observe(failed('src/app.ts:12 TS2322: Type string is not assignable')).blocker).toBeUndefined();
    const second = machine.observe(failed('src/app.ts:13 TS2322: Type string is not assignable'));
    expect(second.repeated).toBe(true);
    expect(second.blocker).toMatch(/Repeated typecheck failure/);
  });

  it('tells failures with different values apart, and ignores positions and timings', () => {
    const machine = new RepairStateMachine(2);
    const test = (output: string): ValidationRunResult => ({ kind: 'test', command: 'node --test', status: 'failed', output, durationMs: 1 });
    expect(machine.observe(test('not ok 1 - counts (0.3ms)\n  actual: 3\n  expected: 2\n  at test/a.test.js:12:5')).repeated).toBe(false);
    expect(machine.observe(test('not ok 1 - counts (0.4ms)\n  actual: 1\n  expected: 2\n  at test/a.test.js:12:5')).repeated).toBe(false);
    expect(machine.observe(test('not ok 1 - counts (2.1ms)\n  actual: 1\n  expected: 2\n  at test/a.test.js:14:5')).repeated).toBe(true);
  });
});
