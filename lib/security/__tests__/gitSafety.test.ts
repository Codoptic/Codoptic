import { describe, expect, it } from 'vitest';
import { hardenGitArgs } from '../gitSafety';

describe('hardenGitArgs', () => {
  it('disables repo-config code execution and external diff for diff verbs behind -C', () => {
    const out = hardenGitArgs(['-C', '/repo', 'diff', '--', 'a.ts']);
    expect(out.slice(0, 2)).toEqual(['-c', 'core.fsmonitor=false']);
    expect(out).toContain('diff.external=');
    const diff = out.indexOf('diff');
    expect(out.slice(diff, diff + 3)).toEqual(['diff', '--no-ext-diff', '--no-textconv']);
    expect(out[out.indexOf('-C') + 1]).toBe('/repo');
  });

  it('leaves non-diff verbs alone apart from the overrides', () => {
    expect(hardenGitArgs(['status', '--porcelain']).slice(-2)).toEqual(['status', '--porcelain']);
  });
});
