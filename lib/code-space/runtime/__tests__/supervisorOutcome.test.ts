import { describe, expect, it } from 'vitest';
import { Supervisor } from '../supervisor';

const realTest = { kind: 'test', command: 'npm test', status: 'passed', output: '', durationMs: 1 } as never;
const base = { ledgerSize: 2, coherence: [], validationRuns: [realTest], unresolvedEditFailures: '' };

describe('supervisor loop outcome (audit GM-1)', () => {
  it('is never verified when the loop stopped without a successful completion', () => {
    const verdict = new Supervisor().reconcile({ ...base, loopOutcome: { success: false, stopReason: 'turns_exhausted' } });
    expect(verdict.status).toBe('needs_review');
    expect(verdict.blockers.join(' ')).toMatch(/stopped before it finished/);
  });

  it('is verified when the loop completed successfully and every other gate passes', () => {
    const verdict = new Supervisor().reconcile({ ...base, loopOutcome: { success: true, stopReason: 'completed' } });
    expect(verdict.status).toBe('verified');
  });
});

describe('verdict needs a real check (audit GM-2)', () => {
  const verdictFor = (validationRuns: unknown[]) =>
    new Supervisor().reconcile({ ...base, validationRuns: validationRuns as never });

  it('is verified when a real check passed', () => {
    const verdict = verdictFor([realTest]);
    expect(verdict.status).toBe('verified');
    expect(verdict.checked).toEqual(['npm test']);
  });

  it('is needs_review with the reason when no test or build was detected', () => {
    const verdict = verdictFor([{ kind: 'typecheck', command: 'manual review', status: 'skipped', output: '', durationMs: 0 }]);
    expect(verdict.status).toBe('needs_review');
    expect(verdict.blockers.join(' ')).toMatch(/No test or build command was detected/);
  });

  it('is needs_review, saying so, when only a syntax check passed', () => {
    const verdict = verdictFor([{ kind: 'syntax', command: 'syntax check (changed files)', status: 'passed', output: '', durationMs: 1 }]);
    expect(verdict.status).toBe('needs_review');
    expect(verdict.blockers.join(' ')).toMatch(/Only a syntax check ran/);
    expect(verdict.checked).toEqual(['syntax check (changed files)']);
  });

  it('is needs_review when a detected check failed, even if a syntax check passed', () => {
    const verdict = verdictFor([
      { kind: 'syntax', command: 'python3 -m compileall .', status: 'passed', output: '', durationMs: 1 },
      { kind: 'test', command: 'python3 -m pytest', status: 'failed', output: '', durationMs: 1 },
    ]);
    expect(verdict.status).toBe('needs_review');
  });
});
