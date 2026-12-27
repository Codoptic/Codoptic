import path from 'node:path';
import { type ToolCall } from '@/lib/agent/providers';
import { isSecretFilePath, normalizeContextPath, resolvesToSecret, safeReadTextFile } from '../repoMap';
import { languageIdFor } from '../lsp/servers';
import { serverFor } from '../lsp/manager';
import type { LspClient, LspFileEdits, LspLocation } from '../lsp/client';
import type { CodeAgentContext, ToolExecutionResult } from './context';
import { clip, str } from './shared';
import type { ToolHost } from './host';
import { editFile } from './editTools';

/**
 * `lsp`: ask the language server about code. Reads: a symbol's definition, its references, implementations and callers, its
 * type or documentation (hover), the symbols in a file, or symbols across the project. Results are positions the model can pass
 * to read_file. `rename` is a plan first: it names every place that would change and writes nothing; with `apply` true the same
 * change goes through edit_file, all files or none. The tool refuses files that hold secrets, as read_file does.
 */
const OPERATIONS = ['definition', 'references', 'hover', 'symbols', 'implementations', 'callers', 'rename', 'workspace_symbols'] as const;
type Operation = (typeof OPERATIONS)[number];
const MAX_LOCATIONS = 50;
/** The server feature each operation needs, as the server announces it. */
const NEEDS: Partial<Record<Operation, string>> = { rename: 'renameProvider', callers: 'callHierarchyProvider', implementations: 'implementationProvider', workspace_symbols: 'workspaceSymbolProvider' };
const POSITIONLESS = new Set<Operation>(['symbols', 'workspace_symbols']);

function bad(message: string): ToolExecutionResult {
  return { content: message, isError: true, recoverable: true };
}

async function describeLocation(root: string, location: LspLocation): Promise<string | null> {
  const relative = path.relative(root, location.file);
  const inside = !relative.startsWith('..') && !path.isAbsolute(relative);
  const shown = inside ? relative.split(path.sep).join('/') : location.file;
  // Never point the model at a file read_file would refuse.
  if (inside && (isSecretFilePath(shown) || (await resolvesToSecret(root, shown)))) return null;
  let snippet = '';
  if (inside) {
    const text = await safeReadTextFile(root, shown);
    const line = text?.split('\n')[location.line - 1];
    if (line !== undefined) snippet = `  ${line.trim().slice(0, 160)}`;
  }
  return `${shown}:${location.line}:${location.column}${inside ? '' : ' (outside the project)'}${snippet}`;
}

