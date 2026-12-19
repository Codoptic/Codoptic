import { describe, expect, it } from 'vitest';
import { Supervisor } from '../supervisor';

const base = { ledgerSize: 2, coherence: [], validationRuns: [], unresolvedEditFailures: '' };

describe('supervisor loop outcome (audit GM-1)', () => {
  it('is never verified when the loop stopped without a successful completion', () => {
    const verdict = new Supervisor().reconcile({ ...base, loopOutcome: { success: false, stopReason: 'turns_exhausted' } });
    expect(verdict.status).toBe('needs_review');
    expect(verdict.blockers.join(' ')).toMatch(/did not finish/);
  });

  it('is verified when the loop completed successfully and every other gate passes', () => {
    const verdict = new Supervisor().reconcile({ ...base, loopOutcome: { success: true, stopReason: 'completed' } });
    expect(verdict.status).toBe('verified');
  });
});
