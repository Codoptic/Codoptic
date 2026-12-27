/**
 * During a run, a direct vitest or jest run is narrowed to the tests that import the files the run changed, which the runner supports
 * (`vitest related`, `jest --findRelatedTests`). The whole suite still runs at the end (the final gate never goes through here). A command
 * that names its own files, or a script such as `npm test`, is left as it was: its meaning is the person's, not the runner's.
 */
const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
const PROSE_FILE = /\.(?:md|mdx|txt)$/i;
const CONFIG_FILE = /(?:^|\/)[^/]*(?:\.config|\.setup)\.[cm]?[jt]s$/;
const SHELL_BREAK = /\|\|?|&&|;/;

const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * The command line with its first simple command narrowed to the related tests, or null when it does not apply. `files` are the
 * project paths the run changed, deleted ones too. Imports lead from a source file to its tests and from nothing else, so one other
 * changed file (a config, a fixture, a deleted module) means the whole suite. Prose changes no test.
 */
export function relatedTestsLine(line: string, files: string[]): string | null {
  const sources = [...new Set(files.filter((file) => !PROSE_FILE.test(file)))];
  if (!sources.length || sources.some((file) => !SOURCE_FILE.test(file) || CONFIG_FILE.test(file))) return null;
  const cut = line.search(SHELL_BREAK);
  const head = (cut < 0 ? line : line.slice(0, cut)).trim();
  const rest = cut < 0 ? '' : line.slice(cut);
  const words = head.split(/\s+/).filter(Boolean);
  // Redirections such as 2>&1 keep their place at the end of the command.
  const redirects = words.filter((word) => /^\d*[<>&]/.test(word));
  const parts = words.filter((word) => !/^\d*[<>&]/.test(word));
  const program = parts[0] === 'npx' ? parts[1] : parts[0];
  const afterProgram = parts.slice(parts[0] === 'npx' ? 2 : 1);
  // Only flags and the runner's own `run` subcommand: any other word names a file or a pattern, and that choice is the person's.
  const positional = afterProgram.filter((word) => !word.startsWith('-'));
  const flags = afterProgram.filter((word) => word.startsWith('-'));
  // Coverage of a part of the suite is a wrong figure, not a faster one.
  if (positional.some((word) => word !== 'run') || flags.some((flag) => flag.startsWith('--coverage'))) return null;
  const selection = sources.map(quote).join(' ');
  if (program === 'vitest') {
    const runner = [...parts.slice(0, parts[0] === 'npx' ? 2 : 1), 'related', '--run', '--passWithNoTests', ...flags.filter((flag) => flag !== '--run')];
    return [...runner, selection, ...redirects, rest.trim()].filter(Boolean).join(' ').replace(/\s+/g, ' ');
  }
  if (program === 'jest') {
    const runner = [...parts.slice(0, parts[0] === 'npx' ? 2 : 1), '--findRelatedTests', '--passWithNoTests', ...flags];
    return [...runner, selection, ...redirects, rest.trim()].filter(Boolean).join(' ').replace(/\s+/g, ' ');
  }
  return null;
}
