import { readFile } from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';
import { skeletonizeFileContent } from '../contextWindowManager';

/** What a caller of a file can see: its exported names and types, with every body left out. */

const SCRIPT = /\.(?:[cm]?[jt]sx?)$/;
const VALUE_CHARS = 200;

export function publicInterface(file: string, text: string): string {
  if (!SCRIPT.test(file)) return skeletonizeFileContent(file, text);
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /x$/.test(file) ? ts.ScriptKind.TSX : undefined);
  const head = (node: ts.Node, body: ts.Node | undefined) => (body ? text.slice(node.getStart(source), body.getStart(source)).trimEnd() : node.getText(source));
  const exported = (node: ts.Node) => ts.canHaveModifiers(node) && Boolean(ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword));
  const out: string[] = [];
  for (const node of source.statements) {
    if (ts.isExportDeclaration(node) || ts.isExportAssignment(node)) out.push(node.getText(source).slice(0, VALUE_CHARS));
    // A type that is not exported can still be part of an exported one.
    else if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)) out.push(node.getText(source));
    else if (!exported(node)) continue;
    else if (ts.isFunctionDeclaration(node)) out.push(`${head(node, node.body)};`);
    else if (ts.isClassDeclaration(node)) {
      const members = node.members.flatMap((member) => {
        const hidden = ts.canHaveModifiers(member) && ts.getModifiers(member)?.some((modifier) => modifier.kind === ts.SyntaxKind.PrivateKeyword || modifier.kind === ts.SyntaxKind.ProtectedKeyword);
        if (hidden) return [];
        const body = (member as { body?: ts.Node }).body;
        return [`  ${body ? `${head(member, body)};` : member.getText(source).slice(0, VALUE_CHARS)}`];
      });
      out.push(`${text.slice(node.getStart(source), node.members.pos).trimEnd()}\n${members.join('\n')}\n}`);
    } else if (ts.isVariableStatement(node)) {
      for (const item of node.declarationList.declarations) {
        const fn = item.initializer && (ts.isArrowFunction(item.initializer) || ts.isFunctionExpression(item.initializer)) ? item.initializer : undefined;
        const shown = fn ? `${text.slice(item.getStart(source), fn.body.getStart(source)).trimEnd()} …` : item.type ? `${item.name.getText(source)}: ${item.type.getText(source)}` : item.getText(source).slice(0, VALUE_CHARS);
        out.push(`export const ${shown};`);
      }
    }
  }
  // The file's own types count only where an exported one uses them.
  return out.filter((item, index) => {
    const own = /^(?:interface|type|enum|const enum)\s+([A-Za-z_$][\w$]*)/.exec(item);
    return !own || out.some((other, at) => at !== index && /^export\b/.test(other) && new RegExp(`\\b${own[1]!.replace(/\$/g, '\\$')}\\b`).test(other));
  }).join('\n');
}

/** The names a script file exports. */
export function exportedNames(text: string): string[] {
  return Array.from(text.matchAll(/^export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm), (match) => match[1]!);
}

const RESOLVE_AS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '/index.ts', '/index.tsx', '/index.js'];

/** The project's own files a script imports, by relative path or by an alias that maps to the project root (@/ or ~/). */
export function importedFiles(file: string, text: string, projectFiles: ReadonlySet<string>): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]/g)) {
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
}

/** The interfaces a test author needs: the changed files first, then what they import, then files whose exports the request names. */
export async function interfacesFor({ root, changed, projectFiles, request, maxChars = 40_000 }: InterfaceInput): Promise<string> {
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
  const parts: string[] = [];
  let size = 0;
  for (const file of order) {
    const shown = publicInterface(file, await read(file)).trim();
    if (!shown || size + shown.length > maxChars) continue;
    parts.push(`--- ${file}\n${shown}`);
    size += shown.length;
  }
  return parts.join('\n\n');
}
