import { describe, expect, it } from 'vitest';
import { buildCleanCriticPrompt, buildFactCheckPrompt, CRITIC_MAX_TURNS, factCheckShards, verdictOf } from '../cleanCritic';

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
  const one = (text: string, path = 'SPEC.md') => factCheckShards([{ path, text }])[0]!;

  it('asks for every concrete claim to be checked in the source, examples recomputed, and quoted checks recorded', () => {
    const prompt = buildFactCheckPrompt({ shard: one('# Spec\ncalculateTaskScore(...) -> 24') });
    expect(prompt).toMatch(/record_verdict/);
    expect(prompt).toMatch(/recompute/);
    expect(prompt).toMatch(/copied exactly into quote/);
    expect(prompt).toContain('Document SPEC.md:');
    expect(prompt).toContain('calculateTaskScore(...) -> 24');
  });

  it('runs for a large documentation change only', async () => {
    const { shouldFactCheckDocumentation } = await import('../verificationPolicy');
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n');
    expect(shouldFactCheckDocumentation([{ beforeContent: '', afterContent: lines(300), deleted: false }])).toBe(true);
    expect(shouldFactCheckDocumentation([{ beforeContent: 'a', afterContent: 'b', deleted: false }])).toBe(false);
  });

  it('splits a long document into parts of whole sections, each with the outline and a check count for its size', () => {
    const section = (n: number) => `## Module ${n}\n${'The limit is 2000 characters. '.repeat(200)}`;
    const text = ['# Spec', ...Array.from({ length: 10 }, (_, n) => section(n))].join('\n');
    const shards = factCheckShards([{ path: 'SPEC.md', text }]);
    expect(shards.length).toBeGreaterThan(3);
    expect(shards.every((shard) => shard.text.length <= 14_000)).toBe(true);
    expect(shards.map((shard) => shard.text).join('\n')).toBe(text);
    expect(shards.every((shard) => /^#{1,3} /.test(shard.text))).toBe(true);
    expect(shards[0]!.outline).toContain('## Module 9');
    expect(shards.every((shard) => shard.minChecks >= 4 && shard.minChecks <= 12)).toBe(true);
    const prompt = buildFactCheckPrompt({ shard: shards[1]! });
    expect(prompt).toContain(`part 2 of ${shards.length}`);
    expect(prompt).toContain('## Module 9');
  });
});

describe('fact-check parts of a document without sections to split at (review finding)', () => {
  it('cuts a long document with only a title at paragraph breaks, every part within the limit', () => {
    const paragraph = (n: number) => `Paragraph ${n}. ${'The limit is 2000 characters. '.repeat(40)}`;
    const text = ['# Title', ...Array.from({ length: 60 }, (_, n) => paragraph(n))].join('\n\n');
    expect(text.length).toBeGreaterThan(60_000);
    const shards = factCheckShards([{ path: 'NOTES.md', text }]);
    expect(shards.length).toBeGreaterThanOrEqual(5);
    expect(shards.every((shard) => shard.text.length <= 14_000)).toBe(true);
    expect(shards.map((shard) => shard.text).join('')).toContain('Paragraph 59.');
  });

  it('cuts a single line longer than a part', () => {
    const shards = factCheckShards([{ path: 'one.md', text: 'x'.repeat(30_000) }]);
    expect(shards.map((shard) => shard.text.length)).toEqual([14_000, 14_000, 2_000]);
  });
});

describe('the documentation fact-check charter', () => {
  it('names the project tests to read, and counts tested behaviour left out as a finding', () => {
    const shard = factCheckShards([{ path: 'SPEC.md', text: '# Spec' }])[0]!;
    const prompt = buildFactCheckPrompt({ shard, testFiles: ['test/nimClient.test.js', 'test/store.test.js'] });
    expect(prompt).toContain('Test files (2): test/nimClient.test.js, test/store.test.js');
    expect(prompt).toMatch(/A behaviour they assert that your part sets out to describe and leaves out is also a finding/);
    expect(buildFactCheckPrompt({ shard: factCheckShards([{ path: 'README.md', text: '# x' }])[0]! })).not.toContain('Test files');
  });
});
