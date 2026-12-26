import path from 'node:path';
import { analyzeShellCommand } from './shell/parse';

/**
 * What a command line that ran says about each command in it. Models run `npm test 2>&1` and cite `npm test`: compared as
 * text that is no match, and in 41 live probes about 150 of 272 marks were refused for it, up to 17 in one small task.
 */

export interface Step {
  /** The command itself: folder, assignments and arguments, without output redirection. */
  key: string;
  /** How a person would write it. */
  label: string;
  /**
   * Whether an exit code says how this command ended: 'known' (0 means it exited 0; another code that it, or one joined to it
   * by `&&`, did not) or 'hidden', when a later `;`, `|` or `||` replaced it.
   */
  exit: 'known' | 'hidden';
  /** The code, when the line printed it itself (`npm test; echo "EXIT: $?"`). Otherwise the line's own code is meant. */
  code?: number;
}

/** Words that make a line more than a list of commands; it is then compared whole. */
const COMPOUND = new Set(['if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac', 'function', '{', '}', '!', 'exec', 'trap', 'eval']);
const MAX_LINE = 4_000;
/** What keeps two commands in one part of a line. */
const JOINS = ['&&', '||', '|', '|&'];

/** Exit codes a line printed with `echo "...$?"`, by the part of the line (between `;` or line breaks) they belong to. */
export function printedCodes(line: string, output: string): Record<number, number> {
  const out: Record<number, number> = {};
  if (!line.includes('$?') || line.length > MAX_LINE) return out;
  const parsed = analyzeShellCommand(line.trim().replace(/;\s*$/, ''));
  if (!parsed.ok || parsed.background || parsed.operators.length !== parsed.commands.length - 1) return out;
  let part = 0;
  parsed.commands.forEach((command, index) => {
    if (index && !JOINS.includes(parsed.operators[index - 1]!)) part += 1;
    const text = command.argv.slice(1).join(' ');
    // Only a labelled code alone in its part: a bare number, or one beside other variables, could be anything.
    const alone = !JOINS.includes(parsed.operators[index] ?? ';') && (!index || !JOINS.includes(parsed.operators[index - 1]!));
    if (!part || !alone || command.argv[0] !== 'echo' || text.split('$?').length !== 2 || /\$(?!\?)/.test(text) || !/[A-Za-z]/.test(text) || text.startsWith('-')) return;
    const [before, after] = text.split('$?').map((piece) => piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const found = [...output.matchAll(new RegExp(`^${before}(\\d{1,3})${after}\\s*$`, 'gm'))];
    if (found.length === 1) out[part - 1] = Number(found[0]![1]);
  });
  return out;
}

export function commandSteps(line: string, root?: string | null, printed: Record<number, number> = {}): Step[] {
  const plain = line.trim();
  const whole = (): Step[] => [{ key: plain.replace(/\s+/g, ' '), label: plain.replace(/\s+/g, ' '), exit: 'known' }];
  if (!plain || plain.length > MAX_LINE) return whole();
  const parsed = analyzeShellCommand(plain.replace(/;\s*$/, ''));
  if (!parsed.ok || parsed.background || parsed.substitutions.length || parsed.operators.length !== parsed.commands.length - 1) return whole();
  if (parsed.commands.some((command) => command.dynamicName || !command.argv.length || COMPOUND.has(command.argv[0]!) || command.redirects.some((redirect) => redirect.op.includes('<')))) return whole();
  // Only the part after the last `;` or line break decides the line's exit code, and an `||` in a part leaves its own open.
  let part = 0;
  const parts = parsed.commands.map((_, index) => (index && !JOINS.includes(parsed.operators[index - 1]!) ? (part += 1) : part));
  const unsure = new Set(parsed.operators.flatMap((operator, index) => (operator === '||' ? [parts[index]!] : [])));
  const base = root ?? '/';
  let cwd = base;
  const steps: Step[] = [];
  parsed.commands.forEach((command, index) => {
    const [name, target] = command.argv;
    if (name === 'cd' && command.argv.length === 2 && target && !/[$~*]/.test(target)) {
      cwd = path.resolve(cwd, target);
      return;
    }
    const piped = ['|', '|&'].includes(parsed.operators[index] ?? '');
    const argv = (name === 'npm' || name === 'pnpm' || name === 'yarn') && command.argv[1] === 'run' && command.argv[2] === 'test' ? [name, ...command.argv.slice(2)] : command.argv;
    const words = [...command.assignments, ...argv];
    const folder = path.relative(base, cwd);
    steps.push({
      key: JSON.stringify([folder, ...words]),
      label: `${folder ? `cd ${folder} && ` : ''}${[...command.assignments, ...argv.map(quoted)].join(' ')}`,
      exit: piped || unsure.has(parts[index]!) || (parts[index] !== part && printed[parts[index]!] === undefined) ? 'hidden' : 'known',
      ...(parts[index] !== part && printed[parts[index]!] !== undefined ? { code: printed[parts[index]!] } : {}),
    });
  });
  return steps.length ? steps : whole();
}

const quoted = (word: string): string => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`);

export interface RanLine {
  line: string;
  exitCode: number | null;
  seq: number;
  /** From printedCodes, when the line printed any. */
  printed?: Record<number, number>;
}

export type StepResult = { state: 'never' } | { state: 'passed' | 'failed' | 'hidden'; seq: number; exitCode: number | null; line: string };

/** What the latest run of every command in `cited` shows, over all the lines that ran. The worst of them counts. */
export function commandResult(cited: string, ran: readonly RanLine[], root?: string | null): StepResult {
  const results = commandSteps(cited, root).map((wanted): StepResult => {
    for (let index = ran.length - 1; index >= 0; index -= 1) {
      const run = ran[index]!;
      const step = commandSteps(run.line, root, run.printed).filter((candidate) => candidate.key === wanted.key).at(-1);
      if (!step) continue;
      const exitCode = step.code ?? run.exitCode;
      return { state: step.exit === 'hidden' ? 'hidden' : exitCode === 0 ? 'passed' : 'failed', seq: run.seq, exitCode, line: run.line };
    }
    return { state: 'never' };
  });
  const worst = (state: StepResult['state']) => results.find((result) => result.state === state);
  const bad = worst('never') ?? worst('failed') ?? worst('hidden');
  if (bad) return bad;
  // All passed: as old as the oldest of them.
  return results.reduce((oldest, result) => ('seq' in result && 'seq' in oldest && result.seq < oldest.seq ? result : oldest));
}

/** The commands proven to have exited 0 after `cutoff`, newest first, for a refusal to name what could be cited instead. */
export function provenCommands(ran: readonly RanLine[], cutoff: number, root?: string | null, max = 5): string[] {
  const labels = [...ran].reverse().filter((run) => run.seq > cutoff).flatMap((run) => commandSteps(run.line, root, run.printed).filter((step) => step.exit !== 'hidden' && (step.code ?? run.exitCode) === 0).map((step) => step.label));
  return [...new Set(labels)].filter((label) => !/^(?:echo|true|ls|cat|pwd|sleep)\b/.test(label)).slice(0, max);
}

/** The commands run_validation_matrix ran, from its report (also when the report was shortened in the middle). */
export function validationRuns(report: string): Array<{ command: string; exitCode: number }> {
  return [...report.matchAll(/^\s*"command": ("(?:[^"\\]|\\.)*"),\n(?:(?!\s*"command":).*\n){0,3}?\s*"exitCode": (-?\d+)/gm)].map((match) => ({ command: JSON.parse(match[1]!) as string, exitCode: Number(match[2]) }));
}
