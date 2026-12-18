import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatTypeIssues, newTypeErrors, resetTypeDiagnostics } from '../typeDiagnostics';

let root: string;
beforeEach(() => {
  resetTypeDiagnostics();
  root = mkdtempSync(path.join(os.tmpdir(), 'typediag-'));
  writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', noEmit: true, types: [] }, include: ['src'] }));
  mkdirSync(path.join(root, 'src'));
  writeFileSync(path.join(root, 'src/util.ts'), 'export function double(n: number): number { return n * 2; }\n');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const write = (rel: string, content: string) => writeFileSync(path.join(root, rel), content);

describe('newTypeErrors', () => {
  it('reports an error the edit introduced and ignores ones already there', () => {
    const before = "import { double } from './util';\nconst legacy: number = 'x';\nexport const a = double(2);\n";
    const after = "import { double } from './util';\nconst legacy: number = 'x';\nexport const a = double('2');\n";
    write('src/a.ts', after);
    const issues = newTypeErrors(root, 'src/a.ts', before, after);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ line: 3, code: 2345 });
    expect(formatTypeIssues('src/a.ts', issues)).toContain('TS2345');
  });

  it('is quiet when the edit is clean, even if the file had errors and lines shifted', () => {
    const before = "const legacy: number = 'x';\nexport const a = 1;\n";
    const after = "// note\n// note\nconst legacy: number = 'x';\nexport const a = 2;\n";
    write('src/b.ts', after);
    expect(newTypeErrors(root, 'src/b.ts', before, after)).toEqual([]);
  });

  it('treats every error in a new file as new', () => {
    const after = "export const n: number = 'oops';\n";
    write('src/c.ts', after);
    expect(newTypeErrors(root, 'src/c.ts', undefined, after)).toHaveLength(1);
  });

  it('sees a cross-file break from the edited file against its imports', () => {
    const after = "import { missing } from './util';\nexport const m = missing;\n";
    write('src/d.ts', after);
    expect(newTypeErrors(root, 'src/d.ts', 'export {};\n', after).length).toBeGreaterThan(0);
  });

  it('does nothing without a tsconfig, for non-TypeScript files, or when disabled', () => {
    expect(newTypeErrors(root, 'src/x.js', '', 'const a = 1 +')).toEqual([]);
    rmSync(path.join(root, 'tsconfig.json'));
    resetTypeDiagnostics();
    expect(newTypeErrors(root, 'src/e.ts', '', "export const n: number = 'x';")).toEqual([]);
    expect(formatTypeIssues('f.ts', [])).toBe('');
  });
});
