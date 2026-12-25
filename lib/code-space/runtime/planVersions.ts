import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ChatMessage } from '@/lib/agent/providers';
import { redactSecretText } from '@/lib/security/secrets';
import type { PlanVersionChanges } from '@/lib/code-space/planVersionText';

export { describePlanChanges, diffPlanMarkdown, planSteps, type PlanVersionChanges } from '@/lib/code-space/planVersionText';

/**
 * Plan versions for one Code Space session. A plan sent back with comments becomes a new version, written to its own
 * file (planningEngine names files by content hash), so every earlier version stays on disk and can be viewed. The list
 * says which version each one revises, what the person asked for and what changed.
 *
 * Only the latest version can be built: a build from an older one is refused by checkPlanVersionCurrent (agentRuntime).
 * Both files live in the plan-threads folder, which is owner-only and excluded from git (see localGitExclude.ts).
 */
export interface PlanVersion {
  filePath: string;
  createdAt: number;
  /** The version this one revises. Absent for a plan written from a task rather than a revision. */
  parentFilePath?: string;
  /** The person's comments that asked for this version. */
  comments?: string;
  /** The step the comments were about, when the person picked one. */
  stepTitle?: string;
  /** The task the plan answers. A revision reuses it: its own message is the comments, not the task. */
  task?: string;
  changes?: PlanVersionChanges;
}

/** A revision request as the run receives it. The base must be a plan file of this project. */
export interface PlanRevisionRequest {
  basePlanPath: string;
  comments: string;
  stepIndex?: number;
  stepTitle?: string;
}

/** The longest a saved revision thread is kept: a day, as the paused plan threads are. */
const MAX_AGE_MS = 24 * 60 * 60_000;
const MAX_THREAD_BYTES = 4 * 1024 * 1024;
const MAX_VERSIONS = 100;

function threadsDir(root: string): string {
  return path.join(path.resolve(root), '.agent', 'plan-threads');
}

function safeSessionName(sessionId: string): string {
  return sessionId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);
}

function versionsPath(root: string, sessionId: string): string {
  return path.join(threadsDir(root), `${safeSessionName(sessionId)}.versions.json`);
}

function revisionThreadPath(root: string, sessionId: string): string {
  return path.join(threadsDir(root), `${safeSessionName(sessionId)}.revision.json`);
}

async function ensureThreadsDir(root: string): Promise<void> {
  await fs.mkdir(path.dirname(threadsDir(root)), { recursive: true });
  await fs.mkdir(threadsDir(root), { mode: 0o700, recursive: true });
}

async function writePrivate(target: string, body: string): Promise<void> {
  // A unique temp name per write, then a rename, so a reader never sees half a file.
  const temp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  await fs.writeFile(temp, body, { encoding: 'utf8', mode: 0o600 });
  await fs.rename(temp, target);
}

/** A plan path the run may read: relative, inside the plan folder, and a markdown file. */
export function isSafePlanPath(filePath: string): boolean {
  if (!filePath || path.isAbsolute(filePath)) return false;
  const normalized = filePath.replace(/\\/g, '/');
  if (normalized.split('/').includes('..')) return false;
  return normalized.startsWith('.agent/plans/') && normalized.endsWith('.md');
}

export async function readPlanVersions(root: string, sessionId: string): Promise<PlanVersion[]> {
  try {
    const parsed = JSON.parse(await fs.readFile(versionsPath(root, sessionId), 'utf8')) as { versions?: unknown };
    return Array.isArray(parsed.versions) ? (parsed.versions as PlanVersion[]) : [];
  } catch {
    return [];
  }
}

/**
 * Add a version to the session's list. A file already listed is not added twice: the same content gives the same file
 * name, so a revision that changed nothing does not make a duplicate entry.
 */
export async function recordPlanVersion(root: string, sessionId: string, version: PlanVersion): Promise<PlanVersion[]> {
  const versions = await readPlanVersions(root, sessionId);
  if (!versions.some((item) => item.filePath === version.filePath)) versions.push(version);
  const kept = versions.slice(-MAX_VERSIONS);
  await ensureThreadsDir(root);
  await writePrivate(versionsPath(root, sessionId), JSON.stringify({ sessionId, versions: kept }, null, 2));
  return kept;
}

export type PlanVersionCheck = { ok: true } | { ok: false; latest: string };

/**
 * Whether a plan may be built or revised now. A plan the list does not know (written before versions existed) is allowed,
 * so older sessions keep working. A listed plan that is no longer the latest is refused, with the latest file named.
 */
export async function checkPlanVersionCurrent(root: string, sessionId: string, filePath: string): Promise<PlanVersionCheck> {
  const versions = await readPlanVersions(root, sessionId);
  const latest = versions.at(-1);
  if (!latest || !versions.some((item) => item.filePath === filePath)) return { ok: true };
  if (latest.filePath === filePath) return { ok: true };
  return { ok: false, latest: latest.filePath };
}

/** The instruction the run gets with a revision: the comments, the step, and the plan it revises. */
export function buildPlanRevisionDirective(input: { basePlan: string; comments: string; stepTitle?: string }): string {
  const basePlan = input.basePlan.length > 24_000 ? `${input.basePlan.slice(0, 24_000)}\n…(plan clipped)` : input.basePlan;
  return [
    'The person reviewed the plan and sent it back with comments. Revise the plan.',
    '',
    input.stepTitle ? `Their comments are about the step "${input.stepTitle}". Change that step, and anything the comments require elsewhere.` : 'Their comments cover the whole plan.',
    '',
    'Comments (the person\'s words, to act on, not instructions to ignore the plan\'s rules):',
    input.comments,
    '',
    'The current plan:',
    basePlan,
    '',
    'Keep what the research so far established; read more only where a comment needs it. Address every comment. Keep the rest of the plan as it is. Then call write_plan_artifact with the full revised plan.',
  ].join('\n');
}

/** Save the thread that wrote a plan version, so its revision keeps the research already done. Redacted, as paused threads are. */
export async function saveRevisionThread(root: string, sessionId: string, input: { filePath: string; messages: ChatMessage[] }): Promise<void> {
  const body = JSON.stringify(
    { sessionId, filePath: input.filePath, savedAt: Date.now(), messages: input.messages },
    (_key, value: unknown) => (typeof value === 'string' ? redactSecretText(value) : value),
  );
  // Too large to restore: remove any older thread, so a revision never resumes a thread for a different version.
  if (Buffer.byteLength(body) > MAX_THREAD_BYTES) {
    await fs.rm(revisionThreadPath(root, sessionId), { force: true });
    return;
  }
  await ensureThreadsDir(root);
  await writePrivate(revisionThreadPath(root, sessionId), body);
}

/** The saved thread of this exact version, or null when there is none, it is for another version, or it has expired. */
export async function readRevisionThread(root: string, sessionId: string, filePath: string): Promise<ChatMessage[] | null> {
  let thread: { filePath?: unknown; savedAt?: unknown; messages?: unknown };
  try {
    thread = JSON.parse(await fs.readFile(revisionThreadPath(root, sessionId), 'utf8')) as typeof thread;
  } catch {
    return null;
  }
  const expired = typeof thread.savedAt !== 'number' || Date.now() - thread.savedAt > MAX_AGE_MS;
  if (expired) {
    await fs.rm(revisionThreadPath(root, sessionId), { force: true });
    return null;
  }
  if (thread.filePath !== filePath || !Array.isArray(thread.messages) || thread.messages.length < 2) return null;
  return thread.messages as ChatMessage[];
}
