import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { scrubbedChildEnv } from '@/lib/security/secrets';
import { HARDENED_GIT_ENV, hardenGitArgs } from '@/lib/security/gitSafety';
import { formatCommand, isCircuitBreakerTerminalCommand, isRiskyTerminalCommand, redactTerminalOutput, type TerminalCommand } from './terminalPolicy';
import { wrapSandboxedCommand } from './sandboxRuntime';
import { trackProcessGroup } from './processGroups';

export interface TerminalRunResult {
  command: string;
  status: 'passed' | 'failed' | 'skipped';
  output: string;
  durationMs: number;
  /** Set only when the command was handed over at its time limit (detachOnTimeout). Its status is not final: its end comes to onFinish. */
  detached?: true;
  /** Process exit code when it ran to completion; null when killed by a signal or never started. */
  exitCode?: number | null;
  timedOut?: boolean;
}

export interface TerminalChunk {
  stream: 'stdout' | 'stderr';
  chunk: string;
  command: string;
}

/** Default and ceiling for one command, matching Claude Code's Bash tool (2 min / 10 min). */
export const DEFAULT_COMMAND_TIMEOUT_MS = 120_000;
export const MAX_COMMAND_TIMEOUT_MS = 600_000;
const KILL_GRACE_MS = 3_000;
/**
 * Defaults for a command that has no terminal: an editor, pager or credential prompt has nothing to answer it, so it waits
 * forever (vi without a terminal hangs). They are fallbacks only: anything the host environment or the command itself sets wins.
 */
const NON_INTERACTIVE_DEFAULTS: Record<string, string> = { GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'false', EDITOR: 'false', VISUAL: 'false', GIT_PAGER: 'cat', PAGER: 'cat', TERM: 'dumb', NO_COLOR: '1' };

/** The environment a command the run makes is started with: no credentials, and the non-interactive defaults. Shared with the improve loop's checks and measure. */
export function commandBaseEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return scrubbedChildEnv({ ...NON_INTERACTIVE_DEFAULTS, ...process.env }, extra);
}

/** Most text held back while a line is open, so a long unbroken line cannot hold the stream for good. */
const OPEN_LINE_HOLD = 4096;

/**
 * The part of a stream's text that can be shown now: everything up to the last line break. An unfinished private key block is
 * held too. A secret written in two pieces only matches once both have arrived, so it must not be cut between them.
 */
function releasableOutput(text: string): { release: string; keep: string } {
  let cut = Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r')) + 1;
  const begin = text.lastIndexOf('-----BEGIN ');
  if (begin >= 0 && !text.includes('-----END ', begin)) cut = Math.min(cut, begin);
  if (text.length - cut > OPEN_LINE_HOLD) cut = text.length - OPEN_LINE_HOLD;
  return { release: text.slice(0, cut), keep: text.slice(cut) };
}

export function clampCommandTimeout(value?: number, max: number = MAX_COMMAND_TIMEOUT_MS): number {
  if (!Number.isFinite(value) || !value || value <= 0) return DEFAULT_COMMAND_TIMEOUT_MS;
  return Math.min(max, Math.max(1_000, Math.floor(value)));
}

/** Resolve a command's cwd and refuse any that leaves the project root. */
export function resolveCommandCwd(root: string, cwd?: string, extraDirs: readonly string[] = []): string | null {
  const base = path.resolve(root);
  if (!cwd) return base;
  const target = path.resolve(base, cwd);
  if (target === base || target.startsWith(`${base}${path.sep}`)) return target;
  for (const dir of extraDirs) {
    const extra = path.resolve(dir);
    if (target === extra || target.startsWith(`${extra}${path.sep}`)) return target;
  }
  return null;
}

/**
 * Signal the child's whole process group. `npm test` spawns node which spawns workers; a plain
 * child.kill only reached npm and left the workers running after a timeout or Stop.
 */
