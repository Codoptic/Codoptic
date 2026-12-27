import { describe, expect, it } from 'vitest';
import { buildCleanCriticPrompt, checkResults, buildFactCheckPrompt, factCheckShards, verdictOf, criticShards } from '../cleanCritic';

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

  it('says the diff is enough, so a verdict comes early (live probe P16: a critic that read the whole project took 4 to 5 minutes)', () => {
    const prompt = buildCleanCriticPrompt({ diff: '+x', acceptance: [], tests: [] });
    expect(prompt).toMatch(/all you need/);
    expect(prompt).toMatch(/as soon as you know/);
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

describe('the clean critic over a large change (re-bench sys8)', () => {
  const diffOf = (path: string, lines: number) => `--- a/${path}\n+++ b/${path}\n@@ -0,0 +1,${lines} @@\n${Array.from({ length: lines }, (_, i) => `+line ${i} of ${path}`).join('\n')}`;

  it('reviews every file, in parts of whole files, and lists a lockfile without reviewing it', async () => {
    const { criticShards } = await import('../cleanCritic');
    const files = [
      { path: 'client/package-lock.json', deleted: false, unifiedDiff: diffOf('client/package-lock.json', 2000) },
      ...Array.from({ length: 10 }, (_, i) => ({ path: `services/s${i}.js`, deleted: false, unifiedDiff: diffOf(`services/s${i}.js`, 300) })),
    ];
    const { manifest, shards } = criticShards(files);
    expect(manifest).toHaveLength(11);
    expect(manifest[0]).toBe('client/package-lock.json: +2000 -0 (generated; not reviewed)');
    expect(manifest[1]).toBe('services/s0.js: +300 -0');
    const reviewed = shards.flatMap((shard) => shard.files);
    expect(reviewed).toEqual(Array.from({ length: 10 }, (_, i) => `services/s${i}.js`));
    expect(shards.length).toBeGreaterThan(1);
    for (const shard of shards) expect(shard.diff.length).toBeLessThanOrEqual(24_000);
    expect(shards.every((shard) => shard.parts === shards.length)).toBe(true);
  });

  it('cuts one file larger than a part at its hunks, and makes as many parts as the change needs', async () => {
    const { criticShards } = await import('../cleanCritic');
    const big = { path: 'index.js', deleted: false, unifiedDiff: diffOf('index.js', 4000) };
    const one = criticShards([big]);
    expect(one.shards.length).toBeGreaterThan(1);
    expect(one.shards.every((shard) => shard.files[0] === 'index.js')).toBe(true);
    const huge = criticShards(Array.from({ length: 40 }, (_, i) => ({ path: `f${i}.js`, deleted: false, unifiedDiff: diffOf(`f${i}.js`, 1500) })));
    expect(huge.shards.length).toBeGreaterThan(12);
    expect(new Set(huge.shards.flatMap((shard) => shard.files)).size).toBe(40);
  });

  it('gives a part critic the request, the whole file list and which part it reviews', () => {
    const prompt = buildCleanCriticPrompt({ diff: '+x', acceptance: ['rebuild the backend'], tests: ['npm test'], request: 'Rebuild index.js and services/ from SPEC.md.', manifest: ['index.js: +1 -0', 'services/a.js: +1 -0'], part: 2, parts: 3 });
    expect(prompt).toMatch(/Request:\nRebuild index\.js and services\/ from SPEC\.md\./);
    expect(prompt).toMatch(/This is part 2 of 3 of the change/);
    expect(prompt).toMatch(/Files changed:\n- index\.js: \+1 -0\n- services\/a\.js: \+1 -0/);
    expect(prompt).toMatch(/Diff, part 2 of 3:\n\+x/);
  });
});

describe('criticShards with build output', () => {
  it('lists a minified bundle without spending a reviewer on it', () => {
    const { manifest, shards } = criticShards([
      { path: 'client/dist/app-x1.js', deleted: false, unifiedDiff: `+++ b/client/dist/app-x1.js\n+${'a=1;'.repeat(5_000)}` },
      { path: 'src/a.ts', deleted: false, unifiedDiff: '+++ b/src/a.ts\n+export const a = 1;' },
    ]);
    expect(manifest[0]).toContain('(generated; not reviewed)');
    expect(shards.flatMap((shard) => shard.files)).toEqual(['src/a.ts']);
  });

  it('gives the reviewer what each check did, not only its name', () => {
    const lines = checkResults([
      { command: 'npm test', status: 'passed', output: 'all fine' },
      { command: 'npm run build', status: 'failed', output: `${'x'.repeat(5_000)}TypeError: a is not a function`, preExisting: true },
    ]);
    expect(lines[0]).toBe('npm test: passed');
    expect(lines[1]).toContain('fails the same way without this change');
    expect(lines[1]).toContain('TypeError: a is not a function');
    expect(lines[1]!.length).toBeLessThan(1_400);
  });
});
