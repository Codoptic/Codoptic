import { describe, expect, it } from 'vitest';
import { applyEditBlocksToContent, applyGroupedEditBlocks, normalizeAgentPath, reescapeStringNewlines } from '@/lib/code-space/agent/editBlocks';
import { editFile } from '@/lib/code-space/runtime/tools/editTools';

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

describe('edit format audit fixes, second batch', () => {
  it('keeps the file typography on lines the edit leaves unchanged (CG-4)', () => {
    const result = applyEditBlocksToContent('a.ts', 'const s = \u201Chello\u201D;\nconst t = 1;\n', [
      { path: 'a.ts', search: 'const s = "hello";\nconst t = 1;', replace: 'const s = "hello";\nconst t = 2;', reason: 'x' } as never,
    ]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.previews[0]!.afterContent).toBe('const s = \u201Chello\u201D;\nconst t = 2;\n');
  });

  it('matches typographic quotes in a CRLF file and keeps its line endings (CG-6)', () => {
    const result = applyEditBlocksToContent('a.ts', 'const s = \u201Chi\u201D;\r\nconst t = 1;\r\n', [
      { path: 'a.ts', search: 'const s = "hi";\nconst t = 1;', replace: 'const s = "hi";\nconst t = 2;', reason: 'x' } as never,
    ]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.previews[0]!.afterContent).toBe('const s = \u201Chi\u201D;\r\nconst t = 2;\r\n');
  });

  it('converts spaces to tabs with the file width, not the replacement width (CG-7)', () => {
    const file = 'function f() {\n\tif (a) {\n\t\treturn 1;\n\t}\n}\nconst x = {\n    a: 1,\n};\n';
    const result = applyEditBlocksToContent('a.ts', file, [
      { path: 'a.ts', search: '\tif (a)  {\n\t\treturn 1;', replace: '        if (b) {\n            return 2;', reason: 'x' } as never,
    ]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.previews[0]!.afterContent).toContain('\t\tif (b) {\n\t\t\treturn 2;');
  });

  it('does not match a block at the wrong indentation depth (CG-8)', () => {
    const result = applyEditBlocksToContent('a.ts', 'function f() {\n    return 1;\n}\n', [
      { path: 'a.ts', search: '  return  1;', replace: '  return 2;', reason: 'x' } as never,
    ]);
    expect(result.ok).toBe(false);
  });

  it('leaves a less-indented template line as written when reindenting (CG-9)', () => {
    const result = applyEditBlocksToContent('a.ts', 'if (ok) {\n    run();\n}\n', [
      { path: 'a.ts', search: '  run();', replace: '  run();\nabc', reason: 'x' } as never,
    ]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.previews[0]!.afterContent).toContain('    run();\nabc\n');
  });

  it('keeps the LF style of a line in a mixed-ending file (CG-10)', () => {
    const result = applyEditBlocksToContent('a.txt', 'a\r\nb\nc\r\n', [{ path: 'a.txt', search: 'b', replace: 'x\ny', reason: 'x' } as never]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.previews[0]!.afterContent).toBe('a\r\nx\ny\nc\r\n');
  });

  it('does not let an apostrophe in a block comment open a string (CG-5)', () => {
    expect(reescapeStringNewlines("/* it's\nfine */ const t = 'x\ny';")).toBe("/* it's\nfine */ const t = 'x\\ny';");
  });

  it('does not let an apostrophe in a regex literal open a string (CG-5)', () => {
    expect(reescapeStringNewlines("const r = /'/; const t = 'a\nb';")).toBe("const r = /'/; const t = 'a\\nb';");
  });

  it('refuses a non-object edit instead of applying the rest (CG-12)', async () => {
    const result = await editFile(
      {} as never,
      { name: 'edit_file', input: { edits: [{ path: 'a.ts', search: 'x', replace: 'y', reason: 'r' }, 'oops'] } } as never,
      {} as never,
    );
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/edit_file edit #2 is not an object/);
    expect(result.content).toMatch(/Nothing was changed/);
  });
});
