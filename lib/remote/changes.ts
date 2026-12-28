import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { getEventStore } from '@/lib/code-space/runtime';
import { appliedHunkIds, applyHunks, hunksOf, intendedAfter } from '@/lib/code-space/hunkApply';
import { unifiedDiff } from '@/lib/code-space/lineDiff';
import { restoreFileCheckpoint } from '@/lib/code-space/runtime/checkpointManager';
import { applyPatchFiles, PatchApplyError } from '@/lib/code-space/runtime/patchApply';
import { loadPendingValidation, savePendingValidation, type PendingValidationFile, type PendingValidationRecord } from '@/lib/code-space/runtime/pendingValidation';
import { readRunRecord } from '@/lib/code-space/runtime/runIndex';
import { isLive } from './inbox';
import type { ActResult, ChangedFile } from './types';

/** What a run changed, file by file: from before its first edit to after its last. */
export interface RunChange { before: string; after: string; created: boolean; deleted: boolean; hunkStatus?: PendingValidationFile['hunkStatus'] }

const shownAfter = (file: string, change: RunChange) => (change.deleted ? '' : intendedAfter(file, change.before, change.after, change.hunkStatus));

export async function changesOf(runId: string): Promise<{ files: Map<string, RunChange>; waiting: boolean }> {
  const files = new Map<string, RunChange>();
  const waiting = await loadPendingValidation(runId).catch(() => null);
  if (waiting) {
    for (const file of waiting.files) files.set(file.path, { before: file.beforeContent, after: file.afterContent, created: !file.existedBefore, deleted: file.deleted, hunkStatus: file.hunkStatus });
    return { files, waiting: true };
  }
  const created = new Set<string>();
  for (const event of await getEventStore().list(runId)) {
    if (event.type === 'file.created') created.add(String((event.payload as { path?: unknown } | null)?.path ?? ''));
    const shown = event.type === 'page.event' ? (event.payload as AgentSSEEvent) : null;
    if (shown?.type !== 'file_applied') continue;
    const first = files.get(shown.filePath);
    files.set(shown.filePath, { before: first?.before ?? shown.beforeContent, after: shown.afterContent, created: false, deleted: Boolean(shown.deleted) });
  }
  for (const file of created) if (files.has(file)) files.get(file)!.created = true;
  return { files, waiting: false };
}

/** The file now: as the run left it, back as it was, only some hunks kept, or changed by someone since. */
export async function standing(root: string, file: string, change: RunChange): Promise<NonNullable<ChangedFile['now']>> {
  const now = await readFile(path.resolve(root, file), 'utf8').catch(() => null);
  const after = shownAfter(file, change);
  if (now === (change.deleted ? null : after)) return 'changed';
  if (now === (change.created ? null : change.before)) return 'undone';
  if (!change.deleted && now !== null) {
    const applied = appliedHunkIds(change.before, now, hunksOf(file, change.before, change.after));
    if (applied && applied.size > 0) return 'partial';
  }
  return 'moved_on';
}

export function hunksShown(file: string, change: RunChange, now: string | null): NonNullable<ChangedFile['hunks']> {
  if (change.deleted) return [];
  const hunks = hunksOf(file, change.before, change.after);
  if (hunks.length < 2) return [];
  const applied = now === null ? new Set<string>() : appliedHunkIds(change.before, now, hunks) ?? new Set<string>();
  return hunks.filter((hunk) => change.hunkStatus?.[hunk.id] !== 'rejected').map((hunk) => ({ id: hunk.id, header: hunk.header, on: applied.has(hunk.id) }));
}

const no = (code: string, said: string): ActResult => ({ ok: false, code, said });

const pendingDiff = (record: PendingValidationRecord) => record.files.map((item) => unifiedDiff(item.path, item.beforeContent, item.deleted ? '' : item.afterContent)).join('\n');

/** Keep or drop one file while the rest still wait for Keep and check. */
async function settlePendingFile(run: { projectRoot: string; projectName: string }, runId: string, file: string, undo: boolean, record: PendingValidationRecord): Promise<ActResult> {
  const item = record.files.find((entry) => entry.path === file);
  if (!item) return no('gone', 'The work did not change that file.');
  const change: RunChange = { before: item.beforeContent, after: item.afterContent, created: !item.existedBefore, deleted: item.deleted, hunkStatus: item.hunkStatus };
  const now = await standing(run.projectRoot, file, change);
  if (now === 'moved_on') return no('moved_on', 'This file was changed again since. Nothing was touched, so that newer work is safe.');
  if (undo) {
    if (now === 'changed' || now === 'partial') {
      const content = change.created ? null : change.before;
      await restoreFileCheckpoint(run.projectRoot, { id: 'phone:undo', projectId: run.projectName, projectRoot: run.projectRoot, runId, reason: 'From the phone', snapshotRef: '', files: [{ path: file, content, existed: content !== null }], createdAt: Date.now() });
    }
    record.files = record.files.filter((entry) => entry.path !== file);
    record.unifiedDiff = pendingDiff(record);
    await savePendingValidation(record);
    return { ok: true, said: 'Undone. The file is as it was before.', runId };
  }
  if (now === 'changed') return { ok: true, said: 'Kept. The rest still wait.', runId };
  const disk = await readFile(path.resolve(run.projectRoot, file), 'utf8').catch(() => null);
  try {
    await applyPatchFiles({
      root: run.projectRoot,
      projectId: run.projectName,
      runId,
      patchId: `patch:${runId}:keep:${file}`,
      allowSyntaxErrors: true,
      files: [{ ...item, beforeContent: now === 'partial' && disk !== null ? disk : item.beforeContent, afterContent: shownAfter(file, change), existedBefore: now === 'partial' ? true : item.existedBefore }],
    });
  } catch (error) {
    if (!(error instanceof PatchApplyError)) throw error;
    return no('moved_on', error.message);
  }
  return { ok: true, said: 'Kept. The rest still wait.', runId };
}

