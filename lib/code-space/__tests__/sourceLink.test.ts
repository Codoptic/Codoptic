import { describe, expect, it } from 'vitest';
import { codeSpaceSourceHref, readCodeSpaceSourceTarget } from '@/lib/code-space/sourceLink';

describe('codeSpaceSourceHref and readCodeSpaceSourceTarget', () => {
  it('round-trips a root, file and line with spaces and unicode', () => {
    const target = { root: '/Users/me/projects/ünï app', file: 'src/ünï dir/my file.ts', line: 42 };
    const href = codeSpaceSourceHref(target);
    expect(href.startsWith('/code?')).toBe(true);
    expect(readCodeSpaceSourceTarget(href.slice('/code'.length))).toEqual(target);
  });

  it('omits the line when there is none, and reads it back as null', () => {
    const href = codeSpaceSourceHref({ root: '/r', file: 'a.ts', line: null });
    expect(href).not.toContain('line=');
    expect(readCodeSpaceSourceTarget(href.slice('/code'.length))).toEqual({ root: '/r', file: 'a.ts', line: null });
  });

  it('refuses a link without a root, opens the project for one without a file, and a line that is not a positive whole number', () => {
    expect(readCodeSpaceSourceTarget('?file=a.ts')).toBeNull();
    expect(readCodeSpaceSourceTarget('?root=%2Fr')).toEqual({ root: '/r', file: '', line: null });
    expect(readCodeSpaceSourceTarget('?root=%2Fr&file=a.ts&line=-3')?.line).toBeNull();
    expect(readCodeSpaceSourceTarget('?root=%2Fr&file=a.ts&line=abc')?.line).toBeNull();
  });
});
