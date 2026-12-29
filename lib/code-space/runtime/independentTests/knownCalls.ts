import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { NamedDocument } from './spec';

/**
 * How the documents and the rest of the project call the code. Someone who has only a signature makes up what goes in: `part` was given
 * as 'Summarize Written Text' where every call in the project says '1', the code took it for another exam, and that was held against
 * it. 8 of 9 faults found in four rebuilds that were right came from such calls (28 Dec 2026).
 */

const SCRIPT = /\.(?:[cm]?[jt]sx?|py)$/;
const CALLS_A_NAME = 6;
const ALL_CHARS = 8_000;
const CALL_CHARS = 260;
const MOST_FILES = 600;

/** The calls of `name` in a text that give at least one real value. */
export function callsIn(text: string, name: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}\\(`, 'g'))) {
    if (/(?:function\*?|def|async)\s+$/.test(text.slice(Math.max(0, match.index - 12), match.index))) continue;
    const from = match.index + match[0].length;
    let depth = 1;
    let quote = '';
    let at = from;
    for (; at < text.length && depth && at - from < CALL_CHARS; at += 1) {
      const letter = text[at]!;
      if (letter === '\\') at += 1;
      else if (quote) quote = letter === quote ? '' : quote;
      else if (/['"`]/.test(letter)) quote = letter;
      else if (/[([{]/.test(letter)) depth += 1;
      else if (/[)\]}]/.test(letter)) depth -= 1;
    }
    const given = text.slice(from, at - 1);
    if (!depth && /['"`]|(?<![\w$])\d/.test(given)) found.push(`${name}(${given.replace(/\s+/g, ' ')})`);
  }
  return found;
}

/**
 * A section to show under the interface, or ''. Nothing the run wrote is read: how the author calls it is not evidence. A file the
 * run changed is read as it was before. Left out altogether, a run that added one test took away every call there was: `smallest`
 * was tried with [3, 1, 2] where the project's tests give {price} items, and right code was changed for it (30 Dec 2026).
 */
export async function knownCalls(input: { root: string; names: string[]; documents: NamedDocument[]; projectFiles: string[]; written: ReadonlySet<string>; before?: (file: string) => string | null | undefined }): Promise<string> {
  const names = input.names.filter((name) => name.length > 2);
  if (!names.length) return '';
  const calls = new Map(names.map((name) => [name, new Set<string>()]));
  const take = (text: string) => {
    for (const [name, known] of calls) {
      if (known.size >= CALLS_A_NAME || !text.includes(`${name}(`)) continue;
      for (const call of callsIn(text, name)) if (known.size < CALLS_A_NAME) known.add(call);
    }
  };
  input.documents.forEach((item) => take(item.text));
  for (const file of input.projectFiles.filter((item) => SCRIPT.test(item) && !item.startsWith('.agent/')).slice(0, MOST_FILES)) {
    take(input.written.has(file) ? input.before?.(file) ?? '' : await readFile(path.join(input.root, file), 'utf8').catch(() => ''));
  }
  const lines = [...calls.values()].flatMap((known) => [...known]);
  let size = 0;
  const shown = lines.filter((line) => (size += line.length + 1) <= ALL_CHARS);
  return shown.length ? `--- Calls that the documents and the project make: the form each argument takes\n${shown.join('\n')}` : '';
}
