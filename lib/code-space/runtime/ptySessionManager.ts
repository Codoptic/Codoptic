import { scrubbedChildEnv } from '@/lib/security/secrets';
import { randomUUID } from 'node:crypto';
import * as pty from '@lydell/node-pty';
import os from 'node:os';
import { ensureRunTempDir } from './runTempDir';
import { leaderEnded, trackProcessGroup } from './processGroups';
import { safeTest } from './safeRegex';
import { emptyTypedInput, foldTerminalInput, typesCd, type TypedInput } from './terminalInput';
import { unknownFolder, type FolderState } from './terminalFolder';

export interface PtySession {
  id: string;
  rootPath: string;
  pty: pty.IPty;
  createdAt: number;
  lastActiveAt: number;
  outputBuffer: string[];
  exitCode?: number;
  exitedAt?: number;
  /** Set for sessions an agent run opened, so they can be closed when that run ends. */
  ownerRunId?: string;
  /** Set for a terminal a paired phone opened. Only that phone may see or use it. */
  phoneId?: string;
  /** Characters the buffer holds are [outputBase, outputEnd) counted from the start, so a reconnecting client can ask for what it missed. */
  outputBase: number;
  outputEnd: number;
  lastInputAt: number;
  lastOutputAt: number;
  /** The input typed since the last completed command, so a command sent in pieces is judged whole. */
  typed: TypedInput;
  /** The folder the shell is in, followed from the cd typed into it. Unset means the folder it started in. */
  folder?: FolderState;
  /** Output length when the last write arrived. A wait matches only output after it. */
  writeMark?: number;
  /** Output length when the last wait returned. A later wait does not match output the earlier one already reported. */
  waitMark?: number;
  /** The last input number a phone sent. A repeat is not written again. */
  phoneInputSeq: number;
  listeners: Set<(event: PtyOutputEvent) => void>;
}

export type PtyOutputEvent = { kind: 'data'; chunk: string; end: number } | { kind: 'exit'; code: number; end: number };

export const MAX_SESSIONS = 16;
const IDLE_TTL_MS = 30 * 60 * 1000;
/** A phone's terminal closes after this long with no input and no output. Long, because a build can be silent for an hour and a person comes back the next morning. */
export const PHONE_IDLE_MS = 24 * 60 * 60 * 1000;
/** A phone's terminal stays this long after its shell exits, so the phone can show the exit code. */
const PHONE_EXIT_KEEP_MS = 60 * 1000;
/** The buffer is cut back to the smaller size only when it passes the larger one, so the join is not repeated on every write. */
const BUFFER_MAX = 512_000;
const BUFFER_KEEP = 384_000;

const globalStore = globalThis as typeof globalThis & {
  __codopticPtySessions?: Map<string, PtySession>;
  __codopticPtySweepTimer?: ReturnType<typeof setInterval>;
};

function sessionMap(): Map<string, PtySession> {
  if (!globalStore.__codopticPtySessions) {
    globalStore.__codopticPtySessions = new Map();
  }
  return globalStore.__codopticPtySessions;
}

function ensureSweepTimer() {
  if (globalStore.__codopticPtySweepTimer) return;
  globalStore.__codopticPtySweepTimer = setInterval(() => sweepPtySessions(), 60_000);
  globalStore.__codopticPtySweepTimer.unref?.();
}

/** Closes idle sessions. A phone's terminal is idle when neither its input nor its output has moved for PHONE_IDLE_MS. */
export function sweepPtySessions(now = Date.now()): void {
  for (const [id, session] of [...sessionMap()]) {
    if (session.phoneId) {
      if (now - Math.max(session.createdAt, session.lastInputAt, session.lastOutputAt) > PHONE_IDLE_MS) disposePtySession(id);
    } else if (now - session.lastActiveAt > IDLE_TTL_MS) {
      disposePtySession(id);
    }
  }
}

function bufferText(session: PtySession): string {
  const joined = session.outputBuffer.join('');
  session.outputBuffer = [joined];
  return joined;
}

export function resolveInteractiveShell(): string {
  if (process.platform === 'win32') {
    return process.env.COMSPEC?.trim() || 'powershell.exe';
  }
  const shell = process.env.SHELL?.trim();
  if (shell) return shell;
  return os.platform() === 'darwin' ? '/bin/zsh' : '/bin/bash';
}