/** Where a symbol is named in a file: its declaration when it has one (else its first use), and every line that names it. */
export function locateSymbol(text: string, name: string): { line: number; column: number; lines: number[] } | null {
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return null;
  const escaped = name.replace(/\$/g, '\\$');
  const word = new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`);
  const declaration = new RegExp(`\\b(?:function|class|interface|type|enum|const|let|var|def|fn|func|struct|trait|mod|namespace)\\s+\\*?\\s*${escaped}(?![\\w$])`);
  const lines = text.split('\n');
  const named: number[] = [];
  let declared: { line: number; column: number } | undefined;
  let firstUse: { line: number; column: number } | undefined;
  for (let index = 0; index < lines.length; index += 1) {
    const content = lines[index]!;
    const use = word.exec(content);
    if (!use) continue;
    named.push(index + 1);
    firstUse ??= { line: index + 1, column: use.index + 1 };
    const decl = declaration.exec(content);
    if (decl && !declared) declared = { line: index + 1, column: content.indexOf(name, decl.index) + 1 };
  }
  const found = declared ?? firstUse;
  return found ? { ...found, lines: named } : null;
}

export async function lspQuery(host: ToolHost, call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const operation = str(call.input.operation) as Operation;
  if (!OPERATIONS.includes(operation)) return bad(`lsp requires "operation": one of ${OPERATIONS.join(', ')}.`);
  const target = str(call.input.path);
  if (!target) return bad('lsp requires "path".');
  const normalized = normalizeContextPath(target);
  if (isSecretFilePath(normalized) || (await resolvesToSecret(ctx.root, normalized))) {
    return bad(`Refusing to query ${normalized}: it holds secrets.`);
  }
  const proposed = ctx.proposedLedger.get(normalized);
  const text = proposed ? proposed.afterContent : await safeReadTextFile(ctx.root, normalized);
  if (text == null) return bad(`Cannot read ${normalized} to query it.`);
  const newName = str(call.input.new_name);
  if (operation === 'rename' && !/^[A-Za-z_$][\w$]*$/.test(newName)) return bad('lsp rename requires "new_name": the new identifier.');
  // workspace_symbols looks across the project; the path only picks the language server.
  const query = str(call.input.query) || str(call.input.symbol);
  if (operation === 'workspace_symbols') {
    if (!query) return bad('lsp workspace_symbols requires "query": the name or part of a name to look for.');
    return lspAnswer(operation, normalized, text, 0, 0, ctx, { query, apply: false, host, call });
  }
  let line = Number(call.input.line);
  let column = Number(call.input.column ?? 1);
  // A symbol named without a position is located in the file, so a wrong line count costs no turn. The result says where it looked.
  let note = '';
  const symbol = str(call.input.symbol);
  if (symbol && !POSITIONLESS.has(operation) && !(line >= 1)) {
    const located = locateSymbol(text, symbol);
    if (!located) return bad(`${symbol} is not named in ${normalized}. Check the spelling, or give "line" (1-based) and "column".`);
    line = located.line;
    column = located.column;
    const others = located.lines.filter((item) => item !== line);
    note = `${symbol} is at ${normalized}:${line}:${column}${others.length ? ` (also named on line${others.length > 1 ? 's' : ''} ${others.slice(0, 8).join(', ')})` : ''}.\n`;
  }
  if (!POSITIONLESS.has(operation) && (!Number.isInteger(line) || line < 1)) return bad(`lsp ${operation} requires "symbol" or "line" (1-based) and, optionally, "column" (1-based).`);
  const answer = await lspAnswer(operation, normalized, text, line, column, ctx, { query, newName, apply: call.input.apply === true, host, call });
  return note ? { ...answer, content: `${note}${answer.content}` } : answer;
}

/** Text edits from the server, applied to the text they were made for. Positions are UTF-16, as the server sends them. */
export function applyTextEdits(text: string, edits: LspFileEdits['edits']): string {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) if (text[index] === '\n') starts.push(index + 1);
  const offset = (line: number, character: number) => (starts[line] ?? text.length) + character;
  const ordered = edits.map((edit) => ({ from: offset(edit.startLine, edit.startCharacter), to: offset(edit.endLine, edit.endCharacter), newText: edit.newText })).sort((a, b) => b.from - a.from);
  let out = text;
  for (const edit of ordered) out = out.slice(0, edit.from) + edit.newText + out.slice(edit.to);
  return out;
}

async function lspAnswer(operation: Operation, normalized: string, text: string, line: number, column: number, ctx: CodeAgentContext, extra: { query?: string; newName?: string; apply: boolean; host: ToolHost; call: ToolCall }): Promise<ToolExecutionResult> {
  const absolute = path.resolve(ctx.root, normalized);
  const state = await serverFor(ctx.root, absolute);
  if (state.status === 'off') return { content: `No language server is configured for ${path.extname(normalized) || 'this file type'}, or language servers are switched off (CODE_SPACE_LSP=off). Use search_text and read_file instead.` };
  if (state.status === 'installing') return { content: `The ${state.spec.label} language server is being installed (pinned, no install scripts). Try again in a minute; search_text and read_file work meanwhile.` };
  if (state.status === 'unavailable') return { content: `The ${state.spec.label} language server is not available: ${state.reason}. Use search_text and read_file instead.` };
  const need = NEEDS[operation];
  if (need && !state.client.supports(need)) return { content: `The ${state.spec.label} language server does not offer ${operation.replace('_', ' ')}. Use search_text and read_file instead.` };
  try {
    await state.client.sync(absolute, text, languageIdFor(state.spec, absolute));
    if (operation === 'rename') return renameAnswer(ctx, state.client, absolute, normalized, line, column, extra);
    if (operation === 'callers') {
      const callers = await state.client.callers(absolute, line, column);
      const described = (await Promise.all(callers.slice(0, MAX_LOCATIONS).map(async (caller) => {
        const where = await describeLocation(ctx.root, caller);
        return where ? `${where} (in ${caller.name})` : null;
      }))).filter((item): item is string => item !== null);
      return { content: described.length ? clip(described.join('\n')) : `No callers found for the function or method at ${normalized}:${line}:${column}.` };
    }
    if (operation === 'implementations') {
      const found = await state.client.implementations(absolute, line, column);
      const described = (await Promise.all(found.slice(0, MAX_LOCATIONS).map((location) => describeLocation(ctx.root, location)))).filter((item): item is string => item !== null);
      return { content: described.length ? clip(described.join('\n')) : `No implementations found at ${normalized}:${line}:${column}.` };
    }
    if (operation === 'workspace_symbols') {
      const found = await state.client.workspaceSymbols(extra.query ?? '');
      const described = (await Promise.all(found.slice(0, MAX_LOCATIONS).map(async (item) => {
        const where = await describeLocation(ctx.root, item);
        return where ? `${item.name} (${item.kind}) ${where}` : null;
      }))).filter((item): item is string => item !== null);
      return { content: described.length ? clip(described.join('\n')) : `No symbol matches "${extra.query}" in the ${state.spec.label} project.` };
    }
    if (operation === 'hover') {
      const hover = await state.client.hover(absolute, line, column);
      return { content: hover ? clip(hover) : `No information at ${normalized}:${line}:${column}.` };
    }
    if (operation === 'symbols') {
      const symbols = await state.client.documentSymbols(absolute);
      return { content: symbols.length ? clip(symbols.slice(0, 200).map((item) => `${normalized}:${item.line}:${item.column} ${item.kind} ${item.name}`).join('\n')) : `No symbols found in ${normalized}.` };
    }
    const locations = operation === 'definition' ? await state.client.definition(absolute, line, column) : await state.client.references(absolute, line, column);
    const described = (await Promise.all(locations.slice(0, MAX_LOCATIONS).map((location) => describeLocation(ctx.root, location)))).filter((item): item is string => item !== null);
    if (!described.length) return { content: `No ${operation === 'definition' ? 'definition' : 'references'} found at ${normalized}:${line}:${column}. Check the position: line and column are 1-based and must sit on the symbol's name.` };
    const more = locations.length > MAX_LOCATIONS ? `\n… ${locations.length - MAX_LOCATIONS} more` : '';
    return { content: clip(`${described.join('\n')}${more}`) };
  } catch (error) {
    return { content: `The language server could not answer: ${error instanceof Error ? error.message : 'unknown error'}. Use search_text and read_file instead.`, isError: true, recoverable: true };
  }
}

