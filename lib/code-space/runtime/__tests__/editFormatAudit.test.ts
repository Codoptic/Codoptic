import { describe, expect, it } from 'vitest';
import { applyEditBlocksToContent, applyGroupedEditBlocks, normalizeAgentPath } from '@/lib/code-space/agent/editBlocks';

describe('edit format audit fixes', () => {
  it('keys a path with a trailing slash to the same file (CG-1)', () => {
    expect(normalizeAgentPath('src/a.ts/')).toBe('src/a.ts');
    const result = applyGroupedEditBlocks(
      { 'src/a.ts': 'const a = 1;\n' },
      [{ path: 'src/a.ts/', search: 'const a = 1;', replace: 'const a = 2;' } as never],
    );
    expect(JSON.stringify(result)).toContain('const a = 2;');
  });

  it('refuses a SEARCH whose matches overlap, since the splice would pick one arbitrarily (CG-3)', () => {
    const result = applyEditBlocksToContent('notes.txt', 'a\n\n\nb\n', [{ search: '\n\n', replace: '\n' } as never]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(JSON.stringify(result.diagnostics)).toMatch(/SEARCH_NOT_UNIQUE/);
  });

  it('refuses replaceAll on a bare identifier that also matches inside longer names (CG-2)', () => {
    const result = applyEditBlocksToContent(
      'src/x.ts',
      'let count = 0;\nlet counter = 1;\n',
      [{ search: 'count', replace: 'total', replaceAll: true } as never],
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(JSON.stringify(result.diagnostics)).toMatch(/longer names/);
  });

  it('still replaces every whole-word occurrence with replaceAll', () => {
    const result = applyEditBlocksToContent(
      'src/x.ts',
      'let count = 0;\ncount++;\n',
      [{ search: 'count', replace: 'total', replaceAll: true } as never],
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.previews[0]?.afterContent).toBe('let total = 0;\ntotal++;\n');
  });
});
