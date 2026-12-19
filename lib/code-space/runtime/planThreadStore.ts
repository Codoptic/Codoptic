import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ChatMessage } from '@/lib/agent/providers';
import { redactSecretText } from '@/lib/security/secrets';

/**
 * Paused plan threads, keyed by Code Space session.
 *
 * Root Cause vs Logic (H10): after the user answered clarifying questions, resume seeded a brand
 * new loop, re-gathered evidence and could ask different questions. The thread that asked is now
 * saved when it pauses and restored on the answer, so the model continues where it stopped.
 */
export interface PausedPlanThread {
  sessionId: string;
  prompt: string;
  messages: ChatMessage[];
  savedAt: number;
  /** The project the thread belongs to; a thread from another project is never resumed here. */
  root?: string;
}

const MAX_AGE_MS = 24 * 60 * 60_000;
const MAX_BYTES = 4 * 1024 * 1024;

/**
 * Threads live inside the project, under `.agent/plan-threads/`, so a thread can only be found from the
 * project it belongs to (audit PL-4). The folder is excluded from git; `.agent/plans/` is not (see
 * localGitExclude.ts). Threads written before this change sat under the server's working directory and are
 * no longer read; they expire from that cache on their own.
 */
function threadDir(root: string): string {
  return process.env.CODE_SPACE_PLAN_THREAD_DIR || path.join(path.resolve(root), '.agent', 'plan-threads');
}

function threadPath(sessionId: string, root: string): string {
  return path.join(threadDir(root), `${sessionId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120)}.json`);
}

export async function savePausedPlanThread(input: PausedPlanThread): Promise<void> {
  if (!input.root) throw new Error('A paused plan thread must name its project.');
  const root = path.resolve(input.root);
  const thread: PausedPlanThread = { ...input, root };
  // The transcript can hold text the model read from files or the terminal: redact every string before it is
  // written, as the other stored outputs are (audit MC-4). A JSON reviver keeps the document valid JSON.
  const body = JSON.stringify(JSON.parse(JSON.stringify(thread)), (_key, value: unknown) =>
    typeof value === 'string' ? redactSecretText(value) : value,
  );
  if (Buffer.byteLength(body) > MAX_BYTES) return; // Too large to be worth restoring; resume re-seeds.
  // Owner-only folder and file: a transcript can hold file contents the model read.
  // Only the thread folder is owner-only; the parent .agent folder keeps its normal mode so plans stay ordinary.
  await fs.mkdir(path.dirname(threadDir(root)), { recursive: true });
  await fs.mkdir(threadDir(root), { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
  const target = threadPath(thread.sessionId, root);
  // Transcripts can hold file contents: private to the user, and a unique temp name per write.
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temp, body, { encoding: 'utf8', mode: 0o600 });
  await fs.rename(temp, target);
}

/** The prompt of the session's paused, unexpired plan thread, without consuming it. */
export async function pausedPlanPrompt(sessionId: string, root: string): Promise<string | null> {
  try {
    const thread = JSON.parse(await fs.readFile(threadPath(sessionId, root), 'utf8')) as PausedPlanThread;
    // An expired thread is removed here: nothing else reads it once it is stale (audit AU-5).
    if (thread.sessionId === sessionId && Date.now() - thread.savedAt > MAX_AGE_MS) {
      await fs.rm(threadPath(sessionId, root), { force: true });
      return null;
    }
    if (thread.sessionId !== sessionId) return null;
    return thread.prompt;
  } catch {
    return null;
  }
}

/**
 * Read the paused thread for a session if it matches the original prompt. The thread is kept: it is
 * discarded only once the resumed plan has produced its artifact (discardPausedPlanThread), so a resumed
 * run that fails can be retried with its research intact (audit AU-6). An expired thread is removed.
 */
export async function readPausedPlanThread(sessionId: string, prompt: string, root: string): Promise<PausedPlanThread | null> {
  const target = threadPath(sessionId, root);
  let thread: PausedPlanThread;
  try {
    thread = JSON.parse(await fs.readFile(target, 'utf8')) as PausedPlanThread;
  } catch {
    return null;
  }
  const expired = Date.now() - thread.savedAt > MAX_AGE_MS || !Array.isArray(thread.messages) || !thread.messages.length;
  // A thread for a different prompt belongs to another plan in this session: leave it for that plan
  // instead of destroying it. Only an expired thread is removed.
  if (thread.sessionId !== sessionId || thread.prompt !== prompt || thread.root !== path.resolve(root)) {
    if (expired) await fs.rm(target, { force: true });
    return null;
  }
  if (expired) {
    await fs.rm(target, { force: true });
    return null;
  }
  return thread;
}

/** Remove the paused thread once the plan it resumed has been written. */
export async function discardPausedPlanThread(sessionId: string, root: string): Promise<void> {
  await fs.rm(threadPath(sessionId, root), { force: true });
}

/** Read and remove the paused thread in one step (kept for callers that consume a thread). */
export async function takePausedPlanThread(sessionId: string, prompt: string, root: string): Promise<PausedPlanThread | null> {
  const thread = await readPausedPlanThread(sessionId, prompt, root);
  if (thread) await discardPausedPlanThread(sessionId, root);
  return thread;
}
