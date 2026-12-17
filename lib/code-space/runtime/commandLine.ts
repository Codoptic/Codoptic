/**
 * run_command spawns a program directly, without a shell. Models often send a whole command line
 * as "command" ("node --test", "ls -la"); spawning that as a program name fails with ENOENT, which
 * the model then misreads as "node is not installed". This splits such a line into argv.
 */
export type SplitCommandLine =
  | { ok: true; command: string; args: string[] }
  | { ok: false; reason: string };

const SHELL_OPERATOR = /^(\|\|?|&&?|;|<|>>?|2>&1|2>)$/;

export function splitCommandLine(line: string): SplitCommandLine {
  const argv: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let started = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!;
    if (quote) {
      if (char === quote) quote = null;
      else if (char === '\\' && quote === '"' && index + 1 < line.length) current += line[++index];
      else current += char;
      continue;
    }
    // "cmd 2>&1": stdout and stderr are captured together already, so this redirect changes nothing.
    if (!started && line.startsWith('2>&1', index) && (index + 4 >= line.length || /\s/.test(line[index + 4]!))) {
      index += 3;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (char === '\\' && index + 1 < line.length) {
      current += line[++index];
      started = true;
    } else if (/\s/.test(char)) {
      if (started) argv.push(current);
      current = '';
      started = false;
    } else {
      if (char === '`' || (char === '$' && line[index + 1] === '(')) {
        return { ok: false, reason: 'command substitution' };
      }
      if ('|&;<>'.includes(char)) {
        // Operators glued to words ("a|b", "x>out") are still shell syntax.
        if (started) argv.push(current);
        let op = char;
        while (index + 1 < line.length && '|&;<>'.includes(line[index + 1]!)) op += line[++index];
        if (SHELL_OPERATOR.test(op) || op) return { ok: false, reason: `shell operator "${op}"` };
      }
      current += char;
      started = true;
    }
  }
  if (quote) return { ok: false, reason: 'an unterminated quote' };
  if (started) argv.push(current);
  if (!argv.length) return { ok: false, reason: 'an empty command' };
  return { ok: true, command: argv[0]!, args: argv.slice(1) };
}

/**
 * Split "a && b && c" into its parts, outside quotes. Returns null when the line has no top-level
 * "&&" or uses another control operator ("||", ";", a single "&"), which stay unsupported. Each part
 * is run as its own command with its own policy check, stopping at the first failure, which is what
 * "&&" means; the chain is never handed to a shell.
 */
export function splitAndChain(line: string): string[] | null {
  const parts: string[] = [];
  let quote: '"' | "'" | null = null;
  let start = 0;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!;
    if (quote) {
      if (char === '\\' && quote === '"') index += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === '\\') index += 1;
    else if (char === '&' && line[index + 1] === '&' && line[index + 2] !== '&') {
      parts.push(line.slice(start, index).trim());
      index += 1;
      start = index + 1;
    } else if (char === '|' && line[index + 1] === '|') return null;
    else if (char === ';') return null;
  }
  if (!parts.length) return null;
  parts.push(line.slice(start).trim());
  return parts.every(Boolean) ? parts : null;
}

/** What to do instead, per rejected operator: models retry the same thing unless told the alternative. */
export function shellOperatorAdvice(reason: string): string {
  if (/[<>]/.test(reason)) return 'To create or change a file use edit_file (an empty SEARCH creates a new file) or create_files; run_command cannot redirect output.';
  if (/\|/.test(reason)) return 'Run the program on its own and read the artifact it returns (read_artifact / grep_artifact), or use the program\'s own flags to limit output.';
  return 'Make separate run_command calls (only "&&" chains of plain commands are supported).';
}