async function writeHunk(run: { projectRoot: string; projectName: string }, runId: string, file: string, content: string | null): Promise<void> {
  await restoreFileCheckpoint(run.projectRoot, { id: 'phone:hunk', projectId: run.projectName, projectRoot: run.projectRoot, runId, reason: 'From the phone', snapshotRef: '', files: [{ path: file, content, existed: content !== null }], createdAt: Date.now() });
}

/** Keep or drop one hunk. The rest of the file stays as it is. */
export async function setHunkChange(runId: string, file: string, hunkId: string, undo: boolean): Promise<ActResult> {
  const run = await readRunRecord(runId, isLive);
  if (!run) return no('gone', 'That run is no longer in the list.');
  if (isLive(runId)) return no('working', 'The agent is still working. Undo a file once it has finished.');
  const pending = await loadPendingValidation(runId).catch(() => null);
  const { files } = pending ? { files: new Map(pending.files.map((item) => [item.path, { before: item.beforeContent, after: item.afterContent, created: !item.existedBefore, deleted: item.deleted, hunkStatus: item.hunkStatus } satisfies RunChange])) } : await changesOf(runId);
  const change = files.get(file);
  if (!change || change.deleted) return no('gone', 'The work did not change that file.');
  const hunks = hunksOf(file, change.before, change.after);
  if (!hunks.some((hunk) => hunk.id === hunkId)) return no('gone', 'That part of the change is no longer there.');
  const disk = await readFile(path.resolve(run.projectRoot, file), 'utf8').catch(() => null);
  const applied = disk === null ? new Set<string>() : appliedHunkIds(change.before, disk, hunks);
  if (!applied) return no('moved_on', 'This file was changed again since. Nothing was touched, so that newer work is safe.');
  const next = new Set(applied);
  if (undo) next.delete(hunkId);
  else next.add(hunkId);
  const content = applyHunks(change.before, hunks, next);
  const write = change.created && next.size === 0 ? null : content;
  if (disk !== write) await writeHunk(run, runId, file, write);
  if (pending) {
    const item = pending.files.find((entry) => entry.path === file);
    if (!item) return no('gone', 'The work did not change that file.');
    item.hunkStatus = { ...item.hunkStatus, [hunkId]: undo ? 'rejected' : 'accepted' };
    const remaining = hunks.filter((hunk) => item.hunkStatus?.[hunk.id] !== 'rejected');
    if (!remaining.length) {
      pending.files = pending.files.filter((entry) => entry.path !== file);
    }
    pending.unifiedDiff = pendingDiff(pending);
    await savePendingValidation(pending);
  }
  return { ok: true, said: undo ? 'That part is undone. The rest stays.' : 'That part is kept. The rest still wait.', runId };
}

/** Puts one file back as it was before the run, or back as the run left it. Never over anything newer. */
export async function setFileChange(runId: string, file: string, undo: boolean): Promise<ActResult> {
  const run = await readRunRecord(runId, isLive);
  if (!run) return no('gone', 'That run is no longer in the list.');
  if (isLive(runId)) return no('working', 'The agent is still working. Undo a file once it has finished.');
  const pending = await loadPendingValidation(runId).catch(() => null);
  if (pending) return settlePendingFile(run, runId, file, undo, pending);
  const { files } = await changesOf(runId);
  const change = files.get(file);
  if (!change) return no('gone', 'The work did not change that file.');
  const now = await standing(run.projectRoot, file, change);
  if (now === 'moved_on') return no('moved_on', 'This file was changed again since. Nothing was touched, so that newer work is safe.');
  if (now === (undo ? 'undone' : 'changed')) return { ok: true, said: undo ? 'Already undone.' : 'Already there.', runId };
  const content = undo ? (change.created ? null : change.before) : change.deleted ? null : shownAfter(file, change);
  // It keeps what is on disk first, so this step can itself be undone on the Mac.
  await restoreFileCheckpoint(run.projectRoot, { id: `phone:${undo ? 'undo' : 'redo'}`, projectId: run.projectName, projectRoot: run.projectRoot, runId, reason: 'From the phone', snapshotRef: '', files: [{ path: file, content, existed: content !== null }], createdAt: Date.now() });
  return { ok: true, said: undo ? 'Undone. The file is as it was before.' : 'Put back.', runId };
}
