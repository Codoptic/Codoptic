/**
 * Real syntax check for JavaScript and TypeScript sources, in process and without loading a
 * project. SWE-agent measured an edit linter at about three points of resolve rate, and the
 * delimiter-count heuristic this replaces missed most broken edits (a dropped `)` or a stray `}`
 * inside a balanced file). transpileModule reports parser diagnostics only, so it never fails on
 * missing imports or types and costs a few milliseconds per file.
 */
import ts from 'typescript';

export interface SyntaxIssue {
  line: number;
  column: number;
  message: string;
}

const SCRIPT_EXTENSIONS = new Set(['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs']);

export function isScriptPath(path: string): boolean {
  return SCRIPT_EXTENSIONS.has(path.split('.').pop()?.toLowerCase() ?? '');
}

export function scriptSyntaxIssues(path: string, content: string): SyntaxIssue[] {
  const out = ts.transpileModule(content, {
    fileName: path,
    reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ESNext, jsx: ts.JsxEmit.Preserve, allowJs: true, isolatedModules: true, noResolve: true },
  });
  const issues: SyntaxIssue[] = [];
  for (const diagnostic of out.diagnostics ?? []) {
    if (diagnostic.category !== ts.DiagnosticCategory.Error || diagnostic.start === undefined) continue;
    const position = ts.getLineAndCharacterOfPosition(diagnostic.file ?? ts.createSourceFile(path, content, ts.ScriptTarget.ESNext), diagnostic.start);
    issues.push({
      line: position.line + 1,
      column: position.character + 1,
      message: ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '),
    });
    if (issues.length >= 5) break;
  }
  return issues;
}