export function createPtySession(rootPath: string, cols = 80, rows = 24, ownerRunId?: string, phoneId?: string): PtySession {
  ensureSweepTimer();
  const map = sessionMap();
  if (map.size >= MAX_SESSIONS) {
    // A shell an agent run is still using is never closed to make room: it would stop without its owner being told. An exited
    // shell goes first, then the oldest one no run owns (a phone's terminal is kept while a laptop shell can go instead).
    const candidates = [...map.values()].filter((session) => session.exitedAt !== undefined || !session.ownerRunId);
    const oldest = candidates.sort((a, b) => Number(a.exitedAt === undefined) - Number(b.exitedAt === undefined) || Number(!!a.phoneId) - Number(!!b.phoneId) || a.lastActiveAt - b.lastActiveAt)[0];
    if (!oldest) throw new Error(`All ${MAX_SESSIONS} terminals are in use by agent runs. Close one first.`);
    disposePtySession(oldest.id);
  }

  const shell = resolveInteractiveShell();
  const shellLower = shell.toLowerCase();
  const shellArgs =
    process.platform === 'win32'
      ? shellLower.includes('powershell')
        ? ['-NoLogo']
        : []
      : ['-l'];
  const id = randomUUID();
  const ptyProcess = pty.spawn(shell, shellArgs, {
    name: 'xterm-256color',
    cols,
    rows,
    cwd: rootPath,
    // The interactive terminal runs in the edited project; it must not inherit Codoptic's own keys.
    // A run's shell uses the run's own temp folder, the one the policy treats as free to write (QA pass 3 X7).
    env: scrubbedChildEnv(process.env, { TERM: 'xterm-256color', COLORTERM: 'truecolor', ...(ownerRunId && ensureRunTempDir(ownerRunId) ? { TMPDIR: ensureRunTempDir(ownerRunId)! } : {}) }) as Record<string, string>,
  });

  // A shell an agent run opened is stopped at shutdown too. It leads its own group, so the group is what gets signalled.
  if (ownerRunId) trackProcessGroup(ptyProcess.pid);
  const now = Date.now();
  const session: PtySession = {
    id,
    rootPath,
    pty: ptyProcess,
    createdAt: now,
    lastActiveAt: now,
    outputBuffer: [],
    ownerRunId,
    phoneId,
    outputBase: 0,
    outputEnd: 0,
    lastInputAt: now,
    lastOutputAt: now,
    typed: emptyTypedInput(),
    phoneInputSeq: 0,
    listeners: new Set(),
  };
  ptyProcess.onData((chunk) => {
    session.outputBuffer.push(chunk);
    session.outputEnd += chunk.length;
    if (session.outputEnd - session.outputBase > BUFFER_MAX) {
      const kept = bufferText(session).slice(-BUFFER_KEEP);
      session.outputBuffer = [kept];
      session.outputBase = session.outputEnd - kept.length;
    }
    session.lastActiveAt = Date.now();
    session.lastOutputAt = session.lastActiveAt;
    for (const listener of session.listeners) listener({ kind: 'data', chunk, end: session.outputEnd });
  });
  ptyProcess.onExit((event) => {
    session.exitCode = event.exitCode;
    session.exitedAt = Date.now();
    if (ownerRunId) leaderEnded(ptyProcess.pid);
    session.lastActiveAt = Date.now();
    for (const listener of session.listeners) listener({ kind: 'exit', code: event.exitCode, end: session.outputEnd });
    if (phoneId) setTimeout(() => disposePtySession(id), PHONE_EXIT_KEEP_MS).unref?.();
  });
  map.set(id, session);
  return session;
}

export function getPtySession(sessionId: string): PtySession | undefined {
  const session = sessionMap().get(sessionId);
  if (session) session.lastActiveAt = Date.now();
  return session;
}

export function touchPtySession(sessionId: string): void {
  const session = sessionMap().get(sessionId);
  if (session) session.lastActiveAt = Date.now();
}

export function resizePtySession(sessionId: string, cols: number, rows: number): boolean {
  const session = getPtySession(sessionId);
  if (!session) return false;
  // A shell that has ended keeps its text on the page, and has no size to change: node-pty throws for it.
  if (session.exitedAt !== undefined) return true;
  session.pty.resize(Math.max(2, cols), Math.max(1, rows));
  return true;
}

export function writePtySession(sessionId: string, data: string): boolean {
  const session = getPtySession(sessionId);
  if (!session) return false;
  session.lastInputAt = Date.now();
  const folded = foldTerminalInput(session.typed, data);
  session.typed = folded.state;
  // A cd that reaches the shell by this route is not followed here, so the folder is no longer known.
  if (folded.completed.some((line) => typesCd(line.text))) session.folder = unknownFolder();
  session.writeMark = session.outputEnd;
  session.pty.write(data);
  return true;
}

