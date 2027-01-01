import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { chatTurnWithTools, type ProviderSession, type ToolSpec } from '@/lib/agent/providers';
import { clip } from './goalEvidence';
import type { TerminalCommand } from './terminalPolicy';
import { TerminalRunner } from './terminalRunner';
import { hasTool } from './validationRunner';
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
  /** The folder the check runs in, from the project root, when it is not the root: a package inside a monorepo. */
  cwd?: string;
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

/** Folders one level below the root that may hold a package, in order. Dot folders and node_modules are never packages here. */
function childFolders(root: string): string[] {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules')
      .map((entry) => entry.name)
      .sort()
      .slice(0, 30);
  } catch {
    return [];
  }
}

const isPythonProject = (dir: string): boolean => ['pyproject.toml', 'pytest.ini', 'setup.py'].some((file) => existsSync(path.join(dir, file)));

/** The package manager a folder uses: its lock file, then the repository's, then its packageManager field. npm when none says otherwise. */
export function packageManagerFor(dir: string, root: string): 'npm' | 'pnpm' | 'yarn' | 'bun' {
  for (const folder of [dir, root]) {
    if (existsSync(path.join(folder, 'pnpm-lock.yaml'))) return 'pnpm';
    if (existsSync(path.join(folder, 'yarn.lock'))) return 'yarn';
    if (existsSync(path.join(folder, 'bun.lockb')) || existsSync(path.join(folder, 'bun.lock'))) return 'bun';
  }
  try {
    const declared = (JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as { packageManager?: unknown }).packageManager;
    if (typeof declared === 'string') {
      const name = declared.split('@')[0];
      if (name === 'pnpm' || name === 'yarn' || name === 'bun') return name;
    }
  } catch {
    // No readable package.json: npm.
  }
  return 'npm';
}

/**
 * The arguments that run a package script quietly. A flag must come before `run`: pnpm and the others pass what follows the script
 * name to the script itself, so `--silent` there reaches tsc and fails it (measured with pnpm 10). Yarn 2 and later and bun have no
 * such flag here, so it is left out.
 */
export function scriptArgs(manager: string, script: string, dir: string, root: string): string[] {
  const modernYarn = manager === 'yarn' && (existsSync(path.join(dir, '.yarnrc.yml')) || existsSync(path.join(root, '.yarnrc.yml')));
  if (manager === 'bun' || modernYarn) return ['run', script];
  return ['--silent', 'run', script];
}

