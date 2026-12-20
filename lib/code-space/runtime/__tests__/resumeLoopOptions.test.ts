import { describe, expect, it } from 'vitest';
import { resumeLoopOptions } from '../run/validationPhase';
import { createRunSpendMeter } from '../spendMeter';
import { ToolBudget } from '../toolBudget';

// QA pass 2, search F2: the validate-and-repair run after an approval ran its model calls with no spend meter and no mission
// record, so its tokens and dollars were never counted against the run's or the mission's limits.

const session = { id: 'local' as const, model: 'm', endpoint: 'http://x', apiKey: 'k' };
const budget = new ToolBudget(50, 10);
const signal = new AbortController().signal;

describe('the loop options of a resumed validation run', () => {
  it('carry the run spend meter and the mission of the session, like a first run', () => {
    const spend = createRunSpendMeter('local');
    const options = resumeLoopOptions({ session, budget, signal, spend, root: '/proj', sessionId: 'sess-1' });
    expect(options.spend).toBe(spend);
    expect(options.mission).toMatchObject({ projectRoot: '/proj', missionId: 'sess-1' });
    // Same limit a first run uses: missionFor(request, root, budget.max).
    expect(options.mission?.limits?.turnsMax).toBe(budget.max);
  });

  it('carry no mission for a run with no session, but still the meter', () => {
    const spend = createRunSpendMeter('local');
    const options = resumeLoopOptions({ session, budget, signal, spend, root: '/proj', sessionId: undefined });
    expect(options.mission).toBeUndefined();
    expect(options.spend).toBe(spend);
  });

  it('refuse to build options with a mission and no meter, so spend cannot go uncounted', () => {
    expect(() => resumeLoopOptions({ session, budget, signal, spend: undefined, root: '/proj', sessionId: 'sess-1' })).toThrow(/spend/i);
  });
});
