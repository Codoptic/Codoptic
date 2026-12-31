import { readFile } from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';
import { isTestPath } from '../completionEvidence';
import { skeletonizeFileContent } from '../contextWindowManager';
import { commandLinePrograms, programsText } from './programs';

/** What a caller of a file can see: its exported names and types, with every body left out. */

const SCRIPT = /\.(?:[cm]?[jt]sx?)$/;
const VALUE_CHARS = 200;
const COMMENT_CHARS = 600;
const WHOLE_PROJECT_FILES = 60;

const moduleExports = (node: ts.Node): boolean => ts.isPropertyAccessExpression(node) && node.name.text === 'exports' && ts.isIdentifier(node.expression) && node.expression.text === 'module';

/**
 * What a CommonJS file exports, by name: `module.exports = { a, b: fn }`, `module.exports = one` and `exports.a = fn`.
 * Null for a file that exports nothing this way.
 */
function commonJsExports(source: ts.SourceFile): Map<string, ts.Node> | null {
  const declared = new Map<string, ts.Node>();
  for (const node of source.statements) {
    if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name) declared.set(node.name.text, node);
    else if (ts.isVariableStatement(node)) for (const item of node.declarationList.declarations) if (ts.isIdentifier(item.name)) declared.set(item.name.text, item);
  }
  // `const score = calculateTaskScore` is the function, one step on. A name that leads back to itself stops there.
  const resolve = (node: ts.Node, steps = 5): ts.Node => {
    const target = ts.isIdentifier(node) ? declared.get(node.text) : undefined;
    if (!target) return node;
    return ts.isVariableDeclaration(target) && target.initializer && ts.isIdentifier(target.initializer) && steps ? resolve(target.initializer, steps - 1) : target;
  };
  const found = new Map<string, ts.Node>();
  const addWhole = (value: ts.Expression) => {
    const target = resolve(value);
    const held = ts.isVariableDeclaration(target) && target.initializer ? target.initializer : target;
    if (ts.isObjectLiteralExpression(held)) {
      for (const item of held.properties) {
        if (ts.isShorthandPropertyAssignment(item)) found.set(item.name.text, resolve(item.name));
        else if (ts.isPropertyAssignment(item) && !ts.isComputedPropertyName(item.name)) found.set(item.name.getText(source).replace(/^['"]|['"]$/g, ''), resolve(item.initializer));
        else if (ts.isMethodDeclaration(item) && !ts.isComputedPropertyName(item.name)) found.set(item.name.getText(source), item);
      }
    } else found.set(ts.isIdentifier(value) ? value.text : 'module', target);
  };
  let any = false;
  /** The one value a file exports: what is hung on it is exported too. */
  let whole: string | undefined;
  const attached = new Map<string, ts.Node>();
  for (const node of source.statements) {
    if (!ts.isExpressionStatement(node)) continue;
    // `exports = module.exports = value` is one statement with two targets.
    let value: ts.Expression = node.expression;
    const targets: ts.Expression[] = [];
    while (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      targets.push(value.left);
      value = value.right;
    }
    for (const target of targets) {
      if (moduleExports(target)) {
        addWhole(value);
        if (ts.isIdentifier(value)) whole = value.text;
      }
      else if (ts.isPropertyAccessExpression(target) && (moduleExports(target.expression) || (ts.isIdentifier(target.expression) && target.expression.text === 'exports'))) {
        if (target.name.text !== 'default' && target.name.text !== '__esModule') found.set(target.name.text, resolve(value));
      } else {
        if (ts.isPropertyAccessExpression(target) && ts.isIdentifier(target.expression)) attached.set(`${target.expression.text}.${target.name.text}`, resolve(value));
        continue;
      }
      any = true;
    }
  }
  for (const [name, value] of attached) {
    const [owner, own] = name.split('.') as [string, string];
    if (owner === whole && own !== 'default' && !found.has(own)) found.set(own, value);
  }
  return any ? found : null;
}

export const COMMON_JS_NOTE = '// A CommonJS module: load it with require().';

export function publicInterface(file: string, text: string, comments?: ReadonlyMap<string, string>): string {
  if (!SCRIPT.test(file)) return skeletonizeFileContent(file, text);
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /x$/.test(file) ? ts.ScriptKind.TSX : undefined);
  const head = (node: ts.Node, body: ts.Node | undefined) => (body ? text.slice(node.getStart(source), body.getStart(source)).trimEnd() : node.getText(source));
  const exported = (node: ts.Node) => ts.canHaveModifiers(node) && Boolean(ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword));
  const said = (name: string | undefined) => (name && comments?.get(name) ? `${comments.get(name)}\n` : '');
  const classShown = (node: ts.ClassDeclaration): string => {
    const members = node.members.flatMap((member) => {
      const hidden = ts.canHaveModifiers(member) && ts.getModifiers(member)?.some((modifier) => modifier.kind === ts.SyntaxKind.PrivateKeyword || modifier.kind === ts.SyntaxKind.ProtectedKeyword);
      if (hidden) return [];
      const body = (member as { body?: ts.Node }).body;
      return [`  ${body ? `${head(member, body)};` : member.getText(source).slice(0, VALUE_CHARS)}`];
    });
    return `${text.slice(node.getStart(source), node.members.pos).trimEnd()}\n${members.join('\n')}\n}`;
  };
  const out: string[] = [];
  const common = /\bexports\b/.test(text) ? commonJsExports(source) : null;
  for (const [name, node] of common ?? []) {
    const value = ts.isVariableDeclaration(node) && node.initializer ? node.initializer : node;
    const fn = ts.isFunctionLike(value) ? (value as ts.FunctionLikeDeclaration) : undefined;
    const called = fn ? text.slice(fn.parameters.pos, fn.parameters.end).trim() : '';
    out.push(`${said(name)}${fn
      ? `export ${ts.getModifiers(fn as ts.FunctionDeclaration)?.some((item) => item.kind === ts.SyntaxKind.AsyncKeyword) ? 'async ' : ''}function ${name}(${called});`
      : ts.isClassDeclaration(value) ? `export ${classShown(value)}` : `export const ${name} = ${value.getText(source).slice(0, VALUE_CHARS)};`}`);
  }
  if (common?.size) out.unshift(COMMON_JS_NOTE);
  for (const node of source.statements) {
    if (ts.isExportDeclaration(node) || ts.isExportAssignment(node)) out.push(node.getText(source).slice(0, VALUE_CHARS));
    // A type that is not exported can still be part of an exported one.
    else if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)) out.push(node.getText(source));
    else if (!exported(node)) continue;
    else if (ts.isFunctionDeclaration(node)) out.push(`${said(node.name?.text)}${head(node, node.body)};`);
    else if (ts.isClassDeclaration(node)) out.push(`${said(node.name?.text)}${classShown(node)}`);
    else if (ts.isVariableStatement(node)) {
      for (const item of node.declarationList.declarations) {
        const fn = item.initializer && (ts.isArrowFunction(item.initializer) || ts.isFunctionExpression(item.initializer)) ? item.initializer : undefined;
        const shown = fn ? `${text.slice(item.getStart(source), fn.body.getStart(source)).trimEnd()} …` : item.type ? `${item.name.getText(source)}: ${item.type.getText(source)}` : item.getText(source).slice(0, VALUE_CHARS);
        out.push(`${said(item.name.getText(source))}export const ${shown};`);
      }
    }
  }
  // The file's own types count only where an exported one uses them.
  return out.filter((item, index) => {
    const own = /^(?:interface|type|enum|const enum)\s+([A-Za-z_$][\w$]*)/.exec(item);
    return !own || out.some((other, at) => at !== index && /^export\b/.test(other) && new RegExp(`\\b${own[1]!.replace(/\$/g, '\\$')}\\b`).test(other));
  }).join('\n');
}

