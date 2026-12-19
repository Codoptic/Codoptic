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

function threadDir(): string {
  return process.env.CODE_SPACE_PLAN_THREAD_DIR || path.join(process.cwd(), '.codoptic-cache', 'plan-threads');
}

function threadPath(sessionId: string): string {
  return path.join(threadDir(), `${sessionId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120)}.json`);
}

export async function savePausedPlanThread(thread: PausedPlanThread): Promise<void> {
  // The transcript can hold text the model read from files or the terminal: redact every string before it is
  // written, as the other stored outputs are (audit MC-4). A JSON reviver keeps the document valid JSON.
  const body = JSON.stringify(JSON.parse(JSON.stringify(thread)), (_key, value: unknown) =>
    typeof value === 'string' ? redactSecretText(value) : value,
  );
  if (Buffer.byteLength(body) > MAX_BYTES) return; // Too large to be worth restoring; resume re-seeds.
  await fs.mkdir(threadDir(), { recursive: true });
  const target = threadPath(thread.sessionId);
  // Transcripts can hold file contents: private to the user, and a unique temp name per write.
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temp, body, { encoding: 'utf8', mode: 0o600 });
  await fs.rename(temp, target);
}

/** The prompt of the session's paused, unexpired plan thread, without consuming it. */
export async function pausedPlanPrompt(sessionId: string): Promise<string | null> {
  try {
    const thread = JSON.parse(await fs.readFile(threadPath(sessionId), 'utf8')) as PausedPlanThread;
    // An expired thread is removed here: nothing else reads it once it is stale (audit AU-5).
    if (thread.sessionId === sessionId && Date.now() - thread.savedAt > MAX_AGE_MS) {
      await fs.rm(threadPath(sessionId), { force: true });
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
export async function readPausedPlanThread(sessionId: string, prompt: string, root?: string): Promise<PausedPlanThread | null> {
  const target = threadPath(sessionId);
  let thread: PausedPlanThread;
  try {
    thread = JSON.parse(await fs.readFile(target, 'utf8')) as PausedPlanThread;
  } catch {
    return null;
  }
  const expired = Date.now() - thread.savedAt > MAX_AGE_MS || !Array.isArray(thread.messages) || !thread.messages.length;
  // A thread for a different prompt belongs to another plan in this session: leave it for that plan
  // instead of destroying it. Only an expired thread is removed.
  if (thread.sessionId !== sessionId || thread.prompt !== prompt || (root && thread.root && thread.root !== root)) {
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
export async function discardPausedPlanThread(sessionId: string): Promise<void> {
  await fs.rm(threadPath(sessionId), { force: true });
}

/** Read and remove the paused thread in one step (kept for callers that consume a thread). */
export async function takePausedPlanThread(sessionId: string, prompt: string, root?: string): Promise<PausedPlanThread | null> {
  const thread = await readPausedPlanThread(sessionId, prompt, root);
  if (thread) await discardPausedPlanThread(sessionId);
  return thread;
}
