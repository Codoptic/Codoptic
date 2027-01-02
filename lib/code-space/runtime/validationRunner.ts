import { accessSync, constants as fsConstants, promises as fs } from 'node:fs';
import path from 'node:path';
import { writeAgentArtifact, type AgentArtifact } from '@/lib/code-space/agent/artifacts';
import { pathExists } from './repoMap';
import { TerminalRunner, type TerminalChunk, type TerminalRunResult } from './terminalRunner';
import type { TerminalCommand } from './terminalPolicy';
import { validateSyntaxLightweight } from '@/lib/code-space/agent/editBlocks';
import { isRecognisedCheckCommand, MANUAL_REVIEW_COMMAND, SYNTAX_CHECK_COMMAND, testsFailedInOutput } from './checkCommands';
import { SuiteWatch } from './suiteWatch';
import { failureLines, MOST_FAILURE_KEYS, shownOfCheck } from './checkOutput';
import { rerunFor, timedOutTestNames } from './flakyTests';

/** The reason on a run of the tests related to the changed files. It runs first, and never stops the whole suite from running after it. */
export const RELATED_TESTS_REASON = 'Tests related to the changed files run first.';
/** A suite that prints nothing for this long is stopped as hung. One that keeps printing is never stopped by a clock. */
const SUITE_SILENCE_MS = 4 * 60_000;
/** A suite that prints nothing and uses no processor time for this long is stopped as hung, whatever its time limit. */
const SUITE_IDLE_MS = 3 * 60_000;
/** The most a suite may run, printing or not, before it is stopped. */
const SUITE_CEILING_MS = 30 * 60_000;
/** A related run goes first only when the last whole run of the same project and command took longer than this. */
export const RELATED_FIRST_AFTER_MS = 30_000;
/** How long the whole suite took last time, per folder and command: remembered for this process only. */
const lastSuiteMs = new Map<string, number>();
const suiteKey = (cwd: string, command: string, args: string[]) => `${cwd}\0${command} ${args.join(' ')}`;
export const RELATED_TESTS_NOT_YET = 'The whole suite was not run yet.';
/** Records how long the whole suite of a folder took. Runs record it themselves; a test sets it to skip the wait. */
export function rememberSuiteDuration(cwd: string, command: string, args: string[], ms: number): void {
  lastSuiteMs.set(suiteKey(cwd, command, args), ms);
}

