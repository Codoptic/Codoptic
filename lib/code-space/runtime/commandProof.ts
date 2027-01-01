import path from 'node:path';
import { isRecognisedCheckCommand, testsFailedInOutput } from './checkCommands';
import { analyzeShellCommand } from './shell/parse';

/**
 * What a command line that ran says about each command in it. Models run `npm test 2>&1` and cite `npm test`: compared as
 * text that is no match, and in 41 live probes about 150 of 272 marks were refused for it, up to 17 in one small task.
 */

export interface Step {
  /** The command itself: folder, assignments and arguments, without output redirection. */
  key: string;
  /** The same without the variables set in front of it, when there are any (`NODE_OPTIONS=... npm test`). */
  bare?: string;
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
/** The exit code of a program whose output nobody read any more. */
const SIGPIPE_STATUS = 141;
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

export function commandSteps(line: string, root?: string | null, printed: Record<number, number> = {}, stages: number[] = [], pipes: number[][] = []): Step[] {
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
  // The codes the shell kept are those of the last pipe that ran. They are matched to the last pipe of the line only when nothing after an
  // `||` could have run in its place, and their number fits.
  let pipeFrom = parsed.commands.length - 1;
  while (pipeFrom > 0 && ['|', '|&'].includes(parsed.operators[pipeFrom - 1]!)) pipeFrom -= 1;
  const staged = stages.length > 1 && stages.length === parsed.commands.length - pipeFrom && !unsure.has(part)
    // After a failed `a | b &&` the last pipe never ran, and the codes are those of the one before it.
    && (stages.at(-1) === 0 || !parsed.operators.slice(0, pipeFrom).includes('&&'));
  // Every pipe's codes, when each pipe of the line ran: then none of them is hidden by the one after it.
  const starts = parsed.commands.flatMap((_, index) => (['|', '|&'].includes(parsed.operators[index] ?? '') && !(index && ['|', '|&'].includes(parsed.operators[index - 1]!)) ? [index] : []));
  const lengths = starts.map((start) => {
    let end = start;
    while (['|', '|&'].includes(parsed.operators[end] ?? '')) end += 1;
    return end - start + 1;
  });
  const codes = new Map<number, number>();
  if (!parsed.operators.includes('||') && pipes.length === starts.length && lengths.every((length, at) => length === pipes[at]!.length)) {
    starts.forEach((start, at) => pipes[at]!.forEach((code, stage) => codes.set(start + stage, code)));
  }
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
    // Cut short by a reader that had enough (`| head`): it says nothing about the command itself.
    const kept = codes.get(index) ?? (staged && index >= pipeFrom ? stages[index - pipeFrom] : undefined);
    const own = kept === SIGPIPE_STATUS ? undefined : kept;
    steps.push({
      key: JSON.stringify([folder, ...words]),
      ...(command.assignments.length ? { bare: JSON.stringify([folder, ...argv]) } : {}),
      label: `${folder ? `cd ${folder} && ` : ''}${[...command.assignments, ...argv.map(quoted)].join(' ')}`,
      exit: own !== undefined ? 'known' : piped || unsure.has(parts[index]!) || (parts[index] !== part && printed[parts[index]!] === undefined) ? 'hidden' : 'known',
      ...(own !== undefined ? { code: own } : parts[index] !== part && printed[parts[index]!] !== undefined ? { code: printed[parts[index]!] } : {}),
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
  /** What each command of the line's last pipe exited with (`npm test | tail -5` runs both, and the shell reports only the last). */
  stages?: number[];
  /** The same for every pipe of the line, when it had several. */
  pipes?: number[][];
  /** The output says the run found no tests: exit 0 then proves nothing. */
  noTests?: boolean;
}

export type StepResult = { state: 'never' } | { state: 'passed' | 'failed' | 'hidden' | 'no_tests'; seq: number; exitCode: number | null; line: string; /** How it ran, when that was with variables the citation leaves out. */ ranAs?: string };

/** What the latest run of every command in `cited` shows, over all the lines that ran. The worst of them counts. */
export function commandResult(cited: string, ran: readonly RanLine[], root?: string | null): StepResult {
  const latest = (matches: (step: Step) => boolean): StepResult => {
    for (let index = ran.length - 1; index >= 0; index -= 1) {
      const run = ran[index]!;
      const step = commandSteps(run.line, root, run.printed, run.stages, run.pipes).filter(matches).at(-1);
      if (!step) continue;
      const exitCode = step.code ?? run.exitCode;
      const state = step.exit === 'hidden' ? 'hidden' : exitCode !== 0 ? 'failed' : run.noTests ? 'no_tests' : 'passed';
      return { state, seq: run.seq, exitCode, line: run.line, ...(step.bare ? { ranAs: step.label } : {}) };
    }
    return { state: 'never' };
  };
  const results = commandSteps(cited, root).map((wanted) => {
    const exact = latest((step) => step.key === wanted.key);
    // Only when it never ran as cited: a run with a variable set must not stand in for one without it that failed. Seen in a
    // rebuild of 27 December 2026: every requirement ended "not checked" after 18 refused marks, with all checks passing.
    return exact.state === 'never' && !wanted.bare ? latest((step) => step.bare === wanted.key) : exact;
  });
  const worst = (state: StepResult['state']) => results.find((result) => result.state === state);
  const bad = worst('never') ?? worst('failed') ?? worst('hidden') ?? worst('no_tests');
  if (bad) return bad;
  // All passed: as old as the oldest of them.
  const oldest = results.reduce((oldest, result) => ('seq' in result && 'seq' in oldest && result.seq < oldest.seq ? result : oldest));
  // Several commands were cited: how one of them ran does not describe them all.
  return results.length > 1 && 'ranAs' in oldest ? { ...oldest, ranAs: undefined } : oldest;
}

/**
 * The tests, builds and lint runs in a line that ran, each with its last exit code, or null when the line hid it. Codoptic looked only at
 * how a line starts: `npm test; echo "EXIT: $?"` and `rm -f out.json && npm test` were no test runs, so an agent whose tests passed was
 * told ten times in 160 seconds that they had not (a small to-do task, 2 January 2027).
 */
export function checksIn(run: { line: string; exitCode: number | null; output?: string; stages?: number[]; pipes?: number[][] }, root?: string | null): Array<{ command: string; exitCode: number | null }> {
  const output = run.output ?? '';
  const last = new Map<string, number | null>();
  for (const step of commandSteps(run.line, root, printedCodes(run.line.trim(), output), run.stages, run.pipes)) {
    if (!isRecognisedCheckCommand(step.label)) continue;
    last.delete(step.label);
    last.set(step.label, step.exit === 'hidden' ? null : (step.code ?? run.exitCode));
  }
  const checks = [...last].map(([command, exitCode]) => ({ command, exitCode }));
  // Its own report of failing tests counts over an exit code that says otherwise.
  if (checks.length && !checks.some((check) => check.exitCode) && testsFailedInOutput(output)) checks.at(-1)!.exitCode = 1;
  return checks;
}

/** `npm test` and `npm run test` are one check. */
const sameCheck = (command: string): string => command.replace(/\b(npm|pnpm|yarn) (?:run )?(?:test|t)(?= |$)/, '$1 test');

/**
 * Which lines that failed before are settled by the checks that passed now: those whose every check has passed. `rm -f out.json && npm run
 * test` passed twice, and the work was still sent back for the `npm run test` that had failed before the fix (2 January 2027).
 */
export function clearedByPasses(failed: readonly string[], now: ReturnType<typeof checksIn>, root?: string | null): string[] {
  const passed = new Set(now.filter((check) => check.exitCode === 0).map((check) => sameCheck(check.command)));
  if (!passed.size) return [];
  return failed.filter((line) => {
    const held = checksIn({ line, exitCode: 1 }, root);
    return held.length > 0 && held.every((check) => passed.has(sameCheck(check.command)));
  });
}

/** The commands proven to have exited 0 after `cutoff`, newest first, for a refusal to name what could be cited instead. */
export function provenCommands(ran: readonly RanLine[], cutoff: number, root?: string | null, max = 5): string[] {
  const labels = [...ran].reverse().filter((run) => run.seq > cutoff && !run.noTests).flatMap((run) => commandSteps(run.line, root, run.printed, run.stages, run.pipes).filter((step) => step.exit !== 'hidden' && (step.code ?? run.exitCode) === 0).map((step) => step.label));
  return [...new Set(labels)].filter((label) => !/^(?:echo|true|ls|cat|pwd|sleep)\b/.test(label)).slice(0, max);
}

/** The commands run_validation_matrix ran, from its report (also when the report was shortened in the middle). */
export function validationRuns(report: string): Array<{ command: string; exitCode: number }> {
  return [...report.matchAll(/^\s*"command": ("(?:[^"\\]|\\.)*"),\n(?:(?!\s*"command":).*\n){0,3}?\s*"exitCode": (-?\d+)/gm)].map((match) => ({ command: JSON.parse(match[1]!) as string, exitCode: Number(match[2]) }));
}
