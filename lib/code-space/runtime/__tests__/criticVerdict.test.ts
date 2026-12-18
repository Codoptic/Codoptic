import { describe, expect, it } from 'vitest';
import { buildCleanCriticPrompt, parseCriticVerdict } from '../cleanCritic';

describe('parseCriticVerdict', () => {
  it('reads PASS and CONCERNS from the last verdict line', () => {
    expect(parseCriticVerdict('Looks fine.\nVERDICT: PASS')).toEqual({ status: 'pass' });
    expect(parseCriticVerdict('Bug in divide.\nVERDICT: CONCERNS - divide does not throw on zero')).toEqual({ status: 'concerns', concern: 'divide does not throw on zero' });
    expect(parseCriticVerdict('**VERDICT: CONCERNS** – off by one in loop\n')).toEqual({ status: 'concerns', concern: 'off by one in loop' });
  });
  it('treats a missing, empty or malformed verdict as unknown, never as a pass', () => {
    expect(parseCriticVerdict(undefined)).toEqual({ status: 'unknown' });
    expect(parseCriticVerdict('Everything looks good to me.')).toEqual({ status: 'unknown' });
    expect(parseCriticVerdict('VERDICT: MAYBE')).toEqual({ status: 'unknown' });
  });
  it('uses the final verdict when the text quotes an earlier one', () => {
    expect(parseCriticVerdict('VERDICT: PASS\nOn reflection:\nVERDICT: CONCERNS - missing test')).toEqual({ status: 'concerns', concern: 'missing test' });
  });
  it('asks for the verdict line in the prompt', () => {
    expect(buildCleanCriticPrompt({ diff: 'd', acceptance: [], tests: [] })).toContain('VERDICT: PASS');
  });
});