/** The comment above each function, class and constant of a script, by name. */
function commentsIn(file: string, text: string): Map<string, string> {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /x$/.test(file) ? ts.ScriptKind.TSX : undefined);
  const found = new Map<string, string>();
  for (const node of source.statements) {
    const names = ts.isVariableStatement(node)
      ? node.declarationList.declarations.map((item) => item.name.getText(source))
      : (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name ? [node.name.text] : [];
    const ranges = names.length ? ts.getLeadingCommentRanges(text, node.getFullStart()) : undefined;
    const comment = ranges?.map((range) => text.slice(range.pos, range.end)).join('\n').slice(0, COMMENT_CHARS);
    if (comment) for (const name of names) found.set(name, comment);
  }
  return found;
}

/** The names a script file exports. */
export function exportedNames(text: string): string[] {
  const common = /\bexports\b/.test(text) ? commonJsExports(ts.createSourceFile('module.js', text, ts.ScriptTarget.Latest, true)) : null;
  if (common) return Array.from(common.keys());
  return Array.from(text.matchAll(/^export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm), (match) => match[1]!);
}

const RESOLVE_AS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '/index.ts', '/index.tsx', '/index.js'];

/** The project's own files a script imports, by relative path or by an alias that maps to the project root (@/ or ~/). */
export function importedFiles(file: string, text: string, projectFiles: ReadonlySet<string>): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\b(?:import|require)\(\s*['"]([^'"]+)['"]/g)) {
    const spec = (match[1] ?? match[2])!;
    const bases = spec.startsWith('.') ? [path.posix.join(path.posix.dirname(file), spec)] : /^[@~]\//.test(spec) ? [spec.slice(2), `src/${spec.slice(2)}`] : [];
    for (const base of bases) {
      const hit = RESOLVE_AS.map((end) => base + end).concat(base.replace(/\.js$/, '.ts')).find((candidate) => projectFiles.has(candidate));
      if (hit) found.add(hit);
    }
  }
  return Array.from(found);
}

