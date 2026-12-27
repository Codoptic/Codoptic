import { describe, expect, it } from 'vitest';
import { ProjectPaths } from '../run/projectPaths';

const ROOT = '/Users/me/state/worktrees/session 1';

describe('ProjectPaths', () => {
  it('names a file by its place in the project', () => {
    const paths = new ProjectPaths(ROOT);
    expect(paths.whole(`See [slug](file:///Users/me/state/worktrees/session%201/src/slug.ts) and ${ROOT}/b.ts`)).toBe('See [slug](src/slug.ts) and b.ts');
    expect(paths.whole('/Users/me/other/c.ts')).toBe('/Users/me/other/c.ts');
  });

  it('gives the same words however the stream cuts them', () => {
    const text = `Open file://${ROOT}/a.ts, then /Users/me and ${ROOT}/deep/b.ts:4. A / or fi at the end: fi`;
    for (let size = 1; size < 40; size += 1) {
      const paths = new ProjectPaths(ROOT);
      let out = '';
      for (let at = 0; at < text.length; at += size) out += paths.push(text.slice(at, at + size));
      expect(out + paths.rest()).toBe('Open a.ts, then /Users/me and deep/b.ts:4. A / or fi at the end: fi');
    }
  });
});