/** Whether a program is on the PATH here. The file is looked for, not run. */
export function hasTool(name: string, pathValue: string = process.env.PATH ?? ''): boolean {
  return pathValue.split(path.delimiter).some((dir) => {
    if (!dir) return false;
    try {
      accessSync(path.join(dir, name), fsConstants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

/** Languages whose project has a marker file but whose tool is not installed here: nothing can run their check, and that is named. */
export async function uncheckedToolchains(rootPath: string, changedPaths: string[] = []): Promise<string[]> {
  const missing = new Set<string>();
  for (const { spec } of await moduleFoldersFor(rootPath, changedPaths)) if (!hasTool(spec.command)) missing.add(spec.language);
  return [...missing];
}

const PYTHON_CONFIGS = ['pyproject.toml', 'pytest.ini', 'setup.py', 'requirements.txt'];

/** The nearest Python project folder above a changed Python file, below the root. Null when none is found. */
async function nearestPythonConfig(rootPath: string, changedPaths: string[]): Promise<string | null> {
  for (const raw of changedPaths) {
    const normalised = raw.replace(/\\/g, '/');
    if (path.posix.isAbsolute(normalised) || normalised.split('/').includes('..') || !normalised.endsWith('.py')) continue;
    let folder = path.posix.dirname(normalised);
    while (folder && folder !== '.' && folder !== '/') {
      for (const config of PYTHON_CONFIGS) {
        if (await pathExists(rootPath, path.posix.join(folder, config))) return path.posix.join(folder, config);
      }
      folder = path.posix.dirname(folder);
    }
  }
  return null;
}

export interface ValidationRunResult extends TerminalRunResult {
  kind: TerminalCommand['kind'];
  artifact?: AgentArtifact;
  /** The same command fails the same way without this run's changes (validationBaseline.ts). Reported, never repaired or blocking. */
  preExisting?: boolean;
  /** What the command printed without this run's changes, when it failed then too, though not the same way. */
  outputBefore?: string;
  /** The lines of the whole output that report a failure (failureLines), counted: what is shown of it leaves some out. */
  failureKeys?: Array<[string, number]>;
  /** Test files that failed once and then passed, alone and in a second whole run. The person is told. */
  unsteady?: string[];
}

export interface ValidationRunCallbacks {
  onStart?: (command: TerminalCommand) => void | Promise<void>;
  onChunk?: (chunk: TerminalChunk, command: TerminalCommand) => void | Promise<void>;
  onResult?: (result: ValidationRunResult) => void | Promise<void>;
}

/**
 * Progressive validation strategy order: cheap/structural gates first (syntax → typecheck → lint),
 * then behavioral gates (unit tests → integration/e2e), then the expensive full build. Running in
 * this order surfaces the smallest, fastest-to-fix failures before the slow ones.
 */
const STRATEGY_ORDER: TerminalCommand['kind'][] = ['syntax', 'format', 'typecheck', 'lint', 'test', 'e2e', 'build', 'script', 'shell', 'explore'];

export function progressiveOrder(commands: TerminalCommand[]): TerminalCommand[] {
  const rank = (kind: TerminalCommand['kind']): number => {
    const index = STRATEGY_ORDER.indexOf(kind);
    return index === -1 ? STRATEGY_ORDER.length : index;
  };
  return [...commands].sort((a, b) => rank(a.kind) - rank(b.kind));
}

/** The test, typecheck, lint and build commands of one package.json, run by the package's own manager in its folder. */
async function jsCommands(rootPath: string, packageJsonPath: string, changedPaths: string[]): Promise<TerminalCommand[]> {
  const commands: TerminalCommand[] = [];
  const nested = path.posix.dirname(packageJsonPath) !== '.';
  const absolute = path.join(rootPath, packageJsonPath);
  // A package.json that is empty or half written has no commands to offer. Left to throw, it ended the whole run (2 January 2027).
  const pkg = (await readableJson(absolute)) as { scripts?: Record<string, string>; packageManager?: string; devDependencies?: Record<string, string>; dependencies?: Record<string, string> };
  const packageRoot = path.dirname(packageJsonPath);
  const cwd = path.join(rootPath, packageRoot);
  let packageManager = await detectPackageManager(cwd, pkg.packageManager);
  // A workspace package has no lock file of its own: the manager is the repository's.
  if (nested && packageManager === 'npm') packageManager = await detectPackageManager(rootPath, await rootPackageManager(rootPath));
  const scripts = pkg.scripts ?? {};
  if (scripts.typecheck) commands.push({ kind: 'typecheck', command: packageManager, args: ['run', 'typecheck'], cwd, reason: 'TypeScript/no-emit validation is available.', timeoutMs: 120_000 });
  if (scripts.lint) commands.push({ kind: 'lint', command: packageManager, args: ['run', 'lint'], cwd, reason: 'Lint validation is available.', timeoutMs: 120_000 });
  const focusedTestTargets = focusTestTargets(nested ? changedPaths.map((item) => path.posix.relative(packageRoot.replace(/\\/g, '/'), item.replace(/\\/g, '/'))) : changedPaths);
  // Before the whole suite: the tests that import the changed source files, found by the runner itself (see testSelection.ts).
  const sourceTargets = (nested ? changedPaths.map((item) => path.posix.relative(packageRoot.replace(/\\/g, '/'), item.replace(/\\/g, '/'))) : changedPaths).map((item) => item.replace(/\\/g, '/'));
  // Only for changes to plain source files: a config, a fixture or a deleted module could change what a test imports, so the whole suite runs.
  const plainSources = sourceTargets.length > 0 && sourceTargets.every((file) => /\.[cm]?[jt]sx?$/.test(file) && !/(?:^|\/)[^/]*(?:\.config|\.setup)\.[cm]?[jt]s$/.test(file));
  // Worth its own run only when the whole suite is slow here: a fast suite is cheaper to run once.
  const slow = (lastSuiteMs.get(suiteKey(cwd, packageManager, ['run', 'test'])) ?? 0) > RELATED_FIRST_AFTER_MS;
  const runner = plainSources && scripts.test && slow ? await relatedRunnerFor(rootPath, packageRoot, pkg) : null;
  if (runner) {
    const args = runner === 'vitest' ? ['vitest', 'related', '--run', '--passWithNoTests'] : ['jest', '--findRelatedTests', '--passWithNoTests'];
    commands.push({ kind: 'test', command: 'npx', args: ['--no-install', ...args, ...sourceTargets], cwd, reason: RELATED_TESTS_REASON, timeoutMs: 180_000 });
  }
  if (scripts.test && focusedTestTargets.length) {
    commands.push({
      kind: 'test',
      command: packageManager,
      args: ['run', 'test', '--', ...focusedTestTargets],
      cwd,
      reason: 'Focused test validation for changed test/source paths is available.',
      timeoutMs: 180_000,
    });
  }
  if (scripts.test) commands.push({ kind: 'test', command: packageManager, args: ['run', 'test'], cwd, reason: 'Automated tests are available.', timeoutMs: 180_000 });
  if (scripts.build) commands.push({ kind: 'build', command: packageManager, args: ['run', 'build'], cwd, reason: 'Production build validation is available.', timeoutMs: 180_000 });
  return commands;
}

/**
 * The package.json files a change touches, nearest first, at most four, each with check scripts. A file inside another language's module
 * belongs to that module, not to the root's package (allowFallback false). Without a change: the usual root list.
 */
async function packagesFor(rootPath: string, changedPaths: string[], allowFallback = true): Promise<string[]> {
  const found: string[] = [];
  let inModule = false;
  for (const raw of changedPaths) {
    const file = raw.replace(/\\/g, '/');
    if (path.posix.isAbsolute(file) || file.split('/').includes('..') || file.split('/').includes('node_modules')) continue;
    for (const folder of folderChain(file)) {
      const manifest = path.posix.join(folder, 'package.json');
      if ((await pathExists(rootPath, manifest)) && (await hasCheckScripts(path.join(rootPath, manifest)))) {
        if (!found.includes(manifest)) found.push(manifest);
        break;
      }
      if (await moduleMarkerIn(rootPath, folder)) {
        inModule = true;
        break;
      }
    }
    if (found.length >= MAX_PACKAGES) break;
  }
  if (found.length) return found.slice(0, MAX_PACKAGES);
  if (changedPaths.length && (inModule || !allowFallback)) return [];
  const fallback = await findFirst(rootPath, ['package.json', 'frontend/package.json', 'client/package.json', 'app/package.json', 'web/package.json']);
  return fallback ? [fallback] : [];
}

const MAX_PACKAGES = 4;

/** The folders above a project file, nearest first, ending with the root (''). */
function folderChain(file: string): string[] {
  const chain: string[] = [];
  let folder = path.posix.dirname(file);
  while (folder && folder !== '.' && folder !== '/') {
    chain.push(folder);
    folder = path.posix.dirname(folder);
  }
  chain.push('');
  return chain;
}

/** What a JSON file holds when it holds an object; an empty object when it cannot be read or parsed. */
async function readableJson(absolute: string): Promise<object> {
  try {
    const value: unknown = JSON.parse(await fs.readFile(absolute, 'utf8'));
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

async function hasCheckScripts(absolute: string): Promise<boolean> {
  try {
    const pkg = JSON.parse(await fs.readFile(absolute, 'utf8')) as { scripts?: Record<string, unknown> };
    return PACKAGE_CHECK_SCRIPTS.some((name) => typeof pkg.scripts?.[name] === 'string');
  } catch {
    return false;
  }
}

const MODULE_MARKERS: Array<{ marker: string; command: string; args: string[]; reason: string; language: string }> = [
  { marker: 'go.mod', command: 'go', args: ['test', './...'], reason: 'Go module validation is available.', language: 'Go' },
  { marker: 'Cargo.toml', command: 'cargo', args: ['test'], reason: 'Rust crate validation is available.', language: 'Rust' },
  { marker: 'Package.swift', command: 'swift', args: ['test'], reason: 'Swift package validation is available.', language: 'Swift' },
];

/**
 * The Go, Cargo and Swift modules a change touches: the nearest folder with a marker, stopping at a folder that has a package of its own.
 * With no change, the root's. At most four folders. A module is checked whether or not other checks ran.
 */
async function moduleFoldersFor(rootPath: string, changedPaths: string[], only?: string): Promise<Array<{ folder: string; spec: (typeof MODULE_MARKERS)[number] }>> {
  const sources = (only !== undefined ? [only] : changedPaths).map((raw) => raw.replace(/\\/g, '/')).filter((file) => !path.posix.isAbsolute(file) && !file.split('/').includes('..'));
  const folders: string[] = [];
  const found: Array<{ folder: string; spec: (typeof MODULE_MARKERS)[number] }> = [];
  for (const file of sources.length || only !== undefined ? sources : changedPaths.length ? [] : ['']) {
    for (const folder of file ? folderChain(file) : ['']) {
      if (folder && (await pathExists(rootPath, path.posix.join(folder, 'package.json'))) && (await hasCheckScripts(path.join(rootPath, folder, 'package.json')))) break;
      const here = [];
      for (const spec of MODULE_MARKERS) if (await pathExists(rootPath, path.posix.join(folder, spec.marker))) here.push(spec);
      if (here.length) {
        if (!folders.includes(folder)) {
          folders.push(folder);
          for (const spec of here) found.push({ folder, spec });
        }
        break;
      }
    }
    if (folders.length >= MAX_PACKAGES) break;
  }
  return found;
}

async function moduleMarkerIn(rootPath: string, folder: string): Promise<boolean> {
  for (const spec of MODULE_MARKERS) if (await pathExists(rootPath, path.posix.join(folder, spec.marker))) return true;
  return false;
}

async function moduleChecks(rootPath: string, changedPaths: string[]): Promise<TerminalCommand[]> {
  const commands: TerminalCommand[] = [];
  for (const { folder, spec } of await moduleFoldersFor(rootPath, changedPaths)) {
    if (!hasTool(spec.command)) continue;
    commands.push({ kind: 'test', command: spec.command, args: spec.args, cwd: path.join(rootPath, folder), reason: spec.reason, timeoutMs: 180_000 });
  }
  return commands;
}

/** The command as a person types it: a goal's checks run as `bash -c "npm test"`. */
const asTyped = (command: TerminalCommand) => (command.command === 'bash' && command.args[0] === '-c' ? command.args[1] ?? '' : [command.command, ...command.args].join(' '));

export class ValidationRunner {
  constructor(
    private readonly terminal = new TerminalRunner(),
    private readonly limits: { silenceMs: number; ceilingMs: number; idleMs?: number } = { silenceMs: SUITE_SILENCE_MS, ceilingMs: SUITE_CEILING_MS },
  ) {}

  async detectValidationCommands(rootPath: string, changedPaths: string[] = []): Promise<TerminalCommand[]> {
    const commands: TerminalCommand[] = [];
    // Every module the change touches is checked, whatever else runs. A package's checks run in its own folder, and not at the root (live
    // probe P27); the root's own test runs too when the change touches more than one folder, or a file at the root.
    const modules = await moduleChecks(rootPath, changedPaths);
    const packages = await packagesFor(rootPath, changedPaths, modules.length === 0);
    for (const packageJsonPath of packages) {
      commands.push(...(await jsCommands(rootPath, packageJsonPath, changedPaths)));
    }
    const subfolders = new Set([...packages.filter((item) => item !== 'package.json').map((item) => path.posix.dirname(item)), ...modules.map((item) => path.relative(rootPath, item.cwd ?? rootPath)).filter((item) => item && item !== '.')]);
    const rootFile = changedPaths.some((raw) => !raw.replace(/\\/g, '/').includes('/'));
    if (changedPaths.length && (subfolders.size > 1 || rootFile) && !packages.includes('package.json') && (await pathExists(rootPath, 'package.json')) && (await hasCheckScripts(path.join(rootPath, 'package.json')))) {
      commands.push(...(await jsCommands(rootPath, 'package.json', changedPaths)).filter((item) => item.reason === 'Automated tests are available.'));
    }

    const pythonConfig = (await findFirst(rootPath, ['pyproject.toml', 'requirements.txt', 'backend/requirements.txt', 'api/requirements.txt', 'pytest.ini', 'setup.py'])) ?? (await nearestPythonConfig(rootPath, changedPaths));
    if (pythonConfig) {
      const cwd = path.join(rootPath, path.dirname(pythonConfig));
      commands.push({ kind: 'syntax', command: 'python3', args: ['-m', 'compileall', '.'], cwd, reason: 'Python syntax and indentation compilation is required.', timeoutMs: 120_000 });
      commands.push({ kind: 'test', command: 'python3', args: ['-m', 'pytest'], cwd, reason: 'Pytest must run for Python work; missing pytest is reported as validation output.', timeoutMs: 180_000 });
    }

    // Only when the tool is installed: otherwise the run names the language as not checked (uncheckedToolchains).
    commands.push(...modules);

    // Look harder before giving up on a test (GM-2): a Makefile, a Gradle or Maven build, tox, or a command the
    // project's own instructions name. Only when no test command was found above.
    if (!commands.some((command) => command.kind === 'test')) {
      commands.push(...(await fallbackTestCommands(rootPath)));
    }

    return commands;
  }

  /**
   * A test that failed is run once more alone, and when it passes the whole run is repeated: only a run that then passes was unsteady.
   * One that passes alone and fails with the others again is a real fault, since something the tests share is broken. A run that hit its time limit names the tests that hung, and is not run again (it would hang again).
   */
  private async settleTests(rootPath: string, command: TerminalCommand, result: TerminalRunResult, signal?: AbortSignal): Promise<TerminalRunResult & Pick<ValidationRunResult, 'unsteady'>> {
    if (result.status !== 'failed' && !result.timedOut) return result;
    const hung = timedOutTestNames(result.output);
    if (result.timedOut) {
      const note = hung.length ? `Hung until the time limit: ${hung.join('; ')}.` : 'Stopped at the time limit; the output names no test that hung.';
      return { ...result, output: `${result.output}\n[${note}]` };
    }
    const rerun = rerunFor(command, result.output);
    if (!rerun) return result;
    const again = await this.terminal.runStreaming(rerun.alone, rootPath, () => undefined, signal);
    if (again.status !== 'passed' || testsFailedInOutput(again.output)) return { ...result, output: `${result.output}\n[Run alone again: still failing in ${rerun.targets.join(', ')}.]` };
    const whole = await this.terminal.runStreaming(command, rootPath, () => undefined, signal);
    if (whole.status !== 'passed' || testsFailedInOutput(whole.output)) return { ...result, output: `${result.output}\n[${rerun.targets.join(', ')} passes alone and fails with the others, twice: the tests affect each other through something they share.]` };
    return { ...whole, unsteady: rerun.targets, output: `${whole.output}\n[Unsteady: ${rerun.targets.join(', ')} failed once, then passed alone and in a second whole run.]` };
  }

  /**
   * Runs a test command. At its time limit it is not stopped while it still prints: it is stopped after `silenceMs` without output,
   * or at `ceilingMs` in all. One that is silent and idle is stopped sooner (suiteWatch.ts). Either stop is reported as a hang, and named.
   * With `pastLimit` false its time limit is the end, as for a goal's own checks: only the idle rule is added.
   */
  private async runSuite(command: TerminalCommand, rootPath: string, onChunk: (chunk: TerminalChunk) => void | Promise<void>, signal?: AbortSignal, pastLimit = true): Promise<TerminalRunResult> {
    const stop = new AbortController();
    const linked = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
    let lastOutputAt = Date.now();
    let hung = false;
    let watch: NodeJS.Timeout | undefined;
    let silentMs = 0;
    const hang = () => {
      // Taken now: a runner that is stopped prints its last words, and the note then said "for 0 minutes".
      silentMs = Date.now() - lastOutputAt;
      hung = true;
      stop.abort();
    };
    const idleMs = this.limits.idleMs ?? SUITE_IDLE_MS;
    const idle = new SuiteWatch(idleMs, command.cwd ?? rootPath, hang);
    let finish!: (result: TerminalRunResult) => void;
    const finished = new Promise<TerminalRunResult>((resolve) => (finish = resolve));
    const first = await this.terminal.runStreaming(
      command,
      rootPath,
      (chunk) => {
        lastOutputAt = Date.now();
        idle.printed();
        return onChunk(chunk);
      },
      linked,
      {
        onSpawn: (pid) => idle.started(pid),
        detachOnTimeout: !pastLimit ? undefined : {
          maxTotalMs: this.limits.ceilingMs,
          onDetach: () => {
            watch = setInterval(() => {
              if (hung || Date.now() - lastOutputAt < this.limits.silenceMs) return;
              void idle.nameRunning().finally(hang);
              clearInterval(watch);
            }, Math.max(50, Math.floor(this.limits.silenceMs / 4)));
          },
          onFinish: (result) => finish(result),
        },
      },
    );
    const result = first.detached ? await finished : first;
    if (watch) clearInterval(watch);
    idle.stop();
    if (!hung) return result;
    const named = timedOutTestNames(result.output);
    const silent = silentMs < 90_000 ? `${Math.round(silentMs / 1_000)} seconds` : `${Math.round(silentMs / 60_000)} minutes`;
    const going = idle.stillRunning.length ? ` Still running when it was stopped: ${idle.stillRunning.join(', ')}. A test file that ends but does not exit has often left a server, a timer or a connection open.` : '';
    return { ...result, status: 'failed', output: `${result.output}\n[Hung: printed nothing for ${silent}.${named.length ? ` Named by the output: ${named.join('; ')}.` : ''}${going}]` };
  }

  async runValidationCommands(
    rootPath: string,
    runId: string,
    commands: TerminalCommand[],
    signal?: AbortSignal,
    callbacks: ValidationRunCallbacks = {},
    changedPaths: string[] = [],
  ): Promise<ValidationRunResult[]> {
    if (!commands.length) {
      // No test or build exists. A syntax check of the changed files is the fallback, and it is labelled as one (GM-2).
      const syntax = await syntaxCheckChangedFiles(rootPath, runId, changedPaths);
      if (syntax) return [syntax];
      const missing = await uncheckedToolchains(rootPath, changedPaths);
      if (missing.length) {
        return [{ kind: 'typecheck', command: MANUAL_REVIEW_COMMAND, status: 'skipped', output: `not checked: ${missing.join(', ')}. Its tool is not installed here, so its check did not run.`, durationMs: 0 }];
      }
      return [
        {
          kind: 'typecheck',
          command: MANUAL_REVIEW_COMMAND,
          status: 'skipped',
          output: 'No project-specific validation command was detected. Treat the patch as unverified until an appropriate compile/test command is run manually.',
          durationMs: 0,
        },
      ];
    }

    const results: ValidationRunResult[] = [];
    for (const command of commands) {
      await callbacks.onStart?.(command);
      const first = command.kind === 'test'
        ? await this.runSuite(command, rootPath, (chunk) => callbacks.onChunk?.(chunk, command), signal)
        : isRecognisedCheckCommand(asTyped(command))
          ? await this.runSuite(command, rootPath, (chunk) => callbacks.onChunk?.(chunk, command), signal, false)
          : await this.terminal.runStreaming(command, rootPath, (chunk) => callbacks.onChunk?.(chunk, command), signal);
      const result = command.kind === 'test' ? await this.settleTests(rootPath, command, first, signal) : first;
      if (command.kind === 'test' && command.reason === 'Automated tests are available.') lastSuiteMs.set(suiteKey(command.cwd ?? rootPath, command.command, command.args), result.durationMs);
      const artifact = await writeAgentArtifact({
        projectRoot: rootPath,
        runId,
        kind: 'validation_report',
        content: result.output,
        summary: `${result.command}: ${result.status}`,
      });
      const validationResult = { ...result, kind: command.kind, artifact, output: shownOfCheck(result.output, result.status === 'failed' || testsFailedInOutput(result.output), artifact.artifactId), ...(result.status === 'failed' ? { failureKeys: Array.from(failureLines(result.output)).slice(0, MOST_FAILURE_KEYS) } : {}) };
      results.push(validationResult);
      await callbacks.onResult?.(validationResult);
      if (signal?.aborted) break;
      // A failed related run stops here: the whole suite is not run after it, and the person is told so.
      if (validationResult.status === 'failed' && command.kind !== 'explore') {
        if (command.reason === RELATED_TESTS_REASON) validationResult.output = `${validationResult.output}\n[${RELATED_TESTS_NOT_YET}]`;
        break;
      }
    }
    // A language whose tool is missing is named beside the checks that did run, never left out of the result.
    const missing = await uncheckedToolchains(rootPath, changedPaths);
    if (missing.length) results.push({ kind: 'typecheck', command: MANUAL_REVIEW_COMMAND, status: 'skipped', output: `not checked: ${missing.join(', ')}. Its tool is not installed here, so its check did not run.`, durationMs: 0 });
    return results;
  }
}

const SYNTAX_EXTENSIONS = /\.(?:tsx?|jsx?|mjs|cjs|json|py)$/i;

/**
 * Syntax-check the changed files that have a checker, as Aider does when no test or linter is configured.
 * Returns null when no changed file can be checked, so the caller reports that nothing ran.
 */
export async function syntaxCheckChangedFiles(rootPath: string, runId: string, changedPaths: string[]): Promise<ValidationRunResult | null> {
  const files = changedPaths.filter((file) => SYNTAX_EXTENSIONS.test(file));
  if (!files.length) return null;
  const started = Date.now();
  const problems: string[] = [];
  for (const file of files) {
    const content = await fs.readFile(path.join(rootPath, file), 'utf8').catch(() => null);
    if (content === null) continue; // deleted or unreadable: nothing to check
    for (const diagnostic of validateSyntaxLightweight(file, content)) problems.push(`${file}: ${diagnostic.message}`);
  }
  const output = problems.length ? problems.join('\n') : `Syntax check passed for ${files.length} changed file(s). This is not a test or build.`;
  const artifact = await writeAgentArtifact({ projectRoot: rootPath, runId, kind: 'validation_report', content: output, summary: `${SYNTAX_CHECK_COMMAND}: ${problems.length ? 'failed' : 'passed'}` });
  return {
    kind: 'syntax',
    command: SYNTAX_CHECK_COMMAND,
    status: problems.length ? 'failed' : 'passed',
    output,
    durationMs: Date.now() - started,
    artifact,
  } as ValidationRunResult;
}

/** Commands a project names for its checks, from its Makefile, Gradle or Maven build, tox, or its own instructions. */
async function fallbackTestCommands(rootPath: string): Promise<TerminalCommand[]> {
  const commands: TerminalCommand[] = [];
  const cwd = rootPath;
  const read = (file: string) => fs.readFile(path.join(rootPath, file), 'utf8').catch(() => '');
  const makefile = await read('Makefile');
  if (/^test\s*:/m.test(makefile)) commands.push({ kind: 'test', command: 'make', args: ['test'], cwd, reason: 'The Makefile has a test target.', timeoutMs: 180_000 });
  if ((await pathExists(rootPath, 'gradlew')) && ((await pathExists(rootPath, 'build.gradle')) || (await pathExists(rootPath, 'build.gradle.kts')))) {
    commands.push({ kind: 'test', command: './gradlew', args: ['test'], cwd, reason: 'The Gradle build has a wrapper.', timeoutMs: 180_000 });
  }
  if (await pathExists(rootPath, 'pom.xml')) commands.push({ kind: 'test', command: 'mvn', args: ['-q', 'test'], cwd, reason: 'The Maven build is present.', timeoutMs: 180_000 });
  if (/^\[testenv/m.test(await read('tox.ini'))) commands.push({ kind: 'test', command: 'python3', args: ['-m', 'tox'], cwd, reason: 'tox.ini defines a test environment.', timeoutMs: 180_000 });
  for (const file of ['AGENTS.md', 'CLAUDE.md']) {
    for (const words of documentedCheckCommands(await read(file))) {
      const kind: TerminalCommand['kind'] = words.includes('lint') ? 'lint' : words.includes('build') ? 'build' : words.includes('typecheck') ? 'typecheck' : 'test';
      const [command, ...args] = words;
      if (!command || commands.some((existing) => existing.command === command && existing.args.join(' ') === args.join(' '))) continue;
      commands.push({ kind, command, args, cwd, reason: `Named as a check in ${file}.`, timeoutMs: 180_000 });
    }
  }
  return commands;
}

/**
 * Exact check commands that a project document lists in a code block. Only the allow-listed forms run: no shell
 * operators, substitutions or arbitrary programs, because a document in the repository is not trusted to run code.
 */
const DOCUMENTED_CHECK =
  /^(?:(?:npm|pnpm|yarn|bun) (?:run )?(?:test|lint|build|typecheck)|(?:python3? -m )?pytest(?: [\w./:=-]+)*|go test \.\/\.\.\.|cargo (?:test|check|clippy)|make (?:test|check|build)|\.\/gradlew (?:test|check|build)|mvn(?: -q)? (?:test|verify))$/;

export function documentedCheckCommands(markdown: string): string[][] {
  const found: string[][] = [];
  let inFence = false;
  for (const raw of markdown.split(/\r?\n/)) {
    if (/^\s*```/.test(raw)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) continue;
    const line = raw.trim().replace(/^\$\s+/, '');
    if (!DOCUMENTED_CHECK.test(line)) continue;
    found.push(line.split(/\s+/));
  }
  return found;
}

/** The runner's command for the tests related to changed files, when the package has one installed: vitest or jest. */
async function relatedRunnerFor(rootPath: string, packageRoot: string, pkg: { devDependencies?: Record<string, string>; dependencies?: Record<string, string> }): Promise<string | null> {
  const has = (name: string) => Boolean(pkg.devDependencies?.[name] ?? pkg.dependencies?.[name]);
  for (const name of ['vitest', 'jest']) {
    if (has(name) && (await pathExists(rootPath, path.posix.join(packageRoot.replace(/\\/g, '/'), 'node_modules', '.bin', name)))) return name;
  }
  return null;
}

async function findFirst(root: string, relativePaths: string[]): Promise<string | null> {
  for (const relativePath of relativePaths) {
    if (await pathExists(root, relativePath)) return relativePath;
  }
  return null;
}

export async function detectPackageManager(rootPath: string, packageManager?: string): Promise<string> {
  if (packageManager?.startsWith('pnpm')) return 'pnpm';
  if (packageManager?.startsWith('yarn')) return 'yarn';
  if (packageManager?.startsWith('bun')) return 'bun';
  if (await pathExists(rootPath, 'pnpm-lock.yaml')) return 'pnpm';
  if (await pathExists(rootPath, 'yarn.lock')) return 'yarn';
  if (await pathExists(rootPath, 'bun.lockb')) return 'bun';
  return 'npm';
}

const PACKAGE_CHECK_SCRIPTS = ['typecheck', 'lint', 'test', 'build'];

async function rootPackageManager(rootPath: string): Promise<string | undefined> {
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(rootPath, 'package.json'), 'utf8')) as { packageManager?: unknown };
    return typeof pkg.packageManager === 'string' ? pkg.packageManager : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The `package.json` of the one nested package that holds every changed file, when it has a check of its own. Nothing when a changed file
 * is at the root, outside the repository, or in another package, when a folder on the way is not a package, or when there are no changes:
 * the caller then validates at the root, as before.
 */
export async function nestedPackageFor(rootPath: string, changedPaths: string[]): Promise<string | null> {
  if (!changedPaths.length) return null;
  let found: string | null = null;
  for (const raw of changedPaths) {
    const normalised = raw.replace(/\\/g, '/');
    if (path.posix.isAbsolute(normalised) || normalised.split('/').includes('..')) return null;
    let folder = path.posix.dirname(normalised);
    let own: string | null = null;
    while (folder && folder !== '.' && folder !== '/') {
      if (folder.split('/').includes('node_modules')) return null;
      if (await pathExists(rootPath, path.posix.join(folder, 'package.json'))) {
        own = path.posix.join(folder, 'package.json');
        break;
      }
      folder = path.posix.dirname(folder);
    }
    if (!own) return null;
    if (found && found !== own) return null;
    found = own;
  }
  if (!found) return null;
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(rootPath, found), 'utf8')) as { scripts?: Record<string, unknown> };
    return PACKAGE_CHECK_SCRIPTS.some((name) => typeof pkg.scripts?.[name] === 'string') ? found : null;
  } catch {
    return null;
  }
}

function focusTestTargets(changedPaths: string[]): string[] {
  const targets = changedPaths
    .map((item) => item.replace(/\\/g, '/'))
    .filter((item) => /\.(test|spec)\.(tsx?|jsx?)$/.test(item) || /(^|\/)(__tests__|tests?)\//.test(item))
    .slice(0, 8);
  return Array.from(new Set(targets));
}
