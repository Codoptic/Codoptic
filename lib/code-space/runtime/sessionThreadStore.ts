import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChatMessage } from '@/lib/agent/providers';
import { fitThreadToBudget, wipeOldToolResults } from './compactionEngine';

/**
 * The live conversation of a Code Space session, kept between runs.
 *
 * Root Cause vs Logic: every Code-mode message used to start a fresh agent seeded with only the latest
 * user message, so "now add a test for it" reached a model that had never seen "it". Claude Code,
 * OpenCode and Cursor keep one thread per conversation. The thread is now saved when a run ends and
 * restored when the next message in the same session (and project) arrives. Old tool output is
 * shortened before saving; the in-run compaction keeps the thread inside the model's window.
 */
/**
 * Where a user turn starts in the saved thread. A conversation fork cuts the thread at these points,
 * so the fork keeps the history up to its message and none of the original's later turns.
 * `ordinal` is the user message's position among the user messages the page sent (1-based), the same
 * count `userMessageCount` uses. `digest` checks the message is still there after compaction.
 */
export interface TurnMark {
  ordinal: number;
  index: number;
  digest: string;
  /** The run that answered this message: its file snapshot is what a rewind to the message puts back. Older marks have none. */
  runId?: string;
}

export function threadDigest(content: string): string {
  // Only the head is hashed: saving may clip the tail of a long seed message, never its start.
  return createHash('sha256').update(content.slice(0, 256)).digest('hex').slice(0, 16);
}

export interface SessionThread {
  sessionId: string;
  root: string;
  messages: ChatMessage[];
  savedAt: number;
  /** How many user turns this thread has absorbed. */
  turns: number;
  /**
   * User messages in the client's conversation when this thread was saved. A later request with the
   * same number or fewer means the user rewound or edited an earlier prompt, so the thread is stale.
   */
  userMessageCount?: number;
  /**
   * Files a run changed before it paused to ask the user. The answer starts a new run, which reloads
   * them so its changed-file list and completion checks still cover them.
   */
  pendingChanges?: Array<{ path: string; beforeContent: string; existedBefore: boolean }>;
  /** Where each user turn starts in `messages`; see TurnMark. */
  turnMarks?: TurnMark[];
  /** The worktree this conversation entered and has not left. The next message re-enters it. */
  worktreeId?: string;
  /** Folders the person added with /add-dir. */
  extraDirs?: string[];
}

/** Longer than the longest wait (wait_for), so a conversation that slept for months still knows what it was doing. */
const MAX_AGE_MS = 100 * 24 * 60 * 60_000;
const MAX_BYTES = 6 * 1024 * 1024;

/**
 * Kept under the state folder, beside the goal records, so a server started from another folder still finds a goal's
 * conversation (it was under the working folder, and a restart from elsewhere resumed the brief alone).
 */
function threadDir(): string {
  if (process.env.CODE_SPACE_SESSION_THREAD_DIR) return process.env.CODE_SPACE_SESSION_THREAD_DIR;
  return path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic', 'projects'), '_session-threads');
}

function threadPath(sessionId: string, dir = threadDir()): string {
  return path.join(dir, `${sessionId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120)}.json`);
}

/** Where conversations were kept until 26 Dec 2026. Still read, so one from before then can be continued. */
const formerDir = () => path.join(/* turbopackIgnore: true */ process.cwd(), '.codoptic-cache', 'session-threads');

async function readThread(sessionId: string): Promise<SessionThread> {
  const text = await fs.readFile(threadPath(sessionId), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT' || process.env.CODE_SPACE_SESSION_THREAD_DIR) throw error;
    return fs.readFile(threadPath(sessionId, formerDir()), 'utf8');
  });
  return JSON.parse(text) as SessionThread;
}

