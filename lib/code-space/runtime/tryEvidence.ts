import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { chatTurnWithTools, type ProviderSession, type ToolSpec } from '@/lib/agent/providers';
import { clip } from './goalEvidence';
import type { TerminalCommand } from './terminalPolicy';
import { TerminalRunner } from './terminalRunner';
import { addWorktree, removeWorktree } from './worktreeManager';
import type { CheckOutcome, JudgeFn, NewTest, TryEvidence, Verdict } from './tryChooser';

/**
 * Gathers the evidence tryChooser ranks: the project's checks before and after each try, the reproduction of the reported
 * fault, every try's new tests run against every try's code, and what the diffs show. Every copy is a temporary worktree
 * of the saved branch or the base commit, removed afterwards; the branches stay until the person discards them.
 */

export interface Runnable {
  command: string;
  args: string[];
  /** A short name for the check, shown when it breaks. */
  name: string;
}

/** Runs one command in a folder: true when it passed, false when it failed, null when it could not run. */
export type RunCommand = (cmd: Runnable, cwd: string, signal: AbortSignal) => Promise<boolean | null>;

export const MAX_CROSS_TESTS = 8;
const TEST_FILE = /(^|\/)__tests__\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]*\.py$|_test\.(py|go)$/;
const ASSERTION = /\b(expect|assert|it|test|describe)\s*\(|\bassert\b/;
const LOCKFILES = new Set(['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb']);

export const isTestFile = (file: string): boolean => TEST_FILE.test(file);

/** True when a test file was deleted, or lost more assertion lines than it gained. */
export function deletesOrWeakensTests(diff: string): boolean {
  for (const section of diff.split(/^diff --git /m).slice(1)) {
    const file = section.split('\n')[0]!.match(/ b\/(.+)$/)?.[1] ?? '';
    if (!isTestFile(file)) continue;
    if (/^deleted file mode/m.test(section)) return true;
    let added = 0;
    let removed = 0;
    for (const line of section.split('\n')) {
      if (line.startsWith('+') && !line.startsWith('+++') && ASSERTION.test(line)) added++;
      if (line.startsWith('-') && !line.startsWith('---') && ASSERTION.test(line)) removed++;
    }
    if (removed > added) return true;
  }
  return false;
}

/**
 * Files a try changed that the request does not name and that no other try touched. Only meaningful when two or more tries
 * changed something; with one, nothing is unrelated.
 */
export function unrelatedFiles(changedByTry: string[][], task: string): string[][] {
  if (changedByTry.filter((files) => files.length).length < 2) return changedByTry.map(() => []);
  const counts = new Map<string, number>();
  for (const files of changedByTry) for (const file of new Set(files)) counts.set(file, (counts.get(file) ?? 0) + 1);
  return changedByTry.map((files) =>
    files.filter((file) => !isTestFile(file) && !LOCKFILES.has(path.posix.basename(file)) && !task.includes(file) && !task.includes(path.posix.basename(file)) && (counts.get(file) ?? 0) < 2),
  );
}

/** The points the judge checks: each sentence or bullet of the request, in order, at most ten. Fixed for one comparison. */
export function pointsOf(task: string): string[] {
  return task
    .split(/\n+|(?<=[.!?])\s+/)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim())
    .filter((line) => line.length > 3)
    .slice(0, 10);
}

