import { describe, expect, it } from 'vitest';
import { filterDiagnosticsToFiles, parseLintOutput } from '../lintService';

describe('parsing lint and typecheck output', () => {
  it('reads the eslint unix format', () => {
    const out = 'src/a.ts:12:5: error Unexpected any [no-explicit-any]\nsrc/b.ts:3:1: warning Unused variable';
    expect(parseLintOutput(out)).toEqual([
      expect.objectContaining({ file: 'src/a.ts', line: 12, col: 5, severity: 'error' }),
      expect.objectContaining({ file: 'src/b.ts', line: 3, col: 1, severity: 'warning' }),
    ]);
  });

  it('reads tsc output, which puts the position in parentheses', () => {
    const out = "src/c.ts(7,10): error TS2322: Type 'string' is not assignable to type 'number'.\nsrc/d.ts(1,1): warning TS6133: 'x' is declared but never used.";
    const items = parseLintOutput(out);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ file: 'src/c.ts', line: 7, col: 10, severity: 'error', rule: 'TS2322' });
    expect(items[0]?.message).toContain("Type 'string'");
    expect(items[1]).toMatchObject({ severity: 'warning', rule: 'TS6133' });
  });

  it('reads the eslint stylish format, taking the file from the header line', () => {
    const out = ['/work/app/src/e.ts', '  4:9   error    Missing semicolon         semi', '  10:1  warning  Unexpected console  no-console', '', '/work/app/src/f.ts', '  2:3  error  Bad thing  some-rule'].join('\n');
    const items = parseLintOutput(out);
    expect(items.map((item) => [item.file, item.line, item.severity, item.rule])).toEqual([
      ['/work/app/src/e.ts', 4, 'error', 'semi'],
      ['/work/app/src/e.ts', 10, 'warning', 'no-console'],
      ['/work/app/src/f.ts', 2, 'error', 'some-rule'],
    ]);
  });

  it('does not read source code as lint output', () => {
    const code = ['export function f() {', '  const a: number = 1; // error: nothing', '  return `x:1:2: error nope`;', '}'].join('\n');
    // A line of source that happens to look like a diagnostic is the only thing that may match; ordinary code must not.
    expect(parseLintOutput('export const a = 1;\nfunction b() { return 2; }\n')).toEqual([]);
    expect(parseLintOutput(code).every((item) => item.file !== 'unknown')).toBe(true);
  });

  it('keeps only diagnostics for the files asked about, matching absolute and relative paths', () => {
    const items = parseLintOutput('src/a.ts:1:1: error x\nsrc/b.ts:1:1: error y\n/abs/proj/src/c.ts:1:1: error z');
    expect(filterDiagnosticsToFiles(items, ['src/a.ts'], '/abs/proj').map((i) => i.file)).toEqual(['src/a.ts']);
    expect(filterDiagnosticsToFiles(items, ['src/c.ts'], '/abs/proj').map((i) => i.file)).toEqual(['/abs/proj/src/c.ts']);
    expect(filterDiagnosticsToFiles(items, [], '/abs/proj')).toHaveLength(3);
  });
});
