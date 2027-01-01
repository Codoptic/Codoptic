import { readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * The command-line programs of a project: a probe cannot import one, since it runs on import, reads process.argv and may exit. Such a
 * point was left open on every run that asked for a printout (28 to 31 Dec 2026). A probe runs the program instead and is shown what it
 * printed and its exit code.
 */

const SCRIPT = /\.(?:[cm]?jsx?|py)$/;
const ARGUMENTS = /\bprocess\.argv\b|\bsys\.argv\b|\bargparse\b|\bparseArgs\b/;
const MOST_PROGRAMS = 8;

export interface CommandLineProgram { path: string }

/**
 * The programs the work changed, the package's own bin entries, and scripts the request names that read their arguments. A library
 * named by the request is not a program: only one that reads its arguments or starts with #! is.
 */
export async function commandLinePrograms(input: { root: string; changed: string[]; projectFiles: string[]; request: string }): Promise<CommandLineProgram[]> {
  const found = new Set<string>();
  const known = new Set(input.projectFiles);
  const read = (file: string) => readFile(path.join(input.root, file), 'utf8').catch(() => '');
  const bin = await readFile(path.join(input.root, 'package.json'), 'utf8').then((text) => (JSON.parse(text) as { bin?: unknown } | null)?.bin).catch(() => undefined);
  const bins = typeof bin === 'string' ? [bin] : bin && typeof bin === 'object' ? Object.values(bin as Record<string, unknown>) : [];
  for (const item of bins) if (typeof item === 'string') found.add(path.posix.normalize(item));
  const named = (file: string) => input.request.includes(file) || input.request.includes(path.posix.basename(file));
  for (const file of [...input.changed, ...input.projectFiles.filter((item) => named(item) && !input.changed.includes(item))]) {
    if (!SCRIPT.test(file) || !known.has(file) || found.has(file)) continue;
    const text = await read(file);
    if (text.startsWith('#!') || ARGUMENTS.test(text)) found.add(file);
    if (found.size >= MOST_PROGRAMS) break;
  }
  return Array.from(found).filter((file) => known.has(file)).slice(0, MOST_PROGRAMS).map((file) => ({ path: file }));
}

/** The marker a probe's instructions look for: a program is listed, so it is told to run it and not to import it. */
export const PROGRAMS_MARK = 'Command-line programs (never import one):';

/** Added to the interface, so that a probe knows the programs exist and how to run one. */
export function programsText(programs: CommandLineProgram[]): string {
  if (!programs.length) return '';
  const [first] = programs;
  return [
    `${PROGRAMS_MARK} run one and show the result: runProgram('${first!.path}', ['<arguments>'], { input: '', files: { 'sample.csv': '...' } }) in a JavaScript or TypeScript probe, run_program('${first!.path}', ['<arguments>'], input='', files={'sample.csv': '...'}) in a Python one.`,
    'It runs in a copy of the project, the same one for every call in a file. files are put there first; input is its standard input. It gives exitCode, signal, timedOut, stdout, stderr and filesWritten.',
    ...programs.map((item) => `program: ${item.path}`),
  ].join('\n');
}