/** The checks one folder has: its package's test, typecheck and lint scripts run by the folder's package manager, and pytest for Python. */
function checksIn(root: string, home: string): Runnable[] {
  const dir = path.join(root, home);
  const cwd = home || undefined;
  const found: Runnable[] = [];
  const pkgPath = path.join(dir, 'package.json');
  if (existsSync(pkgPath)) {
    let scripts: Record<string, string> = {};
    try {
      scripts = (JSON.parse(readFileSync(pkgPath, 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {};
    } catch {
      scripts = {};
    }
    const manager = packageManagerFor(dir, root);
    // A manager's own word for "test" is not always the script: `bun test` runs bun's runner, so the script is always named.
    const script = (name: string): Runnable => ({ name: name === 'test' ? 'tests' : name, command: manager, args: scriptArgs(manager, name, dir, root), ...(cwd ? { cwd } : {}) });
    if (scripts.test && !/no test specified/.test(scripts.test)) found.push(script('test'));
    if (scripts.typecheck) found.push(script('typecheck'));
    if (scripts.lint) found.push(script('lint'));
  }
  if (isPythonProject(dir)) found.push({ name: 'tests', command: 'python3', args: ['-m', 'pytest', '-q'], ...(cwd ? { cwd } : {}) });
  if (existsSync(path.join(dir, 'go.mod'))) found.push({ name: 'tests', command: 'go', args: ['test', './...'], ...(cwd ? { cwd } : {}) });
  if (existsSync(path.join(dir, 'Cargo.toml'))) found.push({ name: 'tests', command: 'cargo', args: ['test'], ...(cwd ? { cwd } : {}) });
  if (existsSync(path.join(dir, 'Package.swift'))) found.push({ name: 'tests', command: 'swift', args: ['test'], ...(cwd ? { cwd } : {}) });
  return found;
}

const MARKERS = ['package.json', 'pyproject.toml', 'pytest.ini', 'setup.py', 'go.mod', 'Cargo.toml', 'Package.swift'];

/** The folders a change is in that hold a project marker, nearest first and unique, at most four. */
function touchedHomes(root: string, changed: string[]): string[] {
  const homes: string[] = [];
  for (const raw of changed) {
    const file = raw.replace(/\\/g, '/');
    if (path.posix.isAbsolute(file) || file.split('/').includes('..')) continue;
    let folder = path.posix.dirname(file);
    for (;;) {
      if (folder === '.' || folder === '/') folder = '';
      if (MARKERS.some((marker) => existsSync(path.join(root, folder, marker))) && !homes.includes(folder)) {
        homes.push(folder);
        break;
      }
      if (!folder) break;
      folder = path.posix.dirname(folder);
    }
    if (homes.length >= 4) break;
  }
  return homes;
}

/** The checks the project already has: its test, typecheck and lint scripts, run the way the project runs them. A monorepo's package, or a Python project, one folder down counts. */
export function checksFor(root: string, changed: string[] = []): Runnable[] {
  // A change names its own packages: every one it touches is checked, not only the first one that has checks.
  const touched = changed.length ? touchedHomes(root, changed) : [];
  if (touched.length) return touched.flatMap((home) => checksIn(root, home));
  for (const home of ['', ...childFolders(root)]) {
    const found = checksIn(root, home);
    if (found.length) return found;
  }
  return [];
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
  // A tool that is not installed cannot run the check at all: that is not a failure of the try (null, as for a skipped run).
  const installed = path.isAbsolute(cmd.command) ? existsSync(cmd.command) : hasTool(cmd.command);
  if (!installed) return null;
  const command: TerminalCommand = { kind: 'test', command: cmd.command, args: cmd.args, reason: 'Compares the tries of a comparison', timeoutMs: 300_000, ...(cmd.cwd ? { cwd: cmd.cwd } : {}) };
  const result = await new TerminalRunner().run(command, cwd, signal);
  // The shell's own "not found" exit: the program is missing, so the check could not run. Pytest missing from the project's Python is
  // the same, and only its last lines count, since a failing script can print that text anywhere.
  if (result.exitCode === 127) return null;
  if (cmd.command === 'python3' && /No module named pytest/.test(result.output.split('\n').slice(-3).join('\n'))) return null;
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
  const baseName = `compare-${input.id}-base`;
  const copyName = (index: number) => `compare-${input.id}-eval-${index}`;

  // 1. The cheap checks first: the checks and the reproduction on the unchanged code, in one copy.
  const before = await inCopy(input.root, baseName, input.base, async (folder) => ({
    checks: await runNamed(input.checks, folder, input.signal, run),
    reproPassed: input.reproduce ? await run(input.reproduce, folder, input.signal) : null,
  }));
  if (!before) notes.push('The unchanged code could not be copied, so the checks had nothing to compare with.');

  const tests: NewTest[] = [];
  const evidence: TryEvidence[] = [];
  const copies = new Map<number, string>();
  try {
    // 2. The same checks and the reproduction on each candidate's copy after its change.
    for (const item of candidates) {
      const made = addWorktree(input.root, copyName(item.index), item.branch!);
      if (made.ok) copies.set(item.index, made.path);
      else notes.push(`Try ${item.index + 1} could not be copied for checking.`);
    }
    const afterChecks = new Map<number, CheckOutcome[]>();
    const reproduction = new Map<number, 'fixed' | 'still_fails'>();
    for (const [index, folder] of copies) {
      const results = await runNamed(input.checks, folder, input.signal, run);
      // A check that could not run on the unchanged code has no result before: it is not counted as a fix.
      afterChecks.set(index, [...results].map(([name, pass]) => ({ name, before: before?.checks.get(name) ?? null, after: pass })));
      if (input.reproduce && before?.reproPassed === false) {
        const after = await run(input.reproduce, folder, input.signal);
        if (after !== null) reproduction.set(index, after ? 'fixed' : 'still_fails');
      }
    }

    // 3. The cross-tests only when two or more tries can still win; with fewer, they cannot change the choice.
    const stillAble = candidates.filter((item) => {
      const checks = afterChecks.get(item.index) ?? [];
      if (reproduction.get(item.index) === 'still_fails' || deletesOrWeakensTests(item.diff)) return false;
      if (checks.some((check) => check.before === true && !check.after)) return false;
      return checks.length ? checks.every((check) => check.after || check.before === false) : item.verified;
    });
    const testFiles = candidates.flatMap((item) => item.files.filter(isTestFile).map((file) => ({ author: item.index, file })));
    const crossTests = testFiles.slice(0, MAX_CROSS_TESTS);
    if (testFiles.length > MAX_CROSS_TESTS) notes.push(`Only ${MAX_CROSS_TESTS} of ${testFiles.length} new test files were run against the other tries.`);
    if (input.testCommand && crossTests.length && stillAble.length >= 2) {
      const testCommand = input.testCommand;
      for (const [position, { author, file }] of crossTests.entries()) {
        const content = fileAt(input.root, candidates.find((item) => item.index === author)!.branch!, file);
        if (content === null) continue;
        let failsOnBase = false;
        if (before) {
          const outcome = await inCopy(input.root, `${baseName}-t${position}`, input.base, (folder) => withTestFile(folder, file, content, () => run(testCommand(file), folder, input.signal)));
          failsOnBase = outcome === false;
        }
        const passesOn: number[] = [];
        for (const [index, folder] of copies) {
          const passed = await withTestFile(folder, file, content, () => run(testCommand(file), folder, input.signal));
          if (passed) passesOn.push(index);
        }
        tests.push({ author, name: `${candidateLabel(author)}: ${file}`, failsOnBase, passesOn });
      }
    }

    for (const item of input.tries) {
      const checks = afterChecks.get(item.index) ?? [];
      const ownDidNotRun = checks.length === 0 && !item.verified;
      evidence.push({
        index: item.index,
        done: item.done,
        diff: item.diff,
        filesChanged: item.files,
        changedLines: item.changedLines,
        checks,
        ownVerified: item.verified,
        deletedTests: deletesOrWeakensTests(item.diff),
        unrelatedFiles: unrelatedOf.get(item.index) ?? [],
        ...(reproduction.has(item.index) ? { reproduction: reproduction.get(item.index)! } : {}),
      });
      if (ownDidNotRun) notes.push(`Try ${item.index + 1} ran none of its checks.`);
    }
  } finally {
    for (const index of copies.keys()) removeWorktree(input.root, copyName(index));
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

/**
 * Early stop, after the run's own word is not enough: the checks run on a copy of the passing try's branch, and only when all
 * of them pass is the stop of the others allowed.
 */
export async function confirmChecks(input: { root: string; id: string; index: number; branch: string; base: string; checks: Runnable[]; signal: AbortSignal; run?: RunCommand }): Promise<boolean> {
  if (!input.checks.length) return false;
  const run = input.run ?? runWithTerminal;
  const result = await inCopy(input.root, `compare-${input.id}-confirm-${input.index}`, input.branch, async (folder) => {
    for (const check of input.checks) if ((await run(check, folder, input.signal)) !== true) return false;
    return true;
  });
  return result === true;
}

const candidateLabel = (index: number) => `Try ${index + 1}`;

/** A file's content as committed on a branch, or null when the branch has no such file. */
function fileAt(root: string, branch: string, file: string): string | null {
  const shown = spawnSync('git', ['show', `${branch}:${file}`], { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return shown.status === 0 ? shown.stdout : null;
}

/** Puts a test file's content in place for one run, then puts back whatever was there before, or removes it. */
async function withTestFile<T>(folder: string, file: string, content: string, work: () => Promise<T>): Promise<T> {
  const target = path.join(folder, file);
  const previous = existsSync(target) ? readFileSync(target, 'utf8') : null;
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
  try {
    return await work();
  } finally {
    if (previous === null) rmSync(target, { force: true });
    else writeFileSync(target, previous);
  }
}

/** Runs each check and returns its result by name. A check that could not run is left out. */
async function runNamed(checks: Runnable[], folder: string, signal: AbortSignal, run: RunCommand): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  for (const check of checks) {
    const passed = await run(check, folder, signal);
    if (passed !== null) out.set(check.name, passed);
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
