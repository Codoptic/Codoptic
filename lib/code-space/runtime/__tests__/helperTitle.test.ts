import { describe, expect, it } from 'vitest';
import { buildCleanCriticPrompt, buildFactCheckPrompt } from '../cleanCritic';
import { helperTitle } from '../taskBoard';

const shard = (parts: number) => ({ path: 'docs/API.md', part: 1, parts, text: 'The limit is 5.', outline: ['Limits'], minChecks: 1 });

describe('the name of a helper row', () => {
  it('a reviewer is named by what it does, not by the first line of its brief', () => {
    expect(helperTitle(buildCleanCriticPrompt({ diff: '+a', acceptance: [], tests: [] }))).toBe('Review the change');
    expect(helperTitle(buildFactCheckPrompt({ shard: shard(1) }))).toBe('Check the facts in docs/API.md');
    expect(helperTitle(buildFactCheckPrompt({ shard: shard(3) }))).toBe('Check the facts in docs/API.md');
  });
  it('any other helper keeps the first line of its task', () => {
    expect(helperTitle('Write alpha\nwith tests')).toBe('Write alpha');
  });
});