function killTree(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  // The group can outlive the shell (`server & echo started`), so signal it even after the shell exited.
  if (process.platform === 'win32' && (child.exitCode !== null || child.signalCode !== null)) return;
  try {
    if (process.platform !== 'win32') process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      child.kill(signal);
    } catch {
      /* already gone */
    }
  }
}

/** Colour and cursor escape sequences: useful in a terminal, noise (and tokens) for the model. */
const ANSI_PATTERN = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

/** Overstrikes that man, less and others print for bold and underline: `N\bNA\bAM\bME\bE` is NAME. Kept only the last letter. */
const OVERSTRIKE_PATTERN = /[^\n\x08]\x08/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, '').replace(OVERSTRIKE_PATTERN, '').replace(/\x08/g, '');
}

/** How long to wait for output after the shell exits before treating an open pipe as a background job. */
const ORPHAN_PIPE_GRACE_MS = 500;

/** A silent command whose processes use at least this share of one processor is working, not waiting for a visitor. */
export const WORKING_CPU_SHARE = 0.05;

/** Processor time used so far by a command and everything it started, in seconds. Undefined when it cannot be read. */
export function groupCpuSeconds(pid: number | undefined): Promise<number | undefined> {
  if (!pid || process.platform === 'win32') return Promise.resolve(undefined);
  return new Promise((resolve) => {
    execFile('ps', ['-axo', 'pgid=,time='], { timeout: 5_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      if (error) return resolve(undefined);
      let total = 0;
      for (const line of stdout.split('\n')) {
        const [group, time] = line.trim().split(/\s+/);
        if (Number(group) !== pid || !time) continue;
        // [days-]hours:minutes:seconds, or minutes:seconds.hundredths on macOS.
        const [clock, days] = time.split('-').reverse();
        total += Number(days ?? 0) * 86_400 + clock!.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
      }
      resolve(Number.isFinite(total) ? total : undefined);
    });
  });
}

export class TerminalRunner {
  async run(command: TerminalCommand, root: string, signal?: AbortSignal, options: { allowRisky?: boolean; sandbox?: boolean; protectProject?: boolean; readOnlyProject?: boolean; offline?: boolean; sockets?: string; tempDir?: string; extraDirs?: readonly string[] } = {}): Promise<TerminalRunResult> {
    return this.runStreaming(command, root, undefined, signal, options);
  }

