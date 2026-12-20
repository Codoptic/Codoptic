import path from 'node:path';

/** Programs whose only job is to run another command; their payload is what the command really is. */
const WRAPPERS = new Set(['time', 'nice', 'nohup', 'env', 'command', 'builtin', 'stdbuf', 'timeout', 'caffeinate', 'exec', 'xargs']);

/** A program's name for judging: its base name in lower case, since the default macOS file system treats `CP` as `cp`. */
export function programName(word: string): string {
  // The file system folds more than ASCII case: `ſ` (U+017F) and the Kelvin sign run as `s` and `k` (QA3-02). Fold the way it does.
  return path.basename(word).normalize('NFKC').toUpperCase().toLowerCase();
}

/** Splits a string into words the way a shell would, enough for `env -S`: quotes group a word and a backslash escapes one character. */
export function splitShellWords(text: string): string[] {
  const words: string[] = [];
  let current = '';
  let started = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < text.length) current += text[++i]!;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (ch === '\\' && i + 1 < text.length) {
      current += text[++i]!;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started) words.push(current);
      current = '';
      started = false;
    } else {
      current += ch;
      started = true;
    }
  }
  if (started) words.push(current);
  return words;
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** `env`: variable assignments and options go; `-u NAME`, `-C DIR`, `-P PATH`, `-a NAME` take a value; `-S STRING` is a command line of its own. */
function skipEnv(rest: string[]): string[] {
  let words = rest;
  let i = 0;
  let optionsEnded = false;
  while (i < words.length) {
    const arg = words[i]!;
    if (ASSIGNMENT.test(arg)) { i += 1; continue; }
    if (optionsEnded || !arg.startsWith('-') || arg === '-') break;
    if (arg === '--') { optionsEnded = true; i += 1; continue; }
    let split: string | null = null;
    let consumed = 1;
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const name = eq < 0 ? arg : arg.slice(0, eq);
      const inline = eq < 0 ? undefined : arg.slice(eq + 1);
      if (name === '--split-string') { split = inline ?? words[i + 1] ?? ''; consumed = inline === undefined ? 2 : 1; }
      else if (name === '--unset' || name === '--chdir' || name === '--argv0') consumed = inline === undefined ? 2 : 1;
    } else {
      for (let k = 1; k < arg.length; k += 1) {
        if (!'uCPaS'.includes(arg[k]!)) continue;
        const attached = arg.slice(k + 1);
        const value = attached || (words[i + 1] ?? '');
        consumed = attached ? 1 : 2;
        if (arg[k] === 'S') split = value;
        break;
      }
    }
    if (split !== null) {
      words = [...splitShellWords(split), ...words.slice(i + consumed)];
      i = 0;
      continue;
    }
    i += consumed;
  }
  return words.slice(i);
}

const TIMEOUT_VALUE_OPTIONS = new Set(['-s', '-k', '--signal', '--kill-after']);
const XARGS_VALUE_OPTIONS = new Set(['-I', '-J', '-n', '-P', '-L', '-s', '-d', '-E', '-a', '--max-args', '--max-procs', '--max-lines', '--max-chars', '--delimiter', '--arg-file', '--eof', '--replace-string']);
const EXEC_VALUE_OPTIONS = new Set(['-a']);
const CAFFEINATE_VALUE_OPTIONS = new Set(['-t', '-w']);
const STDBUF_VALUE_OPTIONS = new Set(['-i', '-o', '-e']);

/** Skips a wrapper's own options, including the words they take, and stops at the command it runs. */
function skipOptions(rest: string[], valueOptions: Set<string>): string[] {
  let i = 0;
  while (i < rest.length) {
    const arg = rest[i]!;
    if (arg === '--') { i += 1; break; }
    if (!arg.startsWith('-') || arg === '-') break;
    i += valueOptions.has(arg) ? 2 : 1;
  }
  return rest.slice(i);
}