/** The checks the project already has: its test, typecheck and lint scripts, run the way the project runs them. */
export function checksFor(root: string): Runnable[] {
  const pkgPath = path.join(root, 'package.json');
  if (!existsSync(pkgPath)) return [];
  let scripts: Record<string, string> = {};
  try {
    scripts = (JSON.parse(readFileSync(pkgPath, 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {};
  } catch {
    return [];
  }
  const found: Runnable[] = [];
  if (scripts.test && !/no test specified/.test(scripts.test)) found.push({ name: 'tests', command: 'npm', args: ['test', '--silent'] });
  if (scripts.typecheck) found.push({ name: 'typecheck', command: 'npm', args: ['run', 'typecheck', '--silent'] });
  if (scripts.lint) found.push({ name: 'lint', command: 'npm', args: ['run', 'lint', '--silent'] });
  return found;
}

/** How to run one test file on its own, when the project has a runner it can recognise. Null otherwise: no cross-tests. */
export function testCommandFor(root: string): ((file: string) => Runnable) | null {
  const pkgPath = path.join(root, 'package.json');
  if (existsSync(pkgPath)) {
    const text = readFileSync(pkgPath, 'utf8');
    if (/"vitest"/.test(text) && existsSync(path.join(root, 'node_modules', '.bin', 'vitest'))) return (file) => ({ name: file, command: path.join(root, 'node_modules', '.bin', 'vitest'), args: ['run', file] });
    if (/"jest"/.test(text) && existsSync(path.join(root, 'node_modules', '.bin', 'jest'))) return (file) => ({ name: file, command: path.join(root, 'node_modules', '.bin', 'jest'), args: [file] });
  }
  if (existsSync(path.join(root, 'pytest.ini')) || existsSync(path.join(root, 'pyproject.toml'))) return (file) => ({ name: file, command: 'python3', args: ['-m', 'pytest', '-q', file] });
  return null;
}

/** The real runner: the terminal's own runner, with the project's folder as the working folder. Null when it was skipped. */
export const runWithTerminal: RunCommand = async (cmd, cwd, signal) => {
  const command: TerminalCommand = { kind: 'test', command: cmd.command, args: cmd.args, reason: 'Compares the tries of a comparison', timeoutMs: 300_000 };
  const result = await new TerminalRunner().run(command, cwd, signal);
  return result.status === 'skipped' ? null : result.status === 'passed';
};

export interface GatherTry {
  index: number;
  done: boolean;
  /** The saved branch with the try's change, when it made one. */
  branch?: string;
  /** Files the try changed, from the saved numstat. */
  files: string[];
  changedLines: number;
  verified: boolean;
  diff: string;
}

export interface GatherInput {
  root: string;
  /** The comparison id, used to name temporary worktrees. */
  id: string;
  base: string;
  task: string;
  tries: GatherTry[];
  checks: Runnable[];
  reproduce?: Runnable;
  testCommand: ((file: string) => Runnable) | null;
  signal: AbortSignal;
  run?: RunCommand;
}

export interface Gathered {
  tries: TryEvidence[];
  tests: NewTest[];
  notes: string[];
}

/** Runs the checks in a temporary worktree of `ref`, removed after. Returns null for a copy that could not be made. */
async function inCopy<T>(root: string, name: string, ref: string, work: (folder: string) => Promise<T>): Promise<T | null> {
  const made = addWorktree(root, name, ref);
  if (!made.ok) return null;
  try {
    return await work(made.path);
  } finally {
    removeWorktree(root, name);
  }
}

export async function gatherEvidence(input: GatherInput): Promise<Gathered> {
  const run = input.run ?? runWithTerminal;
  const notes: string[] = [];
  const candidates = input.tries.filter((item) => item.done && item.branch && item.files.length);
  const sharedByTry = unrelatedFiles(input.tries.map((item) => (item.done ? item.files : [])), input.task);
  const unrelatedOf = new Map(input.tries.map((item, position) => [item.index, sharedByTry[position] ?? []]));

  // The same checks on the unchanged code, once.
  const baseName = `compare-${input.id}-base`;
  const before = await inCopy(input.root, baseName, input.base, async (folder) => {
    const checks = await runEach(input.checks, folder, input.signal, run);
    // The reproduction is a test that fails while the reported fault is there.
    const reproPassedOnBase = input.reproduce ? await run(input.reproduce, folder, input.signal) : null;
    return { checks, reproPassedOnBase };
  });
  if (!before) notes.push('The unchanged code could not be copied, so the checks had nothing to compare with.');

  // Each candidate's new tests, and its copy after its own change.
  const tests: NewTest[] = [];
  const evidence: TryEvidence[] = [];
  const copies = new Map<number, string>();
  for (const item of input.tries) {
    const name = `compare-${input.id}-eval-${item.index}`;
    if (!(item.done && item.branch && item.files.length)) continue;
    const made = addWorktree(input.root, name, item.branch);
    if (made.ok) copies.set(item.index, made.path);
    else notes.push(`Try ${item.index + 1} could not be copied for checking.`);
  }
  try {
    const afterChecks = new Map<number, CheckOutcome[]>();
    const reproFixed = new Map<number, 'fixed' | 'still_fails'>();
    for (const [index, folder] of copies) {
      const results = await runEach(input.checks, folder, input.signal, run);
      afterChecks.set(index, results.map((result) => ({ name: result.name, before: before?.checks.find((item) => item.name === result.name)?.pass ?? false, after: result.pass })));
      if (input.reproduce && before) {
        const after = await run(input.reproduce, folder, input.signal);
        // Only a fault that shows on the unchanged code can be fixed.
        if (before.reproPassedOnBase === false && after !== null) reproFixed.set(index, after ? 'fixed' : 'still_fails');
      }
    }

    // Every candidate's new tests, run on every candidate's copy. A test on a copy that is not its author's is copied there first.
    const testFiles = candidates.flatMap((item) => item.files.filter(isTestFile).map((file) => ({ author: item.index, file })));
    const crossTests = testFiles.slice(0, MAX_CROSS_TESTS);
    if (testFiles.length > MAX_CROSS_TESTS) notes.push(`Only ${MAX_CROSS_TESTS} of ${testFiles.length} new test files were run against the other tries.`);
    if (input.testCommand && crossTests.length) {
      const testCommand = input.testCommand;
      for (const { author, file } of crossTests) {
        const passesOn: number[] = [];
        let failsOnBase = false;
        if (before) {
          const baseOutcome = await inCopy(input.root, `${baseName}-${author}-${tests.length}`, input.base, async (folder) => {
            const source = copies.get(author);
            if (source && existsSync(path.join(source, file))) copyFile(source, folder, file);
            return run(testCommand(file), folder, input.signal);
          });
          failsOnBase = baseOutcome === false;
        }
        for (const [index, folder] of copies) {
          if (index !== author) {
            const source = copies.get(author);
            if (source && existsSync(path.join(source, file))) copyFile(source, folder, file);
          }
          const passed = await run(testCommand(file), folder, input.signal);
          if (passed) passesOn.push(index);
        }
        tests.push({ author, name: `${candidateLabel(author)}: ${file}`, failsOnBase, passesOn });
      }
    }

    for (const item of input.tries) {
      const checks = afterChecks.get(item.index) ?? [];
      const deleted = deletesOrWeakensTests(item.diff);
      const ownDidNotRun = checks.length === 0 && !item.verified;
      evidence.push({
        index: item.index,
        done: item.done,
        diff: item.diff,
        filesChanged: item.files,
        changedLines: item.changedLines,
        checks,
        ownVerified: item.verified,
        deletedTests: deleted,
        unrelatedFiles: unrelatedOf.get(item.index) ?? [],
        ...(reproFixed.has(item.index) ? { reproduction: reproFixed.get(item.index)! } : {}),
      });
      if (ownDidNotRun) notes.push(`Try ${item.index + 1} ran none of its checks.`);
    }
  } finally {
    for (const [index] of copies) removeWorktree(input.root, `compare-${input.id}-eval-${index}`);
  }
  // Tries that did not finish still need an entry, so that the ranking shows them.
  for (const item of input.tries) {
    if (!evidence.some((entry) => entry.index === item.index)) {
      evidence.push({ index: item.index, done: false, diff: '', filesChanged: [], changedLines: 0, checks: [], ownVerified: false, deletedTests: false, unrelatedFiles: [] });
    }
  }
  evidence.sort((a, b) => a.index - b.index);
  return { tries: evidence, tests, notes };
}

const candidateLabel = (index: number) => `Try ${index + 1}`;

function copyFile(fromFolder: string, toFolder: string, file: string): void {
  const target = path.join(toFolder, file);
  mkdirSync(path.dirname(target), { recursive: true });
  copyFileSync(path.join(fromFolder, file), target);
}

async function runEach(checks: Runnable[], folder: string, signal: AbortSignal, run: RunCommand): Promise<Array<{ name: string; pass: boolean }>> {
  const out: Array<{ name: string; pass: boolean }> = [];
  for (const check of checks) {
    const passed = await run(check, folder, signal);
    if (passed !== null) out.push({ name: check.name, pass: passed });
  }
  return out;
}

const VERDICT_TOOL: ToolSpec = {
  name: 'prefer',
  description: 'Which change meets more of the points, with fewer unrelated edits.',
  inputSchema: { type: 'object', properties: { better: { type: 'string', enum: ['first', 'second', 'tie'] } }, required: ['better'] },
};
const JUDGE_INSTRUCTIONS = 'Two changes to the same project were made for the same request. Compare them against the points only. Do not reward length. Call prefer once: "first", "second", or "tie" when neither is clearly better.';

/** A judge that asks a model. Any failure is a tie, which leaves the decision to the smallest change. */
export function modelJudge(session: ProviderSession): JudgeFn {
  return async (first: string, second: string, points: string[]): Promise<Verdict> => {
    try {
      const content = [
        `Points from the request:\n${points.map((point, index) => `${index + 1}. ${point}`).join('\n')}`,
        `Change A:\n${clip(first, 12_000)}`,
        `Change B:\n${clip(second, 12_000)}`,
      ].join('\n\n');
      const turn = await chatTurnWithTools(session, [{ role: 'system', content: JUDGE_INSTRUCTIONS }, { role: 'user', content }], [VERDICT_TOOL], { toolChoice: 'required', maxTokens: 400, usage: { kind: 'check', agent: 'codoptic' } });
      const call = turn.toolCalls.find((item) => item.name === VERDICT_TOOL.name)?.input as { better?: unknown } | undefined;
      const better = call?.better;
      // "first" is Change A in this prompt, "second" is Change B: the caller's order is kept by the caller.
      return better === 'first' || better === 'second' ? better : 'tie';
    } catch {
      return 'tie';
    }
  };
}
