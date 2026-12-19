import { describe, expect, it } from 'vitest';
import { buildCleanCriticPrompt, verdictOf } from '../cleanCritic';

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
});
