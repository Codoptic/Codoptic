import path from 'node:path';
import { analyzeShellCommand } from './parse';

/** Commands that take a here-document as a file's text or as code of another language. A shell is not one: what it is given runs. */
const TAKES_TEXT = /^(cat|tee|node|python[\d.]*|ruby|perl)$/;

/**
 * The line without here-document text that is not shell. A `>` in the file being written is not a write of its own: XML with
 * `${...}` in a script held an unattended run for ten minutes (26 Dec 2026). Piped on, or not read with certainty, it all counts.
 */
export function withoutFileText(line: string): string {
  if (!line.includes('<<')) return line;
  const parsed = analyzeShellCommand(line);
  if (!parsed.ok || parsed.operators.some((op) => op.startsWith('|') && op !== '||')) return line;
  const takers = parsed.commands.filter((command) => command.redirects.some((redirect) => /<<-?$/.test(redirect.op)));
  if (!takers.every((command) => TAKES_TEXT.test(path.basename(command.argv[0] ?? '')))) return line;
  return parsed.bodies.reduceRight((text, [from, to]) => text.slice(0, from) + text.slice(to), line);
}