export async function saveSessionThread(thread: SessionThread): Promise<void> {
  // Keep the thread whole when it fits (a pause to ask the user must not forget the files already
  // read); only a large one has its older tool results shortened to stubs the model can re-fetch.
  // The loop fits the thread to the model's window when it resumes.
  let messages = thread.messages;
  let body = JSON.stringify({ ...thread, messages });
  if (Buffer.byteLength(body) > MAX_BYTES) {
    messages = wipeOldToolResults(thread.messages, 6);
    body = JSON.stringify({ ...thread, messages });
  }
  if (Buffer.byteLength(body) > MAX_BYTES) {
    messages = wipeOldToolResults(thread.messages, 1);
    body = JSON.stringify({ ...thread, messages });
  }
  // Clip the largest bodies instead of dropping the thread, which lost the whole conversation (audit D4).
  // The fit counts characters and the cap counts bytes, so halve the budget until multibyte text fits.
  for (let budget = Math.floor(MAX_BYTES / 4 / 1.5); Buffer.byteLength(body) > MAX_BYTES && budget >= 1_000; budget = Math.floor(budget / 2)) {
    fitThreadToBudget(messages, budget);
    body = JSON.stringify({ ...thread, messages });
  }
  // Still over the cap (a very large set of changed files): it is saved anyway. Removing it, or keeping the previous save,
  // would resume the conversation without its latest turns, which is the loss this store exists to prevent.
  if (Buffer.byteLength(body) > MAX_BYTES) console.warn(`[session] thread for ${thread.sessionId} is ${Buffer.byteLength(body)} bytes; kept whole`);
  await fs.mkdir(threadDir(), { recursive: true });
  const target = threadPath(thread.sessionId);
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temp, body, { encoding: 'utf8', mode: 0o600 });
  await fs.rename(temp, target);
}

/**
 * The saved thread for this session, or null when there is none, it expired, belongs to another
 * project, or the client's conversation was rewound past it (`userMessageCount`, when given, is the
 * number of user messages in the current request, the new one included).
 */
export async function loadSessionThread(sessionId: string, root: string, userMessageCount?: number): Promise<SessionThread | null> {
  let thread: SessionThread;
  try {
    thread = await readThread(sessionId);
  } catch {
    return null;
  }
  if (thread.sessionId !== sessionId || path.resolve(thread.root) !== path.resolve(root)) return null;
  const rewound =
    userMessageCount !== undefined && thread.userMessageCount !== undefined && userMessageCount <= thread.userMessageCount;
  if (rewound || Date.now() - thread.savedAt > MAX_AGE_MS || !Array.isArray(thread.messages) || thread.messages.length < 2) {
    await clearSessionThread(sessionId);
    return null;
  }
  return thread;
}

export async function clearSessionThread(sessionId: string): Promise<void> {
  await fs.rm(threadPath(sessionId), { force: true });
  if (!process.env.CODE_SPACE_SESSION_THREAD_DIR) await fs.rm(threadPath(sessionId, formerDir()), { force: true });
}

export interface ForkThreadResult {
  carried: boolean;
  /** Why no thread came across; the fork still opens, but its next run starts from the new message only. */
  reason?: string;
}

/**
 * Copy the saved thread of `sourceSessionId` into `targetSessionId`, cut at one turn. The source is only
 * read. `includeReply` keeps the turn's answer too; without it the cut stops at the user's message.
 */
