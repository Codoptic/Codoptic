import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { isSafePlanPath, planSteps, readPlanVersions, describePlanChanges } from '@/lib/code-space/runtime/planVersions';
import { folderOfRun, readRunRecord, type RunIndexRecord } from '@/lib/code-space/runtime/runIndex';
import { copyInUse, deleteSessionCopy, mergeSessionCopy, sessionCopyStatus } from '@/lib/code-space/runtime/sessionCopy';
import { addToQueue } from '@/lib/code-space/runtime/mergeQueue';
import { projectIdOf } from './projectId';
import { continueSession, readContinuation } from '@/lib/code-space/runtime/sessionContinuation';
import { redactSecretText } from '@/lib/security/secrets';
import { isLive } from './inbox';
import type { ActResult, CopyView, PlanView } from './types';

/** The two ways a run can end with something still to decide: a plan to build or send back, and a copy of the project to merge. */

const GONE = 'That session is no longer in the list.';
const MOVED_ON = 'This session has gone on since. Open it again from the list.';
/** A plan is a few pages. More than this is not one. */
const PLAN_CHARS = 200_000;
/** What a revision takes (run/schemas.ts). */
const COMMENT_CHARS = 4_000;

/**
 * The plan file, only from the plan folder itself: a link in there is not followed out of it. A plan made in the session's own
 * copy is on that copy's branch once the folder has gone.
 */
async function planText(run: RunIndexRecord, filePath: string): Promise<string | null> {
  if (!isSafePlanPath(filePath)) return null;
  const root = folderOfRun(run);
  try {
    const [folder, file] = await Promise.all([realpath(root).then((real) => path.join(real, '.agent', 'plans') + path.sep), realpath(path.join(root, filePath))]);
    return file.startsWith(folder) ? (await readFile(file, 'utf8')).slice(0, PLAN_CHARS) : null;
  } catch {
    const branch = run.homeRoot && sessionCopyStatus(run.homeRoot, run.sessionId)?.branch;
    if (!branch) return null;
    const kept = spawnSync('git', ['cat-file', 'blob', `refs/heads/${branch}:${filePath.replace(/\\/g, '/')}`], { cwd: run.homeRoot, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
    return kept.status === 0 ? kept.stdout.slice(0, PLAN_CHARS) : null;
  }
}

/** `version`: an earlier one, counted from 1. Otherwise the newest. */
export async function planOf(runId: string, version?: number): Promise<PlanView | null> {
  const run = await readRunRecord(runId, isLive);
  if (!run) return null;
  const versions = await readPlanVersions(folderOfRun(run), run.sessionId);
  const at = version ?? versions.length;
  const shown = versions[at - 1];
  const text = shown ? await planText(run, shown.filePath) : null;
  if (!shown || text === null) return null;
  return {
    text: redactSecretText(text), version: at, steps: planSteps(text),
    versions: versions.map((item, index) => ({ version: index + 1, at: item.createdAt, ...(item.comments ? { asked: redactSecretText(item.comments) } : {}), ...(item.changes ? { changed: describePlanChanges(item.changes) } : {}) })),
  };
}

/** Sends the plan back. Comments on several steps go as one request, each named by its step. */
export async function revisePlan(runId: string, version: number, comments: ReadonlyArray<{ step?: number; text: string }>): Promise<ActResult> {
  const run = await readRunRecord(runId, isLive);
  if (!run) return { ok: false, code: 'gone', said: GONE };
  const versions = await readPlanVersions(folderOfRun(run), run.sessionId);
  const base = versions.at(-1);
  if (!base || versions.length !== version) return { ok: false, code: 'moved_on', said: 'There is a newer version of this plan. Read that one first.' };
  const steps = planSteps((await planText(run, base.filePath)) ?? '');
  const only = comments.length === 1 && comments[0]!.step !== undefined ? steps[comments[0]!.step] : undefined;
  const text = only ? comments[0]!.text : comments.map((comment) => {
    const step = comment.step === undefined ? undefined : steps[comment.step];
    return comments.length === 1 ? comment.text : `- ${step ? `Step "${step.title}"` : 'Whole plan'}: ${comment.text}`;
  }).join('\n');
  if (text.length > COMMENT_CHARS) return { ok: false, code: 'too_long', said: 'Those comments are too long together. Send some of them first.' };
  const result = await continueSession(run.sessionId, run.runId, { revise: { basePlanPath: base.filePath, comments: text, ...(only ? { stepIndex: only.index, stepTitle: only.title } : {}) } });
  return result.ok ? { ok: true, said: 'The agent is changing the plan.', runId: result.runId } : { ok: false, code: result.reason, said: result.message };
}

/** The project the copy was made from. The run itself is recorded under the copy's folder. */
async function copyHome(runId: string): Promise<{ root: string; sessionId: string } | { code: string; said: string }> {
  const run = await readRunRecord(runId, isLive);
  if (!run) return { code: 'gone', said: GONE };
  const saved = await readContinuation(run.sessionId, run.runId);
  if (!saved) return { code: 'moved_on', said: MOVED_ON };
  return existsSync(saved.request.projectRoot) ? { root: saved.request.projectRoot, sessionId: run.sessionId } : { code: 'gone', said: 'The project folder is not there any more.' };
}

export async function copyOf(runId: string): Promise<CopyView | null> {
  const home = await copyHome(runId);
  if ('code' in home) return null;
  const status = sessionCopyStatus(home.root, home.sessionId);
  return status ? { branch: status.branch, into: status.from, folder: status.folderKept, files: status.changes.map(({ file, added, deleted }) => ({ path: file, added, removed: deleted })), projectId: projectIdOf(home.root), sessionId: home.sessionId } : null;
}

export async function settleCopy(runId: string, to: 'merge' | 'delete' | 'queue', force = false): Promise<ActResult> {
  const home = await copyHome(runId);
  if ('code' in home) return { ok: false, ...home };
  // A run still working in the copy keeps it: its files must not go from under it.
  if (await copyInUse(home.root, home.sessionId)) return { ok: false, code: 'busy', said: 'A run is still working in this copy. Wait for it, or stop it first.' };
  if (to === 'queue') {
    const queued = addToQueue(home.root, home.sessionId);
    return queued.ok ? { ok: true, said: 'Added to the merge queue. It merges in order, after its checks pass.' } : { ok: false, code: 'not_possible', said: queued.reason };
  }
  if (to === 'merge') {
    // A conflict is held open for the conflict screen (on the phone or the Mac), so nothing is undone and the folder is not changed yet.
    const merged = mergeSessionCopy(home.root, home.sessionId, { keepOnConflict: true });
    if (merged.ok) return { ok: true, said: `Merged into ${merged.into}.` };
    if (merged.open) return { ok: false, code: 'conflict', said: merged.reason };
    return { ok: false, code: 'not_possible', said: merged.reason };
  }
  const deleted = deleteSessionCopy(home.root, home.sessionId, { force });
  if (deleted.ok) return { ok: true, said: `Deleted the copy. Branch ${deleted.branchKept} keeps the work.` };
  return 'needsConfirm' in deleted ? { ok: false, code: 'would_lose', said: `These files are only in the copy and would be lost: ${deleted.unsaved.join(', ')}.` } : { ok: false, code: 'not_possible', said: deleted.reason };
}
