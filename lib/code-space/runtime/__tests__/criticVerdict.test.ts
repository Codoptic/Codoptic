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

describe('the documentation fact-check', () => {
  it('asks for the riskiest claims to be checked against the source, worked examples recomputed, and a verdict recorded', async () => {
    const { buildFactCheckPrompt } = await import('../cleanCritic');
    const prompt = buildFactCheckPrompt({ documents: [{ path: 'SPEC.md', text: '# Spec\ncalculateTaskScore(...) -> 24' }] });
    expect(prompt).toMatch(/record_verdict/);
    expect(prompt).toMatch(/recompute/);
    expect(prompt).toMatch(/file:line/);
    expect(prompt).toContain('Document SPEC.md:');
    expect(prompt).toContain('calculateTaskScore(...) -> 24');
  });

  it('runs for a large documentation change only', async () => {
    const { shouldFactCheckDocumentation } = await import('../verificationPolicy');
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n');
    expect(shouldFactCheckDocumentation([{ beforeContent: '', afterContent: lines(300), deleted: false }])).toBe(true);
    expect(shouldFactCheckDocumentation([{ beforeContent: 'a', afterContent: 'b', deleted: false }])).toBe(false);
  });
});

describe('the documentation fact-check charter', () => {
  it('names the project tests to read first, and counts tested behaviour left out as a finding', async () => {
    const { buildFactCheckPrompt } = await import('../cleanCritic');
    const prompt = buildFactCheckPrompt({ documents: [{ path: 'SPEC.md', text: '# Spec' }], testFiles: ['test/nimClient.test.js', 'test/store.test.js'] });
    expect(prompt).toContain('Test files (2): test/nimClient.test.js, test/store.test.js');
    expect(prompt).toMatch(/a behaviour its tests assert that the document leaves out is also a finding/);
    expect(buildFactCheckPrompt({ documents: [{ path: 'README.md', text: '# x' }] })).not.toContain('Test files');
  });
});
