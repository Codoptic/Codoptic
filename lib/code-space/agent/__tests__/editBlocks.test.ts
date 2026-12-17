import { describe, expect, it } from 'vitest';
import { applyEditBlocksToContent, validateSyntaxLightweight } from '../editBlocks';

describe('validateSyntaxLightweight', () => {
  it('detects unexpected Python indentation before patch review', () => {
    const diagnostics = validateSyntaxLightweight(
      'api/chatbot.py',
      ['from typing import Any', '', '    def __init__(self, *args: Any, **kwargs: Any):', '        self.value = 1', ''].join('\n'),
    );

    expect(diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'SYNTAX_ERROR',
          line: 3,
        }),
      ]),
    );
  });

  it('allows valid nested Python blocks', () => {
    const diagnostics = validateSyntaxLightweight(
      'api/chatbot.py',
      [
        'from typing import Any',
        '',
        'class RAGMedicalChatbot:',
        '    def __init__(self, *args: Any, **kwargs: Any):',
        '        self.value = 1',
        '',
      ].join('\n'),
    );

    expect(diagnostics).toEqual([]);
  });

  it('accepts a block header that closes a multi-line bracket on the colon line', () => {
    const diagnostics = validateSyntaxLightweight(
      'backend/api/config.py',
      [
        'def setup_logging():',
        '    for name in [',
        '        "uvicorn.error", "uvicorn.access",',
        '        "fastapi", "starlette",',
        '        "pymongo", "gridfs",',
        '    ]:',
        '        logging.getLogger(name).setLevel(logging.WARNING)',
        '',
      ].join('\n'),
    );

    expect(diagnostics).toEqual([]);
  });

  it('accepts a multi-line if-condition wrapped in parentheses', () => {
    const diagnostics = validateSyntaxLightweight(
      'backend/api/config.py',
      [
        'def check(a, b):',
        '    if (a and',
        '            b):',
        '        return True',
        '    return False',
        '',
      ].join('\n'),
    );

    expect(diagnostics).toEqual([]);
  });

  it('accepts a backslash line continuation before an indented body', () => {
    const diagnostics = validateSyntaxLightweight(
      'backend/api/config.py',
      [
        'def compute():',
        '    total = 1 + \\',
        '        2',
        '    return total',
        '',
      ].join('\n'),
    );

    expect(diagnostics).toEqual([]);
  });
});

describe('edit matching cascade', () => {
  const apply = (before: string, search: string, replace: string) => applyEditBlocksToContent('a.ts', before, [{ path: 'a.ts', search, replace, reason: 'test' }]);

  it('splices the replacement literally ($$, $& and $\' survive)', () => {
    const result = apply('const a = 1;\n', 'const a = 1;', "const a = '$$ $& $\\'';");
    expect(result.ok && result.previews[0]?.afterContent).toBe("const a = '$$ $& $\\'';\n");
  });

  it('ignores trailing whitespace differences', () => {
    const result = apply('function f() {   \n  return 1;\n}\n', 'function f() {\n  return 1;\n}', 'function f() {\n  return 2;\n}');
    expect(result.ok && result.previews[0]?.afterContent).toBe('function f() {\n  return 2;\n}\n');
  });

  it('re-indents the replacement when only indentation differs', () => {
    const before = 'class A:\n    def f(self):\n        return 1\n';
    const result = apply(before, 'def f(self):\n    return 1', 'def f(self):\n    x = 2\n    return x');
    expect(result.ok && result.previews[0]?.afterContent).toBe('class A:\n    def f(self):\n        x = 2\n        return x\n');
  });

  it('refuses an ambiguous loose match instead of editing the first one', () => {
    const before = '  a();\n  b();\n    a();\n    b();\n';
    const result = apply(before, 'a();\nb();', 'c();');
    expect(result.ok).toBe(false);
    expect(!result.ok && result.diagnostics[0]?.code).toBe('SEARCH_NOT_FOUND');
    expect(apply('  a();\n  b();\n', 'a();\nb();', 'c();').ok).toBe(true);
  });

  it('keeps CRLF line endings', () => {
    const result = apply('a\r\nb\r\nc\r\n', 'b\nc', 'B\nC');
    expect(result.ok && result.previews[0]?.afterContent).toBe('a\r\nB\r\nC\r\n');
  });
});

describe('empty SEARCH on existing files', () => {
  it('fills an existing empty file, and explains how to replace a non-empty one', async () => {
    const { applyEditBlocksToContent } = await import('../editBlocks');
    const filled = applyEditBlocksToContent('a.test.mjs', '', [{ path: 'a.test.mjs', search: '', replace: 'x\n', reason: 'r' }], { fileExists: true });
    expect(filled.ok).toBe(true);
    expect(filled.ok && filled.previews[0]?.afterContent).toBe('x\n');
    const refused = applyEditBlocksToContent('a.test.mjs', 'one\ntwo\n', [{ path: 'a.test.mjs', search: '', replace: 'x\n', reason: 'r' }], { fileExists: true });
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.diagnostics[0]?.code).toBe('EMPTY_SEARCH');
    expect(!refused.ok && refused.diagnostics[0]?.message).toMatch(/already exists \(3 lines\).*SEARCH set to the exact text/);
  });
});