/** The command the wrappers run, and whether `xargs` was one of them (it runs the command on a list read at run time). */
function unwrap(argv: string[]): { rest: string[]; xargs: boolean } {
  let rest = argv;
  let xargs = false;
  while (rest.length && WRAPPERS.has(programName(rest[0]!))) {
    const name = programName(rest[0]!);
    rest = rest.slice(1);
    if (name === 'env') rest = skipEnv(rest);
    else if (name === 'timeout') {
      rest = skipOptions(rest, TIMEOUT_VALUE_OPTIONS);
      if (rest.length && /^\d+(\.\d+)?[smhd]?$/.test(rest[0]!)) rest = rest.slice(1);
    } else if (name === 'nice') {
      while (rest.length && (rest[0]!.startsWith('-') || /^-?\d+$/.test(rest[0]!))) rest = rest.slice(rest[0] === '-n' ? 2 : 1);
    } else if (name === 'xargs') {
      xargs = true;
      rest = skipOptions(rest, XARGS_VALUE_OPTIONS);
    } else if (name === 'exec') rest = skipOptions(rest, EXEC_VALUE_OPTIONS);
    else if (name === 'caffeinate') rest = skipOptions(rest, CAFFEINATE_VALUE_OPTIONS);
    else if (name === 'stdbuf') rest = skipOptions(rest, STDBUF_VALUE_OPTIONS);
    else rest = skipOptions(rest, new Set());
  }
  return { rest, xargs };
}

/** The command a wrapper runs: `env FOO=1 nice -n 5 git push` is `git push`. */
export function stripWrappers(argv: string[]): string[] {
  return unwrap(argv).rest;
}

/** True when `xargs` is one of the wrappers in front of the command: the command then runs on a list no one can judge in advance. */
export function runsThroughXargs(argv: string[]): boolean {
  return unwrap(argv).xargs;
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash']);

/** The command line a shell is asked to run (`bash -c "…"`, `sh -lc '…'`), or null when the program is not a shell or runs a script file. */
export function shellPayload(argv: string[]): string | null {
  const rest = stripWrappers(argv);
  if (!rest.length || !SHELLS.has(programName(rest[0]!))) return null;
  let hasCommandFlag = false;
  for (let i = 1; i < rest.length; i += 1) {
    const arg = rest[i]!;
    if (arg === '-o' || arg === '+o' || arg === '-O' || arg === '+O') { i += 1; continue; }
    if (arg.startsWith('-') && !arg.startsWith('--')) {
      if (arg.includes('c')) hasCommandFlag = true;
      continue;
    }
    if (arg.startsWith('--')) continue;
    return hasCommandFlag ? arg : null;
  }
  return null;
}

/** Package runners: `npx npm publish` runs `npm publish`. Their options that take a value are skipped. */
const RUNNERS = new Set(['npx', 'pnpx', 'bunx']);
const RUNNER_VALUE_OPTIONS = new Set(['-p', '--package', '--call', '-c', '--registry', '--cache', '--userconfig']);

/** The command a package runner starts, with a version suffix taken off the package name, or null when the program is no runner. */
export function runnerPayload(argv: string[]): string[] | null {
  const rest = stripWrappers(argv);
  if (!rest.length || !RUNNERS.has(programName(rest[0]!))) return null;
  const payload = skipOptions(rest.slice(1), RUNNER_VALUE_OPTIONS);
  if (!payload.length) return null;
  return [payload[0]!.replace(/(?<=.)@[^/@]*$/, ''), ...payload.slice(1)];
}

/** git's options that take the next word as a value. */
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--exec-path-value']);

/**
 * The command as its meaning is judged: leading variable assignments and wrappers gone, the program named by its base
 * name in lower case, and git's global options (`-C dir`, `-c k=v`, `--no-pager`) taken out so the subcommand comes
 * first. A rule that names `git push` must see `git -C . push` and `env FOO=1 /usr/bin/git push` as the same command.
 */
export function normalisedArgv(argv: string[]): string[] {
  let start = 0;
  while (start < argv.length && ASSIGNMENT.test(argv[start]!)) start += 1;
  const rest = stripWrappers(argv.slice(start));
  if (!rest.length) return rest;
  const program = programName(rest[0]!);
  if (program !== 'git') return [program, ...rest.slice(1)];
  const out = [program];
  let i = 1;
  while (i < rest.length && rest[i]!.startsWith('-')) {
    i += GIT_VALUE_OPTIONS.has(rest[i]!) ? 2 : 1;
  }
  return [...out, ...rest.slice(i)];
}
