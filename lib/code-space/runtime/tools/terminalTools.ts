import { DISK_SEARCH_HELD, leftTheProject, outsideNote, searchesWholeDisk } from './lostHelper';
import { takenOutMessage } from '../othersWork';
import { commandEnded, commandStarted } from '../run/commandBusy';
import { ensureRunTempDir } from '../runTempDir';
import { recordShellChanges, snapshotBeforeShell } from '../shellChanges';
import { formatSandboxDenied, readOnlyShellAvailable, sandboxDeniedOutput, sandboxEnabled } from '../sandboxRuntime';
import { holdingWrites } from '../evalHold';
import { LiveOutput } from '../liveOutput';
import { type ToolCall } from '@/lib/agent/providers';
import { existsSync, lstatSync, promises as fs, realpathSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { redactTerminalOutput, type TerminalCommand } from '../terminalPolicy';
import { clampCommandTimeout, stripAnsi, type TerminalRunResult } from '../terminalRunner';
import { collapseCarriageReturns } from '../liveOutput';
import { isRecognisedCheckCommand, ranNoTests } from '../checkCommands';
import { relatedTestsLine } from '../testSelection';
import { checkCacheKey, lookupCheck, markCheckUnsure, storeCheck } from '../checkCache';
import { runStateKey } from '../workingTreeStamp';
import { waitForJob, backgroundJobsOfRun, jobControllers, STOPPED_BY_PERSON, stopJobsOf, type BackgroundJob } from '../backgroundJobs';
import { armForegroundDetach, clearForegroundDetach } from '../foregroundDetach';

const BACKGROUND_MAX_TIMEOUT_MS = 3_600_000;
import { createFileCheckpoint } from '../checkpointManager';
import { analyzeShellCommand } from '../shell/parse';
import { smallDeletion } from '../smallDeletion';
import { neverAsks } from '../fullAccess';
import { decideShellCommand, isReadOnlyShellLine } from '../shell/policy';
import path from 'node:path';
import { CREDENTIAL_FOLDERS } from '@/lib/security/pathGuard';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  formatAutonomyBlockedToolMessage,
  isAutonomyPolicyFailureRecoverable,
} from '../autonomyPolicy';
import {
  startBackgroundJob,
  appendJobOutput,
  matchNotifyPattern,
  completeJob,
  getBackgroundJob,
  recordJobProcess,
} from '../backgroundJobs';
import { writeAgentArtifact } from '@/lib/code-space/agent/artifacts';
import { clipHeadTail } from '../outputClip';
import {
  createPtySession,
  writePtySession,
  getPtySession,
  readPtySession,
  waitForPtySession,
  signalPtySession,
  disposePtySession,
} from '../ptySessionManager';
import { CodeAgentContext, ToolExecutionResult } from './context';
import { MAX_TOOL_OUTPUT, str } from './shared';
import type { ToolHost } from './host';
import { isInsideReal } from '../realPath';
import { noteRunLine } from '../loopJournal/evidence';
import { foldTerminalInput, isShellProcess, typesCd, writesRelative } from '../terminalInput';
import { followFolder, startFolder, type FolderState } from '../terminalFolder';

/** The folder a terminal's shell is in: the one followed from its cd lines, or the folder it started in. */
function folderOf(session: { rootPath: string; folder?: FolderState }): FolderState {
  return session.folder ?? startFolder(session.rootPath);
}

function tempDirOption(runId: string | undefined): { tempDir?: string } {
  const tempDir = ensureRunTempDir(runId);
  return tempDir ? { tempDir } : {};
}

export function isValidationLikeCommand(command: string, output: string): boolean {
  const combined = `${command}\n${output}`;
  return (
    /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:lint|test|typecheck|build|verify|check|compile|format)(?:\b|:)/i.test(
      command,
    ) ||
    /\b(?:eslint|tsc|vitest|jest|mocha|pytest|ruff|mypy|go\s+test|cargo\s+test|cargo\s+check)\b/i.test(
      command,
    ) ||
    /\b(?:error|warning)\s+['"`]?[^'"`\n]+['"`]?\s+(?:is\s+)?(?:defined|assigned|never|not|missing|unexpected|invalid)/i.test(
      combined,
    ) ||
    /\b(?:prefer-const|no-unused-vars|@typescript-eslint\/|TS\d{4}|SyntaxError|TypeError|AssertionError)\b/i.test(
      combined,
    )
  );
}

/**
 * What a helper itself created inside the folders it may write: the files its edit tool made (the ledger says the file did
 * not exist before), and a folder only when every file in it was created that way. These are the only things the helper may
 * delete without approval; a file that was already there, tracked or hand-written, is not its to remove (QA F11).
 */
export async function helperCreatedPaths(ctx: Pick<CodeAgentContext, 'root' | 'writeAllowlist' | 'ledger'>): Promise<Set<string>> {
  const created = new Set<string>();
  for (const [file, entry] of ctx.ledger) if (!entry.deleted && entry.existedBefore === false) created.add(file.replace(/\\/g, '/'));
  const result = new Set<string>();
  let visited = 0;
  const walk = async (relative: string): Promise<boolean> => {
    if (visited > 5000) return false;
    visited += 1;
    let entries;
    try {
      entries = await fs.readdir(path.join(ctx.root, relative), { withFileTypes: true });
    } catch {
      return false;
    }
    let allCreated = true;
    for (const entry of entries) {
      const child = `${relative.replace(/\/$/, '')}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!(await walk(child))) allCreated = false;
      } else if (created.has(child)) result.add(child);
      else allCreated = false;
    }
    if (allCreated) result.add(relative.replace(/\/$/, ''));
    return allCreated;
  };
  for (const folder of ctx.writeAllowlist ?? []) {
    const base = folder.replace(/\/$/, '');
    await walk(base);
    // The folder itself is never deletable, even when everything in it was created.
    result.delete(base);
  }
  return result;
}

/**
 * What the main agent may delete without asking (decided with the user, 26 December 2026): files this run itself created, that
 * git does not track, and folders holding nothing else. Anything that was there before still asks.
 */
export async function runCreatedPaths(ctx: Pick<CodeAgentContext, 'root' | 'ledger'>): Promise<Set<string>> {
  const mine: string[] = [];
  for (const [file, entry] of ctx.ledger) {
    if (entry.deleted || entry.existedBefore !== false) continue;
    const info = await fs.lstat(path.join(ctx.root, file)).catch(() => null);
    if (info?.isFile()) mine.push(file.replace(/\\/g, '/'));
  }
  if (!mine.length) return new Set();
  const tracked = await trackedByGit(ctx.root, mine);
  const result = new Set(mine.filter((file) => !tracked.has(file)));
  const folders = new Set<string>();
  for (const file of result) for (let dir = path.posix.dirname(file); dir !== '.'; dir = path.posix.dirname(dir)) folders.add(dir);
  // Deepest first, so a folder of folders counts once each of them does.
  for (const dir of Array.from(folders).sort((a, b) => b.split('/').length - a.split('/').length)) {
    const entries = await fs.readdir(path.join(ctx.root, dir)).catch(() => null);
    if (entries?.length && entries.every((name) => result.has(`${dir}/${name}`))) result.add(dir);
  }
  return result;
}

/** Programs that can put a file the person already had at a path that was empty: deleting that path afterwards would lose it. */
const MOVERS = /\b(?:mv|git|ln|rsync|rename|ditto|install|unlink|trash)\b/;

/**
 * The places an `rm` in this line names where nothing is now. Deleting nothing needs no one's approval, and whatever is there later in
 * the line is what the line itself made: `rm -f out.json && npm test && rm -f out.json` asked the person about a file that was already
 * gone, after two runs of the same line had gone through (a small to-do task, 2 January 2027).
 */