export interface InterfaceInput {
  root: string;
  /** Source files the run changed or made. */
  changed: string[];
  projectFiles: string[];
  request: string;
  maxChars?: number;
  /** A changed file's text when the run began; null for a file the run made, undefined for one it left alone. */
  before?: (file: string) => string | null | undefined;
  /** Show the comment above each part. */
  comments?: boolean;
}

/** The interfaces a test author needs: the changed files first, then what they import, then files whose exports the request names. */
export async function interfacesFor({ root, changed, projectFiles, request, maxChars = 40_000, before, comments }: InterfaceInput): Promise<string> {
  const known = new Set(projectFiles);
  const read = (file: string) => readFile(path.join(root, file), 'utf8').catch(() => '');
  const order: string[] = [];
  const add = (file: string) => void (order.includes(file) || order.push(file));
  changed.forEach(add);
  for (const file of changed) if (SCRIPT.test(file)) importedFiles(file, await read(file), known).forEach(add);
  const words = new Set(request.match(/[A-Za-z_$][\w$]{3,}/g) ?? []);
  for (const file of projectFiles.filter((item) => SCRIPT.test(item) && !order.includes(item)).slice(0, 1_500)) {
    if (request.includes(file) || exportedNames(await read(file)).some((name) => words.has(name))) add(file);
  }
  // "Every module in src" names no file: a small project is then shown whole, so the list of demands is not drawn up blind.
  const whole = !order.length;
  if (whole) projectFiles.filter((item) => SCRIPT.test(item) && !isTestPath(item)).slice(0, WHOLE_PROJECT_FILES + 1).forEach(add);
  if (order.length > WHOLE_PROJECT_FILES && whole) return '';
  const parts: string[] = [];
  let size = 0;
  for (const file of order) {
    const now = await read(file);
    // A comment can be the demand ("make each function do what its comment says"). Taken as it was before the work, so that
    // the author cannot settle it by rewording the comment; a comment on new code is the author's own claim, and is left out.
    const was = before ? before(file) : undefined;
    const shown = publicInterface(file, now, !comments || was === null || !SCRIPT.test(file) ? undefined : commentsIn(file, was ?? now)).trim();
    if (!shown || size + shown.length > maxChars) continue;
    parts.push(`--- ${file}\n${shown}`);
    size += shown.length;
  }
  // A program cannot be imported: the probe is told it exists and how to run it.
  const programs = programsText(await commandLinePrograms({ root, changed, projectFiles, request }));
  if (programs) parts.push(programs);
  return parts.join('\n\n');
}
