import { promises as fs } from 'node:fs';
import path from 'node:path';
import { writeAgentArtifact, type AgentArtifact } from '@/lib/code-space/agent/artifacts';
import { pathExists } from './repoMap';
import { TerminalRunner, type TerminalChunk, type TerminalRunResult } from './terminalRunner';
import type { TerminalCommand } from './terminalPolicy';
import { validateSyntaxLightweight } from '@/lib/code-space/agent/editBlocks';
import { MANUAL_REVIEW_COMMAND, SYNTAX_CHECK_COMMAND, testsFailedInOutput } from './checkCommands';
import { aloneCommand, failingTestFiles, timedOutTestNames } from './flakyTests';

export interface ValidationRunResult extends TerminalRunResult {
  kind: TerminalCommand['kind'];
  artifact?: AgentArtifact;
  /** The same command fails the same way without this run's changes (validationBaseline.ts). Reported, never repaired or blocking. */
  preExisting?: boolean;
  /** What the command printed without this run's changes, when it failed then too, though not the same way. */
  outputBefore?: string;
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

export class ValidationRunner {
  constructor(private readonly terminal = new TerminalRunner()) {}

  async detectValidationCommands(rootPath: string, changedPaths: string[] = []): Promise<TerminalCommand[]> {
    const commands: TerminalCommand[] = [];
    // A change that sits inside one nested package is validated in that package. The root's own script can fail for a reason that is not
    // the change's (live probe P27), and the person who named one package did not ask for the whole repository to be fixed.
    const nested = await nestedPackageFor(rootPath, changedPaths);
    const packageJsonPath = nested ?? (await findFirst(rootPath, ['package.json', 'frontend/package.json', 'client/package.json', 'app/package.json', 'web/package.json']));
    if (packageJsonPath) {
      const absolute = path.join(rootPath, packageJsonPath);
      const pkg = JSON.parse(await fs.readFile(absolute, 'utf8')) as { scripts?: Record<string, string>; packageManager?: string };
      const packageRoot = path.dirname(packageJsonPath);
      const cwd = path.join(rootPath, packageRoot);
      let packageManager = await detectPackageManager(cwd, pkg.packageManager);
      // A workspace package has no lock file of its own: the manager is the repository's.
      if (nested && packageManager === 'npm') packageManager = await detectPackageManager(rootPath, await rootPackageManager(rootPath));
      const scripts = pkg.scripts ?? {};
      if (scripts.typecheck) commands.push({ kind: 'typecheck', command: packageManager, args: ['run', 'typecheck'], cwd, reason: 'TypeScript/no-emit validation is available.', timeoutMs: 120_000 });
      if (scripts.lint) commands.push({ kind: 'lint', command: packageManager, args: ['run', 'lint'], cwd, reason: 'Lint validation is available.', timeoutMs: 120_000 });
      const focusedTestTargets = focusTestTargets(nested ? changedPaths.map((item) => path.posix.relative(packageRoot.replace(/\\/g, '/'), item.replace(/\\/g, '/'))) : changedPaths);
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
    }

    const pythonConfig = await findFirst(rootPath, ['pyproject.toml', 'requirements.txt', 'backend/requirements.txt', 'api/requirements.txt', 'pytest.ini', 'setup.py']);
    if (pythonConfig) {
      const cwd = path.join(rootPath, path.dirname(pythonConfig));
      commands.push({ kind: 'syntax', command: 'python3', args: ['-m', 'compileall', '.'], cwd, reason: 'Python syntax and indentation compilation is required.', timeoutMs: 120_000 });
      commands.push({ kind: 'test', command: 'python3', args: ['-m', 'pytest'], cwd, reason: 'Pytest must run for Python work; missing pytest is reported as validation output.', timeoutMs: 180_000 });
    }

    if (!commands.length && (await pathExists(rootPath, 'go.mod'))) {
      commands.push({ kind: 'test', command: 'go', args: ['test', './...'], cwd: rootPath, reason: 'Go module validation is available.', timeoutMs: 180_000 });
    }
    if (!commands.length && (await pathExists(rootPath, 'Cargo.toml'))) {
      commands.push({ kind: 'test', command: 'cargo', args: ['test'], cwd: rootPath, reason: 'Rust crate validation is available.', timeoutMs: 180_000 });
    }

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
    const files = failingTestFiles(result.output);
    const alone = aloneCommand(command, files);
    if (!alone) return result;
    const again = await this.terminal.runStreaming(alone, rootPath, () => undefined, signal);
    if (again.status !== 'passed' || testsFailedInOutput(again.output)) return { ...result, output: `${result.output}\n[Run alone again: still failing in ${files.join(', ')}.]` };
    const whole = await this.terminal.runStreaming(command, rootPath, () => undefined, signal);
    if (whole.status !== 'passed' || testsFailedInOutput(whole.output)) return { ...result, output: `${result.output}\n[${files.join(', ')} passes alone and fails with the others, twice: the tests affect each other through something they share.]` };
    return { ...whole, unsteady: files, output: `${whole.output}\n[Unsteady: ${files.join(', ')} failed once, then passed alone and in a second whole run.]` };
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
      const first = await this.terminal.runStreaming(
        command,
        rootPath,
        (chunk) => callbacks.onChunk?.(chunk, command),
        signal,
      );
      const result = command.kind === 'test' ? await this.settleTests(rootPath, command, first, signal) : first;
      const artifact = await writeAgentArtifact({
        projectRoot: rootPath,
        runId,
        kind: 'validation_report',
        content: result.output,
        summary: `${result.command}: ${result.status}`,
      });
      const validationResult = { ...result, kind: command.kind, artifact, output: truncateVisibleOutput(result.output) };
      results.push(validationResult);
      await callbacks.onResult?.(validationResult);
      if (signal?.aborted) break;
      if (validationResult.status === 'failed' && command.kind !== 'explore') break;
    }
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

function truncateVisibleOutput(output: string): string {
  return output.length > 1200 ? `${output.slice(0, 1200)}\n…\n[Full output stored as artifact]` : output;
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
