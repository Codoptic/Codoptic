/**
 * Real syntax check for JavaScript and TypeScript sources, in process and without loading a
 * project. SWE-agent measured an edit linter at about three points of resolve rate, and the
 * delimiter-count heuristic this replaces missed most broken edits (a dropped `)` or a stray `}`
 * inside a balanced file). transpileModule reports parser diagnostics only, so it never fails on
 * missing imports or types and costs a few milliseconds per file.
 */
import { Script } from 'node:vm';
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

const DECLARATIONS = /\.d\.(?:[^./]+\.)?[cm]?ts$/i;

/**
 * What the parser says about a file. A declaration file has no output to make, and transpileModule throws for one ("Debug Failure.
 * Output generation failed"): a run that had installed a package with .d.ts files could never finish (2 January 2027). Those are parsed only.
 */
function parserDiagnostics(path: string, content: string): readonly ts.Diagnostic[] {
  const parsed = () => (ts.createSourceFile(path, content, ts.ScriptTarget.ESNext) as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics ?? [];
  if (DECLARATIONS.test(path)) return parsed();
  try {
    return ts.transpileModule(content, {
      fileName: path,
      reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ESNext, jsx: ts.JsxEmit.Preserve, allowJs: true, isolatedModules: true, noResolve: true },
    }).diagnostics ?? [];
  } catch {
    // A fault of the compiler is not a fault of the file, and must not end the edit or the run that asked.
    return parsed();
  }
}

export function scriptSyntaxIssues(path: string, content: string): SyntaxIssue[] {
  const diagnostics = parserDiagnostics(path, content);
  const issues: SyntaxIssue[] = [];
  if (!diagnostics.some((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error)) {
    const early = commonJsEarlyError(path, content);
    return early ? [early] : [];
  }
  for (const diagnostic of diagnostics) {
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

const COMMONJS_WRAPPER = '(function (exports, require, module, __filename, __dirname) {';

/**
 * Errors Node throws when it loads a CommonJS file that TypeScript's parser lets through: a const and a function of
 * the same name, a name declared twice, a duplicate parameter in strict mode. Re-bench sys3b: services/agent.js declared
 * `const { compactEvaluation } = require('./agent')` beside `function compactEvaluation`, passed every edit check, and
 * failed to load in all twelve of its hidden tests. The text is compiled by V8 inside Node's own module wrapper and
 * never run. ES modules and files with JSX or types are left to the parser above.
 */
function commonJsEarlyError(path: string, content: string): SyntaxIssue | null {
  const ext = path.split('.').pop()?.toLowerCase();
  if (ext !== 'js' && ext !== 'cjs') return null;
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.ESNext, false, ts.ScriptKind.JS);
  const isModule = source.statements.some(
    (statement) =>
      ts.isImportDeclaration(statement) ||
      ts.isExportDeclaration(statement) ||
      ts.isExportAssignment(statement) ||
      (ts.canHaveModifiers(statement) && (ts.getModifiers(statement) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)),
  );
  if (isModule || containsJsx(source)) return null;
  try {
    new Script(`${COMMONJS_WRAPPER}${content.replace(/^#!.*/, '')}\n})`, { filename: path });
    return null;
  } catch (error) {
    if (!(error instanceof SyntaxError)) return null;
    // Top-level await and import.meta are fine in an ES module, and a .js file is one under "type": "module", which
    // this check cannot see: those two errors are not reported.
    if (/\bawait\b|import\.meta/.test(error.message)) return null;
    // A name the wrapper itself declares (const require = createRequire(...) in an ES module) clashes only inside it.
    if (/Identifier '(?:exports|require|module|__filename|__dirname)' has already been declared/.test(error.message)) return null;
    // V8 names the line in the first stack line ("path:LINE"); the wrapper shares the file's first line.
    const line = Number(new RegExp(`${escapeRegExp(path)}:(\\d+)`).exec(error.stack ?? '')?.[1] ?? 0);
    return { line: Math.max(1, line), column: 1, message: error.message };
  }
}

/** JSX in a .js file is common in React projects and is not JavaScript V8 can compile. */
function containsJsx(node: ts.Node): boolean {
  if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) return true;
  return ts.forEachChild(node, containsJsx) ?? false;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
