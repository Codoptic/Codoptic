import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { getEventStore } from '@/lib/code-space/runtime';
import { restoreFileCheckpoint } from '@/lib/code-space/runtime/checkpointManager';
import { loadPendingValidation } from '@/lib/code-space/runtime/pendingValidation';
import { readRunRecord } from '@/lib/code-space/runtime/runIndex';
import { isLive } from './inbox';
import type { ActResult, ChangedFile } from './types';

/** What a run changed, file by file: from before its first edit to after its last. */
export interface RunChange { before: string; after: string; created: boolean; deleted: boolean }

export async function changesOf(runId: string): Promise<{ files: Map<string, RunChange>; waiting: boolean }> {
  const files = new Map<string, RunChange>();
  const waiting = await loadPendingValidation(runId).catch(() => null);
  if (waiting) {
    for (const file of waiting.files) files.set(file.path, { before: file.beforeContent, after: file.afterContent, created: false, deleted: false });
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

/** The file now: as the run left it, back as it was, or changed by someone since. */
export async function standing(root: string, file: string, change: RunChange): Promise<NonNullable<ChangedFile['now']>> {
  const now = await readFile(path.resolve(root, file), 'utf8').catch(() => null);
  if (now === (change.deleted ? null : change.after)) return 'changed';
  if (now === (change.created ? null : change.before)) return 'undone';
  return 'moved_on';
}

const no = (code: string, said: string): ActResult => ({ ok: false, code, said });

/** Puts one file back as it was before the run, or back as the run left it. Never over anything newer. */
export async function setFileChange(runId: string, file: string, undo: boolean): Promise<ActResult> {
  const run = await readRunRecord(runId, isLive);
  if (!run) return no('gone', 'That run is no longer in the list.');
  if (isLive(runId)) return no('working', 'The agent is still working. Undo a file once it has finished.');
  const { files, waiting } = await changesOf(runId);
  const change = files.get(file);
  if (waiting) return no('waiting', 'These changes are not written yet. Keep or undo them together first.');
  if (!change) return no('gone', 'The work did not change that file.');
  const now = await standing(run.projectRoot, file, change);
  if (now === 'moved_on') return no('moved_on', 'This file was changed again since. Nothing was touched, so that newer work is safe.');
  if (now === (undo ? 'undone' : 'changed')) return { ok: true, said: undo ? 'Already undone.' : 'Already there.', runId };
  const content = undo ? (change.created ? null : change.before) : change.deleted ? null : change.after;
  // It keeps what is on disk first, so this step can itself be undone on the Mac.
  await restoreFileCheckpoint(run.projectRoot, { id: `phone:${undo ? 'undo' : 'redo'}`, projectId: run.projectName, projectRoot: run.projectRoot, runId, reason: 'From the phone', snapshotRef: '', files: [{ path: file, content, existed: content !== null }], createdAt: Date.now() });
  return { ok: true, said: undo ? 'Undone. The file is as it was before.' : 'Put back.', runId };
}