/**
 * A rename as a plan: every place the server would change, in every file, checked to be inside the project and not secret. Nothing is
 * written unless `apply` is set; then the whole change goes through edit_file as one call, so it applies to every file or to none.
 */
async function renameAnswer(ctx: CodeAgentContext, client: LspClient, absolute: string, normalized: string, line: number, column: number, extra: { newName?: string; apply: boolean; host: ToolHost; call: ToolCall }): Promise<ToolExecutionResult> {
  const newName = extra.newName ?? '';
  const refuse = (why: string): ToolExecutionResult => ({ content: `Not renamed: ${why} Nothing was written.`, isError: true, recoverable: true });
  const files = await client.rename(absolute, line, column, newName);
  const plans: Array<{ rel: string; before: string; after: string; lines: number[] }> = [];
  for (const item of files) {
    const relative = path.relative(ctx.root, item.file);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return refuse(`the rename would change ${item.file}, outside the project.`);
    const rel = normalizeContextPath(relative.split(path.sep).join('/'));
    if (isSecretFilePath(rel) || (await resolvesToSecret(ctx.root, rel))) return refuse(`the rename would change ${rel}, which holds secrets.`);
    const before = ctx.proposedLedger.get(rel)?.afterContent ?? (await safeReadTextFile(ctx.root, rel));
    if (before == null) return refuse(`${rel} cannot be read.`);
    plans.push({ rel, before, after: applyTextEdits(before, item.edits), lines: [...new Set(item.edits.map((edit) => edit.startLine + 1))] });
  }
  if (!plans.length) return { content: `Nothing to rename at ${normalized}:${line}:${column}. Check the position: line and column are 1-based and must sit on the symbol's name.` };
  const places = files.reduce((count, item) => count + item.edits.length, 0);
  const head = `Rename to ${newName}: ${places} place${places === 1 ? '' : 's'} in ${plans.length} file${plans.length === 1 ? '' : 's'}.`;
  const where = plans.map((plan) => `${plan.rel} (line${plan.lines.length === 1 ? '' : 's'} ${plan.lines.slice(0, 8).join(', ')}${plan.lines.length > 8 ? ' and more' : ''})`).join('\n');
  if (!extra.apply) {
    return { content: `${head}\n${where}\nNothing is written yet. To make this change, call lsp with operation "rename", the same path and position, new_name "${newName}" and apply true.` };
  }
  const edits = plans.filter((plan) => plan.after !== plan.before).map((plan) => {
    // The whole file is the search text: it matches once, and the edit path applies the set of files all or nothing.
    ctx.readFiles.add(plan.rel);
    return { path: plan.rel, search: plan.before, replace: plan.after, reason: `Rename to ${newName}.` };
  });
  if (!edits.length) return { content: `${head}\nNothing changed on disk.` };
  const result = await editFile(extra.host, { id: `${extra.call.id}:rename`, name: 'edit_file', input: { edits } }, ctx);
  return { ...result, content: `${head}\n${where}\n${result.content}` };
}