export function readPtySession(sessionId: string, maxChars = 12_000, clear = false): { output: string; exitCode?: number; exited: boolean } | null {
  const session = getPtySession(sessionId);
  if (!session) return null;
  const output = bufferText(session).slice(-Math.max(1, maxChars));
  if (clear) {
    session.outputBuffer = [];
    session.outputBase = session.outputEnd;
  }
  return { output, exitCode: session.exitCode, exited: session.exitedAt !== undefined };
}

export function listPtySessions(): PtySession[] {
  return [...sessionMap().values()];
}

/**
 * What a client that has seen output up to `after` still needs, and a listener for what comes next. Both happen in the same
 * synchronous step, so nothing is missed or sent twice. `reset` means the client's place is gone and `text` is all that is kept.
 */
export function attachPtyOutput(
  sessionId: string,
  after: number | null,
  listener: (event: PtyOutputEvent) => void,
): { reset: boolean; start: number; text: string; end: number; exitCode?: number; exited: boolean; detach: () => void } | null {
  const session = sessionMap().get(sessionId);
  if (!session) return null;
  session.lastActiveAt = Date.now();
  const all = bufferText(session);
  const inside = after !== null && after >= session.outputBase && after <= session.outputEnd;
  const reset = after !== null && !inside;
  const start = inside ? after : session.outputBase;
  const text = inside ? all.slice(after - session.outputBase) : all;
  session.listeners.add(listener);
  return {
    reset,
    start,
    text,
    end: session.outputEnd,
    exitCode: session.exitCode,
    exited: session.exitedAt !== undefined,
    detach: () => {
      session.listeners.delete(listener);
    },
  };
}

/** The buffered output from `mark` on. A mark that the buffer has already cut back past means all of what is kept is newer. */
function outputSince(session: PtySession, mark: number): string {
  const all = bufferText(session);
  return mark <= session.outputBase ? all : all.slice(mark - session.outputBase);
}

/** Where a wait starts matching: after the last write, and after anything an earlier wait already returned. */
function waitFrom(session: PtySession, startEnd: number): number {
  if (session.writeMark === undefined) return startEnd;
  return Math.max(session.writeMark, session.waitMark ?? 0);
}

export async function waitForPtySession(
  sessionId: string,
  options: { pattern?: string; timeoutMs?: number; pollMs?: number } = {},
): Promise<{ output: string; matched: boolean; exited: boolean; exitCode?: number } | null> {
  const startedAt = Date.now();
  const timeoutMs = options.timeoutMs ?? 30_000;
  const pollMs = options.pollMs ?? 250;
  const pattern = options.pattern;
  const session = sessionMap().get(sessionId);
  if (!session) return null;
  const startEnd = session.outputEnd;
  while (Date.now() - startedAt < timeoutMs) {
    const snapshot = readPtySession(sessionId, 24_000);
    if (!snapshot) return null;
    // Output printed before the last write is the reply to an earlier command, not this one.
    const matched = pattern ? safeTest(pattern, 'i', outputSince(session, waitFrom(session, startEnd))) : snapshot.exited;
    if (matched || snapshot.exited) {
      session.waitMark = session.outputEnd;
      return { ...snapshot, matched };
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  const snapshot = readPtySession(sessionId, 24_000);
  session.waitMark = session.outputEnd;
  return snapshot ? { ...snapshot, matched: false } : null;
}

export function signalPtySession(sessionId: string, signal: 'SIGINT' | 'SIGTERM' | 'SIGKILL' = 'SIGTERM'): boolean {
  const session = getPtySession(sessionId);
  if (!session) return false;
  if (signal === 'SIGINT') session.pty.write('\x03');
  else session.pty.kill(signal);
  return true;
}

export function disposePtySession(sessionId: string): void {
  const session = sessionMap().get(sessionId);
  if (!session) return;
  try {
    session.pty.kill();
  } catch {
    // Process may already be gone.
  }
  sessionMap().delete(sessionId);
}

/** Close every shell an agent run opened. User-opened terminal-panel sessions have no owner and are left alone. */
export function disposeRunPtySessions(runId: string): number {
  let closed = 0;
  for (const [id, session] of [...sessionMap()]) {
    if (session.ownerRunId !== runId) continue;
    disposePtySession(id);
    closed += 1;
  }
  return closed;
}
