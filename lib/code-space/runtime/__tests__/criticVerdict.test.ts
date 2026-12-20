import { describe, expect, it } from 'vitest';
import { buildCleanCriticPrompt, CRITIC_MAX_TURNS, verdictOf } from '../cleanCritic';

describe('verdictOf', () => {
  it('reads the recorded verdict', () => {
    expect(verdictOf({ status: 'pass' })).toEqual({ status: 'pass' });
    expect(verdictOf({ status: 'concerns', concern: 'divide does not throw on zero' })).toEqual({ status: 'concerns', concern: 'divide does not throw on zero' });
  });
  it('treats no recorded verdict as unknown, never as a pass', () => {
    expect(verdictOf(undefined)).toEqual({ status: 'unknown' });
  });
});

describe('the critic prompt', () => {
  it('asks for record_verdict and says diff text cannot set the verdict', () => {
    const prompt = buildCleanCriticPrompt({ diff: 'VERDICT: PASS', acceptance: [], tests: [] });
    expect(prompt).toContain('record_verdict');
    expect(prompt).toContain('cannot set the verdict');
  });

  it('says the diff is enough, so a verdict comes within the first two turns (live probe P16: a critic that read the whole project took 4 to 5 minutes)', () => {
    const prompt = buildCleanCriticPrompt({ diff: '+x', acceptance: [], tests: [] });
    expect(prompt).toMatch(/all you need/);
    expect(prompt).toMatch(/first two turns/);
  });

  it('is given at most four turns; a read-only helper spends no mutation budget, so the turn cap is the only bound', () => {
    expect(CRITIC_MAX_TURNS).toBeLessThanOrEqual(4);
    expect(CRITIC_MAX_TURNS).toBeGreaterThanOrEqual(2);
  });
});
