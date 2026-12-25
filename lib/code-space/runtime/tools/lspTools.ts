import path from 'node:path';
import { type ToolCall } from '@/lib/agent/providers';
import { isSecretFilePath, normalizeContextPath, resolvesToSecret, safeReadTextFile } from '../repoMap';
import { languageIdFor } from '../lsp/servers';
import { serverFor } from '../lsp/manager';
import type { LspLocation } from '../lsp/client';
import type { CodeAgentContext, ToolExecutionResult } from './context';
import { clip, str } from './shared';
import type { ToolHost } from './host';

/**
 * `lsp`: ask the language server for a symbol's definition, its references, its type or documentation (hover), or the
 * symbols in a file. Results are positions the model can pass to read_file. The tool reads only: it never starts a
 * rename or a code action, and it refuses files that hold secrets, as read_file does.
 */
const OPERATIONS = ['definition', 'references', 'hover', 'symbols'] as const;
type Operation = (typeof OPERATIONS)[number];
const MAX_LOCATIONS = 50;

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

export async function lspQuery(_host: ToolHost, call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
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
  let line = Number(call.input.line);
  let column = Number(call.input.column ?? 1);
  // A symbol named without a position is located in the file, so a wrong line count costs no turn. The result says where it looked.
  let note = '';
  const symbol = str(call.input.symbol);
  if (symbol && operation !== 'symbols' && !(line >= 1)) {
    const located = locateSymbol(text, symbol);
    if (!located) return bad(`${symbol} is not named in ${normalized}. Check the spelling, or give "line" (1-based) and "column".`);
    line = located.line;
    column = located.column;
    const others = located.lines.filter((item) => item !== line);
    note = `${symbol} is at ${normalized}:${line}:${column}${others.length ? ` (also named on line${others.length > 1 ? 's' : ''} ${others.slice(0, 8).join(', ')})` : ''}.\n`;
  }
  if (operation !== 'symbols' && (!Number.isInteger(line) || line < 1)) return bad(`lsp ${operation} requires "symbol" or "line" (1-based) and, optionally, "column" (1-based).`);
  const answer = await lspAnswer(operation, normalized, text, line, column, ctx);
  return note ? { ...answer, content: `${note}${answer.content}` } : answer;
}

async function lspAnswer(operation: Operation, normalized: string, text: string, line: number, column: number, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const absolute = path.resolve(ctx.root, normalized);
  const state = await serverFor(ctx.root, absolute);
  if (state.status === 'off') return { content: `No language server is configured for ${path.extname(normalized) || 'this file type'}, or language servers are switched off (CODE_SPACE_LSP=off). Use search_text and read_file instead.` };
  if (state.status === 'installing') return { content: `The ${state.spec.label} language server is being installed (pinned, no install scripts). Try again in a minute; search_text and read_file work meanwhile.` };
  if (state.status === 'unavailable') return { content: `The ${state.spec.label} language server is not available: ${state.reason}. Use search_text and read_file instead.` };
  try {
    await state.client.sync(absolute, text, languageIdFor(state.spec, absolute));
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
