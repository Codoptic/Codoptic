import { describe, expect, it } from 'vitest';
import { applyEditBlocksToContent, findSimilarSpan, validateSyntaxLightweight, reescapeStringNewlines } from '../editBlocks';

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

describe('edit matching recovery', () => {
  const file = ['export function total(items: number[]) {', "  const label = 'sum';", '  let sum = 0;', '  for (const n of items) sum += n;', '  return sum;', '}', ''].join('\n');

  it('matches through curly quotes and en dashes a model typed in place of ASCII', () => {
    const result = applyEditBlocksToContent('a.ts', file, [{ path: 'a.ts', search: '  const label = ‘sum’;', reason: 't', replace: "  const label = 'total';" }]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.previews[0]!.afterContent).toContain("const label = 'total';");
  });

  it('refuses a typographic match that is ambiguous', () => {
    const twice = `${file}${file}`;
    const result = applyEditBlocksToContent('a.ts', twice, [{ path: 'a.ts', search: '  const label = ‘sum’;', reason: 't', replace: 'x' }]);
    expect(result.ok).toBe(false);
  });

  it('answers a miss with the most similar lines, numbered, and not just the first line', () => {
    const result = applyEditBlocksToContent('a.ts', file, [
      { path: 'a.ts', search: '  let sum = 0;\n  for (const item of items) sum += item;\n  return sum;', reason: 't', replace: '  return 0;' },
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const message = result.diagnostics[0]!.message;
      expect(message).toMatch(/Did you mean these lines \(file lines 3-5/);
      expect(message).toContain('    4|   for (const n of items) sum += n;');
    }
  });

  it('says when the REPLACE text is already in the file', () => {
    const result = applyEditBlocksToContent('a.ts', file, [{ path: 'a.ts', search: '  let total = 0;', reason: 't', replace: '  let sum = 0;' }]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.diagnostics[0]!.message).toMatch(/already present in the file/);
  });

  it('lists the lines of every match when SEARCH is not unique', () => {
    const result = applyEditBlocksToContent('a.ts', `${file}${file}`, [{ path: 'a.ts', search: '  return sum;', reason: 't', replace: '  return 1;' }]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.diagnostics[0]!.message).toMatch(/matched 2 times \(at lines 5, 11\)/);
  });
});

describe('validateSyntaxLightweight on scripts (real parse)', () => {
  it('catches a dropped parenthesis in a file whose delimiters are otherwise balanced', () => {
    const diagnostics = validateSyntaxLightweight('src/a.ts', 'export function f(a: number {\n  return a;\n}\nexport const g = (1 + 2);\n');
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(diagnostics[0]).toMatchObject({ code: 'SYNTAX_ERROR', path: 'src/a.ts', line: 1 });
  });

  it('accepts valid TypeScript, JSX in tsx and js, and ESM modules', () => {
    expect(validateSyntaxLightweight('a.ts', 'export const x: Array<number> = [1, 2];\ntype T = { a: string };\n')).toEqual([]);
    expect(validateSyntaxLightweight('a.tsx', 'export const A = () => <div className="x">{1}</div>;\n')).toEqual([]);
    expect(validateSyntaxLightweight('a.js', 'const A = () => <b>hi</b>;\n')).toEqual([]);
    expect(validateSyntaxLightweight('a.mjs', "import x from './x.mjs';\nexport default x;\n")).toEqual([]);
  });

  it('does not blame an edit for errors the file already had', () => {
    const broken = 'const a = (1;\n';
    expect(validateSyntaxLightweight('a.ts', `${broken}const b = 2;\n`, broken)).toEqual([]);
    expect(validateSyntaxLightweight('a.ts', `${broken}const b = (2;\n`, broken)).not.toEqual([]);
  });

  it('ignores type and import problems, which are not syntax', () => {
    expect(validateSyntaxLightweight('a.ts', "import { nope } from './missing';\nconst n: number = 'x';\n")).toEqual([]);
  });
});

describe('escape-tolerant matching (bench: join of a newline sent as a real newline)', () => {
  const file = "export function formatText(summary) {\n  const lines = [`Total: ${summary.total}`];\n  return lines.join('\\n');\n}\n";

  it('re-escapes a newline that sits inside a string literal in SEARCH and REPLACE', () => {
    const result = applyEditBlocksToContent('src/summary.mjs', file, [
      {
        path: 'src/summary.mjs',
        search: "  return lines.join('\n');\n}",
        replace: "  return lines.join('\n') + '\n';\n}",
        reason: 'x',
      },
    ]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.previews[0]!.afterContent).toContain("return lines.join('\\n') + '\\n';\n}");
  });

  it('leaves comments, template literals and triple-quoted strings alone', () => {
    expect(reescapeStringNewlines("// don't\nx = 'a'")).toBe("// don't\nx = 'a'");
    expect(reescapeStringNewlines('const t = `a\nb`;')).toBe('const t = `a\nb`;');
    expect(reescapeStringNewlines('s = """a\nb"""\n# it\'s\ny = 1', 'a.py')).toBe('s = """a\nb"""\n# it\'s\ny = 1');
    expect(reescapeStringNewlines("x = 'a\\'b'\ny")).toBe("x = 'a\\'b'\ny");
  });
});

describe('control characters a model meant as escapes (re-bench round 2, writer-guard rebuild)', () => {
  const RAW = '\u0001';
  const after = (result: ReturnType<typeof applyEditBlocksToContent>) => (result.ok ? result.previews[0]?.afterContent : undefined);

  it('writes the escape text, not the raw character, into a JS file it creates', () => {
    const result = applyEditBlocksToContent('services/guard.js', '', [{ path: 'services/guard.js', reason: 'r', search: '', replace: `const p = r.replace(/(\\d)\\.(\\d)/g, '$1${RAW}$2');\n` }], { fileExists: false });
    expect(result.ok).toBe(true);
    expect(after(result)).toBe("const p = r.replace(/(\\d)\\.(\\d)/g, '$1\\u0001$2');\n");
  });

  it('leaves raw control characters alone outside the languages where the escape means the same thing', () => {
    const result = applyEditBlocksToContent('notes.txt', '', [{ path: 'notes.txt', reason: 'r', search: '', replace: `a${RAW}b` }], { fileExists: false });
    expect(after(result)).toBe(`a${RAW}b`);
  });

  it('matches a SEARCH that spells the character as \\u0001 against a file holding it raw', () => {
    const before = `const p = r.replace(/x/g, '$1${RAW}$2');\nconst q = s.replace(/${RAW}/g, '.');\n`;
    const result = applyEditBlocksToContent('a.js', before, [
      { path: 'a.js', reason: 'r', search: "const q = s.replace(/\\u0001/g, '.');", replace: "const q = s.replace(/\\u0001/g, ',');" },
    ]);
    expect(result.ok).toBe(true);
    expect(after(result)).toBe(`const p = r.replace(/x/g, '$1${RAW}$2');\nconst q = s.replace(/\\u0001/g, ',');\n`);
  });

  it('writes a raw backspace as \\b, so a regex keeps its word boundary', () => {
    const replace = 'const ABBREVIATIONS = /\b(?:Mr|Dr)\\./g;\n';
    expect(replace.charCodeAt(replace.indexOf('(') - 1)).toBe(8);
    const result = applyEditBlocksToContent('services/score.js', '', [{ path: 'services/score.js', reason: 'r', search: '', replace }], { fileExists: false });
    const written = after(result)!;
    expect(written).toBe('const ABBREVIATIONS = /\\b(?:Mr|Dr)\\./g;\n');
    // eslint-disable-next-line no-eval
    const re = new Function(`${written.replace('const ', 'return (() => { const ')}; return ABBREVIATIONS; })()`)() as RegExp;
    expect('Dr. Lee'.replace(re, 'X')).toBe('X Lee');
  });

  it('matches a SEARCH spelled with \\b against a file holding a raw backspace', () => {
    const before = 'const A = /\b(?:Mr|Dr)\\./g;\n';
    const result = applyEditBlocksToContent('a.js', before, [{ path: 'a.js', reason: 'r', search: 'const A = /\\b(?:Mr|Dr)\\./g;', replace: 'const A = /\\b(?:Mr|Mrs|Dr)\\./g;' }]);
    expect(after(result)).toBe('const A = /\\b(?:Mr|Mrs|Dr)\\./g;\n');
  });

  it('does not touch tabs, newlines or a form feed', () => {
    const text = 'a\tb\r\nc\fd';
    expect(after(applyEditBlocksToContent('a.py', '', [{ path: 'a.py', reason: 'r', search: '', replace: text }], { fileExists: false }))).toBe(text);
  });
});

describe('the near-miss hint', () => {
  it('shows the matched lines whole, so copying them can match, and shortens only the context', () => {
    const longRule = `  test: (reply) => /${'(?:section|writing)'.repeat(20)}/i.test(reply),`;
    const longContext = `// ${'x'.repeat(300)}`;
    const file = [longContext, 'const TRAPS = [', '  {', longRule, '  },', '];', longContext].join('\n');
    const span = findSimilarSpan(file, ['const TRAPS = [', '  {', '  test: (reply) => /(?:section)/i.test(reply),', '  },'].join('\n'));
    expect(span).not.toBeNull();
    expect(span!.excerpt).toContain(longRule);
    expect(span!.excerpt).toContain('…');
  });
});