export function absentDeletions(line: string, root: string, cwd: string): Set<string> {
  const absent = new Set<string>();
  if (MOVERS.test(line)) return absent;
  const real = (folder: string): string | null => {
    for (let at = folder; ; at = path.dirname(at)) {
      try {
        return path.join(realpathSync(at), path.relative(at, folder));
      } catch {
        if (at === path.dirname(at)) return null;
      }
    }
  };
  const realRoot = real(root);
  for (const { argv } of analyzeShellCommand(line).commands) {
    if (path.basename(argv[0] ?? '') !== 'rm') continue;
    for (const word of argv.slice(1)) {
      if (word.startsWith('-') || /[$`~*?[\]{}!\\]/.test(word)) continue;
      const place = path.resolve(cwd, word);
      const inside = path.relative(root, place).split(path.sep).join('/');
      if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) continue;
      // A link on the way could lead out of the project.
      if (real(path.dirname(place)) !== path.join(realRoot ?? root, path.dirname(inside))) continue;
      if (lstatSync(place, { throwIfNoEntry: false }) === undefined) absent.add(inside);
    }
  }
  return absent;
}

/** The files among these that git tracks. All of them when git cannot say, so nothing is taken for untracked by mistake. */
async function trackedByGit(root: string, files: string[]): Promise<Set<string>> {
  if (!hasRepositoryAbove(root)) return new Set();
  const listed = await new Promise<string | null>((resolve) => execFile('git', ['ls-files', '-z', '--', ...files.map((file) => `:(literal)${file}`)], { cwd: root, timeout: 20_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => resolve(error ? null : stdout)));
  return new Set(listed === null ? files : listed.split('\0').filter(Boolean));
}

function hasRepositoryAbove(root: string): boolean {
  for (let dir = root; ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, '.git'))) return true;
    if (dir === path.dirname(dir)) return false;
  }
}

/** Saves the files as they are now to a rewind point, so a deletion can be undone. False when that did not work. */
async function keepCopies(ctx: CodeAgentContext, files: string[]): Promise<boolean> {
  try {
    const checkpoint = await createFileCheckpoint({ projectRoot: ctx.root, projectId: ctx.projectId, runId: ctx.runId, reason: 'Before the agent deleted files', files });
    ctx.checkpoints.push(checkpoint);
    await ctx.onCheckpoint?.(checkpoint);
    await ctx.emitRuntime('checkpoint.created', { checkpointId: checkpoint.id, files: checkpoint.files.map((file) => file.path) });
    return true;
  } catch {
    return false;
  }
}

/** The folder a line starts by going to, when it is not on this computer: a habit from other sandboxes (`cd /workspace`), and nothing a person can approve. */
export function missingFolder(line: string): string | null {
  const target = /^\s*cd\s+(["']?)(\/[^\s"';&|$`]*)\1(?=\s|;|&|\||$)/.exec(line)?.[2];
  return target && !existsSync(target) ? target : null;
}

export const INLINE_SCRIPT = /^(?:node|python3?|ruby|perl|php|deno|bun)$/i;

/** Say what to do instead of a gated command; "ask the user" sent models into a dozen rewordings of the same one-liner. */
export function gatedCommandMessage(commandName: string, args: string[]): string {
  const shown = `${commandName} ${args.join(' ')}`.slice(0, 200);
  const inline =
    INLINE_SCRIPT.test(commandName) &&
    args.some((arg) => /^(?:-e|-c|--eval|--print|-p)$/.test(arg));
  if (inline) {
    return `Command "${shown}" is an inline script, which terminal policy does not run, and rewording it will not help. To try code, write it to a file with create_files (for example .agent/scratch/check.mjs) and run it with run_command {command: "${commandName}", args: [".agent/scratch/check.mjs"]}; to check behaviour that should stay checked, add a test to the project's test files and run that.`;
  }
  return `Command "${shown}" is gated by terminal policy (shell interpreters, inline scripts, recursive or forced deletes, installs, pushes and uploads) and was not run. Use a direct command that does not need those, or ask the user to run it.`;
}

/** The shell model-written command lines run in. bash when present (its syntax is what models write), else sh. */
export function agentShell(): string {
  return existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
}

/** Quote one argv word for a POSIX shell (legacy calls that still pass command + args separately). */
function shellQuote(word: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

function formatSeconds(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/**
 * Run a shell command line (bash -c). Pipes, &&, ||, ;, redirects, globs, substitutions and
 * here-documents all work. Each simple command in the line, including substitutions, is judged by
 * shell/policy.ts: denied commands never run; "ask" commands run under full access and park for
 * approval at lower autonomy levels; the rest run directly. Output comes back with the exit code and
 * wall time; long output keeps its head and tail and the full log is saved as an artifact.
 */
/**
 * A reviewer's command. The project is held read-only by the operating system and the network is off, so it needs no
 * approval and cannot change the work it reviews; the policy's outright refusals still apply. In re-bench sys18 the ten
 * reviewers could not run anything ("no run_command tool"), and an export the spec named and the rebuild left out cost
 * 14 hidden tests, where one require would have shown it.
 */
/**
 * What the result line says about this shell. Beside a failed test, "project read-only" read as the reason it failed, and a writer copied
 * the project to a temporary folder to test there (hard benchmark plain-2), so a failure names the limit only when it met it.
 */
function shellLimit(status: string, output: string): string {
  if (status === 'passed') return ' · project read-only';
  // A port, a process or a socket that is refused is not the project.
  return output.split('\n').some((line) => /read-only file system|EROFS|EPERM|operation not permitted/i.test(line) && !/\b(listen|bind|connect|kill|spawn|socket|setpriority)\b/i.test(line)) ? ' · this shell cannot change the project: change files with your edit tools' : '';
}

async function runReadOnlyShell(call: ToolCall, ctx: CodeAgentContext, line: string, cwd: string): Promise<ToolExecutionResult> {
  if (call.input.background === true || call.input.run_in_background === true) {
    return { content: 'A reviewer runs commands in the foreground only: run it without background.', isError: true, recoverable: true };
  }
  const tempDir = ensureRunTempDir(ctx.runId);
  const shellDecision = decideShellCommand(line, { root: ctx.root, cwd, sandboxActive: true, ...(tempDir ? { tempDir } : {}) });
  if (shellDecision.verdict === 'deny') {
    return { refused: 'always_blocked', content: `Command refused (blocked at every autonomy level): ${shellDecision.reasons.join('; ')}.`, isError: true, recoverable: true };
  }
  if (shellDecision.secrets) {
    return { content: `Command refused: it reads or copies a secret (${shellDecision.secrets.join(', ')}), which a reviewer may not do. Read a template such as .env.example instead.`, isError: true, recoverable: true };
  }
  const timeoutMs = clampCommandTimeout(Number(call.input.timeoutMs) || undefined);
  const ran = await ctx.terminal.run(
    { kind: 'shell', command: agentShell(), args: ['-c', line], cwd, reason: str(call.input.description) || 'Reviewer check.', timeoutMs, display: line },
    ctx.root,
    ctx.signal,
    { allowRisky: true, readOnlyProject: true, extraDirs: ctx.extraDirs, ...(tempDir ? { tempDir } : {}) },
  );
  const status = ran.status === 'passed' ? 'Exit code 0' : ran.status === 'skipped' ? 'Not run' : `Failed (${ran.status})`;
  return {
    content: `${status} · ${Math.round(ran.durationMs)}ms${shellLimit(ran.status, ran.output)}\n$ ${line}\n${clipHeadTail(ran.output, MAX_TOOL_OUTPUT, 'reviewer') || '(no output)'}`,
    isError: ran.status !== 'passed',
    recoverable: true,
    // The record a loop journal checks a stage against. Without it a helper's own checks never counted, and it was held until it gave up.
    command: line,
    exitCode: ran.timedOut || ran.status === 'skipped' ? null : (ran.exitCode ?? null),
  };
}

/** Whether the line runs sudo as a program, not as text in quotes or a comment. */
const runsSudo = (line: string): boolean => /(^|[\s;&|(])sudo(\s|$)/.test(shellCodeOnly(line));
/** What sudo says when it wants a password this shell cannot give. */
const SUDO_NEEDS_PASSWORD = /a password is required|a terminal is required|no tty present|incorrect password|Sorry, try again/i;
/**
 * sudo needs a password or a terminal. Escalating the sandbox does not supply either, so the note says so instead of
 * sending the model to escalateSandbox.
 */
const SUDO_NOTE = '\nsudo needs an administrator password, which this shell cannot enter, and escalateSandbox does not supply one. Do the step another way, or ask the person to run it in their own terminal.';

/** The note after a command the sandbox stopped: the way out for a write, or the truth for sudo. */
export function sandboxDeniedNote(line: string, runsAtOnce: boolean): string {
  if (runsSudo(line)) return SUDO_NOTE;
  return `\n${formatSandboxDenied('syscall', 'the shell sandbox stopped a write outside the project, temporary folders and tool caches')}\nIf this write is needed, run the command again with escalateSandbox:true. ${runsAtOnce ? 'It runs at once: nobody is asked. Do that before you report the step as impossible or done another way.' : 'The person approves it. Otherwise change it to write inside the project.'}`;
}

/** `serve &` as `serve`. An `&&`, an escaped `\&` and an `&` inside the line stay. */
export const withoutTrailingAmpersand = (line: string): string => line.replace(/(?<![&\\|>])\s*&\s*(?:echo\b[^\n;&|]*\$![^\n;&|]*)?$/, '');

/**
 * Whether a foreground line starts a process and leaves it behind: `serve > log & echo $!`. Nothing lists or stops such a process,
 * and the person was asked to approve it. A line that also waits for it or ends it (`serve & sleep 2; curl …; kill $!`) is fine.
 */
export const leavesProcessBehind = (line: string): boolean => {
  const code = shellCodeOnly(line);
  return /(?<![&>|\\])&[ \t]*(?:$|\n|\)|disown\b|echo\b)/.test(code) && !/(?:^|[\n;&|({]|\b(?:then|do|else)\b)[ \t]*(?:kill|pkill|killall|wait)\b/.test(code) && !/\btrap\b/.test(code);
};

/** A command line without what the shell does not run: the text of here-documents and comments, and what stands in quotes, but for $!. */
function shellCodeOnly(line: string): string {
  const bare = line.replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2(?=\n|$)/g, '$3');
  return bare.replace(/\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*"|(?<=^|\s)#[^\n]*/g, (part) => (part[0] === '"' && part.includes('$!') ? ' $! ' : part[0] === '\\' ? '\\_' : part[0] === '#' ? '' : ' _ '));
}

const ENDING_MS = 400;

/**
 * Stops what a finished foreground command left running in its process group and names it. Killing `$!` after `a && server &` ends
 * only the shell around the server, and the run then said the server was stopped. A daemon that leaves the group on purpose is not touched.
 */
export async function endLeftBehind(pid: number | undefined): Promise<string[]> {
  if (!pid || process.platform === 'win32') return [];
  const members = async (): Promise<string[]> => {
    try {
      process.kill(-pid, 0);
    } catch {
      return [];
    }
    const listed = await promisify(execFile)('ps', ['-axo', 'pgid=,stat=,command='], { maxBuffer: 8_000_000 }).catch(() => null);
    return (listed?.stdout ?? '').split('\n').flatMap((row) => {
      const [, group, stat, command] = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(row) ?? [];
      return Number(group) === pid && !stat?.startsWith('Z') ? [redactTerminalOutput(command ?? '').slice(0, 120)] : [];
    });
  };
  let left = await members();
  // A worker that is just closing is not left behind.
  for (const until = Date.now() + ENDING_MS; left.length && Date.now() < until; left = await members()) await new Promise((done) => setTimeout(done, 100));
  if (!left.length) return [];
  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-pid, name);
    } catch {
      /* already gone */
    }
  };
  signal('SIGTERM');
  for (const until = Date.now() + 1_500; (await members()).length; await new Promise((done) => setTimeout(done, 100))) {
    if (Date.now() < until) continue;
    signal('SIGKILL');
    break;
  }
  return left;
}

export async function runCommand(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const background = call.input.background === true || call.input.run_in_background === true;
  const asked = str(call.input.command);
  if (ctx.isSubagent && !toldAboutSearch.has(ctx) && searchesWholeDisk(asked)) {
    toldAboutSearch.add(ctx);
    return { content: DISK_SEARCH_HELD, isError: true, recoverable: true };
  }
  const left = ctx.isSubagent ? leftTheProject(asked, ctx.root, [ctx.root, ...(ctx.extraDirs ?? [])]) : null;
  const result = await runAsked(host, call, ctx, background);
  return left ? { ...result, content: `${outsideNote(left)}\n${result.content}` } : result;
}

/** Helpers whose search of the whole disk was held once. */
const toldAboutSearch = new WeakSet<CodeAgentContext>();

async function runAsked(host: ToolHost, call: ToolCall, ctx: CodeAgentContext, background: boolean): Promise<ToolExecutionResult> {
  // A foreground command marks its run busy while it runs, so a check beside the work waits for it (W1 review 5).
  if (background) return runCommandNow(host, call, ctx);
  commandStarted(ctx.runId);
  try {
    return await runCommandNow(host, call, ctx);
  } finally {
    commandEnded(ctx.runId);
  }
}

async function runCommandNow(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const background = call.input.background === true || call.input.run_in_background === true;
  // A shell's own `&` at the end of a background command would end the job at once and leave the process running where nothing
  // can see or stop it.
  const raw = background ? withoutTrailingAmpersand(str(call.input.command).trim()) : str(call.input.command).trim();
  if (!raw) return { content: 'run_command requires "command" (a shell command line, e.g. "npm test 2>&1").', isError: true, recoverable: true };
  if (!background && leavesProcessBehind(raw)) return { content: 'Not run: the & leaves a process behind that nothing lists or stops. Run the command itself with background: true, without & or a redirect; read its output with job_output and stop it with job_kill.', isError: true, recoverable: true };
  const args = Array.isArray(call.input.args) ? call.input.args.filter((a): a is string => typeof a === 'string') : [];
  // Older callers pass a program plus argv; quote the argv so it means exactly what it meant before.
  const requested = args.length ? [raw, ...args.map(shellQuote)].join(' ') : raw;
  // During a run a direct test runner is narrowed to the tests that import the changed files; the whole suite runs at the end. force runs the command as written.
  const deleted = Array.from(ctx.ledger.values()).some((entry) => entry.deleted);
  const related = !background && !deleted && call.input.force !== true ? relatedTestsLine(requested, Array.from(ctx.ledger.keys())) : null;
  const line = related ?? requested;
  const cwdInput = str(call.input.cwd);
  const cwd = cwdInput ? path.resolve(ctx.root, cwdInput) : ctx.shellCwd && (isInsideRoot(ctx.root, ctx.shellCwd) || ctx.extraDirs?.some((dir) => isInsideRoot(dir, ctx.shellCwd!))) ? ctx.shellCwd : ctx.root;
  // A working folder outside the project is refused here, as terminal_start does: the rest of the shell policy measures what a
  // command writes against the project root (QA C-4).
  const inExtra = Boolean(ctx.extraDirs?.some((dir) => isInsideRoot(dir, cwd)));
  if (cwdInput && !isInsideRoot(ctx.root, cwd) && !inExtra) {
    return { content: `Command skipped: cwd "${cwdInput.slice(0, 120)}" is outside the project. Run it from a folder inside the project, or add that folder with /add-dir.`, isError: true, recoverable: true };
  }

  if (ctx.readOnlyShell) return runReadOnlyShell(call, ctx, line, cwd);
  const readOnlyLine = ctx.autonomy === 'suggest_only' && isReadOnlyShellLine(line);
  const decision = readOnlyLine
    ? { permission: 'auto' as const, approvalRequired: false, reason: 'Read-only command.' }
    : host.decide('run_command', ctx.autonomy);
  if (decision.permission === 'blocked') {
    return {
      refused: ctx.autonomy === 'suggest_only' ? 'mode' : 'needs_approval',
      content: formatAutonomyBlockedToolMessage('run_command', ctx.autonomy, decision.reason),
      isError: true,
      recoverable: isAutonomyPolicyFailureRecoverable(ctx.autonomy, decision.permission),
    };
  }
  // The run's own temp folder: free to write, and where the command's TMPDIR points. Any other path under /tmp asks (QA pass 3 X7).
  const tempDir = ensureRunTempDir(ctx.runId);
  const judge = (own: { deletableUnder?: string[]; createdPaths?: Set<string> }) => decideShellCommand(line, { root: ctx.root, cwd, sandboxActive: sandboxEnabled(), ...(tempDir ? { tempDir } : {}), ...own });
  let shellDecision = judge(ctx.writeAllowlist?.length ? { deletableUnder: ctx.writeAllowlist, createdPaths: await helperCreatedPaths(ctx) } : {});
  // Only when it would ask, and only for the main agent: is everything it deletes its own? A line that also moves something could put
  // another file under one of its names first, so that one asks.
  if (shellDecision.verdict === 'ask' && !ctx.isSubagent && ctx.autonomy !== 'full_access_local' && /\brm\b/.test(line) && !/\b(?:mv|cp|ln)\b/.test(line)) {
    const made = await runCreatedPaths(ctx);
    const own = new Set([...made, ...absentDeletions(line, ctx.root, cwd)]);
    const again = own.size ? judge({ deletableUnder: ['.'], createdPaths: own }) : shellDecision;
    // Without a copy to go back to, the person is asked as before.
    const kept = Array.from(made).filter((file) => ctx.ledger.has(file));
    if (again.verdict !== 'ask' && (!kept.length || (await keepCopies(ctx, kept)))) shellDecision = again;
    else {
      const small = await smallDeletion(line, ctx.root, cwd);
      const allowed = small && judge({ deletableUnder: ['.'], createdPaths: small.paths });
      if (allowed && allowed.verdict !== 'ask' && (await keepCopies(ctx, small.files))) shellDecision = allowed;
    }
  }
  if (shellDecision.verdict === 'deny') {
    return {
      refused: 'always_blocked',
      content: `Command refused (blocked at every autonomy level): ${shellDecision.reasons.join('; ')}. Do not retry it; find another way or report the blocker.`,
      isError: true,
      recoverable: true,
    };
  }
  const nowhere = missingFolder(line);
  if (nowhere) return { content: `Command not run: there is no folder ${nowhere} here. The project is ${ctx.root}, and commands already start there, so leave the cd out.`, isError: true, recoverable: true };
  // An approved server whose tools are offered is called through them, not started by hand (live probe P37).
  const byHand = ctx.mcp?.serverRunByHand(line);
  if (byHand) {
    return {
      content: `Command refused: this starts the MCP server "${byHand.server}" yourself. The person approved that server and its tools are already offered to you: call ${byHand.tools.slice(0, 6).join(', ')}${byHand.tools.length > 6 ? ' and others' : ''} instead of speaking its protocol through the shell.`,
      isError: true,
      recoverable: true,
    };
  }
  const clobbered = await unreadOverwrites(line, cwd, ctx);
  if (clobbered.length) {
    return {
      content: `Command refused: it would overwrite ${clobbered.join(', ')}, a tracked project file this run has not read, and its current content would be lost. Read it first; change it with edit_file; for scratch or test data write a new file instead.`,
      isError: true,
      recoverable: true,
    };
  }
  // A path that looks inside the project but resolves through a symlink to outside it, or into a credential
  // folder, needs approval below full access (audit TM-14). The lexical policy cannot see the symlink.
  const escapes = ctx.autonomy === 'full_access_local' ? [] : await symlinkEscapes(line, cwd, ctx.root);
  const unresolved = ctx.autonomy === 'full_access_local' ? [] : unresolvedOverwriteTargets(line, cwd);
  // Code on the line runs unasked, in the sandbox and with no network, unless the agent asks to leave it (QA B: runs waited for a person over `node -e`).
  // Code on the line runs with no network unless the agent asks to leave. A background command gets the same network rule as the
  // foreground one, but still asks in the same cases, so it is not offline in the approval check.
  // A comparison run (B9) always runs in the sandbox with no network, background commands too, and never escalates (evalHold.ts).
  const held = holdingWrites();
  const offlineRun = held || (Boolean(shellDecision.offlineInstead) && ctx.autonomy !== 'full_access_local' && call.input.escalateSandbox !== true && readOnlyShellAvailable());
  const offline = held || (offlineRun && !background);
  const needsApproval =
    decision.permission === 'approval_required' ||
    (shellDecision.verdict === 'ask' && ctx.autonomy !== 'full_access_local' && !offline) ||
    // A secret needs the person at every level, full access included (decided with the user).
    Boolean(shellDecision.secrets) ||
    escapes.length > 0 ||
    unresolved.length > 0;
  // A command the policy asked about (a write outside the project, a protected file) is one the sandbox would block. Approving it covers
  // running it outside the sandbox, and the card says so: the person answers once, not again after a SANDBOX_DENIED (QA pass 3 QA-04).
  // Reading a secret needs no way out of the sandbox, so an approval for that alone does not grant one.
  const policyAsked = shellDecision.verdict === 'ask' && !(shellDecision.secrets && shellDecision.reasons.length === 1) && escapes.length === 0 && unresolved.length === 0 && sandboxEnabled();
  let approvedOutsideSandbox = false;
  if (needsApproval) {
    const reason =
      escapes.length > 0
        ? `${escapes.join(', ')} resolves through a symlink outside the project or into a credential folder`
        : unresolved.length > 0
          ? `${unresolved.join(', ')} is a write target whose path depends on a variable or a substitution, so where it lands cannot be checked`
        : shellDecision.verdict === 'ask'
          ? `${shellDecision.reasons.join('; ')}${policyAsked ? '. Approving runs this command outside the shell sandbox' : ''}`
          : decision.reason;
    const parked = await host.parkApproval(call, ctx, 'run_command', reason);
    if (parked) return parked;
    approvedOutsideSandbox = policyAsked && ctx.autonomy !== 'full_access_local';
  }
  // Running outside the sandbox is the agent's request after a SANDBOX_DENIED. Full access grants it at once; below
  // that the person approves it, and the card says what is being asked.
  const escalate = (call.input.escalateSandbox === true || approvedOutsideSandbox) && sandboxEnabled() && !held;
  if (escalate && ctx.autonomy !== 'full_access_local' && !approvedOutsideSandbox) {
    const parked = await host.parkApproval(call, ctx, 'run_command', 'Run this command outside the shell sandbox, which can write anywhere your user can');
    if (parked) return parked;
  }

  const timeoutMs = typeof call.input.timeoutMs === 'number' ? call.input.timeoutMs : typeof call.input.timeout === 'number' ? call.input.timeout : 120_000;
  const command: TerminalCommand = {
    kind: 'shell',
    command: agentShell(),
    args: ['-c', line],
    cwd,
    reason: str(call.input.description) || str(call.input.reason) || 'Agent-requested command.',
    timeoutMs,
    display: line,
  };

  if (background) {
    const job = startBackgroundJob(line, undefined, ctx.runId);
    // Its writes are not recorded as they happen, so no check result is answered again in this run (shell-1).
    markCheckUnsure(ctx.ledger);
    const controller = new AbortController();
    // The owning run is recorded: a job_kill from another run must not stop this job (audit TL-5).
    jobControllers.set(job.jobId, { runId: ctx.runId, controller });
    const stop = () => controller.abort();
    ctx.signal?.addEventListener('abort', stop, { once: true });
    const notify = str(call.input.notifyOnOutput);
    void ctx.terminal
      .runStreaming(
        // A background job may run for an hour; the runner must not clamp it to the ten-minute foreground limit (TM-12).
        { ...command, timeoutMs: Math.max(timeoutMs, BACKGROUND_MAX_TIMEOUT_MS), maxTimeoutMs: BACKGROUND_MAX_TIMEOUT_MS },
        ctx.root,
        (chunk) => {
          const next = appendJobOutput(job.jobId, chunk.chunk);
          if (next && matchNotifyPattern(next.output, notify)) {
            void ctx.emitRuntime('job.notify', { jobId: job.jobId, command: next.command });
          }
        },
        controller.signal,
        {
          allowRisky: true,
          onSpawn: (pid) => recordJobProcess(job.jobId, pid),
          // The same rights as the foreground command: its folders, temp folder, sandbox and project protection.
          sandbox: escalate ? false : undefined,
          protectProject: ctx.autonomy !== 'full_access_local',
          extraDirs: ctx.extraDirs,
          ...(tempDir ? { tempDir } : {}),
          ...(offlineRun ? { offline: true } : {}),
        },
      )
      .then((result) => finishJob(job.jobId, line, ctx, result, stop));
    return {
      content: `Started background job ${job.jobId}: ${line}\nRead its output with job_output {"jobId":"${job.jobId}"}; stop it with job_kill. It stops when this run ends.`,
    };
  }

  // The policy above already decided; the runner keeps its own circuit breaker on the whole line.
  // A trailer reports where the shell ended so a `cd` carries over to the next command; it keeps the
  // line's own exit status. A line that exits early (exit, exec) leaves the directory unchanged.
  // The marker carries a random nonce, so text the command prints cannot pass as the trailer (audit TM-15).
  const marker = `__CODOPTIC_CWD_${randomBytes(12).toString('hex')}__:`;
  // Under bash the trailer also carries every stage's exit code: `npm test | head -60` exits 0 when the tests fail, and
  // the model then read 'Exit code 0' as a pass (re-bench sys3b ran each test pass twice, through head and then tail).
  const bash = command.command.endsWith('bash');
  // PIPESTATUS is gone once the next command starts, so in `tsc | tail && npm test | tail` a failed tsc went unseen and could not
  // be cited either. There a trap keeps every pipe's codes. Not where the line reads PIPESTATUS itself, traps, or loops.
  const everyPipe = bash && line.includes('|') && /&&|;|\n/.test(line) && !/PIPESTATUS|\b(?:trap|for|while|until)\b/.test(line);
  const statusLine = everyPipe
    ? `__codoptic_status=$?; trap - DEBUG; printf '\\n${marker}%s\\t%s\\n' "$__codoptic_pipes" "$(pwd -P)"`
    : bash
    ? `__codoptic_pipe=("\${PIPESTATUS[@]}"); __codoptic_status=\${__codoptic_pipe[\${#__codoptic_pipe[@]}-1]}; printf '\\n${marker}%s\\t%s\\n' "\${__codoptic_pipe[*]}" "$(pwd -P)"`
    : `__codoptic_status=$?; printf '\\n${marker}%s\\n' "$(pwd -P)"`;
  const tracked: TerminalCommand = { ...command, args: ['-c', `${everyPipe ? `__codoptic_pipes=; trap '__codoptic_pipes="$__codoptic_pipes;\${PIPESTATUS[*]}"' DEBUG; ` : ''}${line}\n${statusLine}; exit $__codoptic_status`] };
  // A check run again with no file changed since its last clean run gives that result: the same process is not started again.
  // The person's model can force a real run, and the final gate never goes through here.
  const stateBefore = isRecognisedCheckCommand(line) ? await runStateKey(ctx.ledger, ctx.root) : undefined;
  const checkKey = stateBefore ? checkCacheKey(line, cwd, stateBefore) : undefined;
  const earlier = checkKey && call.input.force !== true ? lookupCheck(ctx.ledger, checkKey) : undefined;
  if (earlier) {
    return {
      content: `${line}\nNot run again: no file has changed since this command last passed here (${formatSeconds(earlier.durationMs)} then). Earlier output below; to run it for real, call run_command again with force: true.\n${clipHeadTail(earlier.output, MAX_TOOL_OUTPUT, earlier.artifactId)}`,
      command: earlier.command,
      exitCode: earlier.exitCode,
      artifactId: earlier.artifactId,
    };
  }
  // The output reaches the screen while the command runs; the saved result below is still the whole output.
  const live = new LiveOutput({
    marker,
    emit: async (chunk, stream) => {
      await ctx.emit({ type: 'terminal_chunk', chunk, stream, command: line, toolCallId: call.id });
      // Also stored, so a page that reloads or reattaches mid-command sees what was printed so far. The store redacts secrets;
      // a failed write never reaches the command (LiveOutput ignores a rejected send).
      await ctx.emitRuntime('terminal.output', { command: line, stream, chunk, toolCallId: call.id });
    },
  });
  // Files the command writes join the change record (review, checkpoint, baseline) as an edit_file write does.
  const shellSnapshot = ctx.autonomy === 'suggest_only' ? null : await snapshotBeforeShell(ctx);
  // At its time limit a command that is still running is not killed: it moves to a background job, which is the same
  // process under the same sandbox and approval (see detachOnTimeout). Its output from then on goes to that job.
  const stopCommand = new AbortController();
  const stopOnRunAbort = () => stopCommand.abort();
  ctx.signal?.addEventListener('abort', stopOnRunAbort, { once: true });
  let detachedJob: BackgroundJob | undefined;
  let shellPid: number | undefined;
  let ran;
  try {
    ran = await ctx.terminal.runStreaming(
      tracked,
      ctx.root,
      (piece) => {
        if (detachedJob) appendJobOutput(detachedJob.jobId, piece.chunk);
        else live.push(piece.stream, piece.chunk);
      },
      stopCommand.signal,
      {
        allowRisky: true,
        onSpawn: (pid) => void (shellPid = pid),
        sandbox: escalate ? false : undefined,
        ...(offline ? { offline } : {}),
        protectProject: ctx.autonomy !== 'full_access_local',
        extraDirs: ctx.extraDirs,
        ...(tempDir ? { tempDir } : {}),
        detachOnTimeout: {
          maxTotalMs: BACKGROUND_MAX_TIMEOUT_MS,
          onDetach: (outputSoFar) => {
            const job = startBackgroundJob(line, undefined, ctx.runId);
            detachedJob = job;
            markCheckUnsure(ctx.ledger);
            if (outputSoFar) appendJobOutput(job.jobId, outputSoFar);
            jobControllers.set(job.jobId, { runId: ctx.runId, controller: stopCommand });
          },
          onFinish: (result) => {
            if (detachedJob) finishJob(detachedJob.jobId, line, ctx, result, stopOnRunAbort);
          },
        },
        // A command that prints nothing for 15 s after its first 30 s is taken to be a server or a watcher, and moves to the background then.
        detachWhenQuiet: QUIET_HANDOVER,
        ...(ctx.runId && !ctx.isSubagent ? { detachNow: armForegroundDetach(ctx.runId) } : {}),
      },
    );
  } finally {
    if (ctx.runId) clearForegroundDetach(ctx.runId);
    live.finish();
    // A detached job keeps its stop with the run until it ends (finishJob releases it), as a background job does.
    if (!detachedJob) ctx.signal?.removeEventListener('abort', stopOnRunAbort);
  }
  if (ran.detached && detachedJob) {
    // The output so far is in this result, so the model need not call job_output just to see what the command has printed.
    const soFar = clipHeadTail(ran.output, MAX_TOOL_OUTPUT, detachedJob.jobId);
    return {
      content: `${line}\nStill running after ${formatSeconds(ran.durationMs)}, so it moved to background job ${detachedJob.jobId} and was not stopped. Its output so far:\n${soFar || '(no output yet)'}\nRead the rest with job_output {"jobId":"${detachedJob.jobId}","wait":true} (waits for new output or the end), list jobs with job_list, stop it with job_kill.`,
    };
  }
  const leftBehind = ran.timedOut || ctx.signal?.aborted ? [] : await endLeftBehind(shellPid);
  const leftNote = leftBehind.length ? `\n[still running when the command ended, so stopped now: ${leftBehind.slice(0, 3).join('; ')}. Start a server with background: true and stop it with job_kill]` : '';
  const { changed: shellChanged, restored: shellRestored, keptForOthers, untracked: shellUntracked, unseen: shellUnseen } = shellSnapshot ? await recordShellChanges(ctx, shellSnapshot) : { changed: [], restored: [], keptForOthers: [], untracked: 0, unseen: true };
  // Without a git snapshot (no repository, or suggest-only) the command's writes cannot be seen: nothing is answered from cache after it.
  if (shellUnseen) markCheckUnsure(ctx.ledger);
  const { output: cleaned, cwd: endCwd, stages, pipes } = takeCwdMarker(ran.output, marker);
  const result = { ...ran, output: cleaned || (ran.output.includes(marker) ? '' : ran.output) };
  let cwdNote = '';
  if (endCwd) {
    const realRoot = await fs.realpath(ctx.root).catch(() => ctx.root);
    if (isInsideRoot(realRoot, endCwd)) {
      const relative = path.relative(realRoot, endCwd);
      const next = relative ? path.join(ctx.root, relative) : ctx.root;
      if (next !== cwd) cwdNote = `\n[shell is now in ${relative || '.'}]`;
      ctx.shellCwd = next;
    } else {
      ctx.shellCwd = ctx.root;
      cwdNote = '\n[the shell left the project; the next command starts at the project root]';
    }
  }
  // A failed command while the shell sits in a subfolder is the usual reason a relative path then "is not found":
  // the shell keeps its cd (terminal G1 failures). Repeat the location on each failure, not only on the cd.
  if (result.status !== 'passed' && !cwdNote && ctx.shellCwd && ctx.shellCwd !== ctx.root) {
    cwdNote = `\n[the shell is in ${path.relative(ctx.root, ctx.shellCwd) || '.'}; relative paths resolve from there]`;
  }
  const artifact = await writeAgentArtifact({
    projectRoot: ctx.root,
    runId: ctx.runId,
    kind: 'terminal_log',
    content: result.output,
    summary: `${result.command}: ${result.status}`,
  });
  ctx.artifacts.set(artifact.artifactId, artifact);
  ctx.contextLedger?.addArtifact('terminal', artifact, `${result.command}: ${result.status}`);
  // Stored only when the command wrote nothing and the files it was run against are still the same as before it ran.
  if (checkKey && stateBefore && !shellChanged.length && !keptForOthers.length && !ran.detached && (await runStateKey(ctx.ledger, ctx.root)) === stateBefore) {
    storeCheck(ctx.ledger, checkKey, result, artifact.artifactId);
  }
  const preview = clipHeadTail(result.output, MAX_TOOL_OUTPUT, artifact.artifactId);
  const hidden = result.status === 'passed' && stages ? hiddenFailure(line, pipes ?? [stages]) : null;
  // Exit 1 from a search or a comparison is its answer ("nothing matched"), so it is not reported as a failed command.
  const answer = result.status === 'failed' && result.exitCode === 1 && !result.timedOut ? standaloneAnswer(line, result.output) : null;
  const exit =
    result.status === 'skipped'
      ? 'Not run'
      : result.timedOut
        ? `Timed out after ${formatSeconds(clampCommandTimeout(timeoutMs, command.maxTimeoutMs))} (killed)`
        : answer !== null
          ? `${answer}, exit 1 (not an error)`
        : hidden
          ? `FAILED: stage ${hidden.stage} of the pipe exited ${hidden.code}. The pipe itself ended with 0, which hides it (all stages: ${hidden.stages.join(', ')})`
        : `Exit code ${result.exitCode ?? 'unknown'}${stages && stages.length > 1 && stages.slice(0, -1).some((code) => code !== 0 && code !== SIGPIPE_STATUS) ? ` (the pipe's stages exited ${stages.join(', ')}: an earlier command failed, and the pipe hid it)` : ''}`;
  const denied = sandboxEnabled() && !escalate && sandboxDeniedOutput(result.status, result.output);
  const sudoStuck = !denied && result.status === 'failed' && runsSudo(line) && SUDO_NEEDS_PASSWORD.test(result.output);
  const sandboxNote = denied ? sandboxDeniedNote(line, neverAsks(ctx)) : sudoStuck ? SUDO_NOTE : '';
  const toolNote = calledAsCommand(result.output, (name) => ctx.registry.get(name) !== undefined);
  const offlineNote = offline && result.status !== 'passed' ? '\n[code on the command line runs with no network. If it needs one, put it in a file and run that, or run it again with escalateSandbox:true, which the person approves]' : '';
  return {
    content: `${exit} · ${formatSeconds(result.durationMs)}\n$ ${line}\n${preview || '(no output)'}${related ? (ranNoTests(result.output) ? '\n[no test imports the changed files, so none ran and nothing was checked; use force: true to run the whole command]' : '\n[ran only the tests related to the changed files; the whole suite runs at the end]') : ''}${leftNote}${cwdNote}${sandboxNote}${toolNote}${offlineNote}${shellChanged.length ? `\n[this command changed ${formatChanged(shellChanged)}; recorded as changes of this run]` : ''}${shellRestored.length ? `\n[this command put ${formatChanged(shellRestored)} back as it was when the run started; no longer a change of this run]` : ''}${shellUntracked ? `\n[${shellUntracked} changed ${shellUntracked === 1 ? 'path is' : 'paths are'} not tracked: the folder has more changed paths than the record holds, so ${shellUntracked === 1 ? 'it is' : 'they are'} not in the review, the checkpoints or the list of changed files]` : ''}${keptForOthers.length ? `\n[Put back, because this command took out work that is not yours.\n${takenOutMessage(keptForOthers)}\nLeave it there and work beside it. Only if the person's request needs it gone, run the command again; it then stays gone.]` : ''}`,
    // A skipped command never ran (circuit breaker, cancelled); reporting it as a success let the model assume the work was done.
    isError: (result.status !== 'passed' && answer === null) || hidden !== null,
    recoverable:
      hidden !== null ||
      result.status === 'skipped' ||
      (result.status === 'failed' && isValidationLikeCommand(result.command, result.output)),
    command: result.command,
    exitCode: result.timedOut || result.status === 'skipped' ? null : (hidden?.code ?? result.exitCode ?? null),
    ...(stages && stages.length > 1 && result.status !== 'skipped' && !result.timedOut ? { stages } : {}),
    ...(pipes && result.status !== 'skipped' && !result.timedOut ? { pipes } : {}),
    artifactId: artifact.artifactId,
  };
}

/**
 * A tool looked for in the shell ("monitor: command not found"): said at once, since the model otherwise decides the tool does
 * not exist and works around it (live, 27 Dec 2026).
 */
export function calledAsCommand(output: string, isTool: (name: string) => boolean): string {
  const missing = [...output.matchAll(/(?:^|[\s:])([\w-]+): (?:command )?not found\b/gm)].map((match) => match[1]!);
  const names = [...new Set(missing)].filter(isTool);
  return names.length ? `\n[${names.join(', ')}: a tool of yours, not a shell command. Call it as a tool; load_tools shows its fields.]` : '';
}

/** Commands whose exit code 1 is an answer ("no match", "they differ"), not a failure. */
const ANSWERS_WITH_ONE = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'diff', 'cmp', 'test', '[']);

/** What exit 1 says for each of those commands, in words. */
const ANSWER_WORDS: Record<string, string> = {
  grep: 'No matches: nothing matched',
  egrep: 'No matches: nothing matched',
  fgrep: 'No matches: nothing matched',
  rg: 'No matches: nothing matched',
  ag: 'No matches: nothing matched',
  diff: 'The files differ',
  cmp: 'The files differ',
  test: 'The condition is false',
  '[': 'The condition is false',
};

/** Output that says a command failed, not that it found nothing: a message from the shell or the tool, or a file it could not open. */
const REAL_ERROR_OUTPUT = /^(?:cd|zsh|bash|sh|grep|egrep|fgrep|rg|ag):|no such file or directory|permission denied|is a directory|can't cd|cannot /im;

/**
 * For a line whose exit 1 is an answer ("nothing matched"), what it means; null for any other line, or when the output says the
 * command failed. Accepted: one answer command, a pipe that ends in one (`cat f | grep x`), and such a command after `cd dir &&`,
 * because the exit status of a chain is that of its last command.
 */
export function standaloneAnswer(line: string, output = ''): string | null {
  if (REAL_ERROR_OUTPUT.test(output)) return null;
  const parsed = analyzeShellCommand(line.trim().replace(/;\s*$/, ''));
  if (!parsed.ok || parsed.commands.length === 0 || parsed.operators.length !== parsed.commands.length - 1) return null;
  const last = parsed.commands.length - 1;
  const name = parsed.commands[last]!.argv[0] ?? '';
  if (!ANSWERS_WITH_ONE.has(name)) return null;
  // The last pipe starts at `start`; every command before it must be a cd, joined by &&, so the chain only goes on when they worked.
  let start = last;
  while (start > 0 && parsed.operators[start - 1] === '|') start -= 1;
  for (let at = 0; at < start; at += 1) {
    if (parsed.commands[at]!.argv[0] !== 'cd' || parsed.operators[at] !== '&&') return null;
  }
  return ANSWER_WORDS[name]!;
}

/**
 * A stage before the last that failed while the pipe ended with 0: `npm run build | tail` after a failed build. As text beside
 * "Exit code 0" it was read as a pass, and cost a run eight turns (26 Dec 2026).
 */
export function hiddenFailure(line: string, pipes: number[][]): { stage: number; code: number; stages: number[] } | null {
  // The codes are those of the line's last pipes; when their commands cannot be told apart, nothing is excused.
  const named = pipesOf(line).slice(-pipes.length);
  for (const [at, stages] of pipes.entries()) {
    const names = named.length === pipes.length && named[at]!.length === stages.length ? named[at]! : [];
    const index = stages.slice(0, -1).findIndex((code, stage) => code !== 0 && code !== SIGPIPE_STATUS && !(code === 1 && ANSWERS_WITH_ONE.has(names[stage] ?? '')));
    if (index >= 0) return { stage: index + 1, code: stages[index]!, stages };
  }
  return null;
}

/** The program names in each pipe of a line, in order. Read by the shell parser, since a `|` can stand in quotes. */
function pipesOf(line: string): string[][] {
  const parsed = analyzeShellCommand(line.trim().replace(/;\s*$/, ''));
  if (!parsed.ok || parsed.operators.length !== parsed.commands.length - 1) return [];
  const out: string[][] = [];
  parsed.commands.forEach((command, index) => {
    const name = command.argv[0] ?? '';
    if (index && ['|', '|&'].includes(parsed.operators[index - 1]!)) out.at(-1)!.push(name);
    else out.push([name]);
  });
  return out.filter((pipe) => pipe.length > 1);
}

/** Records a background job's end: its result, a note for the next turn, and its control released. */
function finishJob(jobId: string, line: string, ctx: CodeAgentContext, result: TerminalRunResult, stop?: () => void): void {
  jobResults.set(jobId, result);
  const signal = jobControllers.get(jobId)?.controller.signal;
  completeJob(jobId, { exitCode: result.exitCode ?? null, stopped: signal?.aborted ?? false });
  // A check that moved to the background counts for the loop journal when it ends, like one that ran in front.
  const journal = ctx.journalId ?? ctx.sessionId;
  if (journal && !signal?.aborted) noteRunLine(journal, { line, exitCode: result.timedOut ? null : (result.exitCode ?? null), output: result.output }, ctx.root);
  // The model is told at its next turn, so it need not ask again and again whether the job is done.
  (ctx.finishedJobs ??= []).push({ jobId, command: line, exitCode: result.exitCode ?? null, ...(signal?.reason === STOPPED_BY_PERSON ? { byPerson: true } : {}) });
  jobControllers.delete(jobId);
  if (stop) ctx.signal?.removeEventListener('abort', stop);
}

/** When a foreground command that has gone quiet is handed to the background (terminalRunner detachWhenQuiet), in milliseconds. */
const QUIET_HANDOVER = { afterMs: 30_000, quietMs: 15_000 };

/** 128 + SIGPIPE: a stage stopped because a later one (head) closed the pipe early, which is not a failure. */
const SIGPIPE_STATUS = 141;

function formatChanged(files: string[]): string {
  return files.length <= 8 ? files.join(', ') : `${files.slice(0, 8).join(', ')} and ${files.length - 8} more`;
}

/**
 * Remove the trailer's line from the output and return the directory it reported, and, under bash, the exit code of each
 * stage of the line's last pipeline.
 */
export function takeCwdMarker(output: string, marker: string): { output: string; cwd?: string; stages?: number[]; pipes?: number[][] } {
  const at = output.lastIndexOf(marker);
  if (at < 0) return { output };
  const end = output.indexOf('\n', at);
  const body = output.slice(at + marker.length, end < 0 ? undefined : end);
  const tab = body.indexOf('\t');
  const cwd = (tab < 0 ? body : body.slice(tab + 1)).trim();
  const codes = (text: string) => text.trim().split(/\s+/).filter(Boolean).map(Number).filter(Number.isFinite);
  // With every pipe kept, one entry per command that started; the last belongs to the trailer.
  const entries = tab >= 0 && body.slice(0, tab).includes(';') ? body.slice(0, tab).split(';').slice(0, -1).map(codes) : undefined;
  const stages = tab < 0 ? undefined : entries ? entries.at(-1) : codes(body.slice(0, tab));
  // A pipe of n commands starts n records, each holding the codes from before it. Bash 5 keeps PIPESTATUS around the trap, so
  // those records repeat (bash 3.2 on macOS overwrites it). Stepping back by each entry's length reads every pipe once on both.
  const ran: number[][] = [];
  if (entries) for (let index = entries.length - 1; index >= 0 && entries[index]!.length; index -= entries[index]!.length) ran.unshift(entries[index]!);
  const pipes = entries ? ran.filter((entry) => entry.length > 1) : undefined;
  const before = output.slice(0, at).replace(/\n$/, '');
  const after = end < 0 ? '' : output.slice(end + 1);
  return { output: `${before}${after ? `\n${after}` : ''}`.trim(), cwd: cwd || undefined, ...(stages?.length ? { stages } : {}), ...(pipes?.length ? { pipes } : {}) };
}

/** Inside the project by where the path really leads, so a link to a folder outside it does not count (QA2-06). */
function isInsideRoot(root: string, target: string): boolean {
  return isInsideReal(root, target);
}

/** Inside the project as the path is spelled, without following links. */
function isSpelledInside(root: string, target: string): boolean {
  return target === root || target.startsWith(`${root}${path.sep}`);
}

export const stopRunJobs = stopJobsOf;

const jobResults = new Map<string, TerminalRunResult>();
const jobReadOffsets = new Map<string, number>();

/** Longest a job_output call waits for new output, when wait is set. */
const MAX_JOB_WAIT_MS = 600_000;
const DEFAULT_JOB_WAIT_MS = 60_000;

/** A job's state for the model: what it is doing, or how it ended. */
function jobState(job: BackgroundJob): string {
  if (!job.done) return 'running';
  if (job.lost) return 'lost (the server restarted before it finished)';
  const result = jobResults.get(job.jobId);
  return `finished (${result?.timedOut ? 'timed out' : `exit code ${result?.exitCode ?? 'unknown'}`})`;
}

/** New output from a background job since the last read, plus whether it is still running. With wait:true, first waits up to timeoutMs for new output or the end. */
/** What silence from this command may mean. In a six-hour goal the agent waited 11 minutes, three times over, on a test run that never ended. */
function silentJobNote(command: string): string {
  const held = /\|\s*(?:tail|sort|wc)\b[^|]*$/.test(command) ? '. Its output goes through a pipe that shows nothing until the end' : '';
  const hung = isRecognisedCheckCommand(command) ? '. A test run that goes quiet has usually left a server, timer or connection open, and then never ends: rather than wait again, stop it with job_kill and run the test files one at a time to find which one does not finish' : '';
  return held + hung;
}

export async function jobOutput(_host: ToolHost, call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const jobId = str(call.input.jobId) || str(call.input.id);
  let job = getBackgroundJob(jobId);
  if (!job) return { content: `No background job "${jobId}". Jobs started with run_command background:true return their id.`, isError: true, recoverable: true };
  let waited = '';
  if (call.input.wait === true) {
    const timeoutMs = Math.min(MAX_JOB_WAIT_MS, typeof call.input.timeoutMs === 'number' && call.input.timeoutMs > 0 ? call.input.timeoutMs : DEFAULT_JOB_WAIT_MS);
    const outcome = await waitForJob(jobId, jobReadOffsets.get(jobId) ?? 0, timeoutMs, ctx.signal);
    job = getBackgroundJob(jobId) ?? job;
    if (outcome === 'timeout') waited = `[waited ${formatSeconds(timeoutMs)}: no new output and the job is still running, ${formatSeconds(Date.now() - job.startedAt)} after it started${silentJobNote(job.command)}]\n`;
  }
  const total = job.totalChars ?? job.output.length;
  const offset = jobReadOffsets.get(jobId) ?? 0;
  const unread = total - offset;
  const dropped = unread > job.output.length ? unread - job.output.length : 0;
  const fresh = (dropped ? `[${dropped} earlier characters dropped]\n` : '') + job.output.slice(Math.max(0, job.output.length - unread));
  jobReadOffsets.set(jobId, total);
  const filter = str(call.input.filter);
  let text = fresh;
  if (filter) {
    try {
      const re = new RegExp(filter, 'i');
      text = fresh.split('\n').filter((l) => re.test(l)).join('\n');
    } catch {
      return { content: `Invalid filter regex: ${filter}`, isError: true, recoverable: true };
    }
  }
  if (job.done && ctx.finishedJobs) ctx.finishedJobs = ctx.finishedJobs.filter((item) => item.jobId !== jobId);
  // A job the server lost on restart has no exit code; saying so keeps the agent from reading it as a result (audit E2).
  return { content: `Job ${jobId} ${jobState(job)}: ${job.command}\n${waited}${clipHeadTail(text, MAX_TOOL_OUTPUT, jobId) || '(no new output)'}` };
}

/** The jobs this run started, with their state, so a job id lost from the thread can be found again. */
export async function jobList(_host: ToolHost, _call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const jobs = backgroundJobsOfRun(ctx.runId).slice(0, 50);
  if (!jobs.length) return { content: 'This run has no background jobs. Start one with run_command background:true, or let a long command move to the background at its time limit.' };
  return { content: jobs.map((job) => `${job.jobId}  ${jobState(job)}  ${job.command.slice(0, 160)}`).join('\n') };
}

export async function jobKill(_host: ToolHost, call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const jobId = str(call.input.jobId) || str(call.input.id);
  const entry = jobControllers.get(jobId);
  if (entry && entry.runId !== ctx.runId) {
    return { content: `Job ${jobId} belongs to another run, so it was not stopped.`, isError: true, recoverable: true };
  }
  if (!entry) {
    const job = getBackgroundJob(jobId);
    return job ? { content: `Job ${jobId} already finished.` } : { content: `No running job "${jobId}".`, isError: true, recoverable: true };
  }
  entry.controller.abort();
  return { content: `Stopping job ${jobId} (SIGTERM, then SIGKILL after 3s).` };
}

export async function ensureTerminalDecision(
  host: ToolHost,
  toolName: string,
  ctx: CodeAgentContext,
  call?: ToolCall,
): Promise<ToolExecutionResult | null> {
  const decision = host.decide(toolName, ctx.autonomy);
  if (decision.permission === 'auto') return null;
  if (call && decision.permission === 'approval_required')
    return host.parkApproval(call, ctx, toolName, decision.reason);
  return {
    refused: ctx.autonomy === 'suggest_only' ? 'mode' : 'needs_approval',
    content: formatAutonomyBlockedToolMessage(toolName, ctx.autonomy, decision.reason),
    isError: true,
    recoverable: isAutonomyPolicyFailureRecoverable(ctx.autonomy, decision.permission),
  };
}

export async function terminalStart(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const gated = await ensureTerminalDecision(host, 'terminal_start', ctx, call);
  if (gated) return gated;
  const cwdInput = str(call.input.cwd);
  const cwd = cwdInput ? path.resolve(ctx.root, cwdInput) : ctx.root;
  if (!isInsideRoot(ctx.root, cwd) && ctx.autonomy !== 'full_access_local') {
    return {
      content:
        'terminal_start cwd escapes workspace root; use full_access_local for trusted broader access.',
      isError: true,
    };
  }
  let session: ReturnType<typeof createPtySession>;
  try {
    session = createPtySession(cwd, Number(call.input.cols) || 100, Number(call.input.rows) || 30, ctx.runId);
  } catch (error) {
    return { content: error instanceof Error ? error.message : 'No terminal could be started.', isError: true, recoverable: true };
  }
  await ctx.emitRuntime('terminal.started', {
    sessionId: session.id,
    cwd,
    shell: session.pty.process,
  });
  ctx.contextLedger?.add({
    kind: 'terminal',
    summary: `Started PTY session ${session.id}`,
    status: 'pending',
  });
  return {
    content: `Started terminal session ${session.id} (${session.pty.process}) in ${cwd}. Use terminal_write, terminal_read, terminal_wait, terminal_signal, and terminal_close.`,
  };
}

export async function terminalWrite(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const gated = await ensureTerminalDecision(host, 'terminal_write', ctx, call);
  if (gated) return gated;
  const sessionId = str(call.input.sessionId);
  const data = str(call.input.data);
  const session = getPtySession(sessionId);
  if (!session) return { content: `Unknown terminal session: ${sessionId}`, isError: true, recoverable: true };
  // Text written into a live shell runs as commands, so it gets the same judgement as run_command. A program that is not a
  // shell (a REPL, an editor, a pager, a prompt) keeps the judgement it had: each line alone, from the run shell's folder.
  if (!isShellProcess(session.pty.process)) {
    const cwd = ctx.shellCwd ?? ctx.root;
    for (const line of data.split(/\r\n|\r|\n/).map((item) => item.trim()).filter(Boolean)) {
      const judged = decideShellCommand(line, { root: ctx.root, cwd, sandboxActive: sandboxEnabled(), ...tempDirOption(ctx.runId) });
      if (judged.verdict === 'deny') {
        return {
          refused: 'always_blocked',
          content: `Input refused (blocked at every autonomy level): ${judged.reasons.join('; ')}. Do not retry it; find another way or report the blocker.`,
          isError: true,
          recoverable: true,
        };
      }
      const clobbered = await unreadOverwrites(line, cwd, ctx);
      if (clobbered.length) {
        return {
          content: `Input refused: it would overwrite ${clobbered.join(', ')}, a tracked project file this run has not read. Read it first, or write a new file.`,
          isError: true,
          recoverable: true,
        };
      }
      const unresolvedInput = ctx.autonomy === 'full_access_local' ? [] : unresolvedOverwriteTargets(line, cwd);
      if (unresolvedInput.length > 0) {
        const parked = await host.parkApproval(
          call,
          ctx,
          'terminal_write',
          `${unresolvedInput.join(', ')} is a write target whose path depends on a variable or a substitution, so where it lands cannot be checked`,
        );
        if (parked) return parked;
      }
      if (judged.verdict === 'ask' && (judged.secrets || ctx.autonomy !== 'full_access_local')) {
        const parked = await host.parkApproval(call, ctx, 'terminal_write', judged.reasons.join('; '));
        if (parked) return parked;
      }
    }
    if (!writePtySession(sessionId, data))
      return { content: `Unknown terminal session: ${sessionId}`, isError: true, recoverable: true };
    await ctx.emitRuntime('terminal.output', { sessionId, stream: 'stdin', chunk: data });
    return { content: `Wrote ${data.length} byte(s) to ${sessionId}.` };
  }
  // A shell: each logical line is judged whole, from the folder the shell is in. A line with a cd is also judged part by part,
  // each part in the folder it runs in, and the folder is followed from the cd lines.
  let folder = folderOf(session);
  for (const { text: line, known } of foldTerminalInput(session.typed, data).completed) {
    if (!line.trim()) {
      if (!known && ctx.autonomy !== 'full_access_local') {
        const parked = await host.parkApproval(call, ctx, 'terminal_write', 'the line typed so far cannot be read from the keys sent');
        if (parked) return parked;
      }
      continue;
    }
    const start = folder;
    const cwd = start.folder ?? session.rootPath;
    const parts: Array<{ text: string; folder: FolderState }> = [];
    let after = start;
    if (typesCd(line)) {
      for (const text of line.split(/&&|;/)) {
        parts.push({ text, folder: after });
        after = await followFolder(text, after);
      }
    } else {
      parts.push({ text: line, folder: start });
    }
    const judgements = [
      ...(typesCd(line) ? [decideShellCommand(line, { root: ctx.root, cwd: start.folder ?? undefined, sandboxActive: sandboxEnabled(), ...tempDirOption(ctx.runId) })] : []),
      ...parts.map((part) => decideShellCommand(part.text, { root: ctx.root, cwd: part.folder.folder ?? undefined, sandboxActive: sandboxEnabled(), ...tempDirOption(ctx.runId) })),
    ];
    const deny = judgements.find((judged) => judged.verdict === 'deny');
    if (deny) {
      return {
        refused: 'always_blocked',
        content: `Input refused (blocked at every autonomy level): ${deny.reasons.join('; ')}. Do not retry it; find another way or report the blocker.`,
        isError: true,
        recoverable: true,
      };
    }
    const clobbered = await unreadOverwrites(line, cwd, ctx);
    if (clobbered.length) {
      return {
        content: `Input refused: it would overwrite ${clobbered.join(', ')}, a tracked project file this run has not read. Read it first, or write a new file.`,
        isError: true,
        recoverable: true,
      };
    }
    const unresolvedInput = ctx.autonomy === 'full_access_local' ? [] : unresolvedOverwriteTargets(line, cwd);
    if (unresolvedInput.length > 0) {
      const parked = await host.parkApproval(
        call,
        ctx,
        'terminal_write',
        `${unresolvedInput.join(', ')} is a write target whose path depends on a variable or a substitution, so where it lands cannot be checked`,
      );
      if (parked) return parked;
    }
    // Only a relative write asks when the folder is not known; reading, building and running do not.
    const unknownWrite = parts.find((part) => part.folder.folder === null && writesRelative(part.text));
    if (unknownWrite && ctx.autonomy !== 'full_access_local') {
      const parked = await host.parkApproval(call, ctx, 'terminal_write', `${unknownWrite.text.trim().slice(0, 80)} writes to a relative path, and the folder the terminal is in is not known`);
      if (parked) return parked;
    }
    // A line whose text cannot be known (history recall, completion, a cursor move) is not taken to be safe.
    if (!known && ctx.autonomy !== 'full_access_local') {
      const parked = await host.parkApproval(call, ctx, 'terminal_write', `the line typed so far cannot be read from the keys sent (${line.slice(0, 80)})`);
      if (parked) return parked;
    }
    const ask = judgements.find((judged) => judged.verdict === 'ask');
    if (ask && (ask.secrets || ctx.autonomy !== 'full_access_local')) {
      const parked = await host.parkApproval(call, ctx, 'terminal_write', ask.reasons.join('; '));
      if (parked) return parked;
    }
    folder = after;
  }
  if (!writePtySession(sessionId, data))
    return { content: `Unknown terminal session: ${sessionId}`, isError: true, recoverable: true };
  session.folder = folder;
  await ctx.emitRuntime('terminal.output', { sessionId, stream: 'stdin', chunk: data });
  return { content: `Wrote ${data.length} byte(s) to ${sessionId}.` };
}

/**
 * A terminal's text as the model reads it: colour codes out, a progress line that rewrites itself shows its last frame, and
 * secrets redacted. The person's own terminal view is not changed by this.
 */
function terminalTextForModel(raw: string): string {
  return redactTerminalOutput(collapseCarriageReturns(stripAnsi(raw)));
}

export async function terminalRead(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const sessionId = str(call.input.sessionId);
  const snapshot = readPtySession(
    sessionId,
    Number(call.input.maxChars) || MAX_TOOL_OUTPUT,
    call.input.clear === true,
  );
  if (!snapshot)
    return { content: `Unknown terminal session: ${sessionId}`, isError: true, recoverable: true };
  const artifact = await writeAgentArtifact({
    projectRoot: ctx.root,
    runId: ctx.runId,
    kind: 'terminal_log',
    content: terminalTextForModel(snapshot.output),
    summary: `PTY ${sessionId}: ${snapshot.exited ? 'exited' : 'running'}`,
  });
  ctx.artifacts.set(artifact.artifactId, artifact);
  ctx.contextLedger?.addArtifact('terminal', artifact);
  const text = terminalTextForModel(snapshot.output);
  return {
    content: `sessionId: ${sessionId}\nstatus: ${snapshot.exited ? `exited (${snapshot.exitCode ?? 'unknown'})` : 'running'}\nartifactId: ${artifact.artifactId}\n\n${clipHeadTail(text || '(no output yet)', MAX_TOOL_OUTPUT, artifact.artifactId)}`,
  };
}

export async function terminalWait(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const sessionId = str(call.input.sessionId);
  const snapshot = await waitForPtySession(sessionId, {
    pattern: str(call.input.pattern) || undefined,
    timeoutMs:
      typeof call.input.timeoutMs === 'number'
        ? Math.max(250, Math.min(600_000, call.input.timeoutMs))
        : 30_000,
  });
  if (!snapshot)
    return { content: `Unknown terminal session: ${sessionId}`, isError: true, recoverable: true };
  const artifact = await writeAgentArtifact({
    projectRoot: ctx.root,
    runId: ctx.runId,
    kind: 'terminal_log',
    content: terminalTextForModel(snapshot.output),
    summary: `PTY wait ${sessionId}: ${snapshot.matched ? 'matched' : snapshot.exited ? 'exited' : 'timeout'}`,
  });
  ctx.artifacts.set(artifact.artifactId, artifact);
  ctx.contextLedger?.addArtifact('terminal', artifact);
  const text = terminalTextForModel(snapshot.output);
  return {
    content: `sessionId: ${sessionId}\nmatched: ${snapshot.matched}\nexited: ${snapshot.exited}\nexitCode: ${snapshot.exitCode ?? 'n/a'}\nartifactId: ${artifact.artifactId}\n\n${clipHeadTail(text || '(no output)', MAX_TOOL_OUTPUT, artifact.artifactId)}`,
    isError: !snapshot.matched && !snapshot.exited,
    recoverable: true,
  };
}

export async function terminalSignal(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const gated = await ensureTerminalDecision(host, 'terminal_signal', ctx, call);
  if (gated) return gated;
  const sessionId = str(call.input.sessionId);
  const signal = ['SIGINT', 'SIGTERM', 'SIGKILL'].includes(str(call.input.signal))
    ? (str(call.input.signal) as 'SIGINT' | 'SIGTERM' | 'SIGKILL')
    : 'SIGTERM';
  if (!signalPtySession(sessionId, signal))
    return { content: `Unknown terminal session: ${sessionId}`, isError: true, recoverable: true };
  return { content: `Sent ${signal} to ${sessionId}.` };
}

export async function terminalClose(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const sessionId = str(call.input.sessionId);
  disposePtySession(sessionId);
  await ctx.emitRuntime('terminal.exited', { sessionId, closedByAgent: true });
  return { content: `Closed terminal session ${sessionId}.` };
}

/**
 * Files a shell line overwrites outright: the target of a plain ">" redirect (not ">>", "2>" or
 * ">&") and of "tee" without -a. A target in quotes is unquoted; anything else stays a raw word.
 */
export function overwriteTargets(line: string): string[] {
  const unquote = (word: string) => word.replace(/^(["'])(.*)\1$/, '$2');
  const targets: string[] = [];
  // "2>" and "&>" write files too; ">|" forces an overwrite; ">&file" writes a file, ">&1" does not.
  for (const match of line.matchAll(/(?:^|[^<>])>(?![>&])\|?\s*("[^"]+"|'[^']+'|[^\s;&|<>()]+)/g)) targets.push(unquote(match[1]!));
  for (const match of line.matchAll(/(?:^|[^<>])>&\s*(?![\d-])("[^"]+"|'[^']+'|[^\s;&|<>()]+)/g)) targets.push(unquote(match[1]!));
  for (const match of line.matchAll(/\btee\s+((?:-[a-zA-Z-]+\s+)*)("[^"]+"|'[^']+'|[^\s;&|<>()-][^\s;&|<>()]*)/g)) {
    if (!/(^|\s)-(a|-append)\b/.test(match[1] ?? '')) targets.push(unquote(match[2]!));
  }
  // `cp src... dest` writes dest; `sed -i` and `perl -i` rewrite their last file operand in place (audit TM-8).
  for (const match of line.matchAll(/(?:^|[;&|]\s*)cp\s+([^;&|\n]+)/g)) {
    const words = (match[1] ?? '').trim().split(/\s+/).filter((word) => word && !word.startsWith('-'));
    if (words.length >= 2) targets.push(unquote(words[words.length - 1]!));
  }
  for (const match of line.matchAll(/(?:^|[;&|]\s*)(?:sed|perl)\s+([^;&|\n]+)/g)) {
    const segment = match[1] ?? '';
    if (!/(^|\s)-[a-zA-Z]*i/.test(segment)) continue;
    const words = segment.trim().split(/\s+/).filter((word) => word && !word.startsWith('-'));
    if (words.length) targets.push(unquote(words[words.length - 1]!));
  }
  return targets;
}



/** The real path of a path that may not exist yet: its nearest existing ancestor, resolved, plus the rest. */
async function realpathOfPossiblyMissing(abs: string): Promise<string> {
  const real = await fs.realpath(abs).catch(() => null);
  if (real) return real;
  const parent = path.dirname(abs);
  if (parent === abs) return abs;
  return path.join(await realpathOfPossiblyMissing(parent), path.basename(abs));
}

/**
 * Words of a command line that name a project path resolving, through a symlink, outside the project or
 * into a credential folder (audit TM-14). A system tool outside the project is not flagged.
 */
export async function symlinkEscapes(line: string, cwd: string, root: string): Promise<string[]> {
  const realRoot = await fs.realpath(root).catch(() => root);
  const found: string[] = [];
  for (const raw of line.split(/[\s;&|()<>]+/)) {
    const word = raw.replace(/^["']|["']$/g, '');
    if (!word || word.startsWith('-') || /[$`*?]/.test(word)) continue;
    const abs = path.resolve(cwd, word);
    // A word that names a project path as written; where it really leads is judged next.
    if (!isSpelledInside(root, abs)) continue;
    const real = await realpathOfPossiblyMissing(abs);
    const segments = real.split(path.sep);
    if (!isSpelledInside(realRoot, real) || segments.some((segment) => CREDENTIAL_FOLDERS.includes(segment))) found.push(word);
  }
  return found;
}

/** Commands that take a here-document as a file's text or as code of another language. A shell is not one: what it is given runs. */
const TAKES_TEXT = /^(cat|tee|node|python[\d.]*|ruby|perl)$/;

/**
 * The line without here-document text that is not shell. A `>` in the file being written is not a write of its own: XML with
 * `${...}` in a script held an unattended run for ten minutes (26 Dec 2026). Piped on, or not read with certainty, it all counts.
 */
function withoutFileText(line: string): string {
  if (!line.includes('<<')) return line;
  const parsed = analyzeShellCommand(line);
  if (!parsed.ok || parsed.operators.some((op) => op.startsWith('|') && op !== '||')) return line;
  const takers = parsed.commands.filter((command) => command.redirects.some((redirect) => /<<-?$/.test(redirect.op)));
  if (!takers.every((command) => TAKES_TEXT.test(path.basename(command.argv[0] ?? '')))) return line;
  return parsed.bodies.reduceRight((text, [from, to]) => text.slice(0, from) + text.slice(to), line);
}

/**
 * A redirect onto a tracked project file the run has never read replaces the user's content unseen
 * (bench: `echo ... > data/sales.csv` to "create test data" wiped the real data). Claude Code's Write
 * tool refuses to overwrite a file that was not read first; the shell gets the same rule.
 */
/**
 * Each overwrite target of a command line with the directory it is written from (audit TM-9): an in-line
 * `cd` moves the directory for the segments after it. `$PWD` and `$HOME` expand to known values (TM-10); a
 * target that still holds a variable or a backtick is returned unchanged for the caller to skip.
 */
export function overwriteTargetsWithDirectory(line: string, startCwd: string): Array<{ target: string; directory: string }> {
  const found: Array<{ target: string; directory: string }> = [];
  let directory = startCwd;
  for (const segment of withoutFileText(line).split(/&&|\|\||;|\n/)) {
    const cd = /^\s*cd\s+("[^"]+"|'[^']+'|[^\s;&|]+)\s*$/.exec(segment);
    if (cd) {
      const dest = cd[1]!.replace(/^(["'])(.*)\1$/, '$2');
      directory = dest.startsWith('~/') && process.env.HOME ? path.join(process.env.HOME, dest.slice(2)) : path.resolve(directory, dest);
      continue;
    }
    for (const target of overwriteTargets(segment)) {
      const expanded = target
        .replace(/\$\{PWD\}|\$PWD\b/g, directory)
        .replace(/\$\{HOME\}|\$HOME\b/g, process.env.HOME ?? '$HOME');
      found.push({ target: expanded, directory });
    }
  }
  return found;
}

/**
 * Overwrite targets that still hold a variable or a command substitution after the known values are expanded
 * (audit TM-10). The guard cannot tell where such a write lands, so it is not refused (scripts use `$OUT/x`
 * legitimately) but it needs approval below full access.
 */
export function unresolvedOverwriteTargets(line: string, cwd: string): string[] {
  return overwriteTargetsWithDirectory(line, cwd)
    .map(({ target }) => target)
    .filter((target) => /[$`]/.test(target));
}

async function unreadOverwrites(line: string, cwd: string, ctx: CodeAgentContext): Promise<string[]> {
  const found: string[] = [];
  for (const { target, directory } of overwriteTargetsWithDirectory(line, cwd)) {
    // "~/x" writes under the home folder: expand it so the project check sees the real path.
    const expanded = target.startsWith('~/') && process.env.HOME ? path.join(process.env.HOME, target.slice(2)) : target;
    if (/^[$~`]|^\/dev\//.test(expanded)) continue;
    const abs = path.resolve(directory, expanded);
    if (!isInsideRoot(ctx.root, abs)) continue;
    const rel = path.relative(ctx.root, abs).split(path.sep).join('/');
    if (ctx.readFiles.has(rel) || ctx.ledger.has(rel)) continue;
    const stat = await fs.stat(abs).catch(() => null);
    if (!stat?.isFile() || stat.size === 0) continue;
    const tracked = await execFileAsync('git', ['ls-files', '--error-unmatch', '--', rel], { cwd: ctx.root }).then(
      () => true,
      () => false,
    );
    if (tracked) found.push(rel);
  }
  return found;
}

const execFileAsync = promisify(execFile);