export async function forkSessionThread(args: {
  sourceSessionId: string;
  targetSessionId: string;
  ordinal: number;
  includeReply: boolean;
  now?: number;
}): Promise<ForkThreadResult> {
  let source: SessionThread;
  try {
    source = await readThread(args.sourceSessionId);
  } catch {
    return { carried: false, reason: 'The original conversation has no saved memory yet.' };
  }
  if (!Array.isArray(source.messages) || source.sessionId !== args.sourceSessionId) {
    return { carried: false, reason: 'The original conversation memory could not be read.' };
  }
  const marks = source.turnMarks ?? [];
  const start = marks.find((mark) => mark.ordinal === args.ordinal);
  if (!start || !isMarkIntact(source.messages, start)) {
    return { carried: false, reason: 'The original conversation memory no longer lines up with this message.' };
  }
  let end = start.index + 1;
  if (args.includeReply) {
    const next = marks.find((mark) => mark.ordinal === args.ordinal + 1);
    if (next) {
      if (!isMarkIntact(source.messages, next) || next.index <= start.index) {
        return { carried: false, reason: 'The original conversation memory no longer lines up with this reply.' };
      }
      end = next.index;
    } else {
      end = source.messages.length;
    }
    if (end <= start.index + 1) return { carried: false, reason: 'This reply was not saved yet.' };
  }
  const messages = source.messages.slice(0, end);
  await saveSessionThread({
    sessionId: args.targetSessionId,
    root: source.root,
    messages,
    savedAt: args.now ?? Date.now(),
    turns: marks.filter((mark) => mark.ordinal <= args.ordinal && mark.index < end).length,
    userMessageCount: args.ordinal,
    turnMarks: marks.filter((mark) => mark.ordinal <= args.ordinal && mark.index < end),
  });
  return { carried: true };
}

/**
 * The conversation goes on in another project. Its memory comes along with a word about the change, since every path in it is of the
 * old folder. Files a paused run had changed stay with the old folder: they are not part of the new one.
 */
export async function moveSessionThread(sessionId: string, root: string): Promise<void> {
  const thread = await readThread(sessionId).catch(() => null);
  if (!thread || !Array.isArray(thread.messages) || path.resolve(thread.root) === path.resolve(root)) return;
  const note: ChatMessage = { role: 'user', harness: 'note', content: `This conversation was moved to another project. It worked in ${thread.root} until now; from here on it works in ${root}. File paths and contents above are of the old folder: look at the new one before you rely on them.` };
  await saveSessionThread({ ...thread, root, messages: [...thread.messages, note], pendingChanges: undefined, worktreeId: undefined, extraDirs: undefined });
}

/**
 * The saved mark of the user's message `ordinal`, when the conversation memory on disk still lines up with it. The reason says
 * why it does not.
 */
export async function turnMarkFor(sessionId: string, ordinal: number): Promise<{ ok: true; mark: TurnMark } | { ok: false; reason: string }> {
  let source: SessionThread;
  try {
    source = await readThread(sessionId);
  } catch {
    return { ok: false, reason: 'The conversation has no saved memory, so it cannot be rewound.' };
  }
  const mark = (source.turnMarks ?? []).find((item) => item.ordinal === ordinal);
  if (!mark || !isMarkIntact(source.messages, mark)) return { ok: false, reason: 'The conversation memory no longer lines up with that message, so it cannot be rewound.' };
  return { ok: true, mark };
}

/** Every message of the person's that the saved thread still holds, with the run that answered it. */
export const turnMarksOf = async (sessionId: string): Promise<TurnMark[]> => (await readThread(sessionId).catch(() => null))?.turnMarks ?? [];

/**
 * Cuts the saved conversation back to just before the user's message `ordinal`. The message itself goes too, as it does when
 * a person edits and sends it again. Nothing before it is changed.
 */
export async function cutSessionThreadBefore(sessionId: string, ordinal: number, now = Date.now()): Promise<void> {
  const source = await readThread(sessionId);
  const start = (source.turnMarks ?? []).find((item) => item.ordinal === ordinal);
  if (!start) throw new Error(`No saved message ${ordinal} to cut back to.`);
  const marks = (source.turnMarks ?? []).filter((item) => item.ordinal < ordinal && item.index < start.index);
  await saveSessionThread({
    sessionId,
    root: source.root,
    messages: source.messages.slice(0, start.index),
    savedAt: now,
    turns: marks.length,
    userMessageCount: ordinal - 1,
    turnMarks: marks,
  });
}

function isMarkIntact(messages: ChatMessage[], mark: TurnMark): boolean {
  const message = messages[mark.index];
  return message?.role === 'user' && threadDigest(message.content) === mark.digest;
}
