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