  async runStreaming(
    command: TerminalCommand,
    root: string,
    onChunk?: (chunk: TerminalChunk) => void | Promise<void>,
    signal?: AbortSignal,
    options: {
      allowRisky?: boolean;
      sandbox?: boolean;
      protectProject?: boolean;
      readOnlyProject?: boolean;
      offline?: boolean;
      /** With `offline`: a folder whose sockets may be used (ProfileInput.sockets). */
      sockets?: string;
      tempDir?: string;
      extraDirs?: readonly string[];
      onSpawn?: (pid: number) => void;
      /**
       * At its time limit the command is not killed: the call returns with status 'running' and the process keeps going
       * under the same sandbox and approval, and onDetach receives its output so far. Its later output goes to whatever
       * the caller routes, and onFinish gets the final result. The process still ends at maxTotalMs from its start.
       */
      detachOnTimeout?: { maxTotalMs: number; onDetach: (outputSoFar: string) => void; onFinish: (result: TerminalRunResult) => void };
      /**
       * With detachOnTimeout: a command that has printed nothing for quietMs, once it has run afterMs, is handed over at once
       * rather than at the time limit. A dev server or a watcher prints its ready line and then stays silent; it need not
       * hold the call for the whole limit. A command that keeps printing, or prints nothing yet but keeps the processor busy (tests
       * piped through tail, a build), is left to finish or to reach the limit.
       */
      detachWhenQuiet?: { afterMs: number; quietMs: number };
      /** The person asked to send this command to the background (Ctrl+B). */
      detachNow?: AbortSignal;
    } = {},
  ): Promise<TerminalRunResult> {
    const startedAt = Date.now();
    const displayCommand = command.display ?? formatCommand(command);
    if (isCircuitBreakerTerminalCommand(command)) {
      return {
        command: displayCommand,
        status: 'skipped',
        output: `Command blocked by terminal circuit breaker: ${displayCommand}`,
        durationMs: Date.now() - startedAt,
      };
    }
    if (!options.allowRisky && isRiskyTerminalCommand(command)) {
      return {
        command: displayCommand,
        status: 'skipped',
        output: `Command requires explicit approval: ${displayCommand}`,
        durationMs: Date.now() - startedAt,
      };
    }
    if (signal?.aborted) {
      return {
        command: displayCommand,
        status: 'skipped',
        output: 'Command skipped because the run was cancelled.',
        durationMs: Date.now() - startedAt,
      };
    }

    if (options.tempDir) await mkdir(options.tempDir, { recursive: true, mode: 0o700 }).catch(() => undefined);
    // A stop that came while the folder was being made: the abort listener is not attached yet, so nothing would stop the command.
    if (signal?.aborted) {
      return {
        command: displayCommand,
        status: 'skipped',
        output: 'Command skipped because the run was cancelled.',
        durationMs: Date.now() - startedAt,
      };
    }
    const cwd = resolveCommandCwd(root, command.cwd, options.extraDirs);
    if (!cwd) {
      return {
        command: displayCommand,
        status: 'skipped',
        output: `Command refused: working directory "${command.cwd}" is outside the project root.`,
        durationMs: Date.now() - startedAt,
      };
    }
    const timeoutMs = clampCommandTimeout(command.timeoutMs, command.maxTimeoutMs);

    // The start of the output is kept up to maxBuffer, then the end: a build or test log's summary and failures are at its end.
    const outputParts: string[] = [];
    const maxBuffer = 1024 * 1024 * 12;
    const TAIL_CHARS = 64_000;
    let tailText = '';
    let beyondHead = 0;
    let collectedBytes = 0;
    let timedOut = false;
    let detached = false;
    let lastOutputAt = Date.now();

    // Each stream's open line is held back until it completes, so a secret written in two pieces is redacted whole (shell-3).
    // The stored output stays raw; the result and the live chunks are redacted when they are released.
    const openLines = { stdout: '', stderr: '' };
    const appendOutput = async (stream: 'stdout' | 'stderr', value: Buffer | string) => {
      const raw = String(value);
      collectedBytes += Buffer.byteLength(raw);
      lastOutputAt = Date.now();
      if (collectedBytes <= maxBuffer) {
        outputParts.push(raw);
      } else {
        beyondHead += raw.length;
        tailText = (tailText + raw).slice(-TAIL_CHARS);
      }
      const { release, keep } = releasableOutput(openLines[stream] + raw);
      openLines[stream] = keep;
      if (release) await onChunk?.({ stream, chunk: redactTerminalOutput(release), command: displayCommand });
    };
    /** The output so far: its start, a note on what was left out of the middle, and its end. */
    const outputText = (): string => {
      if (!beyondHead) return outputParts.join('');
      const omitted = beyondHead - tailText.length;
      return `${outputParts.join('')}${omitted > 0 ? `\n[... ${omitted} characters left out of the middle ...]\n` : ''}${tailText}`;
    };

    return new Promise<TerminalRunResult>((resolve) => {
      const isGit = path.basename(command.command).replace(/\.exe$/i, '') === 'git';
      const args = isGit ? hardenGitArgs(command.args) : command.args;
      // `sandbox: false` is an approved escalation: this one command runs outside the sandbox.
      const sandboxed = wrapSandboxedCommand(command.command, args, root, { disabled: options.sandbox === false, protectProject: options.protectProject, readOnlyProject: options.readOnlyProject, offline: options.offline, sockets: options.sockets });
      const child = spawn(sandboxed.command, sandboxed.args, {
        cwd,
        // The run's own temp folder is where this command's tools put temporary files (QA pass 3 X7).
        env: scrubbedChildEnv({ ...NON_INTERACTIVE_DEFAULTS, ...process.env }, { ...(isGit ? HARDENED_GIT_ENV : {}), ...(options.tempDir ? { TMPDIR: options.tempDir } : {}) }),
        // Nothing is ever written to a command's stdin; an open pipe made prompts (npm init, cat) hang to the timeout.
        stdio: ['ignore', 'pipe', 'pipe'],
        // Own process group so timeout/Stop can signal every descendant at once.
        detached: process.platform !== 'win32',
      });
      if (child.pid !== undefined) options.onSpawn?.(child.pid);
      // Kept until the command ends, so a server shutdown can still stop its group (see processGroups.ts).
      const untrackGroup = child.pid !== undefined ? trackProcessGroup(child.pid) : () => {};

      let escalation: NodeJS.Timeout | undefined;
      const terminate = () => {
        killTree(child, 'SIGTERM');
        escalation ??= setTimeout(() => killTree(child, 'SIGKILL'), KILL_GRACE_MS);
        escalation.unref?.();
      };

      const kill = () => {
        timedOut = true;
        terminate();
      };
      // Still running and to be handed over (at the limit, or quiet for a while): the process keeps going until its own maximum.
      const handOver = (detach: NonNullable<typeof options.detachOnTimeout>) => {
        detached = true;
        // Handed over early by the quiet check: the time limit must not hand it over a second time.
        clearTimeout(limit);
        clearTimeout(quietTimer);
        const outputSoFar = redactTerminalOutput(stripAnsi(outputText()).trim());
        detach.onDetach(outputSoFar);
        resolve({ command: displayCommand, status: 'skipped', output: outputSoFar, durationMs: Date.now() - startedAt, detached: true });
        limit = setTimeout(kill, Math.max(0, detach.maxTotalMs - (Date.now() - startedAt)));
        limit.unref?.();
      };
      let settled = false;
      let limit: NodeJS.Timeout | undefined = setTimeout(() => {
        const detach = options.detachOnTimeout;
        if (!detach) return kill();
        handOver(detach);
      }, timeoutMs);
      const onDetachNow = () => {
        if (settled || detached || !options.detachOnTimeout) return;
        handOver(options.detachOnTimeout);
      };
      if (options.detachNow) {
        if (options.detachNow.aborted) onDetachNow();
        else options.detachNow.addEventListener('abort', onDetachNow, { once: true });
      }
      let quietTimer: NodeJS.Timeout | undefined;
      const quiet = options.detachOnTimeout && options.detachWhenQuiet ? options.detachWhenQuiet : undefined;
      let cpuBefore: number | undefined;
      const checkQuiet = async () => {
        if (settled || detached || !options.detachOnTimeout) return;
        const silentFor = Date.now() - lastOutputAt;
        const cpu = await groupCpuSeconds(child.pid);
        if (settled || detached) return;
        const working = cpu !== undefined && (cpuBefore === undefined || Math.abs(cpu - cpuBefore) >= (quiet!.quietMs / 1000) * WORKING_CPU_SHARE);
        // It also counts as work when the total falls: a process of the command has ended.
        cpuBefore = cpu;
        if (silentFor >= quiet!.quietMs && !working) return handOver(options.detachOnTimeout);
        quietTimer = setTimeout(checkQuiet, silentFor >= quiet!.quietMs ? quiet!.quietMs : quiet!.quietMs - silentFor);
        quietTimer.unref?.();
      };
      if (quiet) {
        quietTimer = setTimeout(checkQuiet, quiet.afterMs);
        quietTimer.unref?.();
      }
      const clearLimit = () => {
        if (limit) clearTimeout(limit);
        clearTimeout(quietTimer);
      };

      const abort = () => {
        terminate();
      };
      // A result for a call that already returned goes to the job, not to resolve.
      const deliver = (result: TerminalRunResult) => {
        if (detached && options.detachOnTimeout) options.detachOnTimeout.onFinish(result);
        else resolve(result);
      };
      signal?.addEventListener('abort', abort, { once: true });

      // After the shell exits, output still arriving (a large buffer draining) restarts the grace period,
      // so only a pipe that stays quiet is treated as held by a background process.
      let exitCode: number | null | undefined;
      let orphanTimer: NodeJS.Timeout | undefined;
      const armOrphanTimer = () => {
        if (exitCode === undefined || settled) return;
        if (orphanTimer) clearTimeout(orphanTimer);
        orphanTimer = setTimeout(() => finish(exitCode ?? null, true), ORPHAN_PIPE_GRACE_MS);
        orphanTimer.unref?.();
      };
      child.stdout?.on('data', (chunk: Buffer) => {
        void appendOutput('stdout', chunk);
        armOrphanTimer();
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        void appendOutput('stderr', chunk);
        armOrphanTimer();
      });

      const seconds = () => ((Date.now() - startedAt) / 1000).toFixed(1);
      const finish = (code: number | null, orphaned: boolean) => {
        if (settled) return;
        settled = true;
        untrackGroup();
        clearLimit();
        if (orphanTimer) clearTimeout(orphanTimer);
        // The SIGKILL escalation stays armed after the shell exits: a descendant in the same group that ignores
        // SIGTERM would otherwise survive (audit TM-13). killTree on an empty group is a no-op.
        signal?.removeEventListener('abort', abort);
        if (orphaned) {
          // Stop reading so the run is not held by a process that may run for hours.
          child.stdout?.destroy();
          child.stderr?.destroy();
        }
        const timeoutMessage = timedOut ? `\nCommand timed out after ${timeoutMs}ms.` : '';
        const cancelledMessage = signal?.aborted ? `\nCommand cancelled after ${seconds()}s (the run was stopped).` : '';
        const orphanMessage = orphaned
          ? '\n[The command left a background process running; its later output is not shown. Start long-running servers with run_in_background.]'
          : '';
        const clippedMessage = collectedBytes > maxBuffer ? '\n[Output exceeded the terminal buffer: its start and its end are kept.]' : '';
        // What is still held back (an open line) is released now, redacted, so nothing is left out of the live stream.
        for (const stream of ['stdout', 'stderr'] as const) {
          const rest = openLines[stream];
          openLines[stream] = '';
          if (rest) void onChunk?.({ stream, chunk: redactTerminalOutput(rest), command: displayCommand });
        }
        const body = stripAnsi(outputText()).trim();
        const output = redactTerminalOutput(
          `${body}${timeoutMessage}${cancelledMessage}${orphanMessage}${clippedMessage}`.trim() || (signal?.aborted ? 'Command cancelled (the run was stopped).' : command.reason),
        );
        deliver({
          command: displayCommand,
          status: signal?.aborted ? 'skipped' : code === 0 && !timedOut ? 'passed' : 'failed',
          output,
          durationMs: Date.now() - startedAt,
          exitCode: code,
          timedOut,
        });
      };

      // Root Cause vs Logic: 'close' waits for every holder of the output pipes, so `server & echo ok`
      // blocked the call until the timeout and was then labelled a timeout. The shell's own exit is
      // the end of the command; a pipe still open shortly after it belongs to a background job.
      child.on('exit', (code) => {
        exitCode = code;
        armOrphanTimer();
      });

      child.on('error', (error) => {
        if (settled) return;
        settled = true;
        untrackGroup();
        clearLimit();
        if (escalation) clearTimeout(escalation);
        signal?.removeEventListener('abort', abort);
        const output = redactTerminalOutput([...outputParts, error.message].filter(Boolean).join('\n').trim() || command.reason);
        deliver({
          command: displayCommand,
          status: signal?.aborted ? 'skipped' : 'failed',
          output,
          durationMs: Date.now() - startedAt,
        });
      });

      child.on('close', (code) => finish(code, false));
    });
  }
}
