import path from 'node:path';

/** Programs whose only job is to run another command; their payload is what the command really is. */
const WRAPPERS = new Set(['time', 'nice', 'nohup', 'env', 'command', 'builtin', 'stdbuf', 'timeout', 'caffeinate']);

/** The command a wrapper runs: `env FOO=1 nice -n 5 git push` is `git push`. */
export function stripWrappers(argv: string[]): string[] {
  let rest = argv;
  while (rest.length && WRAPPERS.has(path.basename(rest[0]!))) {
    const name = path.basename(rest[0]!);
    rest = rest.slice(1);
    if (name === 'env') while (rest.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0]!) || rest[0]!.startsWith('-'))) rest = rest.slice(1);
    else if (name === 'timeout') while (rest.length && (rest[0]!.startsWith('-') || /^\d+[smhd]?$/.test(rest[0]!))) rest = rest.slice(1);
    else if (name === 'nice') while (rest.length && (rest[0]!.startsWith('-') || /^-?\d+$/.test(rest[0]!))) rest = rest.slice(1);
    else while (rest.length && rest[0]!.startsWith('-')) rest = rest.slice(1);
  }
  return rest;
}

/** git's options that take the next word as a value. */
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--exec-path-value']);

/**
 * The command as its meaning is judged: leading variable assignments and wrappers gone, the program named by its base
 * name, and git's global options (`-C dir`, `-c k=v`, `--no-pager`) taken out so the subcommand comes first. A rule that
 * names `git push` must see `git -C . push` and `env FOO=1 /usr/bin/git push` as the same command.
 */
export function normalisedArgv(argv: string[]): string[] {
  let start = 0;
  while (start < argv.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[start]!)) start += 1;
  const rest = stripWrappers(argv.slice(start));
  if (!rest.length) return rest;
  const program = path.basename(rest[0]!);
  if (program !== 'git') return [program, ...rest.slice(1)];
  const out = [program];
  let i = 1;
  while (i < rest.length && rest[i]!.startsWith('-')) {
    i += GIT_VALUE_OPTIONS.has(rest[i]!) ? 2 : 1;
  }
  return [...out, ...rest.slice(i)];
}
