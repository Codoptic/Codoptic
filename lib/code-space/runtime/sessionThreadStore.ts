import { promises as fs } from 'node:fs';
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
}

const MAX_AGE_MS = 7 * 24 * 60 * 60_000;
const MAX_BYTES = 6 * 1024 * 1024;

function threadDir(): string {
  return process.env.CODE_SPACE_SESSION_THREAD_DIR || path.join(process.cwd(), '.codoptic-cache', 'session-threads');
}

function threadPath(sessionId: string): string {
  return path.join(threadDir(), `${sessionId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120)}.json`);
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
  for (let budget = Math.floor(MAX_BYTES / 4 / 1.5); Buffer.byteLength(body) > MAX_BYTES && budget >= 10_000; budget = Math.floor(budget / 2)) {
    fitThreadToBudget(messages, budget);
    body = JSON.stringify({ ...thread, messages });
  }
  if (Buffer.byteLength(body) > MAX_BYTES) {
    // Too large to keep: remove the previous save, or the load would restore that stale thread instead.
    await fs.rm(threadPath(thread.sessionId), { force: true });
    return;
  }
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
    thread = JSON.parse(await fs.readFile(threadPath(sessionId), 'utf8')) as SessionThread;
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
}
